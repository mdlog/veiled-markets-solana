// The venue's resolution rules, as the program applies them: the clock-driven state machine (`advance`), the bonds a
// vote and a dispute take, and what each bond claims back. The UI uses them to show the live stage of a market
// (the program settles on use, so the account can lag the clock), and the demo pool uses them to run votes,
// disputes and claims offline.
//
// Twin of solana/programs/veiled_venue/src/advance.rs, `handle_vote_outcome`, `handle_dispute_resolution`,
// `handle_claim_voter_bond` and `handle_claim_dispute_bond` (instructions/votes.rs). Every rule here names its source.

export const VENUE_STATUS = {
  ACTIVE: 1,
  CLOSED: 2,
  RESOLVED: 3,
  CANCELLED: 4,
  PENDING_RESOLUTION: 5,
  PENDING_FINALIZATION: 6,
  DISPUTED: 7,
} as const;

/** `resolution_flags` bits (constants.rs). */
export const FLAG = { RESOLVED_BY_ADMIN: 1, EARLY_CLOSE: 2, COMMITTEE_FINALIZED: 4, EARLY_CLOSE_OFF: 8, VOTE_TIE: 16 } as const;
/** `resolved_by` (constants.rs). */
export const RESOLVED_BY = { ADMIN: 1, VOTES: 2, COMMITTEE: 3, DISPUTE: 4 } as const;
export const TIER_COMMITTEE = 2;
const BPS = 10_000n;

/** The Market account's resolution and money fields (state.rs `Market`), times in unix seconds. */
export interface VenueMarketState {
  n: number;
  status: number;
  winner: number;
  flags: number;
  marketCredits: bigint;
  protocolFees: bigint;
  closeTs: number;
  resolutionDeadline: number;
  resolvedAt: number;
  votingDeadline: number;
  disputeDeadline: number;
  bonds: [bigint, bigint, bigint, bigint];
  totalVoters: number;
  totalBonded: bigint;
  tallyFinalized: boolean;
  votedOutcome: number;
  /** null when nobody disputed (`Pubkey::default()` on chain). */
  disputer: string | null;
  disputeBond: bigint;
  disputedAt: number;
  disputeOutcome: number;
  disputeClaimed: boolean;
  escalationTier: number;
  escalatedAt: number;
  committeeOutcome: number;
  committeeAt: number;
  resolvedBy: number;
  bondPool: bigint;
  resolverReward: bigint;
  winClaimed: bigint;
}

/** The VenueConfig fields the resolution rules read. */
export interface VenueRules {
  voteWindow: number;
  disputeWindow: number;
  disputedTimeout: number;
  voteBond: bigint;
  minVoters: number;
  disputeBondMultiplier: number;
  committeeQuorum: number;
  resolverRewardBps: number;
  bondFloorBps: number;
}

export class VenueRuleError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'VenueRuleError';
  }
}

const ceilDiv = (a: bigint, d: bigint) => (a + d - 1n) / d;

/** The outcome holding the most bond, or null on a tie (advance.rs `vote_leader`). */
export function voteLeader(bonds: readonly bigint[], n: number): number | null {
  const k = Math.min(n, 4);
  if (k === 0) return null;
  let best = 0;
  let tie = false;
  for (let i = 1; i < k; i++) {
    if ((bonds[i] ?? 0n) > (bonds[best] ?? 0n)) {
      best = i;
      tie = false;
    } else if (bonds[i] === bonds[best]) {
      tie = true;
    }
  }
  return tie ? null : best + 1;
}

/** `max(vote_bond, ceil(market_credits × bond_floor_bps / 10,000))` (K-2). */
export const requiredVoteBond = (m: Pick<VenueMarketState, 'marketCredits'>, r: Pick<VenueRules, 'voteBond' | 'bondFloorBps'>): bigint => {
  const floor = ceilDiv(m.marketCredits * BigInt(r.bondFloorBps), BPS);
  return r.voteBond > floor ? r.voteBond : floor;
};

/** `dispute_bond_multiplier × total_bonded`, exactly. */
export const requiredDisputeBond = (m: Pick<VenueMarketState, 'totalBonded'>, r: Pick<VenueRules, 'disputeBondMultiplier'>): bigint =>
  m.totalBonded * BigInt(r.disputeBondMultiplier);

export const hasDispute = (m: Pick<VenueMarketState, 'disputer'>) => m.disputer !== null;
export const isFinal = (m: Pick<VenueMarketState, 'status'>) => m.status === VENUE_STATUS.RESOLVED || m.status === VENUE_STATUS.CANCELLED;

/** The stake on outcome w: its voters' bonds plus the dispute bond if the disputer proposed w. */
export function stakeOn(m: VenueMarketState, w: number): bigint {
  const dispute = hasDispute(m) && m.disputeOutcome === w ? m.disputeBond : 0n;
  return (m.bonds[w - 1] ?? 0n) + dispute;
}

/** On a resolved market: the winning stake W and the losing stake L that W shares pro rata. */
export function winLose(m: VenueMarketState): { win: bigint; lose: bigint } {
  const win = m.winner >= 1 ? stakeOn(m, m.winner) : 0n;
  return { win, lose: m.totalBonded + m.disputeBond - win };
}

function resolve(m: VenueMarketState, r: VenueRules, w: number, by: number, at: number) {
  m.status = VENUE_STATUS.RESOLVED;
  m.winner = w;
  m.resolvedAt = at;
  m.resolvedBy = by;
  m.tallyFinalized = true;
  const { win, lose } = winLose(m);
  if (win > 0n) {
    const reward = (m.protocolFees * BigInt(r.resolverRewardBps)) / BPS;
    m.protocolFees -= reward;
    m.resolverReward += reward;
  } else if (lose > 0n) {
    m.bondPool -= lose;
    m.protocolFees += lose;
  }
}

/** Every step the clock has reached, applied to a copy (advance.rs `advance`). RESOLVED and CANCELLED never move. */
export function advance(market: VenueMarketState, r: VenueRules, now: number): VenueMarketState {
  const m: VenueMarketState = { ...market, bonds: [...market.bonds] as VenueMarketState['bonds'] };
  if (m.status === VENUE_STATUS.PENDING_RESOLUTION && !m.tallyFinalized && m.totalVoters > 0 && m.totalVoters >= r.minVoters && now > m.votingDeadline) {
    if (m.disputeDeadline <= m.votingDeadline) m.disputeDeadline = m.votingDeadline + r.disputeWindow;
    const w = voteLeader(m.bonds, m.n);
    if (w !== null) {
      m.votedOutcome = w;
      m.status = VENUE_STATUS.PENDING_FINALIZATION;
    } else {
      m.votedOutcome = 0;
      m.status = VENUE_STATUS.DISPUTED;
      m.escalationTier = TIER_COMMITTEE;
      m.escalatedAt = m.votingDeadline;
      m.flags |= FLAG.VOTE_TIE;
    }
  }
  if (m.status === VENUE_STATUS.PENDING_FINALIZATION && !hasDispute(m) && m.votedOutcome >= 1 && now > m.disputeDeadline) {
    resolve(m, r, m.votedOutcome, RESOLVED_BY.VOTES, m.disputeDeadline + 1);
  }
  if (m.status === VENUE_STATUS.DISPUTED) {
    if ((m.flags & FLAG.COMMITTEE_FINALIZED) !== 0) {
      const w = m.committeeOutcome;
      resolve(m, r, w, hasDispute(m) && m.disputeOutcome === w ? RESOLVED_BY.DISPUTE : RESOLVED_BY.COMMITTEE, m.committeeAt);
    } else {
      if (m.escalationTier === 0) {
        const t = m.disputedAt + r.disputedTimeout;
        if (now > t) {
          m.escalationTier = TIER_COMMITTEE;
          m.escalatedAt = t;
        }
      }
      if (m.escalationTier !== 0 && now > m.escalatedAt + r.disputedTimeout) m.status = VENUE_STATUS.CANCELLED;
    }
  }
  const windowOpen = m.totalVoters > 0 && now <= m.votingDeadline;
  if (
    now > m.resolutionDeadline &&
    (m.status === VENUE_STATUS.ACTIVE || m.status === VENUE_STATUS.CLOSED || m.status === VENUE_STATUS.PENDING_RESOLUTION) &&
    !windowOpen
  ) {
    m.status = VENUE_STATUS.CANCELLED;
  }
  return m;
}

/** `vote_outcome`: the market after the vote, and the bond taken (votes.rs `handle_vote_outcome`, after `advance`). */
export function applyVote(market: VenueMarketState, r: VenueRules, now: number, outcome: number): { market: VenueMarketState; bond: bigint; first: boolean } {
  const m = advance(market, r, now);
  if (outcome < 1 || outcome > m.n) throw new VenueRuleError('BadOutcome', 'That outcome is not one of this market’s.');
  if (now > m.resolutionDeadline) throw new VenueRuleError('ResolutionExpired', 'The resolution deadline has passed.');
  if (m.status === VENUE_STATUS.ACTIVE && now < m.closeTs) throw new VenueRuleError('TradingOpen', 'Voting opens when trading closes.');
  if (m.status === VENUE_STATUS.PENDING_FINALIZATION || m.status === VENUE_STATUS.DISPUTED) throw new VenueRuleError('VotingClosed', 'The voting window has closed.');
  if (m.status !== VENUE_STATUS.ACTIVE && m.status !== VENUE_STATUS.CLOSED && m.status !== VENUE_STATUS.PENDING_RESOLUTION) {
    throw new VenueRuleError('WrongStage', 'Voting is over for this market.');
  }
  if (m.totalVoters === 0 || (now > m.votingDeadline && m.totalVoters < r.minVoters)) {
    m.votingDeadline = now + r.voteWindow;
    m.disputeDeadline = m.votingDeadline + r.disputeWindow;
  } else if (now > m.votingDeadline) {
    throw new VenueRuleError('VotingClosed', 'The voting window has closed.');
  }
  const bond = requiredVoteBond(m, r);
  const first = m.bonds[outcome - 1] === 0n;
  m.bonds[outcome - 1] = (m.bonds[outcome - 1] ?? 0n) + bond;
  m.totalBonded += bond;
  m.bondPool += bond;
  m.totalVoters += 1;
  m.status = VENUE_STATUS.PENDING_RESOLUTION;
  return { market: m, bond, first };
}

/** `finalize_votes`: counts a vote whose window closed with its quorum (votes.rs `handle_finalize_votes`). */
export function applyFinalizeVotes(market: VenueMarketState, r: VenueRules, now: number): VenueMarketState {
  if (market.status !== VENUE_STATUS.PENDING_RESOLUTION || market.tallyFinalized) throw new VenueRuleError('WrongStage', 'There is no open vote to count.');
  if (now <= market.votingDeadline) throw new VenueRuleError('VotingOpen', 'The voting window is still open.');
  if (market.totalVoters < r.minVoters) throw new VenueRuleError('NoQuorum', 'Not enough voters yet.');
  const m = advance(market, r, now);
  return { ...m, tallyFinalized: m.status === VENUE_STATUS.PENDING_FINALIZATION ? true : m.tallyFinalized };
}

/** `dispute_resolution`: the market after the dispute and the bond taken (votes.rs `handle_dispute_resolution`). */
export function applyDispute(market: VenueMarketState, r: VenueRules, now: number, outcome: number, disputer: string): { market: VenueMarketState; bond: bigint } {
  const m = advance(market, r, now);
  if (hasDispute(m)) throw new VenueRuleError('AlreadyDisputed', 'This market has already been disputed.');
  if (m.status !== VENUE_STATUS.PENDING_FINALIZATION || now > m.disputeDeadline) throw new VenueRuleError('WrongStage', 'The dispute window is not open.');
  if (outcome < 1 || outcome > m.n) throw new VenueRuleError('BadOutcome', 'That outcome is not one of this market’s.');
  if (outcome === m.votedOutcome) throw new VenueRuleError('SameOutcome', 'A dispute must propose a different outcome.');
  const bond = requiredDisputeBond(m, r);
  if (bond <= 0n) throw new VenueRuleError('WrongStage', 'There is no bonded vote to dispute.');
  m.disputer = disputer;
  m.disputeBond = bond;
  m.disputedAt = now;
  m.disputeOutcome = outcome;
  m.bondPool += bond;
  m.status = VENUE_STATUS.DISPUTED;
  return { market: m, bond };
}

/** `confirm_resolution`: final once the dispute window passed undisputed. */
export function applyConfirm(market: VenueMarketState, r: VenueRules, now: number): VenueMarketState {
  if (market.status !== VENUE_STATUS.PENDING_RESOLUTION && market.status !== VENUE_STATUS.PENDING_FINALIZATION) {
    throw new VenueRuleError('WrongStage', 'There is no counted vote to confirm.');
  }
  const m = advance(market, r, now);
  if (m.status !== VENUE_STATUS.RESOLVED) {
    throw m.status === VENUE_STATUS.PENDING_FINALIZATION
      ? new VenueRuleError('DisputeWindowOpen', 'The dispute window is still open.')
      : new VenueRuleError('WrongStage', 'This market cannot be confirmed yet.');
  }
  return m;
}

/** The winning claims booked by `claim_voter_bond` / `claim_dispute_bond` (advance.rs `book_winning_claim`). */
export function bookWinningClaim(market: VenueMarketState, stake: bigint, share: bigint): VenueMarketState {
  const m = { ...market };
  const { win } = winLose(m);
  m.bondPool -= stake + share;
  m.winClaimed += stake;
  if (m.winClaimed === win) {
    m.protocolFees += m.bondPool;
    m.bondPool = 0n;
  }
  return m;
}

/** `initiate_escalation`: sends an undecided dispute to the committee now. */
export function applyEscalation(market: VenueMarketState, r: VenueRules, now: number): VenueMarketState {
  const m = advance(market, r, now);
  if (m.status !== VENUE_STATUS.DISPUTED) throw new VenueRuleError('WrongStage', 'Only a disputed market goes to the committee.');
  if (m.escalationTier !== 0) throw new VenueRuleError('AlreadyEscalated', 'This dispute is already with the committee.');
  m.escalationTier = TIER_COMMITTEE;
  m.escalatedAt = now;
  return m;
}

/**
 * A winning bond's part of the resolver reward still owed (advance.rs `voter_reward`): every winning bond shares it by
 * stake, `floor(resolverReward × stake / (W − winClaimed))`, and the claim that brings winClaimed to W takes the rest,
 * so the claims pay it exactly in any order.
 */
export function voterReward(m: VenueMarketState, stake: bigint): bigint {
  const left = winLose(m).win - m.winClaimed;
  return stake >= left ? m.resolverReward : (m.resolverReward * stake) / left;
}

/** What `claim_voter_bond` pays a vote: the bond if cancelled; a winning vote its bond, its K-2 share and its part of the reward. */
export function voterClaim(m: VenueMarketState, vote: { outcome: number; bond: bigint; first?: boolean }): bigint {
  if (!isFinal(m)) throw new VenueRuleError('NotFinal', 'Bonds are claimable once the market is resolved or cancelled.');
  if (m.status === VENUE_STATUS.CANCELLED) return vote.bond;
  if (vote.outcome !== m.winner) return 0n;
  const { win, lose } = winLose(m);
  const share = win === 0n ? 0n : (vote.bond * lose) / win;
  return vote.bond + share + voterReward(m, vote.bond);
}

/** What `claim_dispute_bond` pays the disputer: the bond if cancelled; won, the bond, its share and its part of the reward. */
export function disputeClaim(m: VenueMarketState): bigint {
  if (!hasDispute(m)) throw new VenueRuleError('NotDisputer', 'This market has no dispute.');
  if (m.disputeClaimed) throw new VenueRuleError('AlreadyClaimed', 'The dispute bond was already claimed.');
  if (!isFinal(m)) throw new VenueRuleError('NotFinal', 'Bonds are claimable once the market is resolved or cancelled.');
  if (m.status === VENUE_STATUS.CANCELLED) return m.disputeBond;
  if (m.disputeOutcome !== m.winner) throw new VenueRuleError('LosingDispute', 'The dispute lost, so its bond was shared among the winning voters.');
  const { win, lose } = winLose(m);
  const share = win === 0n ? 0n : (m.disputeBond * lose) / win;
  return m.disputeBond + share + voterReward(m, m.disputeBond);
}
