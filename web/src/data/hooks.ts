import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { config as appConfig } from '@/config'
import { isAddress } from '@/lib/base58'
import { dataSource } from './index'
import type { QuoteParams } from './source'
import type { Market } from './types'

export const qk = {
  config: ['config'] as const,
  markets: ['markets'] as const,
  market: (a: string) => ['market', a] as const,
  quote: (p: QuoteParams) => ['quote', p.market, p.action, p.side, p.amount, p.slippageBps ?? 0] as const,
  radarMarket: (a: string) => ['radar', 'market', a] as const,
  radarWallet: (w: string) => ['radar', 'wallet', w] as const,
  health: ['health'] as const,
}

export function useApiConfig() {
  return useQuery({ queryKey: qk.config, queryFn: () => dataSource.config(), staleTime: 60_000 })
}

// After the first page has painted, or once someone has clicked or typed (the browser then stops reporting
// largest paints), lists are fetched at once.
let settled = false
if (typeof window !== 'undefined') {
  const settle = () => {
    settled = true
  }
  window.addEventListener('pointerdown', settle, { capture: true, once: true })
  window.addEventListener('keydown', settle, { capture: true, once: true })
}

/**
 * False until the page's largest paint after this mount has happened (at most `maxWaitMs`, on the first page load
 * only). A large fetch started after it cannot hold back that paint on a slow connection.
 */
export function useAfterFirstPaint(maxWaitMs = 150): boolean {
  const [ready, setReady] = useState(settled)
  useEffect(() => {
    if (ready) return
    const since = performance.now()
    let observer: PerformanceObserver | undefined
    const finish = () => {
      settled = true
      observer?.disconnect()
      clearTimeout(timer)
      setReady(true)
    }
    const timer = window.setTimeout(finish, maxWaitMs)
    try {
      observer = new PerformanceObserver((list) => {
        if (list.getEntries().some((e) => e.startTime >= since)) finish()
      })
      observer.observe({ type: 'largest-contentful-paint' })
    } catch {
      // no largest-contentful-paint entries in this browser: the timer decides
    }
    return () => {
      observer?.disconnect()
      clearTimeout(timer)
    }
  }, [ready, maxWaitMs])
  return ready
}

export function useMarkets(opts: { afterFirstPaint?: boolean } = {}) {
  const ready = useAfterFirstPaint()
  const waiting = opts.afterFirstPaint === true && !ready
  const q = useQuery({
    queryKey: qk.markets,
    queryFn: () => dataSource.markets(),
    staleTime: 25_000,
    refetchInterval: 30_000,
    enabled: !waiting,
  })
  // A query held back for the first paint is still loading, not empty.
  return waiting && q.data === undefined ? { ...q, isLoading: true } : q
}

export function useMarket(address: string | undefined) {
  return useQuery({
    queryKey: qk.market(address ?? ''),
    queryFn: () => dataSource.market(address ?? ''),
    enabled: !!address,
    staleTime: 15_000,
    refetchInterval: 30_000,
  })
}

export function useQuote(p: QuoteParams | null) {
  return useQuery({
    queryKey: p ? qk.quote(p) : ['quote', 'none'],
    queryFn: () => dataSource.quote(p as QuoteParams),
    enabled: !!p && p.amount > 0,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    retry: false,
  })
}

export function useRadarMarket(address: string | undefined) {
  return useQuery({
    queryKey: qk.radarMarket(address ?? ''),
    queryFn: () => dataSource.radarMarket(address ?? ''),
    enabled: !!address,
    staleTime: 30_000,
  })
}

export function useRadarWallet(wallet: string | undefined) {
  return useQuery({
    queryKey: qk.radarWallet(wallet ?? ''),
    queryFn: () => dataSource.radarWallet(wallet ?? ''),
    enabled: !!wallet && isAddress(wallet),
    staleTime: 30_000,
  })
}

export function useHealth() {
  return useQuery({ queryKey: qk.health, queryFn: () => dataSource.health(), staleTime: 30_000 })
}

/**
 * The market Radar opens on: the configured hero market while anyone still holds it, else the deepest live market
 * that has holders (devnet markets resolve and empty out, so a fixed address goes stale). Reads at most four markets.
 */
export function useHeroMarket(markets: Market[] | undefined): { market: Market | undefined; isLoading: boolean } {
  const qc = useQueryClient()
  const now = Date.now() / 1000
  const hero = appConfig.heroMarket ? markets?.find((m) => m.address === appConfig.heroMarket) : undefined
  const live = (markets ?? [])
    .filter((m) => !m.resolved && m.endTs > now && m !== hero)
    .sort((a, b) => Number(b.curated) - Number(a.curated) || b.liquidity - a.liquidity)
  const candidates = [...(hero ? [hero] : []), ...live].slice(0, 4)
  const pick = useQuery({
    queryKey: ['hero-market', candidates.map((m) => m.address)],
    enabled: candidates.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      for (const m of candidates) {
        const r = await qc
          .fetchQuery({ queryKey: qk.radarMarket(m.address), queryFn: () => dataSource.radarMarket(m.address), staleTime: 30_000 })
          .catch(() => null)
        if (r && r.holders.length > 0) return m.address
      }
      return candidates[0]?.address ?? null
    },
  })
  const market = candidates.find((m) => m.address === pick.data) ?? (pick.isLoading ? undefined : candidates[0])
  return { market, isLoading: !markets || pick.isLoading }
}
