// Parlay reads (NEAR-PORT §2.2, wave 3): GET /v1/venue/parlay, /parlay/legs, /parlay/quote and /parlay/tickets/:address,
// all read from the chain (the fake RPC, at one slot) and never from the index; the quote equal to math.rs (the shared
// vectors replayed through the program-order check, K-1 on the slot snapshot, the u64 overflow); the ticket settled on
// read with the venue's `advance`; /v1/quote with parlay legs; and the SDK client methods. ParlayGlobals, Tickets and
// Markets are encoded with the venue IDL coder.
import { readFileSync } from 'node:fs';
import BN from 'bn.js';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VeiledApi } from '../../../packages/sdk/src/api/index.js';
import { buildApp, type AppDeps } from '../src/app.js';
import { WalletBalances } from '../src/chain/balances.js';
import { loadConfig } from '../src/config.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { parlayMath } from '../src/sdk.js';
import { hex } from '../src/util/bytes.js';
import { advanceMarket, voteLeader } from '../src/venue/advance.js';
import { checkClaim, checkSlip, claimAmount, type SlipLeg } from '../src/venue/parlay.js';
import { PARLAY, VENUE_PAUSE, VENUE_STATUS, type ParlayGlobalsAccount, type VenueMarket } from '../src/venue/program.js';
import { parseSlip, reservedForExposure } from '../src/venue/view.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import {
  configFields, encodeMarket, encodeTicket, globalsFields, makeVenueEnv, marketFields, ticketKeys, venueProgram, type MarketFields, type TicketFields,
  type VenueEnv,
} from './helpers/venue-env.js';

const T = Math.floor(Date.now() / 1000);
const M = 1_000_000n;
const bn = (v: bigint | number) => new BN(v.toString());
const approved = { parlay_leg: true };

/** A market relative to the real clock (the routes read Date.now()): open a day, resolvable for 9 more. */
const mk = (over: Partial<MarketFields>): MarketFields =>
  marketFields({ createdAt: T - 3_600, closeTs: T + 86_400, resolutionDeadline: T + 10 * 86_400, ...over, raw: { ...approved, ...(over.raw ?? {}) } });

// Open approved legs: A (binary, a day), B (3-way, an hour, own cap 0.5 %), C (4-way, two hours, traded this slot).
const A = mk({ id: 301n, n: 2, reserves: [2_000n * M, 2_000n * M] });
const B = mk({ id: 302n, n: 3, reserves: [1_500n * M, 1_500n * M, 1_500n * M], closeTs: T + 3_600, raw: { parlay_leg_cap_bps: 50 } });
const C_LIVE = [1_000n * M, 1_000n * M, 1_000n * M, 1_000n * M];
const C_SNAP = [500n * M, 1_000n * M, 1_000n * M, 1_500n * M];
// Not listed: not approved, past close (with the margin), closed.
const NOT_APPROVED = mk({ id: 304n, n: 2, reserves: [1_000n * M, 1_000n * M], raw: { parlay_leg: false } });
const CLOSING = mk({ id: 305n, n: 2, reserves: [1_000n * M, 1_000n * M], closeTs: T + 10 });
const CLOSED = mk({ id: 306n, n: 2, reserves: [1_000n * M, 1_000n * M], status: VENUE_STATUS.CLOSED });
// Settled markets for tickets: 401 won by 1, 402 won by 2, 403 past its deadline unresolved (cancelled on read),
// 404 counted for 2 with the dispute window over (resolved on read).
const R401 = mk({ id: 401n, n: 2, status: VENUE_STATUS.RESOLVED, winner: 1, closeTs: T - 7_200 });
const R402 = mk({ id: 402n, n: 2, status: VENUE_STATUS.RESOLVED, winner: 2, closeTs: T - 7_200 });
const R403 = mk({ id: 403n, n: 2, closeTs: T - 9 * 86_400, resolutionDeadline: T - 10 });
const R404 = mk({
  id: 404n, n: 3, status: VENUE_STATUS.PENDING_FINALIZATION, closeTs: T - 3 * 86_400,
  raw: { tally_finalized: true, voted_outcome: 2, voting_deadline: bn(T - 2 * 86_400), dispute_deadline: bn(T - 10), total_voters: 3, bonds: [1, 5, 2, 0].map(bn) },
});

const nf = (b: number) => new Uint8Array(32).fill(b);
const ticket = (b: number, legs: TicketFields['legs'], over: Partial<TicketFields> = {}): TicketFields => ({
  legs, nf1: nf(b), stake: 1_000_000n, payout: 4_000_000n, combinedOddsBps: 40_000n, feeBps: 200, status: PARLAY.ACTIVE, claimed: false,
  createdTs: T - 86_400, createdSlot: 900, settledTs: 0, ...over,
});
const leg = (marketId: bigint, outcome: number, oddsBps = 20_000n) => ({ marketId, outcome, oddsBps });
const PENDING = ticket(1, [leg(301n, 1), leg(302n, 2, 30_000n)], { payout: 6_000_000n, combinedOddsBps: 60_000n });
const WON = ticket(2, [leg(401n, 1), leg(402n, 2), leg(404n, 2, 30_000n)], { payout: 12_000_000n, combinedOddsBps: 120_000n });
const LOST = ticket(3, [leg(401n, 2), leg(301n, 1)]);
const CANCELLED = ticket(4, [leg(403n, 1), leg(401n, 1)]);
const CLAIMED = ticket(5, [leg(401n, 1), leg(402n, 2)], { status: PARLAY.WON, claimed: true, settledTs: T - 60 });

let app: FastifyInstance;
let env: VenueEnv;

beforeAll(async () => {
  env = await makeVenueEnv({ now: () => T });
  await env.setGlobals(globalsFields({ exposure: 40_000_000n, fees: 1_234n, tickets: 7n, activeTickets: 3n }));
  for (const m of [A, B, NOT_APPROVED, CLOSING, CLOSED, R401, R402, R403, R404]) await env.setMarket(m);
  await env.setMarket(mk({ id: 303n, n: 4, reserves: C_LIVE, closeTs: T + 7_200, raw: { snap_slot: bn(env.chain.slot), snap_reserves: C_SNAP.map(bn) } }));
  for (const t of [PENDING, WON, LOST, CANCELLED, CLAIMED]) await env.setTicket(t);
  const cfg = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', RATE_READ_PER_MIN: '1000' });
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
    balances: new WalletBalances({ getBalance: async () => 0, getTokenAccountsByOwner: async () => ({ context: { slot: 1 }, value: [] }) } as never, new PublicKey(USDC), { ttlMs: 10_000 }),
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'test',
  };
  app = await buildApp(deps);
}, 60_000);

afterAll(async () => {
  await app?.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /v1/venue/parlay', () => {
  it('the pool, its limits and counts, read from chain', async () => {
    const r = await get('/v1/venue/parlay');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      address: venueProgram.parlayGlobalsPda.toBase58(), enabled: true, paused: false, pool: '500000000', exposure: '40000000', fees: '1234',
      // ceil(40 × 1.1) USDC held back for the open exposure.
      reserved: '44000000', headroom: '456000000', min_stake: '100000', max_payout: '100000000000', fee_bps: 200, default_leg_cap_bps: 100,
      max_combined_odds_bps: '10000000', min_legs: 2, max_legs: 4, leg_margin_bps: 0, leg_exposure_cap_bps: 0, tickets: '7', active_tickets: '3',
      slot: env.chain.slot,
    });
    expect(reservedForExposure(1n)).toBe(2n);
  });

  it('paused (the parlay pause bit), and 503 parlay_not_initialized before init_parlay', async () => {
    await env.setConfig(configFields({ paused: VENUE_PAUSE.PARLAY }));
    expect((await get('/v1/venue/parlay')).json().paused).toBe(true);
    await env.setConfig(configFields());
    const saved = env.chain.accounts.get(venueProgram.parlayGlobalsPda.toBase58())!;
    env.chain.accounts.delete(venueProgram.parlayGlobalsPda.toBase58());
    try {
      for (const url of ['/v1/venue/parlay', '/v1/venue/parlay/legs', '/v1/venue/parlay/quote?legs=301:1,302:2&stake=1000000']) {
        const r = await get(url);
        expect(r.statusCode, url).toBe(503);
        expect(r.json().error.code).toBe('parlay_not_initialized');
      }
    } finally {
      env.chain.accounts.set(venueProgram.parlayGlobalsPda.toBase58(), saved);
    }
  });
});

describe('GET /v1/venue/parlay/legs', () => {
  it('approved, ACTIVE, open markets, soonest close first: the cap, the depth, odds per outcome (K-1), the largest payout', async () => {
    const r = (await get('/v1/venue/parlay/legs')).json();
    expect(r).toMatchObject({ count: 3, offset: 0, limit: 50, slot: env.chain.slot });
    expect(r.legs.map((l: { market_id: string }) => l.market_id)).toEqual(['302', '303', '301']);
    const [b, c, a] = r.legs;
    expect(b).toMatchObject({ market: venueProgram.marketPda(302n).toBase58(), n: 3, close_ts: T + 3_600, cap_bps: 50, own_cap: true, depth: '4500000000', max_payout: '22500000' });
    // No margin set: the odds a ticket gets are the fair odds; no aggregate cap: no room to report.
    expect(b.outcomes).toEqual([1, 2, 3].map((o) => ({ outcome: o, odds_bps: '30000', fair_odds_bps: '30000', eligible: true })));
    expect(b).toMatchObject({ exposure: '0', exposure_room: null });
    expect(a).toMatchObject({ cap_bps: 100, own_cap: false, depth: '4000000000', max_payout: '40000000' });
    // C traded in this slot: priced on its snapshot (depth 4 × 500 USDC), not its live reserves (4 × 1,000).
    expect(c).toMatchObject({ depth: '2000000000', reserves: C_SNAP.map(String) });
    const snap = C_SNAP as [bigint, bigint, bigint, bigint];
    expect(c.outcomes.map((o: { odds_bps: string }) => o.odds_bps)).toEqual([1, 2, 3, 4].map((o) => parlayMath.legOddsBps(snap, 4, o).toString()));
    expect(c.outcomes[0].odds_bps).toBe('23333');
  });

  it('pages, bounded: a limit above 200 is clamped (as every list), a bad one refused', async () => {
    const p = (await get('/v1/venue/parlay/legs?offset=1&limit=1')).json();
    expect(p).toMatchObject({ count: 3, offset: 1, limit: 1 });
    expect(p.legs.map((l: { market_id: string }) => l.market_id)).toEqual(['303']);
    expect((await get('/v1/venue/parlay/legs?limit=5000')).json().limit).toBe(200);
    expect((await get('/v1/venue/parlay/legs?limit=-1')).statusCode).toBe(400);
  });
});

describe('GET /v1/venue/parlay/quote', () => {
  it('combined odds, payout, the win fee, max_stake and the relayer fee, as math.rs computes them', async () => {
    const r = await get('/v1/venue/parlay/quote?legs=301:1,302:2&stake=1000000&slippage_bps=100');
    expect(r.statusCode).toBe(200);
    const q = r.json();
    const twin = parlayMath.quoteParlay({
      stake: 1_000_000n,
      legs: [
        { marketId: 301n, outcome: 1, reserves: [2_000n * M, 2_000n * M, 0n, 0n], numOutcomes: 2 },
        { marketId: 302n, outcome: 2, reserves: [1_500n * M, 1_500n * M, 1_500n * M, 0n], numOutcomes: 3, capBps: 50n },
      ],
      pool: 500n * M,
      exposure: 40n * M,
    });
    expect(q).toMatchObject({
      ok: true, refusal: null, refusal_code: null, refusal_leg: null, stake: '1000000', combined_odds_bps: '60000', payout: '6000000',
      fee_bps: 200, fee_if_won: '120000', net_if_won: '5880000', max_stake: twin.maxStake.toString(), min_payout: '5940000', slippage_bps: 100,
      relayer_fee: '10000', out_amount: '1010000', pool: '500000000', exposure: '40000000', slot: env.chain.slot,
    });
    expect(q.legs).toEqual([
      {
        market_id: '301', market: venueProgram.marketPda(301n).toBase58(), outcome: 1, odds_bps: '20000', depth: '4000000000', cap_bps: 100, max_payout: '40000000',
        exposure: '0', exposure_room: null,
      },
      {
        market_id: '302', market: venueProgram.marketPda(302n).toBase58(), outcome: 2, odds_bps: '30000', depth: '4500000000', cap_bps: 50, max_payout: '22500000',
        exposure: '0', exposure_room: null,
      },
    ]);
    expect(q.leg_margin_bps).toBe(0);
    // max_stake: B's 22.5 USDC cap at 6× is the binding limit.
    expect(q.max_stake).toBe('3750000');
  });

  it('the program\'s refusal name and code, with the leg, in the program\'s order', async () => {
    const quote = async (qs: string) => (await get(`/v1/venue/parlay/quote?${qs}`)).json();
    expect(await quote('legs=301:1,302:2&stake=99999')).toMatchObject({ ok: false, refusal: 'ParlayMinStake', refusal_code: 'parlay_min_stake', payout: '599994' });
    expect(await quote('legs=301:1&stake=1000000')).toMatchObject({ refusal: 'ParlayLegCount', payout: null, combined_odds_bps: null });
    expect(await quote('legs=301:1,302:1,303:1,401:1,402:1&stake=1000000')).toMatchObject({ refusal: 'ParlayLegCount' });
    expect(await quote('legs=301:1,999:1&stake=1000000')).toMatchObject({ refusal: 'MarketMismatch', refusal_code: 'not_a_venue_market', refusal_leg: 1 });
    expect(await quote('legs=301:1,301:2&stake=1000000')).toMatchObject({ refusal: 'ParlayDuplicateLeg', refusal_leg: 1 });
    expect(await quote('legs=301:1,304:1&stake=1000000')).toMatchObject({ refusal: 'ParlayLegNotApproved', refusal_leg: 1 });
    expect(await quote('legs=305:1,301:1&stake=1000000')).toMatchObject({ refusal: 'ParlayLegClosed', refusal_code: 'parlay_leg_closed', refusal_leg: 0 });
    expect(await quote('legs=301:1,306:1&stake=1000000')).toMatchObject({ refusal: 'ParlayLegClosed', refusal_leg: 1 });
    expect(await quote('legs=301:3,302:1&stake=1000000')).toMatchObject({ refusal: 'BadOutcome', refusal_code: 'bad_outcome', refusal_leg: 0 });
    expect(await quote('legs=301:1,302:2&stake=1000000&min_payout=6000001')).toMatchObject({ refusal: 'Slippage', refusal_code: 'slippage_exceeded', payout: '6000000' });
    expect(await quote('legs=301:1,302:2&stake=3750001')).toMatchObject({ refusal: 'ParlayLegLiquidity', refusal_leg: 1, max_stake: '3750000' });
    expect(await quote('legs=301:1,302:2&stake=3750000')).toMatchObject({ ok: true, payout: '22500000' });
  });

  it('a payout above u64 is Overflow (math.rs payout_of), not MaxPayout', async () => {
    const q = (await get('/v1/venue/parlay/quote?legs=301:1,302:2&stake=9223372036854775808')).json();
    expect(q).toMatchObject({ ok: false, refusal: 'Overflow', refusal_code: 'parlay_overflow', payout: null });
  });

  it('K-1: a leg traded in the read slot is priced on its snapshot; in the next slot on its live reserves', async () => {
    const snap = (await get('/v1/venue/parlay/quote?legs=303:1,301:1&stake=1000000')).json();
    expect(snap.legs[0]).toMatchObject({ odds_bps: '23333', depth: '2000000000' });
    env.chain.slot += 1;
    try {
      const live = (await get('/v1/venue/parlay/quote?legs=303:1,301:1&stake=1000000')).json();
      expect(live.slot).toBe(snap.slot + 1);
      expect(live.legs[0]).toMatchObject({ odds_bps: '40000', depth: '4000000000' });
      expect(live.combined_odds_bps).toBe('80000');
    } finally {
      env.chain.slot -= 1;
    }
  });

  it('input: pairs of a u64 id and an outcome 1–4, at most 8; a u64 stake', async () => {
    for (const qs of ['stake=1', 'legs=&stake=1', 'legs=abc&stake=1', 'legs=301:5,302:1&stake=1', 'legs=301:0,302:1&stake=1', 'legs=18446744073709551616:1,302:1&stake=1',
      `legs=${Array.from({ length: 9 }, (_, i) => `${i + 1}:1`).join(',')}&stake=1`, 'legs=301:1,302:1', 'legs=301:1,302:1&stake=-1']) {
      const r = await get(`/v1/venue/parlay/quote?${qs}`);
      expect(r.statusCode, qs).toBe(400);
    }
    expect(parseSlip('18446744073709551615:4, 1:1')).toEqual([{ marketId: 18446744073709551615n, outcome: 4 }, { marketId: 1n, outcome: 1 }]);
  });
});

describe('the house margin and the aggregate cap (set_parlay_risk)', () => {
  const plain = globalsFields({ exposure: 40_000_000n, fees: 1_234n, tickets: 7n, activeTickets: 3n });
  // A 3 % margin per leg and a 2 % aggregate cap; B's open tickets already pay 88 of its 90 USDC (2 % of 4,500).
  const withRisk = async (fn: () => Promise<void>) => {
    await env.setGlobals({ ...plain, legMarginBps: 300, legExposureCapBps: 200 });
    await env.setMarket({ ...B, raw: { ...B.raw, parlay_exposure: bn(88n * M) } });
    try {
      await fn();
    } finally {
      await env.setGlobals(plain);
      await env.setMarket(B);
    }
  };
  const quote = async (qs: string) => (await get(`/v1/venue/parlay/quote?${qs}`)).json();

  it('the pool, /v1/config and the legs show both; each outcome is listed at its margined odds with the fair ones', () =>
    withRisk(async () => {
      expect((await get('/v1/venue/parlay')).json()).toMatchObject({ leg_margin_bps: 300, leg_exposure_cap_bps: 200 });
      expect((await get('/v1/config')).json().venue.parlay).toMatchObject({ leg_margin_bps: 300, leg_exposure_cap_bps: 200 });
      const legs = (await get('/v1/venue/parlay/legs')).json().legs as { market_id: string; outcomes: unknown[]; exposure: string; exposure_room: string | null }[];
      const b = legs.find((l) => l.market_id === '302')!;
      const a = legs.find((l) => l.market_id === '301')!;
      expect(b.outcomes).toEqual([1, 2, 3].map((o) => ({ outcome: o, odds_bps: '29100', fair_odds_bps: '30000', eligible: true })));
      expect([b.exposure, b.exposure_room, a.exposure, a.exposure_room]).toEqual(['88000000', '2000000', '0', '80000000']);
    }));

  it('the quote prices each leg less the margin; the aggregate room bounds max_stake and refuses past it, with the leg', () =>
    withRisk(async () => {
      const q = await quote('legs=301:1,302:2&stake=1000000');
      // 1.94 × 2.91 = 5.6454×: 5.6454 USDC is more than B's 2 USDC of room.
      expect(q).toMatchObject({
        ok: false, refusal: 'ParlayLegExposure', refusal_code: 'parlay_leg_exposure', refusal_leg: 1, combined_odds_bps: '56454', payout: '5645400',
        leg_margin_bps: 300, max_stake: '354270',
      });
      expect(q.legs.map((l: { odds_bps: string; exposure: string; exposure_room: string }) => [l.odds_bps, l.exposure, l.exposure_room])).toEqual([
        ['19400', '0', '80000000'], ['29100', '88000000', '2000000'],
      ]);
      const twin = parlayMath.quoteParlay({
        stake: 1n,
        legs: [
          { marketId: 301n, outcome: 1, reserves: [2_000n * M, 2_000n * M, 0n, 0n], numOutcomes: 2 },
          { marketId: 302n, outcome: 2, reserves: [1_500n * M, 1_500n * M, 1_500n * M, 0n], numOutcomes: 3, capBps: 50n, exposure: 88n * M },
        ],
        pool: 500n * M,
        exposure: 40n * M,
        config: { legMarginBps: 300n, legExposureCapBps: 200n },
      });
      expect(twin.maxStake).toBe(354_270n);
      // The largest stake pays 1.999995 USDC; one unit more pays 2.000001.
      expect(await quote('legs=301:1,302:2&stake=354270')).toMatchObject({ ok: true, payout: '1999995' });
      expect(await quote('legs=301:1,302:2&stake=354271')).toMatchObject({ refusal: 'ParlayLegExposure', refusal_leg: 1 });
    }));

  it('a near-certain leg sells at or below 1x after the margin: listed not eligible, refused as ParlayLegOddsTooLow', async () => {
    // 1.03× fair (a 30 : 1,000 pool), 0.9991× after 3 %.
    const sure = mk({ id: 307n, n: 2, reserves: [30n * M, 1_000n * M] });
    await env.setMarket(sure);
    try {
      // Without a margin it is a leg as before (0.1 USDC: its own depth is thin).
      expect(await quote('legs=301:1,307:1&stake=100000')).toMatchObject({ ok: true, combined_odds_bps: '20600', payout: '206000' });
      await withRisk(async () => {
        const l = ((await get('/v1/venue/parlay/legs')).json().legs as { market_id: string; outcomes: { odds_bps: string; fair_odds_bps: string; eligible: boolean }[] }[])
          .find((x) => x.market_id === '307')!;
        expect(l.outcomes[0]).toEqual({ outcome: 1, odds_bps: '9991', fair_odds_bps: '10300', eligible: false });
        expect(await quote('legs=301:1,307:1&stake=100000')).toMatchObject({
          ok: false, refusal: 'ParlayLegOddsTooLow', refusal_code: 'parlay_leg_odds_too_low', refusal_leg: 1, payout: null,
        });
      });
    } finally {
      env.chain.accounts.delete(venueProgram.marketPda(307n).toBase58());
    }
  });
});

describe('math.rs equivalence: the shared vectors through the program-order check', () => {
  interface VLeg { marketId: string; outcome: number; reserves: string[]; numOutcomes: number; capBps?: string; exposure?: string }
  interface VBuy {
    name: string; stake: string; pool: string; exposure: string; minPayout: string; legs: VLeg[]; config?: Record<string, string>;
    expect: { error?: string; legOddsBps?: string[]; combinedOddsBps?: string; payout?: string; feeIfWon?: string; netIfWon?: string; maxStake?: string };
  }
  const doc = JSON.parse(readFileSync(new URL('../../../packages/sdk/test/vectors/parlay.json', import.meta.url), 'utf8')) as {
    defaults: Record<string, string>; buys: VBuy[]; claims: { status: number; payout: string; stake: string; feeBps: string; paid: string }[];
    settle: { legStates: number[]; status: number }[];
  };
  // The twin's error codes (parlay.ts) and the program's names (errors.rs).
  const PROGRAM_NAME: Record<string, string> = {
    LegLiquidity: 'ParlayLegLiquidity', CombinedOdds: 'ParlayCombinedOdds', LegOdds: 'ParlayLegOdds', BadOutcome: 'BadOutcome', DuplicateLeg: 'ParlayDuplicateLeg',
    LegCount: 'ParlayLegCount', MinStake: 'ParlayMinStake', Slippage: 'Slippage', MaxPayout: 'ParlayMaxPayout', PoolCapacity: 'ParlayPoolCapacity',
    LegOddsTooLow: 'ParlayLegOddsTooLow', LegExposure: 'ParlayLegExposure',
  };
  const template = new Map<bigint, VenueMarket>();
  const marketOf = async (l: VLeg): Promise<VenueMarket> => {
    const id = BigInt(l.marketId);
    const f = mk({
      id, n: l.numOutcomes, reserves: l.reserves.map(BigInt).slice(0, l.numOutcomes),
      raw: { parlay_leg_cap_bps: Number(l.capBps ?? 0), parlay_exposure: new BN(l.exposure ?? '0') },
    });
    const m = venueProgram.decodeMarket(venueProgram.marketPda(id), await encodeMarket(f));
    template.set(id, m);
    return m;
  };

  it(`${doc.buys.length} buys: the same numbers or the same refusal`, async () => {
    let checked = 0;
    for (const v of doc.buys) {
      const c = { ...doc.defaults, ...(v.config ?? {}) };
      const g: ParlayGlobalsAccount = {
        address: venueProgram.parlayGlobalsPda.toBase58(), enabled: true, pool: BigInt(v.pool), exposure: BigInt(v.exposure), fees: 0n,
        minStake: BigInt(c.minStake!), maxPayout: BigInt(c.maxPayout!), feeBps: Number(c.feeBps), defaultLegCapBps: Number(c.legPayoutBps),
        maxCombinedOddsBps: BigInt(c.maxCombinedOddsBps!), tickets: 0n, activeTickets: 0n,
        legMarginBps: Number(c.legMarginBps ?? 0), legExposureCapBps: Number(c.legExposureCapBps ?? 0),
      } as ParlayGlobalsAccount;
      const legs: SlipLeg[] = [];
      for (const l of v.legs) legs.push({ marketId: BigInt(l.marketId), outcome: l.outcome, market: await marketOf(l) });
      const r = checkSlip({ cfg: { paused: 0 }, g, legs, stake: BigInt(v.stake), minPayout: BigInt(v.minPayout), now: T, slot: env.chain.slot, marginSec: 30 });
      if (v.expect.error) {
        expect(r.refusal, v.name).toBe(PROGRAM_NAME[v.expect.error]);
      } else {
        expect(r.refusal, v.name).toBeNull();
        expect(r.quote!.legs.map((l) => l.oddsBps.toString()), v.name).toEqual(v.expect.legOddsBps);
        expect([r.quote!.combinedOddsBps, r.quote!.payout, r.quote!.feeIfWon, r.quote!.netIfWon, r.quote!.maxStake].map(String), v.name).toEqual([
          v.expect.combinedOddsBps, v.expect.payout, v.expect.feeIfWon, v.expect.netIfWon, v.expect.maxStake,
        ]);
      }
      checked++;
    }
    expect(checked).toBe(46);
  });

  it(`${doc.claims.length} claims (claim_amount) and ${doc.settle.length} settles (settle_status, through checkClaim)`, async () => {
    for (const v of doc.claims) {
      expect(claimAmount({ payout: BigInt(v.payout), stake: BigInt(v.stake), feeBps: Number(v.feeBps) }, v.status)!.paid).toBe(BigInt(v.paid));
    }
    // Each leg state as a market the claim would see: pending (active), won/lost (resolved), cancelled.
    const cfgv = { minVoters: 3, disputeWindow: 86_400, disputedTimeout: 7 * 86_400 };
    for (const v of doc.settle) {
      const markets: VenueMarket[] = [];
      const legs = v.legStates.map((_, i) => leg(BigInt(900 + i), 1));
      for (const [i, s] of v.legStates.entries()) {
        const status = s === 0 ? VENUE_STATUS.ACTIVE : s === 3 ? VENUE_STATUS.CANCELLED : VENUE_STATUS.RESOLVED;
        const f = mk({ id: BigInt(900 + i), n: 2, status, winner: s === 1 ? 1 : s === 2 ? 2 : 0 });
        markets.push(venueProgram.decodeMarket(venueProgram.marketPda(900n + BigInt(i)), await encodeMarket(f)));
      }
      const t = venueProgram.decodeTicket(ticketKeys(legs, nf(9)).address, await encodeTicket(ticket(9, legs)));
      expect(checkClaim(t, markets, cfgv, T).status, JSON.stringify(v.legStates)).toBe(v.status);
    }
  });

  it('advance (advance.rs): the vote leader, a tie escalates, an undisputed count resolves, a passed deadline cancels', async () => {
    expect(voteLeader([1n, 5n, 2n, 0n], 3)).toBe(2);
    expect(voteLeader([5n, 5n, 0n, 0n], 2)).toBeNull();
    const cfgv = { minVoters: 3, disputeWindow: 86_400, disputedTimeout: 7 * 86_400 };
    const dec = async (f: MarketFields) => venueProgram.decodeMarket(venueProgram.marketPda(f.id), await encodeMarket(f));
    expect(advanceMarket(await dec(R404), cfgv, T)).toEqual({ status: VENUE_STATUS.RESOLVED, winner: 2, tier: 0, error: null });
    expect(advanceMarket(await dec(R403), cfgv, T).status).toBe(VENUE_STATUS.CANCELLED);
    // Counted now: votes in, the window over, not finalized.
    const counted = mk({
      id: 405n, n: 2, status: VENUE_STATUS.PENDING_RESOLUTION, closeTs: T - 3 * 86_400,
      raw: { voting_deadline: bn(T - 10), total_voters: 3, bonds: [3, 3, 0, 0].map(bn) },
    });
    expect(advanceMarket(await dec(counted), cfgv, T).status).toBe(VENUE_STATUS.DISPUTED);
    expect(advanceMarket(await dec({ ...counted, raw: { ...counted.raw, bonds: [3, 4, 0, 0].map(bn) } }), cfgv, T).status).toBe(VENUE_STATUS.PENDING_FINALIZATION);
  });
});

describe('GET /v1/venue/parlay/tickets/:address', () => {
  const at = (t: TicketFields) => ticketKeys(t.legs, t.nf1);

  it('an active ticket with open legs: not claimable yet (ParlayNotFinal), every leg pending', async () => {
    const r = await get(`/v1/venue/parlay/tickets/${at(PENDING).address.toBase58()}`);
    expect(r.statusCode).toBe(200);
    const t = r.json();
    expect(t).toMatchObject({
      address: at(PENDING).address.toBase58(), ticket_id: hex(at(PENDING).id), asset_id: at(PENDING).assetId.toString(), n: 2, stake: '1000000', payout: '6000000',
      combined_odds_bps: '60000', fee_bps: 200, status: 'active', settled_status: 'active', claimed: false, created_ts: T - 86_400, created_slot: 900, settled_ts: 0,
      claim: { claimable: false, paid: null, fee: null, refusal: 'ParlayNotFinal', refusal_code: 'parlay_not_final' },
    });
    expect(t.legs).toEqual([
      { market_id: '301', market: venueProgram.marketPda(301n).toBase58(), outcome: 1, odds_bps: '20000', market_status: 'active', winner: 0, state: 'pending' },
      { market_id: '302', market: venueProgram.marketPda(302n).toBase58(), outcome: 2, odds_bps: '30000', market_status: 'active', winner: 0, state: 'pending' },
    ]);
    // A ticket has no owner identity: no payer, wallet, origin or owner field anywhere in the answer.
    const keys = (o: unknown): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => [k, ...keys(v)]) : []);
    expect(keys(t).filter((k) => /payer|wallet|origin|owner|signer/.test(k))).toEqual([]);
  });

  it('settled on read: won (a leg resolved by advance), lost, cancelled (a deadline passed), already claimed', async () => {
    const won = (await get(`/v1/venue/parlay/tickets/${at(WON).address.toBase58()}`)).json();
    expect(won).toMatchObject({ status: 'active', settled_status: 'won', claim: { claimable: true, paid: '11760000', fee: '240000', refusal: null } });
    expect(won.legs[2]).toMatchObject({ market_id: '404', market_status: 'resolved', winner: 2, state: 'won' });
    const lost = (await get(`/v1/venue/parlay/tickets/${at(LOST).address.toBase58()}`)).json();
    expect(lost).toMatchObject({ settled_status: 'lost', claim: { claimable: false, refusal: 'TicketLost', refusal_code: 'ticket_lost' } });
    expect(lost.legs.map((l: { state: string }) => l.state)).toEqual(['lost', 'pending']);
    const cancelled = (await get(`/v1/venue/parlay/tickets/${at(CANCELLED).address.toBase58()}`)).json();
    expect(cancelled).toMatchObject({ settled_status: 'cancelled', claim: { claimable: true, paid: '1000000', fee: '0' } });
    expect(cancelled.legs[0]).toMatchObject({ market_status: 'cancelled', state: 'cancelled' });
    const claimed = (await get(`/v1/venue/parlay/tickets/${at(CLAIMED).address.toBase58()}`)).json();
    expect(claimed).toMatchObject({ status: 'won', claimed: true, claim: { claimable: false, refusal: 'ParlayAlreadyClaimed', refusal_code: 'parlay_already_claimed' } });
  });

  it('by its 64-hex ticket id; 404 for none or a non-ticket; 400 for neither form', async () => {
    const byId = (await get(`/v1/venue/parlay/tickets/${hex(at(WON).id)}`)).json();
    expect(byId.address).toBe(at(WON).address.toBase58());
    const none = await get(`/v1/venue/parlay/tickets/${Keypair.generate().publicKey.toBase58()}`);
    expect([none.statusCode, none.json().error.code]).toEqual([404, 'ticket_not_found']);
    const market = await get(`/v1/venue/parlay/tickets/${venueProgram.marketPda(301n).toBase58()}`);
    expect([market.statusCode, market.json().error.code]).toEqual([404, 'not_a_parlay_ticket']);
    expect((await get('/v1/venue/parlay/tickets/not-a-key')).statusCode).toBe(400);
  });
});

describe('/v1/quote with parlay legs', () => {
  it('parlay_buy takes legs=id:outcome,…; other actions refuse them', async () => {
    const r = await get('/v1/quote?action=parlay_buy&amount=1010000&slippage_bps=0&legs=301:1,302:2');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ action: 'parlay_buy', side: 2, relayer_fee: '10000', expected_output: '6000000', min_output: '6000000', creates_ticket_account: true });
    const claim = await get(`/v1/quote?action=parlay_claim&amount=12000000&market=${ticketKeys(WON.legs, WON.nf1).address.toBase58()}`);
    expect(claim.json()).toMatchObject({ action: 'parlay_claim', venue_fee: '240000', expected_output: (11_760_000n - 10_000n).toString() });
    const bad = await get(`/v1/quote?action=mkt_buy&amount=1000000&side=1&market=${venueProgram.marketPda(301n).toBase58()}&legs=301:1,302:2`);
    expect(bad.statusCode).toBe(400);
    expect((await get('/v1/quote?action=parlay_buy&amount=1010000&legs=301:1')).json().error.code).toBe('parlay_leg_count');
  });
});

describe('SDK client: the parlay methods hit the parlay routes', () => {
  it('parlayPool, parlayLegs, parlayQuote, parlayTicket, quote with legs', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const api = new VeiledApi({ baseUrl: `http://127.0.0.1:${port}` });
    expect((await api.parlayPool()).pool).toBe('500000000');
    expect((await api.parlayLegs({ limit: 2 })).legs.map((l) => l.market_id)).toEqual(['302', '303']);
    const q = await api.parlayQuote({ legs: [{ marketId: 301n, outcome: 1 }, { marketId: 302n, outcome: 2 }], stake: 1_000_000n, slippageBps: 0 });
    expect(q).toMatchObject({ ok: true, payout: '6000000', min_payout: '6000000' });
    expect((await api.parlayTicket(ticketKeys(WON.legs, WON.nf1).address.toBase58())).settled_status).toBe('won');
    expect((await api.parlayTicket(hex(ticketKeys(WON.legs, WON.nf1).id))).claim.paid).toBe('11760000');
    const bq = await api.quote({ action: 'parlay_buy', amount: 1_010_000n, slippageBps: 0, legs: [{ marketId: 301n, outcome: 1 }, { marketId: 302n, outcome: 2 }] });
    expect(bq.expected_output).toBe('6000000');
  });
});
