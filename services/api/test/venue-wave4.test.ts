// Services wave 4: a market's trades and LP changes (newest first, paged, no wallet), the `venue` block of
// /v1/config, a wallet's votes, disputes and committee votes with what each bond can do now, the market `phase` (the
// stored status moved with the clock, as the program would) with its list filter, and the account cache under the
// routes: display reads may be served from it, quotes never are.
import { readFileSync } from 'node:fs';
import BN from 'bn.js';
import bs58 from 'bs58';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VeiledApi } from '../../../packages/sdk/src/api/index.js';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { CHAINLINK_STORE } from '../src/venue/chainlink.js';
import { CREATE_CLOSE_MAX_DELAY, CREATE_CLOSE_MIN_DELAY, CREATE_RESOLUTION_MAX_DELAY, PYTH_RECEIVER, VENUE_PAUSE, VENUE_STATUS } from '../src/venue/program.js';
import { VenueState } from '../src/venue/state.js';
import { venuePhase } from '../src/venue/view.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import {
  configFields, encodeCommittee, encodeFeed, globalsFields, makeVenueEnv, marketFields, PYTH_SOL, SOL_FEED_ID, venueProgram, type MarketFields,
  type VenueEnv,
} from './helpers/venue-env.js';

const NOW = Math.floor(Date.now() / 1000);
const bn = (v: bigint | number) => new BN(v.toString());
const key = (i: number) => new PublicKey(Buffer.alloc(32, i));
const sig = (i: number) => bs58.encode(Buffer.alloc(64, i));
const M = 1_000_000n;
type Db = { run(sql: string, args?: unknown[]): Promise<number> };
const dbOf = (env: VenueEnv) => (env.repo as unknown as { db: Db }).db;

const VOTER = key(61);
const OTHER = key(62);
const MEMBERS = [key(71), key(72), key(73)];

/** A market id per phase, and the fields that put it there (the stored state; the clock moves some of them). */
const mk = (id: bigint, over: Partial<MarketFields> = {}) =>
  marketFields({ id, createdAt: NOW - 3_600 - Number(id % 100n), closeTs: NOW + 86_400, resolutionDeadline: NOW + 10 * 86_400, ...over });
const after = { closeTs: NOW - 7_200 };
const PHASES: [bigint, MarketFields, string, string][] = [
  [7_001n, mk(7_001n), 'trading', 'active'],
  [7_002n, mk(7_002n, { closeTs: NOW - 100 }), 'closed', 'active'],
  [7_003n, mk(7_003n, { status: VENUE_STATUS.CLOSED, ...after }), 'closed', 'closed'],
  [7_004n, mk(7_004n, { status: VENUE_STATUS.PENDING_RESOLUTION, ...after, raw: { voting_deadline: bn(NOW + 3_600), total_voters: 1, bonds: [1, 0, 0, 0].map((x) => bn(x * 1_000_000)) } }), 'voting', 'pending_resolution'],
  // A window that closed short of the quorum (min_voters 3) stays open for the next vote.
  [7_005n, mk(7_005n, { status: VENUE_STATUS.PENDING_RESOLUTION, ...after, raw: { voting_deadline: bn(NOW - 60), total_voters: 2, bonds: [1, 1, 0, 0].map(bn) } }), 'voting', 'pending_resolution'],
  [7_006n, mk(7_006n, { status: VENUE_STATUS.PENDING_FINALIZATION, ...after, raw: { tally_finalized: true, voted_outcome: 2, voting_deadline: bn(NOW - 600), dispute_deadline: bn(NOW + 3_600), total_voters: 3, total_bonded: bn(6), bonds: [1, 5, 0, 0].map(bn) } }), 'dispute_window', 'pending_finalization'],
  [7_007n, mk(7_007n, { status: VENUE_STATUS.DISPUTED, ...after, raw: { tally_finalized: true, voted_outcome: 2, disputer: VOTER, dispute_outcome: 1, disputed_at: bn(NOW - 100), dispute_bond: bn(4n * M) } }), 'disputed', 'disputed'],
  [7_008n, mk(7_008n, { status: VENUE_STATUS.DISPUTED, ...after, raw: { disputer: OTHER, dispute_outcome: 3, disputed_at: bn(NOW - 200), escalation_tier: 2, escalated_at: bn(NOW - 100) } }), 'committee', 'disputed'],
  [7_009n, mk(7_009n, { status: VENUE_STATUS.RESOLVED, winner: 2, ...after }), 'resolved', 'resolved'],
  [7_010n, mk(7_010n, { status: VENUE_STATUS.CANCELLED, ...after }), 'cancelled', 'cancelled'],
  // Moved by the clock: a count whose dispute window is over is final (winner 2) on the next call.
  [7_011n, mk(7_011n, { status: VENUE_STATUS.PENDING_FINALIZATION, ...after, raw: { tally_finalized: true, voted_outcome: 2, voting_deadline: bn(NOW - 3 * 86_400), dispute_deadline: bn(NOW - 10), total_voters: 3, total_bonded: bn(6), bonds: [1, 5, 0, 0].map(bn) } }), 'resolved', 'pending_finalization'],
  // ... and an undecided market past its resolution deadline is cancelled.
  [7_012n, mk(7_012n, { closeTs: NOW - 20 * 86_400, resolutionDeadline: NOW - 10 }), 'cancelled', 'active'],
  // A dispute left with no committee decision past twice the timeout (7 d each) is cancelled.
  [7_013n, mk(7_013n, { status: VENUE_STATUS.DISPUTED, closeTs: NOW - 30 * 86_400, raw: { disputer: OTHER, dispute_outcome: 1, disputed_at: bn(NOW - 15 * 86_400) } }), 'cancelled', 'disputed'],
];
const pda = (id: bigint) => venueProgram.marketPda(id).toBase58();

let env: VenueEnv;
let app: FastifyInstance;
let api: VeiledApi;

async function appFor(e: VenueEnv, state: VenueState): Promise<FastifyInstance> {
  const cfg = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', RATE_READ_PER_MIN: '100000' });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const deps: AppDeps = {
    config: cfg,
    repo: e.repo,
    clusters: {},
    screening,
    program,
    state: e.svc.opts.state,
    venue: { program: venueProgram, state },
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'test',
  };
  return buildApp(deps);
}

// ---- indexed rows (as the indexer writes them from MarketTraded, LiquidityChanged, VoteCast, ...) ----

const TRADED = pda(7_001n);
async function seed(e: VenueEnv) {
  const db = dbOf(e);
  const res = (r: number[]) => JSON.stringify(r.map((x) => String(x)));
  const trade = (s: number, ord: number, slot: number, outcome: number, direction: number, usdc: bigint) =>
    db.run(
      'INSERT INTO venue_trades (signature, ord, market, outcome, direction, usdc, shares, reserves, fee_protocol, fee_creator, fee_lp, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)',
      [sig(s), ord, TRADED, outcome, direction, String(usdc), String(usdc * 2n), res([100 + s, 90, 110]), '100', '200', '300', slot, NOW - 1_000 + slot],
    );
  const lp = (s: number, ord: number, slot: number, added: number, usdc: bigint) =>
    db.run(
      'INSERT INTO venue_liquidity (signature, ord, market, added, usdc, lp, total_lp, reserves, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [sig(s), ord, TRADED, added, String(usdc), String(usdc), String(300n * M + usdc), res([1, 2, 3]), slot, null],
    );
  await trade(1, 0, 10, 1, 1, 5n * M);
  await lp(2, 0, 11, 1, 50n * M);
  await trade(3, 0, 12, 2, 2, 3n * M);
  // Two events in one transaction (same slot and signature): ord orders them.
  await trade(4, 0, 13, 1, 1, 1n * M);
  await lp(4, 1, 13, 0, 7n * M);
  // Another market's trade never shows.
  await db.run(
    'INSERT INTO venue_trades (signature, ord, market, outcome, direction, usdc, shares, reserves, fee_protocol, fee_creator, fee_lp, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)',
    [sig(9), 0, pda(7_002n), 1, 1, '1', '1', res([1, 1, 1]), '0', '0', '0', 14, null],
  );

  const vote = (s: number, market: string, voter: PublicKey, outcome: number, slot: number) =>
    db.run(
      'INSERT INTO venue_votes (signature, ord, market, voter, outcome, bond, first, evidence, voting_deadline, dispute_deadline, total_voters, total_bonded, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)',
      [sig(s), 0, market, voter.toBase58(), outcome, String(2n * M), 1, 'https://example.org/e', 0, 0, 1, String(2n * M), slot, NOW - 500 + slot],
    );
  // VOTER: a vote on a market still voting (locked), a winning vote on a resolved market (claimable), a losing one
  // (slashed), a winning one already claimed (Vote PDA closed, claim indexed), one on a market the clock has resolved
  // (claimable), one on a cancelled market whose Vote PDA is gone (claimed, claim not indexed yet).
  await vote(21, pda(7_004n), VOTER, 1, 30);
  await vote(22, pda(7_009n), VOTER, 2, 31);
  await vote(23, pda(7_009n), OTHER, 1, 32);
  await vote(24, pda(7_006n), VOTER, 2, 33);
  await vote(25, pda(7_011n), VOTER, 2, 34);
  await vote(26, pda(7_010n), VOTER, 3, 35);
  await vote(27, pda(7_014n), VOTER, 1, 36);
  await db.run(
    'INSERT INTO venue_bond_claims (signature, ord, market, claimant, kind, outcome, bond, slash_share, reward, paid, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)',
    [sig(41), 0, pda(7_014n), VOTER.toBase58(), 1, 1, String(2n * M), String(M), '0', String(3n * M), 50, null],
  );
  // Disputes: VOTER's on 7007 (still disputed: locked); OTHER's on 7008 (not VOTER's: never shown).
  const dispute = (s: number, market: string, who: PublicKey, proposed: number, slot: number) =>
    db.run(
      'INSERT INTO venue_disputes (signature, ord, market, disputer, original_outcome, proposed_outcome, bond, disputed_at, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [sig(s), 0, market, who.toBase58(), 2, proposed, String(4n * M), NOW - 100, slot, null],
    );
  await dispute(31, pda(7_007n), VOTER, 1, 40);
  await dispute(32, pda(7_008n), OTHER, 3, 41);
  // A committee member's vote.
  await db.run('INSERT INTO venue_committee_votes (signature, ord, market, member, outcome, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
    sig(51), 0, pda(7_008n), MEMBERS[0]!.toBase58(), 3, 45, null,
  ]);
}

/** Vote PDAs on chain: open for every indexed vote except the claimed ones (closed on claim). */
async function votePdas(e: VenueEnv) {
  for (const [market, voter] of [[7_004n, VOTER], [7_009n, VOTER], [7_009n, OTHER], [7_006n, VOTER], [7_011n, VOTER]] as const) {
    e.chain.accounts.set(venueProgram.votePda(venueProgram.marketPda(market), voter).toBase58(), { owner: venueProgram.programId, data: Buffer.alloc(80) });
  }
}

beforeAll(async () => {
  env = await makeVenueEnv();
  for (const [, f] of PHASES) await env.setMarket(f);
  // 7014: resolved to 1, where VOTER's vote won and was claimed.
  await env.setMarket(mk(7_014n, { status: VENUE_STATUS.RESOLVED, winner: 1, ...after }));
  await env.setGlobals(globalsFields());
  env.chain.accounts.set(venueProgram.committeePda.toBase58(), { owner: venueProgram.programId, data: await encodeCommittee(MEMBERS, 2) });
  env.chain.accounts.set(venueProgram.feedPda('SOL').toBase58(), {
    owner: venueProgram.programId,
    data: await encodeFeed({ symbol: 'SOL', priceAccount: PYTH_SOL, feedId: SOL_FEED_ID, duration: 300, closeWindow: 120, enabled: true }),
  });
  await seed(env);
  await votePdas(env);
  app = await appFor(env, env.venueState);
  api = new VeiledApi({
    baseUrl: 'http://api.test',
    fetch: (async (url: string) => {
      const u = new URL(url);
      const r = await app.inject({ method: 'GET', url: u.pathname + u.search });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('market phase', () => {
  it('every phase, moved with the clock as the program would (list and detail)', async () => {
    const r = (await get('/v1/venue/markets?limit=200')).json();
    const byId = new Map<string, { phase: string; status: string }>(r.markets.map((m: { market_id: string; phase: string; status: string }) => [m.market_id, m]));
    for (const [id, , phase, status] of PHASES) {
      expect(byId.get(id.toString()), `market ${id}`).toMatchObject({ phase, status });
      const d = (await get(`/v1/venue/markets/${id}`)).json();
      expect(d.phase, `detail ${id}`).toBe(phase);
    }
  });

  it('filters the list by phase, and refuses an unknown one', async () => {
    const r = (await get('/v1/venue/markets?phase=cancelled&limit=200')).json();
    expect(r.markets.map((m: { market_id: string }) => m.market_id).sort()).toEqual(['7010', '7012', '7013']);
    expect(r.count).toBe(3);
    const s = await api.venueMarkets({ phase: 'resolved', limit: 200 });
    expect(s.markets.map((m) => m.market_id).sort()).toEqual(['7009', '7011', '7014']);
    const bad = await get('/v1/venue/markets?phase=open');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('bad_input');
  });

  it('votes: the vote and dispute rules follow the phase (a reopened window takes a vote; a closed count takes none)', async () => {
    const reopened = (await get('/v1/venue/markets/7005/votes')).json();
    expect(reopened).toMatchObject({ phase: 'voting', vote_open: true, dispute_open: false });
    const window = (await get('/v1/venue/markets/7006/votes')).json();
    expect(window).toMatchObject({ phase: 'dispute_window', vote_open: false, dispute_open: true });
    // Stored PENDING_FINALIZATION, but the window is over: final on the next call, so no dispute.
    const over = (await get('/v1/venue/markets/7011/votes')).json();
    expect(over).toMatchObject({ phase: 'resolved', vote_open: false, dispute_open: false });
  });

  it('without VenueConfig the stored status is named as is', async () => {
    const [, f] = PHASES.find(([id]) => id === 7_011n)!;
    const m = (await env.venueState.readMarket(venueProgram.marketPda(f.id))) as { kind: 'market'; market: Parameters<typeof venuePhase>[0] };
    expect(venuePhase(m.market, null, NOW)).toBe('dispute_window');
  });
});

describe('market resolution: the bond bookkeeping', () => {
  it('bond_pool, resolver_reward, win_claimed and dispute_claimed as the account stores them (list, detail, votes)', async () => {
    const e = await makeVenueEnv();
    const DISP = key(91);
    // Resolved to 2 over a losing dispute (1 + 9 USDC lost to 2 USDC won); the second winning voter has claimed
    // (1 USDC stake + 5 USDC share out of the pool), the first one, the resolver, not yet.
    await e.setMarket(mk(7_301n, {
      status: VENUE_STATUS.RESOLVED, winner: 2, ...after,
      raw: {
        bonds: [1, 2, 0, 0].map((x) => bn(BigInt(x) * M)), total_voters: 3, total_bonded: bn(3n * M), tally_finalized: true, voted_outcome: 2,
        disputer: DISP, dispute_outcome: 1, dispute_bond: bn(9n * M), bond_pool: bn(6n * M), resolver_reward: bn(9_950), win_claimed: bn(M),
      },
    }));
    // Cancelled: the disputer took the bond back.
    await e.setMarket(mk(7_302n, { status: VENUE_STATUS.CANCELLED, ...after, raw: { disputer: DISP, dispute_outcome: 3, dispute_bond: bn(4n * M), dispute_claimed: true } }));
    await e.setMarket(mk(7_303n));
    const a = await appFor(e, e.venueState);
    try {
      const want = { bond_pool: '6000000', resolver_reward: '9950', win_claimed: '1000000', dispute_claimed: false };
      const list = (await a.inject({ method: 'GET', url: '/v1/venue/markets?limit=200' })).json();
      const byId = new Map<string, { resolution: Record<string, unknown> }>(list.markets.map((m: { market_id: string; resolution: Record<string, unknown> }) => [m.market_id, m]));
      expect(byId.get('7301')!.resolution).toMatchObject(want);
      expect(byId.get('7302')!.resolution).toMatchObject({ bond_pool: '0', resolver_reward: '0', win_claimed: '0', dispute_claimed: true });
      expect(byId.get('7303')!.resolution).toMatchObject({ bond_pool: '0', resolver_reward: '0', win_claimed: '0', dispute_claimed: false });
      expect((await a.inject({ method: 'GET', url: '/v1/venue/markets/7301' })).json().resolution).toMatchObject(want);
      expect((await a.inject({ method: 'GET', url: '/v1/venue/markets/7301/votes' })).json().resolution).toMatchObject(want);
    } finally {
      await a.close();
    }
  });
});

describe('GET /v1/venue/activity', () => {
  it('the newest buys and sells across every market, each with its market and id; no LP rows, nothing names a wallet', async () => {
    const r = await get('/v1/venue/activity');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.trades.map((t: { kind: string; slot: number; market: string }) => `${t.kind}@${t.slot}:${t.market === TRADED ? 'A' : 'B'}`)).toEqual([
      'buy@14:B', 'buy@13:A', 'sell@12:A', 'buy@10:A',
    ]);
    expect(body.trades[2]).toEqual({
      // No venue_markets row in this fixture (the markets are read from their accounts): the id is null, the PDA names it.
      market: TRADED, market_id: null, kind: 'sell', outcome: 2, usdc: '3000000', shares: '6000000', signature: sig(3), slot: 12, block_time: NOW - 1_000 + 12,
    });
    for (const k of [VOTER, OTHER, ...MEMBERS]) expect(r.body).not.toContain(k.toBase58());
    expect((await api.venueActivity({ limit: 2 })).trades.map((t) => t.slot)).toEqual([14, 13]);
  });

  it('refuses a bad limit', async () => {
    for (const q of ['limit=-1', 'limit=x']) expect((await get(`/v1/venue/activity?${q}`)).statusCode).toBe(400);
  });
});

describe('GET /v1/venue/markets/:id/trades', () => {
  it('trades and LP changes, newest first, with fees and reserves after; nothing names a wallet', async () => {
    const r = await get('/v1/venue/markets/7001/trades');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.market).toBe(TRADED);
    expect(body.next).toBeNull();
    expect(body.trades.map((t: { kind: string; slot: number }) => `${t.kind}@${t.slot}`)).toEqual(['lp_withdraw@13', 'buy@13', 'sell@12', 'lp_add@11', 'buy@10']);
    expect(body.trades[2]).toEqual({
      kind: 'sell', outcome: 2, usdc: '3000000', shares: '6000000', lp: null, total_lp: null, fees: { protocol: '100', creator: '200', lp: '300' },
      reserves_after: ['103', '90', '110'], signature: sig(3), slot: 12, block_time: NOW - 1_000 + 12,
    });
    expect(body.trades[0]).toEqual({
      kind: 'lp_withdraw', outcome: null, usdc: '7000000', shares: null, lp: '7000000', total_lp: '307000000', fees: null, reserves_after: ['1', '2', '3'],
      signature: sig(4), slot: 13, block_time: null,
    });
    const text = r.body;
    for (const k of [VOTER, OTHER, ...MEMBERS]) expect(text).not.toContain(k.toBase58());
    expect(Object.keys(body.trades[0]).sort()).toEqual(['block_time', 'fees', 'kind', 'lp', 'outcome', 'reserves_after', 'shares', 'signature', 'slot', 'total_lp', 'usdc']);
  });

  it('pages with `next` (slot:signature:ord) and with a plain slot', async () => {
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 5; i++) {
      const page = await api.venueTrades(7_001n, { limit: 2, before });
      seen.push(...page.trades.map((t) => `${t.kind}@${t.slot}`));
      if (!page.next) break;
      before = page.next;
    }
    expect(seen).toEqual(['lp_withdraw@13', 'buy@13', 'sell@12', 'lp_add@11', 'buy@10']);
    // The first page of 2 ends inside slot 13: the next page starts at the other event of that transaction.
    const first = (await get('/v1/venue/markets/7001/trades?limit=1')).json();
    expect(first.next).toBe(`13:${sig(4)}:1`);
    const second = (await get(`/v1/venue/markets/7001/trades?limit=1&before=${first.next}`)).json();
    expect(second.trades[0]).toMatchObject({ kind: 'buy', slot: 13 });
    const bySlot = (await get('/v1/venue/markets/7001/trades?before=12')).json();
    expect(bySlot.trades.map((t: { slot: number }) => t.slot)).toEqual([11, 10]);
  });

  it('an existing market with no trades answers an empty page; others 404; a bad cursor or limit 400', async () => {
    expect((await get('/v1/venue/markets/7003/trades')).json()).toEqual({ market: pda(7_003n), trades: [], next: null });
    const missing = await get('/v1/venue/markets/99999/trades');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('market_not_found');
    for (const q of ['before=abc', 'before=12:xyz:1', `before=12:${sig(1)}`, 'limit=-1', 'limit=x']) {
      const r = await get(`/v1/venue/markets/7001/trades?${q}`);
      expect(r.statusCode, q).toBe(400);
    }
    // limit clamps to 1..200 (house style).
    expect((await get('/v1/venue/markets/7001/trades?limit=500')).json().trades).toHaveLength(5);
    expect((await get('/v1/venue/markets/7001/trades?limit=0')).json().trades).toHaveLength(1);
  });
});

describe('GET /v1/venue/votes?voter=', () => {
  it("a wallet's votes, newest first, with each bond's state now", async () => {
    const r = await api.venueVoter(VOTER.toBase58());
    expect(r.voter).toBe(VOTER.toBase58());
    const states = r.votes.map((v) => [v.market_id, v.phase, v.winner, v.claim.state]);
    expect(states).toEqual([
      ['7014', 'resolved', 1, 'claimed'],
      ['7010', 'cancelled', null, 'claimed'],
      ['7011', 'resolved', 2, 'claimable'],
      ['7006', 'dispute_window', null, 'locked'],
      ['7009', 'resolved', 2, 'claimable'],
      ['7004', 'voting', null, 'locked'],
    ]);
    expect(r.votes[0]).toMatchObject({ outcome: 1, bond: '2000000', first: true, evidence: 'https://example.org/e', claim: { paid: '3000000', signature: sig(41) }, signature: sig(27) });
    // Claimed without an indexed claim (the Vote PDA is closed): no amount to show.
    expect(r.votes[1]!.claim).toEqual({ state: 'claimed', paid: null, signature: null });
    // OTHER's vote is not VOTER's.
    expect(r.votes.some((v) => v.signature === sig(23))).toBe(false);
  });

  it('a losing vote is slashed; disputes and committee votes', async () => {
    const other = await api.venueVoter(OTHER.toBase58());
    expect(other.votes.map((v) => [v.market_id, v.claim.state])).toEqual([['7009', 'slashed']]);
    expect(other.disputes.map((d) => [d.market_id, d.phase, d.claim.state])).toEqual([['7008', 'committee', 'locked']]);
    const mine = await api.venueVoter(VOTER.toBase58());
    expect(mine.disputes).toHaveLength(1);
    expect(mine.disputes[0]).toMatchObject({ market_id: '7007', phase: 'disputed', original_outcome: 2, proposed_outcome: 1, bond: '4000000', claim: { state: 'locked' } });
    expect(mine.committee_votes).toEqual([]);
    const member = await api.venueVoter(MEMBERS[0]!.toBase58());
    expect(member.committee_votes).toEqual([expect.objectContaining({ market_id: '7008', phase: 'committee', outcome: 3, signature: sig(51), slot: 45 })]);
    expect(member.votes).toEqual([]);
  });

  it('dispute bonds once final: claimable when the dispute won or the market was cancelled, else slashed; claimed once dispute_claimed', async () => {
    const e = await makeVenueEnv();
    const DISP = key(81);
    const base = { status: VENUE_STATUS.RESOLVED, ...after };
    await e.setMarket(mk(7_101n, { ...base, winner: 1, raw: { disputer: DISP, dispute_outcome: 1 } }));
    await e.setMarket(mk(7_102n, { ...base, winner: 2, raw: { disputer: DISP, dispute_outcome: 1 } }));
    await e.setMarket(mk(7_103n, { status: VENUE_STATUS.CANCELLED, ...after, raw: { disputer: DISP, dispute_outcome: 3 } }));
    await e.setMarket(mk(7_104n, { ...base, winner: 3, raw: { disputer: DISP, dispute_outcome: 3, dispute_claimed: true } }));
    const db = dbOf(e);
    for (const [i, id, proposed] of [[1, 7_101n, 1], [2, 7_102n, 1], [3, 7_103n, 3], [4, 7_104n, 3]] as const) {
      await db.run(
        'INSERT INTO venue_disputes (signature, ord, market, disputer, original_outcome, proposed_outcome, bond, disputed_at, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [sig(i), 0, pda(id), DISP.toBase58(), 2, proposed, '8000000', NOW - 100, 100 + i, null],
      );
    }
    const a = await appFor(e, e.venueState);
    try {
      const r = (await a.inject({ method: 'GET', url: `/v1/venue/votes?voter=${DISP.toBase58()}` })).json();
      expect(r.disputes.map((d: { market_id: string; claim: { state: string } }) => [d.market_id, d.claim.state])).toEqual([
        ['7104', 'claimed'], ['7103', 'claimable'], ['7102', 'slashed'], ['7101', 'claimable'],
      ]);
    } finally {
      await a.close();
    }
  });

  it('limits each list, needs a wallet, and answers nothing about private actions', async () => {
    const r = await get(`/v1/venue/votes?voter=${VOTER.toBase58()}&limit=2`);
    expect(r.json().votes).toHaveLength(2);
    expect(Object.keys(r.json()).sort()).toEqual(['committee_votes', 'disputes', 'read_at', 'voter', 'votes']);
    expect((await get('/v1/venue/votes')).statusCode).toBe(400);
    expect((await get('/v1/venue/votes?voter=not-a-key')).statusCode).toBe(400);
    // A wallet with nothing public: empty lists (trades, LP, bets and parlays are relayed and never listed here).
    const none = (await get(`/v1/venue/votes?voter=${key(99).toBase58()}`)).json();
    expect(none).toMatchObject({ votes: [], disputes: [], committee_votes: [] });
  });
});

describe('/v1/config venue', () => {
  it('the venue settings from VenueConfig, the committee, the parlay pool and the feed count', async () => {
    const c = await api.config();
    expect(c.venue_deployed).toBe(true);
    expect(c.venue).toEqual({
      fees: { protocol_bps: 100, creator_bps: 100, lp_bps: 100 },
      min_trade: '1000000',
      min_liquidity: '10000000',
      creation_fee: '0',
      max_buy_bps: 1_000,
      close_time: {
        min_delay_sec: CREATE_CLOSE_MIN_DELAY,
        max_delay_sec: CREATE_CLOSE_MAX_DELAY,
        min_resolution_delay_sec: 3 * 86_400,
        max_resolution_delay_sec: CREATE_RESOLUTION_MAX_DELAY,
      },
      resolution: {
        vote_bond: '1000000',
        bond_floor_bps: 0,
        dispute_bond_multiplier: 2,
        vote_window_sec: 86_400,
        dispute_window_sec: 86_400,
        committee_window_sec: 7 * 86_400,
        min_voters: 3,
        resolver_reward_bps: 50,
        winner_claim_priority_sec: 3_600,
      },
      // The members too, so the committee desk reads them without a market's /votes.
      committee: { size: 3, quorum: 2, members: MEMBERS.map((k) => k.toBase58()) },
      paused: { bits: 0, trading: false, create: false, lp_add: false, turbo: false, parlay: false },
      parlay: {
        enabled: true, min_stake: '100000', max_payout: '100000000000', fee_bps: 200, default_leg_cap_bps: 100, max_combined_odds_bps: '10000000', min_legs: 2, max_legs: 4,
        // set_parlay_risk never called: fair odds, no aggregate cap.
        leg_margin_bps: 0, leg_exposure_cap_bps: 0,
      },
      turbo_feeds: 1,
    });
  });

  it('pause bits; null parlay before init_parlay; null committee before one is set; null before VenueConfig', async () => {
    await env.setConfig(configFields({ paused: VENUE_PAUSE.TRADING | VENUE_PAUSE.PARLAY }));
    const committee = env.chain.accounts.get(venueProgram.committeePda.toBase58())!;
    const globals = env.chain.accounts.get(venueProgram.parlayGlobalsPda.toBase58())!;
    const config = env.chain.accounts.get(venueProgram.configPda.toBase58())!;
    env.chain.accounts.delete(venueProgram.committeePda.toBase58());
    env.chain.accounts.delete(venueProgram.parlayGlobalsPda.toBase58());
    try {
      const v = (await get('/v1/config')).json().venue;
      expect(v.paused).toEqual({ bits: 17, trading: true, create: false, lp_add: false, turbo: false, parlay: true });
      expect(v.committee).toBeNull();
      expect(v.parlay).toBeNull();
      env.chain.accounts.delete(venueProgram.configPda.toBase58());
      env.venueState.invalidateConfig();
      const off = (await get('/v1/config')).json();
      expect(off).toMatchObject({ venue_deployed: false, venue: null });
    } finally {
      env.chain.accounts.set(venueProgram.committeePda.toBase58(), committee);
      env.chain.accounts.set(venueProgram.parlayGlobalsPda.toBase58(), globals);
      env.chain.accounts.set(venueProgram.configPda.toBase58(), config);
      await env.setConfig(configFields());
    }
  });
});

describe('the account cache under the routes', () => {
  it('turbo prices: Chainlink accounts up to 1 s old, Pyth ones up to 5 s (production settings)', async () => {
    const e = await makeVenueEnv();
    const CL = '669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P';
    const clData = Buffer.from(readFileSync(new URL('../../../solana/crates/veiled-chainlink/fixtures/eth-usd.base64', import.meta.url), 'utf8').trim(), 'base64');
    const pythData = Buffer.from(readFileSync(new URL('./fixtures/pyth-sol-usd.base64', import.meta.url), 'utf8').trim(), 'base64');
    e.chain.accounts.set(CL, { owner: new PublicKey(CHAINLINK_STORE), data: clData });
    e.chain.accounts.set(PYTH_SOL.toBase58(), { owner: new PublicKey(PYTH_RECEIVER), data: pythData });
    const read: string[][] = [];
    const rpc = {
      ...e.venueRpc,
      getMultipleAccountsInfoAndContext: (keys: PublicKey[], ...rest: unknown[]) => {
        read.push(keys.map((k) => k.toBase58()));
        return (e.venueRpc.getMultipleAccountsInfoAndContext as (...a: unknown[]) => unknown)(keys, ...rest);
      },
    } as typeof e.venueRpc;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const T0 = 1_800_000_000_000;
      vi.setSystemTime(T0);
      const state = new VenueState(venueProgram, rpc);
      const both = async (hint: boolean) => {
        read.length = 0;
        const [c, p] = await Promise.all([state.getPrice(CL, hint ? 'chainlink' : undefined), state.getPrice(PYTH_SOL.toBase58(), hint ? 'pyth' : undefined)]);
        expect([c.ok && c.price.oracle, p.ok && p.price.oracle]).toEqual(['chainlink', 'pyth']);
        return read.flat().sort();
      };
      expect(await both(true)).toEqual([CL, PYTH_SOL.toBase58()].sort());
      vi.setSystemTime(T0 + 999);
      expect(await both(true)).toEqual([]);
      vi.setSystemTime(T0 + 1_000);
      expect(await both(true)).toEqual([CL]);
      vi.setSystemTime(T0 + 4_999);
      expect(await both(true)).toEqual([CL]);
      vi.setSystemTime(T0 + 5_000);
      expect(await both(true)).toEqual([PYTH_SOL.toBase58()]); // Chainlink was read 1 ms ago
      // Without the hint, an account already seen owned by the Chainlink store keeps the short TTL.
      vi.setSystemTime(T0 + 6_000);
      expect(await both(false)).toEqual([CL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('display reads may be up to accountMs old; quotes read the market now', async () => {
    const e = await makeVenueEnv();
    const id = 7_201n;
    await e.setMarket(mk(id));
    // Production settings (3 s account cache), and the same fake chain.
    const state = new VenueState(venueProgram, e.venueRpc);
    const a = await appFor(e, state);
    try {
      const q = `/v1/venue/quote?market=${id}&action=buy&outcome=1&amount=1000000`;
      const before = (await a.inject({ method: 'GET', url: `/v1/venue/markets/${id}` })).json();
      const q1 = (await a.inject({ method: 'GET', url: q })).json();
      expect(before.reserves).toEqual(['100000000', '100000000', '100000000']);
      // The market moves on chain (a trade).
      await e.setMarket(mk(id, { reserves: [50_000_000n, 200_000_000n, 200_000_000n], marketCredits: 450_000_000n, totalLp: 300_000_000n }));
      const cached = (await a.inject({ method: 'GET', url: `/v1/venue/markets/${id}` })).json();
      expect(cached.reserves).toEqual(before.reserves);
      const q2 = (await a.inject({ method: 'GET', url: q })).json();
      expect(q2.out).not.toBe(q1.out);
      // The fresh read was stored: the next display read shows it.
      const now = (await a.inject({ method: 'GET', url: `/v1/venue/markets/${id}` })).json();
      expect(now.reserves).toEqual(['50000000', '200000000', '200000000']);
      // VenueConfig: display reads cached, a relay's invalidateConfig drops it.
      await e.setConfig(configFields({ paused: VENUE_PAUSE.CREATE }));
      expect((await a.inject({ method: 'GET', url: '/v1/config' })).json().venue.paused.create).toBe(false);
      state.invalidateConfig();
      expect((await a.inject({ method: 'GET', url: '/v1/config' })).json().venue.paused.create).toBe(true);
      expect(state.accountStats.hits).toBeGreaterThan(0);
    } finally {
      await a.close();
    }
  });
});
