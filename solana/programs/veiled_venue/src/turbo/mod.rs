//! Turbo rounds (NEAR-PORT N-27…N-30): short pari-mutuel UP/DOWN rounds on a Pyth price, in USDC.
//!
//! - `TurboFeed` `["feed", symbol]` (admin): the Pyth `PriceUpdateV2` account, the feed id, the round duration and the
//!   close window of one symbol.
//! - `TurboRound` `["round", sha256(symbol ‖ open_ts)]`: opened by anyone with the baseline read on chain from Pyth,
//!   bet on privately (TURBO_BET, action 12), settled by anyone from Pyth inside the close window, cancelled if no
//!   one settles in time (or by the admin), claimed privately (TURBO_CLAIM, action 13), then closed (rent back to
//!   the opener, the fee pot to `veiled`'s Treasury).
//!
//! Solvency: the vault holds `Σ market books + Σ round.held()`, where a round holds its stakes and fee pot less what
//! its claims paid.
pub mod constants;
pub mod events;
pub mod execute;
pub mod instructions;
pub mod pyth;
pub mod state;

pub use constants::*;
pub use state::{TurboFeed, TurboRound};
