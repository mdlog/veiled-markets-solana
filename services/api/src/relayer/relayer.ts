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
  assetIdFromHash,
  deriveMarketPda,
  launchMath,
  marketState,
  minOutput,
  proposeLaunchIx,
  PM_AMM_DAO,
  PM_AMM_PROGRAM_ID,
  quoteSwap,
  TOKEN_PROGRAM_ID,
  type PmAmmMarket,
  type QuoteResponse,
  type RegisterMarketResponse,
  type RelayerActionFee,
  type RelayerFeesResponse,
  type RelayResponse,
} from '../sdk.js';
import { ApiError, badRequest, conflict, tooMany, unavailable } from '../util/errors.js';
import { hex } from '../util/bytes.js';
import { SlidingWindowLimiter } from '../util/rate-limit.js';
import { be32ToBig, extDataHash, originOf, type ProofVerifier } from '../veiled/ext.js';
import { buyCap } from '../markets/market-index.js';
import { ACTION, ACTION_NAMES, dedupe, MAX_FEE_CEILING, MAX_VALID_FOR, type MarketRecordInfo, type VeiledConfig, type VeiledProgram } from '../veiled/program.js';
import type { VeiledState } from '../veiled/state.js';
import type { AltManager } from './alt.js';
import { NULLIFIER_BYTES, TOKEN_ACCOUNT_BYTES, quoteRelayFee, type FeePolicy, type FeeQuote } from './fees.js';
import { FixedSolUsd, type SolUsdPrice, type SolUsdReading } from './sol-price.js';
import type { RelayInput } from './request.js';
import { cuLimitFor, isTransientRpcError, SendFailed, SimulationFailed, TxTooLarge, type TxSender } from './sender.js';
import {
  checkEvidenceOpen, checkLaunch, checkLaunchExit, checkLaunchMetadata, checkProposeMetadata, decidesAtProblem, checkTurboRound, checkVenueChain, checkVenueMarket, checkVenueShape, evaluateClaim,
  evaluateEvidenceClaim, evidenceWrongStake, parlayError, QUOTE_ACTION, quoteError, readParlayTicket, readTurboTarget, requireGlobals, requireItem, requirePot,
  requirePotMarket, slipError,
  VENUE_ERRORS, type VenuePlan, type VenueRelayDeps,
} from './venue.js';
import { checkSlip, type SlipCheck } from '../venue/parlay.js';
import {
  isEvidenceAction, isParlayAction, isTurboAction, isVenueAction, VENUE_ACTION, VENUE_ACTION_CODES, VENUE_ACTION_NAMES, VENUE_PAUSE, type VenueActionName,
} from '../venue/program.js';
import { quoteVenue, withSlippage, type VenueQuote } from '../venue/quote.js';

type Rpc = Pick<Connection, 'getBalance' | 'getAccountInfo' | 'getTokenAccountsByOwner'> & Partial<Pick<Connection, 'getMinimumBalanceForRentExemption'>>;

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
  /** The venue (actions 5–17); absent = those actions are refused with `venue_disabled`. */
  venue?: VenueRelayDeps;
  log: FastifyBaseLogger;
  clusterCode: number;
  fees: FeePolicy;
  /** The SOL/USD price fees are priced at (RELAYER_SOL_USD=pyth); absent = `fees.solUsd`, fixed. */
  solUsd?: SolUsdPrice;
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
  now?: () => number;
}

/** The lookup-table slot that holds the venue's shared entries (venue program, VenueConfig, vault; NEAR-PORT §2.4). */
export const VENUE_ALT_KEY = '__venue__';
export type QuoteAction = 'buy' | 'sell' | 'redeem' | 'withdraw' | VenueActionName;

/** evidence_commit / evidence_claim: the pot and item a quote was priced on. Amounts in micro-USDC, times in Unix seconds. */
export interface EvidenceQuoteInfo {
  /** The venue market id of the pot (decimal): the relay body's `evidence_market_id`. */
  market_id: string;
  /** The EvidencePot address. */
  pot: string;
  /** evidence_claim: the EvidenceItem quoted; evidence_commit: null (the item is the PDA of the market id and nf1). */
  item: string | null;
  /** The pot's stake: a commit pays exactly this (out_amount = stake + relayer_fee); a claim spends a note of it. */
  stake: string;
  /** Commits are taken while now < cutoff. */
  cutoff: number;
  /** evidence_commit: the relayer creates the item (its rent is in the fee). */
  creates_item_account: boolean;
  /** evidence_claim: what the venue pays before the relayer fee, and the winner it is paid on (0 = cancelled). */
  payout: string | null;
  winner: number | null;
  /** evidence_claim before the market is final: true, this is the item's advance (design §3.5); the claim pays the rest. */
  advance: boolean;
  /** evidence_claim: the advance the item already took ("0" when none); its note holds the stake less it. */
  prepaid: string | null;
}

/**
 * /v1/quote's answer: the SDK's QuoteResponse, whose `action` also names the evidence actions here (the SDK's
 * `ActionName` stops at parlay_claim), plus the evidence block of evidence_commit / evidence_claim.
 */
export type RelayQuote = Omit<QuoteResponse, 'action'> & { action: QuoteAction; evidence?: EvidenceQuoteInfo };

/** POST /v1/venue/launches, parsed: the stored text's hash and `propose_launch`'s terms (Unix seconds, micro-USDC). */
export interface LaunchProposal {
  metadataHash: Uint8Array;
  fundingDeadline: number;
  closeTs: number;
  resolutionDeadline: number;
  threshold: bigint;
}

/** What the relayer answers for a proposal it sent (the route adds the explorer link). */
export interface LaunchProposed {
  signature: string;
  market_id: string;
  launch: string;
  market: string;
  status: 'confirmed' | 'sent';
  slot?: number;
}

/** Compute units for `propose_launch` (a PDA creation and a 190-byte write); the sender tunes it to the simulation. */
const PROPOSE_LAUNCH_CU = 200_000;

/** §12 F-02: rollover is allowed in the last ROLLOVER_MARGIN leaves of the active tree (IDL constant). */
const DEFAULT_ROLLOVER_MARGIN = 131_072;
/** SOL the relayer needs for a rollover's rent (~0.466 SOL for the 66,880-byte tree), on top of RELAYER_REFUSE_SOL. */
const ROLLOVER_RESERVE_SOL = 0.6;

/** pm-AMM error codes worth naming to a user (6000+ are pm-AMM's; Veiled's own come from B's IDL). */
const PM_AMM_ERRORS: Record<number, string> = {
  6000: 'market already resolved',
  6002: 'market has expired',
  6005: 'swap output below min_output',
  6007: 'slippage tolerance exceeded',
  6004: 'insufficient liquidity',
};

/** Veiled program errors (§12 review fixes) a client acts on, by Anchor error name → [API code, message]. */
const VEILED_ERRORS: Record<string, [string, string]> = {
  FeeTooHigh: ['fee_too_high', "the fee is above the program's max_fee"],
  BuyTooLarge: ['buy_too_large', "this buy is above the market's per-buy cap (max_buy_bps of its vault): split it or buy less"],
  NotListed: ['market_not_listed', 'this market is not listed for new buys'],
  TreeMismatch: ['tree_mismatch', 'the tree accounts do not match tree_id or the active tree: sync the tree and prove again'],
  TreeFull: ['tree_full', 'the active tree is full; the relayer is rolling it over, try again shortly'],
  BadFeeRecipient: ['bad_fee_recipient', 'the fee recipient must be Treasury USDC: prove again with fee_account from /v1/config'],
  AmountTooSmall: ['amount_too_small', 'the amount is below the program minimum'],
  Expired: ['expired', 'valid_until has passed: prove again'],
  ValidityTooLong: ['valid_until_too_far', 'valid_until is more than MAX_VALID_FOR (3600 s) ahead: prove again'],
  BadProofEncoding: ['invalid_proof', 'the proof is not a valid 128-byte compressed proof'],
};

export class RelayService {
  paused: boolean;
  private inflight = 0;
  private balance: { at: number; sol: number } | null = null;
  private alerted = false;
  private readonly nfLimiter: SlidingWindowLimiter;
  private readonly registerBudget: SlidingWindowLimiter;
  private readonly registering = new Map<string, Promise<RegisterMarketResponse>>();
  /** Launch proposals in flight, by metadata hash: a second one for the same text waits for nothing and is refused. */
  private readonly proposing = new Set<string>();
  private advancing: Promise<string | null> | null = null;
  lastRelay: { at: number; signature: string | null; status: string } | null = null;
  private readonly price: SolUsdPrice;

  constructor(readonly opts: RelayerOptions) {
    this.paused = opts.paused;
    this.price = opts.solUsd ?? new FixedSolUsd(opts.fees.solUsd);
    this.nfLimiter = new SlidingWindowLimiter(opts.nullifierPer10Min, 600_000);
    this.registerBudget = new SlidingWindowLimiter(opts.registrationsPerHour ?? 30, 3_600_000);
  }

  get feePayer(): PublicKey {
    return this.opts.payer.publicKey;
  }

  private nowSec(): number {
    return this.opts.now ? this.opts.now() : Math.floor(Date.now() / 1000);
  }

  /**
   * The token account fees are paid into (bound by every proof as fee_recipient): Treasury USDC, the `["treasury"]`
   * PDA (§12 F-01). The program refuses any other. The operator is reimbursed from Treasury off-chain.
   */
  feeAccount(cfg?: VeiledConfig | null): PublicKey {
    return new PublicKey(cfg?.treasuryUsdc ?? this.opts.program.treasuryUsdcPda);
  }

  /** The SOL/USD price quotes use now, and where it came from. */
  solUsd(): Promise<SolUsdReading> {
    return this.price.current();
  }

  /** The fee policy at the price a quote uses now. */
  private async quotePolicy(): Promise<FeePolicy> {
    return { ...this.opts.fees, ...(await this.clusterRent()), solUsd: (await this.price.current()).usd };
  }

  private rentRead: { at: number; v: Pick<FeePolicy, 'nullifierRentLamports' | 'tokenAccountRentLamports'> } | null = null;

  /**
   * What the cluster charges in rent for a nullifier PDA and a token account (read hourly). Until a read succeeds, the
   * original rate, which is higher: a quote may overcharge, never undercharge.
   */
  private async clusterRent(): Promise<Pick<FeePolicy, 'nullifierRentLamports' | 'tokenAccountRentLamports'>> {
    if (this.rentRead && Date.now() - this.rentRead.at < 3_600_000) return this.rentRead.v;
    const read = this.opts.rpc.getMinimumBalanceForRentExemption?.bind(this.opts.rpc);
    if (!read) return {};
    try {
      const [nullifier, token] = await Promise.all([read(NULLIFIER_BYTES, 'confirmed'), read(TOKEN_ACCOUNT_BYTES, 'confirmed')]);
      if (!(nullifier > 0 && token > 0)) return this.rentRead?.v ?? {};
      this.rentRead = { at: Date.now(), v: { nullifierRentLamports: nullifier, tokenAccountRentLamports: token } };
      return this.rentRead.v;
    } catch {
      return this.rentRead?.v ?? {};
    }
  }

  /** The program's fee ceiling (§12 F-01); MAX_FEE_CEILING on a program without `max_fee`. */
  maxFee(cfg: VeiledConfig | null): bigint {
    return cfg?.maxFee ?? BigInt(this.opts.program.constant('MAX_FEE_CEILING') ?? MAX_FEE_CEILING);
  }

  private get maxValidFor(): number {
    return this.opts.program.constant('MAX_VALID_FOR') ?? MAX_VALID_FOR;
  }

  /** USDC in a pm-AMM market vault (what the BUY cap is measured against, read before the swap). */
  private async vaultUsdc(m: PmAmmMarket): Promise<bigint | null> {
    const info = await this.opts.rpc.getAccountInfo(new PublicKey(m.vault), 'confirmed');
    return info && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : null;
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

  async quote(q: {
    action: QuoteAction;
    market?: string;
    side?: number;
    amount: bigint;
    slippageBps: number;
    recipient?: string;
    /** parlay_buy: the slip, 2–4 legs `(market id, outcome)` in order. */
    legs?: { marketId: bigint; outcome: number }[];
  }): Promise<RelayQuote> {
    if (q.action in VENUE_ACTION_CODES) {
      const a = q.action as VenueActionName;
      const code = VENUE_ACTION_CODES[a];
      if (isParlayAction(code)) return this.quoteParlayAction({ ...q, action: a });
      if (isEvidenceAction(code)) return this.quoteEvidenceAction({ ...q, action: a });
      return isTurboAction(code) ? this.quoteTurboAction({ ...q, action: a }) : this.quoteVenueAction({ ...q, action: a });
    }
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
    let listed: boolean | null = null;
    let cap: bigint | null = null;
    if (q.action !== 'withdraw') {
      if (!q.market) throw badRequest('market_required', 'market is required for buy, sell and redeem');
      if (q.side !== 1 && q.side !== 2) throw badRequest('bad_side', 'side must be 1 (YES) or 2 (NO)');
      m = await this.opts.readMarket(q.market);
      if (!m) throw badRequest('not_a_market', 'not a pm-AMM market');
      const rec = cfg ? await this.opts.state.getRecord(new PublicKey(q.market)).catch(() => null) : null;
      listed = rec ? rec.listed : null;
      if (cfg && (q.action === 'buy' || q.action === 'sell')) {
        if ((await this.creatorUsdc(m, rec, cfg)).missing) createAtas = 1;
      }
      if (q.action === 'buy') cap = buyCap(cfg?.maxBuyBps, await this.vaultUsdc(m).catch(() => null));
    } else if (q.recipient && usdcMint) {
      const ata = getAssociatedTokenAddressSync(usdcMint, new PublicKey(q.recipient), true);
      if (!(await this.opts.rpc.getAccountInfo(ata, 'confirmed'))) createAtas = 1;
    }
    const fq = quoteRelayFee(await this.quotePolicy(), { onchainMinFee, createAtas, ed25519Signatures: q.action === 'withdraw' ? 1 : 0 });
    // Never more than the program's max_fee (§12 F-01): fees go to Treasury, which reimburses the operator, so a
    // network cost above the ceiling is absorbed rather than refused (an exit must never be priced out).
    const maxFee = this.maxFee(cfg);
    const fee = fq.fee > maxFee ? maxFee : fq.fee;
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
      sol_usd: fq.solUsd,
      creates_token_account: createAtas > 0,
      price_before: priceBefore,
      price_after: priceAfter,
      avg_price: avg,
      fee_recipient: cfg ? this.feeAccount(cfg).toBase58() : null,
      valid_until_suggested: this.nowSec() + Math.min(600, this.maxValidFor - 60),
      max_fee: cfg ? maxFee.toString() : null,
      listed,
      buy_cap: cap === null ? null : cap.toString(),
    };
  }

  /**
   * /v1/quote for a venue action (5–11): the relayer fee (with the action's CU limit, and the new Market's rent for
   * mkt_create) and, on the live Market account, what the venue returns. `amount` is the note amount the proof releases
   * (out_amount): USDC for mkt_buy / lp_add / mkt_create (the fee comes off it), shares or LP units otherwise (the fee
   * comes off the USDC proceeds).
   */
  private async quoteVenueAction(q: { action: VenueActionName; market?: string; side?: number; amount: bigint; slippageBps: number }): Promise<RelayQuote> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const action = VENUE_ACTION_CODES[q.action];
    const now = this.nowSec();
    const [cfg, vcfg] = await Promise.all([this.opts.state.getConfig().catch(() => null), venue.state.getConfig(true).catch(() => null)]);
    const create = action === VENUE_ACTION.MKT_CREATE;
    const rent = create ? await venue.state.marketRentLamports() : 0;
    const fq = quoteRelayFee(await this.quotePolicy(), { onchainMinFee: cfg?.minFee, cuLimit: cuLimitFor(action, this.opts.fees.cuLimit), marketRentLamports: rent });
    const maxFee = this.maxFee(cfg);
    // The fee is capped at the program's max_fee (exits are never priced out, §12 F-01); for a new market the cap may
    // cut the margin, never the network cost: when the rent alone exceeds max_fee the relayer does not create it.
    if (create && fq.networkUsdc > maxFee) throw createAboveMax(fq.networkUsdc, maxFee, 'creating a market');
    const fee = fq.fee > maxFee ? maxFee : fq.fee;
    const spends = action === VENUE_ACTION.MKT_BUY || action === VENUE_ACTION.LP_ADD || create;
    if (spends && q.amount <= fee) throw badRequest('amount_too_small', `amount must exceed the relayer fee (${fee})`);
    let expected: bigint;
    let minOut = 0n;
    let vq: VenueQuote | null = null;
    let cap: bigint | null = null;
    if (create) {
      if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
      if (vcfg.paused & VENUE_PAUSE.CREATE) throw badRequest('venue_paused', 'market creation is paused on the venue');
      // A new market's LP units equal its liquidity: out_amount − relayer fee − the venue's creation fee (booked into
      // the market's fee pot). The proof's min_output for mkt_create is packCreateTimes(close_ts, resolution_deadline),
      // not a slippage bound.
      expected = q.amount - fee - vcfg.creationFee;
      if (expected < vcfg.minLiquidity) {
        throw badRequest(
          'below_min_liquidity',
          `a market needs at least ${vcfg.minLiquidity} micro-USDC of liquidity (amount − relayer fee − creation fee ${vcfg.creationFee})`,
          { min_liquidity: vcfg.minLiquidity.toString(), creation_fee: vcfg.creationFee.toString() },
        );
      }
    } else {
      if (!q.market) throw badRequest('market_required', 'market (the venue Market account) is required');
      if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
      const read = await venue.state.readMarket(new PublicKey(q.market));
      if (read.kind === 'missing') throw badRequest('market_not_found', 'no venue market at this address');
      if (read.kind === 'foreign') throw badRequest('not_a_venue_market', `this account is not a venue market (${read.reason})`);
      const m = read.market;
      const lp = action === VENUE_ACTION.LP_ADD || action === VENUE_ACTION.LP_WITHDRAW;
      checkVenueMarket(vcfg, m, action, now, this.opts.marketEndMarginSec);
      try {
        // lp_withdraw: `side` is the LP class (0 regular, 1 founder), priced with the founder tranche.
        vq = quoteVenue(m, vcfg, {
          action: QUOTE_ACTION[action]!,
          outcome: lp ? null : (q.side ?? null),
          amountIn: spends ? q.amount - fee : q.amount,
          now,
          ...(action === VENUE_ACTION.LP_WITHDRAW ? { lpClass: q.side ?? 0 } : {}),
        });
      } catch (e) {
        throw quoteError(e);
      }
      if (!spends && vq.out <= fee) {
        throw badRequest('proceeds_below_fee', `this action releases ${vq.out} micro-USDC, not more than the relayer fee (${fee})`, {
          expected_proceeds: vq.out.toString(),
          fee: fee.toString(),
        });
      }
      expected = spends ? vq.out : vq.out - fee;
      if (action === VENUE_ACTION.MKT_SELL) minOut = withSlippage(vq.gross ?? 0n, q.slippageBps);
      else if (action !== VENUE_ACTION.MKT_REDEEM && action !== VENUE_ACTION.MKT_REFUND) minOut = withSlippage(vq.out, q.slippageBps);
      if (action === VENUE_ACTION.MKT_BUY) cap = (BigInt(vcfg.maxBuyBps) * m.reserves.reduce((x, y) => x + y, 0n)) / 10_000n;
    }
    const side = vq?.outcome ?? null;
    return {
      action: q.action,
      market: create ? null : (q.market ?? null),
      side,
      amount: q.amount.toString(),
      expected_output: expected.toString(),
      min_output: minOut.toString(),
      slippage_bps: q.slippageBps,
      relayer_fee: fee.toString(),
      pmamm_fee: '0',
      venue_fee: vq ? (vq.fees.protocol + vq.fees.creator + vq.fees.lp).toString() : '0',
      network_rent_lamports: fq.rentLamports.toString(),
      network_fee_lamports: fq.txFeeLamports.toString(),
      network_cost_usdc: fq.networkUsdc.toString(),
      relayer_margin_usdc: (fee - fq.networkUsdc).toString(),
      sol_usd: fq.solUsd,
      creates_token_account: false,
      creates_market_account: create,
      price_before: vq && side ? vq.pricesBefore[side - 1]! / 10_000 : null,
      price_after: vq && side ? vq.pricesAfter[side - 1]! / 10_000 : null,
      avg_price: vq?.avgPrice ?? null,
      fee_recipient: cfg ? this.feeAccount(cfg).toBase58() : null,
      valid_until_suggested: now + Math.min(600, this.maxValidFor - 60),
      max_fee: cfg ? maxFee.toString() : null,
      listed: null,
      buy_cap: cap === null ? null : cap.toString(),
      cu_limit: cuLimitFor(action, this.opts.fees.cuLimit),
    };
  }

  /**
   * /v1/quote for a turbo action (12 bet, 13 claim) on the live TurboRound (`market`): the relayer fee (the action's
   * CU limit, the min-fee floor) and what the venue does. `amount` is the note amount the proof releases: USDC for a
   * bet (the fee comes off it, the venue keeps 0.5 % and mints the rest as stake), the stake for a claim (the payout
   * is USDC, the fee comes out of it). Refuses what the relayer would refuse: a closed or unsettled round, a losing
   * side, a stake the side no longer owes, a payout not above the fee.
   */
  private async quoteTurboAction(q: { action: VenueActionName; market?: string; side?: number; amount: bigint; slippageBps: number }): Promise<RelayQuote> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const action = VENUE_ACTION_CODES[q.action];
    const bet = action === VENUE_ACTION.TURBO_BET;
    if (!q.market) throw badRequest('market_required', 'market (the TurboRound account) is required');
    if (q.side !== 1 && q.side !== 2) throw badRequest('bad_side', 'side must be 1 (UP) or 2 (DOWN)');
    const now = this.nowSec();
    const [cfg, vcfg] = await Promise.all([this.opts.state.getConfig().catch(() => null), venue.state.getConfig(true).catch(() => null)]);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    const cuLimit = cuLimitFor(action, this.opts.fees.cuLimit);
    const fq = quoteRelayFee(await this.quotePolicy(), { onchainMinFee: cfg?.minFee, cuLimit });
    const maxFee = this.maxFee(cfg);
    const fee = fq.fee > maxFee ? maxFee : fq.fee;
    if (bet && q.amount <= fee) throw badRequest('amount_too_small', `amount must exceed the relayer fee (${fee})`);
    // The alias (LAUNCH-DESIGN §4): a Launch takes pledges and withdrawals, a launched Market exits; a round is turbo's.
    const target = await readTurboTarget(venue.state, new PublicKey(q.market));
    const marginSec = this.opts.marketEndMarginSec;
    let t: { out: bigint; fee: bigint };
    if (target.kind === 'launch') {
      t = { ...checkLaunch(vcfg, target.launch, action, q.side, bet ? q.amount - fee : q.amount, { now, marginSec, hidden: venue.hidden }), fee: 0n };
      if (bet) await checkLaunchMetadata(venue, target.launch);
    } else if (target.kind === 'launched_market') {
      t = { ...checkLaunchExit(vcfg, target.market, action, q.side, q.amount, { now }), fee: 0n };
    } else {
      t = checkTurboRound(vcfg, target.round, action, q.side, bet ? q.amount - fee : q.amount, { now, marginSec });
    }
    if (!bet && t.out <= fee) {
      throw badRequest('proceeds_below_fee', `this claim pays ${t.out} micro-USDC, not more than the relayer fee (${fee})`, {
        expected_proceeds: t.out.toString(),
        fee: fee.toString(),
      });
    }
    return {
      action: q.action,
      market: q.market,
      side: q.side,
      amount: q.amount.toString(),
      // A bet mints its net stake (kind-4 units); a claim mints the payout less the relayer fee (USDC).
      expected_output: (bet ? t.out : t.out - fee).toString(),
      min_output: '0',
      slippage_bps: q.slippageBps,
      relayer_fee: fee.toString(),
      pmamm_fee: '0',
      venue_fee: t.fee.toString(),
      network_rent_lamports: fq.rentLamports.toString(),
      network_fee_lamports: fq.txFeeLamports.toString(),
      network_cost_usdc: fq.networkUsdc.toString(),
      relayer_margin_usdc: (fee - fq.networkUsdc).toString(),
      sol_usd: fq.solUsd,
      creates_token_account: false,
      creates_market_account: false,
      price_before: null,
      price_after: null,
      avg_price: null,
      fee_recipient: cfg ? this.feeAccount(cfg).toBase58() : null,
      valid_until_suggested: now + Math.min(600, this.maxValidFor - 60),
      max_fee: cfg ? maxFee.toString() : null,
      listed: null,
      buy_cap: null,
      cu_limit: cuLimit,
    };
  }

  /**
   * The relayer fee of a venue action now: the action's CU limit, the account it creates (MKT_CREATE's Market,
   * PARLAY_BUY's Ticket), the min-fee floors, capped at the program's max_fee. An account the relayer would pay more for
   * than max_fee is not created (503 create_fee_above_max).
   */
  async venueRelayFee(
    action: number,
    rentLamports?: number,
  ): Promise<{ fee: bigint; fq: FeeQuote; maxFee: bigint; feeRecipient: string | null; cuLimit: number }> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const cfg = await this.opts.state.getConfig().catch(() => null);
    const created =
      action === VENUE_ACTION.MKT_CREATE
        ? await venue.state.marketRentLamports()
        : action === VENUE_ACTION.PARLAY_BUY
          ? await venue.state.ticketRentLamports()
          : action === VENUE_ACTION.EVIDENCE_COMMIT
            ? await venue.state.itemRentLamports()
            : 0;
    // `rentLamports`: rent the transaction makes the relayer pay beyond a created account (an advance that grows an item
    // older than the advance). Like any fee it is capped at max_fee; only a created account is refused above it.
    const rent = created + (rentLamports ?? 0);
    const cuLimit = cuLimitFor(action, this.opts.fees.cuLimit);
    const fq = quoteRelayFee(await this.quotePolicy(), { onchainMinFee: cfg?.minFee, cuLimit, marketRentLamports: rent });
    const maxFee = this.maxFee(cfg);
    if (created > 0 && fq.networkUsdc > maxFee) throw createAboveMax(fq.networkUsdc, maxFee, createsWhat(action));
    return { fee: fq.fee > maxFee ? maxFee : fq.fee, fq, maxFee, feeRecipient: cfg ? this.feeAccount(cfg).toBase58() : null, cuLimit };
  }

  /**
   * GET /v1/relayer/fees: every action's fee now, priced as its quote would be (the action's CU limit, the account it
   * creates, the floors, the max_fee cap), with no market and no amount. A token account the relayer would create (a
   * withdrawal to a wallet without one, a pm-AMM creator without one) is not in it: the quote adds that rent.
   */
  async feeTable(): Promise<RelayerFeesResponse> {
    const [cfg, price] = await Promise.all([this.opts.state.getConfig().catch(() => null), this.price.current()]);
    const venue = this.opts.venue;
    const [marketRent, ticketRent, itemRent] = venue
      ? await Promise.all([venue.state.marketRentLamports(), venue.state.ticketRentLamports(), venue.state.itemRentLamports()])
      : [0, 0, 0];
    const policy = { ...this.opts.fees, ...(await this.clusterRent()), solUsd: price.usd };
    const maxFee = this.maxFee(cfg);
    const row = (action: number, created = 0): RelayerActionFee => {
      const fq = quoteRelayFee(policy, {
        onchainMinFee: cfg?.minFee,
        ed25519Signatures: action === ACTION.WITHDRAW ? 1 : 0,
        cuLimit: cuLimitFor(action, this.opts.fees.cuLimit),
        marketRentLamports: created,
      });
      return {
        fee: (fq.fee > maxFee ? maxFee : fq.fee).toString(),
        network_cost_usdc: fq.networkUsdc.toString(),
        rent_lamports: fq.rentLamports.toString(),
        tx_fee_lamports: fq.txFeeLamports.toString(),
        refused: created > 0 && fq.networkUsdc > maxFee ? 'create_fee_above_max' : null,
      };
    };
    const actions: Record<string, RelayerActionFee> = {};
    for (const code of [ACTION.BUY, ACTION.SELL, ACTION.REDEEM, ACTION.WITHDRAW]) actions[ACTION_NAMES[code]!] = row(code);
    if (venue) {
      const created: Record<number, number> = { [VENUE_ACTION.MKT_CREATE]: marketRent, [VENUE_ACTION.PARLAY_BUY]: ticketRent, [VENUE_ACTION.EVIDENCE_COMMIT]: itemRent };
      for (const [name, code] of Object.entries(VENUE_ACTION_CODES)) actions[name] = row(code, created[code] ?? 0);
    }
    const floor = cfg?.minFee !== undefined && cfg.minFee > this.opts.fees.minFee ? cfg.minFee : this.opts.fees.minFee;
    return {
      sol_usd: price.usd,
      sol_usd_source: price.source,
      sol_usd_publish_time: price.publishTime,
      margin_bps: this.opts.fees.marginBps,
      min_fee: floor.toString(),
      max_fee: cfg ? maxFee.toString() : null,
      actions,
    };
  }

  /**
   * /v1/quote for a parlay action. parlay_buy: `amount` is the USDC note amount (out_amount); the stake is it less the
   * relayer fee (which includes the Ticket's rent), priced on the legs read now (K-1) with every check PARLAY_BUY
   * makes; the minted note holds the payout. parlay_claim: `market` is the Ticket and `amount` its whole note (the
   * payout); the claim settles every leg on use and pays the payout less the win fee (or the stake back), less the
   * relayer fee.
   */
  private async quoteParlayAction(q: {
    action: VenueActionName;
    market?: string;
    amount: bigint;
    slippageBps: number;
    legs?: { marketId: bigint; outcome: number }[];
  }): Promise<RelayQuote> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const action = VENUE_ACTION_CODES[q.action];
    const buy = action === VENUE_ACTION.PARLAY_BUY;
    const now = this.nowSec();
    const vcfg = await venue.state.getConfig(true).catch(() => null);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    const r = await this.venueRelayFee(action);
    const fee = r.fee;
    let expected: bigint;
    let minOut = 0n;
    let venueFee = 0n;
    if (buy) {
      if (!q.legs) throw badRequest('parlay_legs_required', 'legs (2–4 `market_id:outcome` pairs, in slip order) are required for parlay_buy');
      if (q.amount <= fee) throw badRequest('amount_too_small', `amount must exceed the relayer fee (${fee})`);
      const c = await this.checkParlaySlip(vcfg, q.legs, q.amount - fee, 0n, now);
      if (c.refusal) throw slipError(c);
      expected = c.quote!.payout;
      minOut = withSlippage(expected, q.slippageBps);
    } else {
      if (!q.market) throw badRequest('market_required', 'market (the Ticket account) is required');
      const t = await readParlayTicket(venue.state, new PublicKey(q.market));
      if (t.claimed) throw parlayError('ParlayAlreadyClaimed');
      if (q.amount !== t.payout) throw parlayError('ParlayWrongAmount', { payout: t.payout.toString() });
      const c = await evaluateClaim(venue, vcfg, t, now);
      if (c.paid <= fee) {
        throw badRequest('proceeds_below_fee', `this claim pays ${c.paid} micro-USDC, not more than the relayer fee (${fee})`, {
          expected_proceeds: c.paid.toString(),
          fee: fee.toString(),
        });
      }
      expected = c.paid - fee;
      venueFee = c.fee;
    }
    return {
      action: q.action,
      market: buy ? null : (q.market ?? null),
      side: buy ? q.legs!.length : 0,
      amount: q.amount.toString(),
      // A buy mints the ticket note (its payout); a claim mints USDC less the relayer fee.
      expected_output: expected.toString(),
      min_output: minOut.toString(),
      slippage_bps: q.slippageBps,
      relayer_fee: fee.toString(),
      pmamm_fee: '0',
      venue_fee: venueFee.toString(),
      network_rent_lamports: r.fq.rentLamports.toString(),
      network_fee_lamports: r.fq.txFeeLamports.toString(),
      network_cost_usdc: r.fq.networkUsdc.toString(),
      relayer_margin_usdc: (fee - r.fq.networkUsdc).toString(),
      sol_usd: r.fq.solUsd,
      creates_token_account: false,
      creates_market_account: false,
      creates_ticket_account: buy,
      price_before: null,
      price_after: null,
      avg_price: null,
      fee_recipient: r.feeRecipient,
      valid_until_suggested: now + Math.min(600, this.maxValidFor - 60),
      max_fee: r.feeRecipient ? r.maxFee.toString() : null,
      listed: null,
      buy_cap: null,
      cu_limit: r.cuLimit,
    };
  }

  /**
   * /v1/quote for an evidence action. evidence_commit: `market` is the EvidencePot; `amount` is its stake (or the
   * out_amount, stake + relayer fee); the answer's `amount` is the out_amount to prove (the venue takes exactly the
   * stake) and the minted kind-7 note holds the stake. The fee includes the new item's rent. evidence_claim: `market`
   * is the EvidenceItem and `amount` the units to spend: on a final market the whole rest of its note (the stake less any
   * advance), and the claim settles the market on use and pays the score-scaled amount (or the stake back) less the
   * advance; before it, exactly the item's advance (`/v1/evidence` item `advance`), paid now. Both less the relayer
   * fee (an advance on an item older than the advance also pays its 8-byte growth). Both refuse what the relay would.
   */
  private async quoteEvidenceAction(q: { action: VenueActionName; market?: string; amount: bigint; slippageBps: number }): Promise<RelayQuote> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const action = VENUE_ACTION_CODES[q.action];
    const commit = action === VENUE_ACTION.EVIDENCE_COMMIT;
    if (!q.market) {
      throw badRequest('market_required', commit ? 'market (the EvidencePot account) is required for evidence_commit' : 'market (the EvidenceItem account) is required for evidence_claim');
    }
    const now = this.nowSec();
    const vcfg = await venue.state.getConfig(true).catch(() => null);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    let r = await this.venueRelayFee(action);
    let fee = r.fee;
    let out: bigint;
    let expected: bigint;
    let evidence: EvidenceQuoteInfo;
    if (commit) {
      const pot = requirePot(await venue.state.readEvidencePot(new PublicKey(q.market)));
      const read = await venue.state.readEvidence(pot.marketId, null);
      checkEvidenceOpen(pot, requirePotMarket(read.market), now, this.opts.marketEndMarginSec);
      if (q.amount !== pot.stake && q.amount !== pot.stake + fee) {
        throw evidenceWrongStake(pot.stake, 'amount must be the pot\'s stake', { out_amount: (pot.stake + fee).toString() });
      }
      out = pot.stake + fee;
      expected = pot.stake;
      evidence = {
        market_id: pot.marketId.toString(), pot: pot.address.toBase58(), item: null, stake: pot.stake.toString(), cutoff: Number(pot.cutoff),
        creates_item_account: true, payout: null, winner: null, advance: false, prepaid: null,
      };
    } else {
      const itemRead = await venue.state.readEvidenceItem(new PublicKey(q.market));
      const item = requireItem(itemRead);
      const read = await venue.state.readEvidence(item.marketId, null);
      const pot = requirePot(read.pot);
      const c = evaluateEvidenceClaim(vcfg, pot, item, requirePotMarket(read.market), q.amount, now);
      // An advance on an item committed before the advance existed grows it: the relayer pays that rent too.
      const grow = c.advance && itemRead.kind === 'item' ? await venue.state.itemGrowLamports(itemRead.bytes) : 0;
      if (grow > 0) {
        r = await this.venueRelayFee(action, grow);
        fee = r.fee;
      }
      if (c.paid <= fee) {
        throw badRequest('proceeds_below_fee', `this claim pays ${c.paid} micro-USDC, not more than the relayer fee (${fee})`, {
          expected_proceeds: c.paid.toString(),
          fee: fee.toString(),
        });
      }
      out = q.amount;
      expected = c.paid - fee;
      evidence = {
        market_id: pot.marketId.toString(), pot: pot.address.toBase58(), item: q.market, stake: item.stake.toString(), cutoff: Number(pot.cutoff),
        creates_item_account: false, payout: c.paid.toString(), winner: c.advance ? null : c.winner, advance: c.advance,
        prepaid: item.prepaid.toString(),
      };
    }
    return {
      action: q.action,
      market: q.market,
      side: 0,
      // The out_amount to prove: the stake plus the fee for a commit, the whole note for a claim.
      amount: out.toString(),
      // A commit mints the kind-7 note of the stake; a claim mints USDC less the relayer fee.
      expected_output: expected.toString(),
      min_output: '0',
      slippage_bps: q.slippageBps,
      relayer_fee: fee.toString(),
      pmamm_fee: '0',
      venue_fee: '0',
      network_rent_lamports: r.fq.rentLamports.toString(),
      network_fee_lamports: r.fq.txFeeLamports.toString(),
      network_cost_usdc: r.fq.networkUsdc.toString(),
      relayer_margin_usdc: (fee - r.fq.networkUsdc).toString(),
      sol_usd: r.fq.solUsd,
      creates_token_account: false,
      creates_market_account: false,
      creates_ticket_account: false,
      price_before: null,
      price_after: null,
      avg_price: null,
      fee_recipient: r.feeRecipient,
      valid_until_suggested: now + Math.min(600, this.maxValidFor - 60),
      max_fee: r.feeRecipient ? r.maxFee.toString() : null,
      listed: null,
      buy_cap: null,
      cu_limit: r.cuLimit,
      evidence,
    };
  }

  /**
   * A slip as PARLAY_BUY would see it now: ParlayGlobals and the legs (`["market", id]`) read in one call, priced on
   * the K-1 reserves of that slot, every check in the program's order (venue/parlay.ts `checkSlip`).
   */
  async checkParlaySlip(vcfg: Parameters<typeof checkSlip>[0]['cfg'], legs: readonly { marketId: bigint; outcome: number }[], stake: bigint, minPayout: bigint, now: number): Promise<SlipCheck & { slot: number }> {
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    const read = await venue.state.readSlip(legs.map((l) => venue.program.marketPda(l.marketId)));
    const g = requireGlobals(read.globals);
    const slip = legs.map((l, i) => {
      const r = read.legs[i]!;
      return { marketId: l.marketId, outcome: l.outcome, market: r.kind === 'market' ? r.market : null };
    });
    return { ...checkSlip({ cfg: vcfg, g, legs: slip, stake, minPayout, now, slot: read.slot, marginSec: this.opts.marketEndMarginSec }), slot: read.slot };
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
    const venue = isVenueAction(action);
    if (input.legs && !venue) throw badRequest('unexpected_legs', 'only PARLAY_BUY carries legs');
    if (input.evidenceMarketId !== null && !isEvidenceAction(action)) {
      throw badRequest('unexpected_evidence_market_id', 'only EVIDENCE_COMMIT and EVIDENCE_CLAIM carry evidence_market_id');
    }
    if (venue) {
      if (!this.opts.venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
      checkVenueShape(input);
    } else if (isWithdraw) {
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
    // §12 I-07: a proof cannot be held for later use beyond MAX_VALID_FOR.
    if (args.validUntil > BigInt(now + this.maxValidFor)) {
      throw badRequest('valid_until_too_far', `valid_until must be at most ${this.maxValidFor}s in the future`, { now, max_valid_for: this.maxValidFor });
    }
    // Amount rule (ARCHITECTURE §12): same unit for BUY/REDEEM/WITHDRAW (micro-USDC); a SELL's out_amount is shares,
    // so it only has to be > 0 here and its proceeds are checked against the fee once the market is read.
    if (venue) {
      // Checked with the venue's own amount rule in checkVenueShape.
    } else if (action === ACTION.SELL) {
      if (args.outAmount === 0n) throw badRequest('bad_amount', 'out_amount must be > 0');
    } else if (args.outAmount <= args.fee) {
      throw badRequest('bad_amount', 'out_amount must exceed the fee');
    }

    if ((await this.balanceSol()) < this.opts.refuseSol) {
      throw unavailable('relayer_underfunded', 'the relayer is out of funds, try again later');
    }
    if (this.inflight >= this.opts.maxInflight) throw unavailable('relayer_busy', 'the relayer is busy, try again shortly');

    // Chain state.
    let cfg = await this.config();
    const usdcMint = new PublicKey(cfg.usdcMint);
    const feeAccount = this.feeAccount(cfg);
    if (args.fee > this.maxFee(cfg)) {
      throw badRequest('fee_too_high', `fee must be at most ${this.maxFee(cfg)} micro-USDC (the program's max_fee)`, { max_fee: this.maxFee(cfg).toString() });
    }
    if (!this.opts.program.multiTree && args.treeId !== 0) throw badRequest('bad_tree', 'this program has a single tree (tree_id 0)');
    let market: PmAmmMarket | null = null;
    let record: MarketRecordInfo | null = null;
    let creator: { address: PublicKey; missing: boolean } | null = null;
    let venuePlan: VenuePlan | null = null;
    if (venue) {
      venuePlan = await checkVenueChain(this.opts.venue!, input, { now, marginSec: this.opts.marketEndMarginSec, sellGuardBps: this.opts.sellGuardBps ?? 100 });
    } else if (!isWithdraw) {
      const mk = input.market!;
      [market, record] = await Promise.all([this.opts.readMarket(mk.toBase58()), this.opts.state.getRecord(mk)]);
      if (!market) throw badRequest('not_a_market', 'market is not a pm-AMM market');
      if (!record) throw badRequest('market_not_registered', 'market is not registered with Veiled');
      if (market.collateralMint !== cfg.usdcMint) throw badRequest('wrong_collateral', 'market collateral is not the pool USDC');
      if (action === ACTION.BUY && !record.listed) {
        // §12 F-05: external markets are registered unlisted; the admin lists them after vetting. SELL/REDEEM never
        // depend on it.
        throw badRequest('market_not_listed', 'this market is not listed for new buys (an admin lists external markets after vetting them)');
      }
      if (action === ACTION.BUY && cfg.maxBuyBps !== null) {
        const amountIn = args.outAmount - args.fee;
        const vault = await this.vaultUsdc(market);
        if (vault === null) throw unavailable('market_unreadable', 'could not read the market vault, try again');
        if (amountIn * 10_000n > BigInt(cfg.maxBuyBps) * vault) {
          throw badRequest('buy_too_large', `this market accepts at most ${buyCap(cfg.maxBuyBps, vault)} micro-USDC per buy (${cfg.maxBuyBps / 100}% of its liquidity)`, {
            max_amount_in: buyCap(cfg.maxBuyBps, vault)!.toString(),
          });
        }
      }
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
    const cuLimit = cuLimitFor(action, this.opts.fees.cuLimit);
    // Priced at the lowest SOL/USD quoted within the grace window (sol-price.ts): the proof binds the quote's fee.
    const fq = quoteRelayFee({ ...this.opts.fees, ...(await this.clusterRent()), solUsd: await this.price.relayFloor() }, {
      onchainMinFee: cfg.minFee,
      createAtas,
      ed25519Signatures: isWithdraw ? 1 : 0,
      cuLimit,
      marketRentLamports: venuePlan?.marketRentLamports ?? 0,
    });
    const quoted = fq.fee;
    // Every action's fee is capped at max_fee (exits are never priced out, §12 F-01). MKT_CREATE: the cap may cut the
    // margin but never the network cost (the new Market's rent): above max_fee the relayer does not create it.
    // MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT create an account: above max_fee its rent alone would be a loss, so it
    // is not created.
    if (action === VENUE_ACTION.MKT_CREATE && fq.networkUsdc > this.maxFee(cfg)) throw createAboveMax(fq.networkUsdc, this.maxFee(cfg), 'creating a market');
    if ((action === VENUE_ACTION.PARLAY_BUY || action === VENUE_ACTION.EVIDENCE_COMMIT) && fq.networkUsdc > this.maxFee(cfg)) {
      throw createAboveMax(fq.networkUsdc, this.maxFee(cfg), createsWhat(action));
    }
    const required = quoted > this.maxFee(cfg) ? this.maxFee(cfg) : quoted;
    if (args.fee < required) throw badRequest('fee_too_low', `fee must be at least ${required} micro-USDC (see /v1/quote)`, { required: required.toString() });

    // Root and nullifiers against the chain (authoritative) and the index. The root must be in the ring of the
    // proof's own tree (args.tree_id), which may be a closed tree (§12 F-02: its notes stay spendable).
    const tree = await this.opts.state.getTree(true, args.treeId);
    const rootHex = hex(args.root);
    const knownRoots = tree ? tree.roots : await this.opts.repo.recentRoots(128, args.treeId);
    if (!knownRoots.includes(rootHex)) throw unknownRoot(args.treeId);
    // The active tree must have room for this pair; when it is full, roll over first (§12 F-02).
    let active = !this.opts.program.multiTree || args.treeId === cfg.activeTree ? tree : await this.opts.state.getTree(true);
    if (active && active.nextIndex + 2 > active.capacity) {
      await this.maybeAdvanceTree();
      cfg = await this.opts.state.getConfig(true) ?? cfg;
      active = await this.opts.state.getTree(true);
      if (!active || active.nextIndex + 2 > active.capacity) throw unavailable('tree_full', 'the active tree is full and the next one is not ready yet, try again shortly');
    } else if (active && active.nextIndex + this.rolloverMargin >= active.capacity) {
      void this.maybeAdvanceTree().catch(() => null);
    }
    const [spentDb, spentChain] = await Promise.all([
      this.opts.repo.spentNullifiers([nf1, nf2]),
      this.opts.state.spentOnChain([input.nf1, input.nf2]),
    ]);
    if (spentDb.size || spentChain.some(Boolean)) throw conflict('nullifier_spent', 'a note in this request is already spent');

    // The exact statement the program verifies (kind/asset/sub derived from action + market record).
    // Venue actions: the class comes from the action and the venue market (V1), as `veiled` derives it.
    const [kind, asset, sub] = venuePlan
      ? [venuePlan.kind, venuePlan.asset, venuePlan.sub]
      : action === ACTION.BUY || isWithdraw
        ? [1n, 1n, 0n]
        : [2n, record!.marketId, BigInt(args.side)];
    const ext = extDataHash({
      programId: this.opts.program.programId,
      cluster: this.opts.clusterCode,
      action,
      side: args.side,
      market: isWithdraw ? null : (venuePlan?.market ?? input.market),
      minOutput: args.minOutput,
      fee: args.fee,
      feeRecipient: feeAccount,
      // MKT_CREATE binds the metadata hash here (F2).
      recipient: isWithdraw ? args.recipient : (venuePlan?.extRecipient ?? null),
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
    const relayMarket = venuePlan?.market ?? input.market;
    if (!(await this.opts.repo.claimRelay({ id, nf1, nf2, action, market: relayMarket?.toBase58() ?? null }))) {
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
      const transactIx = this.transactIx(input, cfg, feeAccount, market, record, creator?.address ?? null, recipientAta, venuePlan);
      const alts = await this.lookupTables(cfg, feeAccount, market, record, creator?.address ?? null, args.treeId, !!venuePlan);
      const main = [...(attestationIx ? [attestationIx] : []), transactIx];

      // BUY/SELL swap on pm-AMM, whose CU depends on the second the transaction lands in: keep the full limit.
      const send = { tune: !(action === ACTION.BUY || action === ACTION.SELL) };
      let result;
      try {
        result = await this.opts.sender.run([...prep, ...main], alts, cuLimit, send);
      } catch (e) {
        if (!(e instanceof TxTooLarge) || !prep.length) throw e;
        // Too big with the token-account setup inline: create the accounts first, then relay.
        const pre = await this.opts.sender.run(prep, alts, 200_000);
        this.opts.log.info({ signature: pre.signature }, 'relayer created missing token accounts');
        result = await this.opts.sender.run(main, alts, cuLimit, send);
      }
      if (creator?.missing && market) await this.opts.repo.recordAtaCreation(creator.address.toBase58(), market.authority, cfg.usdcMint, result.signature);
      if (recipientMissing && recipientAta) await this.opts.repo.recordAtaCreation(recipientAta.toBase58(), args.recipient.toBase58(), cfg.usdcMint, result.signature);

      await this.opts.repo.updateRelay(id, { status: 'confirmed', signature: result.signature });
      this.lastRelay = { at: this.nowSec(), signature: result.signature, status: 'confirmed' };
      this.balance = null;
      this.opts.state.invalidateTree();
      if (venuePlan) this.opts.venue?.state.invalidateMarkets();
      this.opts.onSent?.(result.signature);
      // No IP, no request metadata: the log line carries only what the chain shows anyway.
      this.opts.log.info(
        { signature: result.signature, action: ACTION_NAMES[action] ?? VENUE_ACTION_NAMES[action], cu: result.unitsConsumed, bytes: result.size },
        'relayed',
      );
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

  // ---- crowd-seeded launches: propose_launch, signed and paid by the relayer (LAUNCH-DESIGN §1 step 1, §5) ----

  /**
   * `propose_launch` for a stored Yes/No text, signed and paid by the relayer (the Launch's rent, ~0.0022 SOL), so no
   * proposer wallet appears on chain. Every refusal comes before anything is signed, in this order: the relayer paused
   * or the venue off; the text (MKT_CREATE's rule: stored, passed the market standards where enforced, not hidden, two
   * outcomes); creation paused on the venue; a Market or a Launch already at the text's PDAs; the program's bounds on
   * the terms, with the land margin; a proposal of the same text in flight; the relayer's SOL. `budget` (the per-client
   * and daily limits) is taken last, just before the send, so a refused proposal uses none of it.
   */
  async proposeLaunch(p: LaunchProposal, o: { budget?: () => void } = {}): Promise<LaunchProposed> {
    if (this.paused) throw unavailable('relayer_paused', 'the relayer is paused by the operator');
    const venue = this.opts.venue;
    if (!venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    if (p.metadataHash.length !== 32 || p.metadataHash.every((b) => b === 0)) {
      throw badRequest('metadata_hash_required', 'metadata_hash must be the 32-byte hash of a stored text, not zero');
    }
    const hash = hex(p.metadataHash);
    const id = assetIdFromHash(p.metadataHash);
    const launch = venue.program.launchPda(id);
    const market = venue.program.marketPda(id);
    await checkProposeMetadata(venue, hash, id);

    const vcfg = await venue.state.getConfig(true).catch(() => null);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    if (vcfg.paused & VENUE_PAUSE.CREATE) throw badRequest('venue_paused', 'market creation (and with it a launch proposal) is paused on the venue');

    const taken = await venue.state.proposeTargets(market, launch);
    if (taken.launch) {
      throw conflict('launch_exists', 'a launch of this text already exists: pledge to it instead', { market_id: id.toString(), launch: launch.toBase58() });
    }
    if (taken.market) {
      throw conflict('market_exists', 'a market of this text already exists, so it cannot launch: trade it instead', { market_id: id.toString(), market: market.toBase58() });
    }

    const now = this.nowSec();
    const problem = launchMath.checkLaunchTerms(p, {
      now,
      marginSec: launchMath.LAUNCH_LAND_MARGIN_SEC,
      creationFee: vcfg.creationFee,
      voteWindow: vcfg.voteWindow,
      disputeWindow: vcfg.disputeWindow,
    });
    if (problem) throw termsRefusal(problem, now);
    // The text's decidesAt against the launch's own times, as MKT_CREATE checks it.
    const decides = decidesAtProblem(venue.metadataDecidesAt ? await venue.metadataDecidesAt(hash) : null, Number(p.closeTs), Number(p.resolutionDeadline));
    if (decides) {
      throw badRequest('bad_create_times', `bad create times: ${decides.message}`, {
        close_ts: Number(p.closeTs), resolution_deadline: Number(p.resolutionDeadline), ...decides.details,
      });
    }

    if (this.proposing.has(hash)) {
      throw conflict('launch_in_progress', 'a launch of this text is being proposed right now', { market_id: id.toString(), launch: launch.toBase58() });
    }
    this.proposing.add(hash);
    try {
      if ((await this.balanceSol()) < this.opts.refuseSol) throw unavailable('relayer_underfunded', 'the relayer is out of funds, try again later');
      o.budget?.();
      const ix = proposeLaunchIx({
        payer: this.feePayer,
        metadataHash: p.metadataHash,
        closeTs: BigInt(p.closeTs),
        resolutionDeadline: BigInt(p.resolutionDeadline),
        fundingDeadline: BigInt(p.fundingDeadline),
        threshold: p.threshold,
        programId: venue.program.programId,
      });
      const done = (signature: string, status: 'confirmed' | 'sent', slot?: number): LaunchProposed => ({
        signature, market_id: id.toString(), launch: launch.toBase58(), market: market.toBase58(), status, ...(slot !== undefined ? { slot } : {}),
      });
      let result;
      try {
        result = await this.opts.sender.run([ix], [], PROPOSE_LAUNCH_CU);
      } catch (e) {
        if (e instanceof SendFailed && !e.onChainError) {
          // Unknown outcome (timeout): reported as sent; the launch shows on /v1/venue/launches/:id once it lands.
          venue.state.invalidateMarkets();
          return done(e.signature, 'sent');
        }
        throw await this.proposeFailure(e, venue, market, launch, id);
      }
      this.balance = null;
      // The launches list is cached 5 s: drop it (and the account views) so the new launch shows at once.
      venue.state.invalidateMarkets();
      this.opts.onSent?.(result.signature);
      this.opts.log.info({ market_id: id.toString(), signature: result.signature }, 'proposed launch (relayer-paid)');
      return done(result.signature, 'confirmed', result.slot);
    } finally {
      this.proposing.delete(hash);
    }
  }

  /** A propose_launch the simulation or the chain refused: the program's error by name (VENUE_ERRORS), or a race lost. */
  private async proposeFailure(e: unknown, venue: VenueRelayDeps, market: PublicKey, launch: PublicKey, id: bigint): Promise<ApiError> {
    if (!(e instanceof SimulationFailed)) return this.mapFailure(e);
    const named = e.logs.map((l) => /Error Code: (\w+)\./.exec(l)?.[1]).find((n) => n && VENUE_ERRORS[n]);
    // Another proposal or an MKT_CREATE of the same text got there between the read and the simulation.
    const taken = await venue.state.proposeTargets(market, launch).catch(() => null);
    if (taken?.launch) return conflict('launch_exists', 'a launch of this text already exists: pledge to it instead', { market_id: id.toString(), launch: launch.toBase58() });
    if (taken?.market) return conflict('market_exists', 'a market of this text already exists, so it cannot launch: trade it instead', { market_id: id.toString(), market: market.toBase58() });
    this.opts.log.warn({ err: named ?? e.message, cu: e.unitsConsumed }, 'propose_launch simulation failed (nothing sent)');
    if (named) {
      const [code, text] = VENUE_ERRORS[named]!;
      return new ApiError(422, code, `${text} (nothing was sent)`, { anchor_error: named, logs: e.logs.slice(-12) });
    }
    return new ApiError(422, 'simulation_failed', `${e.message} (nothing was sent)`, { logs: e.logs.slice(-12) });
  }

  private mapFailure(e: unknown): ApiError {
    if (e instanceof ApiError) return e;
    if (e instanceof SimulationFailed) {
      const custom = JSON.stringify(e.err ?? null).match(/"Custom":(\d+)/);
      const code = custom ? Number(custom[1]) : null;
      // The tree moved on between our root check and the simulation: same plain answer as before sending.
      if (e.logs.some((l) => /Error Code: UnknownRoot\b/.test(l))) return unknownRoot(null);
      const named = e.logs.map((l) => /Error Code: (\w+)\./.exec(l)?.[1]).find((n) => n && (VEILED_ERRORS[n] || VENUE_ERRORS[n]));
      if (named) {
        const [apiCode, text] = VEILED_ERRORS[named] ?? VENUE_ERRORS[named];
        this.opts.log.warn({ err: named, cu: e.unitsConsumed }, 'relay simulation failed (nothing sent)');
        return new ApiError(422, apiCode, `${text} (notes are not spent)`, { program_error: code, anchor_error: named, logs: e.logs.slice(-12) });
      }
      const pm = code !== null && e.logs.some((l) => l.includes(PM_AMM_PROGRAM_ID)) ? PM_AMM_ERRORS[code] : undefined;
      this.opts.log.warn({ err: e.message, cu: e.unitsConsumed }, 'relay simulation failed (nothing sent)');
      return new ApiError(422, 'simulation_failed', pm ? `${pm} (notes are not spent)` : `${e.message} (notes are not spent)`, {
        program_error: code,
        logs: e.logs.slice(-12),
      });
    }
    if (e instanceof SendFailed) return new ApiError(502, 'send_failed', e.message, { signature: e.signature });
    if (e instanceof TxTooLarge) return new ApiError(500, 'tx_too_large', e.message);
    if (isTransientRpcError(e)) {
      // Rate limited or unreachable before anything was sent (build and simulate retry first).
      this.opts.log.warn({ err: (e as Error).message }, 'relay: RPC unavailable (nothing sent)');
      return unavailable('rpc_unavailable', 'the Solana RPC is rate limiting or unreachable; nothing was sent: try again shortly');
    }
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
    venuePlan: VenuePlan | null = null,
  ): TransactionInstruction {
    const p = this.opts.program;
    const a = input.args;
    const usdcMint = new PublicKey(cfg.usdcMint);
    // Optional accounts an action does not use are passed as None (null), exactly as B's `transactAccounts` does:
    // WITHDRAW names no market, mint or pm-AMM program; trades name no instructions sysvar or recipient account.
    const accounts: Record<string, PublicKey | null | undefined> = {
      relayer: this.feePayer,
      config: p.configPda,
      // §12 F-02: inserts go to the active tree; the root is checked in input_tree (the same key when equal).
      tree: p.activeTreeAddress(cfg),
      input_tree: p.multiTree ? p.treeAddress(a.treeId) : p.activeTreeAddress(cfg),
      nullifier1: p.nullifierPda(input.nf1),
      nullifier2: p.nullifierPda(input.nf2),
      authority: new PublicKey(cfg.authority ?? p.authorityPda),
      pool_usdc: new PublicKey(cfg.poolUsdc),
      // §12 F-01: fees go to Treasury USDC (the transact account formerly `relayer_usdc` is `treasury_usdc`).
      treasury_usdc: feeAccount,
      fee_recipient: feeAccount,
      token_program: new PublicKey(TOKEN_PROGRAM_ID),
      system_program: SystemProgram.programId,
      record: null, pool_yes: null, pool_no: null, pm_amm_program: null, market: null, collateral_mint: null,
      yes_mint: null, no_mint: null, market_vault: null, dao_usdc: null, creator_usdc: null, recipient_usdc: null,
      instructions_sysvar: a.action === ACTION.WITHDRAW ? SYSVAR_INSTRUCTIONS_PUBKEY : null,
      venue_market: null, venue_program: null, venue_config: null, venue_vault: null,
    };
    if (venuePlan) {
      // NEAR-PORT §2.2: the venue market (the new PDA for MKT_CREATE), the venue program (V5: `veiled` checks it is
      // the constant), VenueConfig (the venue PDA, the CPI's signer) and the vault.
      const v = this.opts.venue!.program;
      Object.assign(accounts, { venue_market: venuePlan.market, venue_program: v.programId, venue_config: v.configPda, venue_vault: v.vaultPda });
    }
    if (market && record) {
      Object.assign(accounts, {
        collateral_mint: usdcMint,
        record: p.marketRecordPda(new PublicKey(market.address)),
        pool_yes: new PublicKey(record.poolYes),
        pool_no: new PublicKey(record.poolNo),
        pm_amm_program: new PublicKey(cfg.pmammProgram ?? PM_AMM_PROGRAM_ID),
        market: new PublicKey(market.address),
        yes_mint: new PublicKey(market.yesMint),
        no_mint: new PublicKey(market.noMint),
        market_vault: new PublicKey(market.vault),
        dao_usdc: new PublicKey(cfg.daoUsdc ?? getAssociatedTokenAddressSync(usdcMint, new PublicKey(PM_AMM_DAO), true)),
        creator_usdc: creatorUsdc ?? null,
      });
    }
    if (recipientAta) accounts.recipient_usdc = recipientAta;
    const bytes = (b: Uint8Array) => [...b];
    const ix = p.buildInstruction('transact', accounts, {
      nf1: bytes(input.nf1),
      nf2: bytes(input.nf2),
      args: {
        proof: bytes(a.proof),
        root: bytes(a.root),
        tree_id: a.treeId,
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
    // Parlays: `[ParlayGlobals (w), legs …]` after the named accounts (Anchor remaining accounts, forwarded to the venue).
    for (const r of venuePlan?.remaining ?? []) ix.keys.push({ pubkey: r.pubkey, isSigner: false, isWritable: r.isWritable });
    return ix;
  }

  /** Global entries + this market's entries, in one table (979 B transactions). */
  private async lookupTables(
    cfg: VeiledConfig,
    feeAccount: PublicKey,
    market: PmAmmMarket | null,
    record: MarketRecordInfo | null,
    creatorUsdc: PublicKey | null,
    inputTree = cfg.activeTree,
    venue = false,
  ): Promise<AddressLookupTableAccount[]> {
    const p = this.opts.program;
    const global = [...p.globalAccounts(cfg, feeAccount), new PublicKey(cfg.treasuryUsdc ?? p.treasuryUsdcPda)];
    // After a rollover the tables lack the new active tree (and a proof may name a closed one): append on demand.
    const trees = dedupe([p.activeTreeAddress(cfg), ...(p.multiTree ? [p.treeAddress(inputTree)] : [])]);
    // Venue actions: the global entries plus the venue program, VenueConfig and the vault (one table, NEAR-PORT §2.4).
    // The venue Market stays a static key (one per market; MKT_CREATE's does not exist before the transaction).
    if (venue) return [await this.opts.alts.ensureMarket(VENUE_ALT_KEY, global, [...this.venueKeys(), ...trees])];
    if (!market || !record) return [await this.opts.alts.ensureMarket('__global__', global, trees)];
    const keys = [...this.marketKeys(market, record, creatorUsdc), ...trees];
    return [await this.opts.alts.ensureMarket(market.address, global, keys)];
  }

  /** The venue's shared lookup-table entries. */
  venueKeys(): PublicKey[] {
    const v = this.opts.venue?.program;
    return v ? [v.programId, v.configPda, v.vaultPda] : [];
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

  /**
   * The global lookup table (Config's accounts, Treasury, the active tree): created by the relayer (it pays and is
   * its authority) when none exists yet, extended with whatever it lacks. Used by WITHDRAW, which names no market;
   * a market's table starts from the same entries. Deployment bootstrap calls it (POST /v1/admin/alts/global).
   */
  async prepareGlobal(): Promise<{ address: string; entries: number } | null> {
    const cfg = await this.opts.state.getConfig(true);
    if (!cfg) return null;
    const [table] = await this.lookupTables(cfg, this.feeAccount(cfg), null, null, null);
    return table ? { address: table.key.toBase58(), entries: table.state.addresses.length } : null;
  }

  /**
   * The venue's lookup-table entries (venue program, VenueConfig, vault) in the relayer's table, created or extended
   * when missing: deployment bootstrap (POST /v1/admin/alts/venue), else the first venue relay does it.
   */
  async prepareVenue(): Promise<{ address: string; entries: number } | null> {
    if (!this.opts.venue) return null;
    const cfg = await this.opts.state.getConfig(true);
    if (!cfg) return null;
    const [table] = await this.lookupTables(cfg, this.feeAccount(cfg), null, null, null, cfg.activeTree, true);
    return table ? { address: table.key.toBase58(), entries: table.state.addresses.length } : null;
  }

  /** The table holding the venue entries, if one was prepared. */
  async venueAlt(): Promise<string | null> {
    return (await this.opts.repo.getMarketAlt(VENUE_ALT_KEY))?.alt ?? null;
  }

  /** Extends the lookup table with a registered market (indexer callback, registration); returns the table. */
  async prepareMarket(market: string): Promise<string | null> {
    const cfg = await this.opts.state.getConfig();
    if (!cfg) return null;
    const m = await this.opts.readMarket(market);
    const rec = await this.opts.state.getRecord(new PublicKey(market));
    if (!m || !rec) return null;
    const creator = await this.creatorUsdc(m, rec, cfg);
    const feeAccount = this.feeAccount(cfg);
    const [table] = await this.lookupTables(cfg, feeAccount, m, rec, creator.address);
    return table?.key.toBase58() ?? null;
  }

  // ---- tree rollover (§12 F-02) ----

  private get rolloverMargin(): number {
    return this.opts.program.constant('ROLLOVER_MARGIN') ?? DEFAULT_ROLLOVER_MARGIN;
  }

  /**
   * Rolls the active tree over when it is within ROLLOVER_MARGIN leaves of full: `advance_tree` grows the next tree
   * by TREE_GROWTH_STEP bytes per call (rent from the relayer) and the call that reaches TREE_ACCOUNT_SIZE
   * initializes it and makes it active, so one transaction carries the calls still needed. Accounts, sizes and the
   * margin come from the IDL. Returns the signature, or null when nothing was done. One at a time.
   */
  private treeTimer?: NodeJS.Timeout;

  /** Checks the active tree every `intervalSec` (deposits fill it too, without a relay). */
  startTreeWatch(intervalSec = 60): void {
    this.stopTreeWatch();
    this.treeTimer = setInterval(() => void this.maybeAdvanceTree().catch(() => null), intervalSec * 1000);
    this.treeTimer.unref?.();
  }

  stopTreeWatch(): void {
    if (this.treeTimer) clearInterval(this.treeTimer);
    this.treeTimer = undefined;
  }

  maybeAdvanceTree(): Promise<string | null> {
    if (this.advancing) return this.advancing;
    this.advancing = this.advanceTree().finally(() => {
      this.advancing = null;
    });
    return this.advancing;
  }

  private async advanceTree(): Promise<string | null> {
    try {
      return await this.advanceTreeOnce();
    } catch (e) {
      // TreeNotFull (someone else rolled over, or the margin moved), a race or RPC trouble: the next check retries.
      this.opts.log.warn({ err: (e as Error).message }, 'tree rollover not done');
      return null;
    }
  }

  /**
   * B's interface: `advance_tree(id)` builds tree `id` (PDA ["tree", id]) next to ["tree", id − 1] (["tree", 0] for
   * id 0), one TREE_GROWTH_BYTES step per call; the call that reaches TREE_ACCOUNT_BYTES initializes it and makes it
   * active. id = active + 1 for a rollover; id = 0 bootstraps tree 0 when initialize left none. `advance_tree(active)`
   * on a live tree is a no-op, so a raced or retried transaction is harmless. Accounts, signer flags, the `id`
   * argument and the sizes all come from the IDL.
   */
  private async advanceTreeOnce(): Promise<string | null> {
    const p = this.opts.program;
    const def = p.idl.instructions.find((i) => i.name === 'advance_tree');
    if (!def || !p.multiTree) return null;
    const cfg = await this.opts.state.getConfig(true);
    if (!cfg) return null;
    const active = await this.opts.state.getTree(true);
    let id: number;
    if (active) {
      if (active.nextIndex + this.rolloverMargin < active.capacity) return null;
      id = cfg.activeTree + 1;
    } else {
      // No readable active tree: only a fresh deployment (tree 0 missing or half-grown) is ours to fix.
      if (cfg.activeTree !== 0) return null;
      id = 0;
    }
    const size = p.constant('TREE_ACCOUNT_BYTES') ?? p.constant('TREE_ACCOUNT_SIZE') ?? p.accountSpace('Tree');
    const step = p.constant('TREE_GROWTH_BYTES') ?? p.constant('TREE_GROWTH_STEP') ?? 10_240;
    const next = p.treeAddress(id);
    const have = (await this.opts.rpc.getAccountInfo(next, 'confirmed'))?.data.length ?? 0;
    const calls = Math.max(1, Math.ceil((size - have) / step));
    if ((await this.balanceSol(0)) < ROLLOVER_RESERVE_SOL + this.opts.refuseSol) {
      this.opts.log.error(
        { tree: cfg.activeTree, next: id, fill: active ? active.nextIndex / active.capacity : null },
        'ALERT tree rollover needs SOL (~0.47 per tree): refill the relayer fee payer',
      );
      return null;
    }
    const takesId = (def.args ?? []).some((a) => a.name === 'id');
    const ix = p.buildInstruction(
      'advance_tree',
      { payer: this.feePayer, config: p.configPda, tree: p.treeAddress(Math.max(0, id - 1)), next_tree: next, system_program: SystemProgram.programId },
      takesId ? { id } : {},
    );
    const res = await this.opts.sender.run(Array.from({ length: calls }, () => ix), [], 1_400_000);
    this.balance = null;
    this.opts.state.invalidateConfig();
    this.opts.state.invalidateTree();
    this.opts.onSent?.(res.signature);
    this.opts.log.warn({ signature: res.signature, tree: id, calls, cu: res.unitsConsumed }, id === 0 ? 'tree 0 created (bootstrap)' : 'tree rolled over');
    return res.signature;
  }
}

/** MKT_CREATE whose network cost (rent included) exceeds the program's max_fee: the relayer would pay the difference. */
/** What a venue action creates, for create_fee_above_max. */
function createsWhat(action: number): string {
  if (action === VENUE_ACTION.PARLAY_BUY) return 'opening a parlay ticket';
  if (action === VENUE_ACTION.EVIDENCE_COMMIT) return 'committing an evidence item';
  return 'creating a market';
}

function createAboveMax(cost: bigint, maxFee: bigint, what: string): ApiError {
  return new ApiError(503, 'create_fee_above_max', `${what} costs the relayer ${cost} micro-USDC in rent and fees, above the program's max_fee (${maxFee})`, {
    network_cost: cost.toString(),
    max_fee: maxFee.toString(),
  });
}

/** UnknownRoot in words a client acts on: re-sync the tree and prove again (A's SDK re-proves on this code). */
function unknownRoot(treeId: number | null): ApiError {
  return badRequest(
    'unknown_root',
    'the tree has moved on since this proof was made (its root is no longer among the recent roots' +
      (treeId === null ? '' : ` of tree ${treeId}`) +
      '): sync the tree again and prove again. Nothing was sent and the notes are not spent.',
    { tree_id: treeId, retry: 'reprove' },
  );
}

const isoOf = (t: number) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');

/** A proposal's terms the program would refuse (launchMath.checkLaunchTerms), as the API's 400 with the bound crossed. */
function termsRefusal(p: NonNullable<ReturnType<typeof launchMath.checkLaunchTerms>>, now: number): ApiError {
  if (p.code === 'bad_launch_threshold') {
    return badRequest(p.code, `the threshold must be at least ${p.min} micro-USDC (100 USDC, and 20 times the venue's creation fee)`, {
      reason: p.reason,
      min_threshold: p.min.toString(),
    });
  }
  const text: Record<typeof p.reason, string> = {
    funding_too_short: `the funding deadline must be at least 1 hour (plus ${launchMath.LAUNCH_LAND_MARGIN_SEC} s for the transaction to land) from now: not before ${isoOf(p.min)}`,
    funding_too_long: `the funding deadline must be at most 14 days from now: not after ${isoOf(p.max)}`,
    close_too_soon: `trading must close at least 1 hour after the funding deadline: not before ${isoOf(p.min)}`,
    close_too_far: `trading must close at most 366 days from now: not after ${isoOf(p.max)}`,
    resolution_too_soon: `the resolution deadline must leave two vote windows and a dispute window after the close: not before ${isoOf(p.min)}`,
    resolution_too_far: `the resolution deadline must be at most 90 days after the close: not after ${isoOf(p.max)}`,
  };
  return badRequest(p.code, text[p.reason], { reason: p.reason, min: p.min, max: p.max, now });
}
