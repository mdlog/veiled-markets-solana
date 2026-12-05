// The program's settings, as the governance page shows them.
//
// NEAR-origin: the NearConfig view of src/lib/near/chain.ts. On Solana these come from the Veiled Config account:
// /v1/config gives the fee bounds and caps now; the venue's resolution settings (vote window, bonds, committee) are
// part of the venue release, so they read 0 until it is live (the page says which).

import { readConfig } from './api';
import { cachedRead } from './chain';
import { WINNER_CLAIM_PRIORITY_BLOCKS } from './market-constants';
import { FEATURES, SECONDS_PER_TICK } from './config';
import { readVenueMarket, readVenueRules, readVenueVote } from './venue';

export const getNearConfig = () =>
  cachedRead('config:governance', 30_000, async () => {
    const cfg = await readConfig();
    const v = FEATURES.venueMarkets ? await readVenueRules().catch(() => null) : null;
    if (v) {
      // The venue's VenueConfig; windows in ticks (seconds / SECONDS_PER_TICK), as the NEAR pages count them.
      return {
        vote_window: v.voteWindow / SECONDS_PER_TICK,
        dispute_window: v.disputeWindow / SECONDS_PER_TICK,
        winner_claim_priority: v.winnerClaimPriority / SECONDS_PER_TICK,
        disputed_timeout: v.disputedTimeout / SECONDS_PER_TICK,
        vote_bond: String(v.voteBond),
        min_voters: v.minVoters,
        dispute_bond_multiplier: v.disputeBondMultiplier,
        min_trade: String(v.minTrade),
        min_liquidity: String(v.minLiquidity),
        creation_fee: String(v.creationFee),
        protocol_fee_bps: String(v.protocolFeeBps),
        creator_fee_bps: String(v.creatorFeeBps),
        lp_fee_bps: String(v.lpFeeBps),
        committee_quorum: v.committeeQuorum,
        bond_floor_bps: v.bondFloorBps,
        resolver_reward_bps: v.resolverRewardBps,
        relayer_fee_bps: String(cfg.minFee),
        max_fee: String(cfg.maxFee),
      };
    }
    return {
      vote_window: 0,
      dispute_window: 0,
      winner_claim_priority: Number(WINNER_CLAIM_PRIORITY_BLOCKS),
      disputed_timeout: 0,
      vote_bond: '0',
      min_voters: 0,
      dispute_bond_multiplier: 0,
      min_trade: '0',
      min_liquidity: '0',
      protocol_fee_bps: '0',
      creator_fee_bps: '0',
      lp_fee_bps: '0',
      committee_quorum: 0,
      // What the deployed program does have today:
      relayer_fee_bps: String(cfg.minFee),
      max_fee: String(cfg.maxFee),
    };
  });

/** The governance values the pages read: fees, limits and the pause flag (the venue's, else /v1/config). */
export const getGovernanceValues = () =>
  cachedRead('config:values', 30_000, async () => {
    const cfg = await readConfig();
    const v = FEATURES.venueMarkets ? await readVenueRules().catch(() => null) : null;
    if (v) {
      return {
        protocol_fee_bps: String(v.protocolFeeBps),
        creator_fee_bps: String(v.creatorFeeBps),
        lp_fee_bps: String(v.lpFeeBps),
        min_trade_amount: String(v.minTrade),
        min_liquidity: String(v.minLiquidity),
        // The page's pill is about trading: the venue's PAUSE_TRADING bit. A deposit pause stops no trade.
        paused: (v.paused & 1) !== 0,
      };
    }
    return {
      protocol_fee_bps: '0',
      creator_fee_bps: '0',
      lp_fee_bps: '0',
      min_trade_amount: '0',
      min_liquidity: '0',
      paused: cfg.depositsPaused,
    };
  });

/** The resolver's reward share of the protocol fees (VenueConfig.resolver_reward_bps; 0 without the venue). */
export const getResolverRewardBps = () =>
  // A failed read throws, so the page shows the value as unknown rather than 0 %.
  cachedRead('config:resolver-reward', 60_000, async () => (FEATURES.venueMarkets ? ((await readVenueRules())?.resolverRewardBps ?? 0) : 0));

/** A wallet's vote on a venue market (its Vote account). Claiming the bond closes the account, so a vote read is unclaimed. */
export const getNearVote = async (marketId: string, accountId: string): Promise<{ outcome: number; bond: string; claimed: boolean } | null> => {
  if (!FEATURES.venueMarkets || !accountId) return null;
  const d = await readVenueMarket(marketId).catch(() => null);
  const v = d ? await readVenueVote(d.market, accountId) : null;
  return v ? { outcome: v.outcome, bond: String(v.bond), claimed: false } : null;
};

/** The evidence a voter attached to its vote (≤ 300 bytes), or null. */
export const getVoteEvidence = async (marketId: string, accountId: string): Promise<string | null> => {
  if (!FEATURES.venueMarkets || !accountId) return null;
  const d = await readVenueMarket(marketId).catch(() => null);
  const v = d ? await readVenueVote(d.market, accountId) : null;
  return v?.evidence || null;
};

/** Turbo rounds are a venue feature: no round exists on this deployment. */
export const getNearTurbo = async (_id: string | number | bigint): Promise<import('./chain').NearTurbo | null> => null;
