// Portfolio: the private account, read from this wallet's notes, in one place.
//
//   summary   what the portfolio is worth, the private cash (Deposit, Withdraw) and what can be claimed
//   tabs      Positions (every position, one action a row), Claimable (the rows owed something), History, Privacy
//   ?type=    Positions and Claimable filter by type of position (markets, liquidity, turbo, launches, evidence,
//             parlays: lib/solana/position-type), a chip per type held; the other rows are hidden, never unmounted,
//             so each still reports its claim. History filters by the same types and Cash (deposits and withdrawals:
//             lib/solana/history-type). One value for every tab: a type stays picked on the tab you switch to while its
//             list has some, else that tab shows All (and the type's empty state); Positions reads cash as All
//
// The claimable rows are also published, in memory, to the header's notifications (lib/solana/portfolio-claims): each
// row reads its own round, launch or item, where the bell reads whole lists only, so a claim found here is listed
// there too.
//
// NEAR-origin: the NEAR app's MyBets page. Redesigned on 3 Dec 2026 at the user's request: the NEAR page's four stat
// cards, performance chart and five bet-record tabs (Open Positions, Unredeemed, Resolved, History, Watchlist) read
// records kept in browser storage, beside a second list read from the notes, so a claim showed up twice. Now there is
// one list, read from the notes, and each claim happens in its row (components/solana/PrivateAccount.tsx). The
// watchlist stays on the dashboard; parlay tickets are listed here and claimed in My Parlays.
import { RefreshCw } from 'lucide-react'
import { PAGE_CONTAINER } from '@/lib/layout'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useWalletStore } from '@/lib/store'
import { DashboardHeader } from '@/components/DashboardHeader'
import { Footer } from '@/components/Footer'
import { PrivateBalancePanel, type PortfolioTotals } from '@/components/PrivateBalancePanel'
import {
  Disclosure, History, isClaimable, PositionsTable, positionKey, PublicFootprint, useVenueNames, type RowReport,
} from '@/components/solana/PrivateAccount'
import { HistoryTypeEmpty, HistoryTypeFilter, PositionTypeEmpty, PositionTypeFilter } from '@/components/solana/PositionTypeFilter'
import { cn } from '@/lib/utils'
import { FEATURES } from '@/lib/solana/config'
import { useMarkets } from '@/lib/solana/market-hooks'
import { claimSig, usePortfolioClaims } from '@/lib/solana/portfolio-claims'
import { countPositionTypes, readPositionType, selectedFilter } from '@/lib/solana/position-type'
import {
  countHistoryTypes, filterHistory, readHistoryType, selectedHistoryFilter, withTypeParam, type HistoryFilter,
} from '@/lib/solana/history-type'
import type { HistoryEntry } from '@/lib/solana/engine'
import type { Market } from '@/lib/solana/types'
import type { VenueName } from '@/lib/solana/position-names'
import { FILTER_NAV, isFilterNav } from '@/lib/nav-state'
import { useVault } from '@/lib/solana/vault'

type Tab = 'positions' | 'claimable' | 'history' | 'privacy'

/** How often the venue markets are read again, so a row sees its market resolve without a reload. */
const VENUE_POLL_MS = 30_000

export function MyBets() {
  const { wallet } = useWalletStore()
  const vault = useVault()
  const { markets } = useMarkets()
  const byId = useMemo(() => new Map((markets ?? []).map((m) => [m.marketId, m])), [markets])
  const [venueTick, setVenueTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => !document.hidden && setVenueTick((x) => x + 1), VENUE_POLL_MS)
    return () => clearInterval(t)
  }, [])
  const venues = useVenueNames(venueTick)
  const { pathname, search, hash, key: visit, state: navState } = useLocation()
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>(() => (hash === '#claimable' ? 'claimable' : 'positions'))
  // /portfolio#claimable (the header's notifications link there) opens the Claimable tab, also from this page. A
  // change of the type filter keeps the hash, and is not a visit: it leaves the tab as it is.
  useEffect(() => {
    if (hash === '#claimable' && !isFilterNav(navState)) setTab('claimable')
  }, [hash, visit]) // eslint-disable-line react-hooks/exhaustive-deps
  const [refreshing, setRefreshing] = useState(false)

  // Each row reports its state, value and claim; the summary and the Claimable tab add them up.
  const [reports, setReports] = useState<ReadonlyMap<string, RowReport>>(new Map())
  const report = useCallback((key: string, r: RowReport) => {
    setReports((prev) => {
      const o = prev.get(key)
      if (o && o.state === r.state && o.value === r.value && o.claim === r.claim && claimSig(o.notice) === claimSig(r.notice)) return prev
      return new Map(prev).set(key, r)
    })
  }, [])

  const snap = vault.snapshot
  const unlocked = vault.status === 'ready' && !!snap
  const positions = useMemo(() => snap?.positions ?? [], [snap])
  const totals = useMemo<PortfolioTotals>(() => {
    let value = 0
    let claimCount = 0
    let claimAmount = 0
    for (const p of positions) {
      const r = reports.get(positionKey(p))
      if (!r) continue
      if (r.value !== null) value += r.value
      if (isClaimable(r.state)) {
        claimCount++
        claimAmount += r.claim ?? 0
      }
    }
    return { positions: value, claimCount, claimAmount }
  }, [positions, reports])

  // The type filter (?type=), over the list the tab shows: every position, or the claimable ones. Its chips count
  // that list; a type it has none of (unknown, or its last position went) shows All, with that type's empty state.
  const claimable = useMemo(() => positions.filter((p) => isClaimable(reports.get(positionKey(p))?.state ?? 'unknown')), [positions, reports])
  const listView = tab === 'claimable' ? 'claimable' : 'all'
  const listed = listView === 'claimable' ? claimable : positions
  const typeCounts = useMemo(() => countPositionTypes(listed), [listed])
  const typeParam = useMemo(() => new URLSearchParams(search).get('type'), [search])
  const filter = selectedFilter(typeParam, typeCounts)
  const wanted = readPositionType(typeParam)
  const missingType = wanted && filter === 'all' ? wanted : null
  // In the URL, so a link or Back keeps it; replaced, not pushed, so Back leaves the page instead of undoing a chip.
  // History's chips write the same value (with Cash, which Positions reads as All).
  const pickFilter = (f: HistoryFilter) => {
    const next = withTypeParam(search, f)
    if (next !== search) navigate({ pathname, search: next, hash }, { replace: true, state: FILTER_NAV })
  }

  // What the rows found owed, for the header's notifications: one entry per position (a row not read yet keeps what it
  // published before, a claimed one drops out). The vault clears it on lock, disconnect and wallet change.
  const publishClaims = usePortfolioClaims((s) => s.publish)
  const owner = vault.wallet
  useEffect(() => {
    if (!unlocked || !owner) return
    publishClaims(owner, positions.map((p) => {
      const key = positionKey(p)
      const r = reports.get(key)
      return { key, state: r?.state ?? 'unknown', claim: r?.notice ?? null }
    }))
  }, [unlocked, owner, positions, reports, publishClaims])

  const refresh = async () => {
    setRefreshing(true)
    setVenueTick((x) => x + 1)
    try {
      await vault.refresh()
    } finally {
      setRefreshing(false)
    }
  }

  if (!wallet.connected) {
    return null
  }

  const multiTree = (snap?.trees.length ?? 0) > 1
  const TABS: { key: Tab; label: string; count?: number }[] = [
    { key: 'positions', label: 'Positions', count: positions.length },
    { key: 'claimable', label: 'Claimable', count: totals.claimCount },
    { key: 'history', label: 'History' },
    { key: 'privacy', label: 'Privacy' },
  ]
  const showTable = tab === 'positions' || tab === 'claimable'

  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />

      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <div className={`${PAGE_CONTAINER} py-8`} data-testid="page-body">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-[2rem] leading-[1.15] tracking-tight text-white mb-1">Portfolio</h1>
              <p className="text-surface-400 text-sm">Private by default: these positions live in notes only this wallet can read.</p>
            </div>
            <div className="flex items-center gap-2">
              {FEATURES.parlays && (
                <Link
                  to="/my-parlays"
                  className="rounded-lg border border-white/10 px-3 py-2 text-sm text-surface-300 transition-colors hover:border-white/20 hover:text-white"
                >
                  My Parlays
                </Link>
              )}
              {unlocked && (
                <button
                  onClick={() => void refresh()}
                  disabled={refreshing}
                  aria-label="Refresh"
                  title="Refresh"
                  className="rounded-lg border border-white/10 p-2 text-surface-400 transition-colors hover:border-white/20 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw aria-hidden className={cn('h-4 w-4', refreshing && 'animate-spin')} />
                </button>
              )}
            </div>
          </div>

          <PrivateBalancePanel className="mb-10" totals={totals} onReviewClaims={() => setTab('claimable')} />

          {unlocked && (
            <>
              <span id="claimable" aria-hidden className="block scroll-mt-24" />
              <div role="tablist" aria-label="Portfolio" className="mb-4 flex gap-6 overflow-x-auto border-b border-white/[0.06]">
                {TABS.map((t) => (
                  <button
                    key={t.key}
                    role="tab"
                    id={`portfolio-tab-${t.key}`}
                    aria-selected={tab === t.key}
                    aria-controls="portfolio-panel"
                    onClick={() => setTab(t.key)}
                    className={cn(
                      '-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 pb-3 text-sm transition-colors focus-visible:outline-none focus-visible:text-white',
                      tab === t.key ? 'border-brand-400 text-white' : 'border-transparent text-surface-400 hover:text-surface-200',
                    )}
                  >
                    {t.label}
                    {t.count !== undefined && t.count > 0 && (
                      <span className={cn('rounded-full px-1.5 py-0.5 text-2xs tabular-nums', t.key === 'claimable' ? 'bg-yes-500/15 text-yes-400' : 'bg-white/[0.06] text-surface-300')}>
                        {t.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <div id="portfolio-panel" role="tabpanel" aria-labelledby={`portfolio-tab-${tab}`}>
                {/* The table stays mounted on every tab: its rows keep reading their markets, and a claim in flight
                    keeps its progress when the tab changes. */}
                <section aria-label="Private positions" hidden={!showTable} className="glass-card px-6 py-2">
                  {tab === 'claimable' && totals.claimCount === 0 ? (
                    <Empty title="Nothing to claim">
                      When a market you hold settles in your favour, or is cancelled, its claim appears here.
                    </Empty>
                  ) : positions.length === 0 ? (
                    <Empty title="No positions yet">
                      Buy a side in any market and the position shows up here, read from your own notes.{' '}
                      <Link to="/dashboard" className="text-brand-400 hover:text-brand-300">Browse markets</Link>
                    </Empty>
                  ) : null}
                  {positions.length > 0 && (
                    <div hidden={tab === 'claimable' && totals.claimCount === 0}>
                      {listed.length > 0 && (
                        <div className="pb-2 pt-4">
                          <PositionTypeFilter counts={typeCounts} value={filter} onChange={pickFilter} view={listView} />
                          <PositionTypeEmpty type={missingType} view={listView} />
                        </div>
                      )}
                      <PositionsTable
                        positions={positions} byId={byId} venues={venues} view={listView} type={filter} report={report}
                      />
                    </div>
                  )}
                </section>

                {tab === 'history' && snap && (
                  <HistoryPanel history={snap.history} typeParam={typeParam} onPick={pickFilter} byId={byId} multiTree={multiTree} venues={venues} />
                )}

                {tab === 'privacy' && snap && (
                  <div className="grid gap-6 lg:grid-cols-2">
                    <Disclosure notes={snap.notes} multiTree={multiTree} />
                    <div className="space-y-6">
                      {vault.wallet && <PublicFootprint wallet={vault.wallet} history={snap.history} />}
                      <p className="px-1 text-xs text-surface-500">
                        Deposits and withdrawals are public on Solana; everything in between is private. Key {vault.keyId}:{' '}
                        {snap.notes.filter((n) => n.status === 'unspent' && n.amount > 0n).length} unspent notes, {snap.leafCount} leaves scanned
                        {snap.treeCount > 1 ? ` in ${snap.treeCount} trees` : ''}.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </main>

      <Footer />
    </div>
  )
}

/**
 * The History tab: a chip per type of entry the history has (Cash first, then the position types), over the entries of
 * the type ?type= names. A type it has none of (picked on Positions, say, or unknown) shows every entry, a known one
 * with its empty state. The list itself is the same (components/solana/PrivateAccount History), given fewer entries;
 * with no entries at all it says so, without chips.
 */
export function HistoryPanel({ history, typeParam, onPick, byId, multiTree, venues }: {
  history: HistoryEntry[]
  typeParam: string | null
  onPick: (f: HistoryFilter) => void
  byId: Map<string, Market>
  multiTree: boolean
  venues: Map<string, VenueName>
}) {
  const counts = useMemo(() => countHistoryTypes(history), [history])
  const filter = selectedHistoryFilter(typeParam, counts)
  const wanted = readHistoryType(typeParam)
  const shown = useMemo(() => filterHistory(history, filter), [history, filter])
  return (
    <section aria-label="Private history" className="glass-card px-6 py-2">
      {history.length > 0 && (
        <div className="pb-2 pt-4">
          <HistoryTypeFilter counts={counts} value={filter} onChange={onPick} />
          <HistoryTypeEmpty type={wanted && filter === 'all' ? wanted : null} />
        </div>
      )}
      <div className="py-3">
        <History history={shown} byId={byId} multiTree={multiTree} venues={venues} />
      </div>
    </section>
  )
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="py-12 text-center">
      <p className="text-sm font-medium text-white">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-surface-400">{children}</p>
    </div>
  )
}
