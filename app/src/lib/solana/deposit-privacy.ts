// What a deposit can do for privacy. A deposit is public: the chain shows the wallet and the amount. It hides only
// among other deposits, so one of an amount nobody else uses, or one followed seconds later by a private action, points
// back at the wallet (devnet, 7 Dec 2026: 12 depositing wallets, a median of 14 s from a deposit to the next private
// action). The app therefore offers a few standard amounts first, sizes a ticket's "deposit first" to one of them, and
// shows how busy the pool is before a deposit (GET /v1/pool/activity: public counts, no wallet in or out).
import { useEffect, useState } from 'react';
import type { PoolActivityResponse } from '@veiled/sdk/api/types';
import { createApi } from './api';
import { formatUsdc } from './format';
import { mockChain } from './mock/chain';
import { isMockData } from './mode';
import { cachedView } from './rpc';

/** The deposit amounts the app offers first, micro-USDC: two deposits of the same amount look alike on chain. */
export const STANDARD_DEPOSITS: readonly bigint[] = [10_000_000n, 25_000_000n, 50_000_000n, 100_000_000n];

export const isStandardDeposit = (amount: bigint): boolean => STANDARD_DEPOSITS.includes(amount);

/** The standard amounts a pool that takes deposits of `min` to `max` accepts (`max` 0: the pool has no cap). */
export function standardDeposits(min: bigint, max: bigint): bigint[] {
  return STANDARD_DEPOSITS.filter((a) => a >= min && (max <= 0n || a <= max));
}

/** The smallest standard amount that covers `need`, or null when none does. */
export function standardDepositFor(need: bigint): bigint | null {
  return STANDARD_DEPOSITS.find((a) => a >= need) ?? null;
}

/** The deposits of exactly `amount` in the last 30 days, and the distinct wallets behind them. */
export function amountCrowd(activity: PoolActivityResponse, amount: bigint): { deposits: number; depositors: number } {
  const row = activity.month.amounts.find((a) => BigInt(a.amount) === amount);
  return { deposits: row?.deposits ?? 0, depositors: row?.depositors ?? 0 };
}

/** A deposit of this wallet, from its own notes: when it landed (unix seconds, 0 when unknown) and its amount. */
export interface OwnDeposit {
  t: number;
  amount: bigint;
}

/**
 * How many of this wallet's own deposits fall in the `windowS` seconds before `now` (and are of `amount`, when given).
 * One whose time is unknown counts: better to call a deposit the wallet's own than to count it as someone else's.
 */
export function ownShare(own: readonly OwnDeposit[], now: number, windowS: number, amount?: bigint): number {
  return own.filter((d) => (d.t === 0 || (d.t >= now - windowS && d.t <= now)) && (amount === undefined || d.amount === amount)).length;
}

/**
 * "9 from 5 wallets", and which of them are this wallet's own. The counts are of the whole pool (the request names no
 * wallet, so the server cannot leave this wallet's deposits out): the app says so from the wallet's notes, because a
 * crowd of one's own deposits hides nothing. `own` null: the balance is locked and the notes are unread.
 */
function crowdText(deposits: number, wallets: number, own: number | null): string {
  const base = `${deposits} from ${wallets} ${wallets === 1 ? 'wallet' : 'wallets'}`;
  if (own === null) return `${base} (your own count too)`;
  if (own <= 0) return base;
  if (own >= deposits) return `${base}, ${deposits === 1 ? 'yours' : 'all yours'}`;
  return `${base}, ${own} of them yours`;
}

/**
 * The dialog's line about the amount typed: how many deposits of the last 30 days it matches, and which of them are
 * this wallet's own (`own`: its deposits from its notes, null while the balance is locked). Null without an amount or
 * while the activity is unknown.
 */
export function amountLine(
  amount: bigint | null,
  activity: PoolActivityResponse | null,
  own: readonly OwnDeposit[] | null,
): { standard: boolean; label: string; value: string } | null {
  if (amount === null || amount <= 0n || !activity) return null;
  const crowd = amountCrowd(activity, amount);
  const mine = own === null ? null : ownShare(own, activity.as_of, activity.month.window_s, amount);
  return {
    standard: isStandardDeposit(amount),
    label: `Deposits of ${formatUsdc(amount)}, last 30 days`,
    value: crowd.deposits === 0 ? 'none yet' : crowdText(crowd.deposits, crowd.depositors, mine),
  };
}

/** The dialog's line about the last 24 hours: how many deposits, from how many wallets, and which are this wallet's. */
export function dayLine(activity: PoolActivityResponse | null, own: readonly OwnDeposit[] | null): { label: string; value: string } | null {
  if (!activity) return null;
  const { deposits, depositors, window_s } = activity.day;
  const mine = own === null ? null : ownShare(own, activity.as_of, window_s);
  return { label: 'All deposits, last 24 hours', value: deposits === 0 ? 'none' : crowdText(deposits, depositors, mine) };
}

const DAY_S = 86_400;
const MONTH_S = 30 * DAY_S;

/**
 * The activity of a list of deposits at `now` (unix seconds), as GET /v1/pool/activity answers it (the API's
 * pool/activity.ts): the demo pool (?source=mock) has no API, so its deposits are summed up here.
 */
export function activityOf(deposits: readonly { t: number; wallet: string; amount: bigint }[], now: number): PoolActivityResponse {
  const month = deposits.filter((d) => d.t >= now - MONTH_S && d.t <= now).sort((a, b) => b.t - a.t);
  const day = month.filter((d) => d.t >= now - DAY_S);
  const wallets = (list: readonly { wallet: string }[]) => new Set(list.map((d) => d.wallet)).size;
  const amounts = [...new Set(month.map((d) => d.amount))]
    .map((amount) => {
      const same = month.filter((d) => d.amount === amount);
      return { amount: amount.toString(), deposits: same.length, depositors: wallets(same) };
    })
    .sort((x, y) => y.deposits - x.deposits || (BigInt(x.amount) < BigInt(y.amount) ? -1 : 1));
  return {
    as_of: now,
    day: { window_s: DAY_S, deposits: day.length, depositors: wallets(day), times: day.map((d) => d.t) },
    month: { window_s: MONTH_S, deposits: month.length, depositors: wallets(month), amounts },
  };
}

const api = createApi();

/** The pool's public activity (cached 30 s): the demo pool's in demo mode, null when the API cannot say. */
export function readPoolActivity(): Promise<PoolActivityResponse | null> {
  if (isMockData()) {
    const deposits = mockChain.get().poolEvents.filter((e) => e.kind === 'deposit').map((e) => ({ t: e.t, wallet: e.wallet, amount: BigInt(e.amount) }));
    return Promise.resolve(activityOf(deposits, Math.floor(Date.now() / 1000)));
  }
  return cachedView('pool:activity', 30_000, () => api.poolActivity()).catch(() => null);
}

/** `readPoolActivity` while `enabled` (a dialog is open); null until it answers. */
export function usePoolActivity(enabled: boolean): PoolActivityResponse | null {
  const [activity, setActivity] = useState<PoolActivityResponse | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void readPoolActivity().then((a) => live && setActivity(a));
    return () => {
      live = false;
    };
  }, [enabled]);
  return activity;
}
