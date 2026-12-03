// Opening a venue market at the AI forecast (no program change): the create page asks the resolver's POST /forecast,
// then links to the market with ?open=<bps,…>; the market page shows the next buy that moves the live FPMM toward
// that target and fills it into the trade panel. Each buy is an ordinary private MKT_BUY by whoever opens the market.
import { venueOpening } from './venue-sdk'

/** The `open` search parameter: n basis points summing to 10,000 (±n for rounding), each 0..10,000; else null. */
export function parseOpenTarget(raw: string | null | undefined, n: number): number[] | null {
  if (!raw || !/^\d{1,5}(,\d{1,5}){1,3}$/.test(raw)) return null
  const bps = raw.split(',').map(Number)
  if (bps.length !== n || bps.some((b) => b > 10_000)) return null
  const total = bps.reduce((a, b) => a + b, 0)
  return Math.abs(total - 10_000) <= n ? bps : null
}

export const openTargetParam = (bps: readonly number[]): string => bps.join(',')

export interface OpeningStep {
  /** The target after the planner's clamp (bps). */
  target: number[]
  /** The next buy to make, or null when the market is at the target (or the gap is under the minimum trade). */
  next: { outcome: number; amount: number } | null
  /** Buys left, the next one included, and what they spend in all (mUSDC, before the buy fee). */
  buysLeft: number
  spendLeft: number
}

/**
 * The next buy toward `target` from the market's live reserves. `maxBuy` is the market's largest buy now (micro-USDC);
 * the later buys of the plan are sized by the same share of the reserves. The amount is rounded down to 0.01 mUSDC,
 * so it never exceeds the cap the trade panel checks.
 */
export function nextOpeningBuy(
  reserves: readonly bigint[],
  target: readonly number[],
  fees: { protocolBps: bigint; creatorBps: bigint },
  maxBuy: bigint | null,
  minTrade = 100_000n,
): OpeningStep {
  const n = target.length
  const r = [0, 1, 2, 3].map((k) => (k < n ? reserves[k] ?? 0n : 0n)) as [bigint, bigint, bigint, bigint]
  const sum = r.reduce((a, b) => a + b, 0n)
  const maxBuyBps = maxBuy !== null && sum > 0n ? Number((maxBuy * 10_000n) / sum) : undefined
  const plan = venueOpening.planOpeningBuys(r, n, target, { ...fees, maxBuyBps, minBuy: minTrade, maxBuys: 60 })
  const first = plan.buys[0]
  const amount = first ? Math.floor(Number(first.amountIn) / 10_000) / 100 : 0
  return {
    target: plan.target,
    next: first && amount * 1e6 >= Number(minTrade) ? { outcome: first.outcome, amount } : null,
    buysLeft: plan.buys.length,
    spendLeft: Math.round(Number(plan.spend) / 10_000) / 100,
  }
}
