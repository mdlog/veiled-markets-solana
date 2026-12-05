//! Parlay events (log events, `emit!`) for the indexer (I-5): `ParlayPlaced` and `ParlaySettled` carry the ticket,
//! its legs, stake, payout and status; the others record the pool's and the legs' administration.
use anchor_lang::prelude::*;

use super::state::TicketLeg;

#[event]
pub struct ParlayPlaced {
    pub ticket: Pubkey,
    pub ticket_id: [u8; 32],
    pub asset_id: u64,
    pub legs: Vec<TicketLeg>,
    pub stake: u64,
    pub payout: u64,
    pub combined_odds_bps: u64,
    pub fee_bps: u16,
    /// The pool and its exposure after the buy.
    pub pool: u64,
    pub exposure: u64,
}

/// A ticket left ACTIVE (`settle_ticket`, or the claim that settled it), or was claimed (`paid` > 0).
#[event]
pub struct ParlaySettled {
    pub ticket: Pubkey,
    pub asset_id: u64,
    pub legs: Vec<TicketLeg>,
    /// Each leg's state at settlement (LEG_PENDING, LEG_WON, LEG_LOST, LEG_CANCELLED).
    pub leg_states: Vec<u8>,
    pub stake: u64,
    pub payout: u64,
    /// PARLAY_WON, PARLAY_LOST or PARLAY_CANCELLED.
    pub status: u8,
    pub claimed: bool,
    /// USDC paid by this claim (0 for a settlement without a claim).
    pub paid: u64,
    /// Win fee kept for the Treasury by this claim.
    pub fee: u64,
    pub pool: u64,
    pub exposure: u64,
}

#[event]
pub struct ParlayConfigSet {
    pub enabled: bool,
    pub min_stake: u64,
    pub max_payout: u64,
    pub fee_bps: u16,
    pub max_combined_odds_bps: u64,
    pub default_leg_cap_bps: u16,
}

/// `set_parlay_risk`: the house margin per leg and the aggregate cap per leg market (bps of its depth, 0 = none).
#[event]
pub struct ParlayRiskSet {
    pub leg_margin_bps: u16,
    pub leg_exposure_cap_bps: u16,
}

/// The pool was funded (`POOL_FUNDED`), withdrawn from (`POOL_WITHDRAWN`) or its fees swept (`FEES_WITHDRAWN`).
#[event]
pub struct ParlayPoolChanged {
    pub kind: u8,
    pub amount: u64,
    pub pool: u64,
    pub exposure: u64,
    pub fees: u64,
}

#[event]
pub struct ParlayLegSet {
    pub market: Pubkey,
    pub market_id: u64,
    pub approved: bool,
    pub cap_bps: u16,
}

#[event]
pub struct TicketClosed {
    pub ticket: Pubkey,
    pub asset_id: u64,
    pub status: u8,
    pub rent_to: Pubkey,
}
