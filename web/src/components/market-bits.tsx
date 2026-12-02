import { BadgeCheck } from 'lucide-react'
import type { Market, MarketStatus } from '@/data/types'
import { useNow } from '@/hooks/useNow'
import { countdown, formatCents, type Side } from '@/lib/format'
import { cn } from '@/lib/cn'

export function marketStatus(m: Market, now = Date.now() / 1000): MarketStatus {
  if (m.resolved) return 'resolved'
  if (m.endTs <= now) return 'expired'
  if (m.endTs - now < 86_400) return 'closing'
  return 'live'
}

const STATUS: Record<MarketStatus, { label: string; cls: string }> = {
  live: { label: 'Live', cls: 'text-yes border-yes/35' },
  closing: { label: 'Closing', cls: 'text-warn border-warn/40' },
  expired: { label: 'Awaiting resolution', cls: 'text-muted border-line-strong' },
  resolved: { label: 'Resolved', cls: 'text-day border-day/35' },
}

export function StatusBadge({ market, className }: { market: Market; className?: string }) {
  const now = useNow()
  const s = marketStatus(market, now)
  const { label, cls } = STATUS[s]
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border px-1.5 py-1 font-mono text-tag uppercase', cls, className)}>
      {s === 'live' && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-yes" />}
      {s === 'resolved' ? `${label} ${market.winningSide === 1 ? 'YES' : 'NO'}` : label}
    </span>
  )
}

export function CuratedBadge({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 font-mono text-tag uppercase text-ivory', className)} title="Curated by Veiled: written resolution source, reviewed creator">
      <BadgeCheck aria-hidden className="h-3.5 w-3.5 text-lamp" strokeWidth={1.75} />
      Curated
    </span>
  )
}

export function SideText({ side, className }: { side: Side; className?: string }) {
  return <span className={cn('font-semibold', side === 'yes' ? 'text-yes' : 'text-no', className)}>{side === 'yes' ? 'YES' : 'NO'}</span>
}

export function Countdown({ endTs, className }: { endTs: number; className?: string }) {
  const now = useNow()
  const text = countdown(endTs, now)
  return (
    <span className={cn('font-mono tabular', className)}>
      <time dateTime={new Date(endTs * 1000).toISOString()}>{text === 'ended' ? 'Ended' : `${text} left`}</time>
    </span>
  )
}

/** YES / NO price pair; NO = 1 − YES. */
export function PricePair({ price, className }: { price: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-baseline gap-3 font-mono tabular', className)}>
      <span>
        <span className="text-yes">YES</span> <span className="text-ivory">{formatCents(price)}</span>
      </span>
      <span>
        <span className="text-no">NO</span> <span className="text-ivory">{formatCents(1 - price)}</span>
      </span>
    </span>
  )
}

/** Horizontal YES share of probability. */
export function ProbabilityBar({ price, className }: { price: number; className?: string }) {
  return (
    <span aria-hidden className={cn('flex h-1.5 w-full overflow-hidden rounded-full bg-no/30', className)}>
      <span className="h-full bg-yes" style={{ width: `${Math.max(0, Math.min(1, price)) * 100}%` }} />
    </span>
  )
}
