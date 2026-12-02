import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { isAddress } from '@/lib/base58'
import { dataSource } from './index'
import type { QuoteParams } from './source'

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

export function useMarkets() {
  return useQuery({
    queryKey: qk.markets,
    queryFn: () => dataSource.markets(),
    staleTime: 25_000,
    refetchInterval: 30_000,
  })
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
