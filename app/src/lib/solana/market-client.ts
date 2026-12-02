// What the market pages read from a market, in the names the NEAR pages import.
//
// NEAR-origin: the parts of src/lib/aleo-client.ts that read a market (getMarket, getMarketResolution,
// getCurrentBlockHeight, hasUserVotedOnMarket, MARKET_STATUS, MarketResolutionData, getProgramIdForMarket). On Solana
// the market is a pm-AMM account served by the services API; resolution is a venue feature that this deployment does
// not serve yet, so the resolution readers answer "none" instead of inventing a stage.

import type { MarketData, MarketResolutionData } from './market-client-types';
import { getNearMarket, getNearHeight, type NearMarket } from './chain';
import { PROGRAM_ID } from './market-client-types';
import { SECONDS_PER_TICK } from './config';

export const MARKET_STATUS = {
  ACTIVE: 1,
  CLOSED: 2,
  RESOLVED: 3,
  CANCELLED: 4,
  PENDING_RESOLUTION: 5,
  PENDING_FINALIZATION: 6,
  DISPUTED: 7,
} as const;

export { PROGRAM_ID as MARKET_PROGRAM_ID };
export type { MarketData, MarketResolutionData };

/** One program on Solana: the Veiled program (pm-AMM markets are read through it). */
export const getProgramIdForMarket = (_tokenType?: string, _explicit?: string | null): string => PROGRAM_ID;
export const getProgramIdForToken = (_tokenType?: string): string => PROGRAM_ID;

/** The chain's clock as a tick (unix seconds / 4): the height the NEAR pages count in. */
export async function getCurrentBlockHeight(): Promise<bigint> {
  return getNearHeight();
}

/** A market as the pages read it (pm-AMM binary: yes/no). */
export async function getMarket(marketId: string): Promise<MarketData | null> {
  const m = await getNearMarket(marketId).catch(() => null);
  if (!m) return null;
  return {
    id: m.id,
    creator: m.creator,
    resolver: m.resolver,
    question_hash: m.question_hash,
    category: m.category,
    num_outcomes: m.num_outcomes,
    deadline: BigInt(m.deadline),
    resolution_deadline: BigInt(m.resolution_deadline),
    status: m.status,
    created_at: BigInt(m.created_at),
    token_type: m.token_type,
    parlay_leg: m.parlay_leg === true,
  };
}

/** Resolution state: a venue feature, so there is none to read on this deployment. */
export async function getMarketResolution(_marketId: string, _programId?: string): Promise<MarketResolutionData | null> {
  return null;
}

/** Whether this wallet voted: votes are a venue feature, so never yet. */
export async function hasUserVotedOnMarket(_marketId: string, _voter: string, _programId?: string): Promise<boolean> {
  return false;
}

/** The market list as the pages expect it. */
export async function listMarkets(): Promise<NearMarket[]> {
  const { listNearMarkets } = await import('./chain');
  return listNearMarkets();
}

/** Time left, from ticks: "2d 3h", "5h 12m", "45m". */
export function formatTimeRemaining(deadlineBlock: bigint, currentBlock: bigint): string {
  const left = deadlineBlock - currentBlock;
  if (left <= 0n) return 'Ended';
  const seconds = Number(left) * SECONDS_PER_TICK;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}
