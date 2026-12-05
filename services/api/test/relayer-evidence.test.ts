// Relayer, evidence actions 16 (EVIDENCE_COMMIT) and 17 (EVIDENCE_CLAIM), EVIDENCE-DESIGN §3.4: a commit and a claim
// relayed with real proofs (SDK planner and prover, the relayer's Groth16 check), each transact instruction identical
// to the SDK builder's (the item as venue account, `[EvidencePot (w), Market]` after transact's accounts, the Market
// writable only for the claim), the CU limit and the v0 size; the quotes (`market` = the pot for a commit, the item
// for a claim); and every refusal with its stable code before any SOL is spent. Pots and items are written in the
// program's layout (helpers/evidence-env.ts); markets with the venue IDL coder.
import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evidenceDeltas } from '../../../packages/sdk/src/venue/evidence.js';
import { transact } from '../../../packages/sdk/src/program/instructions.js';
import { terminateProver } from '../../../packages/sdk/src/prover.js';
import { withProof } from '../../../packages/sdk/src/wallet.js';
import { NULLIFIER_RENT } from '../src/relayer/fees.js';
import { parseRelayBody } from '../src/relayer/request.js';
import type { RelayQuote } from '../src/relayer/relayer.js';
import { cuLimitFor, PACKET_DATA_SIZE, TxSender, VENUE_CU_LIMITS } from '../src/relayer/sender.js';
import {
  EVIDENCE_ITEM_BYTES, evidenceItemAddress, evidenceItemId, evidenceItemPayout, evidencePotAddress, type RelayRequest,
} from '../src/sdk.js';
import { ApiError } from '../src/util/errors.js';
import { VENUE_ACTION, VENUE_STATUS } from '../src/venue/program.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { encodeItem, encodePot, itemFields, potFields, type ItemFields, type PotFields } from './helpers/evidence-env.js';
import { PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { NOW, USDC } from './helpers/relay-env.js';
import { configFields, KIND, makeVenueEnv, MARKET_ID, marketFields, proveVenue, rentFor, venueProgram, type Proven } from './helpers/venue-env.js';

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
  throw new Error(`expected ${code}, the call succeeded`);
}

const M = 1_000_000n;
const STAKE = 5n * M;
const VENUE = venueProgram.programId;
/** The commit's pot: on the default 3-outcome market (ACTIVE, closes a day after NOW), commits until NOW + 1 h. */
const COMMIT_POT: Partial<PotFields> = { marketId: MARKET_ID, n: 3, stake: STAKE, cutoff: NOW + 3_600, forecast: [3334, 3333, 3333] };
const POT = evidencePotAddress(MARKET_ID, VENUE);
const CONTENT_HASH = new Uint8Array(32).fill(0xc7);

/** The claim: market 515151 resolved to outcome 1, its item judged NEW (50/50 → 80/20): it gains. */
const CLAIM_MARKET = 515_151n;
const CLAIM_NF1 = new Uint8Array(32).fill(0x22);
const CLAIM_ITEM_ID = evidenceItemId(CLAIM_MARKET, CLAIM_NF1);
const CLAIM_ITEM = evidenceItemAddress(CLAIM_ITEM_ID, VENUE);
const DELTA = evidenceDeltas([5000, 5000], [8000, 2000]);
const CLAIM_POT: Partial<PotFields> = {
  marketId: CLAIM_MARKET, n: 2, stake: STAKE, subsidy: 50n * M, balance: 55n * M, cutoff: NOW - 8_000, items: 1, judged: 1, forecast: [8000, 2000],
  pos: DELTA.map((d) => (d > 0n ? d : 0n)), neg: DELTA.map((d) => (d < 0n ? -d : 0n)),
};
const CLAIM_ITEM_FIELDS: Partial<ItemFields> = {
  itemId: CLAIM_ITEM_ID, marketId: CLAIM_MARKET, index: 0, stake: STAKE, verdict: 1, judged: true, delta: DELTA, pRefresh: [5000, 5000], pAfter: [8000, 2000],
  committedAt: NOW - 9_000,
};
const claimMarket = (over: Parameters<typeof marketFields>[0] = {}) =>
  marketFields({ id: CLAIM_MARKET, n: 2, status: VENUE_STATUS.RESOLVED, winner: 1, closeTs: NOW - 7_200, reserves: [100n * M, 100n * M], ...over });
/** The claim's market before its result (trading, closes in a day): the item judged NEW may take its advance. */
const openClaimMarket = () => claimMarket({ status: VENUE_STATUS.ACTIVE, winner: 0, closeTs: NOW + 86_400, resolutionDeadline: NOW + 9 * 86_400 });
/** The item's advance (design §3.5): a tenth of the stake, as No (Δ −0.39) would still pay 3.05. */
const ADVANCE = 500_000n;

type Env = Awaited<ReturnType<typeof envWith>>;

async function envWith(opts: Parameters<typeof makeVenueEnv>[0] = {}) {
  const env = await makeVenueEnv(opts);
  const setPot = (over: Partial<PotFields>) => {
    const f = potFields(over);
    env.chain.accounts.set(evidencePotAddress(f.marketId, VENUE).toBase58(), { owner: VENUE, data: encodePot(f) });
  };
  const setItem = (over: Partial<ItemFields>, address?: PublicKey) => {
    const f = itemFields(over);
    env.chain.accounts.set((address ?? evidenceItemAddress(f.itemId, VENUE)).toBase58(), { owner: VENUE, data: encodeItem(f) });
  };
  setPot(COMMIT_POT);
  setPot(CLAIM_POT);
  setItem(CLAIM_ITEM_FIELDS);
  await env.setMarket(claimMarket());
  const ensure = vi.fn(async (_key: string, global: PublicKey[], extra: PublicKey[]) => {
    const seen = new Set<string>();
    const addresses = [...global, ...extra].filter((k) => !seen.has(k.toBase58()) && seen.add(k.toBase58()));
    return new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, addresses },
    });
  });
  (env.svc.opts.alts as unknown as { ensureMarket: unknown }).ensureMarket = ensure;
  return Object.assign(env, { ensure, setPot, setItem });
}

type Name = 'evidence_commit' | 'evidence_claim' | 'evidence_advance';
const proven = new Map<Name, Proven & { quote: RelayQuote }>();

beforeAll(async () => {
  const env = await envWith();
  const cq = await env.svc.quote({ action: 'evidence_commit', market: POT.toBase58(), amount: STAKE, slippageBps: 100 });
  const commit = await proveVenue({
    action: VENUE_ACTION.EVIDENCE_COMMIT, side: 0, noteKind: KIND.USDC, noteAsset: 1n, noteSub: 0, noteAmount: 100n * M,
    outAmount: BigInt(cq.amount), fee: BigInt(cq.relayer_fee), minOutput: 0n, market: null, marketId: null,
    evidence: { marketId: MARKET_ID, contentHash: CONTENT_HASH, stake: STAKE },
  });
  proven.set('evidence_commit', { ...commit, quote: cq });
  const lq = await env.svc.quote({ action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), amount: STAKE, slippageBps: 100 });
  const claim = await proveVenue({
    action: VENUE_ACTION.EVIDENCE_CLAIM, side: 0, noteKind: KIND.EVIDENCE, noteAsset: CLAIM_ITEM_ID, noteSub: 0, noteAmount: STAKE,
    outAmount: STAKE, fee: BigInt(lq.relayer_fee), minOutput: 0n, market: CLAIM_ITEM, marketId: CLAIM_ITEM_ID, evidence: { marketId: CLAIM_MARKET },
  });
  proven.set('evidence_claim', { ...claim, quote: lq });
  // The advance: EVIDENCE_CLAIM of exactly ADVANCE units of the item's note while the market trades.
  await env.setMarket(openClaimMarket());
  const aq = await env.svc.quote({ action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), amount: ADVANCE, slippageBps: 100 });
  const advance = await proveVenue({
    action: VENUE_ACTION.EVIDENCE_CLAIM, side: 0, noteKind: KIND.EVIDENCE, noteAsset: CLAIM_ITEM_ID, noteSub: 0, noteAmount: STAKE,
    outAmount: ADVANCE, fee: BigInt(aq.relayer_fee), minOutput: 0n, market: CLAIM_ITEM, marketId: CLAIM_ITEM_ID,
    evidence: { marketId: CLAIM_MARKET, advance: ADVANCE },
  });
  proven.set('evidence_advance', { ...advance, quote: aq });
}, 240_000);

const bodyOf = (name: Name, args: Record<string, unknown> = {}, top: Record<string, unknown> = {}): RelayRequest => {
  const p = proven.get(name)!;
  return { ...p.body, ...top, args: { ...p.body.args, ...args } } as RelayRequest;
};
async function ready(name: Name, opts: Parameters<typeof makeVenueEnv>[0] = {}): Promise<Env> {
  const env = await envWith(opts);
  env.state.roots.push(proven.get(name)!.rootHex);
  if (name === 'evidence_advance') await env.setMarket(openClaimMarket());
  return env;
}
const commitItem = () => new PublicKey(proven.get('evidence_commit')!.body.market!);

const sizes: Record<string, number> = {};
afterAll(() => {
  console.info(`evidence transaction sizes (bytes): ${JSON.stringify(sizes)}`);
});

/** Relays `name`, then checks the instruction against the SDK builder and measures the v0 transaction. */
async function relayAndMeasure(env: Env, name: Name, marketId: bigint) {
  const p = proven.get(name)!;
  expect(await env.relay(p.body)).toMatchObject({ status: 'confirmed', idempotent: false });
  expect(env.run).toHaveBeenCalledTimes(1);
  const [ixs, alts, cuLimit] = env.run.mock.calls[0] as [TransactionInstruction[], AddressLookupTableAccount[], number];
  expect(cuLimit).toBe(cuLimitFor(p.plan.args.action, 1_000_000));
  expect(cuLimit).toBe(300_000);
  const ix = ixs[ixs.length - 1]!;
  // The SDK builder (venue.market = the item, venue.evidenceMarketId) gives the same accounts, flags and data.
  const sdk = transact({
    programId: new PublicKey(PROGRAM_ID),
    relayer: env.svc.feePayer,
    usdcMint: USDC,
    activeTree: 0,
    nf1: p.plan.nf1,
    nf2: p.plan.nf2,
    args: withProof(p.plan, Buffer.from(p.body.args.proof, 'hex')),
    venue: { market: new PublicKey(p.body.market!), programId: VENUE, evidenceMarketId: marketId },
  });
  expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(sdk.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
  expect(Buffer.from(ix.data).equals(Buffer.from(sdk.data))).toBe(true);
  const names = program.instructionAccounts('transact')!.map((a) => a.name);
  expect(ix.keys[names.indexOf('venue_market')]!.pubkey.toBase58()).toBe(p.body.market);
  const rest = ix.keys.slice(names.length);
  expect(rest.map((k) => k.pubkey.toBase58())).toEqual([evidencePotAddress(marketId, VENUE), venueProgram.marketPda(marketId)].map((k) => k.toBase58()));
  expect(rest[0]!.isWritable).toBe(true);
  const sender = new TxSender(
    { getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) } as never,
    env.svc.opts.payer,
    { priorityMicroLamports: 20_000, confirmTimeoutSec: 1 },
  );
  const built = await sender.build(ixs, alts, cuLimit);
  sizes[name] = built.size;
  expect(built.size).toBeLessThanOrEqual(PACKET_DATA_SIZE);
  return { ix, rest };
}

describe('relay: evidence actions 16–17 accepted (real proofs)', () => {
  it(`evidence_commit: the item PDA of (market id, nf1), [pot (w), market (r)], ${VENUE_CU_LIMITS[16]} CU, ≤ ${PACKET_DATA_SIZE} B`, async () => {
    const env = await ready('evidence_commit');
    const p = proven.get('evidence_commit')!;
    const { rest } = await relayAndMeasure(env, 'evidence_commit', MARKET_ID);
    // An open market is only read.
    expect(rest[1]!.isWritable).toBe(false);
    // The proof binds the item the planner derived from the market id and nf1, and the content hash as recipient.
    expect(p.body.market).toBe(evidenceItemAddress(evidenceItemId(MARKET_ID, p.plan.nf1), VENUE).toBase58());
    expect(new PublicKey(p.body.args.recipient!).toBytes()).toEqual(CONTENT_HASH);
    expect((p.body as { evidence_market_id?: string }).evidence_market_id).toBe(MARKET_ID.toString());
    expect(p.plan.args.outAmount - p.plan.args.fee).toBe(STAKE);
    // Resubmitting returns the first answer.
    expect(await env.relay(p.body)).toMatchObject({ idempotent: true });
  });

  it('evidence_claim: the item, [pot (w), market (w): settled on use], ≤ 1232 B', async () => {
    const env = await ready('evidence_claim');
    const { rest } = await relayAndMeasure(env, 'evidence_claim', CLAIM_MARKET);
    expect(rest[1]!.isWritable).toBe(true);
  });

  it('a prefunded item address (an empty system account) does not block the commit', async () => {
    const env = await ready('evidence_commit');
    env.chain.accounts.set(commitItem().toBase58(), { owner: SystemProgram.programId, data: Buffer.alloc(0) });
    expect(await env.relay(bodyOf('evidence_commit'))).toMatchObject({ status: 'confirmed' });
  });

  it('claims are never paused; a cancelled market (deadline passed, settled on use) refunds the stake', async () => {
    const env = await ready('evidence_claim');
    await env.setConfig(configFields({ paused: 0xff }));
    await env.setMarket(claimMarket({ status: VENUE_STATUS.ACTIVE, winner: 0, resolutionDeadline: NOW - 1_000 }));
    expect(await env.relay(bodyOf('evidence_claim'))).toMatchObject({ status: 'confirmed' });
  });
});

describe('/v1/quote for evidence actions', () => {
  it('a commit: market = the pot, amount = its stake; out_amount = stake + fee, the minted note holds the stake', async () => {
    const q = proven.get('evidence_commit')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(fee).toBe(10_000n);
    expect(q).toMatchObject({
      action: 'evidence_commit', market: POT.toBase58(), side: 0, amount: (STAKE + fee).toString(), expected_output: STAKE.toString(), min_output: '0',
      cu_limit: 300_000,
      evidence: {
        market_id: MARKET_ID.toString(), pot: POT.toBase58(), item: null, stake: STAKE.toString(), cutoff: NOW + 3_600, creates_item_account: true,
        payout: null, winner: null,
      },
    });
    // amount may also be the out_amount itself.
    const env = await envWith();
    const again = await env.svc.quote({ action: 'evidence_commit', market: POT.toBase58(), amount: STAKE + fee, slippageBps: 0 });
    expect(again.amount).toBe(q.amount);
  });

  it('the commit fee covers the 176-byte item rent (the relayer pays it); a claim creates nothing', async () => {
    const env = await envWith({ fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    const q = await env.svc.quote({ action: 'evidence_commit', market: POT.toBase58(), amount: STAKE, slippageBps: 0 });
    expect(env.chain.rentCalls).toContain(EVIDENCE_ITEM_BYTES);
    expect(q.network_rent_lamports).toBe((2 * NULLIFIER_RENT + rentFor(EVIDENCE_ITEM_BYTES)).toString());
    const rentUsdc = BigInt(Math.ceil((rentFor(EVIDENCE_ITEM_BYTES) / 1e9) * 150 * 1e6));
    expect(BigInt(q.relayer_fee)).toBeGreaterThanOrEqual(BigInt(q.network_cost_usdc));
    expect(BigInt(q.network_cost_usdc)).toBeGreaterThan(rentUsdc);
    const c = await env.svc.quote({ action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), amount: STAKE, slippageBps: 0 });
    expect(c.network_rent_lamports).toBe((2 * NULLIFIER_RENT).toString());
    expect(c.evidence?.creates_item_account).toBe(false);
  });

  it('a claim: market = the item, amount = its stake; the score-scaled payout less the relayer fee', async () => {
    const q = proven.get('evidence_claim')!.quote;
    const fee = BigInt(q.relayer_fee);
    const paid = evidenceItemPayout(potFields(CLAIM_POT), itemFields(CLAIM_ITEM_FIELDS), 1);
    // 50/50 → 80/20 with outcome 1 winning: Δ = +0.21, covered by the subsidy, so 5 × 1.21 USDC.
    expect(paid).toBe(6_050_000n);
    expect(q).toMatchObject({
      action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), side: 0, amount: STAKE.toString(), expected_output: (paid - fee).toString(), min_output: '0',
      evidence: { market_id: CLAIM_MARKET.toString(), item: CLAIM_ITEM.toBase58(), stake: STAKE.toString(), payout: paid.toString(), winner: 1 },
    });
  });

  it('refuses what the relay would', async () => {
    const env = await envWith();
    // `market` null: none sent.
    const commit = (amount: bigint, market: string | null = POT.toBase58()) =>
      env.svc.quote({ action: 'evidence_commit', market: market ?? undefined, amount, slippageBps: 0 });
    const claim = (amount: bigint, market: string | null = CLAIM_ITEM.toBase58()) =>
      env.svc.quote({ action: 'evidence_claim', market: market ?? undefined, amount, slippageBps: 0 });
    await rejects(commit(STAKE, null), 'market_required');
    await rejects(commit(STAKE - 1n), 'evidence_wrong_stake');
    await rejects(commit(STAKE, Keypair.generate().publicKey.toBase58()), 'evidence_pot_not_found');
    // An item (another venue account) named as the pot.
    await rejects(commit(STAKE, CLAIM_ITEM.toBase58()), 'not_an_evidence_pot');
    await rejects(claim(STAKE, null), 'market_required');
    await rejects(claim(STAKE - 1n), 'evidence_wrong_stake');
    await rejects(claim(STAKE, Keypair.generate().publicKey.toBase58()), 'evidence_item_not_found');
    await rejects(claim(STAKE, POT.toBase58()), 'not_an_evidence_item');
    env.setPot({ ...COMMIT_POT, cutoff: NOW + 10 });
    await rejects(commit(STAKE), 'evidence_cutoff_passed');
    env.setPot({ ...COMMIT_POT, closed: true });
    await rejects(commit(STAKE), 'evidence_cutoff_passed');
    await env.setMarket(claimMarket({ status: VENUE_STATUS.PENDING_RESOLUTION, winner: 0 }));
    await rejects(claim(STAKE), 'market_not_final');
    await env.setMarket(claimMarket());
    env.setItem({ ...CLAIM_ITEM_FIELDS, claimed: true });
    await rejects(claim(STAKE), 'evidence_already_claimed');
    // Swept (claimed = items with this item unclaimed): its share went to Treasury.
    env.setItem(CLAIM_ITEM_FIELDS);
    env.setPot({ ...CLAIM_POT, closed: true, claimed: 1, balance: 0n });
    await rejects(claim(STAKE), 'evidence_pot_swept');
    env.setPot(CLAIM_POT);
    // An account the relayer would pay more rent for than max_fee is not created.
    const dear = await envWith({ fees: { solUsd: 1_000, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    await rejects(dear.svc.quote({ action: 'evidence_commit', market: POT.toBase58(), amount: STAKE, slippageBps: 0 }), 'create_fee_above_max', 503);
    dear.state.roots.push(proven.get('evidence_commit')!.rootHex);
    await rejects(dear.relay(bodyOf('evidence_commit')), 'create_fee_above_max', 503);
    expect(dear.run).not.toHaveBeenCalled();
  });
});

describe('evidence advances (design §3.5): EVIDENCE_CLAIM of part of the note before the market is final', () => {
  const quote = (env: Env, amount: bigint) => env.svc.quote({ action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), amount, slippageBps: 0 });

  it('relays the advance (real proof): the change note keeps the rest of the stake, the USDC note the advance less the fee', async () => {
    const env = await ready('evidence_advance');
    const p = proven.get('evidence_advance')!;
    const { rest } = await relayAndMeasure(env, 'evidence_advance', CLAIM_MARKET);
    expect(rest[1]!.isWritable).toBe(true);
    expect(p.plan.args.outAmount).toBe(ADVANCE);
    expect(p.plan.change).toMatchObject({ kind: KIND.EVIDENCE, asset: CLAIM_ITEM_ID, amount: STAKE - ADVANCE });
    expect(p.plan.mint).toMatchObject({ kind: KIND.USDC });
  });

  it('quotes the advance: amount = the advance, paid now less the relayer fee; the market\'s result is not needed', async () => {
    const q = proven.get('evidence_advance')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(q).toMatchObject({
      action: 'evidence_claim', market: CLAIM_ITEM.toBase58(), amount: ADVANCE.toString(), expected_output: (ADVANCE - fee).toString(),
      evidence: { item: CLAIM_ITEM.toBase58(), stake: STAKE.toString(), payout: ADVANCE.toString(), winner: null, advance: true, prepaid: '0' },
    });
    // A full-size item grows nothing: the rent is the nullifiers' only.
    expect(q.network_rent_lamports).toBe((2 * NULLIFIER_RENT).toString());
  });

  it('refuses what the program would: the whole note before the result, a wrong amount, no NEW verdict, a second advance', async () => {
    const env = await envWith();
    await env.setMarket(openClaimMarket());
    // The rest of the note waits for the result; the error names the advance open now.
    const early = await rejects(quote(env, STAKE), 'market_not_final');
    expect(early.details).toMatchObject({ advance: ADVANCE.toString() });
    await rejects(quote(env, ADVANCE - 1n), 'evidence_wrong_advance');
    await rejects(quote(env, ADVANCE + 1n), 'evidence_wrong_advance');
    env.setItem({ ...CLAIM_ITEM_FIELDS, verdict: 2, delta: [0n, 0n], pAfter: [5000, 5000] });
    await rejects(quote(env, ADVANCE), 'evidence_no_advance');
    env.setItem({ ...CLAIM_ITEM_FIELDS, verdict: 0, judged: false, delta: [], pRefresh: [], pAfter: [] });
    await rejects(quote(env, ADVANCE), 'evidence_no_advance');
    // Taken: the note now holds the rest, which still waits; another advance is refused.
    env.setItem({ ...CLAIM_ITEM_FIELDS, prepaid: ADVANCE });
    await rejects(quote(env, ADVANCE), 'evidence_advance_taken');
    expect((await rejects(quote(env, STAKE - ADVANCE), 'market_not_final')).details).toMatchObject({ advance: '0' });
    // A relay of the advance on such an item is refused before any SOL is spent.
    env.state.roots.push(proven.get('evidence_advance')!.rootHex);
    await rejects(env.relay(bodyOf('evidence_advance')), 'evidence_advance_taken');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('once final, the claim spends the rest of the note and pays the payout less the advance', async () => {
    const env = await envWith();
    env.setItem({ ...CLAIM_ITEM_FIELDS, prepaid: ADVANCE });
    // The whole stake is no longer the note: the rest is.
    await rejects(quote(env, STAKE), 'evidence_wrong_stake');
    await rejects(quote(env, ADVANCE), 'evidence_wrong_stake');
    const q = await quote(env, STAKE - ADVANCE);
    const fee = BigInt(q.relayer_fee);
    // 5 × 1.21 = 6.05 in all, 0.5 of it paid already.
    expect(q).toMatchObject({
      amount: (STAKE - ADVANCE).toString(), expected_output: (6_050_000n - ADVANCE - fee).toString(),
      evidence: { payout: (6_050_000n - ADVANCE).toString(), winner: 1, advance: false, prepaid: ADVANCE.toString() },
    });
    // Cancelled: the stake back, less the advance.
    await env.setMarket(claimMarket({ status: VENUE_STATUS.CANCELLED, winner: 0 }));
    expect((await quote(env, STAKE - ADVANCE)).evidence).toMatchObject({ payout: (STAKE - ADVANCE).toString(), winner: 0 });
    // An item whose advance already covered its whole payout has nothing left to claim.
    const bold = evidenceDeltas([10000, 0], [500, 9500]);
    env.setPot({ ...CLAIM_POT, pos: bold.map((d) => (d > 0n ? d : 0n)), neg: bold.map((d) => (d < 0n ? -d : 0n)) });
    env.setItem({ ...CLAIM_ITEM_FIELDS, delta: bold, pRefresh: [10000, 0], pAfter: [500, 9500], prepaid: 487_500n });
    await env.setMarket(claimMarket({ winner: 1 }));
    await rejects(quote(env, STAKE - 487_500n), 'evidence_lost');
  });

  it('an advance on an item committed before the advance existed (168 bytes) prices the rent of its growth', async () => {
    const priced = { fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } };
    const env = await envWith(priced);
    await env.setMarket(openClaimMarket());
    const full = await quote(env, ADVANCE);
    env.setItem({ ...CLAIM_ITEM_FIELDS, legacy: true });
    const q = await quote(env, ADVANCE);
    const grow = rentFor(EVIDENCE_ITEM_BYTES) - rentFor(EVIDENCE_ITEM_BYTES - 8);
    expect(grow).toBe(8 * 6_960);
    expect(BigInt(q.network_rent_lamports) - BigInt(full.network_rent_lamports)).toBe(BigInt(grow));
    expect(BigInt(q.network_cost_usdc)).toBeGreaterThan(BigInt(full.network_cost_usdc));
    expect(q.evidence).toMatchObject({ advance: true, prepaid: '0' });
    // The final claim of a legacy item grows nothing.
    env.setItem({ ...CLAIM_ITEM_FIELDS, legacy: true });
    await env.setMarket(claimMarket());
    expect((await quote(env, STAKE)).network_rent_lamports).toBe((2 * NULLIFIER_RENT).toString());
    // The relay reads the same growth rent (the default env prices SOL at 0: the fee floor holds) and relays it.
    const plain = await ready('evidence_advance');
    plain.setItem({ ...CLAIM_ITEM_FIELDS, legacy: true });
    expect(await plain.relay(bodyOf('evidence_advance'))).toMatchObject({ status: 'confirmed' });
    expect(plain.chain.rentCalls).toContain(EVIDENCE_ITEM_BYTES - 8);
  });
});

describe('relay: evidence_commit refusals (stable codes, before any SOL is spent)', () => {
  it('shape: side 0, min_output 0, the content hash as recipient, evidence_market_id and the item named', async () => {
    const env = await ready('evidence_commit');
    await rejects(env.relay(bodyOf('evidence_commit', { side: 1 })), 'bad_side');
    await rejects(env.relay(bodyOf('evidence_commit', { min_output: '1' })), 'bad_min_output');
    await rejects(env.relay(bodyOf('evidence_commit', { recipient: PublicKey.default.toBase58() })), 'content_hash_required');
    const noId = bodyOf('evidence_commit');
    delete (noId as { evidence_market_id?: string }).evidence_market_id;
    await rejects(env.relay(noId), 'evidence_market_id_required');
    const noItem = bodyOf('evidence_commit');
    delete (noItem as { market?: string }).market;
    await rejects(env.relay(noItem), 'market_required');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('chain: the item is the PDA of (evidence_market_id, nf1) and new; the pot open; out_amount − fee = its stake', async () => {
    const env = await ready('evidence_commit');
    // Another market id (its pot exists too) does not derive this item; nor does a swapped item.
    await rejects(env.relay(bodyOf('evidence_commit', {}, { evidence_market_id: CLAIM_MARKET.toString() })), 'evidence_item_mismatch');
    await rejects(env.relay(bodyOf('evidence_commit', {}, { market: CLAIM_ITEM.toBase58() })), 'evidence_item_mismatch');
    env.chain.accounts.delete(POT.toBase58());
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_pot_not_found');
    env.setPot({ ...COMMIT_POT, closed: true });
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_cutoff_passed');
    env.setPot({ ...COMMIT_POT, cutoff: NOW + 10 });
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_cutoff_passed');
    env.setPot(COMMIT_POT);
    await env.setMarket(marketFields({ status: VENUE_STATUS.CLOSED }));
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_cutoff_passed');
    await env.setMarket(marketFields());
    env.setPot({ ...COMMIT_POT, stake: STAKE + 1n });
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_wrong_stake');
    env.setPot(COMMIT_POT);
    env.setItem({ itemId: evidenceItemId(MARKET_ID, proven.get('evidence_commit')!.plan.nf1), marketId: MARKET_ID });
    await rejects(env.relay(bodyOf('evidence_commit')), 'evidence_item_exists');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('evidence_market_id only on 16–17, a decimal u63 string', async () => {
    const env = await ready('evidence_claim');
    expect(() => parseRelayBody({ ...bodyOf('evidence_claim'), evidence_market_id: 515_151 }, { proofBytes: 128 })).toThrow(/evidence_market_id/);
    expect(() => parseRelayBody({ ...bodyOf('evidence_claim'), evidence_market_id: (1n << 63n).toString() }, { proofBytes: 128 })).toThrow(/evidence_market_id/);
    expect(parseRelayBody(bodyOf('evidence_claim'), { proofBytes: 128 })).toMatchObject({ evidenceMarketId: CLAIM_MARKET, args: { action: 17 } });
    await rejects(env.relay(bodyOf('evidence_claim', { action: VENUE_ACTION.MKT_REDEEM, side: 1 })), 'unexpected_evidence_market_id');
    await rejects(env.relay(bodyOf('evidence_claim', { action: 3, side: 1 })), 'unexpected_evidence_market_id');
    expect(env.run).not.toHaveBeenCalled();
  });
});

describe('relay: evidence_claim refusals (stable codes, before any SOL is spent)', () => {
  it('shape: side 0, min_output 0, no recipient, evidence_market_id named', async () => {
    const env = await ready('evidence_claim');
    await rejects(env.relay(bodyOf('evidence_claim', { side: 1 })), 'bad_side');
    await rejects(env.relay(bodyOf('evidence_claim', { min_output: '1' })), 'bad_min_output');
    await rejects(env.relay(bodyOf('evidence_claim', { recipient: Keypair.generate().publicKey.toBase58() })), 'unexpected_recipient');
    const noId = bodyOf('evidence_claim');
    delete (noId as { evidence_market_id?: string }).evidence_market_id;
    await rejects(env.relay(noId), 'evidence_market_id_required');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('chain: the item exists, is the venue\'s and that market\'s, unclaimed, the whole note, a final market, paid above the fee', async () => {
    const env = await ready('evidence_claim');
    await rejects(env.relay(bodyOf('evidence_claim', {}, { evidence_market_id: MARKET_ID.toString() })), 'evidence_item_mismatch');
    env.chain.accounts.set(CLAIM_ITEM.toBase58(), { owner: Keypair.generate().publicKey, data: encodeItem(itemFields(CLAIM_ITEM_FIELDS)) });
    await rejects(env.relay(bodyOf('evidence_claim')), 'not_an_evidence_item');
    env.chain.accounts.delete(CLAIM_ITEM.toBase58());
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_item_not_found');
    env.setItem({ ...CLAIM_ITEM_FIELDS, claimed: true });
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_already_claimed');
    env.setItem(CLAIM_ITEM_FIELDS);
    env.setPot({ ...CLAIM_POT, closed: true, claimed: 1, balance: 0n });
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_pot_swept');
    env.setPot(CLAIM_POT);
    env.setItem({ ...CLAIM_ITEM_FIELDS, stake: STAKE + 1n });
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_wrong_stake');
    env.setItem(CLAIM_ITEM_FIELDS);
    env.chain.accounts.delete(evidencePotAddress(CLAIM_MARKET, VENUE).toBase58());
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_pot_not_found');
    env.setPot(CLAIM_POT);
    await env.setMarket(claimMarket({ status: VENUE_STATUS.PENDING_RESOLUTION, winner: 0 }));
    await rejects(env.relay(bodyOf('evidence_claim')), 'market_not_final');
    // Outcome 2 won: Δ = −0.39, so 61 % of the stake comes back; a fully lost item (Δ ≤ −1) has nothing to claim.
    await env.setMarket(claimMarket({ winner: 2 }));
    env.setItem({ ...CLAIM_ITEM_FIELDS, delta: [DELTA[0]!, -100_000_000n] });
    await rejects(env.relay(bodyOf('evidence_claim')), 'evidence_lost');
    // A payout not above the relayer fee.
    env.setItem({ ...CLAIM_ITEM_FIELDS, delta: [DELTA[0]!, -99_900_000n] });
    await rejects(env.relay(bodyOf('evidence_claim')), 'proceeds_below_fee');
    expect(env.run).not.toHaveBeenCalled();
  });
});
