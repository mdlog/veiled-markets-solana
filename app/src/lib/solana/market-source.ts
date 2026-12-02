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
import { apiMarketOf, nearMarketOf } from './chain';
import { getCurrentBlockHeight, getProgramIdForMarket } from './market-client';
import { initializeMarketIds, getOutcomeLabels, getMarketThumbnailUrl } from './market-registry-client';
import { isTransientNetworkError } from './network';
import type { MarketData, MarketResolutionData } from './market-client-types';

export type { MarketData, MarketResolutionData };
export { getCurrentBlockHeight, getProgramIdForMarket, initializeMarketIds, getOutcomeLabels, getMarketThumbnailUrl, isTransientNetworkError };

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

/** Registry display fields the API does not carry yet. */
export const getMarketTransactionId = (_marketId: string): string | null => null;
export const getMarketDescription = (_marketId: string): string | null => null;
export const getMarketResolutionSource = (_marketId: string): string | null => null;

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

/** Every pm-AMM market the API lists, in the store's row shape. */
export async function fetchAllMarkets(): Promise<Array<{ market: MarketData; pool: AMMPoolData; resolution?: MarketResolutionData; marketCredits?: bigint; programId?: string }>> {
  if (isMockData()) return mockMarkets().map((m) => rowOf(apiMarketOf(m)));
  const { markets } = await marketList();
  return markets.map(rowOf);
}

/** One market by address, or null when the API has no such market. */
export async function fetchMarketById(marketId: string): Promise<{ market: MarketData; pool: AMMPoolData; resolution?: MarketResolutionData; marketCredits?: bigint; programId?: string } | null> {
  if (isMockData()) {
    const m = mockMarkets().find((x) => x.address === marketId || x.marketId === marketId);
    return m ? rowOf(apiMarketOf(m)) : null;
  }
  try {
    const detail = await marketDetail(marketId);
    return rowOf(detail.market);
  } catch {
    return null;
  }
}
