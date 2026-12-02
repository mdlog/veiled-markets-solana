import { Link } from 'react-router-dom'
import type { Market } from '@/data/types'
import { formatUsdc } from '@/lib/format'
import { Countdown, CuratedBadge, PricePair, ProbabilityBar, StatusBadge } from './market-bits'
import { Skeleton } from './primitives'

export function MarketCard({ market }: { market: Market }) {
  return (
    <li className="group relative flex flex-col rounded-panel border border-line bg-ink-1 p-5 transition-colors hover:border-line-strong hover:bg-ink-2/60">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <StatusBadge market={market} />
        {market.curated && <CuratedBadge />}
        {market.tradable === false && !market.resolved && (
          <span className="font-mono text-tag uppercase text-faint" title="Its collateral is not the pool's USDC">Public only</span>
        )}
      </div>
      <h2 className="mb-4 text-heading text-ivory">
        <Link to={`/markets/${market.address}`} className="after:absolute after:inset-0 after:rounded-panel focus-visible:outline-none group-focus-within:underline">
          {market.name}
        </Link>
      </h2>
      <div className="mt-auto space-y-3">
        <PricePair price={market.price} className="text-body-sm" />
        <ProbabilityBar price={market.price} />
        <dl className="grid grid-cols-3 gap-2 text-caption">
          <div>
            <dt className="text-muted">Liquidity</dt>
            <dd className="font-mono tabular text-text">{formatUsdc(market.liquidity, { compact: true, unit: false })}</dd>
          </div>
          <div>
            <dt className="text-muted">24h vol</dt>
            <dd className="font-mono tabular text-text">{market.volume24h !== undefined ? formatUsdc(market.volume24h, { compact: true, unit: false }) : 'n/a'}</dd>
          </div>
          <div>
            <dt className="text-muted">Ends</dt>
            <dd className="text-text">
              <Countdown endTs={market.endTs} />
            </dd>
          </div>
        </dl>
      </div>
    </li>
  )
}

export function MarketCardSkeleton() {
  return (
    <li aria-hidden className="rounded-panel border border-line bg-ink-1 p-5">
      <Skeleton className="mb-4 h-5 w-24" />
      <Skeleton className="mb-2 h-5 w-full" />
      <Skeleton className="mb-6 h-5 w-2/3" />
      <Skeleton className="mb-3 h-4 w-40" />
      <Skeleton className="h-1.5 w-full" />
    </li>
  )
}
