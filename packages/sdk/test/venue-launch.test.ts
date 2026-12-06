// Crowd-seeded launches (docs/solana/LAUNCH-DESIGN.md §2): the graduation and exit twin of veiled_venue
// `launch/math.rs`, checked on the design's §2.3 worked example computed by hand; the 190-byte Launch account written
// field by field and decoded back; the graduation gate; and the vectors the program's Rust test exports
// (test/vectors/launch.json), which must match the twin exactly.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { u64ToLeBytes } from '../src/bytes.js';
import { VENUE_PROGRAM_ID } from '../src/constants.js';
import { Writer } from '../src/program/borsh.js';
import { launchPda, marketPda, VENUE_SEEDS } from '../src/venue/ids.js';
import { launch as launchNs } from '../src/venue/index.js';
import {
  canGraduate, checkLaunchTerms, CREATE_CLOSE_MAX_DELAY, CREATE_CLOSE_MIN_DELAY, CREATE_RESOLUTION_MAX_DELAY, decodeLaunch, LAUNCH_LAND_MARGIN_SEC,
  launchFundingDeadline, exitPayout, graduation, isLaunchAccount, LAUNCH_ACCOUNT_BYTES, LAUNCH_CANCELLED, LAUNCH_FEE_BPS, LAUNCH_FUNDING,
  LAUNCH_GRADUATED, LAUNCH_MAX_FUNDING, LAUNCH_MIN_FUNDING, LAUNCH_MIN_PLEDGE, LAUNCH_MIN_SIDE_BPS, LAUNCH_MIN_THRESHOLD, launchAccountDiscriminator,
  LaunchError, launchState, LP_RATE_ONE, marketLaunchLpRate, minThreshold, openYesBps, PAUSE_CREATE, pledgeLp, pledgeShares, progressBps, type LaunchedMarketState,
} from '../src/venue/launch.js';
import { pricesBps } from '../src/venue/math.js';

const U = 1_000_000n;
const program = new PublicKey(VENUE_PROGRAM_ID);
const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const enc = (s: string) => new TextEncoder().encode(s);

/** The design's worked example: A 40 Yes, B 25 No, C 40 at 25 % Yes (10 Yes + 30 No). */
const Y = 50n * U;
const N = 55n * U;

/** The graduated example market, resolved (winner 1 or 2) or cancelled (0), with no trading after the launch. */
function finalOf(winner: 0 | 1 | 2, resolvedAt = 1_000): LaunchedMarketState {
  const g = graduation(Y, N).market;
  return {
    status: winner === 0 ? 4 : 3,
    winner,
    resolvedAt: winner === 0 ? 0 : resolvedAt,
    outcomeShares: g.outcomeShares,
    outcomeCollateral: g.outcomeCollateral,
    marketCredits: g.marketCredits,
    refundsOwed: g.refundsOwed,
    totalLp: g.totalLp,
    founderLp: g.founderLp,
    creatorFees: g.creatorFees,
    creatorPaid: g.creatorPaid,
    launchLpRate: g.launchLpRate,
  };
}
const AT = { now: 10_000, winnerClaimPriority: 0 };

describe('constants (launch/constants.rs, design §2.1)', () => {
  it('match the design', () => {
    expect(minThreshold(0n)).toBe(LAUNCH_MIN_THRESHOLD);
    expect(minThreshold(5n * U)).toBe(LAUNCH_MIN_THRESHOLD);
    expect(minThreshold(10n * U)).toBe(200n * U);
    expect(LAUNCH_FEE_BPS).toBe(500n);
    expect(LAUNCH_MIN_SIDE_BPS).toBe(500n);
    expect(LAUNCH_MIN_PLEDGE).toBe(1_000_000n);
    expect(LAUNCH_MIN_THRESHOLD).toBe(100_000_000n);
    expect(LAUNCH_MIN_FUNDING).toBe(3_600);
    expect(LAUNCH_MAX_FUNDING).toBe(14 * 86_400);
    expect(LP_RATE_ONE).toBe(100_000_000n);
    expect(LAUNCH_ACCOUNT_BYTES).toBe(190);
    expect([LAUNCH_FUNDING, LAUNCH_GRADUATED, LAUNCH_CANCELLED]).toEqual([1, 2, 3]);
    expect(PAUSE_CREATE).toBe(2);
    expect(launchNs.graduation).toBe(graduation);
  });

  it('the Launch PDA is ["launch", market_id u64 LE] of the venue program', () => {
    const id = 4_009_151_831_334_233_383n;
    expect(launchPda(id).equals(PublicKey.findProgramAddressSync([enc('launch'), u64ToLeBytes(id)], program)[0])).toBe(true);
    expect(VENUE_SEEDS.launch).toBe('launch');
    expect(launchPda(id).equals(marketPda(id))).toBe(false);
    const other = Keypair.generate().publicKey;
    expect(launchPda(id, other).equals(PublicKey.findProgramAddressSync([enc('launch'), u64ToLeBytes(id)], other)[0])).toBe(true);
  });
});

describe('graduation: the §2.3 worked example, by hand', () => {
  const g = graduation(Y, N);

  it('takes 5 % of each side: 2.50 + 2.75 = 5.25; Y′ = 47.5, N′ = 52.25, A′ = 99.75', () => {
    expect(g.gross).toBe(105n * U);
    expect(g.fees).toEqual([2_500_000n, 2_750_000n]);
    expect(g.launchFee).toBe(5_250_000n);
    expect(g.net).toEqual([47_500_000n, 52_250_000n]);
    expect(g.netTotal).toBe(99_750_000n);
  });

  it('writes every Market field of §2.3', () => {
    const m = g.market;
    expect(m.n).toBe(2);
    expect(m.status).toBe(1);
    expect(m.winner).toBe(0);
    // r_NO = Y′ and r_YES = N′: the opening Yes price is Y′/A′.
    expect(m.reserves).toEqual([52_250_000n, 47_500_000n, 0n, 0n]);
    expect(m.snapReserves).toEqual(m.reserves);
    expect(m.outcomeShares).toEqual([47_500_000n, 52_250_000n, 0n, 0n]);
    // 47.5² / 99.75 = 22.619047…; 52.25² / 99.75 = 27.369047…, floored in micro-USDC.
    expect(m.outcomeCollateral).toEqual([22_619_047n, 27_369_047n, 0n, 0n]);
    expect(m.traderCollateral).toBe(49_988_094n);
    expect(m.refundsOwed).toBe(49_988_094n);
    expect(m.marketCredits).toBe(99_750_000n);
    expect(m.totalLp).toBe(99_750_000n);
    expect(m.founderLp).toBe(99_750_000n);
    expect(m.creatorPaid).toBe(0n);
    expect(m.protocolFees).toBe(5_250_000n);
    expect([m.creatorFees, m.lpFees, m.trades]).toEqual([0n, 0n, 0n]);
    expect(g.lpHalf).toEqual([49_875_000n, 49_875_000n]);
    // 49.875 × 1e8 / 50 and 49.875 × 1e8 / 55 (90,681,818.18…).
    expect(m.launchLpRate).toEqual([99_750_000n, 90_681_818n]);
  });

  it('opens at 47.6 % Yes: Y/A = 4,761 bps; the FPMM prices Y′/A′ within 1 bp', () => {
    expect(openYesBps(Y, N)).toBe(4_761);
    expect(openYesBps(0n, 0n)).toBeNull();
    const p = pricesBps(g.market.reserves, 2);
    expect(Number(p[0])).toBeGreaterThanOrEqual(4_761 - 1);
    expect(Number(p[0])).toBeLessThanOrEqual(4_762 + 1);
    // Solvency at birth: market_credits = reserves[k] + outcome_shares[k] for both outcomes.
    for (const k of [0, 1]) expect(g.market.reserves[k]! + g.market.outcomeShares[k]!).toBe(g.market.marketCredits);
  });

  it('A (40 Yes) holds 38 Yes shares and 39.9 of the 99.75 LP units', () => {
    expect(pledgeShares(40n * U)).toBe(38n * U);
    expect(pledgeLp(40n * U, g.market.launchLpRate[0])).toBe(39_900_000n);
  });

  it('the pledgers\' slices never exceed a side\'s LP half (B 25 No, C 10 Yes + 30 No)', () => {
    const [ry, rn] = g.market.launchLpRate;
    expect(pledgeLp(40n * U, ry) + pledgeLp(10n * U, ry)).toBe(g.lpHalf[0]);
    const no = pledgeLp(25n * U, rn) + pledgeLp(30n * U, rn);
    expect(no).toBe(49_874_999n);
    expect(no).toBeLessThanOrEqual(g.lpHalf[1]);
    expect(pledgeShares(40n * U) + pledgeShares(10n * U)).toBeLessThanOrEqual(g.net[0]);
    expect(pledgeShares(25n * U) + pledgeShares(30n * U)).toBeLessThanOrEqual(g.net[1]);
  });

  it('refuses an empty side', () => {
    expect(() => graduation(0n, N)).toThrowError(expect.objectContaining({ code: 'LaunchSideTooSmall' }));
  });
});

describe('exit (§2.4), no trading after the launch', () => {
  it('A gets 58.9 if Yes wins and 19.0 if No wins: 38.0 at the 47.6 % opening price', () => {
    const yes = exitPayout(finalOf(1), 1, 40n * U, AT);
    expect(yes).toMatchObject({ shares: 38n * U, sharesPaid: 38n * U, lp: 39_900_000n, lpPaid: 20_900_000n, total: 58_900_000n });
    const no = exitPayout(finalOf(2), 1, 40n * U, AT);
    expect(no).toMatchObject({ sharesPaid: 0n, lpPaid: 19_000_000n, total: 19_000_000n });
    // 0.47619 × 58.9 + 0.52381 × 19.0 = 38.0 = 0.95 × 40.
    expect(Math.round((50 / 105) * 58.9 + (55 / 105) * 19.0)).toBe(38);
  });

  for (const winner of [0, 1, 2] as const) {
    it(`every pledge exits, in every order, on a ${winner === 0 ? 'cancelled' : `${winner === 1 ? 'Yes' : 'No'} market`}: dust ≤ one unit per exit`, () => {
      const pledges: [number, bigint][] = [[1, 40n * U], [2, 25n * U], [1, 10n * U], [2, 30n * U]];
      const orders = [[0, 1, 2, 3], [3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]];
      const totals = new Set<bigint>();
      for (const order of orders) {
        let m = finalOf(winner);
        let paid = 0n;
        for (const i of order) {
          const [side, units] = pledges[i]!;
          const x = exitPayout(m, side, units, AT);
          paid += x.total;
          m = x.after;
        }
        const dust = 99_750_000n - paid;
        expect(dust).toBeGreaterThanOrEqual(0n);
        expect(dust).toBeLessThanOrEqual(BigInt(order.length));
        expect(m.marketCredits).toBe(dust);
        totals.add(paid);
      }
      expect(totals.size).toBeLessThanOrEqual(2);
    });
  }

  it('a cancelled market refunds each pledger about 0.95 × its pledge', () => {
    const m = finalOf(0);
    for (const [side, units] of [[1, 40n * U], [2, 25n * U]] as const) {
      const x = exitPayout(m, side, units, AT);
      const fair = (units * 95n) / 100n;
      expect(fair - x.total).toBeGreaterThanOrEqual(0n);
      expect(fair - x.total).toBeLessThanOrEqual(2n);
    }
  });

  it('refuses as the program does: before final, a market without a launch, the winners-first window, a zero exit', () => {
    expect(() => exitPayout({ ...finalOf(1), status: 1, winner: 0 }, 1, U, AT)).toThrowError(expect.objectContaining({ code: 'NotFinal' }));
    expect(() => exitPayout({ ...finalOf(1), launchLpRate: [0n, 0n] }, 1, U, AT)).toThrowError(expect.objectContaining({ code: 'MarketMismatch' }));
    // The window holds the whole exit on a resolved market, the winner's shares too (launch/execute.rs exit).
    expect(() => exitPayout(finalOf(1, 9_500), 1, U, { now: 13_099, winnerClaimPriority: 3_600 })).toThrowError(expect.objectContaining({ code: 'LaunchExitTooEarly' }));
    expect(exitPayout(finalOf(1, 9_500), 1, U, { now: 13_100, winnerClaimPriority: 3_600 }).total).toBeGreaterThan(0n);
    // A cancelled market has no window.
    expect(exitPayout(finalOf(0), 1, U, { now: 0, winnerClaimPriority: 3_600 }).total).toBeGreaterThan(0n);
    expect(() => exitPayout(finalOf(1), 3, U, AT)).toThrowError(expect.objectContaining({ code: 'BadOutcome' }));
    expect(() => exitPayout(finalOf(1), 1, 0n, AT)).toThrowError(expect.objectContaining({ code: 'BelowMinTrade' }));
    // 1 micro-USDC of No on a Yes market: 0 shares paid, 0 LP units: nothing to pay.
    expect(() => exitPayout(finalOf(1), 2, 1n, AT)).toThrowError(LaunchError);
  });
});

describe('the graduation gate', () => {
  const funding = { status: LAUNCH_FUNDING, fundingDeadline: 2_000n, threshold: 100n * U, pledged: [Y, N] as [bigint, bigint] };

  it('passes the worked example and refuses in the program\'s order', () => {
    expect(canGraduate(funding, { paused: 0 }, 1_000)).toEqual({ ok: true });
    expect(canGraduate({ ...funding, status: LAUNCH_GRADUATED }, { paused: PAUSE_CREATE }, 3_000)).toEqual({ ok: false, reason: 'not_funding' });
    expect(canGraduate(funding, { paused: PAUSE_CREATE }, 2_000)).toEqual({ ok: false, reason: 'funding_closed' });
    expect(canGraduate(funding, { paused: PAUSE_CREATE }, 1_999)).toEqual({ ok: false, reason: 'paused' });
    expect(canGraduate(funding, { paused: 1 | 4 | 8 | 16 }, 1_000)).toEqual({ ok: true });
    expect(canGraduate({ ...funding, pledged: [40n * U, 25n * U] }, { paused: 0 }, 0)).toEqual({ ok: false, reason: 'below_threshold', needed: 35n * U });
  });

  it('asks each side for 5 % of the total, and says how much the short side needs', () => {
    // 4 of 100 on Yes: (4 + x)·1e4 ≥ (100 + x)·500 → x ≥ 1/0.95 → 1,052,632 micro-USDC.
    const r = canGraduate({ ...funding, pledged: [4n * U, 96n * U] }, { paused: 0 }, 0);
    expect(r).toEqual({ ok: false, reason: 'side_below_min', side: 1, needed: 1_052_632n });
    const fixed = canGraduate({ ...funding, pledged: [4n * U + 1_052_632n, 96n * U] }, { paused: 0 }, 0);
    expect(fixed).toEqual({ ok: true });
    expect(canGraduate({ ...funding, pledged: [4n * U + 1_052_631n, 96n * U] }, { paused: 0 }, 0)).toMatchObject({ reason: 'side_below_min' });
    // Exactly 5 % passes.
    expect(canGraduate({ ...funding, pledged: [95n * U, 5n * U] }, { paused: 0 }, 0)).toEqual({ ok: true });
    expect(canGraduate({ ...funding, pledged: [96n * U, 4n * U] }, { paused: 0 }, 0)).toMatchObject({ reason: 'side_below_min', side: 2 });
  });

  it('names the state, a funding launch past its deadline being expired', () => {
    expect(launchState(funding, 1_999)).toBe('funding');
    expect(launchState(funding, 2_000)).toBe('expired');
    expect(launchState({ ...funding, status: LAUNCH_GRADUATED }, 9_999)).toBe('graduated');
    expect(launchState({ ...funding, status: LAUNCH_CANCELLED }, 0)).toBe('cancelled');
    expect(progressBps(50n * U, 100n * U)).toBe(5_000);
    expect(progressBps(105n * U, 100n * U)).toBe(10_000);
  });
});

describe('propose_launch terms (launch/instructions.rs handle_propose_launch)', () => {
  const now = 1_800_000_000;
  // Devnet's windows: a 30-minute vote window and a 30-minute dispute window (2 × vote + dispute = 1.5 h).
  const o = { now, creationFee: 0n, voteWindow: 1_800, disputeWindow: 1_800 };
  const funding = now + 86_400;
  const ok = { fundingDeadline: funding, closeTs: funding + 86_400, resolutionDeadline: funding + 86_400 + 7 * 86_400, threshold: 100n * U };

  it('mirrors the program constants', () => {
    expect([CREATE_CLOSE_MIN_DELAY, CREATE_CLOSE_MAX_DELAY, CREATE_RESOLUTION_MAX_DELAY]).toEqual([3_600, 366 * 86_400, 90 * 86_400]);
    expect(LAUNCH_LAND_MARGIN_SEC).toBe(120);
  });

  it('accepts terms inside every bound, and each bound itself', () => {
    expect(checkLaunchTerms(ok, o)).toBeNull();
    const edge = now + LAUNCH_MIN_FUNDING + LAUNCH_LAND_MARGIN_SEC;
    expect(checkLaunchTerms({ ...ok, fundingDeadline: edge, closeTs: edge + 3_600, resolutionDeadline: edge + 3_600 + 5_400 }, o)).toBeNull();
    const far = now + LAUNCH_MAX_FUNDING;
    expect(checkLaunchTerms({ ...ok, fundingDeadline: far, closeTs: far + 3_600, resolutionDeadline: far + 3_600 + 5_400 }, o)).toBeNull();
    expect(checkLaunchTerms({ ...ok, closeTs: now + CREATE_CLOSE_MAX_DELAY, resolutionDeadline: now + CREATE_CLOSE_MAX_DELAY + 5_400 }, o)).toBeNull();
    expect(checkLaunchTerms({ ...ok, resolutionDeadline: ok.closeTs + CREATE_RESOLUTION_MAX_DELAY }, o)).toBeNull();
  });

  it('refuses in the program\'s order, naming the bound crossed', () => {
    const fundMin = now + 3_600 + 120;
    expect(checkLaunchTerms({ ...ok, fundingDeadline: fundMin - 1 }, o)).toEqual({ code: 'bad_launch_times', reason: 'funding_too_short', min: fundMin, max: now + 14 * 86_400 });
    // The land margin is the caller's: 0 is the program at the second it runs.
    expect(checkLaunchTerms({ ...ok, fundingDeadline: now + 3_600, closeTs: now + 7_200, resolutionDeadline: now + 7_200 + 5_400 }, { ...o, marginSec: 0 })).toBeNull();
    expect(checkLaunchTerms({ ...ok, fundingDeadline: now + 14 * 86_400 + 1 }, o)).toMatchObject({ code: 'bad_launch_times', reason: 'funding_too_long' });
    expect(checkLaunchTerms({ ...ok, closeTs: funding + 3_599 }, o)).toEqual({ code: 'bad_create_times', reason: 'close_too_soon', min: funding + 3_600, max: now + 366 * 86_400 });
    expect(checkLaunchTerms({ ...ok, closeTs: now + 366 * 86_400 + 1, resolutionDeadline: now + 367 * 86_400 }, o)).toMatchObject({ code: 'bad_create_times', reason: 'close_too_far' });
    expect(checkLaunchTerms({ ...ok, resolutionDeadline: ok.closeTs + 5_399 }, o)).toEqual({ code: 'bad_create_times', reason: 'resolution_too_soon', min: ok.closeTs + 5_400, max: ok.closeTs + 90 * 86_400 });
    expect(checkLaunchTerms({ ...ok, resolutionDeadline: ok.closeTs + 90 * 86_400 + 1 }, o)).toMatchObject({ code: 'bad_create_times', reason: 'resolution_too_far' });
    expect(checkLaunchTerms({ ...ok, threshold: 100n * U - 1n }, o)).toEqual({ code: 'bad_launch_threshold', reason: 'threshold_too_low', min: 100n * U });
    // 5 % of the threshold covers the creation fee: a 10 USDC fee needs 200 USDC.
    expect(checkLaunchTerms({ ...ok, threshold: 199n * U }, { ...o, creationFee: 10n * U })).toEqual({ code: 'bad_launch_threshold', reason: 'threshold_too_low', min: 200n * U });
    // The funding window is checked before the close, the close before the resolution deadline.
    expect(checkLaunchTerms({ ...ok, fundingDeadline: now, closeTs: now, threshold: 0n }, o)?.code).toBe('bad_launch_times');
    expect(checkLaunchTerms({ ...ok, closeTs: funding, resolutionDeadline: funding, threshold: 0n }, o)?.reason).toBe('close_too_soon');
  });

  it('a client\'s funding deadline clears the API\'s margin at 1 hour and stays under 14 days', () => {
    expect(launchFundingDeadline(now, 24 * 3_600)).toBe(now + 86_400);
    expect(launchFundingDeadline(now, 3_600)).toBe(now + 3_600 + 240);
    expect(launchFundingDeadline(now, 60)).toBe(now + 3_600 + 240);
    expect(launchFundingDeadline(now, 14 * 86_400)).toBe(now + 14 * 86_400 - 120);
    expect(launchFundingDeadline(now, 30 * 86_400)).toBe(now + 14 * 86_400 - 120);
    // Checked a minute later by the API, both ends still pass.
    for (const w of [3_600, 14 * 86_400]) {
      const f = launchFundingDeadline(now, w);
      expect(checkLaunchTerms({ ...ok, fundingDeadline: f, closeTs: f + 3_600, resolutionDeadline: f + 3_600 + 5_400 }, { ...o, now: now + 60 })).toBeNull();
    }
  });
});

describe('the Launch account (190 bytes)', () => {
  const proposer = Keypair.generate().publicKey;
  const hash = sha256(enc('a launch'));
  const write = (status = LAUNCH_FUNDING) =>
    new Writer()
      .raw(sha256(enc('account:Launch')).slice(0, 8))
      .u64(77n).u8(254).u8(status).fixed(hash, 32)
      .i64(1_900_000_000n).i64(1_901_000_000n).i64(1_800_000_000n)
      .u64(100n * U).u64(Y).u64(N).u32(4).pubkey(proposer)
      .i64(1_799_000_000n).i64(0n).u64(0n).raw(new Uint8Array(32))
      .done();

  it('decodes every field in the contract\'s order, market_id at offset 8', () => {
    const data = write();
    expect(data.length).toBe(190);
    expect(launchAccountDiscriminator()).toEqual(sha256(enc('account:Launch')).slice(0, 8));
    expect(isLaunchAccount(data)).toBe(true);
    const l = decodeLaunch(data);
    expect(l).toMatchObject({
      marketId: 77n, bump: 254, status: 1, closeTs: 1_900_000_000n, resolutionDeadline: 1_901_000_000n, fundingDeadline: 1_800_000_000n,
      threshold: 100n * U, pledged: [Y, N], pledgeCount: 4, createdAt: 1_799_000_000n, graduatedAt: 0n, launchFee: 0n,
    });
    expect(l.metadataHash).toEqual(hash);
    expect(l.proposer.equals(proposer)).toBe(true);
    expect(new DataView(data.buffer).getBigUint64(8, true)).toBe(77n);
  });

  it('refuses another account, or another size', () => {
    const data = write();
    const other = data.slice();
    other[0] = other[0]! ^ 1;
    expect(() => decodeLaunch(other)).toThrowError(expect.objectContaining({ code: 'BadAccount' }));
    expect(() => decodeLaunch(data.slice(0, 189))).toThrowError(LaunchError);
    expect(() => decodeLaunch(new Uint8Array([...data, 0]))).toThrowError(LaunchError);
  });

  it('reads launch_lp_rate from the last 8 bytes of a Market', () => {
    const m = new Uint8Array(472);
    new DataView(m.buffer).setUint32(464, 99_750_000, true);
    new DataView(m.buffer).setUint32(468, 90_681_818, true);
    expect(marketLaunchLpRate(m)).toEqual([99_750_000n, 90_681_818n]);
    expect(marketLaunchLpRate(new Uint8Array(472))).toEqual([0n, 0n]);
  });
});

// ------------------------------------------------------------------ vectors from the program (launch/math.rs)

const VECTORS = process.env.LAUNCH_VECTORS ?? fileURLToPath(new URL('./vectors/launch.json', import.meta.url));
const HAS_VECTORS = existsSync(VECTORS);

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
/** Keys in camelCase, whatever case the Rust exporter wrote. */
function norm(v: Json): Json {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [camel(k), norm(x)]));
  return v;
}
const big = (v: Json | undefined): bigint => BigInt(v as string | number);
const bigs = (v: Json | undefined): bigint[] => (v as (string | number)[]).map((x) => BigInt(x));
const pick = (o: Record<string, Json>, ...keys: string[]): Json | undefined => keys.map((k) => o[k]).find((x) => x !== undefined);

/** Every value the vector states that the twin also computes must be equal; at least `min` must be stated. */
function compare(name: string, stated: Record<string, Json>, mine: Record<string, bigint | bigint[] | number>, min = 1): void {
  let seen = 0;
  for (const [k, v] of Object.entries(mine)) {
    const s = stated[k];
    if (s === undefined) continue;
    seen += 1;
    if (Array.isArray(v)) expect(bigs(s).slice(0, v.length), `${name}: ${k}`).toEqual(v.slice(0, bigs(s).length));
    else expect(big(s), `${name}: ${k}`).toBe(BigInt(v));
  }
  expect(seen, `${name}: names none of ${Object.keys(mine).join(', ')}`).toBeGreaterThanOrEqual(min);
}

describe.skipIf(!HAS_VECTORS)('launch vectors from the program (test/vectors/launch.json)', () => {
  // Written by solana/tests/tests/launch.rs (sdk_vectors): u64 values as decimal strings.
  const doc = HAS_VECTORS ? (norm(JSON.parse(readFileSync(VECTORS, 'utf8')) as Json) as Record<string, Json>) : {};
  const list = (k: string) => {
    const l = (doc[k] ?? []) as Record<string, Json>[];
    expect(l.length, `${k}: no cases`).toBeGreaterThan(0);
    return l;
  };
  const marketState = (m: Record<string, Json>): LaunchedMarketState => ({
    status: Number(m.status), winner: Number(m.winner), resolvedAt: big(m.resolvedAt), outcomeShares: bigs(m.outcomeShares),
    outcomeCollateral: bigs(m.outcomeCollateral), marketCredits: big(m.marketCredits), refundsOwed: big(m.refundsOwed), totalLp: big(m.totalLp),
    founderLp: big(m.founderLp), creatorFees: big(m.creatorFees), creatorPaid: big(m.creatorPaid), launchLpRate: bigs(m.launchLpRate) as [bigint, bigint],
  });

  it('the constants', () => {
    compare('constants', doc.constants as Record<string, Json>, {
      accountLen: LAUNCH_ACCOUNT_BYTES, feeBps: LAUNCH_FEE_BPS, lpRateOne: LP_RATE_ONE, maxFunding: LAUNCH_MAX_FUNDING, minFunding: LAUNCH_MIN_FUNDING,
      minPledge: LAUNCH_MIN_PLEDGE, minSideBps: LAUNCH_MIN_SIDE_BPS, minThreshold: LAUNCH_MIN_THRESHOLD, statusCancelled: LAUNCH_CANCELLED,
      statusFunding: LAUNCH_FUNDING, statusGraduated: LAUNCH_GRADUATED,
    }, 11);
  });

  it('the smallest threshold by creation fee', () => {
    for (const c of list('minThreshold')) expect(minThreshold(big(c.creationFee)), String(c.creationFee)).toBe(big(c.minThreshold));
  });

  it('the graduation gate: the threshold, then each side at least 5 %', () => {
    const errorOf: Record<string, string> = { below_threshold: 'LaunchBelowThreshold', side_below_min: 'LaunchSideTooSmall' };
    for (const c of list('eligibility')) {
      const pledged = bigs(c.pledged) as [bigint, bigint];
      const r = canGraduate({ status: LAUNCH_FUNDING, fundingDeadline: 2_000n, threshold: big(c.threshold), pledged }, { paused: 0 }, 1_000);
      expect(r.ok, String(c.pledged)).toBe(c.eligible);
      expect(r.ok ? null : errorOf[r.reason], String(c.pledged)).toBe(c.error);
    }
  });

  it('graduation: every Market field, launch_lp_rate and the opening prices', () => {
    for (const c of list('graduations')) {
      const name = String(c.name);
      const [y, n] = bigs(c.pledged);
      const g = graduation(y!, n!);
      const m = g.market;
      compare(name, c.market as Record<string, Json>, {
        n: m.n, status: m.status, winner: m.winner, reserves: m.reserves, snapReserves: m.snapReserves, outcomeShares: m.outcomeShares,
        outcomeCollateral: m.outcomeCollateral, traderCollateral: m.traderCollateral, refundsOwed: m.refundsOwed, marketCredits: m.marketCredits,
        totalLp: m.totalLp, founderLp: m.founderLp, creatorPaid: m.creatorPaid, creatorFees: m.creatorFees, protocolFees: m.protocolFees,
        launchLpRate: m.launchLpRate,
      }, 16);
      compare(name, c, { fee: g.fees, net: g.net, launchFee: g.launchFee, liquidity: g.netTotal, lpHalf: g.lpHalf, pricesBps: pricesBps(m.reserves, 2) }, 6);
    }
  });

  it('exits: each note\'s shares and LP, and what the program paid', () => {
    for (const c of list('exits')) {
      const x = exitPayout(marketState(c.market as Record<string, Json>), Number(c.side), big(c.units), {
        now: Number(c.now), winnerClaimPriority: Number(c.winnerClaimPriority),
      });
      compare(String(c.name), c, { shares: x.shares, lp: x.lp, sharesPaid: x.sharesPaid, lpPaid: x.lpPaid, payout: x.total }, 5);
    }
  });
});

describe.skipIf(HAS_VECTORS)('launch vectors from the program', () => {
  it.skip('skipped: packages/sdk/test/vectors/launch.json is not written yet (the program worker exports it from its Rust test)', () => {});
});
