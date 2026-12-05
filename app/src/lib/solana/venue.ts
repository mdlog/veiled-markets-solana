// Venue markets (veiled_venue) as the NEAR pages read them: the list and detail from /v1/venue/*, the resolution state
// from the same responses (`resolution`, `phase`) and /v1/venue/markets/:id/votes, the venue's settings from
// /v1/config `venue`, and the venue's quotes. Nothing here reads the RPC. In demo mode (?source=mock) the same reads
// come from the demo venue (mock/venue.ts).
//
// NEAR-origin: the venue reads of src/lib/near/chain.ts (get_market, list_markets, get_config, get_vote,
// get_committee) and the quote helpers of src/lib/near/amm.ts. A venue market is addressed by its decimal market id
// (the asset of its notes) or by its Market PDA; the UI id is the decimal id.
import type {
  VenueActivity,
  VenueMarketDetailResponse,
  VenueMarketSummary,
  VenueMetadata,
  VenueMetadataPostResponse,
  VenuePhase,
  VenueQuoteAction,
  VenueQuoteResponse,
  VenueTradesResponse,
  VenueVoterResponse,
  VenueVotesResponse,
} from '@veiled/sdk/api/types';
import { createApi, toDataError } from './api';
import { DataError } from './errors';
import { isMockData } from './mode';
import { cachedView, invalidateViews } from './rpc';
import { advance, VENUE_STATUS, type VenueMarketState } from './venue-advance';
import type { VenueCommittee, VenueParams, VenueVote } from './venue-accounts';
import { committeeOfConfig, stateOfResolution, venueParamsOf, voteOfApi } from './venue-resolution';
import {
  MOCK_VENUE_PARAMS,
  mockPostMetadata,
  mockVenueAccount,
  mockVenueCommittee,
  mockVenueCommitteeVote,
  mockVenueMarket,
  mockVenueMarkets,
  mockVenueQuote,
  mockVenueTrades,
  mockVenueVote,
  mockVenueVoter,
  mockVenueVotes,
} from './mock/venue';
import { walletStore } from './wallet-store';

export type { VenueActivity, VenueMarketDetailResponse, VenueMarketSummary, VenueMetadata, VenueParams, VenuePhase, VenueVote, VenueCommittee, VenueVoterResponse, VenueVotesResponse };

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

/**
 * Every venue market the API lists (all statuses, or one phase), newest first. Only listed markets, those whose text
 * was posted to POST /v1/venue/metadata (and so checked against the market standards): a market created on chain
 * without it is not offered anywhere (`listed=true`), though its page still opens by id. The API also leaves out the
 * markets its operator hid (test and smoke markets). `includeHidden` asks for both kinds, for the places that name a
 * market a wallet already holds (Portfolio, parlay tickets) rather than offer it; `includeUnlisted` for the unlisted
 * ones only.
 */
export function listVenueMarkets(f: { phase?: VenuePhase; includeHidden?: boolean; includeUnlisted?: boolean } = {}): Promise<VenueMarketSummary[]> {
  const listedOnly = !f.includeHidden && !f.includeUnlisted;
  if (isMockData()) return Promise.resolve(mockVenueMarkets().filter((m) => (!f.phase || m.phase === f.phase) && (!listedOnly || m.listed)));
  return cachedView(`venue:list:${f.phase ?? ''}:${f.includeHidden ? 'all' : 'shown'}:${listedOnly ? 'listed' : 'any'}`, 5000, async () => {
    const out: VenueMarketSummary[] = [];
    const limit = 200;
    for (let offset = 0; offset < 2000; offset += limit) {
      const page = await call('/v1/venue/markets', () =>
        api.venueMarkets({ offset, limit, ...(f.phase ? { phase: f.phase } : {}), ...(f.includeHidden ? { include_hidden: true } : {}), ...(listedOnly ? { listed: true } : {}) }),
      );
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

/**
 * The venue's parameters (fees, minimums, resolution windows, bond floor and committee quorum) from /v1/config
 * `venue`, or null before the venue exists.
 */
export function readVenueRules(): Promise<VenueParams | null> {
  if (isMockData()) return Promise.resolve(MOCK_VENUE_PARAMS);
  return cachedView('venue:rules', 30_000, async () => {
    const c = await call('/v1/config', () => api.config());
    return c.venue ? venueParamsOf(c.venue, c) : null;
  });
}

/** The Market account's resolution state, as stored, from the API's `resolution` (null when unreadable). */
export async function readVenueState(pda: string): Promise<(VenueMarketState & { id: bigint }) | null> {
  if (isMockData()) return mockVenueAccount(pda);
  const d = await readVenueMarket(pda).catch(() => null);
  return d ? stateOfResolution(d) : null;
}

/** A market's votes, dispute, committee votes and the bonds a vote or a dispute costs now (public data). */
export function readVenueVotes(key: string): Promise<VenueVotesResponse | null> {
  if (isMockData()) return Promise.resolve(mockVenueVotes(key));
  return cachedView(`venue:votes:${key}`, 4000, async () => {
    try {
      return await call(`/v1/venue/markets/${key}/votes`, () => api.venueVotes(key));
    } catch (e) {
      if (e instanceof DataError && (e.code === 'not-found' || /bad_input|not_a_venue_market|market_not_found/i.test(e.detail ?? ''))) return null;
      throw e;
    }
  });
}

/** A market's trades and LP changes, newest first (`before` is the previous page's `next`). Relayed: no wallet. */
export function readVenueTrades(key: string, f: { limit?: number; before?: string } = {}): Promise<VenueTradesResponse> {
  if (isMockData()) return Promise.resolve(mockVenueTrades(key, f));
  return cachedView(`venue:trades:${key}:${f.limit ?? ''}:${f.before ?? ''}`, 4000, () => call(`/v1/venue/markets/${key}/trades`, () => api.venueTrades(key, f)));
}

/**
 * A wallet's votes, disputes and committee votes, each bond with what it can do now. Votes are public and signed by
 * the wallet, so this is the one venue read that names it.
 */
export function readVenueVoter(voter: string): Promise<VenueVoterResponse> {
  if (isMockData()) return Promise.resolve(mockVenueVoter(voter));
  return cachedView(`venue:voter:${voter}`, 5000, () => call('/v1/venue/votes', () => api.venueVoter(voter, { limit: 100 })));
}

/** The resolution state with the clock applied: what the next instruction will see (the program settles on use). */
export async function readVenueLive(pda: string): Promise<{ state: VenueMarketState; rules: VenueParams } | null> {
  const [state, rules] = await Promise.all([readVenueState(pda), readVenueRules()]);
  if (!state || !rules) return null;
  return { state: advance(state, rules, Math.floor(Date.now() / 1000)), rules };
}

/** A wallet's vote on a market (from the market's public /votes), or null. */
export async function readVenueVote(pda: string, voter: string): Promise<VenueVote | null> {
  if (isMockData()) return mockVenueVote(pda, voter);
  const v = await readVenueVotes(pda).catch(() => null);
  const mine = v?.votes.find((x) => x.voter === voter);
  return mine ? voteOfApi(mine) : null;
}

/**
 * The resolution committee (its members and quorum, from /v1/config `venue`), or null before the admin sets one. A
 * failed read throws (it is not "no committee").
 */
export function readVenueCommittee(): Promise<VenueCommittee | null> {
  if (isMockData()) return Promise.resolve(mockVenueCommittee(walletStore.get().publicKey));
  return cachedView('venue:committee', 30_000, async () => committeeOfConfig((await call('/v1/config', () => api.config())).venue));
}

/** A committee member's vote on a market (its outcome), or null. */
export async function readVenueCommitteeVote(pda: string, member: string): Promise<number | null> {
  if (isMockData()) return mockVenueCommitteeVote(pda, member);
  const v = await readVenueVotes(pda).catch(() => null);
  return v?.committee.votes.find((x) => x.member === member)?.outcome ?? null;
}

/**
 * The venue's own quote (no relayer fee): shares for a buy, USDC for a sell, LP units for an add. `side`: an LP
 * withdrawal's LP class (0 regular, the default; 1 the creator's founder LP).
 */
export function venueQuote(q: { market: string; action: VenueQuoteAction; amount: bigint; outcome?: number; side?: number; slippageBps?: number }): Promise<VenueQuoteResponse> {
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
