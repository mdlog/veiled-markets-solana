// The private account read from the engine's notes: positions, history, receipts (disclosure) and the wallet's public
// footprint. The Portfolio page (pages/MyBets.tsx) shows it under the private balance once the vault is unlocked.
//
// NEAR-origin: web/src/pages/Portfolio.tsx (Positions, History, Disclosure, PublicFootprint), re-skinned in this
// app's design system. The NEAR app read its positions from bet records in browser storage; these are read from the
// notes themselves, so they are the same in any browser the wallet unlocks.
import { Download, FileKey2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { formatCents, formatShares, formatUsdc, relativeTime } from '@/lib/solana/format'
import { explorerTx } from '@/lib/solana/explorer'
import type { HistoryEntry, OwnedNote, PositionView } from '@/lib/solana/engine'
import { useMarkets, useRadarWallet } from '@/lib/solana/market-hooks'
import type { Market } from '@/lib/solana/types'
import { useVault } from '@/lib/solana/vault'
import { FEATURES, KIND } from '@/lib/solana/config'
import { listVenueMarkets, venueDisplay } from '@/lib/solana/venue'
import { claimTurbo, readTurboRound, sideName, turboDue, type TurboDue } from '@/lib/solana/turbo'
import { claimEvidence, evidenceDue, evidenceMarketOf, findEvidenceItem, readEvidenceClaim, VERDICT_LABEL, type EvidenceDue, type EvidenceItem, type EvidencePot } from '@/lib/solana/evidence'
import { usePrivateConfig } from '@/lib/solana/mode'
import type { VenueMarketSummary } from '@/lib/solana/venue'
import { explainError } from '@/lib/solana/errors'
import type { PrivateStep } from '@/lib/solana/private'
import { useBetsStore } from '@/lib/store'
import { Dialog } from './Dialog'
import { SideText } from './market-bits'
import { Skeleton } from './primitives'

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

/** A venue market as Portfolio names it: its question, outcome labels and prices (kinds 3 and 6 carry its id). */
export interface VenueName {
  id: string
  name: string
  labels: string[]
  prices: number[]
}

/** The venue markets by decimal id, for naming venue notes (empty while the venue flag is off). */
export function useVenueNames(): Map<string, VenueName> {
  const [names, setNames] = useState<Map<string, VenueName>>(new Map())
  useEffect(() => {
    if (!FEATURES.venueMarkets) return
    let live = true
    listVenueMarkets()
      .then((list) => {
        if (!live) return
        setNames(new Map(list.map((m) => {
          const d = venueDisplay(m)
          return [m.market_id, { id: m.market_id, name: d.question, labels: d.labels, prices: m.prices }]
        })))
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [])
  return names
}

/** "Outcome label" for a venue share note, "LP units" for an LP note. */
const venueSide = (v: VenueName | undefined, outcome: number | undefined) =>
  !outcome ? 'LP units' : (v?.labels[outcome - 1] ?? `Outcome ${outcome}`)

function Positions({ positions, byId, venues }: { positions: PositionView[]; byId: Map<string, Market>; venues: Map<string, VenueName> }) {
  if (positions.length === 0) {
    return (
      <p className="text-sm text-surface-400">
        No private positions yet. Buy YES or NO in any market open for private trading; the position lives in your notes and
        nowhere else. <Link to="/dashboard" className="text-brand-400 hover:text-brand-300">Browse markets</Link>
      </p>
    )
  }
  return (
    <div className="-mx-6 overflow-x-auto px-6">
      <table className="w-full min-w-[560px] text-left">
        <caption className="sr-only">Your private positions</caption>
        <thead>
          <tr className="border-b border-white/[0.06] text-2xs uppercase tracking-wider text-surface-500">
            <th scope="col" className="py-2 pr-3 font-semibold">Market</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Side</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Shares</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Price</th>
            <th scope="col" className="py-2 text-right font-semibold">Value</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            if (p.kind === KIND.TURBO) return <TurboRow key={`${p.kind}:${p.marketId}:${p.outcome}`} p={p} />
            if (p.kind === KIND.EVIDENCE) return <EvidenceRow key={`${p.kind}:${p.marketId}`} p={p} venues={venues} />
            if (p.kind === KIND.PARLAY) {
              return (
                <tr key={`${p.kind}:${p.marketId}:${p.outcome}`} className="border-b border-white/[0.04] align-top">
                  <th scope="row" className="py-3 pr-3 font-normal">
                    <Link to="/my-parlays" className="text-sm text-white hover:text-brand-300">
                      Parlay ticket {(p.market ?? '').slice(0, 6)}…
                    </Link>
                    <p className="mt-1 text-xs text-surface-500">Claim it from My Parlays once every leg is final.</p>
                  </th>
                  <td className="py-3 pr-3 text-sm text-surface-200">Ticket</td>
                  <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-white">{formatUsdc(p.shares)}</td>
                  <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-surface-300">n/a</td>
                  <td className="py-3 text-right font-mono text-sm tabular-nums text-surface-300">n/a</td>
                </tr>
              )
            }
            if (p.kind) {
              const v = venues.get(p.marketId)
              const price = p.outcome ? (v?.prices[p.outcome - 1] ?? null) : null
              return (
                <tr key={`${p.kind}:${p.marketId}:${p.outcome}`} className="border-b border-white/[0.04] align-top">
                  <th scope="row" className="py-3 pr-3 font-normal">
                    <Link to={`/market/${p.marketId}`} className="text-sm text-white hover:text-brand-300">{v?.name ?? `Venue market #${p.marketId}`}</Link>
                  </th>
                  <td className="py-3 pr-3 text-sm text-surface-200">{venueSide(v, p.outcome)}</td>
                  <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-white">{formatShares(p.shares)}</td>
                  <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-surface-300">{price === null ? 'n/a' : formatCents(price)}</td>
                  <td className="py-3 text-right font-mono text-sm tabular-nums text-white">{price === null ? 'n/a' : formatUsdc(Number(p.shares) * price)}</td>
                </tr>
              )
            }
            const m = byId.get(p.marketId)
            const price = priceOf(m, p.side)
            const settled = m?.resolved
            const won = settled && ((m.winningSide === 1 && p.side === 'yes') || (m.winningSide === 2 && p.side === 'no'))
            return (
              <tr key={`${p.marketId}:${p.side}`} className="border-b border-white/[0.04] align-top">
                <th scope="row" className="py-3 pr-3 font-normal">
                  {m ? (
                    <Link to={`/market/${m.address}`} className="text-sm text-white hover:text-brand-300">{m.name}</Link>
                  ) : (
                    <span className="font-mono text-xs text-surface-400">market #{p.marketId}</span>
                  )}
                  {settled && (
                    <p className={cn('mt-1 text-xs', won ? 'text-yes-400' : 'text-surface-500')}>
                      {won ? 'Won. Redeem from the market page.' : 'Settled at 0.'}
                    </p>
                  )}
                </th>
                <td className="py-3 pr-3 text-sm"><SideText side={p.side} /></td>
                <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-white">{formatShares(p.shares)}</td>
                <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-surface-300">{price === null ? 'n/a' : formatCents(price)}</td>
                <td className="py-3 text-right font-mono text-sm tabular-nums text-white">{price === null ? 'n/a' : formatUsdc(Number(p.shares) * price)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const KIND_LABEL: Record<HistoryEntry['kind'], string> = {
  deposit: 'Deposit', buy: 'Bought', sell: 'Sold', redeem: 'Redeemed', withdraw: 'Withdrew',
  refund: 'Refunded', lp_add: 'Added liquidity', lp_withdraw: 'Withdrew liquidity', create: 'Created market',
  turbo_bet: 'Turbo bet', turbo_claim: 'Turbo claim', parlay_buy: 'Parlay ticket', parlay_claim: 'Parlay claim',
  evidence_commit: 'Sent evidence', evidence_claim: 'Evidence claim',
}
/** Entries that moved USDC into or out of a position: the amount is shown on the right. */
const TRADE_KINDS: readonly HistoryEntry['kind'][] = ['buy', 'sell', 'redeem', 'refund', 'lp_add', 'lp_withdraw', 'create', 'turbo_bet', 'turbo_claim', 'parlay_buy', 'parlay_claim', 'evidence_commit', 'evidence_claim']
const PAID_IN: readonly HistoryEntry['kind'][] = ['buy', 'lp_add', 'create', 'turbo_bet', 'parlay_buy', 'evidence_commit']
const turboSide = (outcome: number | undefined) => (outcome === 2 ? 'DOWN' : 'UP')

const CLAIM_STEP: Record<PrivateStep, string> = {
  unlocking: 'Unlocking your notes…', syncing: 'Reading your notes…', merging: 'Merging notes…',
  proving: 'Proving in this browser…', relaying: 'Relaying (the wallet signs nothing)…', done: 'Confirmed.',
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
 * A turbo stake (kind 4) in the private positions: what the round owes it now (won, refunded, lost or still open),
 * and the private claim right here (TURBO_CLAIM 13, proved in this browser and relayed) once it is settled.
 */
function TurboRow({ p }: { p: PositionView }) {
  const vault = useVault()
  const round = p.market ?? ''
  const side = p.outcome === 2 ? 2 : 1
  const [r, setR] = useState<Awaited<ReturnType<typeof readTurboRound>>>(null)
  const [step, setStep] = useState<PrivateStep | null>(null)
  const [claimed, setClaimed] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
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

  const claim = async () => {
    setError(null)
    setStep('unlocking')
    try {
      const res = await claimTurbo({ round, side: sideName(side), onStep: setStep })
      setClaimed(res.txHash)
      // The bet records of this side are paid: My Bets stops offering the claim.
      const bets = useBetsStore.getState()
      for (const b of bets.userBets) {
        if (b.marketId === round && b.outcome === (side === 2 ? 'down' : 'up') && !b.claimed) bets.markBetClaimed(b.id)
      }
      void vault.refresh()
    } catch (e) {
      const x = explainError(e)
      setError([x.title, x.next].filter(Boolean).join(' '))
    } finally {
      setStep(null)
    }
  }

  return (
    <tr className="border-b border-white/[0.04] align-top" data-testid="turbo-position" data-round={round} data-state={claimed ? 'claimed' : due.state}>
      <th scope="row" className="py-3 pr-3 font-normal">
        <Link to={`/verify/turbo/${round}`} className="text-sm text-white hover:text-brand-300">
          {r ? `${r.symbol} turbo round` : 'Turbo round'} {round.slice(0, 6)}…
        </Link>
        <p className={cn('mt-1 text-xs', due.state === 'won' ? 'text-yes-400' : due.state === 'refund' ? 'text-orange-300' : 'text-surface-500')}>
          {claimed ? 'Claimed: the USDC is in your private balance.' : dueText(due, r?.close_ts ?? null)}
        </p>
        {!claimed && (due.state === 'won' || due.state === 'refund') && (
          <button
            type="button"
            onClick={claim}
            disabled={step !== null}
            className="mt-2 rounded-lg bg-yes-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-yes-400 disabled:opacity-60"
          >
            {step ? CLAIM_STEP[step] : due.state === 'won' ? `Claim ${formatUsdc(due.amount ?? 0n)}` : 'Claim refund'}
          </button>
        )}
        {claimed && (
          <a href={explorerTx(claimed)} target="_blank" rel="noopener noreferrer" className="mt-1 block text-xs text-brand-400 hover:text-brand-300">
            View the relayed claim
          </a>
        )}
        {error && <p role="alert" className="mt-1 text-xs text-no-400">{error}</p>}
      </th>
      <td className="py-3 pr-3 text-sm text-surface-200">{turboSide(p.outcome)}</td>
      <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-white">{formatUsdc(p.shares)}</td>
      <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-surface-300">n/a</td>
      <td className="py-3 text-right font-mono text-sm tabular-nums text-surface-300">{due.amount === null ? 'n/a' : formatUsdc(due.amount)}</td>
    </tr>
  )
}

/** What an evidence row says its stake is owed, in words. */
function evidenceDueText(due: EvidenceDue | null, labels: string[]): string {
  if (!due) return 'Reading the pot…'
  switch (due.state) {
    case 'claim': return `Resolved: your evidence pays ${formatUsdc(due.pay)}.`
    case 'refund': return 'Cancelled market: your stake comes back.'
    case 'lost': return 'Lost: nothing to claim.'
    case 'claimed': return 'Claimed.'
    case 'open':
    case 'waiting': {
      const each = due.perOutcome.map((x, i) => `${labels[i] ?? `Outcome ${i + 1}`} ${formatUsdc(x)}`).join(', ')
      return `${due.state === 'open' ? 'If it resolved now' : 'Waiting for the result'}, it would pay: ${each}.`
    }
  }
}

/**
 * An evidence stake (kind 7: asset = the item id, leaf market = the EvidenceItem PDA) in the private positions: what it
 * would pay for each outcome while the market is open, then the private claim here (EVIDENCE_CLAIM 17, proved in this
 * browser and relayed) once the market is resolved or cancelled. A payout that does not exceed the relayer fee cannot
 * be claimed (the pool refuses it), so the row says so instead of offering a claim.
 */
function EvidenceRow({ p, venues }: { p: PositionView; venues: Map<string, VenueName> }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const itemId = p.marketId
  const [found, setFound] = useState<{ marketId: string; pot: EvidencePot; item: EvidenceItem } | null>(null)
  const [market, setMarket] = useState<Pick<VenueMarketSummary, 'status' | 'winner'> | null>(null)
  // The relayer's claim quote, once the market is final: its fee and what arrives (the payout less the fee).
  const [quoted, setQuoted] = useState<{ receive: bigint; fee: bigint } | null>(null)
  const [step, setStep] = useState<PrivateStep | null>(null)
  const [claimed, setClaimed] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fee = quoted?.fee ?? BigInt(cfg?.minFee ?? 0)
  const due = found && market ? evidenceDue(found.item, found.pot, market, fee) : null
  const final = due !== null && due.state !== 'open' && due.state !== 'waiting'
  const payable = due?.state === 'claim' || due?.state === 'refund'
  useEffect(() => {
    if (!payable || !found || quoted) return
    let live = true
    void readEvidenceClaim(itemId, found.item.stake).then((q) => live && setQuoted(q)).catch(() => undefined)
    return () => { live = false }
  }, [payable, found, quoted, itemId])
  useEffect(() => {
    if (final) return
    let live = true
    const read = async () => {
      const f = await findEvidenceItem(itemId).catch(() => null)
      if (!live || !f?.view.pot) return
      setFound({ marketId: f.marketId, pot: f.view.pot, item: f.item })
      const m = (await listVenueMarkets().catch(() => [])).find((x) => x.market_id === f.marketId)
      if (live && m) setMarket({ status: m.status, winner: m.winner })
    }
    void read()
    // Until the market is final: a resolution takes minutes on the demo venue, days on devnet.
    const t = setInterval(() => void read(), 10_000)
    return () => { live = false; clearInterval(t) }
  }, [itemId, final])

  const marketId = found?.marketId ?? evidenceMarketOf(itemId)
  const v = marketId ? venues.get(marketId) : undefined
  const labels = v?.labels ?? []
  const claimable = !claimed && (due?.state === 'claim' || due?.state === 'refund')

  const claim = async () => {
    setError(null)
    setStep('unlocking')
    try {
      const res = await claimEvidence({ asset: BigInt(itemId) }, { fee, onStep: setStep })
      setClaimed(res.tx)
      void vault.refresh()
    } catch (e) {
      const x = explainError(e)
      setError([x.title, x.next].filter(Boolean).join(' '))
    } finally {
      setStep(null)
    }
  }

  const tone = claimed || due?.state === 'claim' ? 'text-yes-400' : due?.state === 'refund' ? 'text-orange-300' : 'text-surface-500'
  return (
    <tr className="border-b border-white/[0.04] align-top" data-testid="evidence-position" data-item={itemId} data-state={claimed ? 'claimed' : (due?.state ?? 'unknown')}>
      <th scope="row" className="py-3 pr-3 font-normal">
        {marketId ? (
          <Link to={`/market/${marketId}`} className="text-sm text-white hover:text-brand-300">{v?.name ?? `Venue market #${marketId}`}</Link>
        ) : (
          <span className="text-sm text-white">Evidence item {itemId.slice(0, 8)}…</span>
        )}
        {found && (
          <p className="mt-0.5 text-xs text-surface-400">
            Evidence #{found.item.index}: {VERDICT_LABEL[found.item.verdict].toLowerCase()}
          </p>
        )}
        <p className={cn('mt-1 text-xs', tone)}>
          {claimed ? 'Claimed: the USDC is in your private balance.' : evidenceDueText(due, labels)}
        </p>
        {claimable && due && 'receive' in due && (
          <button
            type="button"
            onClick={claim}
            disabled={step !== null}
            className="mt-2 rounded-lg bg-yes-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-yes-400 disabled:opacity-60"
          >
            {step ? CLAIM_STEP[step] : `Claim ${formatUsdc(quoted?.receive ?? due.receive)}`}
          </button>
        )}
        {claimed && (
          <a href={explorerTx(claimed)} target="_blank" rel="noopener noreferrer" className="mt-1 block text-xs text-brand-400 hover:text-brand-300">
            View the relayed claim
          </a>
        )}
        {error && <p role="alert" className="mt-1 text-xs text-no-400">{error}</p>}
      </th>
      <td className="py-3 pr-3 text-sm text-surface-200">Evidence stake</td>
      <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-white">{formatUsdc(p.shares)}</td>
      <td className="py-3 pr-3 text-right font-mono text-sm tabular-nums text-surface-300">n/a</td>
      <td className="py-3 text-right font-mono text-sm tabular-nums text-surface-300">{due && 'pay' in due ? formatUsdc(due.pay) : 'n/a'}</td>
    </tr>
  )
}

function History({ history, byId, multiTree, venues }: { history: HistoryEntry[]; byId: Map<string, Market>; multiTree: boolean; venues: Map<string, VenueName> }) {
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
                {KIND_LABEL[h.kind]}{' '}
                {!h.venue && h.side && h.shares > 0n && (
                  <>
                    {formatShares(h.shares)} <SideText side={h.side} />
                  </>
                )}
                {h.venue && h.shares > 0n && (
                  <>{formatShares(h.shares)} {venueSide(v, h.outcome)}</>
                )}
                {h.turbo && <>{turboSide(h.outcome)}{h.kind === 'turbo_bet' && h.shares > 0n && <>, stake {formatUsdc(h.shares)}</>}</>}
                {h.parlay && h.kind === 'parlay_buy' && h.shares > 0n && <>paying {formatUsdc(h.shares)} if every leg wins</>}
                {h.evidence && h.kind === 'evidence_commit' && h.shares > 0n && <>with a stake of {formatUsdc(h.shares)}</>}
                {(h.kind === 'deposit' || h.kind === 'withdraw') && formatUsdc(h.usdc)}
              </p>
              {m && <p className="truncate text-xs text-surface-500">{m.name}</p>}
              {h.venue && <p className="truncate text-xs text-surface-500">{v?.name ?? `Venue market #${h.marketId}`}</p>}
              {h.turbo && h.market && (
                <Link to={`/verify/turbo/${h.market}`} className="truncate text-xs text-surface-500 hover:text-brand-300">Turbo round {h.market.slice(0, 6)}…</Link>
              )}
              {h.parlay && <Link to="/my-parlays" className="truncate text-xs text-surface-500 hover:text-brand-300">My Parlays</Link>}
              {h.evidence && h.marketId && (() => {
                const id = evidenceMarketOf(h.marketId)
                return id ? (
                  <Link to={`/market/${id}`} className="block truncate text-xs text-surface-500 hover:text-brand-300">{venues.get(id)?.name ?? `Venue market #${id}`}</Link>
                ) : null
              })()}
            </div>
            <div className="text-right">
              {TRADE_KINDS.includes(h.kind) && h.usdc > 0n && (
                <p className="font-mono text-sm tabular-nums text-surface-300">{PAID_IN.includes(h.kind) ? '−' : '+'}{formatUsdc(h.usdc)}</p>
              )}
              <p className="text-xs text-surface-500">
                {h.t ? relativeTime(h.t) : `leaf ${h.leafIndex}`}
                {multiTree && <span className="ml-1.5 font-mono text-surface-600">tree #{h.tree}</span>}
              </p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function Disclosure({ notes, multiTree }: { notes: OwnedNote[]; multiTree: boolean }) {
  const vault = useVault()
  const [confirm, setConfirm] = useState(false)
  const live = notes.filter((n) => n.status === 'unspent' && n.amount > 0n)
  return (
    <Card title="Disclose">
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
            className="px-4 py-2 rounded-lg bg-brand-500 text-sm font-medium text-white hover:bg-brand-600"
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
function PublicFootprint({ wallet, history }: { wallet: string; history: HistoryEntry[] }) {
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
        <ul className="divide-y divide-white/[0.04] font-mono text-sm">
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
        Your positions are not on this list: on chain they belong to the Veiled pool.{' '}
        <Link to={`/radar?wallet=${wallet}`} className="text-brand-400 hover:text-brand-300">See your Radar dossier</Link>
      </p>
    </Card>
  )
}

/** The unlocked private account: renders nothing until the vault holds a snapshot. */
export function PrivateAccount() {
  const vault = useVault()
  const { markets } = useMarkets()
  const byId = useMemo(() => new Map((markets ?? []).map((m) => [m.marketId, m])), [markets])
  const venues = useVenueNames()
  const snap = vault.snapshot
  if (vault.status !== 'ready' || !snap) return null
  const multiTree = snap.trees.length > 1
  return (
    <div className="space-y-6 mb-8">
      <Card title="Private positions" label="Private positions">
        <Positions positions={snap.positions} byId={byId} venues={venues} />
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Private history">
          <History history={snap.history} byId={byId} multiTree={multiTree} venues={venues} />
        </Card>
        <Disclosure notes={snap.notes} multiTree={multiTree} />
      </div>
      {vault.wallet && <PublicFootprint wallet={vault.wallet} history={snap.history} />}
    </div>
  )
}
