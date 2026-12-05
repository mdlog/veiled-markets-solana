// A venue market's resolution as the API serves it (/v1/venue/markets[/:id] `resolution` and `phase`, /:id/votes,
// /v1/config `venue`), in the shapes the NEAR resolution pages and the rules twin (venue-advance.ts) read. Nothing
// here reads the RPC: the API reads the Market, VenueConfig, Vote, Committee and CommitteeVote accounts and indexes
// their events.
//
// The API's `resolution` carries every rule input (status, deadlines, tallies, dispute, committee) and the Market's
// bond bookkeeping (`bond_pool`, `resolver_reward`, `win_claimed`, `dispute_claimed`) as the account stores them, so
// the claim previews of venue-advance.ts run on the program's own numbers.
import type {
  ConfigResponse,
  VenueMarketDetailResponse,
  VenueMarketSummary,
  VenuePhase,
  VenueSettings,
  VenueVote as ApiVenueVote,
} from '@veiled/sdk/api/types';
import { FLAG, RESOLVED_BY, TIER_COMMITTEE, VENUE_STATUS, type VenueMarketState } from './venue-advance';
import type { VenueCommittee, VenueParams, VenueVote } from './venue-accounts';

const STATUS_NUMBER: Record<string, number> = {
  active: VENUE_STATUS.ACTIVE,
  closed: VENUE_STATUS.CLOSED,
  resolved: VENUE_STATUS.RESOLVED,
  cancelled: VENUE_STATUS.CANCELLED,
  pending_resolution: VENUE_STATUS.PENDING_RESOLUTION,
  pending_finalization: VENUE_STATUS.PENDING_FINALIZATION,
  disputed: VENUE_STATUS.DISPUTED,
};

/** The NEAR status number a phase shows as (the API moves the stored status with the clock, as `advance` would). */
export const PHASE_STATUS: Record<VenuePhase, number> = {
  trading: VENUE_STATUS.ACTIVE,
  closed: VENUE_STATUS.CLOSED,
  voting: VENUE_STATUS.PENDING_RESOLUTION,
  dispute_window: VENUE_STATUS.PENDING_FINALIZATION,
  disputed: VENUE_STATUS.DISPUTED,
  committee: VENUE_STATUS.DISPUTED,
  resolved: VENUE_STATUS.RESOLVED,
  cancelled: VENUE_STATUS.CANCELLED,
};

/** The phases where a market waits on voters: Governance's "awaiting a vote" list (`phase=` filter). */
export const AWAITING_VOTE_PHASES: readonly VenuePhase[] = ['closed', 'voting'];

/** Plain words for a phase, for status badges. */
export const PHASE_LABEL: Record<VenuePhase, string> = {
  trading: 'Trading',
  closed: 'Awaiting a vote',
  voting: 'Voting',
  dispute_window: 'Dispute window',
  disputed: 'Disputed',
  committee: 'With the committee',
  resolved: 'Resolved',
  cancelled: 'Cancelled',
};

const RESOLVED_BY_NUMBER: Record<string, number> = {
  admin: RESOLVED_BY.ADMIN,
  votes: RESOLVED_BY.VOTES,
  committee: RESOLVED_BY.COMMITTEE,
  dispute: RESOLVED_BY.DISPUTE,
};

const big = (x: string | null | undefined): bigint => (x ? BigInt(x) : 0n);

/**
 * The Market account's resolution state, from the API's `resolution` (null when the server sent none). `status` is
 * the stored one, as the account holds it: `advance` moves it with the clock, as it does for the account.
 */
export function stateOfResolution(
  d: VenueMarketSummary & Partial<Pick<VenueMarketDetailResponse, 'fees'>>,
): (VenueMarketState & { id: bigint }) | null {
  const r = d.resolution;
  if (!r) return null;
  const bonds = [0, 1, 2, 3].map((k) => big(r.tallies[k])) as VenueMarketState['bonds'];
  const committeeFinal = r.committee_outcome !== null && r.committee_outcome !== undefined;
  const flags =
    (r.resolved_by === 'admin' ? FLAG.RESOLVED_BY_ADMIN : 0) |
    (r.early_close_allowed ? FLAG.EARLY_CLOSE : 0) |
    (committeeFinal ? FLAG.COMMITTEE_FINALIZED : 0) |
    (r.tie ? FLAG.VOTE_TIE : 0);
  return {
    id: BigInt(d.market_id),
    n: d.n,
    status: STATUS_NUMBER[r.status] ?? STATUS_NUMBER[d.status] ?? VENUE_STATUS.ACTIVE,
    winner: d.winner ?? 0,
    flags,
    marketCredits: big(d.collateral),
    protocolFees: big(d.fees?.protocol),
    closeTs: r.close_ts,
    resolutionDeadline: r.resolution_deadline,
    resolvedAt: d.resolved_at ?? 0,
    votingDeadline: r.voting_deadline ?? 0,
    disputeDeadline: r.dispute_deadline ?? 0,
    bonds,
    totalVoters: r.total_voters,
    totalBonded: big(r.total_bonded),
    tallyFinalized: r.voted_outcome !== null || r.tie,
    votedOutcome: r.voted_outcome ?? 0,
    disputer: r.dispute?.disputer ?? null,
    disputeBond: big(r.dispute?.bond),
    disputedAt: r.dispute?.disputed_at ?? 0,
    disputeOutcome: r.dispute?.proposed_outcome ?? 0,
    disputeClaimed: r.dispute_claimed === true,
    escalationTier: r.escalated_at !== null && r.escalated_at !== undefined ? TIER_COMMITTEE : 0,
    escalatedAt: r.escalated_at ?? 0,
    committeeOutcome: r.committee_outcome ?? 0,
    committeeAt: committeeFinal ? (d.resolved_at ?? 0) : 0,
    resolvedBy: r.resolved_by ? (RESOLVED_BY_NUMBER[r.resolved_by] ?? 0) : 0,
    bondPool: big(r.bond_pool),
    resolverReward: big(r.resolver_reward),
    winClaimed: big(r.win_claimed),
  };
}

/** The NEAR status number a market shows: its phase when the API sent one, else null (the caller advances). */
export const phaseStatus = (d: Pick<VenueMarketSummary, 'phase'>): number | null => (d.phase ? PHASE_STATUS[d.phase] : null);

/** VenueConfig as /v1/config `venue` serves it, in the shape the resolution rules and the pages read. */
export function venueParamsOf(v: VenueSettings, c: Pick<ConfigResponse, 'usdc_mint' | 'venue_vault'>): VenueParams {
  const r = v.resolution;
  return {
    voteWindow: r.vote_window_sec,
    disputeWindow: r.dispute_window_sec,
    disputedTimeout: r.committee_window_sec,
    voteBond: BigInt(r.vote_bond),
    minVoters: r.min_voters,
    disputeBondMultiplier: r.dispute_bond_multiplier,
    committeeQuorum: v.committee?.quorum ?? 0,
    resolverRewardBps: r.resolver_reward_bps,
    bondFloorBps: r.bond_floor_bps,
    protocolFeeBps: v.fees.protocol_bps,
    creatorFeeBps: v.fees.creator_bps,
    lpFeeBps: v.fees.lp_bps,
    minTrade: BigInt(v.min_trade),
    minLiquidity: BigInt(v.min_liquidity),
    // An API from before the creation fee does not send it: none.
    creationFee: BigInt(v.creation_fee ?? '0'),
    maxBuyBps: v.max_buy_bps,
    paused: v.paused.bits,
    winnerClaimPriority: r.winner_claim_priority_sec,
    usdcMint: c.usdc_mint,
    vault: c.venue_vault ?? '',
    // The admin key is not served (it signs no user action); nothing in the app reads it.
    admin: '',
  };
}

/** One indexed vote, in the Vote account's shape. */
export const voteOfApi = (v: ApiVenueVote): VenueVote => ({
  voter: v.voter,
  outcome: v.outcome,
  first: v.first,
  bond: BigInt(v.bond),
  votedAt: v.block_time ?? 0,
  evidence: v.evidence,
});

/** The committee /v1/config `venue` names (the Committee account), or null before one is set. */
export function committeeOfConfig(v: Pick<VenueSettings, 'committee'> | null | undefined): VenueCommittee | null {
  const c = v?.committee;
  return c ? { members: c.members, quorum: c.quorum } : null;
}
