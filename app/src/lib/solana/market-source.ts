// The market list source for lib/market-store, in the shape the NEAR store imported from its client.
//
// NEAR-origin: the market-reading exports of src/lib/aleo-client.ts (fetchAllMarkets, fetchMarketById,
// getCurrentBlockHeight, getProgramIdForMarket, initializeMarketIds, the registry getters, TOKEN_SYMBOLS,
// isTransientNetworkError, MarketData/AMMPoolData/MarketResolutionData). On Solana the records come from the
// services API (/v1/markets): a pm-AMM market is binary, addressed by its base58 account, and its reserves are
// rebuilt from the curve at the current price (lib/solana/chain nearMarketOf). Resolution is a venue feature
// this deployment does not serve, so resolution reads back as none rather than an invented stage.
import { marketList, marketDetail, type ApiMarket } from './api';
import { isMockData } from './mode';
import { mockMarkets } from './mock/source';
import { apiMarketOf, nearMarketOf, tickOf, venueNearMarket } from './chain';
import { getCurrentBlockHeight, getProgramIdForMarket } from './market-client';
import { initializeMarketIds, getOutcomeLabels as registryOutcomeLabels, getMarketThumbnailUrl } from './market-registry-client';
import { FEATURES } from './config';
import type { VenueMarketSummary } from '@veiled/sdk/api/types';
import type { VenueMarketState } from './venue-advance';
import type { VenueParams } from './venue-accounts';
import { isTransientNetworkError } from './network';
import type { MarketData, MarketResolutionData } from './market-client-types';

export type { MarketData, MarketResolutionData };
export { getCurrentBlockHeight, getProgramIdForMarket, initializeMarketIds, getMarketThumbnailUrl, isTransientNetworkError };

export interface AMMPoolData {
  market_id: string;
  reserve_1: bigint;
  reserve_2: bigint;
  reserve_3: bigint;
  reserve_4: bigint;
  total_liquidity: bigint;
  total_lp_shares: bigint;
  total_volume: bigint;
  total_trades: number;
}

/** Internal token slot for the one collateral (USDCX is the app's USDC slot; pages render it as mUSDC). */
export const TOKEN_SYMBOLS: Record<number, string> = { 3: 'USDCX' };

const names = new Map<string, string>();

/** The market's question text, registered from the API name when the list was fetched ('' when unknown). */
export function getQuestionText(key: string): string {
  return names.get(key) ?? '';
}

// Venue markets carry their metadata (POST /v1/venue/metadata): it is registered here when the list is fetched.
const venueLabels = new Map<string, string[]>();
const descriptions = new Map<string, string>();
const sources = new Map<string, string>();

/** A market's outcome labels: the venue metadata's, else the registry's. */
export const getOutcomeLabels = (key: string): string[] | null => venueLabels.get(key) ?? registryOutcomeLabels(key);

/** Registry display fields: venue markets have them from their metadata; pm-AMM markets do not. */
export const getMarketTransactionId = (_marketId: string): string | null => null;
export const getMarketDescription = (marketId: string): string | null => descriptions.get(marketId) || null;
export const getMarketResolutionSource = (marketId: string): string | null => sources.get(marketId) || null;

function rowOf(m: ApiMarket): { market: MarketData; pool: AMMPoolData; resolution?: MarketResolutionData; marketCredits?: bigint; programId?: string } {
  names.set(m.address, m.name);
  names.set(m.market_id, m.name);
  const nm = nearMarketOf(m);
  const pool: AMMPoolData = {
    market_id: m.address,
    reserve_1: BigInt(nm.reserves[0] ?? '0'),
    reserve_2: BigInt(nm.reserves[1] ?? '0'),
    reserve_3: BigInt(nm.reserves[2] ?? '0'),
    reserve_4: BigInt(nm.reserves[3] ?? '0'),
    total_liquidity: BigInt(nm.total_liquidity),
    total_lp_shares: BigInt(nm.total_lp_shares),
    total_volume: BigInt(nm.total_volume),
    total_trades: Number(nm.trades),
  };
  const market: MarketData = {
    id: nm.id,
    creator: nm.creator,
    resolver: nm.resolver,
    question_hash: nm.question_hash,
    category: nm.category,
    num_outcomes: nm.num_outcomes,
    deadline: BigInt(nm.deadline),
    resolution_deadline: BigInt(nm.resolution_deadline),
    status: nm.status,
    created_at: BigInt(nm.created_at),
    token_type: nm.token_type,
    parlay_leg: nm.parlay_leg === true,
  };
  // pm-AMM extras the store's Market carries (listed state, 10% buy cap, vault and trade panel data).
  const extra = market as MarketData & Record<string, unknown>;
  extra.address = m.address;
  extra.listed = m.listed;
  extra.curated = m.curated;
  extra.registered = m.registered;
  extra.tradable = m.tradable;
  extra.priceYes = m.price_yes;
  extra.endTs = m.end_ts;
  extra.startTs = m.start_ts;
  if (m.buy_cap != null) extra.buyCap = m.buy_cap;
  return { market, pool, marketCredits: BigInt(nm.market_credits), programId: getProgramIdForMarket() };
}

type Row = { market: MarketData; pool: AMMPoolData; resolution?: MarketResolutionData; marketCredits?: bigint; programId?: string };

/** A venue market (veiled_venue, /v1/venue/markets) in the store's row shape; the id is its decimal market id. */
export function venueRowOf(
  v: VenueMarketSummary,
  nowSec = Math.floor(Date.now() / 1000),
  live?: { state: VenueMarketState; rules: VenueParams } | null,
  parlayLeg = false,
): Row {
  const md = v.metadata;
  const question = md?.question || `Venue market #${v.market_id}`;
  names.set(v.market_id, question);
  names.set(v.market, question);
  if (md?.outcomeLabels?.length === v.n) venueLabels.set(v.market_id, md.outcomeLabels);
  if (md?.description) descriptions.set(v.market_id, md.description);
  if (md?.resolutionSource) sources.set(v.market_id, md.resolutionSource);
  // With the Market account, the status is the stage the clock has reached (a closed vote counted, and so on).
  const nm = venueNearMarket(v, live?.state, live?.rules, nowSec);
  const reserve = (k: number) => BigInt(v.reserves[k] ?? '0');
  const pool: AMMPoolData = {
    market_id: v.market_id,
    reserve_1: reserve(0),
    reserve_2: reserve(1),
    reserve_3: reserve(2),
    reserve_4: reserve(3),
    total_liquidity: BigInt(v.collateral),
    total_lp_shares: BigInt(v.total_lp),
    total_volume: BigInt(v.volume),
    total_trades: Number(v.trades),
  };
  const market: MarketData = {
    id: v.market_id,
    creator: '',
    resolver: '',
    question_hash: v.market_id,
    category: md?.category ?? 0,
    num_outcomes: v.n,
    deadline: BigInt(nm.deadline),
    resolution_deadline: BigInt(nm.resolution_deadline),
    status: nm.status,
    created_at: BigInt(nm.created_at),
    token_type: 3,
    // Listed by /v1/venue/parlay/legs: approved for parlays, active and open (FEATURES.parlays).
    parlay_leg: parlayLeg,
  };
  const extra = market as MarketData & Record<string, unknown>;
  extra.address = v.market;
  extra.venue = true;
  extra.listed = v.listed;
  extra.tradable = nm.status === 1 && nowSec < v.close_ts;
  extra.priceYes = v.prices[0];
  extra.endTs = v.close_ts;
  extra.startTs = v.created_at;
  // A resolved market carries its resolution: the winners-first window (LP withdrawals wait for it) counts from it.
  const resolvedAt = live?.state.resolvedAt || v.resolved_at || 0;
  const resolution: MarketResolutionData | undefined =
    nm.status === 3 && resolvedAt > 0
      ? {
          market_id: v.market_id,
          winning_outcome: nm.tally?.winning_outcome || v.winner || 0,
          resolver: '',
          resolved_at: BigInt(tickOf(resolvedAt)),
          challenge_deadline: BigInt(tickOf(resolvedAt)),
          finalized: true,
          round: nm.tally?.total_voters ?? 0,
          proposer: '',
          proposed_outcome: nm.tally?.winning_outcome || v.winner || 0,
          bond_amount: 0n,
          total_bonded: BigInt(nm.tally?.total_bonded ?? '0'),
        }
      : undefined;
  return { market, pool, resolution, marketCredits: BigInt(v.collateral), programId: getProgramIdForMarket() };
}

/** The venue markets when FEATURES.venueMarkets is on (a venue outage leaves the pm-AMM list as it is). */
async function venueRows(): Promise<Row[]> {
  if (!FEATURES.venueMarkets) return [];
  const { listVenueMarkets } = await import('./venue');
  const [list, legs] = await Promise.all([listVenueMarkets().catch(() => []), parlayLegIds()]);
  return list.map((v) => venueRowOf(v, undefined, undefined, legs.has(v.market_id)));
}

/** The venue market ids a parlay slip may use now (empty while FEATURES.parlays is off or the pool is unreadable). */
async function parlayLegIds(): Promise<Set<string>> {
  if (!FEATURES.parlays) return new Set();
  const { listParlayLegs } = await import('./parlay');
  return new Set((await listParlayLegs().catch(() => [])).map((l) => l.market_id));
}

/** Every pm-AMM market the API lists, then the venue's, in the store's row shape. */
export async function fetchAllMarkets(): Promise<Row[]> {
  // pm-AMM markets are listed only while FEATURES.pmamm is on; held shares stay reachable by id (fetchMarketById).
  if (isMockData()) return [...(FEATURES.pmamm ? mockMarkets().map((m) => rowOf(apiMarketOf(m))) : []), ...(await venueRows())];
  const [pm, venue] = await Promise.all([FEATURES.pmamm ? marketList() : Promise.resolve({ markets: [] }), venueRows()]);
  return [...pm.markets.map(rowOf), ...venue];
}

/** One market by address, or null when the API has no such market. */
export async function fetchMarketById(marketId: string): Promise<{ market: MarketData; pool: AMMPoolData; resolution?: MarketResolutionData; marketCredits?: bigint; programId?: string } | null> {
  if (isMockData()) {
    const m = mockMarkets().find((x) => x.address === marketId || x.marketId === marketId);
    if (m) return rowOf(apiMarketOf(m));
    return venueRowById(marketId);
  }
  // A decimal id is a venue market's (a pm-AMM market is keyed by its base58 address).
  if (FEATURES.venueMarkets && /^\d+$/.test(marketId)) return venueRowById(marketId);
  try {
    const detail = await marketDetail(marketId);
    return rowOf(detail.market);
  } catch {
    return venueRowById(marketId);
  }
}

/** One venue market by decimal id or PDA, in the store's row shape, or null. */
async function venueRowById(key: string): Promise<Row | null> {
  if (!FEATURES.venueMarkets) return null;
  const { readVenueMarket, readVenueState, readVenueRules } = await import('./venue');
  const v = await readVenueMarket(key).catch(() => null);
  if (!v) return null;
  const [state, rules, legs] = await Promise.all([readVenueState(v.market).catch(() => null), readVenueRules().catch(() => null), parlayLegIds()]);
  return venueRowOf(v, undefined, state && rules ? { state, rules } : null, legs.has(v.market_id));
}
