import * as Toggle from '@radix-ui/react-toggle-group'
import { Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Page, PageHeader } from '@/components/AppShell'
import { MarketCard, MarketCardSkeleton } from '@/components/MarketCard'
import { marketStatus } from '@/components/market-bits'
import { Button, EmptyState, Notice, VisibilityTag } from '@/components/primitives'
import { useMarkets } from '@/data/hooks'
import { OPEN_LABEL, openForPrivateBuy } from '@/data/listing'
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
  // The list (hundreds of markets) is fetched after the header has painted.
  const { data, isLoading, error, refetch, isFetching } = useMarkets({ afterFirstPaint: true })
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const filter = (params.get('filter') as Filter) || 'live'
  const sort = (params.get('sort') as Sort) || 'ending'
  // F-05: on by default. Only listed markets (curated, or external ones Veiled vetted) accept private buys.
  const onlyOpen = params.get('private') !== 'all'
  const [shown, setShown] = useState(PAGE)
  useEffect(() => setShown(PAGE), [q, filter, sort, onlyOpen])
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    setParams(next, { replace: true })
  }

  const list = useMemo(() => {
    const now = Date.now() / 1000
    const term = q.trim().toLowerCase()
    return (data ?? [])
      .filter((m) => !onlyOpen || openForPrivateBuy(m))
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
  }, [data, q, filter, sort, onlyOpen])

  const counts = useMemo(() => {
    const now = Date.now() / 1000
    const base = (data ?? []).filter((m) => !onlyOpen || openForPrivateBuy(m))
    return Object.fromEntries(FILTERS.map((f) => [f.v, base.filter((m) => matches(m, f.v, now)).length]))
  }, [data, onlyOpen])
  const hidden = useMemo(() => {
    const now = Date.now() / 1000
    return onlyOpen ? (data ?? []).filter((m) => !openForPrivateBuy(m) && matches(m, filter, now)).length : 0
  }, [data, onlyOpen, filter])
  const toggleOpen = () => set('private', onlyOpen ? 'all' : 'open')

  return (
    <Page>
      <PageHeader overline="pm-AMM binary markets" title="Markets" actions={<VisibilityTag kind="public" />}>
        Every pm-AMM market on the cluster, priced by the public curve. Markets open for private trading take private
        buys: the pool holds the position, you keep it. An external market opens once Veiled has vetted its resolver,
        liquidity and expiry, because its creator resolves it.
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
        <button
          type="button"
          role="switch"
          aria-checked={onlyOpen}
          onClick={toggleOpen}
          className="flex h-11 items-center gap-2.5 whitespace-nowrap rounded-ctl border border-line px-3 text-body-sm text-text hover:border-line-strong hover:text-ivory"
        >
          <span aria-hidden className={`relative h-5 w-9 rounded-full transition-colors ${onlyOpen ? 'bg-lamp' : 'bg-ink-3'}`}>
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-ink-0 transition-[left] ${onlyOpen ? 'left-[1.125rem]' : 'left-0.5'}`} />
          </span>
          {OPEN_LABEL}
        </button>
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
          title={q ? `No market matches “${q}”.` : onlyOpen ? 'No market open for private trading in this view.' : 'No markets in this view.'}
          body={
            q
              ? 'Try fewer words, or paste a market address.'
              : onlyOpen && hidden > 0
                ? `${hidden} public ${hidden === 1 ? 'market is' : 'markets are'} here, not yet open for private trading.`
                : 'Try another filter.'
          }
          action={
            onlyOpen && hidden > 0 && !q ? (
              <Button size="sm" onClick={toggleOpen}>
                Show public markets too
              </Button>
            ) : (
              <Button size="sm" onClick={() => { setQ(''); set('filter', 'all') }}>
                Show all markets
              </Button>
            )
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
              {hidden > 0 && (
                <>
                  {' · '}
                  <button type="button" className="text-lamp hover:underline" onClick={toggleOpen}>
                    {hidden} public {hidden === 1 ? 'market' : 'markets'} not yet open for private trading
                  </button>
                </>
              )}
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
