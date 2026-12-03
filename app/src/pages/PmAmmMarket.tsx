// A pm-AMM market's page on Solana: web's market detail (price history, depth, public activity, facts, the private
// trade panel and your position), in this app's design system.
//
// NEAR-origin: web/src/pages/MarketDetail.tsx. The NEAR MarketDetail page (2421 lines: the venue's trade, LP, resolve
// and creator tabs) stays in the app for venue markets; /market/:id sends a pm-AMM address here (NEAR-PORT §2.8).
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Address } from '@/components/solana/Address';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { DepthChart, PriceChart } from '@/components/solana/charts';
import { FEATURES } from '@/lib/solana/config';
import { openForPrivateBuy as listedForBuy, SUNSET_LABEL, SUNSET_WHY, UNLISTED_LABEL, UNLISTED_WHY } from '@/lib/solana/listing';

/** pm-AMM sunset: with FEATURES.pmamm off no pm-AMM market is open for private buys (TradePanel agrees). */
const openForPrivateBuy = (m: Parameters<typeof listedForBuy>[0]) => FEATURES.pmamm && listedForBuy(m);
import { Countdown, CuratedBadge, PricePair, ProbabilityBar, SideText, StatusBadge } from '@/components/solana/market-bits';
import { Button, EmptyState, HandPanel, Notice, RecordPanel, Skeleton, Stat, Veil } from '@/components/solana/primitives';
import { ProofProgress, TRADE_STEPS, useRun } from '@/components/solana/ProofProgress';
import { Receipt } from '@/components/solana/Receipt';
import { TradePanel, tradeMarket } from '@/components/solana/TradePanel';
import { useMarket } from '@/lib/solana/market-hooks';
import { usePrivateConfig } from '@/lib/solana/mode';
import type { MarketDetail as Detail } from '@/lib/solana/types';
import { explainError, type Explained } from '@/lib/solana/errors';
import { formatCents, formatDate, formatShares, formatUsdc, relativeTime } from '@/lib/solana/format';
import type { ActionResult } from '@/lib/solana/engine';
import { useVault } from '@/lib/solana/vault';

function Activity({ market }: { market: Detail }) {
  if (market.trades.length === 0) return <EmptyState title="No trades yet" body="Swaps on this market appear here as the chain records them." />;
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[560px] text-left">
        <caption className="sr-only">Recent public trades in this market</caption>
        <thead>
          <tr className="border-b border-white/10 font-mono text-xs uppercase tracking-wider text-surface-400">
            <th scope="col" className="py-2 pr-3 font-semibold">When</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Trade</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">USDC</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Holder</th>
            <th scope="col" className="py-2 font-semibold">Signer</th>
          </tr>
        </thead>
        <tbody className="font-mono text-xs tabular-nums">
          {market.trades.slice(0, 14).map((t) => (
            <tr key={t.signature} className={t.veiled ? 'border-b border-brand-400/15 bg-brand-400/[0.03]' : 'border-b border-white/5'}>
              <td className="py-2 pr-3 text-surface-400">{relativeTime(t.t)}</td>
              <td className="py-2 pr-3 text-white">
                {t.direction === 'buy' ? 'Buy' : 'Sell'} {formatShares(t.shares)} <SideText side={t.side} />
              </td>
              <td className="py-2 pr-3 text-right text-white">{formatUsdc(t.usdc, { unit: false })}</td>
              <td className="py-2 pr-3">{t.veiled ? <Veil label="Veiled pool" className="min-w-[6.5rem]" /> : <Address value={t.trader} copy={false} link={false} />}</td>
              <td className="py-2">
                <Address value={t.signer} copy={false} label={t.veiled ? 'Relayer' : undefined} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function YourPosition({ market }: { market: Detail }) {
  const vault = useVault();
  const cfg = usePrivateConfig();
  const run = useRun();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [error, setError] = useState<Explained | null>(null);
  if (vault.status !== 'ready' || !vault.snapshot) {
    return (
      <HandPanel title="Your position here">
        <div className="flex items-center justify-between gap-3">
          <Veil label="Hidden until unlocked" className="min-w-[9rem]" />
          <span className="text-xs text-surface-400">Unlock in the trade panel</span>
        </div>
      </HandPanel>
    );
  }
  const positions = vault.snapshot.positions.filter((p) => p.marketId === market.marketId);
  const winner = market.resolved ? (market.winningSide === 1 ? 'yes' : 'no') : null;
  const redeem = async (side: 'yes' | 'no') => {
    setError(null);
    setResult(null);
    run.start(TRADE_STEPS);
    try {
      const r = await vault.redeem({ market: tradeMarket(market), side, fee: BigInt(cfg?.minFee ?? 0) }, run.on);
      run.finish(true);
      setResult(r);
    } catch (e) {
      run.finish(false);
      setError(explainError(e));
    }
  };
  return (
    <HandPanel title="Your position here">
      {positions.length === 0 && !result ? (
        <p className="text-sm text-surface-400">You hold no shares in this market.</p>
      ) : (
        <ul className="space-y-3">
          {positions.map((p) => {
            const price = p.side === 'yes' ? market.price : 1 - market.price;
            return (
              <li key={p.side} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-display text-2xl text-white">
                  {formatShares(p.shares)} <SideText side={p.side} className="font-sans text-base" />
                </span>
                <span className="text-sm text-surface-200">worth {formatUsdc(Number(p.shares) * price)}</span>
                {winner && (
                  <div className="w-full">
                    {winner === p.side ? (
                      <Button variant="primary" className="w-full" onClick={() => void redeem(p.side)} disabled={run.state.status === 'running'}>
                        Redeem at 1 USDC per share
                      </Button>
                    ) : (
                      <p className="text-xs text-surface-400">Settled at 0: this side lost.</p>
                    )}
                  </div>
                )}
              </li>
            );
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
        <div className="mt-4 space-y-4" data-testid="redeem-done">
          <Receipt result={result} mine={[{ label: 'Redeemed into your private balance', value: 'USDC, less the relayer fee' }]} />
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            onClick={() => {
              run.reset();
              setResult(null);
              setError(null);
            }}
          >
            Done
          </Button>
        </div>
      )}
    </HandPanel>
  );
}

/** The market page's content: loading, not found, or the market with its trade panel and your position. */
function MarketPage() {
  const { marketId } = useParams();
  const { data: m, isLoading, error, refetch } = useMarket(marketId);

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-[1240px] px-5 pt-10 sm:px-8 sm:pt-14" aria-busy aria-label="Loading market">
        <div className="space-y-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-12 w-3/4" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }
  if (error || !m) {
    const e = explainError(error ?? new Error('not found'));
    return (
      <div className="mx-auto w-full max-w-[1240px] px-5 pt-10 sm:px-8 sm:pt-14">
        <Notice
          tone="error"
          title={e.code === 'not-found' ? 'No pm-AMM market at this address.' : e.title}
          action={
            <>
              <Button size="sm" onClick={() => void refetch()}>Retry</Button>
              <Button asChild size="sm" variant="ghost"><Link to="/dashboard">All markets</Link></Button>
            </>
          }
        >
          {e.next}
        </Notice>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1240px] px-5 pt-10 sm:px-8 sm:pt-14">
      <Link to="/dashboard" className="mb-6 inline-flex items-center gap-1.5 text-sm text-surface-400 hover:text-white">
        <ArrowLeft aria-hidden className="h-4 w-4" /> Markets
      </Link>
      <header className="mb-8">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <StatusBadge market={m} />
          {m.curated && <CuratedBadge />}
          {m.demoListed && <span className="font-mono text-xs uppercase tracking-wider text-surface-400">Listed in the demo pool</span>}
          {m.tradable === false && !m.resolved && <span className="font-mono text-xs uppercase tracking-wider text-surface-400">Not tradable through Veiled</span>}
          {m.tradable !== false && !m.resolved && !openForPrivateBuy(m) && (
            <span className="font-mono text-xs uppercase tracking-wider text-surface-400" title={FEATURES.pmamm ? UNLISTED_WHY : SUNSET_WHY} data-testid="unlisted-tag">
              {FEATURES.pmamm ? UNLISTED_LABEL : SUNSET_LABEL}
            </span>
          )}
          {openForPrivateBuy(m) && !m.registered && !m.resolved && (
            <span className="font-mono text-xs uppercase tracking-wider text-surface-400">The relayer registers it on the first private trade</span>
          )}
          <span className="rounded-sm border border-white/15 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-wider text-surface-400">pm-AMM · Spark</span>
        </div>
        <h1 className="max-w-4xl font-display text-4xl text-white sm:text-5xl">{m.name}</h1>
        <div className="mt-6 flex flex-wrap items-end gap-x-10 gap-y-4">
          <div>
            <p className="font-mono text-xs uppercase tracking-wider text-surface-400">YES price</p>
            <p className="font-display text-[2.75rem] leading-none text-white">{formatCents(m.price)}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-10 gap-y-4 sm:grid-cols-4">
            <Stat label="NO price" value={formatCents(1 - m.price)} />
            <Stat label="Liquidity" value={formatUsdc(m.liquidity, { compact: true })} />
            <Stat label="Ends" value={<Countdown endTs={m.endTs} />} sub={formatDate(m.endTs)} />
            <Stat label="Address" value={<Address value={m.address} copy={false} />} />
          </dl>
        </div>
        <ProbabilityBar price={m.price} className="mt-6 max-w-xl" />
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)]">
        <div className="order-2 space-y-6 lg:order-1">
          <RecordPanel title="Price">
            {m.history.length > 1 ? <PriceChart history={m.history} /> : <EmptyState title="No swaps recorded yet" body="The price history comes from indexed swaps." />}
          </RecordPanel>
          {m.pool && !m.resolved && m.endTs > Date.now() / 1000 && (
            <RecordPanel title="Depth">
              <DepthChart pool={m.pool} endTs={m.endTs} />
            </RecordPanel>
          )}
          <RecordPanel title="Public activity">
            <Activity market={m} />
            <p className="mt-3 text-xs text-surface-400">Rows in gold are private trades: the holder is the Veiled pool and the signer is the relayer.</p>
          </RecordPanel>
          <RecordPanel title="Market facts">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Stat label="Market account" value={<Address value={m.address} />} />
              <Stat label="Market id" value={m.marketId} />
              <Stat label="Creator" value={<Address value={m.authority} />} />
              <Stat label="Resolution" value={m.resolved ? (m.winningSide === 1 ? 'YES won' : 'NO won') : 'Unresolved'} />
              <Stat label="YES mint" value={<Address value={m.yesMint} />} />
              <Stat label="NO mint" value={<Address value={m.noMint} />} />
              <Stat label="Prices" value={<PricePair price={m.price} />} />
            </dl>
          </RecordPanel>
        </div>
        <aside className="order-1 space-y-6 lg:order-2 lg:sticky lg:top-24 lg:self-start" aria-label="Your side">
          <TradePanel market={m} />
          <YourPosition market={m} />
        </aside>
      </div>
    </div>
  );
}

/** The market page in the app's shell: the DashboardHeader and Footer the app's other pages use. */
export default function PmAmmMarket() {
  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <MarketPage />
      </main>
      <Footer />
    </div>
  );
}
