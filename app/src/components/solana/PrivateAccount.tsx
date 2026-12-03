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
            if (p.kind === KIND.TURBO || p.kind === KIND.PARLAY) {
              const turbo = p.kind === KIND.TURBO
              return (
                <tr key={`${p.kind}:${p.marketId}:${p.outcome}`} className="border-b border-white/[0.04] align-top">
                  <th scope="row" className="py-3 pr-3 font-normal">
                    <Link to={turbo ? `/verify/turbo/${p.market ?? ''}` : '/my-parlays'} className="text-sm text-white hover:text-brand-300">
                      {turbo ? `Turbo round ${(p.market ?? '').slice(0, 6)}…` : `Parlay ticket ${(p.market ?? '').slice(0, 6)}…`}
                    </Link>
                    <p className="mt-1 text-xs text-surface-500">{turbo ? 'Claim or refund it from My Bets once the round settles.' : 'Claim it from My Parlays once every leg is final.'}</p>
                  </th>
                  <td className="py-3 pr-3 text-sm text-surface-200">{turbo ? turboSide(p.outcome) : 'Ticket'}</td>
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
}
/** Entries that moved USDC into or out of a position: the amount is shown on the right. */
const TRADE_KINDS: readonly HistoryEntry['kind'][] = ['buy', 'sell', 'redeem', 'refund', 'lp_add', 'lp_withdraw', 'create', 'turbo_bet', 'turbo_claim', 'parlay_buy', 'parlay_claim']
const PAID_IN: readonly HistoryEntry['kind'][] = ['buy', 'lp_add', 'create', 'turbo_bet', 'parlay_buy']
const turboSide = (outcome: number | undefined) => (outcome === 2 ? 'DOWN' : 'UP')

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
                {(h.kind === 'deposit' || h.kind === 'withdraw') && formatUsdc(h.usdc)}
              </p>
              {m && <p className="truncate text-xs text-surface-500">{m.name}</p>}
              {h.venue && <p className="truncate text-xs text-surface-500">{v?.name ?? `Venue market #${h.marketId}`}</p>}
              {h.turbo && h.market && (
                <Link to={`/verify/turbo/${h.market}`} className="truncate text-xs text-surface-500 hover:text-brand-300">Turbo round {h.market.slice(0, 6)}…</Link>
              )}
              {h.parlay && <Link to="/my-parlays" className="truncate text-xs text-surface-500 hover:text-brand-300">My Parlays</Link>}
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
                {n.kind === 1 ? formatUsdc(n.amount) : n.kind === 3 ? <>{formatShares(n.amount)} LP units</> : n.kind === 6 ? <>{formatShares(n.amount)} shares, outcome {n.sub}</> : <>{formatShares(n.amount)} <SideText side={n.sub === 2 ? 'no' : 'yes'} /></>}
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
