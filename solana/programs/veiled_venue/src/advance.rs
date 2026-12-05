//! `advance`: a market's resolution state machine as a pure function of the market, the config and the clock
//! (NEAR `MarketState::advance`, `markets.rs:310-355`). It reads no account and no sysvar, so a client can run it on
//! a copy of the account to show the stage the clock has reached before anyone writes it. Every `execute` market
//! action (5–10) and every resolution instruction runs it first ("settle on use", N-22); `settle_market` runs it
//! alone.
//!
//! | # | From | To | When |
//! |---|---|---|---|
//! | 1a | PENDING_RESOLUTION | PENDING_FINALIZATION | `now > voting_deadline`, `total_voters ≥ min_voters`, one outcome has the most bond |
//! | 1b | PENDING_RESOLUTION | DISPUTED (with the committee) | as 1a, but the top bond is tied (R-5) |
//! | 2 | PENDING_FINALIZATION | RESOLVED (by votes) | `now > dispute_deadline`, no dispute |
//! | 3a | DISPUTED | RESOLVED (by committee or dispute) | the committee decided |
//! | 3b | DISPUTED, not escalated | DISPUTED, escalated | `now > disputed_at + disputed_timeout` (T-2: the committee first) |
//! | 3c | DISPUTED, escalated | CANCELLED | `now > escalated_at + disputed_timeout`, no committee decision |
//! | 4 | ACTIVE, CLOSED, PENDING_RESOLUTION | CANCELLED | `now > resolution_deadline` and no vote window open |
//!
//! [`resolve`] is the only place a market becomes RESOLVED (votes, committee, dispute and the admin all go through
//! it). It fixes the K-2 split: the winning stake W (bonds on the winner, plus a dispute bond that proposed it) and
//! the losing stake L. Each winning bond later claims `bond + floor(bond × L / W)`; with W = 0 nobody was right and
//! L goes to the protocol fee pot. If someone was right (W > 0), `resolver_reward_bps` of the protocol fees (trade
//! fees and the creation fee) is set aside as the resolver reward R, which the winning stake shares pro rata
//! ([`voter_reward`]).
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VenueError;
use crate::state::{Market, VenueConfig};

/// What one pass did (only `Market` changed; the caller emits the events).
#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Settled {
    /// The status after the pass.
    pub status: u8,
    /// The vote was counted in this pass: `Some(outcome)`, or `Some(0)` for a tie.
    pub counted: Option<u8>,
    /// The market went to the committee in this pass (`ESCALATE_*`).
    pub escalated: Option<u8>,
    /// The market became RESOLVED in this pass, with this winner.
    pub resolved: Option<u8>,
    /// `BY_*` of `resolved`.
    pub by: u8,
    /// The market became CANCELLED in this pass (`CANCEL_*`).
    pub cancelled: Option<u8>,
    /// The losing stake L of the resolution.
    pub slashed: u64,
    /// The part of L that went to the fee pot (W = 0).
    pub slashed_to_fees: u64,
    /// The resolver's reward set aside.
    pub resolver_reward: u64,
}

fn add_i(a: i64, b: i64) -> Result<i64> {
    a.checked_add(b).ok_or(error!(VenueError::Overflow))
}

fn add_u(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or(error!(VenueError::Overflow))
}

fn sub_u(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or(error!(VenueError::Overflow))
}

/// `a × b / d` in `u128`, floored (in the vault's favour for an amount paid out, R-5).
pub fn mul_div_floor(a: u64, b: u64, d: u64) -> Result<u64> {
    require!(d > 0, VenueError::Overflow);
    u64::try_from((a as u128) * (b as u128) / (d as u128)).map_err(|_| error!(VenueError::Overflow))
}

/// `a × b / d` in `u128`, rounded up (in the vault's favour for an amount paid in, R-5).
pub fn mul_div_ceil(a: u64, b: u64, d: u64) -> Result<u64> {
    require!(d > 0, VenueError::Overflow);
    let p = (a as u128) * (b as u128);
    u64::try_from(p.div_ceil(d as u128)).map_err(|_| error!(VenueError::Overflow))
}

/// The outcome (1..=n) with the most bond; `None` when two or more share the top (R-5: a tie goes to the committee,
/// where NEAR's `vote_winner` gave it to the lower outcome).
pub fn vote_leader(bonds: &[u64; 4], n: u8) -> Option<u8> {
    let n = (n as usize).min(4);
    if n == 0 {
        return None;
    }
    let mut best = 0usize;
    let mut tie = false;
    for k in 1..n {
        if bonds[k] > bonds[best] {
            best = k;
            tie = false;
        } else if bonds[k] == bonds[best] {
            tie = true;
        }
    }
    if tie {
        None
    } else {
        Some(best as u8 + 1)
    }
}

/// The bond a vote on `m` costs now: `max(vote_bond, ceil(market_credits × bond_floor_bps / 10,000))` (K-2).
pub fn required_vote_bond(m: &Market, cfg: &VenueConfig) -> Result<u64> {
    let floor = mul_div_ceil(m.market_credits, cfg.bond_floor_bps as u64, BPS)?;
    Ok(cfg.vote_bond.max(floor))
}

/// The bond a dispute on `m` costs: `dispute_bond_multiplier × total_bonded` (NEAR's minimum, taken exactly).
pub fn required_dispute_bond(m: &Market, cfg: &VenueConfig) -> Result<u64> {
    m.total_bonded.checked_mul(cfg.dispute_bond_multiplier as u64).ok_or(error!(VenueError::Overflow))
}

/// Moves `m` through every stage the clock has reached at `now` (see the module table). Running it twice at the
/// same `now` changes nothing the second time.
pub fn advance(m: &mut Market, cfg: &VenueConfig, now: i64) -> Result<Settled> {
    let mut out = Settled::default();

    // 1. Count a vote whose window closed with a quorum. The dispute deadline was fixed when the window opened; one
    //    that is not after the vote window (NEAR's legacy rule) gets it now.
    if m.status == STATUS_PENDING_RESOLUTION
        && !m.tally_finalized
        && m.total_voters > 0
        && m.total_voters >= cfg.min_voters
        && now > m.voting_deadline
    {
        if m.dispute_deadline <= m.voting_deadline {
            m.dispute_deadline = add_i(m.voting_deadline, cfg.dispute_window)?;
        }
        match vote_leader(&m.bonds, m.n) {
            Some(w) => {
                m.voted_outcome = w;
                m.status = STATUS_PENDING_FINALIZATION;
                out.counted = Some(w);
            }
            None => {
                // R-5: a tie is not settled by outcome order; it goes straight to the committee, whose clock starts
                // when the vote window closed.
                m.voted_outcome = 0;
                m.status = STATUS_DISPUTED;
                m.escalation_tier = TIER_COMMITTEE;
                m.escalated_at = m.voting_deadline;
                m.resolution_flags |= FLAG_VOTE_TIE;
                out.counted = Some(0);
                out.escalated = Some(ESCALATE_TIE);
            }
        }
    }

    // 2. Confirm a voted outcome nobody disputed in time. It is resolved from the first second after the window.
    if m.status == STATUS_PENDING_FINALIZATION && !m.has_dispute() && m.voted_outcome >= 1 && now > m.dispute_deadline {
        let at = add_i(m.dispute_deadline, 1)?;
        let w = m.voted_outcome;
        resolve(m, cfg, w, BY_VOTES, at, &mut out)?;
    }

    // 3. A dispute: the committee's decision applies; otherwise the clock escalates it (T-2) and, if the committee
    //    still has not decided `disputed_timeout` later, cancels it.
    if m.status == STATUS_DISPUTED {
        if m.resolution_flags & FLAG_COMMITTEE_FINALIZED != 0 {
            let w = m.committee_outcome;
            let by = if m.has_dispute() && m.dispute_outcome == w { BY_DISPUTE } else { BY_COMMITTEE };
            let at = m.committee_at;
            resolve(m, cfg, w, by, at, &mut out)?;
        } else {
            if m.escalation_tier == 0 {
                let t = add_i(m.disputed_at, cfg.disputed_timeout)?;
                if now > t {
                    m.escalation_tier = TIER_COMMITTEE;
                    m.escalated_at = t;
                    out.escalated = Some(ESCALATE_TIMEOUT);
                }
            }
            if m.escalation_tier != 0 && now > add_i(m.escalated_at, cfg.disputed_timeout)? {
                m.status = STATUS_CANCELLED;
                out.cancelled = Some(CANCEL_COMMITTEE_TIMEOUT);
            }
        }
    }

    // 4. Past the resolution deadline nobody can open a vote, so a market without a counted vote can only be
    //    cancelled. A vote window still open then is left to close first; a counted vote is never cancelled.
    let window_open = m.total_voters > 0 && now <= m.voting_deadline;
    if now > m.resolution_deadline
        && matches!(m.status, STATUS_ACTIVE | STATUS_CLOSED | STATUS_PENDING_RESOLUTION)
        && !window_open
    {
        m.status = STATUS_CANCELLED;
        out.cancelled = Some(CANCEL_DEADLINE);
    }

    out.status = m.status;
    Ok(out)
}

/// Sets the winner `w` (by `by`, resolved from `at`): the one path to RESOLVED. Fixes the K-2 split and sets the
/// resolver's reward aside from the protocol fees (or, when nobody bonded the winner, sends the losing bonds to the
/// fee pot, as NEAR sent them to the treasury).
pub fn resolve(m: &mut Market, cfg: &VenueConfig, w: u8, by: u8, at: i64, out: &mut Settled) -> Result<()> {
    require!(!m.is_final(), VenueError::AlreadyWon);
    require!(w >= 1 && w <= m.n, VenueError::BadOutcome);
    m.status = STATUS_RESOLVED;
    m.winner = w;
    m.resolved_at = at;
    m.resolved_by = by;
    m.tally_finalized = true;
    let (win, lose) = m.win_lose()?;
    if win > 0 {
        // Someone bonded `w` (votes, or the disputer who proposed it): the winning stake shares a part of what the
        // protocol fee pot holds now, floored, which leaves the pot so `withdraw_fees` cannot take it.
        let reward = mul_div_floor(m.protocol_fees, cfg.resolver_reward_bps as u64, BPS)?;
        m.protocol_fees = sub_u(m.protocol_fees, reward)?;
        m.resolver_reward = add_u(m.resolver_reward, reward)?;
        out.resolver_reward = reward;
    } else if lose > 0 {
        m.bond_pool = sub_u(m.bond_pool, lose)?;
        m.protocol_fees = add_u(m.protocol_fees, lose)?;
        out.slashed_to_fees = lose;
    }
    out.slashed = lose;
    out.resolved = Some(w);
    out.by = by;
    Ok(())
}

/// A winning bond's share of the losing stake: `floor(stake × L / W)` (R-5).
pub fn winning_share(m: &Market, stake: u64) -> Result<u64> {
    let (win, lose) = m.win_lose()?;
    if win == 0 {
        return Ok(0);
    }
    mul_div_floor(stake, lose, win)
}

/// Books a winning claim of `stake` plus `share` out of the bond pool. When the whole winning stake has claimed,
/// the rounding dust left in the pool goes to the fee pot. Returns the dust moved.
pub fn book_winning_claim(m: &mut Market, stake: u64, share: u64) -> Result<u64> {
    let (win, _) = m.win_lose()?;
    m.bond_pool = sub_u(m.bond_pool, add_u(stake, share)?)?;
    m.win_claimed = add_u(m.win_claimed, stake)?;
    require!(m.win_claimed <= win, VenueError::Overflow);
    if m.win_claimed == win {
        let dust = m.bond_pool;
        m.bond_pool = 0;
        m.protocol_fees = add_u(m.protocol_fees, dust)?;
        return Ok(dust);
    }
    Ok(0)
}

/// A winning claim of `stake`'s share of the resolver reward, taken out of `m.resolver_reward`; call it before
/// [`book_winning_claim`] books the stake. With W the winning stake and C the part already claimed, it pays
/// `floor(R × stake / (W − C))` of the R still set aside, and the claim that completes W takes all of R that is left.
/// So every winning bond (a vote, or a dispute that proposed the winner) gets at least `floor(R₀ × stake / W)` of the
/// reward R₀ whatever the claim order, and the claims sum to R₀ exactly. A disputer who alone proposed the winner
/// (nobody voted it) is all of W and takes all of R, as before.
pub fn voter_reward(m: &mut Market, stake: u64) -> Result<u64> {
    let (win, _) = m.win_lose()?;
    let left = sub_u(win, m.win_claimed)?;
    require!(stake <= left, VenueError::Overflow);
    let reward = if stake == left { m.resolver_reward } else { mul_div_floor(m.resolver_reward, stake, left)? };
    m.resolver_reward = sub_u(m.resolver_reward, reward)?;
    Ok(reward)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::TimelockedUpdate;

    const T: i64 = 1_000_000;

    fn cfg() -> VenueConfig {
        VenueConfig {
            version: 1,
            cluster: CLUSTER_LOCALNET,
            bump: 0,
            vault_bump: 0,
            admin: Pubkey::new_unique(),
            pending_admin: Pubkey::default(),
            guardian: Pubkey::new_unique(),
            caller_authority: Pubkey::new_unique(),
            usdc_mint: Pubkey::new_unique(),
            vault: Pubkey::new_unique(),
            trading_closer: Pubkey::new_unique(),
            protocol_fee_bps: 50,
            creator_fee_bps: 50,
            lp_fee_bps: 100,
            min_trade: 1_000,
            min_liquidity: 10_000_000,
            max_buy_bps: 2_000,
            paused: 0,
            vote_window: 100,
            dispute_window: 50,
            disputed_timeout: 1_000,
            vote_bond: 1_000_000,
            min_voters: 2,
            dispute_bond_multiplier: 3,
            committee_quorum: 2,
            resolver_reward_bps: 5_000,
            winner_claim_priority: 0,
            pending_eta: 0,
            pending: TimelockedUpdate::default(),
            bond_floor_bps: 100,
            creation_fee: 0,
            reserved: [0; 115],
        }
    }

    /// A 2-outcome market closed at T, resolution deadline T + 10,000, 100 USDC of credits, 2 USDC of fees.
    fn market() -> Market {
        let mut m = Market::default_for_account();
        m.n = 2;
        m.status = STATUS_CLOSED;
        m.close_ts = T;
        m.resolution_deadline = T + 10_000;
        m.market_credits = 100_000_000;
        m.protocol_fees = 2_000_000;
        m
    }

    /// Votes as `vote_outcome` books them, opening the window at `at`.
    fn voted(bonds: [u64; 4], voters: u8, at: i64) -> Market {
        let c = cfg();
        let mut m = market();
        m.status = STATUS_PENDING_RESOLUTION;
        m.bonds = bonds;
        m.total_voters = voters;
        m.total_bonded = bonds.iter().sum();
        m.bond_pool = m.total_bonded;
        m.voting_deadline = at + c.vote_window;
        m.dispute_deadline = m.voting_deadline + c.dispute_window;
        m
    }

    fn disputed(at: i64) -> Market {
        let c = cfg();
        let mut m = voted([2_000_000, 1_000_000, 0, 0], 3, T + 1);
        assert_eq!({ let t = m.voting_deadline + 1; advance(&mut m, &c, t) }.unwrap().counted, Some(1));
        m.disputer = Pubkey::new_unique();
        m.dispute_outcome = 2;
        m.dispute_bond = 9_000_000;
        m.disputed_at = at;
        m.bond_pool += 9_000_000;
        m.status = STATUS_DISPUTED;
        m
    }

    #[test]
    fn leader_and_ties() {
        assert_eq!(vote_leader(&[3, 1, 0, 0], 2), Some(1));
        assert_eq!(vote_leader(&[1, 3, 0, 0], 2), Some(2));
        assert_eq!(vote_leader(&[2, 2, 0, 0], 2), None);
        assert_eq!(vote_leader(&[1, 3, 3, 0], 3), None);
        assert_eq!(vote_leader(&[3, 3, 1, 4], 4), Some(4));
        // A tie below the top is not a tie.
        assert_eq!(vote_leader(&[1, 1, 5, 0], 3), Some(3));
        // Slots past n never count.
        assert_eq!(vote_leader(&[1, 2, 9, 9], 2), Some(2));
    }

    #[test]
    fn t1a_a_vote_with_quorum_is_counted_once_its_window_closes() {
        let c = cfg();
        let mut m = voted([2_000_000, 1_000_000, 0, 0], 2, T + 10);
        let vd = m.voting_deadline;
        // At the deadline the window is still open.
        assert_eq!(advance(&mut m, &c, vd).unwrap(), Settled { status: STATUS_PENDING_RESOLUTION, ..Default::default() });
        let fx = advance(&mut m, &c, vd + 1).unwrap();
        assert_eq!((fx.status, fx.counted, m.voted_outcome), (STATUS_PENDING_FINALIZATION, Some(1), 1));
        // Counting twice changes nothing.
        let before = m.clone();
        assert_eq!(advance(&mut m, &c, vd + 1).unwrap().counted, None);
        assert_eq!(m.status, before.status);
    }

    #[test]
    fn t1a_no_count_without_quorum_and_the_raised_quorum_applies() {
        let mut c = cfg();
        let mut m = voted([1_000_000, 0, 0, 0], 1, T + 10);
        let vd = m.voting_deadline;
        assert_eq!(advance(&mut m, &c, vd + 1).unwrap().status, STATUS_PENDING_RESOLUTION);
        m.total_voters = 2;
        c.min_voters = 3;
        assert_eq!(advance(&mut m, &c, vd + 1).unwrap().status, STATUS_PENDING_RESOLUTION);
        c.min_voters = 2;
        assert_eq!(advance(&mut m, &c, vd + 1).unwrap().status, STATUS_PENDING_FINALIZATION);
    }

    #[test]
    fn t1a_a_legacy_dispute_deadline_is_moved_after_the_vote_window() {
        let c = cfg();
        let mut m = voted([2, 1, 0, 0], 2, T + 10);
        m.dispute_deadline = m.voting_deadline;
        { let t = m.voting_deadline + 1; advance(&mut m, &c, t) }.unwrap();
        assert_eq!(m.dispute_deadline, m.voting_deadline + c.dispute_window);
    }

    #[test]
    fn t1b_a_tied_vote_goes_to_the_committee() {
        let c = cfg();
        let mut m = voted([1_000_000, 1_000_000, 0, 0], 2, T + 10);
        let vd = m.voting_deadline;
        let fx = advance(&mut m, &c, vd + 1).unwrap();
        assert_eq!((fx.status, fx.counted, fx.escalated), (STATUS_DISPUTED, Some(0), Some(ESCALATE_TIE)));
        assert_eq!((m.escalation_tier, m.escalated_at, m.voted_outcome), (TIER_COMMITTEE, vd, 0));
        assert!(m.resolution_flags & FLAG_VOTE_TIE != 0);
        assert!(!m.has_dispute());
        // Nobody decides: cancelled once the committee's time is up, not before.
        assert_eq!(advance(&mut m, &c, vd + c.disputed_timeout).unwrap().status, STATUS_DISPUTED);
        let fx = advance(&mut m, &c, vd + c.disputed_timeout + 1).unwrap();
        assert_eq!((fx.status, fx.cancelled), (STATUS_CANCELLED, Some(CANCEL_COMMITTEE_TIMEOUT)));
    }

    #[test]
    fn t2_an_undisputed_vote_resolves_after_the_dispute_window() {
        let c = cfg();
        let mut m = voted([2_000_000, 1_000_000, 0, 0], 3, T + 10);
        let dd = m.dispute_deadline;
        { let t = m.voting_deadline + 1; advance(&mut m, &c, t) }.unwrap();
        assert_eq!(advance(&mut m, &c, dd).unwrap().status, STATUS_PENDING_FINALIZATION);
        let fx = advance(&mut m, &c, dd + 1).unwrap();
        assert_eq!((fx.status, fx.resolved, fx.by), (STATUS_RESOLVED, Some(1), BY_VOTES));
        assert_eq!((m.winner, m.resolved_at, m.resolved_by, m.tally_finalized), (1, dd + 1, BY_VOTES, true));
        // K-2: the 1 USDC on outcome 2 is the losing stake; the resolver gets half of the 2 USDC of fees.
        assert_eq!((fx.slashed, fx.slashed_to_fees, fx.resolver_reward), (1_000_000, 0, 1_000_000));
        assert_eq!((m.protocol_fees, m.resolver_reward, m.bond_pool), (1_000_000, 1_000_000, 3_000_000));
        // The whole count and confirmation can happen in one late pass.
        let mut late = voted([2_000_000, 1_000_000, 0, 0], 3, T + 10);
        let fx = advance(&mut late, &c, dd + 500).unwrap();
        assert_eq!((fx.counted, fx.resolved, late.resolved_at), (Some(1), Some(1), dd + 1));
    }

    #[test]
    fn t3a_the_committee_decision_applies() {
        let c = cfg();
        // For the disputer's outcome: by dispute; W = 1 (vote) + 9 (dispute), L = 2.
        let mut m = disputed(T + 120);
        m.committee_outcome = 2;
        m.committee_at = T + 130;
        m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
        let fx = advance(&mut m, &c, T + 131).unwrap();
        assert_eq!((fx.resolved, fx.by, m.resolved_at), (Some(2), BY_DISPUTE, T + 130));
        assert_eq!(m.win_lose().unwrap(), (10_000_000, 2_000_000));
        assert_eq!(fx.resolver_reward, 1_000_000);
        // For the voted outcome: by committee; the dispute bond is part of L.
        let mut m = disputed(T + 120);
        m.committee_outcome = 1;
        m.committee_at = T + 130;
        m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
        let fx = advance(&mut m, &c, T + 131).unwrap();
        assert_eq!((fx.resolved, fx.by), (Some(1), BY_COMMITTEE));
        assert_eq!(m.win_lose().unwrap(), (2_000_000, 10_000_000));
    }

    #[test]
    fn t3a_nobody_bonded_the_winner_so_the_losing_bonds_go_to_the_fee_pot() {
        let c = cfg();
        let mut m = disputed(T + 120);
        m.n = 3;
        m.committee_outcome = 3;
        m.committee_at = T + 130;
        m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
        let fees = m.protocol_fees;
        let fx = advance(&mut m, &c, T + 131).unwrap();
        assert_eq!((fx.resolved, fx.slashed, fx.slashed_to_fees, fx.resolver_reward), (Some(3), 12_000_000, 12_000_000, 0));
        assert_eq!((m.bond_pool, m.protocol_fees, m.resolver_reward), (0, fees + 12_000_000, 0));
    }

    #[test]
    fn t3b_t3c_a_dispute_escalates_on_its_timeout_then_cancels_without_a_decision() {
        let c = cfg();
        let at = T + 120;
        let mut m = disputed(at);
        assert_eq!(advance(&mut m, &c, at + c.disputed_timeout).unwrap(), Settled { status: STATUS_DISPUTED, ..Default::default() });
        let fx = advance(&mut m, &c, at + c.disputed_timeout + 1).unwrap();
        assert_eq!((fx.status, fx.escalated, fx.cancelled), (STATUS_DISPUTED, Some(ESCALATE_TIMEOUT), None));
        assert_eq!((m.escalation_tier, m.escalated_at), (TIER_COMMITTEE, at + c.disputed_timeout));
        assert_eq!(advance(&mut m, &c, at + 2 * c.disputed_timeout).unwrap().status, STATUS_DISPUTED);
        let fx = advance(&mut m, &c, at + 2 * c.disputed_timeout + 1).unwrap();
        assert_eq!((fx.status, fx.cancelled), (STATUS_CANCELLED, Some(CANCEL_COMMITTEE_TIMEOUT)));
        // Both steps in one late pass.
        let mut m = disputed(at);
        let fx = advance(&mut m, &c, at + 5 * c.disputed_timeout).unwrap();
        assert_eq!((fx.escalated, fx.cancelled), (Some(ESCALATE_TIMEOUT), Some(CANCEL_COMMITTEE_TIMEOUT)));
        // A manual escalation restarts the committee's clock from its own time.
        let mut m = disputed(at);
        m.escalation_tier = TIER_COMMITTEE;
        m.escalated_at = at + 10;
        assert_eq!(advance(&mut m, &c, at + 10 + c.disputed_timeout).unwrap().status, STATUS_DISPUTED);
        assert_eq!(advance(&mut m, &c, at + 11 + c.disputed_timeout).unwrap().status, STATUS_CANCELLED);
    }

    #[test]
    fn t4_the_resolution_deadline_cancels_only_markets_without_a_counted_vote() {
        let c = cfg();
        let dl = T + 10_000;
        for s in [STATUS_ACTIVE, STATUS_CLOSED] {
            let mut m = market();
            m.status = s;
            assert_eq!(advance(&mut m, &c, dl).unwrap().status, s);
            let fx = advance(&mut m, &c, dl + 1).unwrap();
            assert_eq!((fx.status, fx.cancelled), (STATUS_CANCELLED, Some(CANCEL_DEADLINE)));
        }
        // A vote short of its quorum whose window closed: cancelled.
        let mut m = voted([1_000_000, 0, 0, 0], 1, dl - 500);
        assert_eq!(advance(&mut m, &c, dl + 1).unwrap().cancelled, Some(CANCEL_DEADLINE));
        // A vote window still open at the deadline is left to close; then it is counted, not cancelled.
        let mut m = voted([1_000_000, 2_000_000, 0, 0], 2, dl - 10);
        assert_eq!(advance(&mut m, &c, dl + 1).unwrap().status, STATUS_PENDING_RESOLUTION);
        assert_eq!({ let t = m.voting_deadline + 1; advance(&mut m, &c, t) }.unwrap().status, STATUS_PENDING_FINALIZATION);
        // A voted outcome and a dispute are never cancelled by the deadline.
        assert_eq!({ let t = m.dispute_deadline; advance(&mut m, &c, t) }.unwrap().status, STATUS_PENDING_FINALIZATION);
        let mut d = disputed(dl - 5);
        assert_eq!(advance(&mut d, &c, dl + 1).unwrap().status, STATUS_DISPUTED);
        // Final states never move.
        for s in [STATUS_RESOLVED, STATUS_CANCELLED] {
            let mut m = market();
            m.status = s;
            assert_eq!(advance(&mut m, &c, dl + 1_000_000).unwrap(), Settled { status: s, ..Default::default() });
        }
    }

    #[test]
    fn resolve_is_the_one_path_and_refuses_a_final_market() {
        let c = cfg();
        let mut m = market();
        let mut out = Settled::default();
        assert!(resolve(&mut m, &c, 3, BY_ADMIN, T + 1, &mut out).is_err());
        resolve(&mut m, &c, 2, BY_ADMIN, T + 1, &mut out).unwrap();
        // No bonds: no resolver, nothing slashed, the fees stay in the pot.
        assert_eq!((out.resolved, out.slashed, out.resolver_reward, m.protocol_fees), (Some(2), 0, 0, 2_000_000));
        assert!(resolve(&mut m, &c, 1, BY_ADMIN, T + 2, &mut out).is_err());
    }

    #[test]
    fn winners_share_the_losing_stake_pro_rata_and_the_dust_goes_to_the_fee_pot() {
        let c = cfg();
        // Three winning bonds of 1, 1 and 1 against 1 losing: each gets 1/3 of it, floored; 1 unit of dust.
        let mut m = voted([3, 1, 0, 0], 4, T + 10);
        let fx = { let t = m.dispute_deadline + 1; advance(&mut m, &c, t) }.unwrap();
        assert_eq!(fx.resolved, Some(1));
        let fees = m.protocol_fees;
        let mut paid = 0;
        for i in 0..3 {
            let share = winning_share(&m, 1).unwrap();
            assert_eq!(share, 0, "floor(1 × 1 / 3)");
            let dust = book_winning_claim(&mut m, 1, share).unwrap();
            paid += 1 + share;
            assert_eq!(dust, if i == 2 { 1 } else { 0 });
        }
        assert_eq!((paid, m.bond_pool, m.protocol_fees), (3, 0, fees + 1));
        // Larger numbers: 5 against 2.000001 and 1.
        let mut m = voted([5_000_000, 2_000_001, 1_000_000, 0], 3, T + 10);
        m.n = 3;
        { let t = m.dispute_deadline + 1; advance(&mut m, &c, t) }.unwrap();
        assert_eq!(m.winner, 1);
        assert_eq!(winning_share(&m, 5_000_000).unwrap(), 3_000_001);
    }

    /// Books one winning claim as `claim_voter_bond` / `claim_dispute_bond` do: the reward first, then the stake.
    fn claim(m: &mut Market, stake: u64) -> u64 {
        let reward = voter_reward(m, stake).unwrap();
        let share = winning_share(m, stake).unwrap();
        book_winning_claim(m, stake, share).unwrap();
        reward
    }

    #[test]
    fn every_winning_bond_shares_the_resolver_reward_in_any_order() {
        let c = cfg();
        // Three equal winning bonds and one losing: R = half of the 2 USDC of fees. 1,000,000 / 3 does not divide.
        for order in [[0usize, 1, 2], [2, 0, 1], [1, 2, 0]] {
            let mut m = voted([3_000_000, 1_000_000, 0, 0], 4, T + 10);
            { let t = m.dispute_deadline + 1; advance(&mut m, &c, t) }.unwrap();
            assert_eq!(m.resolver_reward, 1_000_000);
            let mut paid = [0u64; 3];
            for &i in &order {
                paid[i] = claim(&mut m, 1_000_000);
            }
            // The first two take floor(R × 1/3) and floor(R' × 1/2) of what is left; the last takes the rest.
            let mut sorted = paid;
            sorted.sort();
            assert_eq!(sorted, [333_333, 333_333, 333_334]);
            assert_eq!((paid.iter().sum::<u64>(), m.resolver_reward), (1_000_000, 0));
        }
    }

    #[test]
    fn unequal_bonds_share_the_reward_pro_rata_and_never_below_their_floor() {
        let c = cfg();
        // Bonds of 5, 3 and 1 on the winner: R = 1,000,000 split 5:3:1 (exact shares 555,555.5, 333,333.3, 111,111.1).
        let bonds = [5_000_000u64, 3_000_000, 1_000_000];
        for order in [[0usize, 1, 2], [2, 1, 0], [1, 0, 2]] {
            let mut m = voted([9_000_000, 2_000_000, 0, 0], 4, T + 10);
            { let t = m.dispute_deadline + 1; advance(&mut m, &c, t) }.unwrap();
            let r0 = m.resolver_reward;
            let mut paid = [0u64; 3];
            for &i in &order {
                paid[i] = claim(&mut m, bonds[i]);
            }
            for i in 0..3 {
                let floor = (r0 as u128 * bonds[i] as u128 / 9_000_000) as u64;
                assert!(paid[i] >= floor && paid[i] <= floor + 1, "bond {i}: {} vs floor {floor}", paid[i]);
            }
            assert_eq!((paid.iter().sum::<u64>(), m.resolver_reward, m.bond_pool), (r0, 0, 0));
        }
        // A claim larger than the winning stake left is refused, never paid.
        let mut m = voted([2_000_000, 1_000_000, 0, 0], 3, T + 10);
        { let t = m.dispute_deadline + 1; advance(&mut m, &c, t) }.unwrap();
        assert!(voter_reward(&mut m, 3_000_000).is_err());
        assert_eq!(claim(&mut m, 2_000_000), 1_000_000, "one bond is all of W: it takes all of R");
        assert!(voter_reward(&mut m, 1).is_err(), "nothing of W is left");
    }

    #[test]
    fn a_disputer_who_alone_proposed_the_winner_takes_the_whole_reward() {
        let c = cfg();
        // Votes 2 on outcome 1, 1 on outcome 2... the committee picks 3, which only the disputer proposed.
        let mut m = disputed(T + 120);
        m.n = 3;
        m.dispute_outcome = 3;
        m.committee_outcome = 3;
        m.committee_at = T + 130;
        m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
        let fx = advance(&mut m, &c, T + 131).unwrap();
        assert_eq!((fx.resolved, fx.resolver_reward, m.win_lose().unwrap()), (Some(3), 1_000_000, (9_000_000, 3_000_000)));
        assert_eq!(claim(&mut m, 9_000_000), 1_000_000);
        assert_eq!((m.resolver_reward, m.bond_pool), (0, 0));
        // A disputer on the side some voters also bonded shares R with them by stake: 9 of 10 bonds.
        let mut m = disputed(T + 120);
        m.committee_outcome = 2;
        m.committee_at = T + 130;
        m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
        advance(&mut m, &c, T + 131).unwrap();
        assert_eq!(m.win_lose().unwrap(), (10_000_000, 2_000_000));
        assert_eq!(claim(&mut m, 9_000_000), 900_000);
        assert_eq!(claim(&mut m, 1_000_000), 100_000);
        assert_eq!(m.resolver_reward, 0);
    }

    #[test]
    fn bond_floor_rounds_up() {
        let mut c = cfg();
        let mut m = market();
        assert_eq!(required_vote_bond(&m, &c).unwrap(), 1_000_000);
        m.market_credits = 1_000_000_001;
        // 1 % of 1,000.000001 USDC is 10.00000001 USDC: rounded up to 10.000001.
        assert_eq!(required_vote_bond(&m, &c).unwrap(), 10_000_001);
        c.bond_floor_bps = 0;
        assert_eq!(required_vote_bond(&m, &c).unwrap(), 1_000_000);
        m.total_bonded = 7;
        assert_eq!(required_dispute_bond(&m, &c).unwrap(), 21);
    }
}
