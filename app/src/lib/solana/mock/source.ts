// The demo data source: deterministic fixtures, the in-browser demo chain, and pm-AMM's real curve maths, so the
// app's pages render and quote without the services API. Selected by VITE_DATA_SOURCE=mock or ?source=mock.
//
// NEAR-origin: web/src/data/mock/source.ts, with the app's domain types.
import { ACTION_RENT_LAMPORTS, demoRelayerFee } from '../fees';
import { MICRO } from '../format';
import { direction, poolNow, poolValue, quoteSwap } from '../pmamm-math';
import { DataError } from '../errors';
import type { ApiConfig } from '../api';
import type { Health, Market, MarketDetail, Quote, RadarMarket, RadarPosition, RadarWallet } from '../types';
import { mockChain } from './chain';
import { MOCK_CONFIG, MOCK_MARKETS, holdersFor, priceHistory, seededPoolPosition, tradesFor } from './fixtures';

const latency = (ms = 180) => new Promise((r) => setTimeout(r, ms + Math.random() * ms * 0.5));

/**
 * ?paused=1 simulates the guardian pausing deposits (PRD F11) in the mock. Read once at load, like ?source=mock
 * (lib/solana/mode.ts): the app's redirects and in-app links drop the query string.
 */
const PAUSED_BY_QUERY = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('paused') === '1';
const pausedByQuery = () => PAUSED_BY_QUERY;

export function mockConfig(): ApiConfig {
  const chain = mockChain.get();
  return {
    ...MOCK_CONFIG,
    tvl: MOCK_CONFIG.tvl + chain.tvlDelta,
    activeTree: chain.activeTree,
    scheduledChange: chain.pending ?? null,
    depositsPaused: pausedByQuery() || chain.depositsPaused,
  };
}

/** The demo program's view of a market: registered by the demo relayer, or listed by the demo admin in this browser. */
export function withDemoListing<M extends Market>(m: M, opts: { vet?: boolean; nowSec?: number } = {}): M {
  const s = mockChain.get();
  const registered = m.registered || !!s.registered?.[m.address];
  const byAdmin = !!s.listed?.[m.address] || (opts.vet === true && demoVetted(m, opts.nowSec));
  const listed = m.listed === true || byAdmin || (m.curated && registered);
  if (registered === m.registered && listed === (m.listed === true)) return m;
  return { ...m, registered, listed, ...(listed && m.listed !== true && !m.curated ? { demoListed: true } : {}) };
}

/**
 * The demo admin's vetting of real cluster markets (F-05), for the demo pool only: the liquidity and expiry checks
 * (at least 50 USDC in the pool, more than six hours to run). The resolver check needs a person; the demo skips it,
 * and the app tags these markets "Demo".
 */
export const DEMO_VETTING = { minPool: 50_000_000, minHoursLeft: 6 };
export function demoVetted(m: Market, nowSec = Math.floor(Date.now() / 1000)): boolean {
  return m.tradable !== false && !m.resolved && !!m.pool && m.liquidity >= DEMO_VETTING.minPool && m.endTs - nowSec > DEMO_VETTING.minHoursLeft * 3600;
}

/** Fixture market with the mock chain's trades applied to its pool (prices move when you trade). */
export function liveMockMarket(m: Market, nowSec = Math.floor(Date.now() / 1000)): Market {
  let out = withDemoListing(m);
  const resolvedTo = mockChain.get().resolutions[out.address];
  if (resolvedTo) return { ...out, resolved: true, winningSide: resolvedTo, price: resolvedTo === 1 ? 1 : 0, liquidity: 0 };
  const pool = mockChain.get().pools[out.address] ?? out.pool;
  if (!pool || out.resolved || out.endTs <= nowSec) return out;
  const s = poolNow(pool, out.endTs, nowSec);
  out = { ...out, pool, price: s.price, liquidity: Math.round(poolValue(s)) };
  return out;
}

export function mockMarkets(): Market[] {
  const now = Math.floor(Date.now() / 1000);
  return MOCK_MARKETS.map((m) => liveMockMarket(m, now));
}

/** The Veiled pool's position in a market: seeded private trades of other users plus this browser's. */
export function mockPoolPosition(m: Market): { yes: number; no: number } {
  const i = MOCK_MARKETS.findIndex((x) => x.address === m.address);
  const seeded = i >= 0 ? seededPoolPosition(m, i) : { yes: 0, no: 0 };
  const extra = mockChain.get().poolPositions[m.address] ?? { yes: 0, no: 0 };
  return { yes: seeded.yes + extra.yes, no: seeded.no + extra.no };
}

/** A quote computed in the browser from the pool state with pm-AMM's math, priced with the demo relayer's fee. */
export function quoteFor(m: Market, p: { action: 'buy' | 'sell'; side: 'yes' | 'no'; amount: number }, minFee: number): Quote {
  const demo = demoRelayerFee();
  if (!m.pool) throw new DataError('market-expired', 'This market is not trading.');
  if (m.resolved || m.endTs <= Date.now() / 1000) throw new DataError('market-expired', 'This market has ended; pm-AMM accepts no more trades.');
  // Buys: the relayer fee comes out of the USDC sent to the pool. Sells: out of the proceeds.
  const swapIn = p.action === 'buy' ? Math.max(p.amount - minFee, 0) : p.amount;
  const q = quoteSwap(m.pool, m.endTs, direction(p.action, p.side), swapIn);
  const out = p.action === 'buy' ? q.out : Math.max(q.out - minFee, 0);
  return {
    market: m.address,
    action: p.action,
    side: p.side,
    amountIn: p.amount,
    out,
    poolFee: q.fee,
    relayerFee: minFee,
    networkRentLamports: ACTION_RENT_LAMPORTS,
    networkTxLamports: demo.txLamports,
    networkFee: Math.min(demo.networkFee, minFee),
    avgPrice: p.action === 'buy' ? (out > 0 ? p.amount / out : 0) : p.amount > 0 ? out / p.amount : 0,
    priceAfter: q.priceAfter,
    impact: q.impact,
  };
}

/** Holders with the Veiled pool's row merged in (kept even at zero when `always`, so Radar shows where it sits). */
export function withVeiledRow(holders: RadarMarket['holders'], pool: { yes: number; no: number }, authority: string, always = false) {
  const existing = holders.find((h) => h.owner === authority);
  const rest = holders.filter((h) => h.owner !== authority);
  const yes = pool.yes + (existing?.yes ?? 0);
  const no = pool.no + (existing?.no ?? 0);
  if (yes + no === 0 && !always) return rest;
  const row = { owner: authority, label: 'veiled-pool' as const, yes, no };
  return [...rest, row].sort((a, b) => b.yes + b.no - (a.yes + a.no));
}

export class MockDataSource {
  readonly kind = 'mock' as const;

  async config(): Promise<ApiConfig> {
    await latency(60);
    return mockConfig();
  }

  async markets(): Promise<Market[]> {
    await latency();
    return mockMarkets();
  }

  private find(address: string): { m: Market; i: number } {
    const i = MOCK_MARKETS.findIndex((m) => m.address === address || m.marketId === address);
    const base = MOCK_MARKETS[i];
    if (!base) throw new DataError('not-found', 'No pm-AMM market with that address on this cluster.');
    return { m: liveMockMarket(base), i };
  }

  async market(address: string): Promise<MarketDetail> {
    await latency();
    const { m, i } = this.find(address);
    const history = priceHistory(MOCK_MARKETS[i] as Market);
    const mine = mockChain
      .get()
      .trades.filter((t) => t.market === m.address)
      .map(({ market: _market, ...t }) => t);
    if (!m.resolved && history.length) history.push({ t: Math.floor(Date.now() / 1000), price: m.price });
    const trades = [...mine, ...tradesFor(m, i)].sort((a, b) => b.t - a.t);
    return { ...m, history, trades };
  }

  async quote(p: { market: string; action: 'buy' | 'sell'; side: 'yes' | 'no'; amount: number }): Promise<Quote> {
    await latency(90);
    const { m } = this.find(p.market);
    return quoteFor(m, p, mockConfig().minFee);
  }

  async radarMarket(address: string): Promise<RadarMarket> {
    await latency(260);
    const { m, i } = this.find(address);
    return { market: m.address, holders: withVeiledRow(holdersFor(m, i), mockPoolPosition(m), MOCK_CONFIG.authority ?? ''), readAt: Math.floor(Date.now() / 1000) };
  }

  async radarWallet(wallet: string): Promise<RadarWallet> {
    await latency(260);
    const markets = mockMarkets();
    const positions: RadarPosition[] = [];
    MOCK_MARKETS.forEach((base, i) => {
      const m = markets[i] ?? base;
      const h = holdersFor(m, i).find((x) => x.owner === wallet);
      if (!h) return;
      for (const side of ['yes', 'no'] as const) {
        const amount = h[side];
        if (amount < MICRO / 100) continue;
        const price = side === 'yes' ? m.price : 1 - m.price;
        positions.push({ market: m.address, marketId: m.marketId, name: m.name, side, amount, price, value: Math.round(amount * price) });
      }
    });
    const poolEvents = mockChain.get().poolEvents.filter((e) => e.wallet === wallet);
    return { wallet, positions: positions.sort((a, b) => b.value - a.value), unrecognised: 0, poolEvents, readAt: Math.floor(Date.now() / 1000) };
  }

  async health(): Promise<Health> {
    await latency(60);
    return { indexerLagSlots: 2, relayerBalanceSol: 4.82, lastRelayAt: Math.floor(Date.now() / 1000) - 140, rpc: 'ok' };
  }
}
