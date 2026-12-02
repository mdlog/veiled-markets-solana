// Small market readouts shared by the pm-AMM pages: status, countdown, prices, the curated badge.
//
// NEAR-origin: web/src/components/market-bits.tsx, with this app's format helpers.
import { useEffect, useState } from 'react';
import type { Market } from '@/lib/solana/types';
import { formatCents, formatDate, sideLabel, type Side } from '@/lib/solana/format';
import { cn } from '@/lib/solana/cn';

export function marketStatus(m: Market, nowSec = Date.now() / 1000): 'live' | 'closing' | 'expired' | 'resolved' {
  if (m.resolved) return 'resolved';
  if (m.endTs <= nowSec) return 'expired';
  // The last hour is "closing": pm-AMM still trades, the countdown turns urgent.
  return m.endTs - nowSec < 3600 ? 'closing' : 'live';
}

export function StatusBadge({ market, className }: { market: Market; className?: string }) {
  const s = marketStatus(market);
  const tone = s === 'resolved' ? 'text-muted border-line-strong' : s === 'expired' ? 'text-no border-no/40' : s === 'closing' ? 'text-warn border-warn/40' : 'text-yes border-yes/40';
  const label = s === 'resolved' ? (market.winningSide === 1 ? 'Resolved YES' : market.winningSide === 2 ? 'Resolved NO' : 'Resolved') : s === 'expired' ? 'Ended' : s === 'closing' ? 'Closing' : 'Live';
  return <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border px-1.5 py-1 font-mono text-tag uppercase', tone, className)}>
    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
    {label}
  </span>;
}

export function CuratedBadge() {
  return <span className="rounded-stamp border border-lamp/40 px-1.5 py-1 font-mono text-tag uppercase text-lamp" title="A market Veiled created and manages">Curated by Veiled</span>;
}

/** Seconds left, ticking once a second. */
export function Countdown({ endTs, className }: { endTs: number; className?: string }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, endTs - now);
  const d = Math.floor(left / 86400);
  const h = Math.floor((left % 86400) / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const text = left === 0 ? 'Ended' : d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
  return (
    <span className={cn('font-mono tabular', className)} title={formatDate(endTs)}>
      {text}
    </span>
  );
}

export function ProbabilityBar({ price, className }: { price: number; className?: string }) {
  const pct = Math.min(100, Math.max(0, price * 100));
  return (
    <div className={cn('h-2 w-full overflow-hidden rounded-full bg-no/25', className)} role="img" aria-label={`YES ${formatCents(price)}, NO ${formatCents(1 - price)}`}>
      <div className="h-full rounded-full bg-yes" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SideText({ side, className }: { side: Side; className?: string }) {
  return <span className={cn('font-mono text-tag uppercase', side === 'yes' ? 'text-yes' : 'text-no', className)}>{sideLabel(side)}</span>;
}

export function PricePair({ price, className }: { price: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-baseline gap-3', className)}>
      <span className="text-yes">YES {formatCents(price)}</span>
      <span className="text-no">NO {formatCents(1 - price)}</span>
    </span>
  );
}
