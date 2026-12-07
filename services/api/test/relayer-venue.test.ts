// Relayer, venue actions 5–11 (NEAR-PORT §2.2): each action relayed with a real proof (SDK planner + prover, checked
// by the relayer's Groth16 verifier), the transact instruction compared with the SDK's builder account by account, the
// per-action CU limit, the venue lookup table, the transaction size (≤ 1232 B), the create fee (Market rent), and every
// refusal with its stable code. Market and VenueConfig accounts are encoded with the venue IDL coder.
import { AddressLookupTableAccount, Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import BN from 'bn.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { transact } from '../../../packages/sdk/src/program/instructions.js';
import { terminateProver } from '../../../packages/sdk/src/prover.js';
import { withProof } from '../../../packages/sdk/src/wallet.js';
import { NULLIFIER_RENT } from '../src/relayer/fees.js';
import { VENUE_ALT_KEY, type RelayService } from '../src/relayer/relayer.js';
import { cuLimitFor, PACKET_DATA_SIZE, TxSender, VENUE_CU_LIMITS } from '../src/relayer/sender.js';
import { packCreateTimes, venueMath, type RelayRequest } from '../src/sdk.js';
import { ApiError } from '../src/util/errors.js';
import { canonicalMetadata } from '../src/venue/metadata.js';
import { MARKET_ACCOUNT_BYTES, VENUE_ACTION, type VenueActionName } from '../src/venue/program.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { makeEnv, NOW, USDC } from './helpers/relay-env.js';
import {
  configFields, KIND, launchFields, MARKET, MARKET_ID, marketFields, makeVenueEnv, proveVenue, rentFor, venueProgram, type MarketFields, type Proven,
  type VenueEnv,
} from './helpers/venue-env.js';

afterAll(async () => {
  await stopProofWorkers();
  await terminateProver();
});

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  try {
    await p;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    expect(e.code).toBe(code);
    if (status) expect(e.status).toBe(status);
    return e;
  }
  throw new Error(`expected ${code}, the relay succeeded`);
}

const DAY = 86_400;
const METADATA = {
  question: 'Which chain settles the most stablecoin volume in 2027?',
  outcomeLabels: ['Solana', 'Ethereum', 'Tron'],
  description: 'Resolves on the published 2027 annual totals.',
  category: 3,
  resolutionSource: 'https://example.org/stablecoin-report-2027',
};
const META = canonicalMetadata(METADATA, (id) => venueProgram.marketPda(id));
const CREATE_CLOSE = BigInt(NOW + 2 * DAY);
const CREATE_DEADLINE = CREATE_CLOSE + BigInt(3 * DAY);

interface Case {
  name: VenueActionName;
  action: number;
  side: number;
  note: { kind: number; asset: bigint; sub: number; amount: bigint };
  outAmount: bigint;
  /** The market the action runs on (null: MKT_CREATE, whose market does not exist yet). */
  market: MarketFields | null;
  solUsd?: number;
}

const resolved = (over: Partial<MarketFields> = {}) =>
  marketFields({ status: 3, winner: 2, resolvedAt: NOW - 2 * 3_600, outcomeShares: [0n, 50_000_000n, 0n], ...over });
const cancelled = (over: Partial<MarketFields> = {}) =>
  marketFields({ status: 4, outcomeShares: [10_000_000n, 20_000_000n, 30_000_000n], outcomeCollateral: [5_000_000n, 10_000_000n, 15_000_000n], ...over });

const CASES: Case[] = [
  { name: 'mkt_buy', action: 5, side: 2, note: { kind: KIND.USDC, asset: 1n, sub: 0, amount: 100_000_000n }, outAmount: 10_000_000n, market: marketFields() },
  { name: 'mkt_sell', action: 6, side: 2, note: { kind: KIND.VENUE_SHARES, asset: MARKET_ID, sub: 2, amount: 50_000_000n }, outAmount: 5_000_000n, market: marketFields() },
  { name: 'mkt_redeem', action: 7, side: 2, note: { kind: KIND.VENUE_SHARES, asset: MARKET_ID, sub: 2, amount: 50_000_000n }, outAmount: 5_000_000n, market: resolved() },
  { name: 'mkt_refund', action: 8, side: 2, note: { kind: KIND.VENUE_SHARES, asset: MARKET_ID, sub: 2, amount: 50_000_000n }, outAmount: 5_000_000n, market: cancelled() },
  { name: 'lp_add', action: 9, side: 0, note: { kind: KIND.USDC, asset: 1n, sub: 0, amount: 100_000_000n }, outAmount: 20_000_000n, market: marketFields() },
  { name: 'lp_withdraw', action: 10, side: 0, note: { kind: KIND.LP, asset: MARKET_ID, sub: 0, amount: 50_000_000n }, outAmount: 30_000_000n, market: cancelled() },
  // SOL priced (150 USD): the fee has to cover the new Market's rent.
  { name: 'mkt_create', action: 11, side: 3, note: { kind: KIND.USDC, asset: 1n, sub: 0, amount: 100_000_000n }, outAmount: 50_000_000n, market: null, solUsd: 150 },
];

/** A fresh env for a case: its market (or, for create, the posted metadata), and the ALT spy. */
async function envFor(c: Case): Promise<VenueEnv & { ensure: ReturnType<typeof vi.fn> }> {
  const env = await makeVenueEnv(c.solUsd ? { fees: { solUsd: c.solUsd, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } } : {});
  if (c.market) await env.setMarket(c.market);
  if (c.action === VENUE_ACTION.MKT_CREATE) env.metadata.set(META.hashHex, METADATA.outcomeLabels.length);
  // The table the relayer asks for, holding exactly the entries it names (global + venue + trees).
  const ensure = vi.fn(async (_key: string, global: PublicKey[], extra: PublicKey[]) => {
    const seen = new Set<string>();
    const addresses = [...global, ...extra].filter((k) => !seen.has(k.toBase58()) && seen.add(k.toBase58()));
    return new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, addresses },
    });
  });
  (env.svc.opts.alts as unknown as { ensureMarket: unknown }).ensureMarket = ensure;
  return Object.assign(env, { ensure });
}

const quoteFor = (svc: RelayService, c: Case) =>
  svc.quote({ action: c.name, market: c.market ? MARKET.toBase58() : undefined, side: c.side || undefined, amount: c.outAmount, slippageBps: 100 });

interface ProvenCase extends Proven {
  quote: Awaited<ReturnType<RelayService['quote']>>;
}
const proven = new Map<string, ProvenCase>();

beforeAll(async () => {
  // One proof per action (each ~1 s): every test below reuses them.
  for (const c of CASES) {
    const env = await envFor(c);
    const quote = await quoteFor(env.svc, c);
    const create = c.action === VENUE_ACTION.MKT_CREATE;
    const p = await proveVenue({
      action: c.action,
      side: c.side,
      noteKind: c.note.kind,
      noteAsset: c.note.asset,
      noteSub: c.note.sub,
      noteAmount: c.note.amount,
      outAmount: c.outAmount,
      fee: BigInt(quote.relayer_fee),
      minOutput: create ? 0n : BigInt(quote.min_output),
      market: create ? META.marketPda : MARKET,
      marketId: create ? META.marketId : MARKET_ID,
      ...(create ? { create: { metadataHash: META.hash, closeTs: CREATE_CLOSE, resolutionDeadline: CREATE_DEADLINE } } : {}),
    });
    proven.set(c.name, { ...p, quote });
  }
}, 180_000);

const caseOf = (name: VenueActionName) => CASES.find((c) => c.name === name)!;
const bodyOf = (name: VenueActionName, args: Record<string, unknown> = {}, top: Record<string, unknown> = {}): RelayRequest => {
  const p = proven.get(name)!;
  return { ...p.body, ...top, args: { ...p.body.args, ...args } } as RelayRequest;
};
async function ready(name: VenueActionName) {
  const env = await envFor(caseOf(name));
  env.state.roots.push(proven.get(name)!.rootHex);
  return env;
}

const sizes: Record<string, number> = {};
afterAll(() => {
  // Shown in the test output; VENUE-REPORT.md quotes them.
  console.info(`venue transaction sizes (bytes): ${JSON.stringify(sizes)}`);
});

describe('relay: venue actions 5–11 accepted (real proofs)', () => {
  for (const c of CASES) {
    it(`${c.name} (action ${c.action}): proof verified, transact = the SDK's instruction, venue ALT, ${VENUE_CU_LIMITS[c.action]} CU, ≤ ${PACKET_DATA_SIZE} B`, async () => {
      const env = await ready(c.name);
      const p = proven.get(c.name)!;
      const res = await env.relay(p.body);
      expect(res).toMatchObject({ status: 'confirmed', idempotent: false });
      expect(env.run).toHaveBeenCalledTimes(1);
      const [ixs, alts, cuLimit, send] = env.run.mock.calls[0] as [TransactionInstruction[], AddressLookupTableAccount[], number, { tune: boolean }];
      // Per-action CU limit; venue actions are simulated and tuned (no pm-AMM accrual).
      expect(cuLimit).toBe(cuLimitFor(c.action, 1_000_000));
      expect(cuLimit).toBe(300_000);
      expect(send).toEqual({ tune: true });

      // The instruction is exactly what the SDK builds for this plan (account order, signer/writable flags, data).
      const sdk = transact({
        programId: new PublicKey(PROGRAM_ID),
        relayer: env.svc.feePayer,
        usdcMint: USDC,
        activeTree: 0,
        nf1: p.plan.nf1,
        nf2: p.plan.nf2,
        args: withProof(p.plan, Buffer.from(p.body.args.proof, 'hex')),
        venue: { market: c.action === VENUE_ACTION.MKT_CREATE ? META.marketPda : MARKET, programId: venueProgram.programId },
      });
      const ix = ixs[ixs.length - 1]!;
      expect(ix.programId.equals(program.programId)).toBe(true);
      expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(sdk.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
      expect(Buffer.from(ix.data).equals(Buffer.from(sdk.data))).toBe(true);
      // Accounts 24–27: venue market (writable), venue program, VenueConfig (writable), vault (writable).
      const names = program.instructionAccounts('transact')!.map((a) => a.name);
      const at = (n: string) => ix.keys[names.indexOf(n)]!;
      expect(names.indexOf('venue_market')).toBe(24);
      expect(at('venue_market').pubkey.equals(c.action === VENUE_ACTION.MKT_CREATE ? META.marketPda : MARKET)).toBe(true);
      expect(at('venue_market').isWritable).toBe(true);
      expect(at('venue_program').pubkey.equals(venueProgram.programId)).toBe(true);
      expect(at('venue_config').pubkey.equals(venueProgram.configPda)).toBe(true);
      expect(at('venue_vault').pubkey.equals(venueProgram.vaultPda)).toBe(true);
      // No pm-AMM account, no recipient account, no instructions sysvar: the program-id sentinel.
      for (const n of ['record', 'market', 'pm_amm_program', 'recipient_usdc', 'instructions']) expect(at(n).pubkey.equals(program.programId)).toBe(true);

      // One lookup table: the global entries plus the venue program, VenueConfig and vault.
      expect(env.ensure).toHaveBeenCalledTimes(1);
      const [key, , extra] = env.ensure.mock.calls[0] as [string, PublicKey[], PublicKey[]];
      expect(key).toBe(VENUE_ALT_KEY);
      expect(extra.slice(0, 3).map((k) => k.toBase58())).toEqual([venueProgram.programId, venueProgram.configPda, venueProgram.vaultPda].map((k) => k.toBase58()));
      expect(alts).toHaveLength(1);

      // The real v0 transaction the sender would send (compute budget + transact, that table): within one packet.
      const sender = new TxSender(
        { getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) } as never,
        env.svc.opts.payer,
        { priorityMicroLamports: 20_000, confirmTimeoutSec: 1 },
      );
      const built = await sender.build(ixs, alts, cuLimit);
      sizes[c.name] = built.size;
      expect(built.size).toBeLessThanOrEqual(PACKET_DATA_SIZE);

      // The relay record names the venue market.
      const id = (env.svc.constructor as typeof RelayService).relayId(p.plan.nf1, p.plan.nf2);
      expect((await env.repo.getRelay(id))?.status).toBe('confirmed');
      // A replay is idempotent.
      expect(await env.relay(p.body)).toMatchObject({ idempotent: true });
      expect(env.run).toHaveBeenCalledTimes(1);
    });
  }

  it('the quote matches what the relay needs: fee, min_output from the SDK math, the venue fee', async () => {
    const buy = proven.get('mkt_buy')!.quote;
    const cfg = configFields();
    const m = marketFields();
    const r = venueMath.buy(m.reserves as never, 3, 2, 10_000_000n - BigInt(buy.relayer_fee), BigInt(cfg.protocolFeeBps), BigInt(cfg.creatorFeeBps));
    expect(buy.expected_output).toBe(r.sharesOut.toString());
    expect(buy.min_output).toBe(((r.sharesOut * 9_900n) / 10_000n).toString());
    expect(buy.venue_fee).toBe((r.fees.protocol + r.fees.creator).toString());
    expect(buy.cu_limit).toBe(300_000);
    expect(buy.buy_cap).toBe('30000000');
    const sell = proven.get('mkt_sell')!.quote;
    const s = venueMath.sell(m.reserves as never, 3, 2, 5_000_000n, 0n, 100n, 100n, 100n);
    expect(sell.expected_output).toBe((s.fees.net - BigInt(sell.relayer_fee)).toString());
    expect(sell.min_output).toBe(((s.sell.tokens * 9_900n) / 10_000n).toString());
    expect(proven.get('mkt_redeem')!.quote).toMatchObject({ min_output: '0', expected_output: (5_000_000n - 10_000n).toString() });
    // Refund pro rata: 5 of 20 shares of a 10 USDC outcome = 2.5 USDC.
    expect(proven.get('mkt_refund')!.quote).toMatchObject({ min_output: '0', expected_output: (2_500_000n - 10_000n).toString() });
  });
});

describe('MKT_CREATE fee: covers the Market rent', () => {
  it('quotes the rent read from the cluster (472 B), prices it at sol_usd, and never above max_fee', async () => {
    const env = await envFor(caseOf('mkt_create'));
    const q = await quoteFor(env.svc, caseOf('mkt_create'));
    expect(env.chain.rentCalls).toContain(MARKET_ACCOUNT_BYTES);
    const rent = rentFor(MARKET_ACCOUNT_BYTES);
    expect(q.creates_market_account).toBe(true);
    expect(q.network_rent_lamports).toBe((2 * NULLIFIER_RENT + rent).toString());
    // The fee covers the whole network cost, Market rent included, at sol_usd (here 150).
    const rentUsdc = BigInt(Math.ceil((rent / 1e9) * 150 * 1e6));
    expect(BigInt(q.network_cost_usdc)).toBeGreaterThan(rentUsdc);
    expect(BigInt(q.relayer_fee)).toBeGreaterThanOrEqual(BigInt(q.network_cost_usdc));
    expect(BigInt(q.relayer_fee)).toBeLessThanOrEqual(1_000_000n);
    // The same policy without the rent (an LP deposit on an existing market) charges less than the rent alone.
    await env.setMarket(marketFields());
    const plain = await env.svc.quote({ action: 'lp_add', market: MARKET.toBase58(), amount: 20_000_000n, slippageBps: 100 });
    expect(plain.creates_market_account).toBe(false);
    expect(BigInt(plain.relayer_fee)).toBeLessThan(rentUsdc);
  });

  it('a create proven with a fee below the rent-covering quote is refused (fee_too_low)', async () => {
    const env = await ready('mkt_create');
    const e = await rejects(env.relay(bodyOf('mkt_create', { fee: '10000' })), 'fee_too_low');
    expect(BigInt((e.details as { required: string }).required)).toBeGreaterThan(BigInt(Math.ceil((rentFor(472) / 1e9) * 150 * 1e6)));
  });

  it('when the rent alone exceeds max_fee the relayer does not create (create_fee_above_max)', async () => {
    const env = await makeVenueEnv({ fees: { solUsd: 1_000, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    env.metadata.set(META.hashHex, 3);
    await rejects(env.svc.quote({ action: 'mkt_create', amount: 50_000_000n, slippageBps: 100 }), 'create_fee_above_max', 503);
    env.state.roots.push(proven.get('mkt_create')!.rootHex);
    await rejects(env.relay(bodyOf('mkt_create')), 'create_fee_above_max', 503);
  });
});

describe('MKT_CREATE: the creation fee comes out of the liquidity', () => {
  it('the quote and the relay take out_amount − relayer fee − creation fee as the liquidity', async () => {
    const env = await envFor(caseOf('mkt_create'));
    await env.setConfig(configFields({ creationFee: 5_000_000n }));
    const quote = (amount: bigint) => env.svc.quote({ action: 'mkt_create', amount, slippageBps: 100 });
    const q = await quote(50_000_000n);
    const fee = BigInt(q.relayer_fee);
    expect(q.expected_output).toBe((50_000_000n - fee - 5_000_000n).toString());
    // The least a create spends is the minimum liquidity (10 USDC) + the creation fee + the relayer fee.
    expect((await quote(15_000_000n + fee)).expected_output).toBe('10000000');
    const e = await rejects(quote(15_000_000n + fee - 1n), 'below_min_liquidity');
    expect(e.details).toMatchObject({ min_liquidity: '10000000', creation_fee: '5000000' });
    // The relay checks the same on the proven create (50 USDC out): accepted under a 5 USDC fee, refused under 45.
    env.state.roots.push(proven.get('mkt_create')!.rootHex);
    await env.setConfig(configFields({ creationFee: 45_000_000n }));
    await rejects(env.relay(bodyOf('mkt_create')), 'below_min_liquidity');
    await env.setConfig(configFields({ creationFee: 5_000_000n }));
    expect(await env.relay(bodyOf('mkt_create'))).toMatchObject({ status: 'confirmed' });
  });
});

describe('GET /v1/relayer/fees with the venue on', () => {
  it('every venue action, with the Market, Ticket and evidence item rent of the actions that create one', async () => {
    const at = (solUsd: number) => makeVenueEnv({ fees: { solUsd, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    const t = await (await at(70)).svc.feeTable();
    expect(Object.keys(t.actions)).toEqual([
      'buy', 'sell', 'redeem', 'withdraw', 'mkt_buy', 'mkt_sell', 'mkt_redeem', 'mkt_refund', 'lp_add', 'lp_withdraw', 'mkt_create',
      'turbo_bet', 'turbo_claim', 'parlay_buy', 'parlay_claim', 'evidence_commit', 'evidence_claim',
    ]);
    // A venue trade at $70: 5,000 + 6,000 (300k CU) + 2 × 946,560 lamports = 0.133289 USDC, 0.159947 with the margin.
    expect(t.actions.mkt_buy).toEqual({ fee: '159947', network_cost_usdc: '133289', rent_lamports: '1893120', tx_fee_lamports: '11000', refused: null });
    expect(t.actions.mkt_create).toMatchObject({ fee: '510731', rent_lamports: String(2 * NULLIFIER_RENT + rentFor(MARKET_ACCOUNT_BYTES)), refused: null });
    expect(t.actions.parlay_buy!.rent_lamports).toBe(String(2 * NULLIFIER_RENT + rentFor(218)));
    expect(t.actions.evidence_commit!.rent_lamports).toBe(String(2 * NULLIFIER_RENT + rentFor(176)));
    // Above max_fee the relayer creates nothing (the quote's create_fee_above_max); other actions are only capped.
    const dear = await (await at(1_000)).svc.feeTable();
    expect(dear.actions.mkt_create).toMatchObject({ fee: '1000000', refused: 'create_fee_above_max' });
    expect(dear.actions.mkt_buy).toMatchObject({ refused: null });
  });
});

describe('/v1/quote for venue actions refuses what the relay would', () => {
  it('a trade at close time, a paused venue, a create below the minimum liquidity, an exit worth less than the fee', async () => {
    const env = await envFor(caseOf('mkt_buy'));
    const q = (name: VenueActionName, amount: bigint, side?: number) =>
      env.svc.quote({ action: name, market: name === 'mkt_create' ? undefined : MARKET.toBase58(), side, amount, slippageBps: 100 });
    await env.setMarket(marketFields({ closeTs: NOW + 5 }));
    await rejects(q('mkt_buy', 10_000_000n, 2), 'market_closed');
    await rejects(q('lp_add', 20_000_000n), 'market_closed');
    await env.setMarket(marketFields());
    await env.setConfig(configFields({ paused: 1 | 2 }));
    await rejects(q('mkt_sell', 5_000_000n, 2), 'venue_paused');
    await rejects(q('mkt_create', 50_000_000n), 'venue_paused');
    await env.setConfig(configFields());
    await rejects(q('mkt_create', 5_000_000n), 'below_min_liquidity');
    await rejects(q('mkt_buy', 10_000n, 2), 'amount_too_small');
    await env.setMarket(resolved());
    await rejects(q('mkt_redeem', 10_000n, 2), 'proceeds_below_fee');
    await rejects(q('mkt_redeem', 1_000_000n, 1), 'losing_side');
    await rejects(q('mkt_buy', 10_000_000n, 2), 'market_closed');
  });
});

describe('relay: venue refusals (stable codes, before any SOL is spent)', () => {
  it('side out of range: buy/sell/redeem/refund need an outcome of the market, LP add side 0, LP withdraw its class (0 or 1), create n = 2..4', async () => {
    const env = await ready('mkt_buy');
    await rejects(env.relay(bodyOf('mkt_buy', { side: 0 })), 'bad_side');
    // The market has 3 outcomes.
    await rejects(env.relay(bodyOf('mkt_buy', { side: 4 })), 'bad_side');
    await rejects(env.relay(bodyOf('lp_add', { side: 1 })), 'bad_side');
    await rejects(env.relay(bodyOf('lp_withdraw', { side: 2 })), 'bad_side');
    await rejects(env.relay(bodyOf('mkt_create', { side: 1 })), 'bad_outcome_count');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a non-zero recipient on 5–10, a zero recipient on 11', async () => {
    const env = await ready('mkt_buy');
    const someone = Keypair.generate().publicKey.toBase58();
    for (const n of ['mkt_buy', 'mkt_sell', 'mkt_redeem', 'mkt_refund', 'lp_add', 'lp_withdraw'] as const) {
      await rejects(env.relay(bodyOf(n, { recipient: someone })), 'unexpected_recipient');
    }
    await rejects(env.relay(bodyOf('mkt_create', { recipient: PublicKey.default.toBase58() })), 'metadata_hash_required');
  });

  it('min_output must be 0 on MKT_REDEEM and MKT_REFUND', async () => {
    const env = await ready('mkt_redeem');
    await rejects(env.relay(bodyOf('mkt_redeem', { min_output: '1' })), 'bad_min_output');
    await rejects(env.relay(bodyOf('mkt_refund', { min_output: '5' })), 'bad_min_output');
  });

  it('revealing the origin, a zero mint blind, a missing market, an amount not above the fee', async () => {
    const env = await ready('mkt_buy');
    await rejects(env.relay(bodyOf('mkt_buy', { reveal_origin: 1 })), 'bad_reveal');
    await rejects(env.relay(bodyOf('mkt_buy', { mint_owner_blind: '00'.repeat(32) })), 'zero_mint_blind');
    const noMarket = bodyOf('mkt_sell');
    delete (noMarket as { market?: string }).market;
    await rejects(env.relay(noMarket), 'market_required');
    await rejects(env.relay(bodyOf('mkt_buy', { out_amount: '10000' })), 'bad_amount');
    await rejects(env.relay(bodyOf('mkt_sell', { out_amount: '0' })), 'bad_amount');
  });

  it('bad create times: close too soon or too far, resolution window too short or too long', async () => {
    const env = await ready('mkt_create');
    const times = (c: number, d: number) => ({ min_output: packCreateTimes(BigInt(c), BigInt(d)).toString() });
    const cases: [number, number][] = [
      [NOW + 600, NOW + 600 + 4 * DAY], // close < now + 1 h (+ margin)
      [NOW + 367 * DAY, NOW + 370 * DAY], // close > now + 366 d
      [NOW + 2 * DAY, NOW + 2 * DAY + 3_600], // < 2 × vote window + dispute window
      [NOW + 2 * DAY, NOW + 2 * DAY + 91 * DAY], // > 90 d
    ];
    for (const [c, d] of cases) {
      const e = await rejects(env.relay(bodyOf('mkt_create', times(c, d))), 'bad_create_times');
      expect(e.details).toMatchObject({ close_ts: c, resolution_deadline: d });
    }
  });

  // The metadata's decidesAt is the earliest moment the result can be final. Before close_ts people could trade on a
  // known result; within 3 hours of the resolution deadline the votes (two AI readings, the team's) have no room.
  it('bad create times: the metadata\'s decidesAt before close_ts, or less than 3 hours before the resolution deadline', async () => {
    const env = await ready('mkt_create');
    const close = Number(CREATE_CLOSE);
    const deadline = Number(CREATE_DEADLINE);
    env.decides.set(META.hashHex, close - 1);
    const early = await rejects(env.relay(bodyOf('mkt_create')), 'bad_create_times');
    expect(early.message).toContain('decidesAt');
    expect(early.details).toMatchObject({ close_ts: close, resolution_deadline: deadline, decides_at: close - 1 });
    env.decides.set(META.hashHex, deadline - 3 * 3_600 + 1);
    const late = await rejects(env.relay(bodyOf('mkt_create')), 'bad_create_times');
    expect(late.details).toMatchObject({ decides_at: deadline - 3 * 3_600 + 1, max_decides_at: deadline - 3 * 3_600 });
    // At close_ts, and exactly 3 hours before the deadline: both pass this check (the relay goes on to the next one).
    for (const ok of [close, deadline - 3 * 3_600]) {
      env.decides.set(META.hashHex, ok);
      const r = await env.relay(bodyOf('mkt_create')).then(() => null, (e: { code?: string }) => e.code ?? 'error');
      expect(r, String(ok)).not.toBe('bad_create_times');
    }
  });

  it('a market not owned by the venue, a missing market, a market that is not the PDA of its id', async () => {
    const env = await ready('mkt_buy');
    env.chain.accounts.set(MARKET.toBase58(), { owner: Keypair.generate().publicKey, data: env.chain.accounts.get(MARKET.toBase58())!.data });
    await rejects(env.relay(bodyOf('mkt_buy')), 'not_a_venue_market');
    env.chain.accounts.delete(MARKET.toBase58());
    await rejects(env.relay(bodyOf('mkt_buy')), 'market_not_found');
    // A Market of the venue stored at another address (the venue re-derives the PDA from the id).
    await env.setMarket(marketFields({ id: MARKET_ID + 1n }), MARKET);
    await rejects(env.relay(bodyOf('mkt_buy')), 'not_a_venue_market');
  });

  it('MKT_CREATE: an existing account at the PDA, a market that is not the hash PDA, unknown or mismatched metadata', async () => {
    const env = await ready('mkt_create');
    env.chain.accounts.set(META.marketPda.toBase58(), { owner: venueProgram.programId, data: Buffer.alloc(8) });
    await rejects(env.relay(bodyOf('mkt_create')), 'market_exists');
    env.chain.accounts.set(META.marketPda.toBase58(), { owner: PublicKey.default, data: Buffer.alloc(0) });
    await rejects(env.relay(bodyOf('mkt_create')), 'market_exists');
    env.chain.accounts.delete(META.marketPda.toBase58());
    await rejects(env.relay(bodyOf('mkt_create', {}, { market: MARKET.toBase58() })), 'bad_market_pda');
    env.metadata.clear();
    await rejects(env.relay(bodyOf('mkt_create')), 'metadata_unknown');
    env.metadata.set(META.hashHex, 2);
    await rejects(env.relay(bodyOf('mkt_create')), 'metadata_outcome_mismatch');
  });

  it('MKT_CREATE of a text a launch already holds: launch_exists (its graduation creates the market; LAUNCH-DESIGN §2.6)', async () => {
    const env = await ready('mkt_create');
    const launch = env.setLaunch(launchFields({ marketId: META.marketId, metadataHash: META.hash }));
    const e = await rejects(env.relay(bodyOf('mkt_create')), 'launch_exists');
    expect(e.details).toEqual({ launch: launch.toBase58() });
    // Whatever its state: a cancelled or expired launch still holds the PDA the graduation would need.
    env.setLaunch(launchFields({ marketId: META.marketId, metadataHash: META.hash, status: 3 }));
    await rejects(env.relay(bodyOf('mkt_create')), 'launch_exists');
    env.chain.accounts.delete(launch.toBase58());
    expect(await env.relay(bodyOf('mkt_create'))).toMatchObject({ status: 'confirmed' });
  });

  it('MKT_CREATE with the market standards enforced: refused before anything is signed until its metadata passed, then relayed', async () => {
    const env = await ready('mkt_create');
    // As wiring.ts answers under MARKET_STANDARDS=enforce: the stored row's standards_checked_at.
    env.svc.opts.venue!.metadataChecked = async (h) => ((await env.repo.getVenueMetadata(h))?.standardsCheckedAt ?? null) !== null;
    const row = { hash: META.hashHex, marketId: META.marketId.toString(), market: META.marketPda.toBase58(), body: META.body, category: METADATA.category };
    // Not stored, and stored but never checked (posted before enforcement): the same refusal.
    const e = await rejects(env.relay(bodyOf('mkt_create')), 'metadata_not_checked', 400);
    expect(e.message).toBe("Post this market's metadata to /v1/venue/metadata first; it must pass the market standards.");
    await env.repo.putVenueMetadata(row);
    await rejects(env.relay(bodyOf('mkt_create')), 'metadata_not_checked', 400);
    expect(env.run).not.toHaveBeenCalled();
    expect(await env.repo.getRelay((env.svc.constructor as typeof RelayService).relayId(proven.get('mkt_create')!.plan.nf1, proven.get('mkt_create')!.plan.nf2))).toBeNull();
    // Checked (the backfill, or a POST under enforcement): relayed.
    await env.repo.markVenueMetadataChecked(META.hashHex, NOW, 'claude-test');
    expect(await env.relay(bodyOf('mkt_create'))).toMatchObject({ status: 'confirmed', idempotent: false });
    expect(env.run).toHaveBeenCalledTimes(1);
  });

  it('a closed market for buy (status, or close time reached), and trading pauses', async () => {
    const env = await ready('mkt_buy');
    await env.setMarket(marketFields({ status: 2 }));
    await rejects(env.relay(bodyOf('mkt_buy')), 'market_closed');
    await env.setMarket(marketFields({ status: 3, winner: 1, resolvedAt: NOW - 10 }));
    await rejects(env.relay(bodyOf('mkt_buy')), 'market_closed');
    // Status still ACTIVE but close_ts reached (nobody called close_market yet): the relayer stops at close_ts − margin.
    await env.setMarket(marketFields({ closeTs: NOW + 10 }));
    await rejects(env.relay(bodyOf('mkt_buy')), 'market_closed');
    await env.setMarket(marketFields());
    await env.setConfig(configFields({ paused: 1 }));
    await rejects(env.relay(bodyOf('mkt_buy')), 'venue_paused');
    await rejects(env.relay(bodyOf('mkt_sell')), 'venue_paused');
    await env.setConfig(configFields({ paused: 4 }));
    await rejects(env.relay(bodyOf('lp_add')), 'venue_paused');
    await env.setConfig(configFields({ paused: 2 }));
    await rejects(env.relay(bodyOf('mkt_create')), 'venue_paused');
  });

  it('exits are never paused: redeem, refund and LP withdraw pass a fully paused venue', async () => {
    for (const n of ['mkt_redeem', 'mkt_refund', 'lp_withdraw'] as const) {
      const env = await ready(n);
      await env.setConfig(configFields({ paused: 7 }));
      expect(await env.relay(bodyOf(n))).toMatchObject({ status: 'confirmed' });
    }
  });

  it('price moved past min_output (slippage_exceeded), buy above the cap, below the minimum trade', async () => {
    const env = await ready('mkt_buy');
    const q = proven.get('mkt_buy')!.quote;
    await rejects(env.relay(bodyOf('mkt_buy', { min_output: (BigInt(q.expected_output) + 1n).toString() })), 'slippage_exceeded');
    // Thinner market: 10 USDC is above 10% of its reserves.
    await env.setMarket(marketFields({ reserves: [20_000_000n, 20_000_000n, 20_000_000n] }));
    const e = await rejects(env.relay(bodyOf('mkt_buy')), 'buy_too_large');
    expect(e.details).toMatchObject({ max_amount_in: '6000000' });
    await env.setMarket(marketFields());
    await env.setConfig(configFields({ minTrade: 20_000_000n }));
    await rejects(env.relay(bodyOf('mkt_buy')), 'below_min_trade');
  });

  it('exits whose USDC does not exceed the fee (proceeds_below_fee); a sale below its min_output', async () => {
    const env = await ready('mkt_refund');
    // 5 shares of 20 on a 0.04 USDC outcome: 0.01 USDC back, not more than the 0.01 fee.
    await env.setMarket(cancelled({ outcomeCollateral: [5_000_000n, 40_000n, 15_000_000n] }));
    await rejects(env.relay(bodyOf('mkt_refund')), 'proceeds_below_fee');
    const sell = await ready('mkt_sell');
    const q = proven.get('mkt_sell')!.quote;
    // The pool moved against the seller: the same shares now release less than the proof's min_output.
    await sell.setMarket(marketFields({ reserves: [100_000_000n, 160_000_000n, 100_000_000n] }));
    const e = await rejects(sell.relay(bodyOf('mkt_sell')), 'slippage_exceeded');
    expect(BigInt((e.details as { expected_output: string }).expected_output)).toBeLessThan(BigInt(q.min_output));
  });

  it('redeem: not resolved, losing side; refund: not cancelled; LP withdraw: locked until winners have claimed', async () => {
    const env = await ready('mkt_redeem');
    await env.setMarket(marketFields());
    await rejects(env.relay(bodyOf('mkt_redeem')), 'market_not_resolved');
    await env.setMarket(resolved({ winner: 1, outcomeShares: [50_000_000n, 0n, 0n] }));
    await rejects(env.relay(bodyOf('mkt_redeem')), 'losing_side');
    await rejects(env.relay(bodyOf('mkt_refund')), 'market_not_cancelled');
    await env.setMarket(resolved({ resolvedAt: NOW - 60 }));
    const e = await rejects(env.relay(bodyOf('lp_withdraw')), 'lp_withdraw_locked');
    expect(e.details).toMatchObject({ opens_at: NOW - 60 + 3_600 });
    await env.setMarket(marketFields());
    await rejects(env.relay(bodyOf('lp_withdraw')), 'market_not_settled');
  });

  it('the venue not initialized (503), or not enabled on this server (503)', async () => {
    const env = await ready('mkt_buy');
    env.chain.accounts.delete(venueProgram.configPda.toBase58());
    env.venueState.invalidateConfig();
    await rejects(env.relay(bodyOf('mkt_buy')), 'venue_not_initialized', 503);
    const off = await makeEnv();
    await rejects(off.relay(bodyOf('mkt_buy')), 'venue_disabled', 503);
    await rejects(off.svc.quote({ action: 'mkt_buy', market: MARKET.toBase58(), side: 1, amount: 1_000_000n, slippageBps: 100 }), 'venue_disabled', 503);
  });

  it('a tampered proof statement is caught by the verifier (side 1 instead of the proven 2)', async () => {
    const env = await ready('mkt_buy');
    await rejects(env.relay(bodyOf('mkt_buy', { side: 1, min_output: '0' })), 'invalid_proof');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a venue program error from the simulation maps to its client code', async () => {
    const env = await ready('mkt_buy');
    const { SimulationFailed } = await import('../src/relayer/sender.js');
    env.run.mockRejectedValueOnce(new SimulationFailed({ InstructionError: [2, { Custom: 6030 }] }, ['Program log: AnchorError occurred. Error Code: Slippage. Error Number: 6030.'], 200_000));
    await rejects(env.relay(bodyOf('mkt_buy')), 'slippage_exceeded');
  });
});

describe('relay: the founder LP tranche (LP_WITHDRAW side = the LP class)', () => {
  const bn = (v: bigint) => new BN(v.toString());
  // A cancelled market with 300 LP units: 200 founder units (the creator's), 100 regular; 3 USDC of creator fees unpaid.
  const founderMarket = (over: Record<string, unknown> = {}) =>
    cancelled({ raw: { founder_lp: bn(200_000_000n), creator_fees: bn(3_000_000n), creator_paid: bn(0n), ...over } });
  const pool = (m: MarketFields) => venueMath.lpPoolCancelled(m.marketCredits, m.refundsOwed);

  it('quotes each class by the program rule: the founder units take the unpaid creator fee, the regular ones none of it', async () => {
    const env = await makeVenueEnv();
    const f = founderMarket();
    await env.setMarket(f);
    const m = { totalLp: f.totalLp, founderLp: 200_000_000n, creatorFees: 3_000_000n, creatorPaid: 0n };
    const q = (side: number, amount: bigint) => env.svc.quote({ action: 'lp_withdraw', market: MARKET.toBase58(), side, amount, slippageBps: 100 });
    const founder = await q(1, 50_000_000n);
    const regular = await q(0, 50_000_000n);
    const s1 = venueMath.lpWithdrawSplit(m, 1, 50_000_000n, pool(f));
    const s0 = venueMath.lpWithdrawSplit(m, 0, 50_000_000n, pool(f));
    expect(s1.extra).toBe(750_000n);
    expect(s0).toEqual({ regular: s1.regular, extra: 0n });
    expect(BigInt(founder.expected_output) + BigInt(founder.relayer_fee)).toBe(s1.regular + s1.extra);
    expect(BigInt(regular.expected_output) + BigInt(regular.relayer_fee)).toBe(s0.regular);
    // Each class withdraws at most its own units; a market from before the tranche has no founder class.
    await rejects(q(0, 100_000_001n), 'nothing_to_withdraw');
    await rejects(q(1, 200_000_001n), 'nothing_to_withdraw');
    await env.setMarket(cancelled());
    await rejects(q(1, 1_000_000n), 'nothing_to_withdraw');
  });

  it('relays a founder note (sub 1) spent with side 1: the relayer proves the class from the side', async () => {
    const env = await makeVenueEnv();
    await env.setMarket(founderMarket());
    const quote = await env.svc.quote({ action: 'lp_withdraw', market: MARKET.toBase58(), side: 1, amount: 50_000_000n, slippageBps: 100 });
    const p = await proveVenue({
      action: VENUE_ACTION.LP_WITHDRAW, side: 1, noteKind: KIND.LP, noteAsset: MARKET_ID, noteSub: 1, noteAmount: 200_000_000n,
      outAmount: 50_000_000n, fee: BigInt(quote.relayer_fee), minOutput: BigInt(quote.min_output), market: MARKET, marketId: MARKET_ID,
    });
    env.state.roots.push(p.rootHex);
    expect(p.plan.change).toMatchObject({ kind: KIND.LP, sub: 1 });
    // The same proof claimed as a regular withdrawal (side 0) prices below its min_output; with that bound dropped it
    // is another statement (class sub 0), which the verifier refuses.
    await rejects(env.relay({ ...p.body, args: { ...p.body.args, side: 0 } } as RelayRequest), 'slippage_exceeded');
    await rejects(env.relay({ ...p.body, args: { ...p.body.args, side: 0, min_output: '0' } } as RelayRequest), 'invalid_proof');
    expect(await env.relay(p.body)).toMatchObject({ status: 'confirmed' });
  }, 60_000);
});
