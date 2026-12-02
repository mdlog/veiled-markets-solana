// Market page URLs. On NEAR a page was addressed by the hash of the transaction that created the market, and an
// index mapped market id → hash. On Solana a market is its own account address, so the id *is* the URL: no index, no
// confirmation step, and a link never shows a different market in another browser.
//
// NEAR-origin: src/lib/near/market-tx.ts (same exported names, so the pages only change their import path).
import { create } from 'zustand';
import { nearId } from './ids';

interface MarketTxState {
  /** Kept for the pages that read it: on Solana there is no id → hash index, so it stays empty. */
  byId: Record<string, string>;
  loading: boolean;
  /** No-op: the market list needs no hashes filled in. */
  refresh: (wantedIds?: string[]) => Promise<void>;
  /** No-op: a market's page URL is its address. */
  remember: (marketId: string, txHash: string) => void;
  /** The market a /market/<param> URL points at, as the UI id, or null. */
  resolve: (txHash: string) => Promise<string | null>;
  /** The address a market page uses, once it is known (always, on Solana). */
  confirm: (marketId: string) => Promise<string | null>;
}

export const useMarketTx = create<MarketTxState>(() => ({
  byId: {},
  loading: false,
  refresh: async () => undefined,
  remember: () => undefined,
  resolve: async (param) => {
    try {
      return nearId(param);
    } catch {
      return null;
    }
  },
  confirm: async (marketId) => {
    try {
      return nearId(marketId);
    } catch {
      return null;
    }
  },
}));

/** Kept for the create page's flow: the market a transaction made. Creation is a venue feature (not served yet). */
export async function waitForCreatedMarket(txHash: string): Promise<string | null> {
  const id = await useMarketTx.getState().resolve(txHash).catch(() => null);
  return id;
}

/** The page URL for a market: /market/<address or id>. */
export function marketPath(marketId: string, byId: Record<string, string> = useMarketTx.getState().byId): string {
  try {
    const key = nearId(marketId);
    return `/market/${byId[key] ?? key}`;
  } catch {
    return `/market/${marketId}`;
  }
}

/** React helper: a marketPath that re-renders once the index loads (nothing to wait for on Solana). */
export function useMarketPath(): (marketId: string) => string {
  const byId = useMarketTx((s) => s.byId);
  return (marketId: string) => marketPath(marketId, byId);
}
