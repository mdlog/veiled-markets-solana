// A review of the live site found both Turbo buttons quoting "If it wins now: 0.947 (×0.95)" for 1 USDC on a round
// nobody else had bet on: a win then returns only the stake less the fees. The panel now says so, and only then.
import { describe, expect, it } from 'vitest';
import { belowStakeWarning, belowStakeWarnings, winNowPayout } from './turbo-payout';

// 1 USDC with a 0.048 USDC relayer fee, then the venue's 0.5 %: the stake that reaches the pool, as the panel works it out.
const AMOUNT = 1;
const STAKE = 1_000_000 - 48_000 - Math.floor((1_000_000 - 48_000) * 50 / 10_000);

describe('turbo win-now payout', () => {
  it('an empty round pays back the stake after fees, below the bet', () => {
    const payout = winNowPayout('UP', STAKE, { UP: 0, DOWN: 0 });
    expect(payout).toBeCloseTo(0.94724, 5);
    expect(payout).toBeLessThan(AMOUNT);
  });

  it('a side shares both pools', () => {
    expect(winNowPayout('UP', 1_000_000, { UP: 1_000_000, DOWN: 2_000_000 })).toBeCloseTo(2, 6);
    expect(winNowPayout('DOWN', 0, { UP: 1_000_000, DOWN: 0 })).toBe(0);
  });
});

describe('below-stake warning', () => {
  it('warns when nobody has bet the other side', () => {
    const payout = winNowPayout('UP', STAKE, { UP: 0, DOWN: 0 });
    expect(belowStakeWarning('UP', AMOUNT, payout, 0)).toBe(
      'Nobody has bet DOWN yet, so if UP wins now you get back less than you bet (fees). It pays more as others bet DOWN.',
    );
  });

  it('warns when the other side is too thin to cover the fees', () => {
    const pool = { UP: 0, DOWN: 10_000 };
    const payout = winNowPayout('UP', STAKE, pool);
    expect(payout).toBeLessThan(AMOUNT);
    expect(belowStakeWarning('UP', AMOUNT, payout, pool.DOWN)).toMatch(/^Too little is on DOWN yet/);
  });

  it('says nothing once the payout is at least the bet', () => {
    const pool = { UP: 0, DOWN: 1_000_000 };
    const payout = winNowPayout('UP', STAKE, pool);
    expect(payout).toBeGreaterThanOrEqual(AMOUNT);
    expect(belowStakeWarning('UP', AMOUNT, payout, pool.DOWN)).toBeNull();
    expect(belowStakeWarning('DOWN', AMOUNT, AMOUNT, 0)).toBeNull(); // exactly ×1.00
  });

  it('says nothing without an amount or a quote', () => {
    expect(belowStakeWarning('UP', 0, 0, 0)).toBeNull();
    expect(belowStakeWarning('UP', AMOUNT, 0, 0)).toBeNull();
  });

  it('the compact row gives one sentence for an empty round, and one side when only that side is short', () => {
    const empty = { UP: 0, DOWN: 0 };
    const p = winNowPayout('UP', STAKE, empty);
    expect(belowStakeWarnings(AMOUNT, { UP: p, DOWN: p }, empty)).toEqual([
      'Nobody has bet yet, so whichever side wins now, you get back less than you bet (fees). It pays more as others bet on the other side.',
    ]);

    const pool = { UP: 5_000_000, DOWN: 0 };
    const up = winNowPayout('UP', STAKE, pool);
    const down = winNowPayout('DOWN', STAKE, pool);
    expect(up).toBeLessThan(AMOUNT);
    expect(down).toBeGreaterThan(AMOUNT);
    expect(belowStakeWarnings(AMOUNT, { UP: up, DOWN: down }, pool)).toEqual([
      'Nobody has bet DOWN yet, so if UP wins now you get back less than you bet (fees). It pays more as others bet DOWN.',
    ]);

    const even = { UP: 5_000_000, DOWN: 5_000_000 };
    const q = winNowPayout('UP', STAKE, even);
    expect(belowStakeWarnings(AMOUNT, { UP: q, DOWN: q }, even)).toEqual([]);
  });
});
