// Relayer, parlay actions 14 (PARLAY_BUY) and 15 (PARLAY_CLAIM), NEAR-PORT §2.2: a 4-leg buy and a 4-leg claim relayed
// with real proofs (SDK planner and prover, the relayer's Groth16 check), each transact instruction identical to the
// SDK builder's (the Ticket as venue account, `[ParlayGlobals, legs]` as remaining accounts), the CU limit, the venue
// lookup table and the v0 size; the quotes; and every refusal with its stable code before any SOL is spent. Markets,
// ParlayGlobals and Tickets are encoded with the venue IDL coder; the fake RPC answers at one slot (K-1).
import BN from 'bn.js';
import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { transact } from '../../../packages/sdk/src/program/instructions.js';
import { terminateProver } from '../../../packages/sdk/src/prover.js';
import { withProof } from '../../../packages/sdk/src/wallet.js';
import { VENUE_ALT_KEY, type RelayService } from '../src/relayer/relayer.js';
import { NULLIFIER_RENT } from '../src/relayer/fees.js';
import { cuLimitFor, PACKET_DATA_SIZE, SimulationFailed, TxSender, VENUE_CU_LIMITS } from '../src/relayer/sender.js';
import { parlayMath, type RelayRequest } from '../src/sdk.js';
import { ApiError } from '../src/util/errors.js';
import { PARLAY, VENUE_ACTION, VENUE_PAUSE, VENUE_STATUS } from '../src/venue/program.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { NOW, USDC } from './helpers/relay-env.js';
import {
  configFields, globalsFields, KIND, makeVenueEnv, marketFields, proveVenue, rentFor, ticketKeys, venueProgram, type GlobalsFields,
  type MarketFields, type Proven, type TicketFields,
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
    expect(e.code, e.message).toBe(code);
    if (status) expect(e.status).toBe(status);
    return e;
  }
  throw new Error(`expected ${code}, the relay succeeded`);
}

const M = 1_000_000n;
const bn = (v: bigint | number) => new BN(v.toString());
const approved = { parlay_leg: true };
/** The buy's slip: 2× (even binary), 3× (even 3-way), 4× (even 4-way), 2.5× (binary 3,000 / 2,000 USDC): 60× combined. */
const BUY_LEGS: (Partial<MarketFields> & { outcome: number })[] = [
  { id: 101n, n: 2, reserves: [2_000n * M, 2_000n * M], outcome: 1 },
  { id: 102n, n: 3, reserves: [1_500n * M, 1_500n * M, 1_500n * M], outcome: 2 },
  { id: 103n, n: 4, reserves: [1_000n * M, 1_000n * M, 1_000n * M, 1_000n * M], outcome: 3 },
  { id: 104n, n: 2, reserves: [3_000n * M, 2_000n * M], outcome: 1 },
];
const SLIP = BUY_LEGS.map((l) => ({ marketId: l.id!, outcome: l.outcome }));
/** An approved leg market (raw `parlay_leg` = 1) with `over` on top; `over.raw` adds to the approval. */
function legMarket(l: (typeof BUY_LEGS)[number], over: Partial<MarketFields> = {}): MarketFields {
  const { outcome: _outcome, ...fields } = l;
  return marketFields({ ...fields, ...over, raw: { ...approved, ...(over.raw ?? {}) } });
}
/** The USDC note amount spent; the stake is OUT less the relayer fee (10,000 at sol_usd 0): 0.49 USDC, payout 29.4. */
const OUT = 500_000n;

/** The claim's ticket: 4 legs on markets 201–204, every one resolved to the leg's outcome (a won ticket). */
const CLAIM_NF1 = new Uint8Array(32).fill(0x11);
const CLAIM_LEGS = [
  { marketId: 201n, outcome: 1, oddsBps: 20_000n },
  { marketId: 202n, outcome: 2, oddsBps: 20_000n },
  { marketId: 203n, outcome: 1, oddsBps: 20_000n },
  { marketId: 204n, outcome: 2, oddsBps: 25_000n },
];
const TICKET: TicketFields = {
  legs: CLAIM_LEGS, nf1: CLAIM_NF1, stake: 1_000_000n, payout: 20_000_000n, combinedOddsBps: 200_000n, feeBps: 200,
  status: PARLAY.ACTIVE, claimed: false, createdTs: NOW - 86_400, createdSlot: 500, settledTs: 0,
};
const CLAIM = ticketKeys(CLAIM_LEGS, CLAIM_NF1);
const claimMarket = (i: number, over: Partial<MarketFields> = {}) =>
  marketFields({ id: CLAIM_LEGS[i]!.marketId, n: 2, status: VENUE_STATUS.RESOLVED, winner: CLAIM_LEGS[i]!.outcome, closeTs: NOW - 7_200, raw: approved, ...over });

const usd = (solUsd: number) => ({ fees: { solUsd, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });

async function envWith(opts: Parameters<typeof makeVenueEnv>[0] = {}, g: Partial<GlobalsFields> = {}) {
  const env = await makeVenueEnv(opts);
  await env.setGlobals(globalsFields(g));
  for (const l of BUY_LEGS) await env.setMarket(legMarket(l));
  for (let i = 0; i < 4; i++) await env.setMarket(claimMarket(i));
  await env.setTicket(TICKET);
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
type Env = Awaited<ReturnType<typeof envWith>>;

type Name = 'parlay_buy' | 'parlay_claim';
const proven = new Map<Name, Proven & { quote: Awaited<ReturnType<RelayService['quote']>> }>();

beforeAll(async () => {
  const env = await envWith();
  const bq = await env.svc.quote({ action: 'parlay_buy', amount: OUT, slippageBps: 0, legs: SLIP });
  const buy = await proveVenue({
    action: VENUE_ACTION.PARLAY_BUY, side: 0, noteKind: KIND.USDC, noteAsset: 1n, noteSub: 0, noteAmount: 100n * M,
    outAmount: OUT, fee: BigInt(bq.relayer_fee), minOutput: BigInt(bq.min_output), market: null, marketId: null, parlay: { legs: SLIP },
  });
  proven.set('parlay_buy', { ...buy, quote: bq });
  const cq = await env.svc.quote({ action: 'parlay_claim', market: CLAIM.address.toBase58(), amount: TICKET.payout, slippageBps: 100 });
  const claim = await proveVenue({
    action: VENUE_ACTION.PARLAY_CLAIM, side: 0, noteKind: KIND.PARLAY, noteAsset: CLAIM.assetId, noteSub: 0, noteAmount: TICKET.payout,
    outAmount: TICKET.payout, fee: BigInt(cq.relayer_fee), minOutput: 0n, market: CLAIM.address, marketId: CLAIM.assetId,
  });
  proven.set('parlay_claim', { ...claim, quote: cq });
}, 180_000);

const bodyOf = (name: Name, args: Record<string, unknown> = {}, top: Record<string, unknown> = {}): RelayRequest => {
  const p = proven.get(name)!;
  return { ...p.body, ...top, args: { ...p.body.args, ...args } } as RelayRequest;
};
async function ready(name: Name, opts: Parameters<typeof makeVenueEnv>[0] = {}, g: Partial<GlobalsFields> = {}): Promise<Env> {
  const env = await envWith(opts, g);
  env.state.roots.push(proven.get(name)!.rootHex);
  return env;
}
const buyTicket = () => new PublicKey(proven.get('parlay_buy')!.body.market!);
const legKeys = BUY_LEGS.map((l) => venueProgram.marketPda(l.id!));
const claimLegKeys = CLAIM_LEGS.map((l) => venueProgram.marketPda(l.marketId));

const sizes: Record<string, number> = {};
afterAll(() => {
  console.info(`parlay transaction sizes (bytes): ${JSON.stringify(sizes)}`);
});

/** Relays `name`, then checks the instruction against the SDK builder and measures the v0 transaction. */
async function relayAndMeasure(env: Env, name: Name, body: RelayRequest, legs: PublicKey[]) {
  const p = proven.get(name)!;
  expect(await env.relay(body)).toMatchObject({ status: 'confirmed', idempotent: false });
  expect(env.run).toHaveBeenCalledTimes(1);
  const [ixs, alts, cuLimit, send] = env.run.mock.calls[0] as [TransactionInstruction[], AddressLookupTableAccount[], number, { tune: boolean }];
  expect(cuLimit).toBe(cuLimitFor(p.plan.args.action, 1_000_000));
  expect(cuLimit).toBe(300_000);
  expect(send).toEqual({ tune: true });
  const ix = ixs[ixs.length - 1]!;
  // The SDK builder (actions 12–15) gives the same accounts, flags and data.
  const sdk = transact({
    programId: new PublicKey(PROGRAM_ID),
    relayer: env.svc.feePayer,
    usdcMint: USDC,
    activeTree: 0,
    nf1: p.plan.nf1,
    nf2: p.plan.nf2,
    args: withProof(p.plan, Buffer.from(p.body.args.proof, 'hex')),
    venue: { market: new PublicKey(body.market!), programId: venueProgram.programId, legs },
  });
  expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(sdk.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
  expect(Buffer.from(ix.data).equals(Buffer.from(sdk.data))).toBe(true);
  const names = program.instructionAccounts('transact')!.map((a) => a.name);
  expect(ix.keys[names.indexOf('venue_market')]!.pubkey.toBase58()).toBe(body.market);
  expect(ix.keys[names.indexOf('venue_market')]!.isWritable).toBe(true);
  const rest = ix.keys.slice(names.length);
  expect(rest[0]).toMatchObject({ isSigner: false, isWritable: true });
  expect(rest[0]!.pubkey.equals(venueProgram.parlayGlobalsPda)).toBe(true);
  expect(rest.slice(1).map((k) => k.pubkey.toBase58())).toEqual(legs.map((k) => k.toBase58()));
  // The venue lookup table as for every venue action; the ticket, the globals and the legs stay static keys.
  // No new lookup-table entry: the venue table (program, config, vault, trees) the other venue actions use.
  const [key, , extra] = env.ensure.mock.calls[0] as [string, PublicKey[], PublicKey[]];
  expect(key).toBe(VENUE_ALT_KEY);
  expect(extra.slice(0, 3).map((k) => k.toBase58())).toEqual([venueProgram.programId, venueProgram.configPda, venueProgram.vaultPda].map((k) => k.toBase58()));
  expect(extra.some((k) => k.equals(venueProgram.parlayGlobalsPda))).toBe(false);
  const sender = new TxSender(
    { getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) } as never,
    env.svc.opts.payer,
    { priorityMicroLamports: 20_000, confirmTimeoutSec: 1 },
  );
  const built = await sender.build(ixs, alts, cuLimit);
  sizes[`${name}_${legs.length}_legs`] = built.size;
  expect(built.size).toBeLessThanOrEqual(PACKET_DATA_SIZE);
  return ix;
}

describe('relay: parlay actions 14–15 accepted (real proofs)', () => {
  it(`parlay_buy, 4 legs: the ticket PDA, [globals (w), legs (w)], ${VENUE_CU_LIMITS[14]} CU, ≤ ${PACKET_DATA_SIZE} B`, async () => {
    const env = await ready('parlay_buy');
    const p = proven.get('parlay_buy')!;
    const ix = await relayAndMeasure(env, 'parlay_buy', p.body, legKeys);
    // Writable: the buy books its payout to each leg's parlay_exposure.
    expect(ix.keys.slice(-4).every((k) => k.isWritable)).toBe(true);
    // The proof binds the ticket (`market`) the planner derived from the legs and nf1, and the body names the legs.
    expect(p.body.market).toBe(p.plan.parlay!.ticket.toBase58());
    expect(p.body.legs).toEqual(legKeys.map((k) => k.toBase58()));
    expect(p.plan.args.side).toBe(4);
    // Resubmitting returns the first answer.
    expect(await env.relay(p.body)).toMatchObject({ idempotent: true });
  });

  it('parlay_claim, 4 legs settled on use: [globals (w), legs (w)], ≤ 1232 B', async () => {
    const env = await ready('parlay_claim');
    const ix = await relayAndMeasure(env, 'parlay_claim', proven.get('parlay_claim')!.body, claimLegKeys);
    expect(ix.keys.slice(-4).every((k) => k.isWritable)).toBe(true);
  });

  it('a ticket settled earlier (settle_ticket) is claimed with the globals alone', async () => {
    const env = await ready('parlay_claim');
    await env.setTicket({ ...TICKET, status: PARLAY.WON, settledTs: NOW - 60 });
    await relayAndMeasure(env, 'parlay_claim', proven.get('parlay_claim')!.body, []);
  });

  it('claims are never paused, and a cancelled leg refunds the stake (deadline passed, settled on use)', async () => {
    const env = await ready('parlay_claim');
    await env.setConfig(configFields({ paused: 0xff }));
    await env.setMarket(claimMarket(1, { status: VENUE_STATUS.ACTIVE, winner: 0, resolutionDeadline: NOW - 1_000 }));
    expect(await env.relay(bodyOf('parlay_claim'))).toMatchObject({ status: 'confirmed' });
  });

  it('a prefunded ticket address (an empty system account) does not block the buy', async () => {
    const env = await ready('parlay_buy');
    env.chain.accounts.set(buyTicket().toBase58(), { owner: SystemProgram.programId, data: Buffer.alloc(0) });
    expect(await env.relay(bodyOf('parlay_buy'))).toMatchObject({ status: 'confirmed' });
  });
});

describe('/v1/quote for parlay actions', () => {
  it('a buy: 300k CU, the side is the leg count, the note minted holds the payout priced on the legs now', async () => {
    const q = proven.get('parlay_buy')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(q).toMatchObject({ action: 'parlay_buy', market: null, side: 4, cu_limit: 300_000, creates_ticket_account: true, creates_market_account: false });
    expect(fee).toBe(10_000n);
    const legs = BUY_LEGS.map((l) => ({
      marketId: l.id!, outcome: l.outcome, reserves: [...l.reserves!, 0n, 0n, 0n, 0n].slice(0, 4) as [bigint, bigint, bigint, bigint], numOutcomes: l.n!,
    }));
    const twin = parlayMath.quoteParlay({ stake: OUT - fee, legs, pool: 500n * M, exposure: 0n });
    // 2 × 3 × 4 × 2.5 = 60×.
    expect(twin.combinedOddsBps).toBe(600_000n);
    expect(twin.potentialPayout).toBe(29_400_000n);
    expect(q.expected_output).toBe(twin.potentialPayout.toString());
    expect(q.min_output).toBe(twin.potentialPayout.toString()); // slippage 0 in the quote the proof used
  });

  it('the fee covers the 218-byte Ticket rent (the relayer pays it; an unclaimed ticket may never return it)', async () => {
    const env = await envWith(usd(150), { defaultLegCapBps: 1_000 });
    const q = await env.svc.quote({ action: 'parlay_buy', amount: 5n * M, slippageBps: 100, legs: SLIP });
    expect(env.chain.rentCalls).toContain(PARLAY.TICKET_BYTES);
    expect(q.network_rent_lamports).toBe((2 * NULLIFIER_RENT + rentFor(PARLAY.TICKET_BYTES)).toString());
    const rentUsdc = BigInt(Math.ceil((rentFor(PARLAY.TICKET_BYTES) / 1e9) * 150 * 1e6));
    expect(BigInt(q.network_cost_usdc)).toBeGreaterThan(rentUsdc);
    expect(BigInt(q.relayer_fee)).toBeGreaterThanOrEqual(BigInt(q.network_cost_usdc));
    // A claim creates nothing: its fee is below the Ticket rent alone.
    const c = await env.svc.quote({ action: 'parlay_claim', market: CLAIM.address.toBase58(), amount: TICKET.payout, slippageBps: 0 });
    expect(c.creates_ticket_account).toBe(false);
    expect(BigInt(c.relayer_fee)).toBeLessThan(rentUsdc);
  });

  it('a claim: the payout less the 2 % win fee, less the relayer fee', async () => {
    const q = proven.get('parlay_claim')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(q).toMatchObject({ action: 'parlay_claim', market: CLAIM.address.toBase58(), side: 0, venue_fee: '400000', min_output: '0', cu_limit: 300_000 });
    expect(fee).toBe(10_000n);
    expect(q.expected_output).toBe((20_000_000n - 400_000n - fee).toString());
  });

  it('refuses what the relay would', async () => {
    const env = await envWith();
    await rejects(env.svc.quote({ action: 'parlay_buy', amount: OUT, slippageBps: 0 }), 'parlay_legs_required');
    await rejects(env.svc.quote({ action: 'parlay_buy', amount: 10_000n, slippageBps: 0, legs: SLIP }), 'amount_too_small');
    await rejects(env.svc.quote({ action: 'parlay_buy', amount: OUT, slippageBps: 0, legs: [SLIP[0]!, SLIP[0]!] }), 'parlay_duplicate_leg');
    await rejects(env.svc.quote({ action: 'parlay_claim', amount: TICKET.payout, slippageBps: 0 }), 'market_required');
    await rejects(env.svc.quote({ action: 'parlay_claim', market: CLAIM.address.toBase58(), amount: 1n, slippageBps: 0 }), 'parlay_wrong_amount');
    await rejects(env.svc.quote({ action: 'parlay_claim', market: Keypair.generate().publicKey.toBase58(), amount: 1n, slippageBps: 0 }), 'ticket_not_found');
    // An account the relayer would pay more rent for than max_fee is not created.
    const dear = await envWith(usd(1_000));
    await rejects(dear.svc.quote({ action: 'parlay_buy', amount: 50n * M, slippageBps: 0, legs: SLIP }), 'create_fee_above_max', 503);
    dear.state.roots.push(proven.get('parlay_buy')!.rootHex);
    await rejects(dear.relay(bodyOf('parlay_buy')), 'create_fee_above_max', 503);
    expect(dear.run).not.toHaveBeenCalled();
  });
});

describe('relay: parlay_buy refusals (stable codes, before any SOL is spent)', () => {
  it('shape: the leg count in side, the outcomes in recipient, the legs and the ticket named', async () => {
    const env = await ready('parlay_buy');
    const p = proven.get('parlay_buy')!;
    const r = Buffer.from(new PublicKey(p.body.args.recipient!).toBytes());
    const withR = (f: (b: Buffer) => void) => {
      const b = Buffer.from(r);
      f(b);
      return new PublicKey(b).toBase58();
    };
    await rejects(env.relay(bodyOf('parlay_buy', { side: 1 })), 'parlay_leg_count');
    await rejects(env.relay(bodyOf('parlay_buy', { recipient: withR((b) => (b[0] = 5)) })), 'parlay_bad_outcomes');
    await rejects(env.relay(bodyOf('parlay_buy', { recipient: withR((b) => (b[0] = 0)) })), 'parlay_bad_outcomes');
    await rejects(env.relay(bodyOf('parlay_buy', { recipient: withR((b) => (b[4] = 1)) })), 'parlay_bad_outcomes');
    await rejects(env.relay(bodyOf('parlay_buy', {}, { legs: p.body.legs!.slice(0, 3) })), 'parlay_legs_required');
    const noLegs = bodyOf('parlay_buy');
    delete (noLegs as { legs?: string[] }).legs;
    await rejects(env.relay(noLegs), 'parlay_legs_required');
    const noTicket = bodyOf('parlay_buy');
    delete (noTicket as { market?: string }).market;
    await rejects(env.relay(noTicket), 'market_required');
    await rejects(env.relay(bodyOf('parlay_buy', { out_amount: p.body.args.fee })), 'bad_amount');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('veiled\'s binding: every leg a venue Market, the ticket the PDA of the legs in this order, the outcomes and nf1', async () => {
    const env = await ready('parlay_buy');
    const p = proven.get('parlay_buy')!;
    await rejects(env.relay(bodyOf('parlay_buy', {}, { market: Keypair.generate().publicKey.toBase58() })), 'parlay_ticket_mismatch');
    const swapped = [p.body.legs![1]!, p.body.legs![0]!, ...p.body.legs!.slice(2)];
    await rejects(env.relay(bodyOf('parlay_buy', {}, { legs: swapped })), 'parlay_ticket_mismatch');
    env.chain.accounts.delete(legKeys[2]!.toBase58());
    const e = await rejects(env.relay(bodyOf('parlay_buy')), 'market_not_found');
    expect(e.details).toMatchObject({ leg: 2 });
    env.chain.accounts.set(legKeys[2]!.toBase58(), { owner: Keypair.generate().publicKey, data: Buffer.alloc(472) });
    await rejects(env.relay(bodyOf('parlay_buy')), 'not_a_venue_market');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the pool: paused, not initialized (503), disabled, below the minimum stake', async () => {
    let env = await ready('parlay_buy');
    await env.setConfig(configFields({ paused: VENUE_PAUSE.PARLAY }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'venue_paused');
    // PAUSE_TRADING, CREATE, LP_ADD and TURBO do not stop parlays.
    await env.setConfig(configFields({ paused: 0xff & ~VENUE_PAUSE.PARLAY }));
    expect(await env.relay(bodyOf('parlay_buy'))).toMatchObject({ status: 'confirmed' });
    env = await ready('parlay_buy');
    env.chain.accounts.delete(venueProgram.parlayGlobalsPda.toBase58());
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_not_initialized', 503);
    env = await ready('parlay_buy', {}, { enabled: false });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_disabled');
    env = await ready('parlay_buy', {}, { minStake: OUT });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_min_stake');
  });

  it('the legs: not approved, closed, an outcome the market lacks, odds out of range', async () => {
    let env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[1]!, { raw: { parlay_leg: false } }));
    const e = await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_not_approved');
    expect(e.details).toMatchObject({ error: 'ParlayLegNotApproved', leg: 1 });
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[0]!, { status: VENUE_STATUS.CLOSED }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_closed');
    // Within the relayer's margin before close_ts (the buy lands later).
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[0]!, { closeTs: NOW + 10 }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_closed');
    // Leg 3 backs outcome 3: a 2-outcome market there has no outcome 3.
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[2]!, { n: 2, reserves: [1_000n * M, 1_000n * M] }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'bad_outcome');
    // Odds of 1× (the outcome is nearly certain) are refused.
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[3]!, { reserves: [1n, 10n ** 15n] }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_odds');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the pricing: combined odds, slippage (K-1: the slot snapshot), max payout, pool capacity, leg cap', async () => {
    let env = await ready('parlay_buy', {}, { maxCombinedOddsBps: 100_000n });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_combined_odds');
    // The proof's min_output is the quoted payout: a trade that moves leg 4 lowers the payout below it.
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[3]!, { reserves: [2_000n * M, 3_000n * M] }));
    const e = await rejects(env.relay(bodyOf('parlay_buy')), 'slippage_exceeded');
    expect(BigInt((e.details as { payout: string }).payout)).toBeLessThan(BigInt(proven.get('parlay_buy')!.body.args.min_output));
    // K-1: when that trade is in the read slot, the slot's snapshot (the reserves before it) is the price: accepted.
    const moved = { reserves: [2_000n * M, 3_000n * M], raw: { snap_slot: bn(env.chain.slot), snap_reserves: [3_000n * M, 2_000n * M, 0n, 0n].map(bn) } };
    await env.setMarket(legMarket(BUY_LEGS[3]!, moved));
    expect(await env.relay(bodyOf('parlay_buy'))).toMatchObject({ status: 'confirmed' });
    // A snapshot of an earlier slot is stale: the live reserves price the leg again.
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[3]!, { ...moved, raw: { ...moved.raw, snap_slot: bn(env.chain.slot - 1) } }));
    await rejects(env.relay(bodyOf('parlay_buy')), 'slippage_exceeded');
    env = await ready('parlay_buy', {}, { maxPayout: 1_000_000n });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_max_payout');
    env = await ready('parlay_buy', {}, { pool: 10n * M });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_pool_capacity');
    env = await ready('parlay_buy', {}, { defaultLegCapBps: 1 });
    const cap = await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_liquidity');
    expect(cap.details).toMatchObject({ error: 'ParlayLegLiquidity' });
    // A market's own cap overrides the default: leg 2 capped at 0.01 % is the tightest.
    env = await ready('parlay_buy');
    await env.setMarket(legMarket(BUY_LEGS[1]!, { raw: { parlay_leg_cap_bps: 1 } }));
    expect((await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_liquidity')).details).toMatchObject({ leg: 1 });
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the house margin and the aggregate cap (set_parlay_risk)', async () => {
    // A margin set after the quote lowers the payout below the proof's min_output (the fair-odds payout).
    let env = await ready('parlay_buy', {}, { legMarginBps: 300 });
    await rejects(env.relay(bodyOf('parlay_buy')), 'slippage_exceeded');
    // Leg 3's open tickets already pay its whole aggregate cap: refused with the leg, as the venue refuses it.
    env = await ready('parlay_buy', {}, { legExposureCapBps: 1_000 });
    await env.setMarket(legMarket(BUY_LEGS[2]!, { raw: { parlay_exposure: bn(1_000_000n * M) } }));
    const e = await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_leg_exposure');
    expect(e.details).toMatchObject({ error: 'ParlayLegExposure', leg: 2 });
    // The same cap with no open tickets on the legs: accepted.
    env = await ready('parlay_buy', {}, { legExposureCapBps: 1_000 });
    expect(await env.relay(bodyOf('parlay_buy'))).toMatchObject({ status: 'confirmed' });
    expect(env.run).toHaveBeenCalledTimes(1);
  });

  it('the ticket already exists', async () => {
    const env = await ready('parlay_buy');
    env.chain.accounts.set(buyTicket().toBase58(), { owner: venueProgram.programId, data: Buffer.alloc(218, 1) });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_ticket_exists');
    env.chain.accounts.set(buyTicket().toBase58(), { owner: SystemProgram.programId, data: Buffer.alloc(8) });
    await rejects(env.relay(bodyOf('parlay_buy')), 'parlay_ticket_exists');
  });

  it('legs only for PARLAY_BUY', async () => {
    const env = await ready('parlay_claim');
    await rejects(env.relay(bodyOf('parlay_claim', {}, { legs: claimLegKeys.map((k) => k.toBase58()) })), 'unexpected_legs');
  });
});

describe('relay: parlay_claim refusals', () => {
  it('shape: side 0, min_output 0, no recipient, the ticket named, the whole note', async () => {
    const env = await ready('parlay_claim');
    await rejects(env.relay(bodyOf('parlay_claim', { side: 1 })), 'bad_side');
    await rejects(env.relay(bodyOf('parlay_claim', { min_output: '1' })), 'bad_min_output');
    await rejects(env.relay(bodyOf('parlay_claim', { recipient: Keypair.generate().publicKey.toBase58() })), 'unexpected_recipient');
    const noTicket = bodyOf('parlay_claim');
    delete (noTicket as { market?: string }).market;
    await rejects(env.relay(noTicket), 'market_required');
    // A split note claims nothing: out_amount must be the payout.
    await rejects(env.relay(bodyOf('parlay_claim', { out_amount: (TICKET.payout - 1n).toString() })), 'parlay_wrong_amount');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the ticket: missing, not the venue\'s, a Market where a ticket should be, already claimed', async () => {
    const env = await ready('parlay_claim');
    env.chain.accounts.delete(CLAIM.address.toBase58());
    await rejects(env.relay(bodyOf('parlay_claim')), 'ticket_not_found');
    env.chain.accounts.set(CLAIM.address.toBase58(), { owner: Keypair.generate().publicKey, data: Buffer.alloc(218) });
    await rejects(env.relay(bodyOf('parlay_claim')), 'not_a_parlay_ticket');
    await env.setMarket(marketFields(), CLAIM.address);
    await rejects(env.relay(bodyOf('parlay_claim')), 'not_a_parlay_ticket');
    await env.setTicket({ ...TICKET, status: PARLAY.WON, claimed: true });
    await rejects(env.relay(bodyOf('parlay_claim')), 'parlay_already_claimed');
  });

  it('settled on use: a pending leg, a lost leg (final even with another pending), a lost ticket, no globals', async () => {
    let env = await ready('parlay_claim');
    await env.setMarket(claimMarket(2, { status: VENUE_STATUS.PENDING_RESOLUTION, winner: 0, resolutionDeadline: NOW + 86_400 }));
    const e = await rejects(env.relay(bodyOf('parlay_claim')), 'parlay_not_final');
    expect(e.details).toMatchObject({ error: 'ParlayNotFinal', status: 'active', leg_states: [1, 1, 0, 1] });
    await env.setMarket(claimMarket(0, { winner: 2 }));
    await rejects(env.relay(bodyOf('parlay_claim')), 'ticket_lost');
    env = await ready('parlay_claim');
    await env.setTicket({ ...TICKET, status: PARLAY.LOST, settledTs: NOW - 60 });
    await rejects(env.relay(bodyOf('parlay_claim')), 'ticket_lost');
    env = await ready('parlay_claim');
    env.chain.accounts.delete(claimLegKeys[3]!.toBase58());
    await rejects(env.relay(bodyOf('parlay_claim')), 'parlay_leg_accounts');
    env = await ready('parlay_claim');
    env.chain.accounts.delete(venueProgram.parlayGlobalsPda.toBase58());
    await rejects(env.relay(bodyOf('parlay_claim')), 'parlay_not_initialized', 503);
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a refund that does not exceed the relayer fee', async () => {
    const env = await ready('parlay_claim');
    await env.setTicket({ ...TICKET, stake: 5_000n, status: PARLAY.CANCELLED, settledTs: NOW - 60 });
    await rejects(env.relay(bodyOf('parlay_claim')), 'proceeds_below_fee');
  });

  it('a parlay program error from the simulation maps to its client code', async () => {
    const env = await ready('parlay_claim');
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6110 }] }, ['Program log: AnchorError occurred. Error Code: ParlayNotFinal. Error Number: 6110.'], 150_000),
    );
    await rejects(env.relay(bodyOf('parlay_claim')), 'parlay_not_final', 422);
    const buy = await ready('parlay_buy');
    buy.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6100 }] }, ['Program log: AnchorError occurred. Error Code: ParlayTicketMismatch. Error Number: 6100.'], 150_000),
    );
    await rejects(buy.relay(bodyOf('parlay_buy')), 'parlay_ticket_mismatch', 422);
  });

  it('action codes: 12–17 relay with 300k CU; 18 is not an action', () => {
    expect([VENUE_ACTION.PARLAY_BUY, VENUE_ACTION.PARLAY_CLAIM]).toEqual([14, 15]);
    expect(VENUE_CU_LIMITS[14]).toBe(300_000);
    expect(VENUE_CU_LIMITS[15]).toBe(300_000);
    // 16–17 are the evidence actions (relayer-evidence.test.ts).
    expect(VENUE_CU_LIMITS[18]).toBeUndefined();
  });
});
