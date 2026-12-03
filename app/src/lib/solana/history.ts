// Price history from the API, for the probability chart: a venue market's outcome prices after each indexed trade or
// LP change (/v1/venue/markets/:id/history), and a pm-AMM market's YES price after each swap (/v1/markets/:address).
// Nothing here reads the RPC. In demo mode the venue points come from the demo venue's trades.
//
// NEAR-origin: src/lib/price-history.ts kept snapshots the browser took (Supabase or localStorage); on Solana the
// indexer has every trade, so the chart shows the chain's own prices.
import { createApi, marketDetail, toDataError } from './api';
import { FEATURES } from './config';
import { isMockData } from './mode';
import { cachedView } from './rpc';
import { mockVenueHistory } from './mock/venue';

export interface PricePoint {
  /** ms */
  t: number;
  /** Price of each outcome, 0..1. */
  p: number[];
}

const api = createApi();

/** The venue market's points (oldest first), or null when this is not a venue market. */
async function venuePoints(id: string): Promise<PricePoint[] | null> {
  if (!FEATURES.venueMarkets || !/^\d+$/.test(id)) return null;
  const res = isMockData()
    ? mockVenueHistory(id)
    : await cachedView(`venue:history:${id}`, 10_000, async () => {
        try {
          return await api.venueHistory(id, { limit: 500 });
        } catch (e) {
          throw toDataError(e, `/v1/venue/markets/${id}/history`);
        }
      });
  if (!res) return null;
  return res.points.filter((x) => x.ts !== null).map((x) => ({ t: (x.ts as number) * 1000, p: x.prices }));
}

/** The pm-AMM market's points (oldest first), or null when this is not one the API lists. */
async function pmAmmPoints(address: string): Promise<PricePoint[] | null> {
  if (isMockData() || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return null;
  const d = await cachedView(`market:history:${address}`, 10_000, () => marketDetail(address));
  return d.history.filter((x) => x.ts !== null).map((x) => ({ t: (x.ts as number) * 1000, p: [x.price_yes, 1 - x.price_yes] }));
}

/** A market's price history from the API since `since` (ms), oldest first; null when the API has none for it. */
export async function chainPriceHistory(marketId: string, since?: number): Promise<PricePoint[] | null> {
  const points = (await venuePoints(marketId)) ?? (await pmAmmPoints(marketId));
  return points ? points.filter((x) => since === undefined || x.t >= since) : null;
}
