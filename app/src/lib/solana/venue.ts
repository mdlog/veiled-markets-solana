// Venue markets (veiled_venue) as the NEAR pages read them: the list and detail from /v1/venue/*, the resolution state
// from the Market account on chain (the API does not serve votes, disputes or the committee yet), and the venue's
// quotes. In demo mode (?source=mock) the same reads come from the demo venue (mock/venue.ts).
//
// NEAR-origin: the venue reads of src/lib/near/chain.ts (get_market, list_markets, get_config, get_vote,
// get_committee) and the quote helpers of src/lib/near/amm.ts. A venue market is addressed by its decimal market id
// (the asset of its notes) or by its Market PDA; the UI id is the decimal id.
import type { VenueMarketDetailResponse, VenueMarketSummary, VenueMetadata, VenueMetadataPostResponse, VenueQuoteAction, VenueQuoteResponse } from '@veiled/sdk/api/types';
import { createApi, toDataError } from './api';
import { DataError } from './errors';
import { isMockData } from './mode';
import { cachedView, invalidateViews } from './rpc';
import { advance, VENUE_STATUS, type VenueMarketState } from './venue-advance';
import {
  readCommitteeAccount,
  readCommitteeVoteAccount,
  readMarketAccount,
  readVenueParams,
  readVoteAccount,
  type VenueCommittee,
  type VenueParams,
  type VenueVote,
} from './venue-accounts';
import {
  MOCK_VENUE_PARAMS,
  mockPostMetadata,
  mockVenueAccount,
  mockVenueCommittee,
  mockVenueCommitteeVote,
  mockVenueMarket,
  mockVenueMarkets,
  mockVenueQuote,
  mockVenueVote,
} from './mock/venue';
import { walletStore } from './wallet-store';

export type { VenueMarketDetailResponse, VenueMarketSummary, VenueMetadata, VenueParams, VenueVote, VenueCommittee };

const api = createApi();

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toDataError(e, path);
  }
}

/** The status names /v1/venue/* uses, as the NEAR status numbers (1 ACTIVE … 7 DISPUTED). */
export const VENUE_STATUS_NUMBER: Record<string, number> = {
  active: VENUE_STATUS.ACTIVE,
  closed: VENUE_STATUS.CLOSED,
  resolved: VENUE_STATUS.RESOLVED,
  cancelled: VENUE_STATUS.CANCELLED,
  pending_resolution: VENUE_STATUS.PENDING_RESOLUTION,
  pending_finalization: VENUE_STATUS.PENDING_FINALIZATION,
  disputed: VENUE_STATUS.DISPUTED,
};

/** A decimal venue market id ("4009151831334233383"). */
export const isVenueId = (key: string): boolean => /^\d+$/.test(key);

/** Every venue market the API lists (all statuses), newest first. */
export function listVenueMarkets(): Promise<VenueMarketSummary[]> {
  if (isMockData()) return Promise.resolve(mockVenueMarkets());
  return cachedView('venue:list', 5000, async () => {
    const out: VenueMarketSummary[] = [];
    const limit = 200;
    for (let offset = 0; offset < 2000; offset += limit) {
      const page = await call('/v1/venue/markets', () => api.venueMarkets({ offset, limit }));
      out.push(...page.markets);
      if (out.length >= page.count || page.markets.length < limit) break;
    }
    return out;
  });
}

/** One venue market by decimal id or PDA, or null when there is none. */
export function readVenueMarket(key: string): Promise<VenueMarketDetailResponse | null> {
  if (isMockData()) return Promise.resolve(mockVenueMarket(key));
  return cachedView(`venue:market:${key}`, 3000, async () => {
    try {
      return await call(`/v1/venue/markets/${key}`, () => api.venueMarket(key));
    } catch (e) {
      if (e instanceof DataError && (e.code === 'not-found' || /bad_input|not_a_venue_market|market_not_found/i.test(e.detail ?? ''))) return null;
      throw e;
    }
  });
}

/** The venue's parameters (fees, minimums, resolution windows and bonds), or null before the venue exists. */
export function readVenueRules(): Promise<VenueParams | null> {
  if (isMockData()) return Promise.resolve(MOCK_VENUE_PARAMS);
  return readVenueParams();
}

/** The Market account's resolution state, as stored (null when unreadable). */
export function readVenueState(pda: string): Promise<(VenueMarketState & { id: bigint }) | null> {
  if (isMockData()) return Promise.resolve(mockVenueAccount(pda));
  return readMarketAccount(pda).catch(() => null);
}

/** The resolution state with the clock applied: what the next instruction will see (the program settles on use). */
export async function readVenueLive(pda: string): Promise<{ state: VenueMarketState; rules: VenueParams } | null> {
  const [state, rules] = await Promise.all([readVenueState(pda), readVenueRules()]);
  if (!state || !rules) return null;
  return { state: advance(state, rules, Math.floor(Date.now() / 1000)), rules };
}

/** A wallet's vote on a market, or null. */
export function readVenueVote(pda: string, voter: string): Promise<VenueVote | null> {
  if (isMockData()) return Promise.resolve(mockVenueVote(pda, voter));
  return readVoteAccount(pda, voter).catch(() => null);
}

/** The resolution committee, or null before the admin sets one. A failed read throws (it is not "no committee"). */
export function readVenueCommittee(): Promise<VenueCommittee | null> {
  if (isMockData()) return Promise.resolve(mockVenueCommittee(walletStore.get().publicKey));
  return readCommitteeAccount();
}

/** A committee member's vote on a market (its outcome), or null. */
export function readVenueCommitteeVote(pda: string, member: string): Promise<number | null> {
  if (isMockData()) return Promise.resolve(mockVenueCommitteeVote(pda, member));
  return readCommitteeVoteAccount(pda, member).catch(() => null);
}

/** The venue's own quote (no relayer fee): shares for a buy, USDC for a sell, LP units for an add. */
export function venueQuote(q: { market: string; action: VenueQuoteAction; amount: bigint; outcome?: number; slippageBps?: number }): Promise<VenueQuoteResponse> {
  if (isMockData()) return Promise.resolve(mockVenueQuote(q));
  return call('/v1/venue/quote', () => api.venueQuote(q));
}

/** Posts the metadata (the API stores it and answers with the hash MKT_CREATE binds and the PDA it will create). */
export function postVenueMetadata(metadata: VenueMetadata): Promise<VenueMetadataPostResponse> {
  if (isMockData()) return Promise.resolve(mockPostMetadata(metadata));
  return call('/v1/venue/metadata', () => api.postVenueMetadata(metadata));
}

/** Forget the cached venue reads (after a venue action, so the next read is fresh). */
export function invalidateVenue(): void {
  invalidateViews('venue');
}

/** The question, labels and source a venue market shows, with fallbacks for one listed without metadata. */
export function venueDisplay(m: VenueMarketSummary): { question: string; labels: string[]; description: string; source: string; category: number } {
  const md = m.metadata;
  const labels = md?.outcomeLabels?.length === m.n ? md.outcomeLabels : m.n === 2 ? ['Yes', 'No'] : Array.from({ length: m.n }, (_, i) => `Outcome ${i + 1}`);
  return {
    question: md?.question || `Venue market #${m.market_id}`,
    labels,
    description: md?.description ?? '',
    source: md?.resolutionSource ?? '',
    category: md?.category ?? 0,
  };
}
