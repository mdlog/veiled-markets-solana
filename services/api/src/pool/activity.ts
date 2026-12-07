// GET /v1/pool/activity: how busy the pool's public side is. A deposit hides only among other deposits, so the app's
// deposit dialog shows this before one: with few wallets depositing, or an amount nobody else uses, a private action
// is easy to trace back to its deposit. Everything here is public chain data (the indexed `Deposited` events); the
// answer names no wallet, and neither does the request.
import type { PoolDepositRow } from '../db/repository.js';
import type { PoolActivityResponse } from '../sdk.js';

export const DAY_S = 86_400;
export const MONTH_S = 30 * DAY_S;
/** The newest deposits one answer is built from. */
export const MAX_DEPOSITS = 5000;
/** The deposit times and the amounts one answer lists (the counts are never capped by these). */
export const MAX_TIMES = 500;
export const MAX_AMOUNTS = 100;

/** The activity at `now` (unix seconds) from the deposits of the last month, newest first (`Repository.poolDeposits`). */
export function poolActivity(rows: readonly PoolDepositRow[], now: number): PoolActivityResponse {
  const month = rows.filter((r) => r.blockTime >= now - MONTH_S && r.blockTime <= now);
  const day = month.filter((r) => r.blockTime >= now - DAY_S);
  const byAmount = new Map<string, { deposits: number; wallets: Set<string> }>();
  for (const r of month) {
    const a = byAmount.get(r.amount) ?? { deposits: 0, wallets: new Set<string>() };
    a.deposits += 1;
    a.wallets.add(r.depositor);
    byAmount.set(r.amount, a);
  }
  const amounts = [...byAmount.entries()]
    .map(([amount, a]) => ({ amount, deposits: a.deposits, depositors: a.wallets.size }))
    .sort((x, y) => y.deposits - x.deposits || (BigInt(x.amount) < BigInt(y.amount) ? -1 : 1))
    .slice(0, MAX_AMOUNTS);
  const wallets = (list: readonly PoolDepositRow[]) => new Set(list.map((r) => r.depositor)).size;
  return {
    as_of: now,
    day: { window_s: DAY_S, deposits: day.length, depositors: wallets(day), times: day.slice(0, MAX_TIMES).map((r) => r.blockTime) },
    month: { window_s: MONTH_S, deposits: month.length, depositors: wallets(month), amounts },
  };
}
