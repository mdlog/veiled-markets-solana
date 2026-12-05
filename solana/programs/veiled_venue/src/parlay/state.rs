//! Parlay accounts: `ParlayGlobals` (`["parlay"]`, admin) and `Ticket` (`["ticket", ticket_id]`, relayer-paid).
use anchor_lang::prelude::*;

use super::constants::*;
use crate::errors::VenueError;

/// The house pool and its limits (NEAR `ParlayGlobals`, one token: USDC). `pool` and `fees` are USDC the vault
/// holds for parlays: the solvency rule counts both.
#[account]
#[derive(InitSpace)]
pub struct ParlayGlobals {
    pub bump: u8,
    /// PARLAY_BUY is refused while false (claims and `settle_ticket` never are).
    pub enabled: bool,
    /// USDC backing the open tickets: funded by the admin, plus every stake, less every payout and refund.
    pub pool: u64,
    /// What the open tickets could still cost the pool: Σ payout of active and won-unclaimed tickets, plus Σ stake of
    /// cancelled-unclaimed ones. `pool × 10,000 ≥ exposure × 11,000` after every buy and withdrawal.
    pub exposure: u64,
    /// The 2 % win fees, held for `veiled`'s Treasury until `withdraw_parlay_fees`.
    pub fees: u64,
    pub min_stake: u64,
    pub max_payout: u64,
    /// Fee on a won ticket's payout. A ticket keeps the fee it was bought under.
    pub fee_bps: u16,
    /// Cap of one ticket's payout per leg, in basis points of the leg's depth, for markets without their own cap.
    pub default_leg_cap_bps: u16,
    pub max_combined_odds_bps: u64,
    /// Tickets bought (a counter for the indexer).
    pub tickets: u64,
    /// Tickets not settled yet (status ACTIVE).
    pub active_tickets: u64,
    // --- economics stage: carved from `reserved` (4 of its 32 bytes); 0 on an older account ---
    /// The house margin on each leg: a leg is priced at `odds × (10,000 − leg_margin_bps) / 10,000` (fair odds are
    /// `1 / price`), so the pool has an edge that grows with the number of legs. 0 = fair odds.
    pub leg_margin_bps: u16,
    /// Aggregate cap per leg market: the open tickets on one market may together pay at most this share (basis
    /// points) of its depth (`Market.parlay_exposure ≤ depth × cap`). 0 = no aggregate cap (only the per-ticket cap).
    pub leg_exposure_cap_bps: u16,
    /// Room for future fields (zero).
    pub reserved: [u8; 28],
}

impl ParlayGlobals {
    pub fn limits(&self) -> super::math::Limits {
        super::math::Limits {
            min_stake: self.min_stake,
            max_payout: self.max_payout,
            fee_bps: self.fee_bps,
            max_combined_odds_bps: self.max_combined_odds_bps,
            leg_margin_bps: self.leg_margin_bps,
            leg_exposure_cap_bps: self.leg_exposure_cap_bps,
        }
    }

    /// What the pool must keep: `exposure × 1.1`, rounded up (in the pool's favour).
    pub fn reserved_for_exposure(&self) -> Result<u64> {
        let r = (self.exposure as u128 * SAFETY_BPS).div_ceil(ODDS_PRECISION);
        u64::try_from(r).map_err(|_| error!(VenueError::Overflow))
    }
}

/// One leg of a ticket: the market, the outcome backed and the odds it was priced at (after the house margin: what
/// the ticket pays).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq, InitSpace)]
pub struct TicketLeg {
    pub market_id: u64,
    pub outcome: u8,
    pub odds_bps: u64,
}

/// One parlay ticket. `asset_id` comes first after the discriminator, laid out like `Market.id`, so `veiled`'s
/// `market_id_of` reads the ticket's kind-5 asset unchanged.
#[account]
#[derive(InitSpace)]
pub struct Ticket {
    /// The `asset` of the ticket's kind-5 note: the low 63 bits of the big-endian `ticket_id`.
    pub asset_id: u64,
    /// `sha256(legs ‖ nf1)`: the PDA seed.
    pub ticket_id: [u8; 32],
    pub bump: u8,
    /// Number of legs (2–4); `legs[n..]` are zero.
    pub n: u8,
    pub legs: [TicketLeg; MAX_LEGS],
    /// USDC staked (now in the pool).
    pub stake: u64,
    /// `stake × combined_odds / 10,000`: the note's amount, paid less the fee if every leg wins.
    pub payout: u64,
    pub combined_odds_bps: u64,
    /// The win fee at purchase (later config changes never apply to an existing ticket).
    pub fee_bps: u16,
    /// PARLAY_ACTIVE, PARLAY_WON, PARLAY_LOST or PARLAY_CANCELLED.
    pub status: u8,
    pub claimed: bool,
    pub created_ts: i64,
    pub created_slot: u64,
    pub settled_ts: i64,
    /// Paid the rent (the relayer of the buy); gets it back from `close_ticket`.
    pub payer: Pubkey,
    /// The ticket's payout was added to its legs' `Market.parlay_exposure` at purchase (false on a ticket bought
    /// before the aggregate cap existed: `settle_ticket` then has nothing to release).
    pub exposure_booked: bool,
    /// Room for future fields (zero).
    pub reserved: [u8; 15],
}

impl Ticket {
    pub fn legs(&self) -> &[TicketLeg] {
        &self.legs[..(self.n as usize).min(MAX_LEGS)]
    }

    pub fn market_ids(&self) -> [u64; MAX_LEGS] {
        self.legs.map(|l| l.market_id)
    }

    pub fn outcomes(&self) -> [u8; MAX_LEGS] {
        self.legs.map(|l| l.outcome)
    }
}

const _: () = assert!(8 + ParlayGlobals::INIT_SPACE == 110);
const _: () = assert!(8 + Ticket::INIT_SPACE == 218);
