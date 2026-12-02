import * as Tabs from '@radix-ui/react-tabs'
import { Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Address } from '@/components/Address'
import { Page, PageHeader } from '@/components/AppShell'
import { PricePair, SideText } from '@/components/market-bits'
import { Button, DemoTag, EmptyState, Notice, RecordPanel, Skeleton, Stat, VisibilityTag } from '@/components/primitives'
import { HoldersSkeleton, HoldersTable } from '@/components/radar'
import { config } from '@/config'
import { MOCK_ADDRESSES } from '@/data/mock/fixtures'
import { useHeroMarket, useMarkets, useRadarMarket, useRadarWallet } from '@/data/hooks'
import { isAddress } from '@/lib/base58'
import { explainError } from '@/lib/errors'
import { formatShares, formatUsdc, relativeTime } from '@/lib/format'
import { useWallet } from '@/wallet/store'

function ByMarket({ address, onPick }: { address: string | null; onPick: (a: string) => void }) {
  const { data: markets, isLoading: loadingMarkets } = useMarkets()
  const live = useMemo(() => (markets ?? []).filter((m) => !m.resolved), [markets])
  const hero = useHeroMarket(address ? undefined : markets)
  const market = address
    ? (markets?.find((m) => m.address === address) ?? live[0])
    : hero.isLoading
      ? undefined
      : (hero.market ?? live[0])
  const radar = useRadarMarket(market?.address)
  const total = radar.data?.holders.length ?? 0

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label htmlFor="radar-market" className="text-body-sm text-muted">Market</label>
        {loadingMarkets ? (
          <Skeleton className="h-11 w-full sm:w-[32rem]" />
        ) : (
          <select
            id="radar-market"
            value={market?.address ?? ''}
            onChange={(e) => onPick(e.target.value)}
            className="h-11 w-full rounded-ctl border border-line-strong bg-ink-1 px-3 text-body-sm text-ivory focus:border-day/50 focus:outline-none sm:w-[32rem]"
          >
            {(markets ?? []).map((m) => (
              <option key={m.address} value={m.address}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {!market && !address && hero.isLoading && <HoldersSkeleton />}
      {market && (
        <RecordPanel
          title={<Link to={`/markets/${market.address}`} className="hover:text-day">{market.name}</Link>}
          actions={<PricePair price={market.price} className="hidden text-caption sm:inline-flex" />}
        >
          {radar.isLoading ? (
            <HoldersSkeleton />
          ) : radar.error ? (
            <Notice tone="error" title={explainError(radar.error).title} action={<Button size="sm" onClick={() => void radar.refetch()}>Retry</Button>}>
              {explainError(radar.error).next}
            </Notice>
          ) : radar.data && total > 0 ? (
            <>
              <HoldersTable data={radar.data} market={market} />
              <p className="mt-4 text-caption text-muted">
                {total} holders read from chain {relativeTime(radar.data.readAt)}.{' '}
                {radar.data.partial && 'The public RPC limited this read, so the list may be partial. '}
                Click a wallet to see everything else it holds.
              </p>
            </>
          ) : (
            <EmptyState title="Nobody holds this market's shares yet." />
          )}
        </RecordPanel>
      )}
    </div>
  )
}

function ByWallet({ wallet, onPick }: { wallet: string; onPick: (w: string) => void }) {
  const [input, setInput] = useState(wallet)
  const me = useWallet().publicKey
  useEffect(() => setInput(wallet), [wallet])
  const valid = isAddress(wallet)
  const { data, isLoading, error, refetch } = useRadarWallet(valid ? wallet : undefined)
  const value = data?.positions.reduce((s, p) => s + p.value, 0) ?? 0
  const samples =
    config.dataSource === 'mock'
      ? [{ label: 'A known trader', w: MOCK_ADDRESSES.knownTrader }]
      : config.sampleWallet
        ? [{ label: 'A top devnet holder', w: config.sampleWallet }]
        : []

  return (
    <div className="space-y-6">
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault()
          onPick(input.trim())
        }}
      >
        <label htmlFor="radar-wallet" className="sr-only">Wallet address</label>
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            id="radar-wallet"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste any Solana wallet address"
            spellCheck={false}
            className="h-11 w-full rounded-ctl border border-line-strong bg-ink-1 pl-9 pr-3 font-mono text-ledger text-ivory placeholder:font-sans placeholder:text-faint focus:border-day/50 focus:outline-none"
          />
        </div>
        <Button type="submit" variant="day">Look up</Button>
      </form>
      <div className="flex flex-wrap gap-2 text-caption">
        {samples.map((s) => (
          <button key={s.w} type="button" onClick={() => onPick(s.w)} className="rounded-stamp border border-line-strong px-2 py-1 text-text hover:border-day/40 hover:text-day">
            {s.label}
          </button>
        ))}
        {me && (
          <button type="button" onClick={() => onPick(me)} className="rounded-stamp border border-line-strong px-2 py-1 text-text hover:border-day/40 hover:text-day">
            My wallet
          </button>
        )}
      </div>

      {!wallet ? (
        <EmptyState title="Look up any wallet" body="See every pm-AMM position it holds and its public deposits and withdrawals: the dossier anyone can pull." />
      ) : !valid ? (
        <Notice tone="error" title="That is not a Solana address.">Check for a missing character.</Notice>
      ) : isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : error ? (
        <Notice tone="error" title={explainError(error).title} action={<Button size="sm" onClick={() => void refetch()}>Retry</Button>}>
          {explainError(error).next}
        </Notice>
      ) : data ? (
        <RecordPanel title={<span className="font-mono text-ledger">Dossier</span>}>
          <div className="mb-5"><Address value={data.wallet} full /></div>
          <dl className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Open positions" value={data.positions.length} />
            <Stat label="Value at current prices" value={formatUsdc(value)} />
            <Stat label="Pool deposits / withdrawals" value={data.poolEvents.length} />
            <Stat label="Read" value={relativeTime(data.readAt)} />
          </dl>
          {data.positions.length === 0 ? (
            <p className="text-body-sm text-muted">No pm-AMM positions held directly by this wallet.</p>
          ) : (
            <div className="-mx-5 overflow-x-auto px-5">
              <table className="w-full min-w-[520px] text-left">
                <caption className="sr-only">Positions held by this wallet</caption>
                <thead>
                  <tr className="border-b border-line font-mono text-tag uppercase text-muted">
                    <th scope="col" className="py-2 pr-3 font-semibold">Market</th>
                    <th scope="col" className="py-2 pr-3 font-semibold">Side</th>
                    <th scope="col" className="py-2 pr-3 text-right font-semibold">Shares</th>
                    <th scope="col" className="py-2 text-right font-semibold">Value</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-ledger tabular">
                  {data.positions.map((p) => (
                    <tr key={`${p.market}:${p.side}`} className="border-b border-line/60">
                      <th scope="row" className="py-2.5 pr-3 font-sans font-normal">
                        <Link to={`/markets/${p.market}`} className="text-body-sm text-ivory hover:text-day">{p.name}</Link>
                      </th>
                      <td className="py-2.5 pr-3">
                        <SideText side={p.side} />
                        {p.status && p.status !== 'live' && <span className="ml-2 text-caption text-muted">{p.status}</span>}
                      </td>
                      <td className="py-2.5 pr-3 text-right text-ivory">{formatShares(p.amount)}</td>
                      <td className="py-2.5 text-right text-ivory">{formatUsdc(p.value, { unit: false })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.poolEvents.length > 0 && (
            <div className="mt-6">
              <p className="mb-2 font-mono text-tag uppercase text-muted">Veiled pool deposits and withdrawals (public by design)</p>
              <ul className="divide-y divide-line/60 font-mono text-ledger">
                {data.poolEvents.map((e) => (
                  <li key={e.signature} className="flex justify-between gap-3 py-2">
                    <span className="text-ivory">
                      {e.kind === 'deposit' ? 'Deposited' : 'Withdrew'} {formatUsdc(e.amount)}
                      {e.simulated && <DemoTag />}
                    </span>
                    <span className="text-muted">{relativeTime(e.t)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-5 text-caption text-muted">
            Positions taken through Veiled never appear here: on chain they belong to the Veiled pool.
          </p>
        </RecordPanel>
      ) : null}
    </div>
  )
}

export default function Radar() {
  const [params, setParams] = useSearchParams()
  const wallet = params.get('wallet') ?? ''
  const tab = params.get('tab') ?? (wallet ? 'wallet' : 'market')
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)))
    setParams(next, { replace: true })
  }
  return (
    <Page>
      <PageHeader overline="The problem, made visible" title="Radar" actions={<VisibilityTag kind="public" />}>
        What anyone can read from chain about prediction-market traders on Solana: who holds what, by market and by
        wallet. Veiled positions show up only as the pool.
      </PageHeader>
      <Tabs.Root value={tab} onValueChange={(v) => set({ tab: v })}>
        <Tabs.List aria-label="Radar view" className="mb-6 inline-flex gap-1 rounded-ctl border border-line p-1">
          {[
            ['market', 'By market'],
            ['wallet', 'By wallet'],
          ].map(([v, l]) => (
            <Tabs.Trigger key={v} value={v as string} className="h-9 rounded-ctl px-4 text-body-sm text-muted hover:text-ivory data-[state=active]:bg-white/[0.07] data-[state=active]:text-ivory">
              {l}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="market" className="focus:outline-none">
          <ByMarket address={params.get('market')} onPick={(a) => set({ market: a })} />
        </Tabs.Content>
        <Tabs.Content value="wallet" className="focus:outline-none">
          <ByWallet wallet={wallet} onPick={(w) => set({ wallet: w, tab: 'wallet' })} />
        </Tabs.Content>
      </Tabs.Root>
    </Page>
  )
}
