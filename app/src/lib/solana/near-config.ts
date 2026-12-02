// The program's settings, as the governance page shows them.
//
// NEAR-origin: the NearConfig view of src/lib/near/chain.ts. On Solana these come from the Veiled Config account:
// /v1/config gives the fee bounds and caps now; the venue's resolution settings (vote window, bonds, committee) are
// part of the venue release, so they read 0 until it is live (the page says which).

import { readConfig } from './api';
import { cachedRead } from './chain';
import { WINNER_CLAIM_PRIORITY_BLOCKS } from './market-constants';

export const getNearConfig = () =>
  cachedRead('config:governance', 30_000, async () => {
    const cfg = await readConfig();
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

/** The governance values the pages read: fees, limits and the pause flag (from /v1/config). */
export const getGovernanceValues = () =>
  cachedRead('config:values', 30_000, async () => {
    const cfg = await readConfig();
    return {
      protocol_fee_bps: '0',
      creator_fee_bps: '0',
      lp_fee_bps: '0',
      min_trade_amount: '0',
      min_liquidity: '0',
      paused: cfg.depositsPaused,
    };
  });

/** The resolver's reward share: a venue setting, 0 until the venue is live. */
export const getResolverRewardBps = () => cachedRead('config:resolver-reward', 60_000, async () => 0);

/** A vote of an account on a market: votes are a venue feature, so there is none to read yet. */
export const getNearVote = async (_marketId: string, _accountId: string): Promise<{ outcome: number; bond: string; claimed: boolean } | null> => null;

/** The evidence link a voter attached (venue feature: none yet). */
export const getVoteEvidence = async (_marketId: string, _accountId: string): Promise<string | null> => null;

/** Turbo rounds are a venue feature: no round exists on this deployment. */
export const getNearTurbo = async (_id: string | number | bigint): Promise<import('./chain').NearTurbo | null> => null;
