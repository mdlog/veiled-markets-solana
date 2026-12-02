// React hooks over the market record: the list, one market, and a pm-AMM quote.
//
// NEAR-origin: web/src/data/hooks.ts (TanStack Query there). This app has no query library, so each hook is a small
// effect with a shared cache for the identical read, and a manual refetch.

import { useCallback, useEffect, useState } from 'react';
import { cachedRead, type MarketDetailView } from './chain';
import type { ApiMarket } from './api';
import { dataSource, type QuoteParams } from './index';
import type { Health, Market, Quote, RadarMarket, RadarWallet } from './types';

function useAsync<T>(read: (() => Promise<T>) | null, deps: unknown[]): { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  const [data, setData] = useState<T | undefined>(undefined);
  const [isLoading, setLoading] = useState(!!read);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  const refetch = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!read) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    read().then(
      (v) => {
        if (!live) return;
        setData(v);
        setError(null);
      },
      (e) => {
        if (!live) return;
        setError(e);
      },
    ).finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // The caller's deps decide when to read again; `read` is rebuilt each render on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, isLoading, error, refetch };
}

/** Every pm-AMM market, refreshed every 30 s while the page is visible. */
export function useMarkets(): { markets: Market[] | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => !document.hidden && setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  const r = useAsync(() => cachedRead('markets:ui', 5_000, () => dataSource().markets()), [tick]);
  return { markets: r.data, isLoading: r.isLoading, error: r.error, refetch: r.refetch };
}

/** One market with its history and public swaps. */
export function useMarket(address: string | undefined): { data: MarketDetailView | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  return useAsync(address ? () => dataSource().market(address) : null, [address]);
}

export type { QuoteParams };

/** A pm-AMM quote for an amount (the API prices it; the demo data prices it from the curve). */
export function useQuote(p: QuoteParams | null): { data: Quote | undefined; isLoading: boolean; isFetching: boolean; error: unknown } {
  const key = p ? `${p.market}:${p.action}:${p.side}:${p.amount}:${p.slippageBps ?? 0}` : null;
  const r = useAsync(p && key ? () => cachedRead(`quote:${key}`, 5_000, () => dataSource().quote(p)) : null, [key]);
  return { data: r.data, isLoading: r.isLoading, isFetching: r.isLoading, error: r.error };
}

export function useRadarMarket(address: string | undefined): { data: RadarMarket | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  return useAsync(address ? () => dataSource().radarMarket(address) : null, [address]);
}

export function useRadarWallet(wallet: string | undefined): { data: RadarWallet | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  return useAsync(wallet ? () => dataSource().radarWallet(wallet) : null, [wallet]);
}

export function useHealth(): { data: Health | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  return useAsync(() => dataSource().health(), []);
}

export type { ApiMarket };
