// The hero's veil stream: trades on the live markets at their live prices, from example wallets for example amounts;
// a trade's wallet dissolves as it reaches the veil.
import { describe, expect, it } from 'vitest'
import type { Market } from '@/lib/store'
import {
  crossesVeil,
  EXAMPLE_QUESTIONS,
  exampleWallet,
  SCRAMBLE_CHARS,
  scrambled,
  seeded,
  STREAM_INK,
  tradeSamples,
} from './veil-stream'

const market = (o: Partial<Market>): Market =>
  ({
    id: 'm',
    question: 'Will it rain in Jakarta tomorrow?',
    category: 7,
    numOutcomes: 2,
    outcomeLabels: ['Yes', 'No'],
    status: 1,
    outcomePercentages: [62, 38],
    outcomePrices: [0.62, 0.38],
    ...o,
  }) as Market

describe('tradeSamples', () => {
  it('puts each trade on an open market, in turn, at its live price', () => {
    const markets = [market({ id: 'a' }), market({ id: 'b', question: 'Will BTC close above $100k?', outcomePercentages: [30, 70] })]
    const trades = tradeSamples(markets, 6)
    expect(trades.map((t) => t.question)).toEqual([
      'Will it rain in Jakarta tomorrow?',
      'Will BTC close above $100k?',
      'Will it rain in Jakarta tomorrow?',
      'Will BTC close above $100k?',
      'Will it rain in Jakarta tomorrow?',
      'Will BTC close above $100k?',
    ])
    for (const t of trades) {
      const prices = t.question.startsWith('Will it rain') ? { Yes: 62, No: 38 } : { Yes: 30, No: 70 }
      expect(t.cents).toBe(prices[t.outcome as 'Yes' | 'No'])
      expect(t.tone).toBe(t.outcome === 'Yes' ? 0 : 1)
    }
  })

  it('uses the example questions when no market is open', () => {
    const trades = tradeSamples([], 8)
    expect(new Set(trades.map((t) => t.question))).toEqual(new Set(EXAMPLE_QUESTIONS))
    for (const t of trades) {
      expect(t.cents).toBeGreaterThanOrEqual(1)
      expect(t.cents).toBeLessThanOrEqual(99)
    }
  })

  it('is the same for the same seed, and every wallet is a shortened base58 address', () => {
    expect(tradeSamples([market({})], 5, 3)).toEqual(tradeSamples([market({})], 5, 3))
    for (const t of tradeSamples([market({})], 20)) {
      expect(t.wallet).toMatch(/^[1-9A-HJ-NP-Za-km-z]{4}…[1-9A-HJ-NP-Za-km-z]{4}$/)
      expect(t.amount).toBeGreaterThan(0)
    }
    expect(exampleWallet(seeded(1))).not.toBe(exampleWallet(seeded(2)))
  })
})

describe('crossesVeil', () => {
  it('is true once, on the frame the chip’s middle reaches the veil', () => {
    expect(crossesVeil(70, 76, 22, 90)).toBe(false)
    expect(crossesVeil(76, 80, 22, 90)).toBe(true)
    expect(crossesVeil(80, 84, 22, 90)).toBe(false)
  })
})

describe('scrambled', () => {
  const from = 'Ab3d…x9Kq'
  const to = 'Veiled pool'

  it('starts as random characters as long as the wallet, and ends as the pool', () => {
    const start = scrambled(from, to, 0, 0, 1)
    expect(start).toHaveLength(from.length)
    for (const ch of start) expect(SCRAMBLE_CHARS).toContain(ch)
    expect(scrambled(from, to, 1, 9, 1)).toBe(to)
    expect(scrambled(from, to, 1.4, 9, 1)).toBe(to)
  })

  it('settles left to right, and is the same for the same tick', () => {
    const mid = scrambled(from, to, 0.6, 3, 1)
    expect(mid).toHaveLength(to.length)
    expect(mid.startsWith('Veil')).toBe(true)
    expect(mid.endsWith('pool')).toBe(false)
    expect(scrambled(from, to, 0.6, 3, 1)).toBe(mid)
    expect(scrambled(from, to, 0.1, 4, 1)).not.toBe(scrambled(from, to, 0.1, 5, 1))
  })

  it('decodes a text into itself, for the wordmark', () => {
    expect(scrambled('Veiled Markets', 'Veiled Markets', 0.05, 0, 2)).toHaveLength(14)
    expect(scrambled('Veiled Markets', 'Veiled Markets', 1, 0, 2)).toBe('Veiled Markets')
  })
})

describe('STREAM_INK', () => {
  it('has the same parts in both themes', () => {
    expect(Object.keys(STREAM_INK.light)).toEqual(Object.keys(STREAM_INK.dark))
    expect(STREAM_INK.light.tones).toHaveLength(3)
  })
})
