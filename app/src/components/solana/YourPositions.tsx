// The Dashboard's Your positions widget: the private positions Portfolio lists (the unlocked vault's notes), named as
// Portfolio names them, newest first, three at a time (lib/solana/position-lines builds each line).
//
// It used to read the legacy bet records (useBetsStore().userBets: pm-AMM notes plus this browser's stored bets), so a
// venue share, a launch pledge, a turbo or evidence stake or a parlay ticket was missing or named by its id ("Market
// 124…", "Unknown Market"). Locked, it is one line that offers the unlock; unlocked with no position, it is hidden.
//
// Only open positions are listed. A finished turbo round or a resolved market is not a position any more: a losing
// stake or share is never spent, so its note stays in the vault for good, and it used to stay on this list too. Those
// are left out (Portfolio's History has them); settled ones that are owed a claim or a refund are counted in one line
// that opens Portfolio's Claimable tab.
import { motion } from 'framer-motion'
import { Activity, ChevronRight, KeyRound, Loader2, Ticket } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Market as StoreMarket } from '@/lib/store'
import { cn } from '@/lib/utils'
import { isContainThumbnail, thumbnailFallback } from '@/lib/market-thumbnails'
import { FEATURES } from '@/lib/solana/config'
import type { PositionView } from '@/lib/solana/engine'
import { evidenceMarketOf, findEvidenceItem } from '@/lib/solana/evidence'
import { readLaunch, type VenueLaunch } from '@/lib/solana/launches'
import { useMarkets } from '@/lib/solana/market-hooks'
import { lineReads, lineStatus, positionLine, positionsWidget, type LineSources, type PositionLine, type SideTone } from '@/lib/solana/position-lines'
import { readTurboRound, type TurboRound } from '@/lib/solana/turbo'
import { useVault } from '@/lib/solana/vault'
import { useVenueNameList } from './PrivateAccount'
import { Skeleton } from './primitives'

/** How often the shown lines' markets and open turbo rounds are read again while the page is visible (as Portfolio). */
const POLL_MS = 30_000

const BUSY_LABEL = { unlocking: 'Waiting for the wallet signature…', syncing: 'Reading your private notes…' } as const

const TONE_CLASS: Record<SideTone, string> = {
  outcome1: 'bg-yes-400/15 text-yes-400',
  outcome2: 'bg-no-400/15 text-no-400',
  outcome3: 'bg-purple-400/15 text-purple-400',
  outcome4: 'bg-yellow-400/15 text-yellow-400',
  lp: 'bg-brand-400/15 text-brand-400',
}

const CARD_STYLE = {
  background: 'linear-gradient(135deg, rgb(var(--panel-hi) / 0.08) 0%, rgb(var(--panel) / 0.12) 100%)',
  backdropFilter: 'blur(14px)',
  WebkitBackdropFilter: 'blur(14px)',
  border: '1px solid rgba(201, 168, 76, 0.1)',
  boxShadow: '0 1px 0 0 rgb(var(--ov) / calc(0.02 * var(--ov-gain))) inset',
} as const

/** A tick every POLL_MS while the page is visible. */
function usePoll(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => !document.hidden && setTick((x) => x + 1), POLL_MS)
    return () => clearInterval(t)
  }, [])
  return tick
}

const settled = (r: TurboRound | null | undefined) => !!r && r.status !== 'active'

/**
 * Every held turbo round, read once when settled and again every POLL_MS while open: what a stake is owed and whether
 * the round is over, so a finished round leaves the list.
 */
function useRounds(positions: readonly PositionView[], tick: number): ReadonlyMap<string, TurboRound | null> {
  const roundsKey = lineReads(positions).rounds.join(',')
  const [rounds, setRounds] = useState<ReadonlyMap<string, TurboRound | null>>(new Map())
  const seen = useRef(rounds)
  seen.current = rounds
  useEffect(() => {
    if (!roundsKey) return
    let live = true
    for (const id of roundsKey.split(',')) {
      if (settled(seen.current.get(id))) continue
      readTurboRound(id)
        .then((r) => { if (live) setRounds((m) => new Map(m).set(id, r)) })
        // Unreadable now: named without its symbol ("Turbo round") rather than left as a placeholder.
        .catch(() => { if (live) setRounds((m) => (m.has(id) ? m : new Map(m).set(id, null))) })
    }
    return () => { live = false }
  }, [roundsKey, tick])
  return rounds
}

/**
 * What the shown lines need read to be named: each launch and evidence item, read once each. Only the shown lines are
 * read: "Show all" reads the rest.
 */
function useLineReads(shown: readonly PositionView[]) {
  const want = lineReads(shown)
  const launchesKey = want.launches.join(',')
  const evidenceKey = want.evidence.join(',')
  const [launches, setLaunches] = useState<ReadonlyMap<string, VenueLaunch | null>>(new Map())
  const [evidence, setEvidence] = useState<ReadonlyMap<string, string | null>>(new Map())
  const seen = useRef({ launches, evidence })
  seen.current = { launches, evidence }

  useEffect(() => {
    if (!launchesKey) return
    let live = true
    for (const id of launchesKey.split(',')) {
      if (seen.current.launches.has(id)) continue
      readLaunch(id)
        .then((l) => { if (live) setLaunches((m) => new Map(m).set(id, l)) })
        .catch(() => { if (live) setLaunches((m) => new Map(m).set(id, null)) })
    }
    return () => { live = false }
  }, [launchesKey])

  useEffect(() => {
    if (!evidenceKey) return
    let live = true
    for (const id of evidenceKey.split(',')) {
      if (seen.current.evidence.has(id)) continue
      // The market an item was sent to is remembered once found (by Portfolio's row or here); else it is looked up.
      const known = evidenceMarketOf(id)
      if (known) {
        setEvidence((m) => new Map(m).set(id, known))
        continue
      }
      findEvidenceItem(id)
        .then((f) => { if (live) setEvidence((m) => new Map(m).set(id, f?.marketId ?? null)) })
        .catch(() => { if (live) setEvidence((m) => new Map(m).set(id, null)) })
    }
    return () => { live = false }
  }, [evidenceKey])

  return { launches, evidence }
}

/** The shown positions, each as its line: named once what names it is read. */
function Lines({ shown, markets, src }: {
  shown: readonly PositionView[]
  markets: readonly StoreMarket[]
  src: Pick<LineSources, 'venues' | 'pmamm' | 'rounds'>
}) {
  const reads = useLineReads(shown)
  // The category and custom logo the market cards show, by the Dashboard market's id and address.
  const listed = useMemo(() => {
    const out = new Map<string, { category: number; thumbnailUrl?: string }>()
    for (const m of markets) {
      const meta = { category: m.category, thumbnailUrl: m.thumbnailUrl }
      out.set(m.id, meta)
      if (m.address) out.set(m.address, meta)
    }
    return out
  }, [markets])
  const now = Math.floor(Date.now() / 1000)
  const lines = shown.map((p) =>
    positionLine(p, {
      ...src, ...reads, listed, now,
      features: { turbo: FEATURES.turbo, launches: FEATURES.launches, venueMarkets: FEATURES.venueMarkets },
    }),
  )
  return <PositionLineList lines={lines} />
}

function Thumb({ line }: { line: PositionLine }) {
  const box = 'w-8 h-8 rounded-lg shrink-0 bg-surface-800'
  if (line.pending) return <span aria-hidden className={box} />
  if (!line.thumb) {
    return (
      <span aria-hidden className={cn(box, 'flex items-center justify-center')}>
        <Ticket className="w-4 h-4 text-brand-400" />
      </span>
    )
  }
  // The market's own logo (SOL, ETH, BTC…) or its category image, as the market cards show it.
  const { url, category } = line.thumb
  const contain = isContainThumbnail(url)
  return (
    <span aria-hidden className={cn(box, 'overflow-hidden', contain && 'p-1 flex items-center justify-center')}>
      <img key={url} src={url} alt="" className={cn('w-full h-full', contain ? 'object-contain' : 'object-cover')} loading="lazy" onError={thumbnailFallback(category)} />
    </span>
  )
}

/** The lines as links: logo, question, side, size and value, type tag. Pending lines are placeholder bars. */
export function PositionLineList({ lines }: { lines: readonly PositionLine[] }) {
  return (
    <ul className="space-y-2">
      {lines.map((l) => (
        <li key={l.key}>
          <Link
            to={l.href}
            aria-busy={l.pending || undefined}
            data-testid="your-position"
            data-type={l.type}
            className="flex items-center gap-3 p-2.5 rounded-xl bg-white/[0.02] hover:bg-white/[0.04] transition-colors border border-white/[0.02] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
          >
            <Thumb line={l} />
            <div className="flex-1 min-w-0">
              {l.pending
                ? <><Skeleton className="h-3 w-2/3 my-0.5" /><span className="sr-only">Reading this position…</span></>
                : <p className="text-xs text-white font-medium truncate">{l.name}</p>}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                {l.pending
                  ? <Skeleton className="h-3 w-10" />
                  : l.side && (
                    <span className={cn('max-w-[12rem] truncate text-[10px] font-mono font-bold px-1.5 py-0.5 rounded', l.tone && TONE_CLASS[l.tone])}>{l.side}</span>
                  )}
                <span className="text-[10px] font-mono text-surface-300 tabular-nums">
                  {l.size}{l.value !== null && <span className="text-surface-200"> · {l.value}</span>}
                </span>
                <span className="text-[10px] text-surface-300 px-1.5 py-0.5 rounded border border-white/[0.08]" data-testid="position-tag">{l.tag}</span>
              </div>
            </div>
            <ChevronRight aria-hidden className="w-3.5 h-3.5 shrink-0 text-surface-500" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Locked: one line, with the one signature that unlocks the private balance (as Portfolio's summary offers it). */
export function LockedLine({ busy, error, onUnlock }: { busy: 'unlocking' | 'syncing' | null; error?: string | null; onUnlock: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl bg-white/[0.02] border border-white/[0.02]" data-testid="your-positions-locked">
      <span aria-hidden className="w-8 h-8 rounded-lg shrink-0 bg-surface-800 flex items-center justify-center">
        <KeyRound className="w-4 h-4 text-brand-400" />
      </span>
      <p className="flex-1 min-w-[10rem] text-xs text-surface-300">Unlock your private balance to see your positions</p>
      <button
        type="button"
        onClick={onUnlock}
        disabled={busy !== null}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-medium text-on-accent transition-colors hover:bg-brand-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400 disabled:opacity-60"
      >
        {busy && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
        {busy ? BUSY_LABEL[busy] : 'Unlock'}
      </button>
      {error && <p role="alert" className="w-full text-xs text-no-400">{error}</p>}
    </div>
  )
}

/**
 * Your positions on the Dashboard: the open positions Portfolio lists, up to three lines (Show all expands), a line for
 * the settled ones a claim waits on, View all opens Portfolio. Hidden with no wallet, or with nothing open or owed.
 */
export function YourPositions({ markets }: { markets: readonly StoreMarket[] }) {
  const vault = useVault()
  const w = positionsWidget(vault, false)
  if (w.view === 'hidden') return null
  if (w.view === 'locked') {
    return (
      <Card>
        <LockedLine busy={w.busy} error={vault.status === 'error' ? vault.error?.title : null} onUnlock={() => void vault.unlock()} />
      </Card>
    )
  }
  return <OpenPositions vault={vault} markets={markets} />
}

/** The card: the title (with the count of open positions once listed), View all, and what goes under them. */
function Card({ total, children }: { total?: number; children: React.ReactNode }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      aria-labelledby="your-positions-title"
      data-testid="your-positions"
      className="mb-6 rounded-2xl p-4 sm:p-5"
      style={CARD_STYLE}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Activity aria-hidden className="w-4 h-4 shrink-0 text-brand-400" />
          <h3 id="your-positions-title" className="text-sm font-semibold text-white">
            Your positions{total !== undefined && <span className="tabular-nums"> ({total})</span>}
          </h3>
        </div>
        <Link to="/portfolio" className="shrink-0 text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1 transition-colors font-medium">
          View all <ChevronRight aria-hidden className="w-3 h-3" />
        </Link>
      </div>
      {children}
    </motion.section>
  )
}

/** Unlocked: what decides which positions are still open (rounds, venue and pm-AMM markets) is read here, for all. */
function OpenPositions({ vault, markets }: { vault: ReturnType<typeof useVault>; markets: readonly StoreMarket[] }) {
  const [expanded, setExpanded] = useState(false)
  const tick = usePoll()
  const { names, ready } = useVenueNameList(tick)
  const pm = useMarkets()
  const rounds = useRounds(vault.snapshot?.positions ?? [], tick)
  const pmamm = useMemo(
    () => (pm.markets ? new Map(pm.markets.map((m) => [m.marketId, m])) : pm.isLoading ? null : new Map()),
    [pm.markets, pm.isLoading],
  )
  const src = { venues: ready ? names : null, pmamm, rounds }
  const w = positionsWidget(vault, expanded, (p) => lineStatus(p, src))
  if (w.view !== 'list') return null
  return (
    <Card total={w.total}>
      {w.shown.length > 0 && <Lines shown={w.shown} markets={markets} src={src} />}
      {w.more > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((x) => !x)}
          aria-expanded={expanded}
          className={cn(
            'w-full mt-2 py-1.5 text-[10px] transition-colors font-medium',
            expanded ? 'text-surface-500 hover:text-surface-300' : 'text-brand-400 hover:text-brand-300',
          )}
        >
          {expanded ? 'Collapse' : `Show all (${w.more} more)`}
        </button>
      )}
      {w.owed > 0 && <OwedLine count={w.owed} first={w.shown.length === 0} />}
    </Card>
  )
}

/** Settled positions a claim or a refund waits on: one line to Portfolio's Claimable tab. */
export function OwedLine({ count, first }: { count: number; first: boolean }) {
  return (
    <Link
      to="/portfolio#claimable"
      data-testid="your-positions-owed"
      className={cn(
        'flex items-center justify-between gap-3 rounded-xl border border-yes-400/20 bg-yes-400/[0.06] px-3 py-2 text-xs text-yes-400 transition-colors hover:bg-yes-400/[0.1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400',
        !first && 'mt-2',
      )}
    >
      <span>{count === 1 ? '1 settled position to claim' : `${count} settled positions to claim`}</span>
      <span className="flex shrink-0 items-center gap-1 font-medium">Claim in Portfolio <ChevronRight aria-hidden className="w-3 h-3" /></span>
    </Link>
  )
}
