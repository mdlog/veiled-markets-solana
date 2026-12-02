import { Download, FileKey2, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Page, PageHeader } from '@/components/AppShell'
import { Dialog } from '@/components/Dialog'
import { DepositDialog, WithdrawDialog } from '@/components/FundsDialogs'
import { SideText } from '@/components/market-bits'
import { Button, EmptyState, HandPanel, Notice, RecordPanel, Skeleton, Veil, VisibilityTag } from '@/components/primitives'
import { useMarkets, useRadarWallet } from '@/data/hooks'
import type { Market } from '@/data/types'
import { cn } from '@/lib/cn'
import { formatCents, formatShares, formatUsdc, relativeTime } from '@/lib/format'
import type { HistoryEntry, OwnedNote, PositionView } from '@/private/engine'
import { useVault } from '@/private/vault'
import { UnlockGate } from '@/components/UnlockGate'
import { Address } from '@/components/Address'
import { explorerTx } from '@/lib/explorer'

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

function Positions({ positions, byId }: { positions: PositionView[]; byId: Map<string, Market> }) {
  if (positions.length === 0) {
    return (
      <EmptyState
        title="No positions yet"
        body="Buy YES or NO in any market open for private trading. The position lives here and nowhere else."
        action={<Button asChild size="sm"><Link to="/markets">Browse markets</Link></Button>}
      />
    )
  }
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[560px] text-left">
        <caption className="sr-only">Your private positions</caption>
        <thead>
          <tr className="border-b border-lamp/15 font-mono text-tag uppercase text-muted">
            <th scope="col" className="py-2 pr-3 font-semibold">Market</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Side</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Shares</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Price</th>
            <th scope="col" className="py-2 text-right font-semibold">Value</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            const m = byId.get(p.marketId)
            const price = priceOf(m, p.side)
            const settled = m?.resolved
            const won = settled && ((m.winningSide === 1 && p.side === 'yes') || (m.winningSide === 2 && p.side === 'no'))
            return (
              <tr key={`${p.marketId}:${p.side}`} className="border-b border-line/60 align-top">
                <th scope="row" className="py-3 pr-3 font-normal">
                  {m ? (
                    <Link to={`/markets/${m.address}`} className="text-body-sm text-ivory hover:text-lamp">{m.name}</Link>
                  ) : (
                    <span className="font-mono text-ledger text-muted">market #{p.marketId}</span>
                  )}
                  {settled && (
                    <p className={cn('mt-1 text-caption', won ? 'text-yes' : 'text-muted')}>
                      {won ? 'Won. Redeem from the market page.' : 'Settled at 0.'}
                    </p>
                  )}
                </th>
                <td className="py-3 pr-3"><SideText side={p.side} /></td>
                <td className="py-3 pr-3 text-right font-mono text-ledger tabular text-ivory">{formatShares(p.shares)}</td>
                <td className="py-3 pr-3 text-right font-mono text-ledger tabular text-text">{price === null ? 'n/a' : formatCents(price)}</td>
                <td className="py-3 text-right font-serif text-[1.25rem] text-ivory">{price === null ? 'n/a' : formatUsdc(Number(p.shares) * price)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const KIND_LABEL: Record<HistoryEntry['kind'], string> = { deposit: 'Deposit', buy: 'Bought', sell: 'Sold', redeem: 'Redeemed', withdraw: 'Withdrew' }

function History({ history, byId, multiTree }: { history: HistoryEntry[]; byId: Map<string, Market>; multiTree: boolean }) {
  if (history.length === 0) return <p className="text-body-sm text-muted">Nothing yet. Your deposits and trades will be listed here, read from your own notes.</p>
  return (
    <ol className="divide-y divide-line/60">
      {history.map((h) => {
        const m = h.marketId ? byId.get(h.marketId) : undefined
        return (
          <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0">
              <p className="text-body-sm text-ivory">
                {KIND_LABEL[h.kind]}{' '}
                {h.side && h.shares > 0n && (
                  <>
                    {formatShares(h.shares)} <SideText side={h.side} />
                  </>
                )}
                {(h.kind === 'deposit' || h.kind === 'withdraw') && formatUsdc(h.usdc)}
              </p>
              {m && <p className="truncate text-caption text-muted">{m.name}</p>}
            </div>
            <div className="text-right">
              {(h.kind === 'buy' || h.kind === 'sell' || h.kind === 'redeem') && h.usdc > 0n && (
                <p className="font-mono text-ledger tabular text-text">{h.kind === 'buy' ? '−' : '+'}{formatUsdc(h.usdc)}</p>
              )}
              <p className="text-caption text-muted">
                {h.t ? relativeTime(h.t) : `leaf ${h.leafIndex}`}
                {multiTree && <span className="ml-1.5 font-mono text-faint">tree #{h.tree}</span>}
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
  const live = notes.filter((n) => !n.spent && n.amount > 0n)
  return (
    <HandPanel title="Disclose">
      <p className="mb-4 text-body-sm text-text">
        Prove a note to anyone (an auditor, an exchange, a tax adviser) without giving them your keys. They check it on the{' '}
        <Link to="/verify" className="text-day hover:underline">verify page</Link> against the chain.
      </p>
      {live.length > 0 ? (
        <ul className="mb-4 divide-y divide-line/60">
          {live.map((n) => (
            <li key={`${n.tree}:${n.index}`} className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-body-sm text-ivory">
                {n.kind === 1 ? formatUsdc(n.amount) : <>{formatShares(n.amount)} <SideText side={n.sub === 2 ? 'no' : 'yes'} /></>}
                <span className="ml-2 font-mono text-caption text-muted">
                  {multiTree || n.tree > 0 ? `tree #${n.tree} · ` : ''}leaf {n.index}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void vault.receipt(n).then((r) => download(`veiled-receipt-tree-${n.tree}-leaf-${n.index}.json`, r))}
              >
                <Download aria-hidden className="h-3.5 w-3.5" /> Receipt
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-caption text-muted">No unspent notes to disclose.</p>
      )}
      <Button variant="secondary" size="sm" onClick={() => setConfirm(true)}>
        <FileKey2 aria-hidden className="h-4 w-4" /> Export full history (viewing key)
      </Button>
      <Dialog open={confirm} onOpenChange={setConfirm} title="Export your viewing key?" description="A file that lets its holder read your full private history.">
        <ul className="mb-5 list-disc space-y-1.5 pl-5 text-body-sm text-text">
          <li>It shows every deposit, trade and balance of this wallet in the pool, past and future.</li>
          <li>It cannot spend, trade or withdraw anything.</li>
          <li>It cannot be revoked. Share it only with someone you would show your statements to.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              void vault.viewingKey().then((vk) => download('veiled-viewing-key.json', vk))
              setConfirm(false)
            }}
          >
            Download
          </Button>
        </div>
      </Dialog>
    </HandPanel>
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
  const data = dossier && dossier.poolEvents.length === 0 && own.length > 0 ? { ...dossier, poolEvents: own } : dossier
  return (
    <RecordPanel title="What the chain shows about this wallet">
      {isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : !data || data.poolEvents.length === 0 ? (
        <p className="text-body-sm text-muted">No deposits or withdrawals yet. When you make one, it appears here, because it is public.</p>
      ) : (
        <ul className="divide-y divide-line/60 font-mono text-ledger">
          {data.poolEvents.slice(0, 8).map((e) => (
            <li key={e.signature} className="flex justify-between gap-3 py-2">
              <span className="text-ivory">
                {e.kind === 'deposit' ? 'Deposited' : own.some((o) => o.signature === e.signature) ? 'Withdrew (relayer fee included)' : 'Received'} {formatUsdc(e.amount)}
              </span>
              {e.t > 0 ? (
                <span className="text-muted">{relativeTime(e.t)}</span>
              ) : (
                <a className="text-muted underline-offset-2 hover:underline" href={explorerTx(e.signature)} target="_blank" rel="noreferrer">
                  {e.signature.slice(0, 8)}…
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-caption text-muted">
        Your positions are not on this list: on chain they belong to the Veiled pool.{' '}
        <Link to={`/radar?wallet=${wallet}`} className="text-day hover:underline">See your Radar dossier</Link>
      </p>
    </RecordPanel>
  )
}

export default function Portfolio() {
  const vault = useVault()
  const { data: markets } = useMarkets()
  const { hash } = useLocation()
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const byId = useMemo(() => new Map((markets ?? []).map((m) => [m.marketId, m])), [markets])
  const snap = vault.snapshot
  const ready = vault.status === 'ready' && !!snap

  useEffect(() => {
    if (hash === '#deposit' && ready) setDepositOpen(true)
  }, [hash, ready])

  const positionsValue = useMemo(() => {
    if (!snap) return 0
    return snap.positions.reduce((s, p) => {
      const price = priceOf(byId.get(p.marketId), p.side)
      return s + (price === null ? 0 : Number(p.shares) * price)
    }, 0)
  }, [snap, byId])
  // F-02: notes can sit in several trees once the first one fills up.
  const multiTree = (snap?.trees.length ?? 0) > 1
  const treesScanned = snap?.treeCount ?? 0

  return (
    <Page>
      <PageHeader overline="Your private side" title="Portfolio" actions={<VisibilityTag kind="private" />}>
        Read from your own notes, in this browser. Nobody else, including Veiled, can see this page&apos;s numbers.
      </PageHeader>

      {!ready ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <HandPanel title="Private balance">
            <div className="mb-6 space-y-3">
              <Veil label="Hidden until unlocked" className="h-10 min-w-[14rem]" />
              <Veil label="Hidden until unlocked" className="h-6 min-w-[9rem]" />
            </div>
            <UnlockGate />
          </HandPanel>
          <div className="space-y-4 text-body-sm text-text">
            <p className="text-heading text-ivory">Why a signature?</p>
            <p>Your balance is a set of encrypted notes in a public tree. The signature is the key that finds and opens yours. It is never sent anywhere and Veiled has no copy.</p>
            <p>Lock any time from the wallet menu. Closing the tab locks too.</p>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <HandPanel
              title="Private balance"
              actions={
                <Button variant="ghost" size="sm" onClick={() => void vault.refresh()} aria-label="Rescan notes">
                  <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                </Button>
              }
            >
              <p className="font-serif text-display-md text-ivory" data-testid="private-balance">{formatUsdc(snap.balance)}</p>
              <p className="mt-1 text-body-sm text-muted">
                plus {formatUsdc(positionsValue)} in positions at current prices
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                <Button variant="primary" onClick={() => setDepositOpen(true)}>Deposit</Button>
                <Button variant="secondary" onClick={() => setWithdrawOpen(true)} disabled={snap.balance === 0n}>Withdraw</Button>
              </div>
              <p className="mt-5 font-mono text-caption text-faint">
                key {vault.keyId} · {snap.notes.filter((n) => !n.spent && n.amount > 0n).length} notes · {snap.leafCount} leaves
                scanned{treesScanned > 1 ? ` in ${treesScanned} trees` : ''}
              </p>
              {multiTree && (
                <p className="mt-2 text-caption text-muted" data-testid="multi-tree">
                  Your notes sit in trees {snap.trees.map((t) => `#${t}`).join(' and ')}. Closed trees stay spendable; an order
                  that needs notes from more than one runs as several private actions.
                </p>
              )}
            </HandPanel>
            {vault.wallet && <PublicFootprint wallet={vault.wallet} history={vault.snapshot?.history ?? []} />}
          </div>
          {vault.error && (
            <Notice tone="error" title={vault.error.title} action={<Button size="sm" onClick={() => void vault.refresh()}>Retry</Button>}>
              {vault.error.next}
            </Notice>
          )}
          {snap.balance === 0n && snap.positions.length === 0 && snap.history.length === 0 ? (
            <EmptyState
              title="No private balance yet"
              body="Deposit USDC from this wallet. Only this wallet can ever receive it back."
              action={<Button variant="primary" onClick={() => setDepositOpen(true)}>Deposit</Button>}
            />
          ) : (
            <>
              <HandPanel title="Positions">
                <Positions positions={snap.positions} byId={byId} />
              </HandPanel>
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <HandPanel title="History">
                  <History history={snap.history} byId={byId} multiTree={multiTree} />
                </HandPanel>
                <Disclosure notes={snap.notes} multiTree={multiTree} />
              </div>
            </>
          )}
          {vault.wallet && (
            <p className="text-caption text-muted">
              Unlocked for <Address value={vault.wallet} copy={false} link={false} />. Keys are in this tab&apos;s memory only.
            </p>
          )}
        </div>
      )}
      <DepositDialog open={depositOpen} onOpenChange={setDepositOpen} />
      <WithdrawDialog open={withdrawOpen} onOpenChange={setWithdrawOpen} />
    </Page>
  )
}
