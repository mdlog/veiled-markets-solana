import { describe, expect, it } from 'vitest'
import type { VenueRecentTrade } from '@veiled/sdk/api/types'
import { activityItems, activityUsdc, shortAgo } from './activity'

const NOW = 1_796_550_000
const trade = (o: Partial<VenueRecentTrade>): VenueRecentTrade => ({
  market: 'MarketPdaA', market_id: '7060815467330854122', kind: 'buy', outcome: 2, usdc: '4696379', shares: '5201038',
  signature: 'sigA', slot: 1, block_time: NOW, ...o,
})
const MARKETS = [
  { id: '7060815467330854122', address: 'MarketPdaA', question: 'Will the Senate pass full-year fiscal 2027 funding?', outcomeLabels: ['Yes', 'No'] },
  { id: '4261845406805031778', address: 'MarketPdaB', question: 'Which film will be No. 1 at the box office?', outcomeLabels: ['Sunrise', 'Zero A.D.', 'Hexed', 'Another'] },
]

describe('Recent Activity', () => {
  it('names each public trade by its side, outcome, USDC and market, newest first', () => {
    const items = activityItems(
      [trade({ signature: 'old', block_time: NOW - 600 }), trade({ market: 'MarketPdaB', market_id: null, outcome: 3, kind: 'sell', usdc: '1250000', signature: 'new', block_time: NOW })],
      MARKETS,
      [],
    )
    expect(items.map((i) => [i.title, i.detail])).toEqual([
      ['Which film will be No. 1 at the box office?', 'Sold Hexed · 1.25 USDC'],
      ['Will the Senate pass full-year fiscal 2027 funding?', 'Bought No · 4.70 USDC'],
    ])
    // A trade with no market id is matched by its PDA; each opens its market.
    expect(items.map((i) => i.marketId)).toEqual(['4261845406805031778', '7060815467330854122'])
    expect(items[0]!.time).toBe(NOW * 1000)
  })

  it('shows a turbo bet of this browser in USDC (never NEAR), linking to its round', () => {
    const [item] = activityItems([], MARKETS, [
      { id: 'b1', marketId: 'RoundPda1', amount: 1_000_000n, outcome: 'up', placedAt: NOW * 1000, marketQuestion: 'Solana Up or Down' },
    ])
    expect(item).toMatchObject({ title: 'Your turbo bet · Solana Up or Down', detail: '1.00 USDC on ↑ UP', href: '/verify/turbo/RoundPda1' })
    expect(`${item!.title} ${item!.detail}`).not.toMatch(/NEAR/)
  })

  it('gives each row the picture its market card shows: the creator\'s image, a matched logo, the category\'s; a turbo bet its coin', () => {
    const items = activityItems(
      [
        trade({ signature: 'a', block_time: NOW }),
        trade({ market: 'MarketPdaB', market_id: null, signature: 'b', block_time: NOW - 1 }),
        trade({ market: 'MarketPdaC', market_id: null, signature: 'c', block_time: NOW - 2 }),
      ],
      [
        { ...MARKETS[0]!, category: 1, thumbnailUrl: 'https://example.org/senate.jpg' },
        { ...MARKETS[1]!, category: 4 },
        { id: '1', address: 'MarketPdaC', question: 'Will Bitcoin close above $100,000 on 31 December 2026?', category: 3 },
      ],
      [{ id: 't', marketId: 'RoundPda1', amount: 1_000_000n, outcome: 'down', placedAt: (NOW - 3) * 1000, marketQuestion: 'Ethereum Up or Down' }],
    )
    expect(items.map((i) => i.thumb)).toEqual([
      { url: 'https://example.org/senate.jpg', category: 1 },
      { url: expect.stringContaining('images.unsplash.com'), category: 4 },
      { url: 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png', category: 3 },
      { url: 'https://assets.coingecko.com/coins/images/279/small/ethereum.png', category: 3 },
    ])
  })

  it('leaves out trades on markets the list does not show, and non-turbo bets; keeps the newest five', () => {
    const many = Array.from({ length: 8 }, (_, i) => trade({ signature: `s${i}`, block_time: NOW - i }))
    const items = activityItems([...many, trade({ market: 'Hidden', market_id: '999', signature: 'h' })], MARKETS, [
      { id: 'yes', marketId: 'x', amount: 1n, outcome: 'yes', placedAt: NOW * 1000 + 5 },
    ])
    expect(items).toHaveLength(5)
    expect(items.every((i) => i.marketId === '7060815467330854122')).toBe(true)
  })

  it('says how long ago in a few characters', () => {
    const now = NOW * 1000
    expect([shortAgo(now - 5_000, now), shortAgo(now - 12 * 60_000, now), shortAgo(now - 4 * 3_600_000, now), shortAgo(now - 2 * 86_400_000, now)]).toEqual(['now', '12m', '4h', '2d'])
  })

  it('formats micro-USDC with two decimals', () => {
    expect(activityUsdc('985050')).toBe('0.99 USDC')
    expect(activityUsdc(25_050_000n)).toBe('25.05 USDC')
  })
})
