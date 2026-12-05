//! Parlays (NEAR-PORT N-33…N-38): 2–4 leg combined bets against a house pool, ported from NEAR `parlay.rs`.
//!
//! - `ParlayGlobals` `["parlay"]` (admin): the pool, its open exposure, the win-fee pot and the limits.
//! - `Ticket` `["ticket", sha256(legs ‖ nf1)]`: created by PARLAY_BUY (action 14, the relayer pays the rent), paid
//!   by PARLAY_CLAIM (action 15), settled by anyone (`settle_ticket`), closed once it owes nothing (`close_ticket`).
//! - `Market.parlay_leg` / `parlay_leg_cap_bps` (admin, `set_parlay_leg`): only approved markets are legs, and one
//!   ticket's payout is capped per leg at a share of that leg's depth (K-1, with the slot snapshot of the reserves).
//! - The pool's edge and concentration limit (admin, `set_parlay_risk`): each leg is sold at its fair odds less
//!   `leg_margin_bps`, and `Market.parlay_exposure` (Σ payout of the ACTIVE tickets on a leg market, booked at
//!   PARLAY_BUY, released when the ticket settles) stays within `leg_exposure_cap_bps` of the market's depth.
//!
//! Solvency: the vault holds `Σ market books + Σ round.held() + parlay pool + parlay fees`. The pool holds at least
//! 110 % of the exposure after every buy and every withdrawal, and never less than the exposure.
pub mod constants;
pub mod events;
pub mod execute;
pub mod instructions;
pub mod math;
pub mod state;

pub use constants::*;
pub use state::{ParlayGlobals, Ticket, TicketLeg};
