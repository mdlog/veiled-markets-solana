// GET /v1/pool/activity (pool/activity.ts): the deposits of the last day and month, summed up for the app's deposit
// dialog. A pure function over the indexed `Deposited` events.
import { describe, expect, it } from 'vitest';
import { DAY_S, MONTH_S, poolActivity } from '../src/pool/activity.js';

const NOW = 1_800_000_000;
const dep = (ago: number, depositor: string, amount: string) => ({ blockTime: NOW - ago, depositor, amount });

describe('poolActivity', () => {
  it('counts the deposits and the distinct wallets of the last day and the last month', () => {
    const a = poolActivity(
      [
        dep(60, 'A', '25000000'),
        dep(3600, 'B', '25000000'),
        dep(7200, 'A', '10000000'),
        dep(DAY_S + 1, 'C', '25000000'), // a day and a second ago: in the month only
        dep(10 * DAY_S, 'C', '37500000'),
        dep(MONTH_S + 1, 'D', '25000000'), // older than the month: in neither
      ],
      NOW,
    );
    expect(a.as_of).toBe(NOW);
    expect(a.day).toEqual({ window_s: DAY_S, deposits: 3, depositors: 2, times: [NOW - 60, NOW - 3600, NOW - 7200] });
    expect(a.month.window_s).toBe(MONTH_S);
    expect(a.month.deposits).toBe(5);
    expect(a.month.depositors).toBe(3);
  });

  it('groups the month by amount, the most used first, with the wallets behind each', () => {
    const a = poolActivity(
      [dep(60, 'A', '25000000'), dep(3600, 'B', '25000000'), dep(7200, 'A', '10000000'), dep(2 * DAY_S, 'A', '25000000'), dep(3 * DAY_S, 'C', '37500000')],
      NOW,
    );
    expect(a.month.amounts).toEqual([
      { amount: '25000000', deposits: 3, depositors: 2 },
      { amount: '10000000', deposits: 1, depositors: 1 },
      { amount: '37500000', deposits: 1, depositors: 1 },
    ]);
  });

  it('is all zeros for an empty pool', () => {
    expect(poolActivity([], NOW)).toEqual({
      as_of: NOW,
      day: { window_s: DAY_S, deposits: 0, depositors: 0, times: [] },
      month: { window_s: MONTH_S, deposits: 0, depositors: 0, amounts: [] },
    });
  });

  it('never names a wallet', () => {
    const json = JSON.stringify(poolActivity([dep(60, 'WalletAAAA', '25000000')], NOW));
    expect(json).not.toContain('WalletAAAA');
  });

  it('caps the times and the amounts it lists, not the counts', () => {
    const many = Array.from({ length: 700 }, (_, i) => dep(i + 1, `W${i % 7}`, String(1_000_000 + i)));
    const a = poolActivity(many, NOW);
    expect(a.day.deposits).toBe(700);
    expect(a.day.depositors).toBe(7);
    expect(a.day.times).toHaveLength(500);
    expect(a.day.times[0]).toBe(NOW - 1);
    expect(a.month.amounts).toHaveLength(100);
  });
});
