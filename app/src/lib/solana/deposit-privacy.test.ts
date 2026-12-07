// What a deposit can do for privacy: the standard amounts the app offers, and the pool's public activity in words. A
// deposit is public and hides only among other deposits: an amount nobody else uses, or a private action seconds after
// it, points back at the wallet (devnet, 7 Dec 2026: a median of 14 s from a deposit to the next private action).
import { describe, expect, it } from 'vitest';
import type { PoolActivityResponse } from '@veiled/sdk/api/types';
import { activityOf, amountCrowd, amountLine, dayLine, isStandardDeposit, ownShare, STANDARD_DEPOSITS, standardDepositFor, standardDeposits } from './deposit-privacy';

const USDC = 1_000_000n;
const ACTIVITY: PoolActivityResponse = {
  as_of: 1_800_000_000,
  day: { window_s: 86_400, deposits: 9, depositors: 5, times: [] },
  month: {
    window_s: 2_592_000,
    deposits: 40,
    depositors: 12,
    amounts: [
      { amount: '25000000', deposits: 3, depositors: 2 },
      { amount: '10000000', deposits: 1, depositors: 1 },
    ],
  },
};

describe('standard deposit amounts', () => {
  it('are 10, 25, 50 and 100 USDC', () => {
    expect(STANDARD_DEPOSITS).toEqual([10n * USDC, 25n * USDC, 50n * USDC, 100n * USDC]);
    expect(isStandardDeposit(25n * USDC)).toBe(true);
    expect(isStandardDeposit(26n * USDC)).toBe(false);
  });

  it('are offered only inside the pool\'s deposit bounds', () => {
    expect(standardDeposits(USDC, 1000n * USDC)).toEqual(STANDARD_DEPOSITS);
    expect(standardDeposits(20n * USDC, 50n * USDC)).toEqual([25n * USDC, 50n * USDC]);
    expect(standardDeposits(200n * USDC, 1000n * USDC)).toEqual([]);
    // A cap of 0 means the pool has none.
    expect(standardDeposits(USDC, 0n)).toEqual(STANDARD_DEPOSITS);
  });

  it('the smallest one that covers a need, or none above the largest', () => {
    expect(standardDepositFor(810_000n)).toBe(10n * USDC);
    expect(standardDepositFor(10n * USDC)).toBe(10n * USDC);
    expect(standardDepositFor(10n * USDC + 1n)).toBe(25n * USDC);
    expect(standardDepositFor(60n * USDC)).toBe(100n * USDC);
    expect(standardDepositFor(100n * USDC + 1n)).toBeNull();
  });
});

describe('the demo pool\'s activity', () => {
  it('sums up its deposits as the API does: the day and the month, wallets and amounts', () => {
    const now = 1_800_000_000;
    const a = activityOf(
      [
        { t: now - 3600, wallet: 'B', amount: 25n * USDC },
        { t: now - 60, wallet: 'A', amount: 25n * USDC },
        { t: now - 5 * 86_400, wallet: 'A', amount: 10n * USDC },
        { t: now - 40 * 86_400, wallet: 'C', amount: 10n * USDC },
      ],
      now,
    );
    expect(a.day).toEqual({ window_s: 86_400, deposits: 2, depositors: 2, times: [now - 60, now - 3600] });
    expect(a.month).toEqual({
      window_s: 2_592_000,
      deposits: 3,
      depositors: 2,
      amounts: [
        { amount: '25000000', deposits: 2, depositors: 2 },
        { amount: '10000000', deposits: 1, depositors: 1 },
      ],
    });
  });
});

describe('the pool\'s activity in words', () => {
  it('counts the deposits of an amount in the last 30 days', () => {
    expect(amountCrowd(ACTIVITY, 25n * USDC)).toEqual({ deposits: 3, depositors: 2 });
    expect(amountCrowd(ACTIVITY, 50n * USDC)).toEqual({ deposits: 0, depositors: 0 });
  });

  it('says how many deposits match a standard amount', () => {
    expect(amountLine(25n * USDC, ACTIVITY, [])).toEqual({ standard: true, label: 'Deposits of 25.00 USDC, last 30 days', value: '3 from 2 wallets' });
    expect(amountLine(10n * USDC, ACTIVITY, [])?.value).toBe('1 from 1 wallet');
    expect(amountLine(50n * USDC, ACTIVITY, [])?.value).toBe('none yet');
  });

  // The counts are of the whole pool (the request names no wallet), so the app says which of them are this wallet's
  // own, from its notes: a crowd of one's own deposits hides nothing. A wallet that never deposited is told nothing
  // of the kind (the first wording said "yours included" to everyone).
  it('says which of the matching deposits are the wallet\'s own', () => {
    const now = ACTIVITY.as_of;
    const own = [
      { t: now - 3600, amount: 25n * USDC },
      { t: now - 5 * 86_400, amount: 25n * USDC },
      { t: now - 40 * 86_400, amount: 25n * USDC }, // older than the 30 days
      { t: now - 60, amount: 10n * USDC },
    ];
    expect(amountLine(25n * USDC, ACTIVITY, own)?.value).toBe('3 from 2 wallets, 2 of them yours');
    expect(amountLine(10n * USDC, ACTIVITY, own)?.value).toBe('1 from 1 wallet, yours');
    expect(amountLine(25n * USDC, ACTIVITY, [{ t: now - 60, amount: 25n * USDC }])?.value).toBe('3 from 2 wallets, 1 of them yours');
    expect(dayLine(ACTIVITY, own)?.value).toBe('9 from 5 wallets, 2 of them yours');
    expect(dayLine({ ...ACTIVITY, day: { ...ACTIVITY.day, deposits: 2, depositors: 1 } }, own)?.value).toBe('2 from 1 wallet, all yours');
  });

  it('says the counts include the wallet\'s own while its balance is locked (its notes are unread)', () => {
    expect(amountLine(25n * USDC, ACTIVITY, null)?.value).toBe('3 from 2 wallets (your own count too)');
    expect(dayLine(ACTIVITY, null)?.value).toBe('9 from 5 wallets (your own count too)');
    expect(amountLine(50n * USDC, ACTIVITY, null)?.value).toBe('none yet');
  });

  it('counts a deposit whose time is unknown as the wallet\'s own in both windows', () => {
    expect(ownShare([{ t: 0, amount: 25n * USDC }], ACTIVITY.as_of, 86_400)).toBe(1);
    expect(ownShare([{ t: 0, amount: 25n * USDC }], ACTIVITY.as_of, 86_400, 10n * USDC)).toBe(0);
  });

  it('marks an amount that is not standard', () => {
    expect(amountLine(37_500_000n, ACTIVITY, [])).toEqual({ standard: false, label: 'Deposits of 37.50 USDC, last 30 days', value: 'none yet' });
  });

  it('has no amount line without an amount or without the activity', () => {
    expect(amountLine(null, ACTIVITY, [])).toBeNull();
    expect(amountLine(0n, ACTIVITY, [])).toBeNull();
    expect(amountLine(25n * USDC, null, [])).toBeNull();
  });

  it('says how busy the last 24 hours were', () => {
    expect(dayLine(ACTIVITY, [])).toEqual({ label: 'All deposits, last 24 hours', value: '9 from 5 wallets' });
    expect(dayLine({ ...ACTIVITY, day: { ...ACTIVITY.day, deposits: 1, depositors: 1 } }, [])?.value).toBe('1 from 1 wallet');
    expect(dayLine({ ...ACTIVITY, day: { ...ACTIVITY.day, deposits: 0, depositors: 0 } }, [])?.value).toBe('none');
    expect(dayLine(null, [])).toBeNull();
  });
});
