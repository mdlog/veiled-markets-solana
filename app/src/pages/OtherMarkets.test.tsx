// The market page's Other Markets: a scrolling list of the other open markets, each row now led by its market's
// picture (MarketThumbIcon, as the cards and the dashboard's Recent Activity show it) instead of a coloured dot.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { Market } from '@/lib/store'

vi.hoisted(() => {
  const data = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as Storage
})

const { MarketNewsTicker } = await import('./MarketDetail')

const base: Market = {
  id: '1', address: 'PdaOne', question: 'Will ETH-USD close at or above $1,600 on Coinbase on 9 December 2026?', category: 3,
  numOutcomes: 2, outcomeLabels: ['Yes', 'No'], deadline: 1_000n, resolutionDeadline: 2_000n, status: 1,
  yesReserve: 3_000_000n, noReserve: 3_000_000n, reserve3: 0n, reserve4: 0n, totalLiquidity: 6_000_000n, totalLPShares: 6_000_000n,
  outcomePrices: [0.71, 0.29], outcomePercentages: [71, 29], outcomePayouts: [1.4, 3.4], totalVolume: 0n, totalBets: 0,
  totalYesIssued: 0n, totalNoIssued: 0n, timeRemaining: '2d 1h 0m', deadlineTimestamp: Date.now() + 2 * 86_400_000, tokenType: 'USDCX',
}
const markets: Market[] = [
  base,
  { ...base, id: '2', address: 'PdaTwo', question: 'Will the Senate pass full-year fiscal 2027 funding?', category: 1, thumbnailUrl: 'https://example.org/senate.jpg' },
  { ...base, id: '3', address: 'PdaThree', question: 'The market this page shows', category: 1 },
  { ...base, id: '4', address: 'PdaFour', question: 'A resolved market', status: 3 },
]

describe('Other Markets', () => {
  it('leads each other open market with its picture, a coin logo fitted, a photo filling the square', () => {
    const html = renderToStaticMarkup(<MemoryRouter><MarketNewsTicker markets={markets} currentMarketId="3" /></MemoryRouter>)
    expect(html).toContain('Other Markets')
    const thumbs = [...html.matchAll(/data-testid="other-market-thumb"[^>]*><img src="([^"]+)"[^>]*class="([^"]+)"/g)].map((m) => [m[1], m[2]])
    // Two other open markets (not this page's, not the resolved one), shown twice for the endless scroll.
    expect(thumbs.map(([src]) => src)).toEqual([
      'https://assets.coingecko.com/coins/images/279/small/ethereum.png', 'https://example.org/senate.jpg',
      'https://assets.coingecko.com/coins/images/279/small/ethereum.png', 'https://example.org/senate.jpg',
    ])
    expect(thumbs[0]![1]).toContain('object-contain')
    expect(thumbs[1]![1]).toContain('object-cover')
    expect(html).not.toContain('w-1.5 h-1.5 rounded-full shrink-0')
  })
})
