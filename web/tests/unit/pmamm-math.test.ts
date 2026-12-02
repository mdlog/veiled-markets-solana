import { describe, expect, it } from 'vitest'
import { applySwap, depthCurve, minOutput, poolNow, quoteSwap } from '@/data/pmamm-math'
import { poolFor } from '@/data/mock/fixtures'
import { quoteFor } from '@/data/mock/source'
import type { Market } from '@/data/types'

const NOW = 1_800_000_000
const END = NOW + 30 * 86400

describe('pm-AMM math (pure, @pm-amm/sdk/math)', () => {
  const pool = poolFor(0.42, 50_000_000_000, END, NOW)

  it('builds a pool at the requested price', () => {
    expect(poolNow(pool, END, NOW).price).toBeCloseTo(0.42, 3)
  })

  it('buying YES raises the YES price; the fee is 2% of the USDC leg', () => {
    const q = quoteSwap(pool, END, 'usdcToYes', 1_000_000_000, NOW)
    expect(q.fee).toBe(20_000_000)
    expect(q.priceAfter).toBeGreaterThan(q.priceBefore)
    expect(q.out).toBeGreaterThan(1_000_000_000) // price < 1: more shares than USDC
    expect(q.avgPrice).toBeGreaterThan(0.42)
    expect(q.impact).toBeGreaterThan(0)
  })

  it('buying NO lowers the YES price, and selling YES back returns less than paid', () => {
    expect(quoteSwap(pool, END, 'usdcToNo', 1_000_000_000, NOW).priceAfter).toBeLessThan(0.42)
    const bought = quoteSwap(pool, END, 'usdcToYes', 1_000_000_000, NOW)
    const after = applySwap(pool, END, 'usdcToYes', 1_000_000_000, NOW)
    expect(poolNow(after, END, NOW).price).toBeCloseTo(bought.priceAfter, 6)
    const sold = quoteSwap(after, END, 'yesToUsdc', bought.out, NOW)
    expect(sold.out).toBeLessThan(1_000_000_000)
    expect(sold.out).toBeGreaterThan(940_000_000) // two 2% fees, little else
  })

  it('refuses to quote after the end time', () => {
    expect(() => quoteSwap(pool, END, 'usdcToYes', 1_000_000, END + 1)).toThrow(/ended/)
  })

  it('slippage floor and depth curve are monotonic', () => {
    expect(minOutput(1_000_000, 100)).toBe(990_000)
    const d = depthCurve(pool, END, [1e6, 1e8, 1e10], NOW)
    expect(d[0]!.yesAfter).toBeLessThan(d[1]!.yesAfter)
    expect(d[1]!.yesAfter).toBeLessThan(d[2]!.yesAfter)
    expect(d[2]!.noAfter).toBeLessThan(d[0]!.noAfter)
  })

  it('a quote takes the relayer fee from the USDC sent on buys and from proceeds on sells', () => {
    const m = { address: 'm', pool, endTs: Math.floor(Date.now() / 1000) + 86400 * 30, resolved: false } as Market
    m.pool = poolFor(0.42, 50_000_000_000, m.endTs)
    const buy = quoteFor(m, { market: 'm', action: 'buy', side: 'yes', amount: 10_000_000 }, 50_000)
    const raw = quoteSwap(m.pool, m.endTs, 'usdcToYes', 9_950_000)
    expect(buy.out).toBe(raw.out)
    const sell = quoteFor(m, { market: 'm', action: 'sell', side: 'yes', amount: 10_000_000 }, 50_000)
    expect(sell.out).toBe(quoteSwap(m.pool, m.endTs, 'yesToUsdc', 10_000_000).out - 50_000)
  })
})
