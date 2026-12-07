// Services wave 2 (NEAR-PORT §2.2): the resolution stage and turbo rounds end to end. The indexer side replays real
// venue logs (events encoded with the venue IDL's BorshCoder) through parseVeiledTx into migration 6's tables: market
// state from votes, disputes, committee and resolution events in chain order (any apply order, rollback by replay),
// price history, turbo rounds with per-side aggregates only. The API side serves them over Fastify's inject joined with
// live accounts of a fake cluster: votes, history, rounds, feeds (a real Pyth PriceUpdateV2 account and a real
// Chainlink Transmissions account) and wallet balances. A privacy block checks that nothing links two bets or two claims.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import BN from 'bn.js';
import bs58 from 'bs58';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { metadataHash } from '../../../packages/sdk/src/venue/ids.js';
import { VeiledApi } from '../../../packages/sdk/src/api/index.js';
import { buildApp, type AppDeps } from '../src/app.js';
import { WalletBalances } from '../src/chain/balances.js';
import { loadConfig } from '../src/config.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import { parseVeiledTx } from '../src/indexer/parse.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { hex } from '../src/util/bytes.js';
import { canonicalMetadata } from '../src/venue/metadata.js';
import { CHAINLINK_STORE } from '../src/venue/chainlink.js';
import { PYTH_RECEIVER } from '../src/venue/program.js';
import { parsePriceUpdate, PythParseError, scaledPrice } from '../src/venue/pyth.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { leavesEvent, parse, rawTx, transactData } from './helpers/chain-tx.js';
import { fx, PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import {
  configFields, encodeCommittee, encodeFeed, makeVenueEnv, MARKET, MARKET_ID, marketFields, PYTH_SOL, roundFields, roundKeys, SOL_FEED_ID,
  venueEventData, venueProgram, type VenueEnv,
} from './helpers/venue-env.js';

afterAll(() => stopProofWorkers());

const T = fx.transacts;
const VENUE = venueProgram.programId.toBase58();
const VENUE_ID = { venueProgramId: VENUE };
const NOW = Math.floor(Date.now() / 1000);
const key = (i: number) => new PublicKey(Buffer.alloc(32, i));
const bn = (v: bigint | number) => new BN(v.toString());
const sig = (i: number) => bs58.encode(Buffer.alloc(64, i));
type Db = { all(sql: string, args?: unknown[]): Promise<Record<string, unknown>[]> };
const dbOf = (repo: Repository) => (repo as unknown as { db: Db }).db;

// ---- the market's life: created, traded, closed early, three votes, counted, disputed, escalated, decided, resolved ----

const DOC = {
  question: 'Which chain settles the most stablecoin volume in 2027?',
  outcomeLabels: ['Solana', 'Ethereum', 'Tron'],
  description: 'Resolves on the published 2027 annual totals.',
  category: 3,
  resolutionSource: 'https://example.org/stablecoin-report-2027',
};
const HASH = metadataHash(DOC);
const CLOSE = NOW + 86_400;
const CLOSED_AT = NOW - 7_200;
const VD = NOW - 3_000; // voting deadline
const DD = NOW + 3_600; // dispute deadline
const ESC = NOW + 3_700;
const CLOSER = key(11);
const [VA, VB, VC] = [key(21), key(22), key(23)];
const DISPUTER = key(31);
const [M1, M2, M3] = [key(41), key(42), key(43)];

const E = {
  created: () =>
    venueEventData('MarketCreated', {
      market: MARKET, market_id: bn(MARKET_ID), n: 3, metadata_hash: [...HASH], close_ts: bn(CLOSE), resolution_deadline: bn(CLOSE + 8 * 86_400),
      liquidity: bn(300_000_000), lp: bn(300_000_000),
    }),
  traded: () =>
    venueEventData('MarketTraded', {
      market: MARKET, outcome: 2, direction: 1, usdc: bn(9_990_000), shares: bn(28_000_000), reserves: [109_000_000, 81_000_000, 109_000_000, 0].map(bn),
      fee_protocol: bn(99_900), fee_creator: bn(99_900), fee_lp: bn(0),
    }),
  liquidity: () =>
    venueEventData('LiquidityChanged', {
      market: MARKET, added: true, usdc: bn(30_000_000), lp: bn(30_000_000), total_lp: bn(330_000_000), reserves: [119_900_000, 89_100_000, 119_900_000, 0].map(bn),
    }),
  closed: () =>
    venueEventData('TradingClosed', { market: MARKET, by: CLOSER, previous_close_ts: bn(CLOSE), close_ts: bn(CLOSED_AT), evidence: 'https://example.org/early' }),
  early: () => venueEventData('EarlyCloseSet', { market: MARKET, allowed: false }),
  voted: (voter: PublicKey, outcome: number, i: number) =>
    venueEventData('Voted', {
      market: MARKET, voter, outcome, bond: bn(3_000_000), first: i !== 3, evidence: `https://example.org/vote-${i}`, voting_deadline: bn(VD),
      dispute_deadline: bn(DD), total_voters: i, total_bonded: bn(i * 3_000_000),
    }),
  counted: (outcome = 2) => venueEventData('VotesCounted', { market: MARKET, outcome, total_voters: 3, total_bonded: bn(9_000_000), dispute_deadline: bn(DD) }),
  disputed: () =>
    venueEventData('Disputed', { market: MARKET, disputer: DISPUTER, original_outcome: 2, proposed_outcome: 1, bond: bn(18_000_000), disputed_at: bn(DD - 100) }),
  escalated: () =>
    venueEventData('Escalated', { market: MARKET, actor: DISPUTER, reason: 2, escalated_at: bn(ESC), committee_deadline: bn(ESC + 7 * 86_400) }),
  committeeSet: () => venueEventData('CommitteeSet', { members: [M1, M2, M3], quorum: 2 }),
  committeeVoted: (m: PublicKey, o: number) => venueEventData('CommitteeVoted', { market: MARKET, member: m, outcome: o }),
  decided: () => venueEventData('CommitteeDecided', { market: MARKET, outcome: 1, votes: 2, decided_at: bn(ESC + 3_600) }),
  resolved: () =>
    venueEventData('Resolved', {
      market: MARKET, winner: 1, by: 4, actor: M2, resolved_at: bn(ESC + 3_600), slashed: bn(6_000_000), slashed_to_fees: bn(0), resolver_reward: bn(50_000),
    }),
  bondClaimed: () =>
    venueEventData('BondClaimed', {
      market: MARKET, claimant: VA, kind: 1, outcome: 1, bond: bn(3_000_000), slash_share: bn(6_000_000), reward: bn(50_000), paid: bn(9_050_000),
    }),
  cancelled: () => venueEventData('Cancelled', { market: MARKET, actor: M1, reason: 3 }),
  config: () => venueEventData('ConfigChanged', { field: 'paused' }),
};

// ---- a turbo round: opened by the keeper, three bets (two UP, one DOWN), settled DOWN, one claim, closed ----

const OPEN = NOW - 900;
const ROUND = roundKeys({ symbol: 'SOL', openTs: OPEN });
const KEEPER = key(51);
// Distinct gross amounts so a leak would be visible anywhere: each bet's amount and fee, and the claim's payout.
const BETS = [
  { side: 1, amount: 1_234_567n },
  { side: 1, amount: 2_345_678n },
  { side: 2, amount: 3_456_789n },
].map((b) => ({ ...b, fee: (b.amount * 50n) / 10_000n, stake: b.amount - (b.amount * 50n) / 10_000n }));
const POOL_UP = BETS[0]!.stake + BETS[1]!.stake;
const POOL_DOWN = BETS[2]!.stake;
const PAYOUT = (BETS[2]!.stake * (POOL_UP + POOL_DOWN)) / POOL_DOWN;
const FEE_POT = BETS.reduce((a, b) => a + b.fee, 0n);
const roundBase = { round: ROUND.address, asset_id: bn(ROUND.assetId) };

const R = {
  opened: () =>
    venueEventData('RoundOpened', {
      round: ROUND.address, round_id: [...ROUND.id], asset_id: bn(ROUND.assetId), symbol: 'SOL', opener: KEEPER, price_account: PYTH_SOL,
      feed_id: [...SOL_FEED_ID], price: bn(15_000_000_000), conf: bn(7_000_000), expo: -8, publish_time: bn(OPEN - 1), open_ts: bn(OPEN),
      close_ts: bn(OPEN + 300), betting_deadline: bn(OPEN + 240), close_window: bn(120),
    }),
  bet: (i: number) => {
    const b = BETS[i]!;
    const before = BETS.slice(0, i + 1);
    const pool = (side: number) => before.filter((x) => x.side === side).reduce((a, x) => a + x.stake, 0n);
    return venueEventData('TurboBet', { ...roundBase, side: b.side, amount: bn(b.amount), fee: bn(b.fee), stake: bn(b.stake), pool_up: bn(pool(1)), pool_down: bn(pool(2)) });
  },
  settled: () =>
    venueEventData('RoundSettled', {
      ...roundBase, price_account: PYTH_SOL, price: bn(14_900_000_000), conf: bn(6_500_000), expo: -8, publish_time: bn(OPEN + 300),
      baseline_price: bn(15_000_000_000), winner: 2, status: 2, pool_up: bn(POOL_UP), pool_down: bn(POOL_DOWN),
    }),
  claimed: () => venueEventData('TurboClaimed', { ...roundBase, side: 2, stake: bn(BETS[2]!.stake), payout: bn(PAYOUT), status: 2 }),
  closed: () =>
    venueEventData('RoundClosed', { ...roundBase, swept: bn(FEE_POT + 7n), fee_pot: bn(FEE_POT), unclaimed: bn(7n), rent_to: KEEPER }),
  feedSet: () =>
    venueEventData('TurboFeedSet', {
      feed: venueProgram.feedPda('SOL'), symbol: 'SOL', price_account: PYTH_SOL, feed_id: [...SOL_FEED_ID], duration: bn(300), close_window: bn(120), enabled: true,
    }),
};

/** A later program version's event (not in this IDL): Anchor's discriminator rule, sha256("event:NotInThisIdl")[..8]. */
const laterEvent = () => Buffer.concat([createHash('sha256').update('event:NotInThisIdl').digest().subarray(0, 8), Buffer.alloc(41, 3)]).toString('base64');

const venueLines = (payloads: string[]) => [
  `Program ${VENUE} invoke [2]`,
  ...payloads.map((p) => `Program data: ${p}`),
  `Program ${VENUE} consumed 120000 of 300000 compute units`,
  `Program ${VENUE} success`,
];

/** A `veiled` transact (action `action`, its Leaves naming `market` and `side`) that CPIs into the venue. */
function veiledTx(slot: number, action: number, payloads: string[], market: PublicKey, side: number, minted: bigint) {
  const raw = rawTx({
    slot,
    ixData: transactData(T.BUY),
    events: [{ name: 'Leaves', data: leavesEvent(T.BUY, { action, market, side, minted_amount: bn(minted) }) }],
  });
  raw.meta.logMessages = [
    `Program ${PROGRAM_ID} invoke [1]`,
    'Program log: Instruction: Transact',
    ...venueLines(payloads),
    `Program ${PROGRAM_ID} invoke [2]`,
    `Program ${PROGRAM_ID} success`,
    `Program ${PROGRAM_ID} success`,
  ];
  return raw;
}

/** One of the venue's own transactions (keeper, admin, voter): the venue at depth 1. */
function venueTx(slot: number, payloads: string[]) {
  return {
    slot,
    blockTime: NOW - 10_000 + slot,
    version: 'legacy',
    transaction: {
      signatures: [sig(slot % 250)],
      message: {
        accountKeys: [Keypair.generate().publicKey.toBase58(), VENUE],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
        instructions: [{ programIdIndex: 1, accounts: [0], data: bs58.encode(Buffer.alloc(9, 3)), stackHeight: null }],
      },
    },
    meta: {
      err: null, status: { Ok: null }, fee: 5000, preBalances: [10_000_000, 1], postBalances: [9_995_000, 1], innerInstructions: [],
      logMessages: [`Program ${VENUE} invoke [1]`, ...payloads.map((p) => `Program data: ${p}`), `Program ${VENUE} success`],
      preTokenBalances: [], postTokenBalances: [], rewards: [], loadedAddresses: { writable: [], readonly: [] }, computeUnitsConsumed: 20_000,
    },
  };
}

interface Step {
  sig: string;
  raw: unknown;
}
/** The whole history, in chain order (slot ascending). Signatures are 64-byte base58 strings, as on chain. */
const HISTORY: Step[] = [
  { sig: sig(1), raw: veiledTx(300, 11, [E.created()], MARKET, 3, 300_000_000n) },
  { sig: sig(2), raw: veiledTx(301, 5, [E.traded(), laterEvent()], MARKET, 2, 28_000_000n) },
  { sig: sig(3), raw: veiledTx(302, 9, [E.liquidity()], MARKET, 0, 30_000_000n) },
  { sig: sig(4), raw: venueTx(310, [E.closed(), E.early()]) },
  { sig: sig(5), raw: venueTx(320, [E.voted(VA, 1, 1)]) },
  { sig: sig(6), raw: venueTx(321, [E.voted(VB, 2, 2)]) },
  { sig: sig(7), raw: venueTx(322, [E.voted(VC, 2, 3)]) },
  { sig: sig(8), raw: venueTx(330, [E.counted()]) },
  { sig: sig(9), raw: venueTx(340, [E.disputed()]) },
  { sig: sig(10), raw: venueTx(341, [E.escalated(), E.committeeSet()]) },
  { sig: sig(11), raw: venueTx(350, [E.committeeVoted(M1, 1)]) },
  { sig: sig(12), raw: venueTx(351, [E.committeeVoted(M2, 1), E.decided()]) },
  { sig: sig(13), raw: venueTx(360, [E.resolved()]) },
  { sig: sig(14), raw: venueTx(370, [E.bondClaimed(), E.config()]) },
  // Turbo.
  { sig: sig(20), raw: venueTx(400, [R.feedSet(), R.opened()]) },
  { sig: sig(21), raw: veiledTx(401, 12, [R.bet(0)], ROUND.address, 1, BETS[0]!.stake) },
  { sig: sig(22), raw: veiledTx(402, 12, [R.bet(1)], ROUND.address, 1, BETS[1]!.stake) },
  { sig: sig(23), raw: veiledTx(403, 12, [R.bet(2)], ROUND.address, 2, BETS[2]!.stake) },
  { sig: sig(24), raw: venueTx(410, [R.settled()]) },
  { sig: sig(25), raw: veiledTx(420, 13, [R.claimed()], ROUND.address, 2, PAYOUT - 10_000n) },
  { sig: sig(26), raw: venueTx(500, [R.closed()]) },
];

async function indexed(order: Step[]): Promise<Repository> {
  const repo = await Repository.open('sqlite::memory:');
  for (const s of order) expect(await repo.applyTx(parseVeiledTx(program, s.sig, await parse(s.raw), false, VENUE_ID))).toBe(true);
  return repo;
}

/** Everything the index derived for the market and the round (what the routes read). */
async function snapshot(repo: Repository) {
  const m = MARKET.toBase58();
  return {
    state: (await repo.venueStates([m])).get(m) ?? null,
    votes: await repo.venueVotes(m, 255),
    disputes: await repo.venueDisputes(m, 10),
    committeeVotes: await repo.venueCommitteeVotes(m, 64),
    committee: await repo.latestCommitteeSet(),
    changes: await repo.venueChanges(m, 100),
    claims: await repo.venueBondClaims(m, 100),
    prices: await repo.venuePrices(m, { limit: 100 }),
    round: await repo.venueRound(ROUND.address.toBase58()),
  };
}

describe('migration 6 (venue_resolution_turbo)', () => {
  it('adds the resolution columns and the vote, dispute, committee, change, bond, price and round tables', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const m6 = MIGRATIONS.find((m) => m.name === 'venue_resolution_turbo')!;
    expect(m6.id).toBe(6);
    const db = dbOf(repo);
    const cols = async (t: string) => (await db.all(`PRAGMA table_info(${t})`)).map((c) => String(c.name));
    expect(await cols('venue_markets')).toEqual(expect.arrayContaining([
      'status', 'winner', 'resolved_by', 'voting_deadline', 'dispute_deadline', 'voted_outcome', 'total_bonded', 'escalated_at', 'committee_deadline',
      'committee_outcome', 'volume', 'trade_count',
    ]));
    for (const t of ['venue_votes', 'venue_disputes', 'venue_committee_sets', 'venue_committee_votes', 'venue_market_changes', 'venue_bond_claims', 'venue_prices', 'venue_rounds', 'venue_round_events']) {
      expect((await cols(t)).length).toBeGreaterThan(3);
    }
    // A bet row: which round, which side, where in the chain. No amount, fee, stake or note.
    expect(await cols('venue_round_bets')).toEqual(['signature', 'ord', 'round', 'side', 'slot']);
    expect((await db.all('SELECT id FROM schema_migrations ORDER BY id')).map((r) => Number(r.id))).toContain(6);
    await repo.close();
  });
});

describe('indexer: resolution events and turbo rounds, replayed', () => {
  let repo: Repository;
  beforeAll(async () => {
    repo = await indexed(HISTORY);
  });
  afterAll(() => repo.close());

  it('parses every event of the history into its rows; the later-stage event stays raw in the generic log', async () => {
    const r = parseVeiledTx(program, 'x', await parse(HISTORY[1]!.raw), false, VENUE_ID);
    expect(r.venue?.events.map((e) => e.name)).toEqual(['MarketTraded', 'Unknown']);
    const log = await repo.venueEvents({ limit: 100 });
    const names = new Set(log.map((e) => e.name));
    for (const n of [
      'MarketCreated', 'MarketTraded', 'LiquidityChanged', 'TradingClosed', 'EarlyCloseSet', 'Voted', 'VotesCounted', 'Disputed', 'Escalated', 'CommitteeSet',
      'CommitteeVoted', 'CommitteeDecided', 'Resolved', 'BondClaimed', 'ConfigChanged', 'TurboFeedSet', 'RoundOpened', 'TurboBet', 'RoundSettled',
      'TurboClaimed', 'RoundClosed', 'Unknown',
    ]) expect(names.has(n)).toBe(true);
  });

  it('the market state follows the events in chain order: closed early, voted, counted, disputed, escalated, decided, resolved', async () => {
    const s = await snapshot(repo);
    expect(s.state).toMatchObject({
      n: 3, status: 3, winner: 1, resolvedBy: 4, resolvedAt: ESC + 3_600, tradingClosed: true, closedTs: CLOSED_AT, earlyClose: false, votingDeadline: VD,
      disputeDeadline: DD, votedOutcome: 2, totalVoters: 3, totalBonded: '9000000', disputed: true, escalatedAt: ESC, escalateReason: 2,
      committeeDeadline: ESC + 7 * 86_400, committeeOutcome: 1, volume: '9990000', tradeCount: 1, cancelReason: null,
    });
    expect(s.votes.map((v) => [v.voter, v.outcome, v.bond, v.first])).toEqual([
      [VA.toBase58(), 1, '3000000', true], [VB.toBase58(), 2, '3000000', true], [VC.toBase58(), 2, '3000000', false],
    ]);
    expect(s.disputes).toEqual([expect.objectContaining({ disputer: DISPUTER.toBase58(), originalOutcome: 2, proposedOutcome: 1, bond: '18000000' })]);
    expect(s.committee).toMatchObject({ members: [M1, M2, M3].map((k) => k.toBase58()), quorum: 2 });
    expect(s.committeeVotes.map((c) => [c.member, c.outcome])).toEqual([[M1.toBase58(), 1], [M2.toBase58(), 1]]);
    expect(s.changes.map((c) => [c.event, c.outcome, c.code])).toEqual([
      ['TradingClosed', null, null], ['EarlyCloseSet', null, 0], ['VotesCounted', 2, null], ['Escalated', null, 2], ['CommitteeDecided', 1, null], ['Resolved', 1, 4],
    ]);
    expect(s.claims).toEqual([expect.objectContaining({ claimant: VA.toBase58(), kind: 1, outcome: 1, paid: '9050000' })]);
  });

  it('price history: the creation (liquidity split evenly), then the reserves after the trade and the LP change', async () => {
    const s = await snapshot(repo);
    expect(s.prices.map((p) => [p.source, p.slot])).toEqual([['create', 300], ['trade', 301], ['liquidity', 302]]);
    expect(s.prices[0]!.pricesBps).toEqual([3333, 3333, 3333]);
    for (const p of s.prices) expect(p.pricesBps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(9_997);
    // Outcome 2 was bought: it became the dearest (its reserve is the lowest).
    expect(s.prices[1]!.pricesBps[1]).toBeGreaterThan(s.prices[1]!.pricesBps[0]!);
    // `fromSlot` and the newest-N bound.
    expect((await repo.venuePrices(MARKET.toBase58(), { fromSlot: 301, limit: 100 })).map((p) => p.source)).toEqual(['trade', 'liquidity']);
    expect((await repo.venuePrices(MARKET.toBase58(), { limit: 1 })).map((p) => p.source)).toEqual(['liquidity']);
  });

  it('the round: opened, three bets counted per side, settled DOWN with fixed pools, closed with its pot', async () => {
    expect((await snapshot(repo)).round).toMatchObject({
      round: ROUND.address.toBase58(), roundId: hex(ROUND.id), assetId: ROUND.assetId.toString(), symbol: 'SOL', priceAccount: PYTH_SOL.toBase58(),
      feedId: hex(SOL_FEED_ID), openPrice: '15000000000', expo: -8, openTs: OPEN, closeTs: OPEN + 300, bettingDeadline: OPEN + 240, closeWindow: 120,
      status: 2, winner: 2, closePrice: '14900000000', poolUp: POOL_UP.toString(), poolDown: POOL_DOWN.toString(), betsUp: 2, betsDown: 1, closed: true,
      feePot: FEE_POT.toString(), unclaimed: '7',
    });
    const page = await repo.venueRounds({ symbol: 'SOL', status: 2, offset: 0, limit: 10 });
    expect(page.total).toBe(1);
    expect((await repo.venueRounds({ symbol: 'BTC', offset: 0, limit: 10 })).total).toBe(0);
    expect((await repo.venueRounds({ status: 1, offset: 0, limit: 10 })).total).toBe(0);
  });

  it('any apply order gives the same state (the two indexers may store transactions out of order)', async () => {
    const shuffled = [...HISTORY].reverse();
    // Swap a couple more so the creation lands in the middle.
    [shuffled[3], shuffled[10]] = [shuffled[10]!, shuffled[3]!];
    const other = await indexed(shuffled);
    expect(await snapshot(other)).toEqual(await snapshot(repo));
    await other.close();
  });

  it('a rollback leaves the state the remaining events give', async () => {
    const r = await indexed(HISTORY);
    await r.rollbackTx(sig(13)); // Resolved
    let s = (await snapshot(r)).state!;
    expect(s).toMatchObject({ status: 7, winner: null, resolvedBy: null, committeeOutcome: 1, disputed: true });
    await r.rollbackTx(sig(9)); // Disputed: still with the committee (Escalated stays)
    await r.rollbackTx(sig(10)); // Escalated + CommitteeSet
    s = (await snapshot(r)).state!;
    expect(s).toMatchObject({ status: 6, disputed: false, escalatedAt: null, votedOutcome: 2 });
    expect(await r.latestCommitteeSet()).toBeNull();
    await r.rollbackTx(sig(2)); // the trade: volume and its price point go
    s = (await snapshot(r)).state!;
    expect(s).toMatchObject({ volume: '0', tradeCount: 0 });
    expect((await r.venuePrices(MARKET.toBase58(), { limit: 10 })).map((p) => p.source)).toEqual(['create', 'liquidity']);
    // A bet rolled back: one bet fewer on its side.
    await r.rollbackTx(sig(22));
    expect(await r.venueRound(ROUND.address.toBase58())).toMatchObject({ betsUp: 1, betsDown: 1, poolUp: POOL_UP.toString() });
    await r.rollbackTx(sig(20));
    expect(await r.venueRound(ROUND.address.toBase58())).toBeNull();
    await r.rollbackTx(sig(1));
    expect((await r.venueStates([MARKET.toBase58()])).size).toBe(0);
    await r.close();
  });

  it('a tie goes to the committee (status disputed); a committee timeout cancels with its reason', async () => {
    const r = await indexed([HISTORY[0]!, { sig: sig(40), raw: venueTx(330, [E.counted(0)]) }]);
    expect((await snapshot(r)).state).toMatchObject({ status: 7, votedOutcome: null });
    await r.applyTx(parseVeiledTx(program, sig(41), await parse(venueTx(900, [E.cancelled()])), false, VENUE_ID));
    expect((await snapshot(r)).state).toMatchObject({ status: 4, cancelReason: 3 });
    await r.close();
  });
});

describe('privacy: nothing stored or served links two bets or two claims', () => {
  it('the index keeps no amount, fee or stake of a bet and nothing of a claim', async () => {
    const repo = await indexed(HISTORY);
    const db = dbOf(repo);
    // The generic log keeps only the round of a bet or a claim.
    const log = await repo.venueEvents({ limit: 100 });
    for (const e of log.filter((x) => x.name === 'TurboBet' || x.name === 'TurboClaimed')) expect(e.data).toEqual({ round: ROUND.address.toBase58() });
    // No venue table holds a bet's gross amount or fee, or the claim's payout (the `veiled` leaves hold the minted
    // amounts, as the chain's Leaves events do; those are per note, never joined to another note).
    const secrets = [...BETS.flatMap((b) => [b.amount.toString(), b.fee.toString()]), PAYOUT.toString()];
    const tables = (await db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'venue_%'")).map((r) => String(r.name));
    expect(tables).toContain('venue_round_bets');
    for (const t of tables) {
      const dump = JSON.stringify(await db.all(`SELECT * FROM ${t}`));
      // Whole numbers only: a timestamp from the clock (1796617263) may contain a fee's digits (6172) by chance.
      for (const x of secrets) expect(new RegExp(`(?<![0-9])${x}(?![0-9])`).test(dump), `${t} holds ${x}`).toBe(false);
    }
    await repo.close();
  });
});

// ---- the API ----

let app: FastifyInstance;
let env: VenueEnv;
let balanceReads = 0;
const WALLET = Keypair.generate().publicKey;
const LIVE_OPEN = NOW - 60;
const LIVE = roundKeys({ symbol: 'SOL', openTs: LIVE_OPEN });
const BTC_PYTH = Keypair.generate().publicKey;
/** Pyth BTC/USD (the id the devnet TurboFeed for BTC carries). */
const BTC_FEED_ID = Uint8Array.from(Buffer.from('e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43', 'hex'));
const PYTH_DATA = Buffer.from(readFileSync(new URL('./fixtures/pyth-sol-usd.base64', import.meta.url), 'utf8').trim(), 'base64');
/** Chainlink ETH/USD on devnet (solana/crates/veiled-chainlink fixture): its TurboFeed's feed_id is the account's bytes. */
const CL_ETH = new PublicKey('669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P');
const CL_ETH_FEED_ID = CL_ETH.toBytes();
const CL_ETH_DATA = Buffer.from(
  readFileSync(new URL('../../../solana/crates/veiled-chainlink/fixtures/eth-usd.base64', import.meta.url), 'utf8').trim(), 'base64',
);
const CL_ETH_META = JSON.parse(readFileSync(new URL('../../../solana/crates/veiled-chainlink/fixtures/eth-usd.json', import.meta.url), 'utf8')) as {
  latest: { timestamp: number; answer: string };
};

beforeAll(async () => {
  env = await makeVenueEnv({ now: () => NOW });
  // Bond floor 1 % of a 300 USDC market (3 USDC) above the flat 1 USDC vote bond.
  await env.setConfig(configFields({ bondFloorBps: 100 }));
  // The market as the chain holds it after the vote was counted: pending finalization, open to a dispute.
  await env.setMarket(
    marketFields({
      status: 6, closeTs: CLOSED_AT, metadataHash: HASH, trades: 1n,
      raw: {
        resolution_flags: 2, voting_deadline: bn(VD), dispute_deadline: bn(DD), bonds: [3_000_000, 6_000_000, 0, 0].map(bn), total_voters: 3,
        total_bonded: bn(9_000_000), tally_finalized: true, voted_outcome: 2,
      },
    }),
  );
  env.chain.accounts.set(venueProgram.committeePda.toBase58(), { owner: venueProgram.programId, data: await encodeCommittee([M1, M2, M3], 2) });
  // Turbo: a live round, three feeds (SOL with a real Pyth account, BTC whose price account is missing, ETH with a real
  // Chainlink account and its 30 s close window).
  await env.setRound(roundFields({ symbol: 'SOL', openTs: LIVE_OPEN, poolUp: 5_000_000n, poolDown: 2_000_000n, betsUp: 4, betsDown: 1, feePot: 35_175n }));
  const feed = async (symbol: string, priceAccount: PublicKey, feedId: Uint8Array, closeWindow = 120) =>
    env.chain.accounts.set(venueProgram.feedPda(symbol).toBase58(), {
      owner: venueProgram.programId,
      data: await encodeFeed({ symbol, priceAccount, feedId, duration: 300, closeWindow, enabled: true }),
    });
  await feed('SOL', PYTH_SOL, SOL_FEED_ID);
  await feed('BTC', BTC_PYTH, BTC_FEED_ID);
  await feed('ETH', CL_ETH, CL_ETH_FEED_ID, 30);
  env.chain.accounts.set(PYTH_SOL.toBase58(), { owner: new PublicKey(PYTH_RECEIVER), data: PYTH_DATA });
  env.chain.accounts.set(CL_ETH.toBase58(), { owner: new PublicKey(CHAINLINK_STORE), data: CL_ETH_DATA });

  for (const s of HISTORY) await env.repo.applyTx(parseVeiledTx(program, s.sig, await parse(s.raw), false, VENUE_ID));
  const c = canonicalMetadata(DOC, (id) => venueProgram.marketPda(id));
  await env.repo.putVenueMetadata({ hash: hex(HASH), marketId: c.marketId.toString(), market: c.marketPda.toBase58(), body: c.body, category: DOC.category });

  const balancesRpc = {
    getBalance: async () => {
      balanceReads++;
      return 2_500_000_000;
    },
    getTokenAccountsByOwner: async (owner: PublicKey) => {
      const acct = (amount: bigint) => {
        const d = Buffer.alloc(165);
        new PublicKey(USDC).toBuffer().copy(d, 0);
        owner.toBuffer().copy(d, 32);
        d.writeBigUInt64LE(amount, 64);
        return { pubkey: Keypair.generate().publicKey, account: { data: d, owner: PublicKey.default, lamports: 1, executable: false } };
      };
      return { context: { slot: 1 }, value: owner.equals(WALLET) ? [acct(12_500_000n), acct(500_000n)] : [] };
    },
  };
  const cfg = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', RATE_READ_PER_MIN: '500' });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const deps: AppDeps = {
    config: cfg,
    repo: env.repo,
    clusters: {},
    screening,
    program,
    state: env.svc.opts.state,
    relayer: env.svc,
    venue: { program: venueProgram, state: env.venueState },
    balances: new WalletBalances(balancesRpc as never, new PublicKey(USDC), { ttlMs: 10_000 }),
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'test',
    // Pyth Hermes has SOL's live price, not BTC's. (It would never stream ETH's Chainlink id: answering one anyway
    // shows the route never asks for it.)
    livePrices: {
      latest: (id, now) => (id === hex(SOL_FEED_ID) || id === hex(CL_ETH_FEED_ID) ? { price: 15012345678n, conf: 4200000n, expo: -8, publishTime: now - 1 } : null),
    },
  };
  app = await buildApp(deps);
}, 60_000);

afterAll(async () => {
  await app?.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /v1/venue/markets and /:id: resolution state, volume, search', () => {
  it('lists the market with its resolution state, the indexed volume, and finds it by text', async () => {
    const list = (await get('/v1/venue/markets')).json();
    const m = list.markets.find((x: { market: string }) => x.market === MARKET.toBase58());
    expect(m).toMatchObject({ status: 'pending_finalization', volume: '9990000', listed: true });
    expect(m.resolution).toMatchObject({
      status: 'pending_finalization', trading_ended: true, closed_early: true, voting_deadline: VD, dispute_deadline: DD,
      tallies: ['3000000', '6000000', '0'], total_voters: 3, total_bonded: '9000000', voted_outcome: 2, tie: false, dispute: null, resolved_by: null,
    });
    expect((await get('/v1/venue/markets?q=STABLECOIN')).json().count).toBe(1);
    expect((await get('/v1/venue/markets?q=tron')).json().count).toBe(1);
    expect((await get('/v1/venue/markets?q=nothing-like-this')).json()).toMatchObject({ count: 0, markets: [] });
  });

  it('the detail carries the same resolution block', async () => {
    const d = (await get(`/v1/venue/markets/${MARKET_ID}`)).json();
    expect(d.resolution).toMatchObject({ status: 'pending_finalization', voted_outcome: 2, committee_deadline: null });
    expect(d.volume).toBe('9990000');
  });
});

describe('GET /v1/venue/markets/:id/votes', () => {
  it('votes, the bonds a vote and a dispute cost now, the committee, the timeline', async () => {
    const r = await get(`/v1/venue/markets/${MARKET.toBase58()}/votes`);
    expect(r.statusCode).toBe(200);
    const v = r.json();
    expect(v).toMatchObject({
      market: MARKET.toBase58(), market_id: MARKET_ID.toString(), n: 3,
      // max(1 USDC, ceil(300 USDC × 1 %)) and 2 × 9 USDC bonded.
      required_vote_bond: '3000000', required_dispute_bond: '18000000', vote_open: false, dispute_open: true, min_voters: 3,
      committee: { members: [M1, M2, M3].map((k) => k.toBase58()), quorum: 2 },
    });
    expect(v.votes.map((x: { voter: string; outcome: number }) => [x.voter, x.outcome])).toEqual([[VA.toBase58(), 1], [VB.toBase58(), 2], [VC.toBase58(), 2]]);
    expect(v.votes[0]).toMatchObject({ bond: '3000000', first: true, evidence: 'https://example.org/vote-1', slot: 320 });
    // The index ran ahead of this fake chain (it already holds the dispute and the resolution).
    expect(v.dispute).toMatchObject({ disputer: DISPUTER.toBase58(), original_outcome: 2, proposed_outcome: 1, bond: '18000000' });
    expect(v.committee.votes).toHaveLength(2);
    expect(v.timeline.map((c: { event: string }) => c.event)).toEqual(['TradingClosed', 'EarlyCloseSet', 'VotesCounted', 'Escalated', 'CommitteeDecided', 'Resolved']);
    expect(v.bond_claims).toEqual([expect.objectContaining({ claimant: VA.toBase58(), paid: '9050000' })]);
  });

  it('without the Committee account, the members come from the last indexed CommitteeSet', async () => {
    const k = venueProgram.committeePda.toBase58();
    const saved = env.chain.accounts.get(k)!;
    env.chain.accounts.delete(k);
    env.venueState.invalidateConfig();
    const v = (await get(`/v1/venue/markets/${MARKET_ID}/votes`)).json();
    expect(v.committee).toMatchObject({ members: [M1, M2, M3].map((x) => x.toBase58()), quorum: 2 });
    env.chain.accounts.set(k, saved);
    env.venueState.invalidateConfig();
  });

  it('a market id that is not a venue market is 404 with the usual codes; garbage is 400', async () => {
    expect((await get(`/v1/venue/markets/999/votes`)).json().error.code).toBe('market_not_found');
    expect((await get(`/v1/venue/markets/${LIVE.address.toBase58()}/votes`)).json().error.code).toBe('not_a_venue_market');
    expect((await get('/v1/venue/markets/%20x/votes')).statusCode).toBe(400);
  });
});

describe('GET /v1/venue/markets/:id/history', () => {
  it('outcome prices after the creation, the trade and the LP change (0..1), oldest first; limit and from_slot', async () => {
    const h = (await get(`/v1/venue/markets/${MARKET_ID}/history`)).json();
    expect(h).toMatchObject({ market: MARKET.toBase58(), n: 3 });
    expect(h.points.map((p: { source: string; slot: number }) => [p.source, p.slot])).toEqual([['create', 300], ['trade', 301], ['liquidity', 302]]);
    expect(h.points[0].prices).toEqual([0.3333, 0.3333, 0.3333]);
    expect((await get(`/v1/venue/markets/${MARKET_ID}/history?limit=1`)).json().points.map((p: { source: string }) => p.source)).toEqual(['liquidity']);
    expect((await get(`/v1/venue/markets/${MARKET_ID}/history?from_slot=302`)).json().points).toHaveLength(1);
    expect((await get('/v1/venue/markets/31337/history')).json().error.code).toBe('market_not_found');
    expect((await get(`/v1/venue/markets/${MARKET_ID}/history?limit=x`)).statusCode).toBe(400);
  });
});

describe('GET /v1/venue/rounds, /v1/venue/rounds/:id, /v1/venue/turbo/feeds', () => {
  it('lists the live round (from its account) and the closed one (from the index), newest first', async () => {
    const r = (await get('/v1/venue/rounds')).json();
    expect(r).toMatchObject({ count: 2, offset: 0, limit: 50 });
    const [live, done] = r.rounds;
    expect(live).toMatchObject({
      round: LIVE.address.toBase58(), round_id: hex(LIVE.id), asset_id: LIVE.assetId.toString(), symbol: 'SOL', oracle: 'pyth', status: 'active', winner: null,
      open_ts: LIVE_OPEN, close_ts: LIVE_OPEN + 300, betting_deadline: LIVE_OPEN + 240, betting_open: true, pools: { up: '5000000', down: '2000000' },
      bets: { up: 4, down: 1 }, fee_pot: '35175', close_price: null, payout_ratio: null, closed: false, live: true,
      open_price: { price: '15000000000', expo: -8, value: '150' },
    });
    expect(done).toMatchObject({
      round: ROUND.address.toBase58(), oracle: 'pyth', status: 'resolved', winner: 'down', betting_open: false, pools: { up: POOL_UP.toString(), down: POOL_DOWN.toString() },
      bets: { up: 2, down: 1 }, fee_pot: FEE_POT.toString(), claimed: null, paid_out: null, closed: true, live: false,
      close_price: { price: '14900000000', value: '149' },
    });
    expect(done.payout_ratio).toBeCloseTo(Number(POOL_UP + POOL_DOWN) / Number(POOL_DOWN), 5);
    expect((await get('/v1/venue/rounds?status=resolved')).json().rounds.map((x: { round: string }) => x.round)).toEqual([ROUND.address.toBase58()]);
    expect((await get('/v1/venue/rounds?status=active&symbol=SOL')).json().rounds).toHaveLength(1);
    expect((await get('/v1/venue/rounds?symbol=BTC')).json()).toMatchObject({ count: 0, rounds: [] });
    expect((await get('/v1/venue/rounds?limit=1&offset=1')).json().rounds.map((x: { round: string }) => x.round)).toEqual([ROUND.address.toBase58()]);
    expect((await get('/v1/venue/rounds?status=open')).json().error.code).toBe('bad_input');
  });

  it('one round by PDA or by round id; a closed round from the index; 404 for none or another account', async () => {
    const byPda = (await get(`/v1/venue/rounds/${LIVE.address.toBase58()}`)).json();
    expect(byPda).toMatchObject({ round: LIVE.address.toBase58(), live: true, claimed: { up: '0', down: '0' }, paid_out: '0' });
    expect((await get(`/v1/venue/rounds/${hex(LIVE.id)}`)).json().round).toBe(LIVE.address.toBase58());
    expect((await get(`/v1/venue/rounds/${hex(ROUND.id).toUpperCase()}`)).json()).toMatchObject({ round: ROUND.address.toBase58(), closed: true });
    expect((await get(`/v1/venue/rounds/${Keypair.generate().publicKey.toBase58()}`)).json().error.code).toBe('round_not_found');
    expect((await get(`/v1/venue/rounds/${MARKET.toBase58()}`)).json().error.code).toBe('not_a_turbo_round');
    expect((await get('/v1/venue/rounds/zz')).statusCode).toBe(400);
  });

  it('feeds with the latest price (a real Pyth PriceUpdateV2 and a real Chainlink Transmissions account), or the reason there is none, and the live one', async () => {
    const f = (await get('/v1/venue/turbo/feeds')).json();
    expect(f.feeds.map((x: { symbol: string }) => x.symbol)).toEqual(['BTC', 'ETH', 'SOL']);
    const [btc, eth, sol] = f.feeds;
    expect(btc).toMatchObject({
      feed: venueProgram.feedPda('BTC').toBase58(), price_account: BTC_PYTH.toBase58(), feed_id: hex(BTC_FEED_ID), oracle: 'pyth', price: null,
      price_error: 'missing',
    });
    const p = parsePriceUpdate(PYTH_DATA);
    expect(sol).toMatchObject({
      feed: venueProgram.feedPda('SOL').toBase58(), symbol: 'SOL', price_account: PYTH_SOL.toBase58(), feed_id: hex(SOL_FEED_ID), oracle: 'pyth',
      duration: 300, close_window: 120, enabled: true, price_error: null,
      price: {
        price: p.price.toString(), conf: p.conf.toString(), expo: p.expo, value: scaledPrice(p.price, p.expo), publish_time: p.publishTime,
        verification: p.verification,
      },
    });
    expect(sol.price.age_sec).toBeGreaterThanOrEqual(0);
    // The live price (Pyth Hermes) is a separate field: rounds still open and settle on `price`.
    expect(sol.live).toMatchObject({ price: '15012345678', conf: '4200000', expo: -8, value: '150.12345678', age_sec: 1, source: 'pyth_hermes' });
    expect(btc.live).toBeNull();
    // Chainlink: feed_id is the account's bytes; price = answer, conf 0, expo −decimals, no verification level, and
    // never a Hermes price.
    expect(eth).toEqual({
      feed: venueProgram.feedPda('ETH').toBase58(), symbol: 'ETH', price_account: CL_ETH.toBase58(), feed_id: hex(CL_ETH_FEED_ID), oracle: 'chainlink',
      duration: 300, close_window: 30, enabled: true, price_error: null,
      price: {
        price: CL_ETH_META.latest.answer, conf: '0', expo: -8, value: scaledPrice(BigInt(CL_ETH_META.latest.answer), -8),
        publish_time: CL_ETH_META.latest.timestamp, age_sec: expect.any(Number), verification: null,
      },
      live: null,
    });
    expect(eth.price.value).toBe('1383.52183196');
  });
});

describe('GET /v1/wallet/:address/balances', () => {
  it('SOL and USDC over every token account of the mint, cached 10 s; 400 for a bad address', async () => {
    const r = (await get(`/v1/wallet/${WALLET.toBase58()}/balances`)).json();
    expect(r).toMatchObject({ address: WALLET.toBase58(), sol: '2500000000', usdc: '13000000', usdc_mint: USDC, usdc_account: true });
    const reads = balanceReads;
    await get(`/v1/wallet/${WALLET.toBase58()}/balances`);
    expect(balanceReads).toBe(reads);
    const empty = (await get(`/v1/wallet/${Keypair.generate().publicKey.toBase58()}/balances`)).json();
    expect(empty).toMatchObject({ usdc: '0', usdc_account: false });
    const bad = await get('/v1/wallet/not-a-wallet/balances');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('bad_input');
  });

  it('WalletBalances dedupes concurrent reads and bounds its cache', async () => {
    let calls = 0;
    const rpc = {
      getBalance: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return 1;
      },
      getTokenAccountsByOwner: async () => ({ context: { slot: 1 }, value: [] }),
    };
    let t = 0;
    const wb = new WalletBalances(rpc as never, new PublicKey(USDC), { ttlMs: 10_000, maxEntries: 2, now: () => t });
    const a = Keypair.generate().publicKey;
    await Promise.all([wb.get(a), wb.get(a), wb.get(a)]);
    expect(calls).toBe(1);
    await wb.get(Keypair.generate().publicKey);
    await wb.get(Keypair.generate().publicKey);
    // `a` was evicted (two entries at most): read again.
    await wb.get(a);
    expect(calls).toBe(4);
    t = 10_001;
    await wb.get(a);
    expect(calls).toBe(5);
  });
});

describe('privacy: no route output links two bets or two claims', () => {
  it('round views are per-side aggregates: no signature, no amount of a bet or claim, no list of bets', async () => {
    const secrets = [...HISTORY.filter((_, i) => i >= 15).map((s) => s.sig), ...BETS.flatMap((b) => [b.amount.toString(), b.fee.toString(), b.stake.toString()]), PAYOUT.toString()];
    const leaves = (v: unknown, out: string[] = [], keys: string[] = []): { out: string[]; keys: string[] } => {
      if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          keys.push(k);
          leaves(x, out, keys);
        }
      } else out.push(String(v));
      return { out, keys };
    };
    for (const url of ['/v1/venue/rounds', `/v1/venue/rounds/${ROUND.address.toBase58()}`, `/v1/venue/rounds/${LIVE.address.toBase58()}`]) {
      const { out, keys } = leaves((await get(url)).json());
      expect(keys.some((k) => /signature|nullifier|note|commitment|bettor|owner/i.test(k)), url).toBe(false);
      // The pools of the closed round are aggregates (POOL_DOWN equals its single DOWN bet's stake: the chain's own
      // RoundSettled shows it too); no other per-bet figure appears.
      for (const x of secrets.filter((s) => s !== POOL_DOWN.toString())) expect(out.includes(x), `${url} shows ${x}`).toBe(false);
      // Bets are counted per side, never listed.
      const body = (await get(url)).json() as { rounds?: { bets: unknown }[]; bets?: unknown };
      for (const r of body.rounds ?? [body]) expect(Object.keys(r.bets as object).sort()).toEqual(['down', 'up']);
    }
  });
});

describe('SDK client: the new methods hit the new routes', () => {
  it('venueVotes, venueHistory, venueRounds, venueRound, turboFeeds, walletBalances, markets filters', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const api = new VeiledApi({ baseUrl: `http://127.0.0.1:${port}` });
    expect((await api.venueVotes(MARKET_ID)).required_vote_bond).toBe('3000000');
    expect((await api.venueHistory(MARKET.toBase58(), { limit: 2 })).points).toHaveLength(2);
    expect((await api.venueRounds({ status: 'resolved' })).rounds[0]!.winner).toBe('down');
    expect((await api.venueRound(hex(LIVE.id))).live).toBe(true);
    const feeds = (await api.turboFeeds()).feeds;
    expect(feeds.map((x) => [x.symbol, x.oracle])).toEqual([['BTC', 'pyth'], ['ETH', 'chainlink'], ['SOL', 'pyth']]);
    expect((await api.walletBalances(WALLET.toBase58())).usdc).toBe('13000000');
    expect((await api.venueMarkets({ q: 'solana' })).count).toBe(1);
  });
});

describe('Pyth PriceUpdateV2 parser (the devnet fixture of solana/crates/veiled-pyth)', () => {
  it('reads the SOL/USD message: feed id, a positive price, its exponent, a plausible publish time, the posted slot', () => {
    const p = parsePriceUpdate(PYTH_DATA);
    expect(p.feedId).toBe(hex(SOL_FEED_ID));
    expect(p.price).toBeGreaterThan(0n);
    expect(p.expo).toBe(-8);
    expect(p.publishTime).toBeGreaterThan(1_700_000_000);
    expect(p.prevPublishTime).toBeLessThanOrEqual(p.publishTime);
    expect(p.postedSlot).toBeGreaterThan(0n);
    expect(['full', 'partial']).toContain(p.verification);
  });

  it('refuses another account type or a truncated one; scales prices exactly', () => {
    const other = Buffer.from(PYTH_DATA);
    other[0] ^= 0xff;
    expect(() => parsePriceUpdate(other)).toThrow(PythParseError);
    expect(() => parsePriceUpdate(PYTH_DATA.subarray(0, 100))).toThrow(PythParseError);
    expect(scaledPrice(15_012_345_678n, -8)).toBe('150.12345678');
    expect(scaledPrice(15_000_000_000n, -8)).toBe('150');
    expect(scaledPrice(-5n, -2)).toBe('-0.05');
    expect(scaledPrice(12n, 3)).toBe('12000');
  });
});
