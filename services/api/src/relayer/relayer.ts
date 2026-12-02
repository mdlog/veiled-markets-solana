// POST /v1/relay and GET /v1/quote (ARCHITECTURE.md §5.3, §8). The relayer is the only signer of a private trade.
// It cannot change what the user proved (action, amounts, fee, recipient are bound by the proof), so its job is to
// refuse early what the program would refuse, never spend SOL on a doomed transaction (off-chain Groth16 check,
// then simulation), and submit exactly once per (nf1, nf2).
import { createHash } from 'node:crypto';
import BN from 'bn.js';
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  type AddressLookupTableAccount,
  type Connection,
  type Keypair,
  type TransactionInstruction,
} from '@solana/web3.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Repository } from '../db/repository.js';
import { attestationInstruction } from '../screening/attestation.js';
import { ProviderUnavailable, ScreeningRefused, type ScreeningService } from '../screening/screening.js';
import {
  deriveMarketPda,
  marketState,
  minOutput,
  PM_AMM_DAO,
  PM_AMM_PROGRAM_ID,
  quoteSwap,
  TOKEN_PROGRAM_ID,
  type PmAmmMarket,
  type QuoteResponse,
  type RegisterMarketResponse,
  type RelayResponse,
} from '../sdk.js';
import { ApiError, badRequest, conflict, tooMany, unavailable } from '../util/errors.js';
import { hex } from '../util/bytes.js';
import { SlidingWindowLimiter } from '../util/rate-limit.js';
import { be32ToBig, extDataHash, originOf, type ProofVerifier } from '../veiled/ext.js';
import { ACTION, ACTION_NAMES, type MarketRecordInfo, type VeiledConfig, type VeiledProgram } from '../veiled/program.js';
import type { VeiledState } from '../veiled/state.js';
import type { AltManager } from './alt.js';
import { quoteRelayFee, type FeePolicy } from './fees.js';
import type { RelayInput } from './request.js';
import { SendFailed, SimulationFailed, TxTooLarge, type TxSender } from './sender.js';

type Rpc = Pick<Connection, 'getBalance' | 'getAccountInfo' | 'getTokenAccountsByOwner'>;

export interface RelayerOptions {
  program: VeiledProgram;
  state: VeiledState;
  rpc: Rpc;
  repo: Repository;
  payer: Keypair;
  sender: TxSender;
  alts: AltManager;
  screening: ScreeningService;
  verifier?: ProofVerifier;
  readMarket: (market: string) => Promise<PmAmmMarket | null>;
  log: FastifyBaseLogger;
  clusterCode: number;
  fees: FeePolicy;
  minValiditySec: number;
  marketEndMarginSec: number;
  maxInflight: number;
  refuseSol: number;
  alertSol: number;
  ataCreatesPerHour: number;
  /** Relayer-paid market registrations per hour, all clients together (default 30). */
  registrationsPerHour?: number;
  /** Slippage band assumed when checking that a SELL's proceeds cover the fee (default 100 bps). */
  sellGuardBps?: number;
  nullifierPer10Min: number;
  paused: boolean;
  alertWebhookUrl?: string;
  onSent?: (signature: string) => void;
  /** Fee token account bound in proofs; default = the fee payer's USDC ATA. */
  feeAccount?: PublicKey;
  now?: () => number;
}

/** pm-AMM error codes worth naming to a user (6000+ are pm-AMM's; Veiled's own come from B's IDL). */
const PM_AMM_ERRORS: Record<number, string> = {
  6000: 'market already resolved',
  6002: 'market has expired',
  6005: 'swap output below min_output',
  6007: 'slippage tolerance exceeded',
  6004: 'insufficient liquidity',
};

export class RelayService {
  paused: boolean;
  private inflight = 0;
  private balance: { at: number; sol: number } | null = null;
  private alerted = false;
  private readonly nfLimiter: SlidingWindowLimiter;
  private readonly registerBudget: SlidingWindowLimiter;
  private readonly registering = new Map<string, Promise<RegisterMarketResponse>>();
  lastRelay: { at: number; signature: string | null; status: string } | null = null;

  constructor(readonly opts: RelayerOptions) {
    this.paused = opts.paused;
    this.nfLimiter = new SlidingWindowLimiter(opts.nullifierPer10Min, 600_000);
    this.registerBudget = new SlidingWindowLimiter(opts.registrationsPerHour ?? 30, 3_600_000);
  }

  get feePayer(): PublicKey {
    return this.opts.payer.publicKey;
  }

  private nowSec(): number {
    return this.opts.now ? this.opts.now() : Math.floor(Date.now() / 1000);
  }

  /** The token account fees are paid into (bound by every proof as fee_recipient_token_account). */
  feeAccount(usdcMint: PublicKey): PublicKey {
    return this.opts.feeAccount ?? getAssociatedTokenAddressSync(usdcMint, this.feePayer, true);
  }

  // ---- fee payer balance ----

  async balanceSol(maxAgeMs = 15_000): Promise<number> {
    if (this.balance && Date.now() - this.balance.at < maxAgeMs) return this.balance.sol;
    const sol = (await this.opts.rpc.getBalance(this.feePayer, 'confirmed')) / LAMPORTS_PER_SOL;
    this.balance = { at: Date.now(), sol };
    if (sol < this.opts.alertSol && !this.alerted) {
      this.alerted = true;
      this.opts.log.error({ feePayer: this.feePayer.toBase58(), sol, alertBelow: this.opts.alertSol }, 'ALERT relayer fee payer balance low: refill it');
      void this.webhook(`Veiled relayer fee payer ${this.feePayer.toBase58()} is low: ${sol.toFixed(4)} SOL`);
    } else if (sol >= this.opts.alertSol) this.alerted = false;
    return sol;
  }

  private async webhook(text: string): Promise<void> {
    if (!this.opts.alertWebhookUrl) return;
    try {
      await fetch(this.opts.alertWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      this.opts.log.warn('alert webhook failed');
    }
  }

  // ---- quote ----

  private async config(): Promise<VeiledConfig> {
    const cfg = await this.opts.state.getConfig();
    if (!cfg) throw unavailable('program_not_initialized', 'the Veiled program is not initialized on this cluster yet');
    return cfg;
  }

  /** creator_usdc for a market (§5.3): Treasury for curated markets, else a USDC account of market.authority. */
  async creatorUsdc(m: PmAmmMarket, record: MarketRecordInfo | null, cfg: VeiledConfig): Promise<{ address: PublicKey; missing: boolean }> {
    if (this.curatedCreator(m, record, cfg)) return { address: this.creatorUsdcAddress(m, record, cfg), missing: false };
    const mint = new PublicKey(m.collateralMint);
    const owner = new PublicKey(m.authority);
    const ata = getAssociatedTokenAddressSync(mint, owner, true);
    if (await this.opts.rpc.getAccountInfo(ata, 'confirmed')) return { address: ata, missing: false };
    // pm-AMM accepts any token account of the creator for this mint, not only the ATA.
    const other = await this.opts.rpc.getTokenAccountsByOwner(owner, { mint }, 'confirmed');
    if (other.value.length) return { address: other.value[0].pubkey, missing: false };
    return { address: ata, missing: true };
  }

  private curatedCreator(m: PmAmmMarket, record: MarketRecordInfo | null, cfg: VeiledConfig): boolean {
    return !!record?.curated || m.authority === (cfg.authority ?? this.opts.program.authorityPda.toBase58());
  }

  /** creator_usdc without RPC: Treasury for curated markets, else the authority's USDC ATA (it may not exist). */
  private creatorUsdcAddress(m: PmAmmMarket, record: MarketRecordInfo | null, cfg: VeiledConfig): PublicKey {
    if (this.curatedCreator(m, record, cfg)) return new PublicKey(cfg.treasuryUsdc ?? this.opts.program.treasuryUsdcPda);
    return getAssociatedTokenAddressSync(new PublicKey(m.collateralMint), new PublicKey(m.authority), true);
  }

  async quote(q: { action: 'buy' | 'sell' | 'redeem' | 'withdraw'; market?: string; side?: number; amount: bigint; slippageBps: number; recipient?: string }): Promise<QuoteResponse> {
    const cfg = await this.opts.state.getConfig().catch(() => null);
    const onchainMinFee = cfg?.minFee;
    const usdcMint = cfg ? new PublicKey(cfg.usdcMint) : null;
    let createAtas = 0;
    let expected = q.amount;
    let pmFee = 0n;
    let minOut = 0n;
    let priceBefore: number | null = null;
    let priceAfter: number | null = null;
    let avg: number | null = null;
    let m: PmAmmMarket | null = null;
    if (q.action !== 'withdraw') {
      if (!q.market) throw badRequest('market_required', 'market is required for buy, sell and redeem');
      if (q.side !== 1 && q.side !== 2) throw badRequest('bad_side', 'side must be 1 (YES) or 2 (NO)');
      m = await this.opts.readMarket(q.market);
      if (!m) throw badRequest('not_a_market', 'not a pm-AMM market');
      if (cfg && (q.action === 'buy' || q.action === 'sell')) {
        const rec = await this.opts.state.getRecord(new PublicKey(q.market)).catch(() => null);
        if ((await this.creatorUsdc(m, rec, cfg)).missing) createAtas = 1;
      }
    } else if (q.recipient && usdcMint) {
      const ata = getAssociatedTokenAddressSync(usdcMint, new PublicKey(q.recipient), true);
      if (!(await this.opts.rpc.getAccountInfo(ata, 'confirmed'))) createAtas = 1;
    }
    const fq = quoteRelayFee(this.opts.fees, { onchainMinFee, createAtas, ed25519Signatures: q.action === 'withdraw' ? 1 : 0 });
    const fee = fq.fee;
    // Amount rule (ARCHITECTURE §12): BUY/REDEEM/WITHDRAW release micro-USDC, so out_amount > fee; a SELL releases
    // shares, so its USDC proceeds after slippage must exceed the fee instead (checked below).
    if (q.amount <= fee && q.action !== 'sell') throw badRequest('amount_too_small', `amount must exceed the relayer fee (${fee})`);
    try {
      if (q.action === 'buy' && m) {
        const sq = quoteSwap(m, q.side === 1 ? 'usdcToYes' : 'usdcToNo', q.amount - fee, this.nowSec());
        expected = sq.out;
        pmFee = sq.fee;
        minOut = minOutput(sq.out, q.slippageBps);
        [priceBefore, priceAfter, avg] = [sq.priceBefore, sq.priceAfter, sq.avgPrice];
      } else if (q.action === 'sell' && m) {
        const sq = quoteSwap(m, q.side === 1 ? 'yesToUsdc' : 'noToUsdc', q.amount, this.nowSec());
        minOut = minOutput(sq.out, q.slippageBps);
        if (minOut <= fee) {
          throw badRequest('proceeds_below_fee', `after ${q.slippageBps} bps slippage this sale returns ${minOut} micro-USDC, not more than the relayer fee (${fee})`, {
            expected_proceeds: sq.out.toString(),
            min_proceeds: minOut.toString(),
            fee: fee.toString(),
          });
        }
        expected = sq.out - fee;
        pmFee = sq.fee;
        [priceBefore, priceAfter, avg] = [sq.priceBefore, sq.priceAfter, sq.avgPrice];
      } else if (q.action === 'redeem' && m) {
        const s = marketState(m, this.nowSec());
        if (!m.resolved) throw badRequest('market_not_resolved', 'the market is not resolved yet');
        expected = s.winner === q.side ? q.amount - fee : 0n;
        priceBefore = priceAfter = s.price;
      } else {
        expected = q.amount - fee;
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw badRequest('market_closed', (e as Error).message);
    }
    return {
      action: q.action,
      market: q.market ?? null,
      side: q.action === 'withdraw' ? null : (q.side ?? null),
      amount: q.amount.toString(),
      expected_output: expected.toString(),
      min_output: minOut.toString(),
      slippage_bps: q.slippageBps,
      relayer_fee: fee.toString(),
      pmamm_fee: pmFee.toString(),
      network_rent_lamports: fq.rentLamports.toString(),
      network_fee_lamports: fq.txFeeLamports.toString(),
      network_cost_usdc: fq.networkUsdc.toString(),
      relayer_margin_usdc: (fee - fq.networkUsdc).toString(),
      sol_usd: this.opts.fees.solUsd,
      creates_token_account: createAtas > 0,
      price_before: priceBefore,
      price_after: priceAfter,
      avg_price: avg,
      fee_recipient: usdcMint ? this.feeAccount(usdcMint).toBase58() : null,
      valid_until_suggested: this.nowSec() + 600,
    };
  }

  // ---- relay ----

  static relayId(nf1: Uint8Array, nf2: Uint8Array): string {
    const [a, b] = [hex(nf1), hex(nf2)].sort();
    return createHash('sha256').update(`${a}:${b}`).digest('hex');
  }

  async relay(input: RelayInput): Promise<RelayResponse> {
    const { args } = input;
    const nf1 = hex(input.nf1);
    const nf2 = hex(input.nf2);
    if (this.paused) throw unavailable('relayer_paused', 'the relayer is paused by the operator');

    // Cheap, local checks first.
    if (nf1 === nf2) throw badRequest('duplicate_nullifier', 'nf1 and nf2 must differ');
    for (const nf of [nf1, nf2]) {
      const r = this.nfLimiter.take(nf);
      if (!r.ok) throw tooMany('nullifier_rate_limited', r.retryAfterSec);
    }
    const id = RelayService.relayId(input.nf1, input.nf2);
    const prior = await this.opts.repo.getRelay(id);
    if (prior?.signature && (prior.status === 'confirmed' || prior.status === 'sent')) {
      return { signature: prior.signature, status: prior.status === 'confirmed' ? 'confirmed' : 'sent', idempotent: true };
    }
    if (prior?.status === 'pending') throw conflict('relay_in_progress', 'this note pair is being relayed');

    const action = args.action;
    const isWithdraw = action === ACTION.WITHDRAW;
    if (isWithdraw) {
      if (args.side !== 0) throw badRequest('bad_side', 'side must be 0 for a withdrawal');
      if (args.revealOrigin !== 1) throw badRequest('bad_reveal', 'a withdrawal must reveal the origin (reveal_origin = 1)');
      if (args.recipient.equals(PublicKey.default)) throw badRequest('recipient_required', 'a withdrawal needs a recipient');
      if (input.market) throw badRequest('unexpected_market', 'a withdrawal has no market');
    } else {
      if (args.side !== 1 && args.side !== 2) throw badRequest('bad_side', 'side must be 1 (YES) or 2 (NO)');
      if (args.revealOrigin !== 0 || be32ToBig(args.originOut) !== 0n) throw badRequest('bad_reveal', 'only withdrawals reveal the origin');
      if (!args.recipient.equals(PublicKey.default)) throw badRequest('unexpected_recipient', 'only withdrawals have a recipient');
      if (!input.market) throw badRequest('market_required', 'market is required for buy, sell and redeem');
    }
    const now = this.nowSec();
    if (args.validUntil < BigInt(now + this.opts.minValiditySec)) {
      throw badRequest('expired', `valid_until must be at least ${this.opts.minValiditySec}s in the future`, { now });
    }
    // Amount rule (ARCHITECTURE §12): same unit for BUY/REDEEM/WITHDRAW (micro-USDC); a SELL's out_amount is shares,
    // so it only has to be > 0 here and its proceeds are checked against the fee once the market is read.
    if (action === ACTION.SELL) {
      if (args.outAmount === 0n) throw badRequest('bad_amount', 'out_amount must be > 0');
    } else if (args.outAmount <= args.fee) {
      throw badRequest('bad_amount', 'out_amount must exceed the fee');
    }

    if ((await this.balanceSol()) < this.opts.refuseSol) {
      throw unavailable('relayer_underfunded', 'the relayer is out of funds, try again later');
    }
    if (this.inflight >= this.opts.maxInflight) throw unavailable('relayer_busy', 'the relayer is busy, try again shortly');

    // Chain state.
    const cfg = await this.config();
    const usdcMint = new PublicKey(cfg.usdcMint);
    const feeAccount = this.feeAccount(usdcMint);
    let market: PmAmmMarket | null = null;
    let record: MarketRecordInfo | null = null;
    let creator: { address: PublicKey; missing: boolean } | null = null;
    if (!isWithdraw) {
      const mk = input.market!;
      [market, record] = await Promise.all([this.opts.readMarket(mk.toBase58()), this.opts.state.getRecord(mk)]);
      if (!market) throw badRequest('not_a_market', 'market is not a pm-AMM market');
      if (!record) throw badRequest('market_not_registered', 'market is not registered with Veiled');
      if (market.collateralMint !== cfg.usdcMint) throw badRequest('wrong_collateral', 'market collateral is not the pool USDC');
      if (action === ACTION.BUY && !record.listed) throw badRequest('market_delisted', 'market is delisted for new buys');
      if (action === ACTION.BUY || action === ACTION.SELL) {
        if (market.resolved || record.settled || now >= market.endTs - this.opts.marketEndMarginSec) {
          throw badRequest('market_closed', 'market has ended or is resolved: no more swaps');
        }
      }
      if (action === ACTION.SELL) this.checkSellProceeds(market, args.side, args.outAmount, args.minOutput, args.fee, now);
      if (action === ACTION.REDEEM) {
        if (!market.resolved && !record.settled) throw badRequest('market_not_resolved', 'market is not resolved yet');
        const winner = record.settled ? record.winningSide : market.winningSide;
        if (winner !== args.side) throw badRequest('losing_side', 'only the winning side can be redeemed');
      }
    }

    // Fee: bound in the proof, must cover the relayer's cost at relay time.
    if (!isWithdraw && (action === ACTION.BUY || action === ACTION.SELL)) creator = await this.creatorUsdc(market!, record, cfg);
    // REDEEM does not swap, but the program requires every market account; creator_usdc is unchecked then (never
    // created, never paid). Found by the localnet flow: without it the program fails with MissingMarketAccounts.
    if (action === ACTION.REDEEM) creator = { address: this.creatorUsdcAddress(market!, record, cfg), missing: false };
    const recipientAta = isWithdraw ? getAssociatedTokenAddressSync(usdcMint, args.recipient, true) : null;
    const recipientMissing = recipientAta ? !(await this.opts.rpc.getAccountInfo(recipientAta, 'confirmed')) : false;
    const createAtas = (creator?.missing ? 1 : 0) + (recipientMissing ? 1 : 0);
    const required = quoteRelayFee(this.opts.fees, { onchainMinFee: cfg.minFee, createAtas, ed25519Signatures: isWithdraw ? 1 : 0 }).fee;
    if (args.fee < required) throw badRequest('fee_too_low', `fee must be at least ${required} micro-USDC (see /v1/quote)`, { required: required.toString() });

    // Root and nullifiers against the chain (authoritative) and the index.
    const tree = await this.opts.state.getTree(true);
    const rootHex = hex(args.root);
    const knownRoots = tree ? tree.roots : await this.opts.repo.recentRoots(128);
    if (!knownRoots.includes(rootHex)) throw badRequest('unknown_root', 'root is not one of the last 128 tree roots: re-sync and prove again');
    const [spentDb, spentChain] = await Promise.all([
      this.opts.repo.spentNullifiers([nf1, nf2]),
      this.opts.state.spentOnChain([input.nf1, input.nf2]),
    ]);
    if (spentDb.size || spentChain.some(Boolean)) throw conflict('nullifier_spent', 'a note in this request is already spent');

    // The exact statement the program verifies (kind/asset/sub derived from action + market record).
    const [kind, asset, sub] =
      action === ACTION.BUY || isWithdraw ? [1n, 1n, 0n] : [2n, record!.marketId, BigInt(args.side)];
    const ext = extDataHash({
      programId: this.opts.program.programId,
      cluster: this.opts.clusterCode,
      action,
      side: args.side,
      market: isWithdraw ? null : input.market,
      minOutput: args.minOutput,
      fee: args.fee,
      feeRecipient: feeAccount,
      recipient: isWithdraw ? args.recipient : null,
      validUntil: args.validUntil,
      newMemo: args.newMemo,
      changeMemo: args.changeMemo,
    });
    if (this.opts.verifier) {
      const ok = await this.opts.verifier.verify(args.proof, {
        root: be32ToBig(args.root),
        nf1: be32ToBig(input.nf1),
        nf2: be32ToBig(input.nf2),
        changeCommitment: be32ToBig(args.changeCommitment),
        kind,
        asset,
        sub,
        outAmount: args.outAmount,
        extDataHash: ext,
        mintOwnerBlind: be32ToBig(args.mintOwnerBlind),
        revealOrigin: BigInt(args.revealOrigin),
        originOut: be32ToBig(args.originOut),
      });
      if (!ok) {
        throw badRequest('invalid_proof', 'the proof does not verify for this request (check fee, fee_recipient, valid_until, memos and market)', {
          fee_recipient: feeAccount.toBase58(),
        });
      }
    }

    // Withdrawals (B1, A3): only to the origin wallet, and only to a screened recipient.
    let attestationIx: TransactionInstruction | null = null;
    if (isWithdraw) {
      if (originOf(args.recipient) !== be32ToBig(args.originOut)) {
        throw badRequest('origin_mismatch', 'a withdrawal can only pay the wallet that deposited the notes');
      }
      try {
        attestationIx = attestationInstruction(await this.opts.screening.attest(args.recipient, cfg.attestationMaxTtl));
      } catch (e) {
        if (e instanceof ScreeningRefused) throw new ApiError(403, 'screening_refused', 'the recipient did not pass screening', { reason: e.decision.reason });
        if (e instanceof ProviderUnavailable) throw unavailable('screening_unavailable', 'screening is unavailable, try again later');
        throw e;
      }
    }
    if (createAtas > 0) {
      const created = await this.opts.repo.ataCreationsSince(Date.now() - 3_600_000);
      if (created >= this.opts.ataCreatesPerHour) throw unavailable('ata_budget_exhausted', 'token account creation budget exhausted, try later');
    }

    // Claim (nf1, nf2): exactly one attempt at a time; a failed attempt can be retried.
    if (!(await this.opts.repo.claimRelay({ id, nf1, nf2, action, market: input.market?.toBase58() ?? null }))) {
      throw conflict('relay_in_progress', 'this note pair is being relayed');
    }
    this.inflight++;
    try {
      const prep: TransactionInstruction[] = [];
      if (creator?.missing && market) {
        prep.push(createAssociatedTokenAccountIdempotentInstruction(this.feePayer, creator.address, new PublicKey(market.authority), usdcMint));
      }
      if (recipientMissing && recipientAta) {
        prep.push(createAssociatedTokenAccountIdempotentInstruction(this.feePayer, recipientAta, args.recipient, usdcMint));
      }
      const transactIx = this.transactIx(input, cfg, feeAccount, market, record, creator?.address ?? null, recipientAta);
      const alts = await this.lookupTables(cfg, feeAccount, market, record, creator?.address ?? null);
      const main = [...(attestationIx ? [attestationIx] : []), transactIx];

      // BUY/SELL swap on pm-AMM, whose CU depends on the second the transaction lands in: keep the full limit.
      const send = { tune: !(action === ACTION.BUY || action === ACTION.SELL) };
      let result;
      try {
        result = await this.opts.sender.run([...prep, ...main], alts, this.opts.fees.cuLimit, send);
      } catch (e) {
        if (!(e instanceof TxTooLarge) || !prep.length) throw e;
        // Too big with the token-account setup inline: create the accounts first, then relay.
        const pre = await this.opts.sender.run(prep, alts, 200_000);
        this.opts.log.info({ signature: pre.signature }, 'relayer created missing token accounts');
        result = await this.opts.sender.run(main, alts, this.opts.fees.cuLimit, send);
      }
      if (creator?.missing && market) await this.opts.repo.recordAtaCreation(creator.address.toBase58(), market.authority, cfg.usdcMint, result.signature);
      if (recipientMissing && recipientAta) await this.opts.repo.recordAtaCreation(recipientAta.toBase58(), args.recipient.toBase58(), cfg.usdcMint, result.signature);

      await this.opts.repo.updateRelay(id, { status: 'confirmed', signature: result.signature });
      this.lastRelay = { at: this.nowSec(), signature: result.signature, status: 'confirmed' };
      this.balance = null;
      this.opts.state.invalidateTree();
      this.opts.onSent?.(result.signature);
      // No IP, no request metadata: the log line carries only what the chain shows anyway.
      this.opts.log.info({ signature: result.signature, action: ACTION_NAMES[action], cu: result.unitsConsumed, bytes: result.size }, 'relayed');
      return { signature: result.signature, status: 'confirmed', idempotent: false, slot: result.slot };
    } catch (e) {
      const err = this.mapFailure(e);
      await this.opts.repo.updateRelay(id, {
        status: e instanceof SendFailed && !e.onChainError ? 'sent' : 'failed',
        signature: e instanceof SendFailed ? e.signature : null,
        error: err.message,
      });
      this.lastRelay = { at: this.nowSec(), signature: e instanceof SendFailed ? e.signature : null, status: 'failed' };
      if (e instanceof SendFailed && !e.onChainError) {
        // Unknown outcome (timeout): report it as sent; the indexer will see it if it lands.
        return { signature: e.signature, status: 'sent', idempotent: false };
      }
      throw err;
    } finally {
      this.inflight--;
    }
  }

  /**
   * SELL: the USDC the sale returns must exceed the fee (the program requires proceeds > fee). The worst case the
   * relayer accepts is the quote at the current price less `sellGuardBps`, or the proof's min_output if higher (the
   * swap never returns less than min_output).
   */
  private checkSellProceeds(market: PmAmmMarket, side: number, shares: bigint, minOut: bigint, fee: bigint, now: number): void {
    let expected: bigint;
    try {
      expected = quoteSwap(market, side === 1 ? 'yesToUsdc' : 'noToUsdc', shares, now).out;
    } catch (e) {
      throw badRequest('market_closed', (e as Error).message);
    }
    const guarded = minOutput(expected, this.opts.sellGuardBps ?? 100);
    const worst = minOut > guarded ? minOut : guarded;
    if (worst <= fee) {
      throw badRequest('proceeds_below_fee', 'the sale would not return more than the relayer fee', {
        expected_proceeds: expected.toString(),
        min_proceeds: worst.toString(),
        fee: fee.toString(),
      });
    }
  }

  // ---- relayer-paid market registration (ARCHITECTURE §12) ----

  /**
   * Registers a pm-AMM market with Veiled, paid by the relayer so no user wallet is linked to it. Idempotent: an
   * already registered market (or a concurrent request for the same one) returns `idempotent: true`.
   */
  registerMarket(market: string): Promise<RegisterMarketResponse> {
    const running = this.registering.get(market);
    if (running) return running.then((r) => ({ ...r, idempotent: true }));
    const p = this.doRegister(market).finally(() => this.registering.delete(market));
    this.registering.set(market, p);
    return p;
  }

  private async doRegister(market: string): Promise<RegisterMarketResponse> {
    if (this.paused) throw unavailable('relayer_paused', 'the relayer is paused by the operator');
    const prog = this.opts.program;
    const off = this.opts.registrationsPerHour === 0;
    const cfg = await this.config();
    const mk = new PublicKey(market);
    const record = prog.marketRecordPda(mk).toBase58();
    const already = async (): Promise<RegisterMarketResponse> => ({
      market,
      record,
      signature: null,
      status: 'confirmed',
      idempotent: true,
      lookup_table: await this.prepareMarket(market).catch(() => null),
    });
    if (await this.opts.state.getRecord(mk)) return already();

    // What the program checks (instructions/market.rs `register`), refused here before any SOL is spent.
    const m = await this.opts.readMarket(market);
    if (!m) throw badRequest('not_a_market', 'not a pm-AMM binary market');
    if (deriveMarketPda(m.marketId) !== market) throw badRequest('not_a_market', 'not the canonical pm-AMM account for its market id');
    if (m.collateralMint !== cfg.usdcMint) throw badRequest('wrong_collateral', 'market collateral is not the pool USDC');
    if (m.resolved) throw badRequest('market_closed', 'market is resolved', { reason: 'resolved' });
    if (this.nowSec() >= m.endTs - this.opts.marketEndMarginSec) throw badRequest('market_closed', 'market has ended', { reason: 'expired' });

    if (off) throw unavailable('registration_disabled', 'relayer-paid market registration is turned off on this server');
    if ((await this.balanceSol()) < this.opts.refuseSol) {
      throw unavailable('relayer_underfunded', 'the relayer is out of funds, try again later');
    }
    const budget = this.registerBudget.take('global');
    if (!budget.ok) throw tooMany('registration_budget_exhausted', budget.retryAfterSec);

    const ix = prog.buildInstruction(
      'register_market',
      {
        payer: this.feePayer,
        config: prog.configPda,
        market: mk,
        record: new PublicKey(record),
        pool_yes: prog.poolPositionPda(mk, 1),
        pool_no: prog.poolPositionPda(mk, 2),
        yes_mint: new PublicKey(m.yesMint),
        no_mint: new PublicKey(m.noMint),
        token_program: new PublicKey(TOKEN_PROGRAM_ID),
        system_program: SystemProgram.programId,
      },
      {},
    );
    let result;
    try {
      result = await this.opts.sender.run([ix], [], 200_000);
    } catch (e) {
      // Someone registered it between our read and the simulation: same outcome.
      if (e instanceof SimulationFailed && (await this.opts.state.getRecord(mk).catch(() => null))) return already();
      if (e instanceof SendFailed && !e.onChainError) {
        return { market, record, signature: e.signature, status: 'sent', idempotent: false, lookup_table: null };
      }
      throw this.mapFailure(e);
    }
    this.balance = null;
    this.opts.state.invalidateRecords();
    this.opts.onSent?.(result.signature);
    this.opts.log.info({ market, signature: result.signature }, 'registered market (relayer-paid)');
    const table = await this.prepareMarket(market).catch((e) => {
      this.opts.log.warn({ market, err: (e as Error).message }, 'lookup table not extended yet');
      return null;
    });
    return { market, record, signature: result.signature, status: 'confirmed', idempotent: false, lookup_table: table, slot: result.slot };
  }

  private mapFailure(e: unknown): ApiError {
    if (e instanceof ApiError) return e;
    if (e instanceof SimulationFailed) {
      const custom = JSON.stringify(e.err ?? null).match(/"Custom":(\d+)/);
      const code = custom ? Number(custom[1]) : null;
      const pm = code !== null && e.logs.some((l) => l.includes(PM_AMM_PROGRAM_ID)) ? PM_AMM_ERRORS[code] : undefined;
      this.opts.log.warn({ err: e.message, cu: e.unitsConsumed }, 'relay simulation failed (nothing sent)');
      return new ApiError(422, 'simulation_failed', pm ? `${pm} (notes are not spent)` : `${e.message} (notes are not spent)`, {
        program_error: code,
        logs: e.logs.slice(-12),
      });
    }
    if (e instanceof SendFailed) return new ApiError(502, 'send_failed', e.message, { signature: e.signature });
    if (e instanceof TxTooLarge) return new ApiError(500, 'tx_too_large', e.message);
    this.opts.log.error({ err: (e as Error).message }, 'relay failed');
    return new ApiError(500, 'relay_failed', 'the relay failed, the notes are not spent');
  }

  private transactIx(
    input: RelayInput,
    cfg: VeiledConfig,
    feeAccount: PublicKey,
    market: PmAmmMarket | null,
    record: MarketRecordInfo | null,
    creatorUsdc: PublicKey | null,
    recipientAta: PublicKey | null,
  ): TransactionInstruction {
    const p = this.opts.program;
    const a = input.args;
    const usdcMint = new PublicKey(cfg.usdcMint);
    const accounts: Record<string, PublicKey | undefined> = {
      relayer: this.feePayer,
      config: p.configPda,
      tree: new PublicKey(cfg.tree ?? p.treePda),
      nullifier1: p.nullifierPda(input.nf1),
      nullifier2: p.nullifierPda(input.nf2),
      authority: new PublicKey(cfg.authority ?? p.authorityPda),
      pool_usdc: new PublicKey(cfg.poolUsdc),
      treasury_usdc: new PublicKey(cfg.treasuryUsdc ?? p.treasuryUsdcPda),
      fee_recipient: feeAccount,
      collateral_mint: usdcMint,
      instructions_sysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      token_program: new PublicKey(TOKEN_PROGRAM_ID),
      system_program: SystemProgram.programId,
    };
    if (market && record) {
      Object.assign(accounts, {
        record: p.marketRecordPda(new PublicKey(market.address)),
        pool_yes: new PublicKey(record.poolYes),
        pool_no: new PublicKey(record.poolNo),
        pm_amm_program: new PublicKey(cfg.pmammProgram ?? PM_AMM_PROGRAM_ID),
        market: new PublicKey(market.address),
        yes_mint: new PublicKey(market.yesMint),
        no_mint: new PublicKey(market.noMint),
        market_vault: new PublicKey(market.vault),
        dao_usdc: new PublicKey(cfg.daoUsdc ?? getAssociatedTokenAddressSync(usdcMint, new PublicKey(PM_AMM_DAO), true)),
        creator_usdc: creatorUsdc ?? undefined,
      });
    }
    if (recipientAta) accounts.recipient_usdc = recipientAta;
    const bytes = (b: Uint8Array) => [...b];
    return p.buildInstruction('transact', accounts, {
      nf1: bytes(input.nf1),
      nf2: bytes(input.nf2),
      args: {
        proof: bytes(a.proof),
        root: bytes(a.root),
        change_commitment: bytes(a.changeCommitment),
        out_amount: new BN(a.outAmount.toString()),
        action: a.action,
        side: a.side,
        min_output: new BN(a.minOutput.toString()),
        fee: new BN(a.fee.toString()),
        mint_owner_blind: bytes(a.mintOwnerBlind),
        reveal_origin: a.revealOrigin,
        origin_out: bytes(a.originOut),
        valid_until: new BN(a.validUntil.toString()),
        recipient: a.recipient,
        new_memo: Buffer.from(a.newMemo),
        change_memo: Buffer.from(a.changeMemo),
      },
    });
  }

  /** Global entries + this market's entries, in one table (979 B transactions). */
  private async lookupTables(
    cfg: VeiledConfig,
    feeAccount: PublicKey,
    market: PmAmmMarket | null,
    record: MarketRecordInfo | null,
    creatorUsdc: PublicKey | null,
  ): Promise<AddressLookupTableAccount[]> {
    const global = [...this.opts.program.globalAccounts(cfg, feeAccount), new PublicKey(cfg.treasuryUsdc ?? this.opts.program.treasuryUsdcPda)];
    if (!market || !record) {
      const tables = await this.opts.alts.addresses();
      if (tables.length) return [await this.opts.alts.table(tables[0])];
      return [await this.opts.alts.ensureMarket('__global__', global, [])];
    }
    const keys = this.marketKeys(market, record, creatorUsdc);
    return [await this.opts.alts.ensureMarket(market.address, global, keys)];
  }

  marketKeys(market: PmAmmMarket, record: MarketRecordInfo, creatorUsdc: PublicKey | null): PublicKey[] {
    const m = new PublicKey(market.address);
    return [
      this.opts.program.marketRecordPda(m),
      new PublicKey(record.poolYes),
      new PublicKey(record.poolNo),
      m,
      new PublicKey(market.yesMint),
      new PublicKey(market.noMint),
      new PublicKey(market.vault),
      ...(creatorUsdc ? [creatorUsdc] : []),
    ];
  }

  /** Extends the lookup table with a registered market (indexer callback, registration); returns the table. */
  async prepareMarket(market: string): Promise<string | null> {
    const cfg = await this.opts.state.getConfig();
    if (!cfg) return null;
    const m = await this.opts.readMarket(market);
    const rec = await this.opts.state.getRecord(new PublicKey(market));
    if (!m || !rec) return null;
    const creator = await this.creatorUsdc(m, rec, cfg);
    const feeAccount = this.feeAccount(new PublicKey(cfg.usdcMint));
    const [table] = await this.lookupTables(cfg, feeAccount, m, rec, creator.address);
    return table?.key.toBase58() ?? null;
  }
}
