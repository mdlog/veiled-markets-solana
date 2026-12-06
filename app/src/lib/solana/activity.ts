// The dashboard's Recent Activity: the newest public trades on venue markets (GET /v1/venue/activity: relayed, so
// no row names a wallet), and this browser's own turbo bets. Every amount is USDC, the venue's collateral.
import type { VenueRecentTrade } from '@veiled/sdk/api/types'
import { createApi } from './api'
import { isMockData } from './mode'
import { cachedView } from './rpc'

const api = createApi()

export interface ActivityItem {
  id: string
  message: string
  /** Unix ms; 0 when the chain gave no time. */
  time: number
  /** The market it opens (a listed market's decimal id). */
  marketId?: string
  /** Where it links instead (a turbo round's verify page). */
  href?: string
}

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

/**
 * The feed, newest first, at most `limit` items: each public trade on a listed market ("Bought No · 4.70 USDC ·
 * <question>"; a trade on a market the list does not show is left out), and each of this browser's turbo bets
 * ("Your bet · 1.00 USDC on Solana ↑ UP", linking to its round).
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
      message: `${t.kind === 'sell' ? 'Sold' : 'Bought'} ${label} · ${activityUsdc(t.usdc)} · ${m.question}`,
      time: (t.block_time ?? 0) * 1000,
      marketId: m.id,
    })
  }
  for (const b of turboBets) {
    if ((b.outcome !== 'up' && b.outcome !== 'down') || b.type === 'sell') continue
    const name = b.marketQuestion?.match(/^(.+?)\s+Up or Down/)?.[1] ?? 'Turbo'
    items.push({
      id: `turbo-${b.id}`,
      message: `Your bet · ${activityUsdc(b.amount)} on ${name} ${b.outcome === 'up' ? '↑ UP' : '↓ DOWN'}`,
      time: b.placedAt,
      href: `/verify/turbo/${b.marketId}`,
    })
  }
  return items.sort((a, b) => b.time - a.time).slice(0, limit)
}
