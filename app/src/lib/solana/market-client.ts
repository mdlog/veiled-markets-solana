// What the market pages read from a market, in the names the NEAR pages import.
//
// NEAR-origin: the parts of src/lib/aleo-client.ts that read a market (getMarket, getMarketResolution,
// getCurrentBlockHeight, hasUserVotedOnMarket, MARKET_STATUS, MarketResolutionData, getProgramIdForMarket). On Solana
// the market is a pm-AMM account served by the services API; resolution is a venue feature that this deployment does
// not serve yet, so the resolution readers answer "none" instead of inventing a stage.

import type { MarketData, MarketResolutionData } from './market-client-types';
import { getNearMarket, getNearHeight, type NearMarket } from './chain';
import { PROGRAM_ID } from './market-client-types';
import { FEATURES, SECONDS_PER_TICK } from './config';
import { tickOf } from './chain';
import { requiredVoteBond, voteLeader } from './venue-advance';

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

/**
 * A venue market's resolution, from its Market account at the stage the clock has reached: the vote's leading or
 * counted outcome, the window that is running (the vote's, then the dispute's), the voters and the bonds. Null for a
 * pm-AMM market and for a venue market nobody has voted on (and that is not resolved).
 */
export async function getMarketResolution(marketId: string, _programId?: string): Promise<MarketResolutionData | null> {
  if (!FEATURES.venueMarkets || !/^\d+$/.test(marketId)) return null;
  const { readVenueMarket, readVenueLive } = await import('./venue');
  const d = await readVenueMarket(marketId).catch(() => null);
  if (!d) return null;
  const live = await readVenueLive(d.market).catch(() => null);
  if (!live) return null;
  const m = live.state;
  if (m.totalVoters === 0 && m.status !== MARKET_STATUS.RESOLVED) return null;
  const counted = m.votedOutcome || (voteLeader(m.bonds, m.n) ?? 0);
  return {
    market_id: d.market_id,
    winning_outcome: m.status === MARKET_STATUS.RESOLVED ? m.winner : counted,
    resolver: '',
    resolved_at: BigInt(tickOf(m.resolvedAt)),
    challenge_deadline: BigInt(tickOf(m.status === MARKET_STATUS.PENDING_RESOLUTION ? m.votingDeadline : m.disputeDeadline)),
    finalized: m.status === MARKET_STATUS.RESOLVED,
    round: m.totalVoters,
    proposer: '',
    proposed_outcome: counted,
    bond_amount: requiredVoteBond(m, live.rules),
    total_bonded: m.totalBonded,
  };
}

/** Whether this wallet has a bonded vote on a venue market (its Vote account exists until the bond is claimed). */
export async function hasUserVotedOnMarket(marketId: string, voter: string, _programId?: string): Promise<boolean> {
  if (!FEATURES.venueMarkets || !voter) return false;
  const { readVenueMarket, readVenueVote } = await import('./venue');
  const d = await readVenueMarket(marketId).catch(() => null);
  return d ? (await readVenueVote(d.market, voter)) !== null : false;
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
