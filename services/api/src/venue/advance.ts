// The status a venue Market moves to when the program advances it (veiled_venue `advance.rs` `advance`), without the
// bookkeeping (bond slashing, resolver reward): what PARLAY_CLAIM and `settle_ticket` see when they settle a leg on
// use, so the API can say what a claim would pay now. Every branch is the program's, in its order.
import { VENUE_STATUS, type VenueConfigInfo, type VenueMarket } from './program.js';

/** constants.rs `FLAG_COMMITTEE_FINALIZED`, `TIER_COMMITTEE`. */
const FLAG_COMMITTEE_FINALIZED = 4;
const TIER_COMMITTEE = 2;

/** What `advance` leaves: the status, the winner (1..n once resolved), the escalation tier, and the error it would fail with. */
export interface Advanced {
  status: number;
  winner: number;
  /** `escalation_tier` after the pass: 0, or TIER_COMMITTEE (2) once a dispute or a tied vote is with the committee. */
  tier: number;
  /** `resolve` refuses a winner outside 1..n (`BadOutcome`): the program then fails the whole instruction. */
  error: 'BadOutcome' | null;
}

/** `advanceMarket` and the `resolved_at` the pass leaves: the stored one, or the time `resolve` writes when it resolves. */
export interface AdvancedAt extends Advanced {
  resolvedAt: number;
}

/** advance.rs `vote_leader`: the outcome with the strictly largest bond total, or none on a tie at the top. */
export function voteLeader(bonds: readonly bigint[], n: number): number | null {
  const k = Math.min(n, 4);
  if (k === 0) return null;
  let best = 0;
  let tie = false;
  for (let i = 1; i < k; i++) {
    if (bonds[i]! > bonds[best]!) {
      best = i;
      tie = false;
    } else if (bonds[i] === bonds[best]) {
      tie = true;
    }
  }
  return tie ? null : best + 1;
}

/** advance.rs `advance(m, cfg, now)`: the stage the clock has reached, as the program writes it on use. */
export function advanceMarket(m: VenueMarket, cfg: Pick<VenueConfigInfo, 'minVoters' | 'disputeWindow' | 'disputedTimeout'>, now: number): Advanced {
  const { status, winner, tier, error } = advanceMarketAt(m, cfg, now);
  return { status, winner, tier, error };
}

/** `advanceMarket` with `resolved_at`: the winners-first window of a launch exit runs from it. */
export function advanceMarketAt(m: VenueMarket, cfg: Pick<VenueConfigInfo, 'minVoters' | 'disputeWindow' | 'disputedTimeout'>, now: number): AdvancedAt {
  let status = m.status;
  let winner = m.winner;
  let voted = m.votedOutcome;
  let disputeDeadline = m.disputeDeadline;
  let tier = m.escalationTier;
  let escalatedAt = m.escalatedAt;
  let error: Advanced['error'] = null;
  let resolvedAt = m.resolvedAt;
  const resolve = (w: number, at: number) => {
    if (w < 1 || w > m.n) {
      error = 'BadOutcome';
      return;
    }
    status = VENUE_STATUS.RESOLVED;
    winner = w;
    resolvedAt = at;
  };

  // The vote window has passed with enough voters: count it (a tie escalates to the committee).
  if (status === VENUE_STATUS.PENDING_RESOLUTION && !m.tallyFinalized && m.totalVoters > 0 && m.totalVoters >= cfg.minVoters && now > m.votingDeadline) {
    if (disputeDeadline <= m.votingDeadline) disputeDeadline = m.votingDeadline + cfg.disputeWindow;
    const w = voteLeader(m.bonds, m.n);
    if (w !== null) {
      voted = w;
      status = VENUE_STATUS.PENDING_FINALIZATION;
    } else {
      voted = 0;
      status = VENUE_STATUS.DISPUTED;
      tier = TIER_COMMITTEE;
      escalatedAt = m.votingDeadline;
    }
  }
  // An undisputed count becomes final after the dispute window.
  if (status === VENUE_STATUS.PENDING_FINALIZATION && m.disputer === null && voted >= 1 && now > disputeDeadline) resolve(voted, disputeDeadline + 1);
  // A dispute: the committee's decision, else escalation and, past the committee's timeout, cancellation.
  if (status === VENUE_STATUS.DISPUTED) {
    if (m.resolutionFlags & FLAG_COMMITTEE_FINALIZED) {
      resolve(m.committeeOutcome, m.committeeAt);
    } else {
      if (tier === 0) {
        const t = m.disputedAt + cfg.disputedTimeout;
        if (now > t) {
          tier = TIER_COMMITTEE;
          escalatedAt = t;
        }
      }
      if (tier !== 0 && now > escalatedAt + cfg.disputedTimeout) status = VENUE_STATUS.CANCELLED;
    }
  }
  // Past the resolution deadline with nothing decided (and no vote window open): cancelled.
  const windowOpen = m.totalVoters > 0 && now <= m.votingDeadline;
  const undecided = status === VENUE_STATUS.ACTIVE || status === VENUE_STATUS.CLOSED || status === VENUE_STATUS.PENDING_RESOLUTION;
  if (now > m.resolutionDeadline && undecided && !windowOpen) status = VENUE_STATUS.CANCELLED;
  return { status, winner, tier, error, resolvedAt };
}
