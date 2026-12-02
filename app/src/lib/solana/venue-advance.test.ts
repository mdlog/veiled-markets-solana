// The resolution rules' twin against the program's own cases (advance.rs and votes.rs tests): windows, bonds, the
// tie that goes to the committee, the K-2 split and the deadline cancel.
import { describe, expect, it } from 'vitest';
import {
  advance,
  applyConfirm,
  applyDispute,
  applyEscalation,
  applyFinalizeVotes,
  applyVote,
  bookWinningClaim,
  disputeClaim,
  FLAG,
  RESOLVED_BY,
  requiredDisputeBond,
  requiredVoteBond,
  TIER_COMMITTEE,
  VENUE_STATUS,
  voteLeader,
  voterClaim,
  type VenueMarketState,
  type VenueRules,
} from './venue-advance';

const T = 1_000_000;
const rules: VenueRules = {
  voteWindow: 100,
  disputeWindow: 200,
  disputedTimeout: 300,
  voteBond: 1_000_000n,
  minVoters: 1,
  disputeBondMultiplier: 2,
  committeeQuorum: 2,
  resolverRewardBps: 1_000,
  bondFloorBps: 100,
};
const market = (over: Partial<VenueMarketState> = {}): VenueMarketState => ({
  n: 3,
  status: VENUE_STATUS.ACTIVE,
  winner: 0,
  flags: 0,
  marketCredits: 50_000_000n,
  protocolFees: 10_000n,
  closeTs: T,
  resolutionDeadline: T + 10_000,
  resolvedAt: 0,
  votingDeadline: 0,
  disputeDeadline: 0,
  bonds: [0n, 0n, 0n, 0n],
  totalVoters: 0,
  totalBonded: 0n,
  tallyFinalized: false,
  votedOutcome: 0,
  disputer: null,
  disputeBond: 0n,
  disputedAt: 0,
  disputeOutcome: 0,
  disputeClaimed: false,
  escalationTier: 0,
  escalatedAt: 0,
  committeeOutcome: 0,
  committeeAt: 0,
  resolvedBy: 0,
  bondPool: 0n,
  resolverReward: 0n,
  winClaimed: 0n,
  ...over,
});

describe('bonds', () => {
  it('takes max(vote_bond, ceil(1% of the collateral)) for a vote', () => {
    expect(requiredVoteBond(market(), rules)).toBe(1_000_000n);
    expect(requiredVoteBond(market({ marketCredits: 250_000_001n }), rules)).toBe(2_500_001n);
  });
  it('takes multiplier × total bonded for a dispute', () => {
    expect(requiredDisputeBond(market({ totalBonded: 3_000_000n }), rules)).toBe(6_000_000n);
  });
  it('finds the leader, or none on a tie', () => {
    expect(voteLeader([1n, 3n, 2n, 0n], 3)).toBe(2);
    expect(voteLeader([3n, 3n, 0n, 0n], 3)).toBeNull();
  });
});

describe('vote → count → resolve', () => {
  it('refuses a vote before close_ts and opens the window with the first vote', () => {
    expect(() => applyVote(market(), rules, T - 1, 1)).toThrow(/Voting opens/);
    const { market: m, bond, first } = applyVote(market(), rules, T + 5, 2);
    expect(bond).toBe(1_000_000n);
    expect(first).toBe(true);
    expect(m.status).toBe(VENUE_STATUS.PENDING_RESOLUTION);
    expect(m.votingDeadline).toBe(T + 105);
    expect(m.disputeDeadline).toBe(T + 305);
    expect(m.bondPool).toBe(1_000_000n);
  });

  it('counts after the window, resolves after the dispute window, and splits the losing bonds pro rata', () => {
    let m = applyVote(market(), rules, T + 5, 2).market;
    m = applyVote(m, rules, T + 6, 1).market;
    m = applyVote(m, rules, T + 7, 2).market;
    expect(() => applyVote(m, rules, T + 106, 1)).toThrow(/closed/);
    expect(() => applyFinalizeVotes(m, rules, T + 50)).toThrow(/still open/);
    m = applyFinalizeVotes(m, rules, T + 106);
    expect(m.status).toBe(VENUE_STATUS.PENDING_FINALIZATION);
    expect(m.votedOutcome).toBe(2);
    expect(() => applyConfirm(m, rules, T + 200)).toThrow(/dispute window/);
    m = applyConfirm(m, rules, T + 306);
    expect(m.status).toBe(VENUE_STATUS.RESOLVED);
    expect(m.resolvedBy).toBe(RESOLVED_BY.VOTES);
    expect(m.resolvedAt).toBe(T + 306);
    // Resolver reward: 10% of protocol fees.
    expect(m.resolverReward).toBe(1_000n);
    expect(voterClaim(m, { outcome: 2, bond: 1_000_000n, first: true })).toBe(1_000_000n + 500_000n + 1_000n);
    expect(voterClaim(m, { outcome: 2, bond: 1_000_000n, first: false })).toBe(1_500_000n);
    expect(voterClaim(m, { outcome: 1, bond: 1_000_000n, first: true })).toBe(0n);
    const after = bookWinningClaim(bookWinningClaim(m, 1_000_000n, 500_000n), 1_000_000n, 500_000n);
    expect(after.winClaimed).toBe(2_000_000n);
    expect(after.bondPool).toBe(0n);
  });

  it('sends a tie to the committee', () => {
    let m = applyVote(market(), rules, T + 5, 1).market;
    m = applyVote(m, rules, T + 6, 2).market;
    m = advance(m, rules, T + 106);
    expect(m.status).toBe(VENUE_STATUS.DISPUTED);
    expect(m.escalationTier).toBe(TIER_COMMITTEE);
    expect(m.flags & FLAG.VOTE_TIE).toBe(FLAG.VOTE_TIE);
  });
});

describe('dispute and committee', () => {
  const counted = () => applyFinalizeVotes(applyVote(market(), rules, T + 5, 1).market, rules, T + 106);

  it('takes a dispute bond for another outcome inside the window', () => {
    expect(() => applyDispute(counted(), rules, T + 150, 1, 'D')).toThrow(/different outcome/);
    expect(() => applyDispute(counted(), rules, T + 400, 2, 'D')).toThrow();
    const { market: m, bond } = applyDispute(counted(), rules, T + 150, 2, 'D');
    expect(bond).toBe(2_000_000n);
    expect(m.status).toBe(VENUE_STATUS.DISPUTED);
    expect(() => applyDispute(m, rules, T + 151, 3, 'E')).toThrow(/already been disputed/);
  });

  it('escalates by hand, and the committee decision resolves for the disputer', () => {
    let m = applyEscalation(applyDispute(counted(), rules, T + 150, 2, 'D').market, rules, T + 160);
    expect(m.escalationTier).toBe(TIER_COMMITTEE);
    expect(() => applyEscalation(m, rules, T + 161)).toThrow(/already/);
    m = advance({ ...m, flags: m.flags | FLAG.COMMITTEE_FINALIZED, committeeOutcome: 2, committeeAt: T + 170 }, rules, T + 171);
    expect(m.status).toBe(VENUE_STATUS.RESOLVED);
    expect(m.resolvedBy).toBe(RESOLVED_BY.DISPUTE);
    expect(disputeClaim(m)).toBe(2_000_000n + 1_000_000n + m.resolverReward);
    expect(voterClaim(m, { outcome: 1, bond: 1_000_000n, first: true })).toBe(0n);
  });

  it('cancels an undecided committee after its timeout, and every bond comes back', () => {
    const d = applyDispute(counted(), rules, T + 150, 2, 'D').market;
    const m = advance(d, rules, T + 150 + 300 + 300 + 1);
    expect(m.status).toBe(VENUE_STATUS.CANCELLED);
    expect(disputeClaim(m)).toBe(2_000_000n);
    expect(voterClaim(m, { outcome: 1, bond: 1_000_000n, first: true })).toBe(1_000_000n);
  });

  it('refuses a losing dispute claim', () => {
    let m = applyEscalation(applyDispute(counted(), rules, T + 150, 2, 'D').market, rules, T + 160);
    m = advance({ ...m, flags: m.flags | FLAG.COMMITTEE_FINALIZED, committeeOutcome: 1, committeeAt: T + 170 }, rules, T + 171);
    expect(m.resolvedBy).toBe(RESOLVED_BY.COMMITTEE);
    expect(() => disputeClaim(m)).toThrow(/dispute lost/);
  });
});

describe('deadline', () => {
  it('cancels a market nobody voted on once the resolution deadline passes', () => {
    expect(advance(market(), rules, T + 10_001).status).toBe(VENUE_STATUS.CANCELLED);
    expect(() => voterClaim(market(), { outcome: 1, bond: 1n, first: true })).toThrow(/claimable/);
  });
});
