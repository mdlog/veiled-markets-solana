// launch.ts: a pledge's preview on the SDK twin (the opening price before → after, shares, the pool slice, the launch
// fee, the payouts with no later trading), §5's auto(t) in micro-USDC, the checks before a pledge, what a pledge row is
// owed (withdraw, wait, exit), and the page's words for where a launch stands. The worked numbers are the first devnet
// launch's (DEVNET.md, 6 Dec 2026): 40 Yes, 25 No, then 10 Yes + 30 No, graduated at Yes 50 / No 55.
import { describe, expect, it } from 'vitest';
import type { VenueLaunch } from '../../../../packages/sdk/src/api/types.ts';
import {
  approxPayouts, autoShare, autoYes, launchLabels, launchStanding, pledgeAction, pledgeDue, pledgeDueText, pledgePreview, pledgeProblem, sameSizeDeposit, splitPledge,
  type OpenedMarket,
} from './launch';
import { VENUE_STATUS } from './venue-advance';
import { venueLaunch } from './venue-sdk';

const U = 1_000_000n;
const NOW = 1_765_000_000;
const usdc = (x: bigint | null) => Number(x) / 1e6;

const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'LaunchPda11111111111111111111111111111111111',
  market_id: '5434802403434267666',
  market: 'MarketPda11111111111111111111111111111111111',
  status: 'funding',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: { question: 'Will ETH-USD close at or above $1,350?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  standards: { status: 'passed', checked_at: NOW - 100 },
  pledged_yes: String(50n * U),
  pledged_no: String(55n * U),
  pledged: String(105n * U),
  threshold: String(100n * U),
  progress_bps: 10_000,
  open_yes_bps: 4_761,
  pledge_count: 4,
  close_ts: NOW + 3 * 86_400,
  resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400,
  created_at: NOW - 3_600,
  graduated_at: null,
  launch_fee: '0',
  proposer: '11111111111111111111111111111111',
  can_graduate: true,
  graduate_reason: null,
  graduate_needed: null,
  graduate_side: null,
  market_url: null,
  ...o,
});

describe('splitPledge and autoYes', () => {
  it('splits to the micro-USDC, the rest on No', () => {
    expect(splitPledge(10n * U, 5_000)).toEqual({ yes: 5n * U, no: 5n * U });
    expect(splitPledge(10n * U, 10_000)).toEqual({ yes: 10n * U, no: 0n });
    expect(splitPledge(10n * U, 0)).toEqual({ yes: 0n, no: 10n * U });
    expect(splitPledge(3n, 5_000)).toEqual({ yes: 2n, no: 1n });
    expect(splitPledge(10n * U, 12_000)).toEqual({ yes: 10n * U, no: 0n });
    expect(splitPledge(0n, 5_000)).toEqual({ yes: 0n, no: 0n });
  });

  it('auto(t): the Yes part that opens the launch at t, held within the pledge and 5–95 %', () => {
    // 50 Yes / 55 No, 10 more to open at 50 %: t·(A + a) − Y = 57.5 − 50 = 7.5 on Yes.
    const yes = autoYes(50n * U, 55n * U, 10n * U, 5_000);
    expect(yes).toBe(7_500_000n);
    expect(venueLaunch.openYesBps(50n * U + yes, 55n * U + 10n * U - yes)).toBe(5_000);
    expect(autoShare(50, 55, 10, 0.5)).toBe(0.75);
    // Out of reach: all on the side that moves toward it.
    expect(autoYes(50n * U, 55n * U, 10n * U, 9_000)).toBe(10n * U);
    expect(autoYes(50n * U, 55n * U, 10n * U, 1_000)).toBe(0n);
    // t is clamped to 5–95 %: asking for 99 % is asking for 95 %.
    expect(autoYes(0n, 0n, 100n * U, 9_900)).toBe(95n * U);
    expect(autoYes(0n, 0n, 100n * U, 100)).toBe(5n * U);
    expect(autoShare(0, 0, 100, 0.99)).toBeCloseTo(0.95, 12);
    expect(autoYes(10n * U, 10n * U, 0n, 5_000)).toBe(0n);
  });
});

describe('pledgePreview', () => {
  const threshold = 100n * U;

  it('40 Yes on a launch at 10 / 55: opens at 47.61 % Yes, pays 58.9 if Yes and 19.0 if No (the devnet numbers)', () => {
    const p = pledgePreview(10n * U, 55n * U, threshold, 40n * U, 0n);
    expect(p.before).toBe(1_538);
    expect(p.after).toBe(4_761);
    expect(p.total).toBe(105n * U);
    expect(p.reaches).toBe(true);
    expect(p.sharesYes).toBe(38n * U);
    expect(p.sharesNo).toBe(0n);
    expect(p.fee).toBe(2n * U);
    // Its founder LP: floor(40e6 · launch_lp_rate[Yes] / 1e8), the rate the graduation at 50 / 55 sets (99,750,000).
    expect(venueLaunch.graduation(50n * U, 55n * U).market.launchLpRate).toEqual([99_750_000n, 90_681_818n]);
    expect(p.lp).toBe(39_900_000n);
    expect(p.lpShare).toBeCloseTo(39.9 / 99.75, 9);
    expect(usdc(p.ifYes)).toBeCloseTo(58.9, 1);
    expect(usdc(p.ifNo)).toBeCloseTo(19.0, 1);
    expect(p.short).toBeNull();
  });

  it('25 No at 50 / 30 and the 10 Yes + 30 No split at 40 / 25 match the devnet values', () => {
    const no = pledgePreview(50n * U, 30n * U, threshold, 0n, 25n * U);
    expect(no.after).toBe(4_761);
    expect(usdc(no.ifYes)).toBeCloseTo(11.87, 2);
    expect(usdc(no.ifNo)).toBeCloseTo(34.55, 2);
    const split = pledgePreview(40n * U, 25n * U, threshold, 10n * U, 30n * U);
    expect(split.before).toBe(6_153);
    expect(split.after).toBe(4_761);
    expect(split.fee).toBe(2n * U);
    expect(usdc(split.ifYes)).toBeCloseTo(28.97, 2);
    expect(usdc(split.ifNo)).toBeCloseTo(46.2, 2);
  });

  it("agrees with §5's float formulas to rounding", () => {
    for (const [Y0, N0, yes, no] of [[10n, 55n, 40n, 0n], [50n, 30n, 0n, 25n], [40n, 25n, 10n, 30n], [3n, 200n, 120n, 7n]] as const) {
      const p = pledgePreview(Y0 * U, N0 * U, threshold, yes * U, no * U);
      const a = Number((yes + no) * U);
      const f = approxPayouts(Number(Y0 * U), Number(N0 * U), a, Number(yes * U) / a);
      expect(Math.abs(usdc(p.ifYes) - f.ifYes / 1e6)).toBeLessThan(0.01);
      expect(Math.abs(usdc(p.ifNo) - f.ifNo / 1e6)).toBeLessThan(0.01);
      expect(Math.abs((p.lpShare ?? 0) - f.lpShare)).toBeLessThan(1e-6);
    }
  });

  it('nothing to value while a side is under 5 % (the launch could not open so): it says which', () => {
    const first = pledgePreview(0n, 0n, threshold, 10n * U, 0n);
    expect(first).toMatchObject({ before: null, after: 10_000, lp: null, lpShare: null, ifYes: null, ifNo: null, short: 2, reaches: false });
    expect(first.sharesYes).toBe(9_500_000n);
    // 1 Yes against 100 No: Yes is under 5 %, and its launch_lp_rate would not even fit the program's u32.
    expect(pledgePreview(0n, 100n * U, threshold, 1n * U, 0n)).toMatchObject({ short: 1, lp: null, ifYes: null, ifNo: null });
    expect(pledgePreview(0n, 100n * U, threshold, 6n * U, 0n)).toMatchObject({ short: null, after: 566 });
  });
});

describe('pledgeProblem', () => {
  it('a funding launch takes at least 1 USDC on each side that gets anything', () => {
    expect(pledgeProblem(launch(), 1n * U, 0n, NOW)).toBeNull();
    expect(pledgeProblem(launch(), 999_999n, 0n, NOW)).toBe('A pledge is at least 1.00 USDC.');
    expect(pledgeProblem(launch(), 5n * U, 500_000n, NOW)).toMatch(/^Each side of a split is at least 1\.00 USDC/);
  });

  it('nothing goes into a launch that opened, was cancelled or reached its deadline', () => {
    expect(pledgeProblem(launch({ status: 'graduated' }), U, 0n, NOW)).toMatch(/opened its market/);
    expect(pledgeProblem(launch({ status: 'cancelled' }), U, 0n, NOW)).toMatch(/cancelled/);
    expect(pledgeProblem(launch({ status: 'expired' }), U, 0n, NOW)).toMatch(/funding deadline/);
    expect(pledgeProblem(launch({ funding_deadline: NOW }), U, 0n, NOW)).toMatch(/funding deadline/);
  });
});

describe('pledgeDue', () => {
  const g = venueLaunch.graduation(50n * U, 55n * U).market;
  const opened = (o: Partial<OpenedMarket> = {}): OpenedMarket => ({
    status: VENUE_STATUS.ACTIVE,
    winner: 0,
    resolvedAt: 0,
    winnerClaimPriority: 600,
    outcomeShares: g.outcomeShares,
    outcomeCollateral: g.outcomeCollateral,
    marketCredits: g.marketCredits,
    refundsOwed: g.refundsOwed,
    totalLp: g.totalLp,
    founderLp: g.founderLp,
    creatorFees: g.creatorFees,
    creatorPaid: g.creatorPaid,
    ...o,
  });
  const grad = launch({ status: 'graduated', can_graduate: false, graduate_reason: 'not_funding', graduated_at: NOW - 86_400 });

  it('back 1:1 while it funds, after its deadline below the threshold, or once cancelled', () => {
    expect(pledgeDue(launch(), null, 1, 40n * U, NOW)).toEqual({ state: 'withdraw', amount: 40n * U, why: 'funding' });
    expect(pledgeDue(launch({ funding_deadline: NOW - 1 }), null, 1, 40n * U, NOW)).toMatchObject({ state: 'withdraw', why: 'expired' });
    expect(pledgeDue(launch({ status: 'expired' }), null, 2, 25n * U, NOW)).toMatchObject({ state: 'withdraw', amount: 25n * U, why: 'expired' });
    expect(pledgeDue(launch({ status: 'cancelled' }), null, 2, 25n * U, NOW)).toMatchObject({ state: 'withdraw', why: 'cancelled' });
    expect(pledgeDue(null, null, 1, U, NOW)).toEqual({ state: 'unknown' });
  });

  it('held while its market trades; waits for the winners first; then exits for the twin exitPayout', () => {
    expect(pledgeDue(grad, null, 1, 40n * U, NOW)).toEqual({ state: 'open' });
    expect(pledgeDue(grad, opened(), 1, 40n * U, NOW)).toEqual({ state: 'open' });
    const resolved = opened({ status: VENUE_STATUS.RESOLVED, winner: 1, resolvedAt: NOW - 100 });
    expect(pledgeDue(grad, resolved, 1, 40n * U, NOW)).toEqual({ state: 'waiting', opensAt: NOW + 500 });
    const due = pledgeDue(grad, resolved, 1, 40n * U, NOW + 500);
    const twin = venueLaunch.exitPayout({ ...resolved, launchLpRate: g.launchLpRate }, 1, 40n * U, { now: NOW + 500, winnerClaimPriority: 600 });
    expect(due).toEqual({ state: 'exit', amount: twin.total, sharesPaid: 38n * U, lpPaid: twin.lpPaid, cancelled: false });
    expect(usdc(twin.total)).toBeCloseTo(58.9, 1);
    // A cancelled market has no window: the shares' refund and the pool slice, at once.
    const cancelled = pledgeDue(grad, opened({ status: VENUE_STATUS.CANCELLED }), 2, 25n * U, NOW);
    expect(cancelled).toMatchObject({ state: 'exit', cancelled: true });
  });

  it("the row's one action: a quiet withdrawal while it funds, a refund once closed, the exit with its amount", () => {
    expect(pledgeAction({ state: 'withdraw', amount: 40n * U, why: 'funding' })).toEqual({ action: 'withdraw', label: 'Withdraw', amount: 40n * U, refund: false, quiet: true });
    expect(pledgeAction({ state: 'withdraw', amount: 40n * U, why: 'cancelled' })).toMatchObject({ action: 'withdraw', refund: true, quiet: false });
    expect(pledgeAction({ state: 'exit', amount: 58_900_000n, sharesPaid: 38n * U, lpPaid: 20_900_000n, cancelled: false })).toEqual({
      action: 'exit', label: 'Exit for 58.90 USDC', amount: 58_900_000n, refund: false, quiet: false,
    });
    for (const due of [{ state: 'open' }, { state: 'waiting', opensAt: NOW }, { state: 'nothing' }, { state: 'unknown' }] as const) expect(pledgeAction(due)).toBeNull();
  });

  it('in words', () => {
    expect(pledgeDueText({ state: 'withdraw', amount: 40n * U, why: 'funding' }, launch({ progress_bps: 3_050 }))).toBe(
      'Funding: 30% of its 100.00 USDC threshold pledged. You can withdraw it in full until its market opens.',
    );
    expect(pledgeDueText({ state: 'withdraw', amount: U, why: 'expired' }, launch())).toMatch(/^Funding closed below its threshold/);
    expect(pledgeDueText({ state: 'withdraw', amount: U, why: 'cancelled' }, launch())).toMatch(/cancelled/);
    expect(pledgeDueText({ state: 'open' }, grad)).toMatch(/^Its market is open/);
    expect(pledgeDueText({ state: 'waiting', opensAt: Date.UTC(2026, 11, 8, 0, 10) / 1000 }, grad)).toBe('Resolved: winners claim first, and the exit opens at 00:10 UTC.');
    expect(pledgeDueText({ state: 'exit', amount: 58_900_000n, sharesPaid: 38n * U, lpPaid: 20_900_000n, cancelled: false }, grad)).toBe(
      'Final: exit for 58.90 USDC, 38.00 USDC for the shares and 20.90 USDC from the liquidity.',
    );
    expect(pledgeDueText({ state: 'unknown' }, null)).toBe('Launch pledge.');
  });
});

describe('launchStanding', () => {
  it('says why it cannot open yet, by the API reason', () => {
    expect(launchStanding(launch(), NOW)).toMatchObject({ state: 'ready', title: 'Ready to open' });
    const below = launchStanding(launch({ can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: String(30n * U) }), NOW);
    expect(below).toMatchObject({ state: 'funding', detail: 'It needs 30.00 USDC more, on either side, before it can open its market.' });
    const side = launchStanding(launch({ can_graduate: false, graduate_reason: 'side_below_min', graduate_needed: String(2n * U), graduate_side: 2 }), NOW);
    expect(side.detail).toBe('No needs 2.00 USDC more: each side must hold at least 5% of the pledges before it can open.');
    expect(launchStanding(launch({ can_graduate: false, graduate_reason: 'paused' }), NOW).detail).toMatch(/paused new markets/);
    expect(launchStanding(launch({ can_graduate: false, graduate_reason: 'market_exists' }), NOW).detail).toMatch(/already exists/);
  });

  it('opened, closed or cancelled: what a pledge does now', () => {
    expect(launchStanding(launch({ status: 'graduated' }), NOW)).toMatchObject({ state: 'graduated', title: 'Its market is open' });
    expect(launchStanding(launch({ status: 'expired' }), NOW).detail).toMatch(/withdrawn in full/);
    expect(launchStanding(launch({ funding_deadline: NOW - 1, can_graduate: false, graduate_reason: 'funding_closed' }), NOW).state).toBe('closed');
    expect(launchStanding(launch({ status: 'cancelled' }), NOW)).toMatchObject({ state: 'cancelled', detail: expect.stringMatching(/withdrawn in full/) });
    expect(launchLabels(launch({ metadata: null }))).toEqual(['Yes', 'No']);
  });
});

describe('sameSizeDeposit', () => {
  const note = (amount: bigint, o: Partial<{ kind: number; action: number; status: string }> = {}) => ({ kind: 1, action: 0, status: 'unspent', amount, ...o });

  it('a pledge part the size of an unspent deposit, with or without its relayer fee, links them', () => {
    expect(sameSizeDeposit([note(25n * U)], [25n * U, 0n], 50_000n)).toBe(true);
    expect(sameSizeDeposit([note(25_050_000n)], [25n * U, 0n], 50_000n)).toBe(true);
    expect(sameSizeDeposit([note(40_100_000n)], [10n * U, 30n * U], 50_000n)).toBe(true);
    expect(sameSizeDeposit([note(25n * U)], [24n * U, 0n], 50_000n)).toBe(false);
  });

  it('change from a trade, a spent deposit or another kind does not count', () => {
    expect(sameSizeDeposit([note(25n * U, { action: 1 })], [25n * U], 0n)).toBe(false);
    expect(sameSizeDeposit([note(25n * U, { status: 'spent' })], [25n * U], 0n)).toBe(false);
    expect(sameSizeDeposit([note(25n * U, { kind: 4 })], [25n * U], 0n)).toBe(false);
  });
});
