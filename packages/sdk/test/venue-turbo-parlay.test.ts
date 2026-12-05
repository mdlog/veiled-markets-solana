// Turbo and parlay math: NEAR turbo.rs / parlay.rs unit values and behaviour_tests numbers, verbatim
// where NEAR asserts them.
import { describe, expect, it } from 'vitest';
import {
  bettingDeadline, closeTurboRound, turboClaimAmount, turboFee, turboPayout, turboStake, turboWinner,
} from '../src/venue/turbo.js';
import {
  DEFAULT_PARLAY_CONFIG, checkParlayBuy, combineOdds, exposureRoom, legDepth, legExposureCap, legOddsBps, marginOdds,
  parlayClaimAmount, parlaySettleStatus, priceLegs, quoteParlay,
  LEG_CANCELLED, LEG_LOST, LEG_PENDING, LEG_WON, PARLAY_CANCELLED, PARLAY_LOST, PARLAY_WON,
} from '../src/venue/parlay.js';

const NEAR_UNIT = 1_000_000n; // NEAR behaviour tests' NEAR token unit scale for these numbers
const even = (r: bigint): [bigint, bigint, bigint, bigint] => [r, r, 0n, 0n];
const legs2 = (r: bigint) => [
  { marketId: 1n, outcome: 1, reserves: even(r), numOutcomes: 2 },
  { marketId: 2n, outcome: 1, reserves: even(r), numOutcomes: 2 },
];

describe('turbo (NEAR turbo.rs)', () => {
  it('fee is 0.5%: a 1-unit bet stakes 995_000 (behaviour_tests turbo_bet)', () => {
    expect(turboFee(1_000_000n)).toBe(5_000n);
    expect(turboStake(1_000_000n)).toBe(995_000n);
    expect(() => turboStake(999n)).toThrowError(expect.objectContaining({ code: 'MinTrade' }));
  });

  it('bets close at the start of the last fifth (deadline - duration/5)', () => {
    // NEAR: round of 75 ticks, betting closes 15 ticks before the deadline.
    expect(bettingDeadline(1_000n, 1_075n)).toBe(1_060n);
  });

  it('a tie goes DOWN; UP needs a strictly higher close', () => {
    expect(turboWinner(100n, 100n)).toBe(2);
    expect(turboWinner(100n, 101n)).toBe(1);
    expect(turboWinner(100n, 99n)).toBe(2);
  });

  it('no winning stake cancels the round (refunds); otherwise the pool is snapshotted', () => {
    expect(closeTurboRound(100n, 101n, 0n, 500n)).toEqual({ winner: 1, status: 3, payoutPool: 500n, winningStake: 0n });
    expect(closeTurboRound(100n, 100n, 300n, 500n)).toEqual({ winner: 2, status: 2, payoutPool: 800n, winningStake: 500n });
  });

  it('pari-mutuel payout: stake * pool / winning stake, floored', () => {
    expect(turboPayout(400n, 1_000n, 500n)).toBe(800n);
    expect(turboPayout(1n, 10n, 3n)).toBe(3n);
    const base = { winningOutcome: 1, totalUp: 500n, totalDown: 500n, payoutPool: 1_000n };
    expect(turboClaimAmount({ ...base, status: 2, side: 1, stake: 250n })).toBe(500n);
    expect(() => turboClaimAmount({ ...base, status: 2, side: 2, stake: 250n })).toThrowError(expect.objectContaining({ code: 'NotWinner' }));
    expect(turboClaimAmount({ ...base, status: 3, side: 2, stake: 250n })).toBe(250n);
    expect(() => turboClaimAmount({ ...base, status: 1, side: 1, stake: 250n })).toThrowError(expect.objectContaining({ code: 'BadStatus' }));
  });
});

describe('parlay (NEAR parlay.rs unit tests, verbatim values)', () => {
  it('leg odds are the inverse of the FPMM price', () => {
    expect(legOddsBps([10_000n, 10_000n, 0n, 0n], 2, 1)).toBe(20_000n);
    expect(legOddsBps([5_000n, 5_000n, 5_000n, 5_000n], 4, 3)).toBe(40_000n);
    expect(legOddsBps([9_090n, 11_000n, 0n, 0n], 2, 1)).toBe(18_263n);
    expect(legOddsBps([9_090n, 11_000n, 0n, 0n], 2, 2)).toBe(22_101n);
    expect(legDepth([50n, 80n, 0n, 0n], 2)).toBe(100n);
  });

  it('combined odds floor at each step', () => {
    expect(combineOdds([20_000n, 20_000n])).toBe(40_000n);
    expect(combineOdds([18_263n, 22_101n, 30_000n])).toBe(((18_263n * 22_101n) / 10_000n * 30_000n) / 10_000n);
  });

  it('default parameters match the Aleo/NEAR program', () => {
    expect([DEFAULT_PARLAY_CONFIG.minStake, DEFAULT_PARLAY_CONFIG.feeBps, DEFAULT_PARLAY_CONFIG.maxCombinedOddsBps])
      .toEqual([100_000n, 200n, 10_000_000n]);
  });
});

describe('parlay (NEAR behaviour_tests numbers)', () => {
  // Two even 100-unit markets (reserves 50/50, each leg 2x) and a 50-unit house pool.
  const pool = 50n * NEAR_UNIT;
  const reserves = 50n * NEAR_UNIT;

  it('approved legs price a parlay from their pools: 0.2 at 2x*2x pays 800_000', () => {
    const q = checkParlayBuy({ stake: NEAR_UNIT / 5n, legs: legs2(reserves), pool, exposure: 0n });
    expect(q.combinedOddsBps).toBe(40_000n);
    expect(q.potentialPayout).toBe(800_000n);
    expect(q.feeIfWon).toBe(16_000n);
    expect(q.netIfWon).toBe(784_000n);
  });

  it('a parlay cannot pay more than 1% of its thinnest leg (ERR_LEG_LIQUIDITY)', () => {
    expect(() => checkParlayBuy({ stake: 3n * NEAR_UNIT / 10n, legs: legs2(reserves), pool, exposure: 0n }))
      .toThrowError(expect.objectContaining({ code: 'LegLiquidity' }));
    // The owner widening the cap to 50% lets the same ticket pay 1_200_000.
    const q = checkParlayBuy({ stake: 3n * NEAR_UNIT / 10n, legs: legs2(reserves), pool, exposure: 0n, config: { legPayoutBps: 5_000n } });
    expect(q.potentialPayout).toBe(1_200_000n);
  });

  it('max_payout, combined-odds and pool-capacity (110%) checks', () => {
    expect(() => checkParlayBuy({ stake: NEAR_UNIT / 5n, legs: legs2(reserves), pool, exposure: 0n, config: { maxPayout: 500_000n } }))
      .toThrowError(expect.objectContaining({ code: 'MaxPayout' }));
    expect(() => checkParlayBuy({ stake: NEAR_UNIT / 5n, legs: legs2(reserves), pool, exposure: 0n, config: { maxCombinedOddsBps: 30_000n } }))
      .toThrowError(expect.objectContaining({ code: 'CombinedOdds' }));
    expect(() => checkParlayBuy({ stake: 100_000n, legs: legs2(reserves), pool: 0n, exposure: 0n }))
      .toThrowError(expect.objectContaining({ code: 'PoolCapacity' }));
    expect(() => checkParlayBuy({ stake: 99_999n, legs: legs2(reserves), pool, exposure: 0n }))
      .toThrowError(expect.objectContaining({ code: 'MinStake' }));
    expect(() => checkParlayBuy({ stake: NEAR_UNIT / 5n, legs: [legs2(reserves)[0]!, legs2(reserves)[0]!], pool, exposure: 0n }))
      .toThrowError(expect.objectContaining({ code: 'DuplicateLeg' }));
  });

  it('a payout above u64 is Overflow, before slippage and max_payout (math.rs payout_of)', () => {
    // 2^63 at 2x*2x pays 2^65: above u64 and above max_payout. The program refuses with Overflow, in quote.
    const stake = 1n << 63n;
    expect(() => quoteParlay({ stake, legs: legs2(reserves), pool, exposure: 0n }))
      .toThrowError(expect.objectContaining({ code: 'Overflow' }));
    expect(() => checkParlayBuy({ stake, legs: legs2(reserves), pool, exposure: 0n, minPayout: 1n }))
      .toThrowError(expect.objectContaining({ code: 'Overflow' }));
    // Exactly u64::MAX still prices (and is then refused by max_payout).
    const fits = ((1n << 64n) - 1n) / 4n;
    expect(quoteParlay({ stake: fits, legs: legs2(reserves), pool, exposure: 0n }).potentialPayout).toBe(fits * 4n);
  });

  it('quote max_stake takes the smallest of pool, payout-cap and leg caps', () => {
    const q = quoteParlay({ stake: 1n, legs: legs2(reserves), pool, exposure: 0n });
    // byPool: (50M*10000) / (40000*11000/10000 - 10000) = 14_705_882; byLeg: 250_000; byCap: huge.
    expect(q.maxStake).toBe(250_000n);
  });

  it('claims: 2% fee on a win, stake back on a cancel; settlement from leg states', () => {
    expect(parlayClaimAmount(PARLAY_WON, 800_000n, 200_000n)).toBe(784_000n);
    expect(parlayClaimAmount(PARLAY_CANCELLED, 800_000n, 200_000n)).toBe(200_000n);
    expect(parlaySettleStatus([LEG_WON, LEG_WON])).toBe(PARLAY_WON);
    expect(parlaySettleStatus([LEG_WON, LEG_LOST])).toBe(PARLAY_LOST);
    expect(parlaySettleStatus([LEG_WON, LEG_PENDING])).toBe(1);
    expect(parlaySettleStatus([LEG_WON, LEG_CANCELLED])).toBe(PARLAY_CANCELLED);
    expect(LEG_WON + LEG_LOST + LEG_PENDING + LEG_CANCELLED).toBe(6);
  });
});

// The same numbers as math.rs `the_house_margin_lowers_every_leg_and_refuses_one_at_or_below_1x` and
// `the_aggregate_cap_bounds_every_open_ticket_on_a_leg`.
describe('parlay house margin and aggregate cap (math.rs unit vectors)', () => {
  const pool = 50n * NEAR_UNIT;
  const reserves = 50n * NEAR_UNIT;
  const code = (code: string) => expect.objectContaining({ code });

  it('a 3 % margin lowers each leg before combining; 0 is the fair odds exactly', () => {
    const q = checkParlayBuy({ stake: 200_000n, legs: legs2(reserves), pool, exposure: 0n, config: { legMarginBps: 300n } });
    expect(q.legs.map((l) => l.oddsBps)).toEqual([19_400n, 19_400n]);
    expect([q.combinedOddsBps, q.potentialPayout, q.feeIfWon, q.netIfWon, q.maxStake]).toEqual([37_636n, 752_720n, 15_054n, 737_666n, 265_703n]);
    const fair = checkParlayBuy({ stake: 200_000n, legs: legs2(reserves), pool, exposure: 0n, config: { legMarginBps: 0n } });
    expect([fair.legs[0]!.oddsBps, fair.potentialPayout]).toEqual([20_000n, 800_000n]);
    expect([marginOdds(10_102n, 100n), marginOdds(10_103n, 100n), marginOdds(20_000n, 0n)]).toEqual([10_000n, 10_001n, 20_000n]);
  });

  it('a leg whose margined odds are not above 1x is refused (LegOddsTooLow); the 100x bound is on the fair odds', () => {
    const likely = { marketId: 3n, outcome: 1, reserves: [3_000_000n, 100_000_000n, 0n, 0n] as [bigint, bigint, bigint, bigint], numOutcomes: 2 };
    expect(legOddsBps(likely.reserves, 2, 1)).toBe(10_300n);
    expect(() => priceLegs([legs2(reserves)[0]!, likely], 300n)).toThrowError(code('LegOddsTooLow'));
    expect(priceLegs([legs2(reserves)[0]!, likely], 0n)[1]!.oddsBps).toBe(10_300n);
    expect(() => checkParlayBuy({ stake: 100_000n, legs: [legs2(reserves)[0]!, likely], pool, exposure: 0n, config: { legMarginBps: 300n } }))
      .toThrowError(code('LegOddsTooLow'));
    const long = { marketId: 4n, outcome: 1, reserves: [100_000_000_000n, 900_000_000n, 0n, 0n] as [bigint, bigint, bigint, bigint], numOutcomes: 2 };
    expect(() => priceLegs([legs2(reserves)[0]!, long], 300n)).toThrowError(code('LegOdds'));
  });

  it('the aggregate cap bounds every open ticket on a leg market, and max_stake honours its room', () => {
    // Leg 1 already pays 1.5 units to open tickets; the cap is 2 % of its 100-unit depth (2 units).
    const legs = [{ ...legs2(reserves)[0]!, exposure: 1_500_000n }, legs2(reserves)[1]!];
    const capped = { legExposureCapBps: 200n };
    const priced = priceLegs(legs);
    expect([legExposureCap(priced[0]!.depth, 200n), exposureRoom(legs, priced, 200n), exposureRoom(legs, priced, 0n)]).toEqual([2_000_000n, 500_000n, null]);
    expect(quoteParlay({ stake: 1n, legs, pool, exposure: 0n, config: capped }).maxStake).toBe(125_000n);
    expect(checkParlayBuy({ stake: 125_000n, legs, pool, exposure: 0n, config: capped }).potentialPayout).toBe(500_000n);
    expect(() => checkParlayBuy({ stake: 125_001n, legs, pool, exposure: 0n, config: capped })).toThrowError(code('LegExposure'));
    // No aggregate cap: the per-ticket cap alone; and the per-ticket cap is checked first.
    expect(quoteParlay({ stake: 1n, legs, pool, exposure: 0n }).maxStake).toBe(250_000n);
    expect(checkParlayBuy({ stake: 250_000n, legs, pool, exposure: 0n }).potentialPayout).toBe(1_000_000n);
    expect(() => checkParlayBuy({ stake: 250_001n, legs, pool, exposure: 0n, config: capped })).toThrowError(code('LegLiquidity'));
    // A market over its cap takes nothing more.
    const over = [legs[0]!, { ...legs[1]!, exposure: 2_100_000n }];
    expect(exposureRoom(over, priced, 200n)).toBe(0n);
    expect(quoteParlay({ stake: 1n, legs: over, pool, exposure: 0n, config: capped }).maxStake).toBe(0n);
    expect(() => checkParlayBuy({ stake: 100_000n, legs: over, pool, exposure: 0n, config: capped })).toThrowError(code('LegExposure'));
  });
});
