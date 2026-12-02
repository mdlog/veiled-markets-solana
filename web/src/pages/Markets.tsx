import * as Toggle from '@radix-ui/react-toggle-group'
import { Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Page, PageHeader } from '@/components/AppShell'
import { MarketCard, MarketCardSkeleton } from '@/components/MarketCard'
import { marketStatus } from '@/components/market-bits'
import { Button, EmptyState, Notice, VisibilityTag } from '@/components/primitives'
import { useMarkets } from '@/data/hooks'
import type { Market } from '@/data/types'
import { explainError } from '@/lib/errors'

type Filter = 'live' | 'curated' | 'ended' | 'all'
type Sort = 'ending' | 'liquidity' | 'volume'

/** Cards per page: the live devnet index has hundreds of markets. */
const PAGE = 24

const FILTERS: { v: Filter; label: string }[] = [
  { v: 'live', label: 'Live' },
  { v: 'curated', label: 'Curated' },
  { v: 'ended', label: 'Ended' },
  { v: 'all', label: 'All' },
]

function matches(m: Market, f: Filter, now: number) {
  const s = marketStatus(m, now)
  if (f === 'live') return s === 'live' || s === 'closing'
  if (f === 'curated') return m.curated
  if (f === 'ended') return s === 'expired' || s === 'resolved'
  return true
}

export default function Markets() {
  const { data, isLoading, error, refetch, isFetching } = useMarkets()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const filter = (params.get('filter') as Filter) || 'live'
  const sort = (params.get('sort') as Sort) || 'ending'
  const [shown, setShown] = useState(PAGE)
  useEffect(() => setShown(PAGE), [q, filter, sort])
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    setParams(next, { replace: true })
  }

  const list = useMemo(() => {
    const now = Date.now() / 1000
    const term = q.trim().toLowerCase()
    return (data ?? [])
      .filter((m) => matches(m, filter, now))
      .filter((m) => !term || m.name.toLowerCase().includes(term) || m.address === q.trim())
      .sort((a, b) =>
        sort === 'liquidity'
          ? b.liquidity - a.liquidity
          : sort === 'volume'
            ? (b.volume24h ?? 0) - (a.volume24h ?? 0)
            : filter === 'ended'
              ? b.endTs - a.endTs
              : a.endTs - b.endTs,
      )
  }, [data, q, filter, sort])

  const counts = useMemo(() => {
    const now = Date.now() / 1000
    return Object.fromEntries(FILTERS.map((f) => [f.v, (data ?? []).filter((m) => matches(m, f.v, now)).length]))
  }, [data])

  return (
    <Page>
      <PageHeader overline="pm-AMM binary markets" title="Markets" actions={<VisibilityTag kind="public" />}>
        Every pm-AMM market on the cluster, priced by the public curve. Trade any of them privately: the pool takes the
        position, you keep it.
      </PageHeader>

      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <label htmlFor="market-search" className="sr-only">Search markets</label>
          <input
            id="market-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by question or market address"
            className="h-11 w-full rounded-ctl border border-line-strong bg-ink-1 pl-9 pr-3 text-body-sm text-ivory placeholder:text-faint focus:border-day/50 focus:outline-none"
          />
        </div>
        <Toggle.Root type="single" value={filter} onValueChange={(v) => v && set('filter', v)} aria-label="Filter markets" className="flex gap-1 overflow-x-auto rounded-ctl border border-line p-1">
          {FILTERS.map((f) => (
            <Toggle.Item key={f.v} value={f.v} className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-ctl px-3 text-body-sm text-muted hover:text-ivory data-[state=on]:bg-white/[0.07] data-[state=on]:text-ivory">
              {f.label}
              {data && <span className="font-mono text-caption text-faint">{counts[f.v]}</span>}
            </Toggle.Item>
          ))}
        </Toggle.Root>
        <label className="flex items-center gap-2 text-body-sm text-muted">
          <span>Sort</span>
          <select value={sort} onChange={(e) => set('sort', e.target.value)} className="h-11 rounded-ctl border border-line-strong bg-ink-1 px-3 text-body-sm text-ivory focus:border-day/50 focus:outline-none">
            <option value="ending">{filter === 'ended' ? 'Recently ended' : 'Ending soon'}</option>
            <option value="liquidity">Liquidity</option>
            <option value="volume">24h volume</option>
          </select>
        </label>
      </div>

      {error ? (
        <Notice
          tone="error"
          title={explainError(error).title}
          action={
            <Button size="sm" onClick={() => void refetch()} disabled={isFetching}>
              Retry
            </Button>
          }
        >
          {explainError(error).next}
        </Notice>
      ) : isLoading ? (
        <ul aria-busy aria-label="Loading markets" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <MarketCardSkeleton key={i} />
          ))}
        </ul>
      ) : list.length === 0 ? (
        <EmptyState
          title={q ? `No market matches “${q}”.` : 'No markets in this view.'}
          body={q ? 'Try fewer words, or paste a market address.' : 'Try another filter.'}
          action={
            <Button size="sm" onClick={() => { setQ(''); set('filter', 'all') }}>
              Show all markets
            </Button>
          }
        />
      ) : (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Markets">
            {list.slice(0, shown).map((m) => (
              <MarketCard key={m.address} market={m} />
            ))}
          </ul>
          <div className="mt-8 flex flex-col items-center gap-3">
            <p className="text-caption text-muted" aria-live="polite">
              Showing {Math.min(shown, list.length)} of {list.length}
            </p>
            {shown < list.length && (
              <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)}>
                Show {Math.min(PAGE, list.length - shown)} more
              </Button>
            )}
          </div>
        </>
      )}
    </Page>
  )
}
