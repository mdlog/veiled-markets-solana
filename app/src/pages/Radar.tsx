// Radar: what anyone can read from chain about prediction-market traders on Solana, by market and by wallet.
// Veiled positions show up only as the pool.
//
// NEAR-origin: web/src/pages/Radar.tsx, re-skinned in this app's design system (PageHeader → the app's own header
// markup, RecordPanel and the primitives from components/solana).
import * as Tabs from '@radix-ui/react-tabs';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Address } from '@/components/solana/Address';
import { SideText } from '@/components/solana/market-bits';
import { Button, EmptyState, Notice, RecordPanel, Skeleton, Stat, VisibilityTag } from '@/components/solana/primitives';
import { HoldersSkeleton, HoldersTable } from '@/components/solana/radar';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { MOCK_ADDRESSES } from '@/lib/solana/mock/fixtures';
import { useMarkets, useRadarMarket, useRadarWallet } from '@/lib/solana/market-hooks';
import { isAddress } from '@/lib/solana/base58';
import { explainError } from '@/lib/solana/errors';
import { formatShares, formatUsdc, relativeTime } from '@/lib/solana/format';
import { useWallet } from '@/lib/solana/wallet-store';
import { SOLANA_NETWORK } from '@/lib/solana/config';
import { isMockData } from '@/lib/solana/mode';

function ByMarket({ address, onPick }: { address: string | null; onPick: (a: string) => void }) {
  const { markets, isLoading: loadingMarkets } = useMarkets();
  const live = useMemo(() => (markets ?? []).filter((m) => !m.resolved), [markets]);
  const market = address ? (markets?.find((m) => m.address === address) ?? live[0]) : live[0];
  const radar = useRadarMarket(market?.address);
  const total = radar.data?.holders.length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label htmlFor="radar-market" className="text-sm text-surface-400">Market</label>
        {loadingMarkets ? (
          <Skeleton className="h-11 w-full sm:w-[32rem]" />
        ) : (
          <select id="radar-market" value={market?.address ?? ''} onChange={(e) => onPick(e.target.value)} className="h-11 w-full rounded-lg border border-white/15 bg-surface-900 px-3 text-sm text-white focus:border-sky-400/50 focus:outline-none sm:w-[32rem]">
            {(markets ?? []).map((m) => (
              <option key={m.address} value={m.address}>{m.name}</option>
            ))}
          </select>
        )}
      </div>
      {market && (
        <RecordPanel title={<Link to={`/market/${market.address}`} className="hover:text-sky-300">{market.name}</Link>}>
          {radar.isLoading ? (
            <HoldersSkeleton />
          ) : radar.error ? (
            <Notice tone="error" title={explainError(radar.error).title} action={<Button size="sm" onClick={() => void radar.refetch()}>Retry</Button>}>
              {explainError(radar.error).next}
            </Notice>
          ) : radar.data && total > 0 ? (
            <>
              <HoldersTable data={radar.data} market={market} />
              <p className="mt-4 text-xs text-surface-400">
                {total} {total === 1 ? 'holder' : 'holders'} read from chain {relativeTime(radar.data.readAt)}. Click a wallet to see everything else it holds.
              </p>
            </>
          ) : (
            <EmptyState title="Nobody holds this market's shares yet." />
          )}
        </RecordPanel>
      )}
    </div>
  );
}

function ByWallet({ wallet, onPick }: { wallet: string; onPick: (w: string) => void }) {
  const [input, setInput] = useState(wallet);
  const me = useWallet().publicKey;
  useEffect(() => setInput(wallet), [wallet]);
  const valid = isAddress(wallet);
  const { data, isLoading, error, refetch } = useRadarWallet(valid ? wallet : undefined);
  const value = data?.positions.reduce((s, p) => s + p.value, 0) ?? 0;
  const samples = isMockData() ? [{ label: 'A known trader', w: MOCK_ADDRESSES.knownTrader }] : [];

  return (
    <div className="space-y-6">
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          onPick(input.trim());
        }}
      >
        <label htmlFor="radar-wallet" className="sr-only">Wallet address</label>
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-surface-400" />
          <input
            id="radar-wallet"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste any Solana wallet address"
            spellCheck={false}
            className="h-11 w-full rounded-lg border border-white/15 bg-surface-900 pl-9 pr-3 font-mono text-xs text-white placeholder:font-sans placeholder:text-surface-500 focus:border-sky-400/50 focus:outline-none"
          />
        </div>
        <Button type="submit" variant="day">Look up</Button>
      </form>
      <div className="flex flex-wrap gap-2 text-xs">
        {samples.map((s) => (
          <button key={s.w} type="button" onClick={() => onPick(s.w)} className="rounded-sm border border-white/15 px-2 py-1 text-surface-200 hover:border-sky-400/40 hover:text-sky-300">
            {s.label}
          </button>
        ))}
        {me && (
          <button type="button" onClick={() => onPick(me)} className="rounded-sm border border-white/15 px-2 py-1 text-surface-200 hover:border-sky-400/40 hover:text-sky-300">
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
        <RecordPanel title={<span className="font-mono text-xs">Dossier</span>}>
          <div className="mb-5"><Address value={data.wallet} full /></div>
          <dl className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Open positions" value={data.positions.length} />
            <Stat label="Value at current prices" value={formatUsdc(value)} />
            <Stat label="Pool deposits / withdrawals" value={data.poolEvents.length} />
            <Stat label="Read" value={relativeTime(data.readAt)} />
          </dl>
          {data.positions.length === 0 ? (
            <p className="text-sm text-surface-400">No pm-AMM positions held directly by this wallet.</p>
          ) : (
            <div className="-mx-5 overflow-x-auto px-5">
              <table className="w-full min-w-[520px] text-left">
                <caption className="sr-only">Positions held by this wallet</caption>
                <thead>
                  <tr className="border-b border-white/10 font-mono text-xs uppercase tracking-wider text-surface-400">
                    <th scope="col" className="py-2 pr-3 font-semibold">Market</th>
                    <th scope="col" className="py-2 pr-3 font-semibold">Side</th>
                    <th scope="col" className="py-2 pr-3 text-right font-semibold">Shares</th>
                    <th scope="col" className="py-2 text-right font-semibold">Value</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-xs tabular-nums">
                  {data.positions.map((p) => (
                    <tr key={`${p.market}:${p.side}`} className="border-b border-white/5">
                      <th scope="row" className="py-2.5 pr-3 font-sans font-normal">
                        <Link to={`/market/${p.market}`} className="text-sm text-white hover:text-sky-300">{p.name}</Link>
                      </th>
                      <td className="py-2.5 pr-3">
                        <SideText side={p.side} />
                        {p.status && p.status !== 'live' && <span className="ml-2 text-xs text-surface-400">{p.status}</span>}
                      </td>
                      <td className="py-2.5 pr-3 text-right text-white">{formatShares(p.amount)}</td>
                      <td className="py-2.5 text-right text-white">{formatUsdc(p.value, { unit: false })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.poolEvents.length > 0 && (
            <div className="mt-6">
              <p className="mb-2 font-mono text-xs uppercase tracking-wider text-surface-400">Veiled pool deposits and withdrawals (public by design)</p>
              <ul className="divide-y divide-white/5 font-mono text-xs">
                {data.poolEvents.map((e) => (
                  <li key={e.signature} className="flex justify-between gap-3 py-2">
                    <span className="text-white">{e.kind === 'deposit' ? 'Deposited' : 'Withdrew'} {formatUsdc(e.amount)}</span>
                    <span className="text-surface-400">{relativeTime(e.t)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-5 text-xs text-surface-400">Positions taken through Veiled never appear here: on chain they belong to the Veiled pool.</p>
        </RecordPanel>
      ) : null}
    </div>
  );
}

export function Radar() {
  const [params, setParams] = useSearchParams();
  const wallet = params.get('wallet') ?? '';
  const tab = params.get('tab') ?? (wallet ? 'wallet' : 'market');
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };
  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <div className="mx-auto w-full max-w-[1240px] px-5 pt-8 sm:px-8">
          <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className="mb-3 font-mono text-xs uppercase tracking-wider text-surface-400">The problem, made visible</p>
              <h1 className="font-display text-4xl text-white">Radar</h1>
              <p className="mt-4 text-base text-surface-200">
                What anyone can read from chain about prediction-market traders on Solana ({SOLANA_NETWORK}): who holds what, by market and by wallet. Veiled positions show up only as the pool.
              </p>
            </div>
            <VisibilityTag kind="public" />
          </header>
          <Tabs.Root value={tab} onValueChange={(v) => set({ tab: v })}>
            <Tabs.List aria-label="Radar view" className="mb-6 inline-flex gap-1 rounded-lg border border-white/10 p-1">
              {[
                ['market', 'By market'],
                ['wallet', 'By wallet'],
              ].map(([v, l]) => (
                <Tabs.Trigger key={v} value={v as string} className="h-9 rounded-md px-4 text-sm text-surface-400 hover:text-white data-[state=active]:bg-white/[0.07] data-[state=active]:text-white">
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
        </div>
      </main>
      <Footer />
    </div>
  );
}
