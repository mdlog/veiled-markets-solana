// The Market Info card's moments (MarketDetail): when the market was created, when trading closes or closed, and, for
// a venue market, the last moment it can be resolved (veiled_venue: votes are accepted until resolution_deadline, and a
// market with no counted vote then is cancelled).
import { MARKET_STATUS } from './aleo-client-types'
import { SECONDS_PER_TICK } from './solana/config'
import { deadlineMs, formatDeadline } from './solana/market-time'

export const RESOLVE_BY_NOTE =
  'Votes are accepted until then. A market with no counted vote by that time is cancelled, and every position is refunded.'

export interface TimeRow {
  label: string
  value: string
  title?: string
  testId: string
}

export interface MarketTimes {
  deadline: bigint
  resolutionDeadline: bigint
  status: number
  /** Unix seconds the market was created (Market.startTs). */
  startTs?: number
  venue?: boolean
}

export function marketTimeRows(m: MarketTimes, nowSec: number, timeZone?: string): { created: string | null; rows: TimeRow[] } {
  const created = m.startTs ? formatDeadline(m.startTs / SECONDS_PER_TICK, timeZone) : null
  const closed = nowSec * 1000 >= deadlineMs(m.deadline)
  const rows: TimeRow[] = [
    { label: closed ? 'Trading closed' : 'Trading closes', value: formatDeadline(m.deadline, timeZone), testId: 'market-trading-close' },
  ]
  const settled = m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.CANCELLED
  if (m.venue && m.resolutionDeadline > m.deadline && !settled) {
    rows.push({ label: 'Resolve by', value: formatDeadline(m.resolutionDeadline, timeZone), title: RESOLVE_BY_NOTE, testId: 'market-resolve-by' })
  }
  return { created, rows }
}
