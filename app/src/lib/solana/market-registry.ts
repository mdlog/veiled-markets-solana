/**
 * Every market the app has loaded, by pm-AMM market id. Notes name a market by its u64 id (the circuit's `asset`);
 * the scanner and the Radar dossier map it back to an address through here.
 */
import type { Market } from './types'

const byId = new Map<string, Market>()

export function rememberMarkets(markets: Market[]) {
  for (const m of markets) byId.set(m.marketId, m)
}

export function marketById(id: string): Market | undefined {
  return byId.get(id)
}

export function marketAddressById(id: string): string | null {
  return byId.get(id)?.address ?? null
}
