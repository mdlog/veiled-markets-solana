//! Turbo rounds (NEAR-PORT N-27…N-30): short pari-mutuel UP/DOWN rounds on an oracle price (Pyth or Chainlink), in
//! USDC.
//!
//! - `TurboFeed` `["feed", symbol]` (admin): the oracle price account (a Pyth `PriceUpdateV2` or a Chainlink
//!   `Transmissions` account), the feed id, the round duration and the close window of one symbol.
//! - `TurboRound` `["round", sha256(symbol ‖ open_ts)]`: opened by anyone with the baseline read on chain from the
//!   oracle, bet on privately (TURBO_BET, action 12), settled by anyone from the same oracle account inside the close
//!   window, cancelled if no one settles in time (or by the admin), claimed privately (TURBO_CLAIM, action 13), then
//!   closed (rent back to the opener, the fee pot to `veiled`'s Treasury).
//! - The oracle is picked by the price account's owner at read time (`oracle.rs`): the Pyth receiver or the Chainlink
//!   store. A Chainlink feed's `feed_id` is its account's own address.
//!
//! Solvency: the vault holds `Σ market books + Σ round.held()`, where a round holds its stakes and fee pot less what
//! its claims paid.
pub mod chainlink;
pub mod constants;
pub mod events;
pub mod execute;
pub mod instructions;
pub mod oracle;
pub mod pyth;
pub mod state;

pub use constants::*;
pub use state::{TurboFeed, TurboRound};
