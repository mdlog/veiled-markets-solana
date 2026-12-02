import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Address } from '@/components/Address'
import { Page } from '@/components/AppShell'
import { DepthChart, PriceChart } from '@/components/charts'
import { openForPrivateBuy, UNLISTED_LABEL, UNLISTED_WHY } from '@/data/listing'
import { Countdown, CuratedBadge, ProbabilityBar, SideText, StatusBadge } from '@/components/market-bits'
import { Button, DemoTag, EmptyState, HandPanel, Notice, RecordPanel, Skeleton, Stat, Veil } from '@/components/primitives'
import { ProofProgress, TRADE_STEPS, useRun } from '@/components/ProofProgress'
import { Receipt } from '@/components/Receipt'
import { TradePanel } from '@/components/TradePanel'
import { config } from '@/config'
import { useApiConfig, useMarket } from '@/data/hooks'
import { usePrivateConfig } from '@/private/mode'
import type { MarketDetail as Detail } from '@/data/types'
import { explainError, type Explained } from '@/lib/errors'
import { formatCents, formatDate, formatShares, formatUsdc, relativeTime } from '@/lib/format'
import type { ActionResult } from '@/private/engine'
import { useVault } from '@/private/vault'

function Activity({ market }: { market: Detail }) {
  const { data: cfg } = useApiConfig()
  if (market.trades.length === 0) {
    return <EmptyState title="No trades yet" body="Swaps on this market appear here as the chain records them." />
  }
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[560px] text-left">
        <caption className="sr-only">Recent public trades in this market</caption>
        <thead>
          <tr className="border-b border-line font-mono text-tag uppercase text-muted">
            <th scope="col" className="py-2 pr-3 font-semibold">When</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Trade</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">USDC</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Holder</th>
            <th scope="col" className="py-2 font-semibold">Signer</th>
          </tr>
        </thead>
        <tbody className="font-mono text-ledger tabular">
          {market.trades.slice(0, 14).map((t) => (
            <tr key={t.signature} className={t.veiled ? 'border-b border-lamp/15 bg-lamp/[0.03]' : 'border-b border-line/60'}>
              <td className="py-2 pr-3 text-muted">
                {relativeTime(t.t)}
                {t.simulated && <DemoTag />}
              </td>
              <td className="py-2 pr-3 text-ivory">
                {t.direction === 'buy' ? 'Buy' : 'Sell'} {formatShares(t.shares)} <SideText side={t.side} />
              </td>
              <td className="py-2 pr-3 text-right text-ivory">{formatUsdc(t.usdc, { unit: false })}</td>
              <td className="py-2 pr-3">{t.veiled ? <Veil className="h-5 min-w-[6.5rem]" /> : <Address value={t.trader} copy={false} link={false} />}</td>
              <td className="py-2">
                <Address value={t.signer} copy={false} label={t.veiled || t.signer === cfg?.relayer ? 'Relayer' : undefined} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function YourPosition({ market }: { market: Detail }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const run = useRun()
  const [result, setResult] = useState<ActionResult | null>(null)
  const [error, setError] = useState<Explained | null>(null)
  if (vault.status !== 'ready' || !vault.snapshot) {
    return (
      <HandPanel title="Your position here">
        <div className="flex items-center justify-between gap-3">
          <Veil label="Hidden until unlocked" className="min-w-[9rem]" />
          <span className="text-caption text-muted">Unlock in the trade panel</span>
        </div>
      </HandPanel>
    )
  }
  const positions = vault.snapshot.positions.filter((p) => p.marketId === market.marketId)
  const winner = market.resolved ? (market.winningSide === 1 ? 'yes' : 'no') : null
  const redeem = async (side: 'yes' | 'no') => {
    setError(null)
    setResult(null)
    run.start()
    try {
      const r = await vault.redeem({ market, side, fee: BigInt(cfg?.minFee ?? 0) }, run.on)
      run.finish(true)
      setResult(r)
    } catch (e) {
      run.finish(false)
      setError(explainError(e))
    }
  }
  return (
    <HandPanel title="Your position here">
      {positions.length === 0 && !result ? (
        <p className="text-body-sm text-muted">You hold no shares in this market.</p>
      ) : (
        <ul className="space-y-3">
          {positions.map((p) => {
            const price = p.side === 'yes' ? market.price : 1 - market.price
            return (
              <li key={p.side} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-serif text-[1.5rem] text-ivory">
                  {formatShares(p.shares)} <SideText side={p.side} className="font-sans text-body" />
                </span>
                <span className="text-body-sm text-text">worth {formatUsdc(Number(p.shares) * price)}</span>
                {winner && (
                  <div className="w-full">
                    {winner === p.side ? (
                      <Button variant="primary" className="w-full" onClick={() => void redeem(p.side)} disabled={run.state.status === 'running'}>
                        Redeem at 1 USDC per share
                      </Button>
                    ) : (
                      <p className="text-caption text-muted">Settled at 0: this side lost.</p>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {run.state.status !== 'idle' && <ProofProgress className="mt-4" steps={TRADE_STEPS} state={run.state} />}
      {error && (
        <Notice className="mt-4" tone="error" title={error.title} detail={error.detail}>
          {error.next}
        </Notice>
      )}
      {result && (
        <div className="mt-4">
          <Receipt result={result} mine={[{ label: 'Redeemed into your private balance', value: 'USDC, less the relayer fee' }]} />
        </div>
      )}
    </HandPanel>
  )
}

export default function MarketDetail() {
  const { address } = useParams()
  const { data: m, isLoading, error, refetch } = useMarket(address)

  if (isLoading) {
    return (
      <Page>
        <div aria-busy aria-label="Loading market" className="space-y-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-12 w-3/4" />
          <Skeleton className="h-64 w-full" />
        </div>
      </Page>
    )
  }
  if (error || !m) {
    const e = explainError(error ?? new Error('not found'))
    return (
      <Page>
        <Notice
          tone="error"
          title={e.code === 'not-found' ? 'No pm-AMM market at this address.' : e.title}
          action={
            <>
              <Button size="sm" onClick={() => void refetch()}>Retry</Button>
              <Button asChild size="sm" variant="ghost"><Link to="/markets">All markets</Link></Button>
            </>
          }
        >
          {e.next}
        </Notice>
      </Page>
    )
  }

  return (
    <Page>
      <Link to="/markets" className="mb-6 inline-flex items-center gap-1.5 text-body-sm text-muted hover:text-ivory">
        <ArrowLeft aria-hidden className="h-4 w-4" /> Markets
      </Link>
      <header className="mb-8">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <StatusBadge market={m} />
          {m.curated && <CuratedBadge />}
          {m.demoListed && (
            <span className="inline-flex items-center gap-1.5 font-mono text-tag uppercase text-muted">
              <DemoTag className="ml-0" title="Open for private trading in this browser's demo pool: the demo admin vetted its liquidity and expiry. Not listed on chain." /> Listed in the demo pool
            </span>
          )}
          {m.tradable === false && !m.resolved && <span className="font-mono text-tag uppercase text-muted">Not tradable through Veiled</span>}
          {m.tradable !== false && !m.resolved && !openForPrivateBuy(m) && (
            <span className="font-mono text-tag uppercase text-muted" title={UNLISTED_WHY} data-testid="unlisted-tag">
              {UNLISTED_LABEL}
            </span>
          )}
          {openForPrivateBuy(m) && !m.registered && !m.resolved && (
            <span className="font-mono text-tag uppercase text-muted">The relayer registers it on the first private trade</span>
          )}
        </div>
        <h1 className="max-w-4xl font-serif text-display-lg text-ivory">{m.name}</h1>
        <div className="mt-6 flex flex-wrap items-end gap-x-10 gap-y-4">
          <div>
            <p className="font-mono text-tag uppercase text-muted">YES price</p>
            <p className="font-serif text-[2.75rem] leading-none text-ivory">{formatCents(m.price)}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-10 gap-y-4 sm:grid-cols-4">
            <Stat label="NO price" value={formatCents(1 - m.price)} />
            <Stat label="Liquidity" value={formatUsdc(m.liquidity, { compact: true })} />
            <Stat label="24h volume" value={m.volume24h !== undefined ? formatUsdc(m.volume24h, { compact: true }) : 'n/a'} />
            <Stat label="Ends" value={<Countdown endTs={m.endTs} />} sub={formatDate(m.endTs)} />
          </dl>
        </div>
        <ProbabilityBar price={m.price} className="mt-6 max-w-xl" />
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)]">
        <div className="order-2 space-y-6 lg:order-1">
          <RecordPanel title="Price">
            {m.history.length > 1 ? (
              <PriceChart history={m.history} />
            ) : (
              <EmptyState
                title="Price history needs the indexer"
                body={config.dataSource === 'chain' ? 'Live chain mode reads the current pool only. History comes from indexed swaps (services API).' : 'No swaps recorded yet.'}
              />
            )}
          </RecordPanel>
          {m.pool && !m.resolved && m.endTs > Date.now() / 1000 && (
            <RecordPanel title="Depth">
              <DepthChart pool={m.pool} endTs={m.endTs} />
            </RecordPanel>
          )}
          <RecordPanel title="Public activity">
            <Activity market={m} />
            <p className="mt-3 text-caption text-muted">Rows in gold are private trades: the holder is the Veiled pool and the signer is the relayer.</p>
          </RecordPanel>
          <RecordPanel title="Market facts">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Stat label="Market account" value={<Address value={m.address} />} />
              <Stat label="Market id" value={m.marketId} />
              <Stat label="Creator" value={<Address value={m.authority} />} />
              <Stat label="Resolution" value={m.resolved ? (m.winningSide === 1 ? 'YES won' : 'NO won') : 'Unresolved'} />
              <Stat label="YES mint" value={<Address value={m.yesMint} />} />
              <Stat label="NO mint" value={<Address value={m.noMint} />} />
              {m.resolutionSource && <Stat className="sm:col-span-2" label="Resolution source" value={<span className="whitespace-normal font-sans">{m.resolutionSource}</span>} />}
            </dl>
          </RecordPanel>
        </div>
        <aside className="order-1 space-y-6 lg:order-2 lg:sticky lg:top-24 lg:self-start" aria-label="Your side">
          <TradePanel market={m} />
          <YourPosition market={m} />
        </aside>
      </div>
    </Page>
  )
}
