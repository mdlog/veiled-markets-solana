//! The private crowd-seeded launch (docs/solana/LAUNCH-DESIGN.md), minimal cut (§7): a proposed Yes/No market that
//! trades only once the crowd has funded it.
//!
//! - `Launch` `["launch", market_id u64 LE]`: created by `propose_launch` (any payer), pledged to and withdrawn from
//!   privately, graduated by anyone (`graduate_launch`) into an ordinary `Market` whose reserves open at the pledged
//!   odds, or cancelled by the admin (`cancel_launch`).
//! - The private actions ride on turbo's codes (design §4 "Alias"), so `veiled` needs no upgrade: TURBO_BET (12)
//!   against a Launch is a pledge, TURBO_CLAIM (13) against a Launch a withdrawal and against a launched Market
//!   (`launch_lp_rate != [0, 0]`) an exit. A launch note is `(4, market_id, side)`; `execute.rs` dispatches on the
//!   account's discriminator, and every other account runs turbo exactly as before.
//! - `math`: graduation and the exit split as pure integer functions (the SDK twin is
//!   `packages/sdk/src/venue/launch.ts`, with the vectors in `packages/sdk/test/vectors/launch.json`).
//!
//! The venue's solvency rule with launches: `vault = Σ market books + parlay pool and fees + Σ pot.balance +
//! Σ round.held() + Σ pledged of every launch not graduated` (graduation moves a launch's pledges into its market's
//! books: `market_credits + protocol_fees` = the gross pledged).
pub mod constants;
pub mod events;
pub mod execute;
pub mod instructions;
pub mod math;
pub mod state;

pub use constants::*;
pub use instructions::*;
pub use state::{Launch, LAUNCH_ACCOUNT_LEN};
