// The resolution pages read the API (API wave 4), not the Market/VenueConfig/Committee accounts. The fixtures are what
// the devnet API served on 3 Dec 2026 for the venue-resolution run's market EP7JcXa4… (id 3130699985079955038): three
// bonded votes (one wrong), a wrong dispute, the committee deciding No, then the bond claims. The bond bookkeeping
// (`bond_pool` … `dispute_claimed`) and the committee members in `venue` are that market's account and the Committee
// account as devnet held them the same day.
import { describe, expect, it } from 'vitest';
import type { VenueMarketDetailResponse, VenueSettings } from '@veiled/sdk/api/types';
import { advance, FLAG, RESOLVED_BY, TIER_COMMITTEE, VENUE_STATUS, voterClaim } from './venue-advance';
import { AWAITING_VOTE_PHASES, committeeOfConfig, PHASE_STATUS, phaseStatus, stateOfResolution, venueParamsOf, voteOfApi } from './venue-resolution';
import { MOCK_VENUE_PARAMS, mockVenueAccount, mockVenueMarket, mockVenueMarkets } from './mock/venue';

const MEMBERS = ['Ef4ZeQPd2qjbEoU2rwmzFbgLz2tRihRdbeUW3QDLA1Sg', 'CK8dvsDWbUXTX4g3UHcwY9x2eAkTMsp5vUTTBFooZH1X', 'CfWssfihFd9Rfj1BbKqqr3fGJcZEcmAYxqoLbpAmBKzW'];

const DEVNET_VENUE: VenueSettings = {
  fees: { protocol_bps: 50, creator_bps: 50, lp_bps: 100 },
  min_trade: '100000',
  min_liquidity: '10000000',
  creation_fee: '5000000',
  max_buy_bps: 2000,
  close_time: { min_delay_sec: 3600, max_delay_sec: 31622400, min_resolution_delay_sec: 5400, max_resolution_delay_sec: 7776000 },
  resolution: {
    vote_bond: '1000000',
    bond_floor_bps: 100,
    dispute_bond_multiplier: 3,
    vote_window_sec: 1800,
    dispute_window_sec: 1800,
    committee_window_sec: 86400,
    min_voters: 3,
    resolver_reward_bps: 5000,
    winner_claim_priority_sec: 0,
  },
  committee: { size: 3, quorum: 2, members: MEMBERS },
  paused: { bits: 0, trading: false, create: false, lp_add: false, turbo: false, parlay: false },
  parlay: {
    enabled: true, min_stake: '100000', max_payout: '250000000', fee_bps: 200, default_leg_cap_bps: 100, max_combined_odds_bps: '10000000', min_legs: 2, max_legs: 4,
    leg_margin_bps: 0, leg_exposure_cap_bps: 0,
  },
  turbo_feeds: 2,
};

const RESOLVED = {
  market: 'EP7JcXa4Em4h8fdSFDkJEwPW6VUDVpC5gDUaAySVAWL',
  market_id: '3130699985079955038',
  n: 2,
  status: 'resolved',
  winner: 2,
  listed: true,
  metadata_hash: '',
  metadata: null,
  prices: [0.484, 0.5159],
  reserves: ['10319384', '9680812'],
  total_lp: '0',
  collateral: '4254388',
  close_ts: 1796256300,
  resolution_deadline: 1796429100,
  created_at: 1796252154,
  resolved_at: 1796258210,
  trades: '2',
  volume: '3980000',
  fees: { protocol: '9950', creator: '19900', lp: '0' },
  phase: 'resolved',
  resolution: {
    status: 'resolved',
    trading_ended: true,
    closed_early: false,
    early_close_allowed: false,
    close_ts: 1796256300,
    resolution_deadline: 1796429100,
    voting_deadline: 1796258190,
    dispute_deadline: 1796259990,
    tallies: ['1000000', '2000000'],
    total_voters: 3,
    total_bonded: '3000000',
    voted_outcome: 2,
    tie: false,
    dispute: { disputer: '4UJd7xZWcc5rGtLDXsJj8jdajm54VDqv12Chhwn9EwqH', proposed_outcome: 1, bond: '9000000', disputed_at: 1796258196 },
    escalated_at: 1796258197,
    committee_deadline: 1796344597,
    committee_outcome: 2,
    resolved_by: 'committee',
    cancel_reason: null,
    // Both winning votes claimed (2 USDC of stake), so the pool is empty and the resolver's reward was paid.
    bond_pool: '0',
    resolver_reward: '0',
    win_claimed: '2000000',
    dispute_claimed: false,
  },
} as unknown as VenueMarketDetailResponse;

/** The same market right after the committee resolved it, before any claim (what the account held then). */
const JUST_RESOLVED = {
  ...RESOLVED,
  resolution: { ...RESOLVED.resolution!, bond_pool: '12000000', resolver_reward: '9950', win_claimed: '0' },
} as VenueMarketDetailResponse;

describe('venueParamsOf (/v1/config venue)', () => {
  it('maps the devnet settings onto the rules the pages read', () => {
    const p = venueParamsOf(DEVNET_VENUE, { usdc_mint: '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ', venue_vault: 'Vault' });
    expect(p).toMatchObject({
      voteWindow: 1800,
      disputeWindow: 1800,
      disputedTimeout: 86400,
      voteBond: 1_000_000n,
      minVoters: 3,
      disputeBondMultiplier: 3,
      committeeQuorum: 2,
      resolverRewardBps: 5000,
      bondFloorBps: 100,
      protocolFeeBps: 50,
      creatorFeeBps: 50,
      lpFeeBps: 100,
      minTrade: 100_000n,
      minLiquidity: 10_000_000n,
      creationFee: 5_000_000n,
      maxBuyBps: 2000,
      paused: 0,
      vault: 'Vault',
    });
  });

  it('reads no creation fee from an API that does not send one', () => {
    const { creation_fee: _, ...old } = DEVNET_VENUE;
    expect(venueParamsOf(old as VenueSettings, { usdc_mint: 'm', venue_vault: null }).creationFee).toBe(0n);
  });

  it('reads a quorum of 0 before a committee is set', () => {
    expect(venueParamsOf({ ...DEVNET_VENUE, committee: null }, { usdc_mint: 'm', venue_vault: null }).committeeQuorum).toBe(0);
  });
});

describe('stateOfResolution (the API resolution as the Market account)', () => {
  const s = stateOfResolution(RESOLVED)!;

  it('carries the votes, the dispute and the committee decision', () => {
    expect(s.id).toBe(3130699985079955038n);
    expect(s.status).toBe(VENUE_STATUS.RESOLVED);
    expect(s.winner).toBe(2);
    expect(s.bonds).toEqual([1_000_000n, 2_000_000n, 0n, 0n]);
    expect(s.totalVoters).toBe(3);
    expect(s.totalBonded).toBe(3_000_000n);
    expect(s.votedOutcome).toBe(2);
    expect(s.tallyFinalized).toBe(true);
    expect(s.disputer).toBe('4UJd7xZWcc5rGtLDXsJj8jdajm54VDqv12Chhwn9EwqH');
    expect(s.disputeBond).toBe(9_000_000n);
    expect(s.disputeOutcome).toBe(1);
    expect(s.escalationTier).toBe(TIER_COMMITTEE);
    expect(s.committeeOutcome).toBe(2);
    expect(s.flags & FLAG.COMMITTEE_FINALIZED).toBe(FLAG.COMMITTEE_FINALIZED);
    expect(s.resolvedBy).toBe(RESOLVED_BY.COMMITTEE);
    expect(s.marketCredits).toBe(4_254_388n);
  });

  it('carries the bond bookkeeping as the account stores it', () => {
    expect(s.bondPool).toBe(0n);
    expect(s.resolverReward).toBe(0n);
    expect(s.winClaimed).toBe(2_000_000n);
    expect(s.disputeClaimed).toBe(false);
    expect(stateOfResolution({ ...RESOLVED, resolution: { ...RESOLVED.resolution!, dispute_claimed: true } })!.disputeClaimed).toBe(true);
  });

  it('previews each winning claim from the served reward: the two 1 USDC bonds share 0.009950 by stake, first or not', () => {
    const j = stateOfResolution(JUST_RESOLVED)!;
    expect(j.resolverReward).toBe(9_950n);
    expect(voterClaim(j, { outcome: 2, bond: 1_000_000n, first: true })).toBe(6_004_975n);
    expect(voterClaim(j, { outcome: 2, bond: 1_000_000n, first: false })).toBe(6_004_975n);
    expect(voterClaim(j, { outcome: 1, bond: 1_000_000n, first: true })).toBe(0n);
    // After one claim, the other takes what is left.
    const half = stateOfResolution({ ...JUST_RESOLVED, resolution: { ...JUST_RESOLVED.resolution!, resolver_reward: '4975', win_claimed: '1000000' } })!;
    expect(voterClaim(half, { outcome: 2, bond: 1_000_000n })).toBe(6_004_975n);
  });

  it('is final, so the rules twin leaves it as it is', () => {
    expect(advance(s, venueParamsOf(DEVNET_VENUE, { usdc_mint: 'm', venue_vault: null }), RESOLVED.resolution!.committee_deadline! + 10).status).toBe(VENUE_STATUS.RESOLVED);
  });

  it('is null for a server that sends no resolution', () => {
    expect(stateOfResolution({ ...RESOLVED, resolution: undefined })).toBeNull();
  });
});

describe('the demo venue serves the same resolution', () => {
  it("round-trips each demo account's bond bookkeeping through its served resolution", () => {
    const now = Math.floor(Date.now() / 1000);
    const pick = (m: { bondPool: bigint; resolverReward: bigint; winClaimed: bigint; disputeClaimed: boolean }) =>
      ({ bondPool: m.bondPool, resolverReward: m.resolverReward, winClaimed: m.winClaimed, disputeClaimed: m.disputeClaimed });
    const markets = mockVenueMarkets();
    for (const m of markets) {
      const served = stateOfResolution(mockVenueMarket(m.market_id)!)!;
      // The demo serves the account with the clock applied, as the API's reads settle it.
      expect(pick(served), m.market_id).toEqual(pick(advance(mockVenueAccount(m.market)!, MOCK_VENUE_PARAMS, now)));
    }
    expect(markets.some((m) => m.resolution!.bond_pool !== '0')).toBe(true);
  });
});

describe('phase', () => {
  it('shows the API phase as the NEAR status, the committee as a dispute at tier 2', () => {
    expect(phaseStatus(RESOLVED)).toBe(VENUE_STATUS.RESOLVED);
    expect(PHASE_STATUS.trading).toBe(VENUE_STATUS.ACTIVE);
    expect(PHASE_STATUS.closed).toBe(VENUE_STATUS.CLOSED);
    expect(PHASE_STATUS.voting).toBe(VENUE_STATUS.PENDING_RESOLUTION);
    expect(PHASE_STATUS.dispute_window).toBe(VENUE_STATUS.PENDING_FINALIZATION);
    expect(PHASE_STATUS.committee).toBe(VENUE_STATUS.DISPUTED);
    expect(phaseStatus({ phase: undefined })).toBeNull();
    expect(AWAITING_VOTE_PHASES).toEqual(['closed', 'voting']);
  });
});

describe('committee and /votes', () => {
  it('names the committee from /v1/config venue (3 operator-held devnet keys, quorum 2), with no market', () => {
    expect(committeeOfConfig(DEVNET_VENUE)).toEqual({ members: MEMBERS, quorum: 2 });
    expect(committeeOfConfig({ committee: null })).toBeNull();
    expect(committeeOfConfig(null)).toBeNull();
  });

  it('reads an indexed vote as the Vote account', () => {
    expect(
      voteOfApi({ voter: 'BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr', outcome: 2, bond: '1000000', first: true, evidence: 'Pyth SOL/USD', signature: 's', slot: 1, block_time: 1796256391 }),
    ).toEqual({ voter: 'BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr', outcome: 2, first: true, bond: 1_000_000n, votedAt: 1796256391, evidence: 'Pyth SOL/USD' });
  });
});
