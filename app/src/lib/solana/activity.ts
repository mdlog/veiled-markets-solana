// The dashboard's Recent Activity: the newest public trades on venue markets (GET /v1/venue/activity: relayed, so
// no row names a wallet), and this browser's own turbo bets. Every amount is USDC, the venue's collateral.
import type { VenueRecentTrade } from '@veiled/sdk/api/types'
import { getMarketThumbnail } from '@/lib/market-thumbnails'
import { createApi } from './api'
import { isMockData } from './mode'
import { cachedView } from './rpc'

const api = createApi()

export interface ActivityItem {
  id: string
  /** The first line: the market's question, or the turbo round's name. */
  title: string
  /** The second line: what happened ("Bought No · 4.70 USDC"). */
  detail: string
  /** Unix ms; 0 when the chain gave no time. */
  time: number
  /** The market it opens (a listed market's decimal id). */
  marketId?: string
  /** Where it links instead (a turbo round's verify page). */
  href?: string
  /**
   * The row's picture, as the market cards show it (lib/market-thumbnails: the creator's image, else a logo or photo
   * matched from the question, else the category's); `category` gives the image an <img> falls back to.
   */
  thumb: { url: string; category: number }
}

/** Turbo rounds are crypto markets (category 3): a round's coin logo comes from its question ("Solana Up or Down"). */
const CRYPTO = 3

/** The newest public venue trades (an older API without the route, or demo data: none). */
export function readVenueActivity(limit = 20): Promise<VenueRecentTrade[]> {
  if (isMockData()) return Promise.resolve([])
  return cachedView(`venue:activity:${limit}`, 10_000, async () => {
    try {
      return (await api.venueActivity({ limit })).trades
    } catch {
      return []
    }
  })
}

/** The fields of a listed market the feed names it by. */
export interface ActivityMarket {
  id: string
  address?: string
  question: string
  outcomeLabels?: string[]
  category?: number
  /** The creator's image, when the market has one. */
  thumbnailUrl?: string
}

/** A turbo bet as the bets store keeps it in this browser. */
export interface ActivityTurboBet {
  id: string
  /** The round PDA. */
  marketId: string
  /** Micro-USDC. */
  amount: bigint
  outcome: string
  placedAt: number
  /** "Solana Up or Down", as the turbo panel records it. */
  marketQuestion?: string
  type?: 'buy' | 'sell'
}

/** Micro-USDC as "4.70 USDC". */
export const activityUsdc = (micro: string | bigint) => `${(Number(micro) / 1e6).toFixed(2)} USDC`

/** "now", "12m", "4h", "2d": how long ago, short enough for the feed's narrow column. */
export function shortAgo(ms: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round((nowMs - ms) / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

/**
 * The feed, newest first, at most `limit` items: each public trade on a listed market (its question, then "Bought No
 * · 4.70 USDC"; a trade on a market the list does not show is left out), and each of this browser's turbo bets
 * ("Your turbo bet · Solana Up or Down", then "1.00 USDC on ↑ UP", linking to its round).
 */
export function activityItems(
  trades: readonly VenueRecentTrade[],
  markets: readonly ActivityMarket[],
  turboBets: readonly ActivityTurboBet[],
  limit = 5,
): ActivityItem[] {
  const items: ActivityItem[] = []
  for (const t of trades) {
    const m = markets.find((x) => (t.market_id !== null && x.id === t.market_id) || (!!x.address && x.address === t.market))
    if (!m) continue
    const label = m.outcomeLabels?.[t.outcome - 1] ?? `Outcome ${t.outcome}`
    items.push({
      id: `trade-${t.signature}-${t.slot}-${t.outcome}-${t.kind}`,
      title: m.question,
      detail: `${t.kind === 'sell' ? 'Sold' : 'Bought'} ${label} · ${activityUsdc(t.usdc)}`,
      time: (t.block_time ?? 0) * 1000,
      marketId: m.id,
      thumb: { url: getMarketThumbnail(m.question, m.category ?? 0, m.thumbnailUrl), category: m.category ?? 0 },
    })
  }
  for (const b of turboBets) {
    if ((b.outcome !== 'up' && b.outcome !== 'down') || b.type === 'sell') continue
    const name = b.marketQuestion?.match(/^(.+?)\s+Up or Down/)?.[1] ?? 'Turbo'
    items.push({
      id: `turbo-${b.id}`,
      title: `Your turbo bet · ${name} Up or Down`,
      detail: `${activityUsdc(b.amount)} on ${b.outcome === 'up' ? '↑ UP' : '↓ DOWN'}`,
      time: b.placedAt,
      href: `/verify/turbo/${b.marketId}`,
      thumb: { url: getMarketThumbnail(b.marketQuestion ?? name, CRYPTO), category: CRYPTO },
    })
  }
  return items.sort((a, b) => b.time - a.time).slice(0, limit)
}
