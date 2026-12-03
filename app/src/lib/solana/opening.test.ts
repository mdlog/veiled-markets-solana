import { describe, expect, it } from 'vitest'
import { nextOpeningBuy, openTargetParam, parseOpenTarget } from './opening'

const FEES = { protocolBps: 50n, creatorBps: 50n }
const L = 50_000_000n

describe('parseOpenTarget', () => {
  it('reads n basis points summing to 10,000', () => {
    expect(parseOpenTarget('6200,3800', 2)).toEqual([6200, 3800])
    expect(parseOpenTarget('3334,3333,3333', 3)).toEqual([3334, 3333, 3333])
    expect(parseOpenTarget(openTargetParam([5000, 2500, 1500, 1000]), 4)).toEqual([5000, 2500, 1500, 1000])
  })
  it('refuses anything else', () => {
    for (const bad of [null, '', '6200', '6200,3800,0', '62,38', '6200;3800', '-1,10001', '12000,0', '6200,3800 ', 'a,b']) {
      expect(parseOpenTarget(bad, 2), String(bad)).toBeNull()
    }
    expect(parseOpenTarget('6200,3800', 3)).toBeNull()
  })
})

describe('nextOpeningBuy', () => {
  it('a fresh binary market and a 62 % forecast: buy Yes, split under the 20 % cap', () => {
    const s = nextOpeningBuy([L, L], [6200, 3800], FEES, (2n * L * 2000n) / 10_000n)
    expect(s.next?.outcome).toBe(1)
    expect(s.next!.amount).toBeLessThanOrEqual(20)
    expect(s.next!.amount).toBeGreaterThan(5)
    expect(s.buysLeft).toBeGreaterThanOrEqual(1)
    expect(s.spendLeft).toBeGreaterThan(s.next!.amount - 0.01)
  })
  it('buys No for a forecast under 50 %', () => {
    expect(nextOpeningBuy([L, L], [3000, 7000], FEES, null).next?.outcome).toBe(2)
  })
  it('nothing to do at the target', () => {
    const s = nextOpeningBuy([L, L], [5000, 5000], FEES, null)
    expect(s.next).toBeNull()
    expect(s.buysLeft).toBe(0)
  })
  it('the amount never exceeds the market cap', () => {
    const cap = 7_777_777n
    const s = nextOpeningBuy([L, L, L], [7000, 2000, 1000], FEES, cap)
    expect(s.next).not.toBeNull()
    expect(s.next!.amount * 1e6).toBeLessThanOrEqual(Number(cap))
  })
})
