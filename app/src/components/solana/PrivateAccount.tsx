// The private account read from the engine's notes: the positions (each row with its one action), the history, the
// receipts (disclosure) and the wallet's public footprint. The Portfolio page (pages/MyBets.tsx) lays them out in
// tabs: Positions, Claimable, History and Privacy.
//
// NEAR-origin: web/src/pages/Portfolio.tsx (Positions, History, Disclosure, PublicFootprint), re-skinned in this
// app's design system. The NEAR app read its positions from bet records in browser storage; these are read from the
// notes themselves, so they are the same in any browser the wallet unlocks. Every claim happens in its row here:
// turbo (TURBO_CLAIM), evidence (EVIDENCE_CLAIM), venue shares (MKT_REDEEM, MKT_REFUND) and pm-AMM shares (REDEEM).
import { Download, FileKey2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { formatCents, formatShares, formatUsdc, formatUsdcChange, relativeTime } from '@/lib/solana/format'
import { explorerTx } from '@/lib/solana/explorer'
import type { HistoryEntry, OwnedNote, PositionView } from '@/lib/solana/engine'
import { useRadarWallet } from '@/lib/solana/market-hooks'
import type { Market } from '@/lib/solana/types'
import { useVault } from '@/lib/solana/vault'
import { FEATURES, KIND } from '@/lib/solana/config'
import { CREATOR_LP_NOTE } from '@/lib/solana/lp-records'
import { listVenueMarkets, venueDisplay } from '@/lib/solana/venue'
import { claimTurbo, readTurboRound, sideName, turboDue, turboResult, type TurboDue, type TurboResult } from '@/lib/solana/turbo'
import type { TurboRound } from '@veiled/sdk/api/types'
import {
  claimEvidence, evidenceDue, evidenceMarketOf, findEvidenceItem, readEvidenceClaim, takeEvidenceAdvance, VERDICT_LABEL, type EvidenceDue, type EvidenceItem,
  type EvidencePot,
} from '@/lib/solana/evidence'
import { usePrivateConfig } from '@/lib/solana/mode'
import type { VenueMarketSummary } from '@/lib/solana/venue'
import { explainError } from '@/lib/solana/errors'
import { claimVenuePosition } from '@/lib/solana/executor'
import { readRefundLedger, refundOf } from '@/lib/solana/venue-refund'
import { claimLaunch, readLaunch, readOpenedMarket, type VenueLaunch } from '@/lib/solana/launches'
import { pledgeAction, pledgeDue, pledgeDueText, type OpenedMarket } from '@/lib/solana/launch'
import type { PrivateStep } from '@/lib/solana/private'
import {
  isClaimable, launchPledgeState, pmAmmShareState, positionKey, turboStakeState, TURBO_ASSET, venueShareState, type RowState,
} from '@/lib/solana/position-state'
import { claimSig, type PortfolioClaim } from '@/lib/solana/portfolio-claims'
import { positionType, type PositionFilter } from '@/lib/solana/position-type'
import { useBetsStore } from '@/lib/store'
import { isKnownTime } from '@/lib/solana/exact-time'
import type { PositionTimes } from '@/lib/solana/position-times'
import {
  launchLabels, launchQuestion, launchSide, lpSide, isFounderLp, turboSide, venueMarketName, venueSide, type VenueName,
} from '@/lib/solana/position-names'
import { Dialog } from './Dialog'
import { ExactTime } from './ExactTime'
import { SideText } from './market-bits'
import { FILTER_LABEL } from './PositionTypeFilter'
import { Skeleton } from './primitives'
import { tradeMarket } from './TradePanel'

function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function priceOf(m: Market | undefined, side: 'yes' | 'no') {
  if (!m) return null
  return side === 'yes' ? m.price : 1 - m.price
}

function Card({ title, children, className, label }: { title: string; children: React.ReactNode; className?: string; label?: string }) {
  return (
    <section aria-label={label ?? title} className={cn('glass-card p-6 min-w-0', className)}>
      <h2 className="text-base font-heading font-semibold text-white mb-4">{title}</h2>
      {children}
    </section>
  )
}

/** A venue market as Portfolio names it (lib/solana/position-names): its question, outcome labels, prices, and whether it is final. */
export type { VenueName }

/**
 * The venue markets by decimal id, and whether the first read is done (`ready`: read, failed, or the venue flag is
 * off, so a name missing from the map will not come); read again whenever `version` changes. The Dashboard's Your
 * positions widget waits for `ready` before it names a venue position, so it never shows a placeholder name first.
 */
export function useVenueNameList(version?: unknown): { names: Map<string, VenueName>; ready: boolean } {
  const [names, setNames] = useState<Map<string, VenueName>>(new Map())
  const [ready, setReady] = useState(!FEATURES.venueMarkets)
  useEffect(() => {
    if (!FEATURES.venueMarkets) return
    let live = true
    listVenueMarkets({ includeHidden: true })
      .then((list) => {
        if (!live) return
        setNames(new Map(list.map((m) => {
          const d = venueDisplay(m)
          return [m.market_id, {
            id: m.market_id, name: d.question, labels: d.labels, prices: m.prices, status: m.status, winner: m.winner, resolvedAt: m.resolved_at,
            category: d.category,
          }]
        })))
      })
      .catch(() => undefined)
      .finally(() => { if (live) setReady(true) })
    return () => { live = false }
  }, [version])
  return { names, ready }
}

/** The venue markets by decimal id (empty while the venue flag is off); read again whenever `version` changes. */
export function useVenueNames(version?: unknown): Map<string, VenueName> {
  return useVenueNameList(version).names
}

// ------------------------------------------------------------------ positions

// Where a position stands (lib/solana/position-state): the rows and the header's notifications share it, and a
// position's key (the table's row key, and the key its row reports under).
export { isClaimable, positionKey, type RowState }

/**
 * What a row tells the page: its state, what it is worth now and what a claim pays (micro-USDC, when known), and,
 * while it is claimable, the claim as the page publishes it for the header's notifications (lib/solana/portfolio-claims).
 */
export interface RowReport {
  state: RowState
  value: number | null
  claim: number | null
  notice?: PortfolioClaim | null
}
type Report = (key: string, r: RowReport) => void

const CLAIM_STEP: Record<PrivateStep, string> = {
  unlocking: 'Unlocking…', syncing: 'Reading notes…', merging: 'Merging notes…',
  proving: 'Proving…', relaying: 'Relaying…', done: 'Confirmed',
}

/** The engine's step ids, as the claim button names them. */
const stepOf = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : id === 'sign' || id === 'screen' ? 'unlocking' : 'syncing'

const TONE = { win: 'text-yes-400', refund: 'text-orange-300', muted: 'text-surface-500', loss: 'text-surface-500' } as const

/**
 * When the position was opened (its first note's block time), and last added to when notes were added later: the
 * visitor's local time to the second with the zone, the UTC time in each tooltip (components/solana/ExactTime).
 */
function HeldSince({ times }: { times: PositionTimes }) {
  return (
    <p className="mt-0.5 text-xs text-surface-500" data-testid="position-times">
      Opened{isKnownTime(times.opened) ? ' ' : ': '}<ExactTime t={times.opened} />
      {times.lastAdded !== null && (
        <>
          {' '}<span className="whitespace-nowrap">· last added{isKnownTime(times.lastAdded) ? '' : ':'}</span>{' '}<ExactTime t={times.lastAdded} />
        </>
      )}
    </p>
  )
}

/** One position: the market and its state in words, the side, size, price and value, and its one action. */
function PositionRow({
  hidden, attrs, name, detail, tone = 'muted', side, size, price, value, action, footer, times,
}: {
  hidden: boolean
  attrs?: Record<string, string>
  name: React.ReactNode
  detail?: React.ReactNode
  tone?: keyof typeof TONE
  side: React.ReactNode
  size: string
  price: string
  value: string
  action?: React.ReactNode
  footer?: React.ReactNode
  /** When it was opened and last added to (PositionView.times); no line without it. */
  times?: PositionTimes
}) {
  return (
    <tr className="border-b border-white/[0.04] align-middle last:border-0" hidden={hidden} {...attrs}>
      <th scope="row" className="py-3.5 pr-6 font-normal align-top sm:align-middle">
        <div className="max-w-[46ch] text-sm text-white">{name}</div>
        {/* Narrow screens: the side and size under the name, instead of their own columns. */}
        <p className="mt-0.5 text-xs text-surface-300 sm:hidden">{side}, {size}</p>
        {detail && <p className={cn('mt-0.5 text-xs', TONE[tone])}>{detail}</p>}
        {times && <HeldSince times={times} />}
        {footer}
      </th>
      <td className="hidden break-words py-3.5 px-4 text-sm text-surface-200 sm:table-cell">{side}</td>
      <td className="hidden whitespace-nowrap py-3.5 px-4 text-right text-sm tabular-nums text-surface-200 sm:table-cell">{size}</td>
      <td className="hidden whitespace-nowrap py-3.5 px-4 text-right text-sm tabular-nums text-surface-300 sm:table-cell">{price}</td>
      <td className="whitespace-nowrap py-3.5 px-4 text-right text-sm tabular-nums text-white">{value}</td>
      <td className="whitespace-nowrap py-3.5 pl-4 text-right">{action}</td>
    </tr>
  )
}

/** `quiet`: an action that is not a payout (a launch withdrawal while it still funds) gets the outline look. */
function ClaimButton({ label, onClick, step, quiet }: { label: string; onClick: () => void; step: PrivateStep | null; quiet?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={step !== null}
      className={cn(
        'whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60',
        quiet
          ? 'border border-white/[0.08] text-surface-200 hover:bg-white/[0.05] hover:text-white focus-visible:outline-brand-400'
          : 'bg-yes-500 text-on-accent hover:bg-yes-400 focus-visible:outline-yes-400',
      )}
    >
      {step ? CLAIM_STEP[step] : label}
    </button>
  )
}

function RowLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={to}
      className="whitespace-nowrap rounded-lg border border-white/10 px-3 py-1.5 text-xs text-surface-300 transition-colors hover:border-white/20 hover:text-white"
    >
      {children}
    </Link>
  )
}

/** After a claim: where it went, and the relayed transaction. */
function ClaimedNote({ tx, label = 'View the relayed claim' }: { tx: string; label?: string }) {
  return (
    <a href={explorerTx(tx)} target="_blank" rel="noopener noreferrer" className="mt-0.5 block text-xs text-brand-400 hover:text-brand-300">
      {label}
    </a>
  )
}

function RowError({ error }: { error: string | null }) {
  return error ? <p role="alert" className="mt-1 text-xs text-no-400">{error}</p> : null
}

/** Runs a claim with its steps and error, the same way in every row. */
function useClaim(run: (onStep: (s: PrivateStep) => void) => Promise<string>, after?: () => void) {
  const vault = useVault()
  const [step, setStep] = useState<PrivateStep | null>(null)
  const [claimed, setClaimed] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const claim = async () => {
    setError(null)
    setStep('unlocking')
    try {
      setClaimed(await run(setStep))
      after?.()
      void vault.refresh()
    } catch (e) {
      const x = explainError(e)
      setError([x.title, x.next].filter(Boolean).join(' '))
    } finally {
      setStep(null)
    }
  }
  return { step, claimed, error, claim }
}

/** Reports a row's numbers (and its claim) to the page whenever they change. */
function useReport(report: Report, key: string, r: RowReport) {
  const notice = claimSig(r.notice)
  useEffect(() => {
    report(key, r)
  }, [report, key, r.state, r.value, r.claim, notice]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * What a position on a cancelled venue market is refunded (micro-USDC), from the market's Market account: undefined
 * while it is read, null when it cannot be (the row then says the stake comes back, without a figure).
 */
function useVenueRefund(marketId: string, outcome: number, shares: bigint, cancelled: boolean): bigint | null | undefined {
  const [refund, setRefund] = useState<bigint | null | undefined>(undefined)
  useEffect(() => {
    if (!cancelled) return
    let live = true
    readRefundLedger(marketId)
      .then((l) => { if (live) setRefund(l ? refundOf(shares, outcome, l) : null) })
      .catch(() => { if (live) setRefund(null) })
    return () => { live = false }
  }, [marketId, outcome, shares, cancelled])
  return cancelled ? refund : null
}

/** Venue outcome shares (kind 6): open, won (MKT_REDEEM, 1 USDC a share), lost, or refundable (MKT_REFUND). */
function VenueRow({ p, v, hidden, report }: { p: PositionView; v: VenueName | undefined; hidden: (s: RowState) => boolean; report: Report }) {
  const outcome = p.outcome ?? 0
  const resolved = v?.status === 'resolved' && v.winner !== null
  const state0 = venueShareState(v, outcome)
  const c = useClaim(async (on) => (await claimVenuePosition(p.marketId, outcome, state0 === 'refund' ? 'refund' : 'redeem', on)).transactionId)
  const state: RowState = c.claimed ? 'claimed' : state0
  const refund = useVenueRefund(p.marketId, outcome, p.shares, state0 === 'refund')
  const refundMicro = typeof refund === 'bigint' ? Number(refund) : null
  const price = v ? (resolved ? (v.winner === outcome ? 1 : 0) : (v.prices[outcome - 1] ?? null)) : null
  const value = state === 'claimed' || state === 'lost' ? 0 : state === 'refund' ? refundMicro : price === null ? null : Number(p.shares) * price
  const key = positionKey(p)
  useReport(report, key, {
    state,
    value,
    claim: state === 'claim' ? Number(p.shares) : state === 'refund' ? refundMicro : null,
    notice: isClaimable(state) && v
      ? { type: 'venue', key, shares: p.shares, marketId: p.marketId, outcome, state, question: v.name, time: v.resolvedAt }
      : null,
  })
  const detail =
    state === 'claimed' ? 'Claimed: the USDC is in your private balance.'
      : state === 'claim' ? 'Won: each share pays 1 USDC.'
        : state === 'refund'
          ? refundMicro !== null
            ? `Cancelled: refund ${formatUsdc(refundMicro)}, your shares' part of what buyers of this outcome paid in.`
            : refund === undefined ? 'Cancelled: reading your refund from the market account…' : 'Cancelled: your stake comes back.'
          : state === 'lost' ? 'Resolved against this outcome.'
            : v && v.status !== 'active' ? 'Trading closed: waiting for the result.' : undefined
  return (
    <PositionRow
      hidden={hidden(state)}
      times={p.times}
      attrs={{ 'data-testid': 'venue-position', 'data-market': p.marketId, 'data-state': state }}
      name={<Link to={`/market/${p.marketId}`} className="hover:text-brand-300">{venueMarketName(v, p.marketId)}</Link>}
      detail={detail}
      tone={state === 'claim' || state === 'claimed' ? 'win' : state === 'refund' ? 'refund' : 'muted'}
      side={venueSide(v, outcome)}
      size={formatShares(p.shares)}
      price={state === 'refund' && refundMicro !== null && p.shares > 0n ? formatCents(refundMicro / Number(p.shares)) : price === null ? '—' : formatCents(price)}
      value={value === null ? '—' : formatUsdc(value)}
      action={
        isClaimable(state) ? <ClaimButton label={state === 'claim' ? 'Claim' : refundMicro !== null ? `Claim ${formatUsdc(refundMicro)}` : 'Claim refund'} onClick={() => void c.claim()} step={c.step} />
          : state === 'open' ? <RowLink to={`/market/${p.marketId}`}>Trade</RowLink> : null
      }
      footer={<>{c.claimed && <ClaimedNote tx={c.claimed} />}<RowError error={c.error} /></>}
    />
  )
}

/**
 * Venue LP units (kind 3), one row per LP class: withdrawn from the market's Liquidity tab. Class 1 is the creator's
 * founder LP (MKT_CREATE's units), the only units the creator fee pays.
 */
function LpRow({ p, v, hidden, report }: { p: PositionView; v: VenueName | undefined; hidden: (s: RowState) => boolean; report: Report }) {
  useReport(report, positionKey(p), { state: 'open', value: null, claim: null })
  const founder = isFounderLp(p)
  return (
    <PositionRow
      hidden={hidden('open')}
      times={p.times}
      attrs={{ 'data-testid': 'lp-position', 'data-market': p.marketId, ...(founder ? { 'data-lp-class': 'creator' } : {}) }}
      name={<Link to={`/market/${p.marketId}`} className="hover:text-brand-300">{venueMarketName(v, p.marketId)}</Link>}
      detail={founder ? `${CREATOR_LP_NOTE} Withdraw it from the market's Liquidity tab.` : "Liquidity: withdraw it from the market's Liquidity tab."}
      side={lpSide(p)}
      size={formatShares(p.shares)}
      price="—"
      value="—"
      action={<RowLink to={`/market/${p.marketId}`}>Manage</RowLink>}
    />
  )
}

/** pm-AMM shares (kind 2): open, won (REDEEM through the pool), or settled at 0. */
function PmAmmRow({ p, m, hidden, report }: { p: PositionView; m: Market | undefined; hidden: (s: RowState) => boolean; report: Report }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const settled = !!m?.resolved
  const state0 = pmAmmShareState(m, p.side)
  const won = state0 === 'claim'
  const c = useClaim(async (on) => {
    if (!m) throw new Error('This market is not listed any more.')
    const r = await vault.redeem({ market: tradeMarket(m), side: p.side, fee: BigInt(cfg?.minFee ?? 0) }, (e) => on(stepOf(e.step)))
    return r.signature
  })
  const state: RowState = c.claimed ? 'claimed' : state0
  const price = settled ? (won ? 1 : 0) : priceOf(m, p.side)
  const value = state === 'claimed' || state === 'lost' ? 0 : price === null ? null : Number(p.shares) * price
  const key = positionKey(p)
  useReport(report, key, {
    state,
    value,
    claim: state === 'claim' ? Number(p.shares) : null,
    notice: state === 'claim' && m ? { type: 'pmamm', key, shares: p.shares, marketId: p.marketId, side: p.side, name: m.name } : null,
  })
  return (
    <PositionRow
      hidden={hidden(state)}
      times={p.times}
      attrs={{ 'data-testid': 'pmamm-position', 'data-market': p.marketId, 'data-state': state }}
      name={m ? <Link to={`/market/${m.address}`} className="hover:text-brand-300">{m.name}</Link> : <span className="font-mono text-xs text-surface-400">market #{p.marketId}</span>}
      detail={state === 'claimed' ? 'Claimed: the USDC is in your private balance.' : state === 'claim' ? 'Won: each share pays 1 USDC.' : state === 'lost' ? 'Settled at 0.' : 'pm-AMM market'}
      tone={state === 'claim' || state === 'claimed' ? 'win' : 'muted'}
      side={<SideText side={p.side} />}
      size={formatShares(p.shares)}
      price={price === null ? '—' : formatCents(price)}
      value={value === null ? '—' : formatUsdc(value)}
      action={
        state === 'claim' ? <ClaimButton label="Claim" onClick={() => void c.claim()} step={c.step} />
          : state === 'open' && m ? <RowLink to={`/market/${m.address}`}>Trade</RowLink> : null
      }
      footer={<>{c.claimed && <ClaimedNote tx={c.claimed} />}<RowError error={c.error} /></>}
    />
  )
}

/** A parlay ticket (kind 5): claimed from My Parlays once every leg is final. */
function ParlayRow({ p, hidden, report }: { p: PositionView; hidden: (s: RowState) => boolean; report: Report }) {
  useReport(report, positionKey(p), { state: 'open', value: null, claim: null })
  return (
    <PositionRow
      hidden={hidden('open')}
      times={p.times}
      attrs={{ 'data-testid': 'parlay-position' }}
      name={<Link to="/my-parlays" className="hover:text-brand-300">Parlay ticket {(p.market ?? '').slice(0, 6)}…</Link>}
      detail="Claimed from My Parlays once every leg is final."
      side="Ticket"
      size={formatUsdc(p.shares)}
      price="—"
      value="—"
      action={<RowLink to="/my-parlays">View</RowLink>}
    />
  )
}

/** What the row says a stake is owed, in words. */
function dueText(due: TurboDue, closeTs: number | null): string {
  switch (due.state) {
    case 'won': return `Won: claim ${formatUsdc(due.amount ?? 0n)}.`
    case 'refund': return `Refunded: claim the stake back (${formatUsdc(due.amount ?? 0n)}).`
    case 'lost': return 'Lost: this side pays nothing.'
    case 'open': return closeTs ? `Open: the round settles after its close at ${new Date(closeTs * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'Open: the round settles after its close.'
    default: return 'Reading the round…'
  }
}

/**
 * A turbo stake (kind 4): what the round owes it now (won, refunded, lost or still open), and the private claim in
 * this row (TURBO_CLAIM 13, proved in this browser and relayed) once it is settled.
 */
function TurboRow({ p, hidden, report }: { p: PositionView; hidden: (s: RowState) => boolean; report: Report }) {
  const round = p.market ?? ''
  const side = p.outcome === 2 ? 2 : 1
  const [r, setR] = useState<Awaited<ReturnType<typeof readTurboRound>>>(null)
  const due = turboDue(r, side, p.shares)
  const settled = due.state !== 'open' && due.state !== 'unknown'
  useEffect(() => {
    if (!round || settled) return
    let live = true
    const read = () => void readTurboRound(round).then((x) => live && setR(x)).catch(() => undefined)
    read()
    // Until the round settles: its close is at most a few minutes away.
    const t = setInterval(read, 20_000)
    return () => { live = false; clearInterval(t) }
  }, [round, settled])
  const c = useClaim(
    async (on) => (await claimTurbo({ round, side: sideName(side), onStep: on })).txHash,
    () => {
      // The bet records of this side are paid: nothing else offers the claim again.
      const bets = useBetsStore.getState()
      for (const b of bets.userBets) {
        if (b.marketId === round && b.outcome === (side === 2 ? 'down' : 'up') && !b.claimed) bets.markBetClaimed(b.id)
      }
    },
  )
  const state: RowState = c.claimed ? 'claimed' : turboStakeState(due)
  const amount = due.amount === null ? null : Number(due.amount)
  const key = positionKey(p)
  useReport(report, key, {
    state,
    value: state === 'claimed' || state === 'lost' ? 0 : amount ?? Number(p.shares),
    claim: isClaimable(state) ? amount : null,
    notice: isClaimable(state) && r && due.amount !== null
      ? { type: 'turbo', key, shares: p.shares, round: r.round, side, state, symbol: r.symbol, amount: due.amount, time: r.close_ts }
      : null,
  })
  return (
    <PositionRow
      hidden={hidden(state)}
      times={p.times}
      attrs={{ 'data-testid': 'turbo-position', 'data-round': round, 'data-state': c.claimed ? 'claimed' : due.state }}
      name={
        <Link to={`/verify/turbo/${round}`} className="hover:text-brand-300">
          {r ? `${TURBO_ASSET[r.symbol] ?? r.symbol} Up or Down` : 'Turbo round'}
          <span className="ml-2 font-mono text-xs text-surface-500">{round.slice(0, 6)}…</span>
        </Link>
      }
      detail={c.claimed ? 'Claimed: the USDC is in your private balance.' : dueText(due, r?.close_ts ?? null)}
      tone={due.state === 'won' || c.claimed ? 'win' : due.state === 'refund' ? 'refund' : 'muted'}
      side={turboSide(p.outcome)}
      size={formatUsdc(p.shares)}
      price="—"
      value={due.amount === null ? '—' : formatUsdc(due.amount)}
      action={!c.claimed && (due.state === 'won' || due.state === 'refund')
        ? <ClaimButton label={due.state === 'won' ? `Claim ${formatUsdc(due.amount ?? 0n)}` : 'Claim refund'} onClick={() => void c.claim()} step={c.step} />
        : null}
      footer={<>{c.claimed && <ClaimedNote tx={c.claimed} />}<RowError error={c.error} /></>}
    />
  )
}

/**
 * A launch pledge (kind 4 through the turbo alias, LAUNCH-DESIGN §7). It never takes a turbo row, whose round read and
 * claim would not fit it. While the launch funds, after its deadline or once cancelled, the row withdraws it 1:1
 * (TURBO_CLAIM on the Launch); once its market is final, past the winners-first window, it exits for the twin's
 * exitPayout (TURBO_CLAIM on the Market). Between the two it is read only, its value unknown.
 */
function LaunchRow({ p, v, hidden, report }: { p: PositionView; v: VenueName | undefined; hidden: (s: RowState) => boolean; report: Report }) {
  const [l, setL] = useState<VenueLaunch | null | undefined>(undefined)
  const [m, setM] = useState<OpenedMarket | null>(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  const side = p.outcome === 2 ? 2 : 1
  useEffect(() => {
    let live = true
    readLaunch(p.marketId)
      .then(async (x) => {
        if (!live) return
        setL(x)
        const opened = x ? await readOpenedMarket(x).catch(() => null) : null
        if (live) {
          setM(opened)
          setNow(Math.floor(Date.now() / 1000))
        }
      })
      .catch(() => live && setL(null))
    return () => { live = false }
  }, [p.marketId])
  const due = pledgeDue(l ?? null, m, side, p.shares, now)
  const act = pledgeAction(due)
  const exit = act?.action === 'exit'
  const c = useClaim(async (on) => {
    if (!l || !act) throw new Error('The launch is not read yet.')
    const r = await claimLaunch({ launch: l, action: act.action, side, on: (e) => on(stepOf(e.step)) })
    return r.result.signature
  })
  const labels = launchLabels(l, v)
  const question = launchQuestion(l, v, p.marketId)
  const opened = l?.status === 'graduated' && FEATURES.venueMarkets
  const state: RowState = c.claimed ? 'claimed' : launchPledgeState(due, l !== undefined)
  const amount = act?.amount ?? null
  const key = positionKey(p)
  // The exit is a claim; a withdrawal after the deadline or a cancel is a refund (one while it funds is not owed).
  const owedAs: 'exit' | 'expired' | 'cancelled' | null =
    due.state === 'exit' ? 'exit' : due.state === 'withdraw' && due.why !== 'funding' ? due.why : null
  useReport(report, key, {
    state,
    value: state === 'claimed' || state === 'lost' ? 0 : amount === null ? null : Number(amount),
    claim: isClaimable(state) && amount !== null ? Number(amount) : null,
    notice: isClaimable(state) && l && owedAs && amount !== null
      ? {
          type: 'launch', key, shares: p.shares, marketId: p.marketId, due: owedAs, amount, question,
          time: owedAs === 'exit' ? (m && m.resolvedAt > 0 ? m.resolvedAt + m.winnerClaimPriority : null) : owedAs === 'expired' ? l.funding_deadline : null,
        }
      : null,
  })
  return (
    <PositionRow
      hidden={hidden(state)}
      times={p.times}
      attrs={{ 'data-testid': 'launch-position', 'data-market': p.marketId, 'data-state': l?.status ?? 'unknown', 'data-due': c.claimed ? 'claimed' : due.state }}
      name={
        opened
          ? <Link to={`/market/${p.marketId}`} className="hover:text-brand-300">{question}</Link>
          : FEATURES.launches && l ? <Link to={`/launch/${p.marketId}`} className="hover:text-brand-300">{question}</Link> : <span>{question}</span>
      }
      detail={c.claimed
        ? (exit ? 'Exited: the USDC is in your private balance.' : 'Withdrawn: the USDC is in your private balance.')
        : l === undefined ? 'Launch pledge' : pledgeDueText(due, l)}
      tone={c.claimed || exit ? 'win' : state === 'refund' ? 'refund' : 'muted'}
      side={<>Pledge on {launchSide(labels, p.outcome)}</>}
      size={formatUsdc(p.shares)}
      price="—"
      value={amount === null ? '—' : formatUsdc(amount)}
      action={!c.claimed && act ? <ClaimButton label={act.label} onClick={() => void c.claim()} step={c.step} quiet={act.quiet} /> : null}
      footer={<>{c.claimed && <ClaimedNote tx={c.claimed} label={exit ? 'View the relayed exit' : 'View the relayed withdrawal'} />}<RowError error={c.error} /></>}
    />
  )
}

/**
 * What an evidence row says its stake is owed, in words: while open, each outcome's payout and its gain or loss, and the
 * advance (open now, or taken: part of those payouts); once final, what the claim pays.
 */
function evidenceDueText(due: EvidenceDue | null, labels: string[], stake: bigint): string {
  if (!due) return 'Reading the pot…'
  switch (due.state) {
    case 'claim': return due.prepaid > 0n
      ? `Resolved: your evidence pays ${formatUsdc(due.pay)} more (${formatUsdc(due.prepaid)} came as the advance).`
      : `Resolved: your evidence pays ${formatUsdc(due.pay)}.`
    case 'refund': return due.prepaid > 0n ? `Cancelled market: the rest of your stake comes back (${formatUsdc(due.pay)}).` : 'Cancelled market: your stake comes back.'
    case 'lost': return due.prepaid === 0n
      ? 'Lost: nothing to claim.'
      : due.pay === 0n ? 'Resolved: the advance already paid everything this evidence earned.' : 'Resolved: what is left after the advance does not cover the relayer fee.'
    case 'claimed': return 'Claimed.'
    case 'open':
    case 'waiting': {
      const each = due.perOutcome.map((x, i) => `${labels[i] ?? `Outcome ${i + 1}`} ${formatUsdc(x)} (${formatUsdcChange(x - stake, { unit: false })})`).join(', ')
      const head = `${due.state === 'open' ? 'If it resolved now' : 'Waiting for the result'}, it would pay: ${each}.`
      if (due.prepaid > 0n) return `${head} ${formatUsdc(due.prepaid)} of that came already as the advance; the claim pays the rest.`
      if (due.advance > 0n) return `${head} An advance of ${formatUsdc(due.advance)} is yours to take now; the claim pays the rest.`
      return head
    }
  }
}

/**
 * An evidence stake (kind 7: asset = the item id, leaf market = the EvidenceItem PDA): what it would pay for each
 * outcome while the market is open, then the private claim in this row (EVIDENCE_CLAIM 17, proved in this browser and
 * relayed) once the market is resolved or cancelled. A payout that does not exceed the relayer fee cannot be claimed
 * (the pool refuses it), so the row says so instead of offering a claim.
 */
function EvidenceRow({ p, venues, hidden, report }: { p: PositionView; venues: Map<string, VenueName>; hidden: (s: RowState) => boolean; report: Report }) {
  const cfg = usePrivateConfig()
  const itemId = p.marketId
  const [found, setFound] = useState<{ marketId: string; pot: EvidencePot; item: EvidenceItem } | null>(null)
  const [market, setMarket] = useState<Pick<VenueMarketSummary, 'status' | 'winner'> | null>(null)
  // The relayer's claim quote, once the market is final: its fee and what arrives (the payout less the fee).
  const [quoted, setQuoted] = useState<{ receive: bigint; fee: bigint } | null>(null)
  const fee = quoted?.fee ?? BigInt(cfg?.minFee ?? 0)
  const due = found && market ? evidenceDue(found.item, found.pot, market, fee) : null
  const final = due !== null && due.state !== 'open' && due.state !== 'waiting'
  const payable = due?.state === 'claim' || due?.state === 'refund'
  useEffect(() => {
    if (!payable || !found || quoted) return
    let live = true
    // The claim spends what the note holds: the stake less any advance.
    void readEvidenceClaim(itemId, found.item.stake - found.item.prepaid).then((q) => live && setQuoted(q)).catch(() => undefined)
    return () => { live = false }
  }, [payable, found, quoted, itemId])
  // Bumped after an advance, so the row reads the item again at once.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (final) return
    let live = true
    const read = async () => {
      const f = await findEvidenceItem(itemId).catch(() => null)
      if (!live || !f?.view.pot) return
      setFound({ marketId: f.marketId, pot: f.view.pot, item: f.item })
      const m = (await listVenueMarkets({ includeHidden: true }).catch(() => [])).find((x) => x.market_id === f.marketId)
      if (live && m) setMarket({ status: m.status, winner: m.winner })
    }
    void read()
    // Until the market is final: a resolution takes minutes on the demo venue, days on devnet.
    const t = setInterval(() => void read(), 10_000)
    return () => { live = false; clearInterval(t) }
  }, [itemId, final, tick])
  const c = useClaim(async (on) => (await claimEvidence({ asset: BigInt(itemId) }, { fee, onStep: on })).tx)
  // The advance (design §3.5): part of the payout now, for an item judged "new information", before the result.
  const adv = useClaim(async (on) => (await takeEvidenceAdvance({ asset: BigInt(itemId) }, { fee, onStep: on })).tx, () => setTick((t) => t + 1))
  const advance = due && (due.state === 'open' || due.state === 'waiting') && !adv.claimed && due.advance > fee ? due.advance : null

  const marketId = found?.marketId ?? evidenceMarketOf(itemId)
  const v = marketId ? venues.get(marketId) : undefined
  const labels = v?.labels ?? []
  const claimable = !c.claimed && (due?.state === 'claim' || due?.state === 'refund')
  const receive = due && 'receive' in due ? (quoted?.receive ?? due.receive) : null
  const state: RowState = c.claimed || due?.state === 'claimed' ? 'claimed' : due?.state === 'claim' ? 'claim' : due?.state === 'refund' ? 'refund' : due?.state === 'lost' ? 'lost' : due ? 'open' : 'unknown'
  const key = positionKey(p)
  useReport(report, key, {
    state,
    value: state === 'claimed' || state === 'lost' ? 0 : due && 'pay' in due ? Number(due.pay) : Number(p.shares),
    claim: claimable && receive !== null ? Number(receive) : null,
    notice: isClaimable(state)
      ? {
          type: 'evidence', key, shares: p.shares, itemId, state, amount: receive,
          question: marketId ? venueMarketName(v, marketId) : `Evidence item ${itemId.slice(0, 8)}…`,
          time: v?.resolvedAt ?? null,
        }
      : null,
  })
  return (
    <PositionRow
      hidden={hidden(state)}
      times={p.times}
      attrs={{ 'data-testid': 'evidence-position', 'data-item': itemId, 'data-state': c.claimed ? 'claimed' : (due?.state ?? 'unknown') }}
      name={marketId
        ? <Link to={`/market/${marketId}`} className="hover:text-brand-300">{venueMarketName(v, marketId)}</Link>
        : <span>Evidence item {itemId.slice(0, 8)}…</span>}
      detail={
        <>
          {found && <span className="text-surface-400">Evidence #{found.item.index}: {VERDICT_LABEL[found.item.verdict].toLowerCase()}. </span>}
          {c.claimed ? 'Claimed: the USDC is in your private balance.' : evidenceDueText(due, labels, found?.item.stake ?? p.shares)}
        </>
      }
      tone={c.claimed || due?.state === 'claim' ? 'win' : due?.state === 'refund' ? 'refund' : 'muted'}
      side="Evidence stake"
      size={formatUsdc(p.shares)}
      price="—"
      value={due && 'pay' in due ? formatUsdc(due.pay) : '—'}
      action={claimable && receive !== null
        ? <ClaimButton label={`Claim ${formatUsdc(receive)}`} onClick={() => void c.claim()} step={c.step} />
        : advance !== null
          ? <ClaimButton label={`Take advance ${formatUsdc(advance - fee)}`} onClick={() => void adv.claim()} step={adv.step} />
          : null}
      footer={
        <>
          {adv.claimed && <ClaimedNote tx={adv.claimed} label="View the relayed advance" />}
          {c.claimed && <ClaimedNote tx={c.claimed} />}
          <RowError error={c.error ?? adv.error} />
        </>
      }
    />
  )
}

const NEVER = () => false
const ALWAYS = () => true

/**
 * Every private position in one table, one action per row. `view` 'claimable' and a `type` filter hide the other rows
 * without unmounting them, so each row keeps reading its market and reporting whether it is owed anything (the summary,
 * the Claimable tab and the header's notifications count on every row's report).
 */
export function PositionsTable({ positions, byId, venues, view, type = 'all', report }: {
  positions: PositionView[]
  byId: Map<string, Market>
  venues: Map<string, VenueName>
  view: 'all' | 'claimable'
  /** Only this type of position is shown (lib/solana/position-type); 'all' by default. */
  type?: PositionFilter
  report: Report
}) {
  const byView = view === 'claimable' ? (s: RowState) => !isClaimable(s) : NEVER
  return (
    <div className="overflow-x-auto">
      {/* Column widths with room between them: the market name wraps in its own column, and the side, size, price and
          value keep padding on both sides so they never run into one another (narrow screens scroll sideways instead). */}
      <table className="w-full text-left sm:min-w-[880px]">
        <caption className="sr-only">{type === 'all' ? 'Your private positions' : `Your private positions: ${FILTER_LABEL[type].toLowerCase()} only`}</caption>
        <thead>
          <tr className="border-b border-white/[0.06] text-xs text-surface-500">
            <th scope="col" className="py-2.5 pr-6 font-medium sm:w-[40%]">Market</th>
            <th scope="col" className="hidden py-2.5 px-4 font-medium sm:table-cell sm:w-[13%]">Side</th>
            <th scope="col" className="hidden py-2.5 px-4 text-right font-medium sm:table-cell sm:w-[11%]">Size</th>
            <th scope="col" className="hidden py-2.5 px-4 text-right font-medium sm:table-cell sm:w-[10%]">Price</th>
            <th scope="col" className="py-2.5 px-4 text-right font-medium sm:w-[12%]">Value</th>
            <th scope="col" className="py-2.5 pl-4 text-right font-medium sm:w-[14%]"><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            const key = positionKey(p)
            // The same type the filter counts picks the row: a row is always under the chip that counts it.
            const t = positionType(p)
            const hidden = type !== 'all' && t !== type ? ALWAYS : byView
            switch (t) {
              case 'launches': return <LaunchRow key={key} p={p} v={venues.get(p.marketId)} hidden={hidden} report={report} />
              case 'turbo': return <TurboRow key={key} p={p} hidden={hidden} report={report} />
              case 'evidence': return <EvidenceRow key={key} p={p} venues={venues} hidden={hidden} report={report} />
              case 'parlays': return <ParlayRow key={key} p={p} hidden={hidden} report={report} />
              case 'liquidity': return <LpRow key={key} p={p} v={venues.get(p.marketId)} hidden={hidden} report={report} />
              case 'markets':
                return p.kind === KIND.VENUE_SHARE
                  ? <VenueRow key={key} p={p} v={venues.get(p.marketId)} hidden={hidden} report={report} />
                  : <PmAmmRow key={key} p={p} m={byId.get(p.marketId)} hidden={hidden} report={report} />
            }
          })}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ history

const KIND_LABEL: Record<HistoryEntry['kind'], string> = {
  deposit: 'Deposit', buy: 'Bought', sell: 'Sold', redeem: 'Redeemed', withdraw: 'Withdrew',
  refund: 'Refunded', lp_add: 'Added liquidity', lp_withdraw: 'Withdrew liquidity', create: 'Created market',
  turbo_bet: 'Turbo bet', turbo_claim: 'Turbo claim', parlay_buy: 'Parlay ticket', parlay_claim: 'Parlay claim',
  evidence_commit: 'Sent evidence', evidence_claim: 'Evidence claim', evidence_advance: 'Evidence advance',
}
/** Entries that moved USDC into or out of a position: the amount is shown on the right. */
const TRADE_KINDS: readonly HistoryEntry['kind'][] = [
  'buy', 'sell', 'redeem', 'refund', 'lp_add', 'lp_withdraw', 'create', 'turbo_bet', 'turbo_claim', 'parlay_buy', 'parlay_claim', 'evidence_commit', 'evidence_claim',
  'evidence_advance',
]
const PAID_IN: readonly HistoryEntry['kind'][] = ['buy', 'lp_add', 'create', 'turbo_bet', 'parlay_buy', 'evidence_commit']
/** Launch entries go through the turbo action codes (TURBO_BET pledges, TURBO_CLAIM withdraws or exits): their own words. */
const LAUNCH_LABEL: Record<NonNullable<HistoryEntry['launch']>, string> = { pledge: 'Launch pledge', withdraw: 'Launch withdrawal', exit: 'Launch exit' }

/** History's turbo entries: a bet or a claim on a round (never a launch, which goes through the same action codes). */
const isTurboEntry = (h: HistoryEntry) => !!h.turbo && !!h.market && (h.kind === 'turbo_bet' || h.kind === 'turbo_claim')

/** How often History reads again a round that was still open (it settles a few minutes after its close). */
const OPEN_ROUND_POLL_MS = 20_000

/**
 * The rounds of History's turbo entries, each read once when settled (again every 20 s while open and the page is
 * visible), four at a time; null when the API has none or could not be read.
 */
function useHistoryRounds(history: readonly HistoryEntry[]): ReadonlyMap<string, TurboRound | null> {
  const key = [...new Set(history.filter(isTurboEntry).map((h) => h.market as string))].join(',')
  const [rounds, setRounds] = useState<ReadonlyMap<string, TurboRound | null>>(new Map())
  const [tick, setTick] = useState(0)
  const seen = useRef(rounds)
  seen.current = rounds
  useEffect(() => {
    if (!key) return
    let live = true
    const todo = key.split(',').filter((id) => {
      const r = seen.current.get(id)
      return r === undefined || r?.status === 'active'
    })
    void (async () => {
      for (let i = 0; i < todo.length && live; i += 4) {
        await Promise.all(todo.slice(i, i + 4).map((id) =>
          readTurboRound(id)
            .then((r) => { if (live) setRounds((m) => new Map(m).set(id, r)) })
            .catch(() => { if (live) setRounds((m) => (m.has(id) ? m : new Map(m).set(id, null))) }),
        ))
      }
    })()
    return () => { live = false }
  }, [key, tick])
  const open = [...rounds.values()].some((r) => r?.status === 'active')
  useEffect(() => {
    if (!open) return
    const t = setInterval(() => { if (!document.hidden) setTick((x) => x + 1) }, OPEN_ROUND_POLL_MS)
    return () => clearInterval(t)
  }, [open])
  return rounds
}

const RESULT_LABEL: Record<TurboResult, string> = { win: 'Win', lose: 'Lose', refund: 'Refund', open: 'Open' }
const RESULT_STYLE: Record<TurboResult, string> = {
  win: 'bg-yes-500/10 text-yes-400 ring-yes-500/25',
  lose: 'bg-no-500/10 text-no-400 ring-no-500/25',
  refund: 'bg-orange-500/10 text-orange-300 ring-orange-500/25',
  open: 'bg-surface-700/30 text-surface-400 ring-surface-600/30',
}

/** Win, Lose, Refund or Open on a turbo entry: how its side of the round ended (nothing while the round is unread). */
function TurboResultBadge({ h, round }: { h: HistoryEntry; round: TurboRound | null | undefined }) {
  const res = turboResult(round, h.outcome === 2 ? 2 : 1, h.kind === 'turbo_bet' ? h.shares : 0n)
  if (!res) return null
  const title =
    res.result === 'win' ? `This side won${res.payout !== null ? `: the round pays ${formatUsdc(res.payout)}` : ''}.`
      : res.result === 'lose' ? 'This side lost: the stake is not paid back.'
        : res.result === 'refund' ? 'The round was cancelled: the stake is paid back.'
          : 'The round has not settled yet.'
  return (
    <span
      className={cn('ml-2 inline-flex items-center rounded-md px-1.5 py-0.5 align-middle text-[11px] font-semibold ring-1', RESULT_STYLE[res.result])}
      title={title}
      data-testid="turbo-result"
      data-result={res.result}
    >
      {RESULT_LABEL[res.result]}
    </span>
  )
}

export function History({ history, byId, multiTree, venues, rounds: given }: {
  history: HistoryEntry[]
  byId: Map<string, Market>
  multiTree: boolean
  venues: Map<string, VenueName>
  /** The turbo entries' rounds, by PDA (tests); read here when absent. */
  rounds?: ReadonlyMap<string, TurboRound | null>
}) {
  const read = useHistoryRounds(given ? [] : history)
  const rounds = given ?? read
  if (history.length === 0) return <p className="text-sm text-surface-400">Nothing yet. Your deposits and trades will be listed here, read from your own notes.</p>
  return (
    <ol className="divide-y divide-white/[0.04]">
      {history.map((h) => {
        const m = h.marketId && !h.venue ? byId.get(h.marketId) : undefined
        const v = h.venue && h.marketId ? venues.get(h.marketId) : undefined
        return (
          <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0">
              <p className="text-sm text-white">
                {h.launch ? LAUNCH_LABEL[h.launch] : KIND_LABEL[h.kind]}{' '}
                {!h.venue && h.side && h.shares > 0n && (
                  <>
                    {formatShares(h.shares)} <SideText side={h.side} />
                  </>
                )}
                {h.venue && h.shares > 0n && (
                  <>{formatShares(h.shares)} {venueSide(v, h.outcome)}</>
                )}
                {h.turbo && <>{turboSide(h.outcome)}{h.kind === 'turbo_bet' && h.shares > 0n && <>, stake {formatUsdc(h.shares)}</>}</>}
                {h.launch && <>{h.launch === 'pledge' ? 'on' : 'of a pledge on'} {launchSide(h.marketId ? venues.get(h.marketId)?.labels : undefined, h.outcome)}</>}
                {h.parlay && h.kind === 'parlay_buy' && h.shares > 0n && <>paying {formatUsdc(h.shares)} if every leg wins</>}
                {h.evidence && h.kind === 'evidence_commit' && h.shares > 0n && <>with a stake of {formatUsdc(h.shares)}</>}
                {(h.kind === 'deposit' || h.kind === 'withdraw') && formatUsdc(h.usdc)}
                {isTurboEntry(h) && <TurboResultBadge h={h} round={rounds.get(h.market as string)} />}
              </p>
              {m && <p className="truncate text-xs text-surface-500">{m.name}</p>}
              {h.venue && <p className="truncate text-xs text-surface-500">{venueMarketName(v, String(h.marketId))}</p>}
              {h.turbo && h.market && (
                <Link to={`/verify/turbo/${h.market}`} className="truncate text-xs text-surface-500 hover:text-brand-300">Turbo round {h.market.slice(0, 6)}…</Link>
              )}
              {h.launch && h.marketId && <p className="truncate text-xs text-surface-500">{venues.get(h.marketId)?.name ?? `Launch #${h.marketId}`}</p>}
              {h.parlay && <Link to="/my-parlays" className="truncate text-xs text-surface-500 hover:text-brand-300">My Parlays</Link>}
              {h.evidence && h.marketId && (() => {
                const id = evidenceMarketOf(h.marketId)
                return id ? (
                  <Link to={`/market/${id}`} className="block truncate text-xs text-surface-500 hover:text-brand-300">{venueMarketName(venues.get(id), id)}</Link>
                ) : null
              })()}
            </div>
            <div className="text-right">
              {TRADE_KINDS.includes(h.kind) && h.usdc > 0n && (
                <p className="text-sm tabular-nums text-surface-200">{PAID_IN.includes(h.kind) ? '−' : '+'}{formatUsdc(h.usdc)}</p>
              )}
              <p className="text-xs text-surface-500">
                <ExactTime t={h.t} relative />
                {multiTree && <span className="ml-1.5 font-mono text-surface-600">tree #{h.tree}</span>}
              </p>
              {h.signature && (
                <a
                  href={explorerTx(h.signature)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="View the transaction on Solana Explorer"
                  aria-label={`View transaction ${h.signature.slice(0, 8)} on Solana Explorer`}
                  className="text-xs text-surface-500 hover:text-brand-300"
                  data-testid="history-tx"
                >
                  tx <span className="font-mono">{h.signature.slice(0, 8)}…</span>
                </a>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

// ------------------------------------------------------------------ privacy

export function Disclosure({ notes, multiTree }: { notes: OwnedNote[]; multiTree: boolean }) {
  const vault = useVault()
  const [confirm, setConfirm] = useState(false)
  const live = notes.filter((n) => n.status === 'unspent' && n.amount > 0n)
  return (
    <Card title="Disclose a note">
      <p className="mb-4 text-sm text-surface-300">
        Prove a note to anyone (an auditor, an exchange, a tax adviser) without giving them your keys. They check it on the{' '}
        <Link to="/verify" className="text-brand-400 hover:text-brand-300">verify page</Link> against the chain.
      </p>
      {live.length > 0 ? (
        <ul className="mb-4 divide-y divide-white/[0.04]">
          {live.map((n) => (
            <li key={`${n.tree}:${n.index}`} className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-sm text-white">
                {n.kind === 1 ? formatUsdc(n.amount) : n.kind === 3 ? <>{formatShares(n.amount)} LP units</> : n.kind === 6 ? <>{formatShares(n.amount)} shares, outcome {n.sub}</> : n.kind === KIND.EVIDENCE ? <>{formatUsdc(n.amount)} evidence stake</> : <>{formatShares(n.amount)} <SideText side={n.sub === 2 ? 'no' : 'yes'} /></>}
                <span className="ml-2 font-mono text-xs text-surface-500">
                  {multiTree || n.tree > 0 ? `tree #${n.tree} · ` : ''}leaf {n.index}
                </span>
              </span>
              <button
                onClick={() => void vault.receipt(n).then((r) => download(`veiled-receipt-tree-${n.tree}-leaf-${n.index}.json`, r))}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-surface-300 hover:text-white hover:bg-white/[0.05] transition-colors"
              >
                <Download aria-hidden className="h-3.5 w-3.5" /> Receipt
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-xs text-surface-500">No unspent notes to disclose.</p>
      )}
      <button
        onClick={() => setConfirm(true)}
        className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-white/[0.04] border border-white/10 text-sm text-surface-200 hover:bg-white/[0.08] transition-colors"
      >
        <FileKey2 aria-hidden className="h-4 w-4" /> Export full history (viewing key)
      </button>
      <Dialog open={confirm} onOpenChange={setConfirm} title="Export your viewing key?" description="A file that lets its holder read your full private history.">
        <ul className="mb-5 list-disc space-y-1.5 pl-5 text-sm text-surface-300">
          <li>It shows every deposit, trade and balance of this wallet in the pool, past and future.</li>
          <li>It cannot spend, trade or withdraw anything.</li>
          <li>It cannot be revoked. Share it only with someone you would show your statements to.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <button onClick={() => setConfirm(false)} className="px-4 py-2 rounded-lg text-sm text-surface-300 hover:bg-white/[0.05]">Cancel</button>
          <button
            onClick={() => {
              void vault.viewingKey().then((vk) => download('veiled-viewing-key.json', vk))
              setConfirm(false)
            }}
            className="px-4 py-2 rounded-lg bg-brand-500 text-sm font-medium text-on-accent hover:bg-brand-600"
          >
            Download
          </button>
        </div>
      </Dialog>
    </Card>
  )
}

/**
 * The wallet's public footprint: its deposits and withdrawals. The API's dossier lists pool events where it has them;
 * otherwise the same events come from this wallet's own notes (a deposit and a withdrawal are public on chain anyway,
 * with the wallet's address).
 */
export function PublicFootprint({ wallet, history }: { wallet: string; history: HistoryEntry[] }) {
  const { data: dossier, isLoading } = useRadarWallet(wallet)
  const own = useMemo(
    () =>
      history
        // A withdrawal's amount is known only when the indexer lists the pair's nullifiers.
        .filter((h) => h.kind === 'deposit' || (h.kind === 'withdraw' && h.usdc > 0n))
        .map((h) => ({ kind: h.kind === 'deposit' ? ('deposit' as const) : ('withdraw' as const), amount: Number(h.usdc), t: h.t, signature: h.signature ?? h.id })),
    [history],
  )
  const events = dossier && dossier.poolEvents.length > 0 ? dossier.poolEvents : own
  return (
    <Card title="What the chain shows about this wallet">
      {isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : events.length === 0 ? (
        <p className="text-sm text-surface-400">No deposits or withdrawals yet. When you make one, it appears here, because it is public.</p>
      ) : (
        <ul className="divide-y divide-white/[0.04] text-sm tabular-nums">
          {events.slice(0, 8).map((e) => (
            <li key={e.signature} className="flex justify-between gap-3 py-2">
              <span className="text-white">
                {e.kind === 'deposit' ? 'Deposited' : own.some((o) => o.signature === e.signature) ? 'Withdrew (relayer fee included)' : 'Received'} {formatUsdc(e.amount)}
              </span>
              {e.t > 0 ? (
                <span className="text-surface-500">{relativeTime(e.t)}</span>
              ) : (
                <a className="text-surface-500 underline-offset-2 hover:underline" href={explorerTx(e.signature)} target="_blank" rel="noreferrer">
                  {e.signature.slice(0, 8)}…
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-surface-500">
        Your positions are not on this list: on chain they belong to the Veiled pool.
        {FEATURES.pmamm && (
          <>
            {' '}
            <Link to={`/radar?wallet=${wallet}`} className="text-brand-400 hover:text-brand-300">See your Radar dossier</Link>
          </>
        )}
      </p>
    </Card>
  )
}
