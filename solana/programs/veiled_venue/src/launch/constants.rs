//! Launch constants (design §2.1) and the Launch PDA.
use anchor_lang::prelude::*;

/// `["launch", market_id u64 LE]`.
pub const LAUNCH_SEED: &[u8] = b"launch";

/// `Launch.status`. Expiry is read from the clock (`now ≥ funding_deadline` while FUNDING), never written.
pub const LAUNCH_FUNDING: u8 = 1;
pub const LAUNCH_GRADUATED: u8 = 2;
pub const LAUNCH_CANCELLED: u8 = 3;

/// Sides: a launch note's `sub` and the graduated market's outcome (index `side − 1` of `pledged`).
pub const LAUNCH_YES: u8 = 1;
pub const LAUNCH_NO: u8 = 2;

/// The launch fee, 5 % of each side, taken at graduation into the new market's protocol fee pot.
pub const LAUNCH_FEE_BPS: u64 = 500;
/// Each side must hold at least this share of the pledges to graduate (5 %), so every rate fits a u32.
pub const LAUNCH_MIN_SIDE_BPS: u64 = 500;
/// Smallest pledge (1 USDC).
pub const LAUNCH_MIN_PLEDGE: u64 = 1_000_000;
/// Smallest threshold (100 USDC); `propose_launch` also requires 5 % of it to cover the creation fee.
pub const LAUNCH_MIN_THRESHOLD: u64 = 100_000_000;
/// The funding window, `funding_deadline − now` at propose: 1 hour to 14 days.
pub const LAUNCH_MIN_FUNDING: i64 = 3_600;
pub const LAUNCH_MAX_FUNDING: i64 = 14 * 86_400;
/// `Market.launch_lp_rate` is founder LP units per pledged micro-USDC of a side, times this.
pub const LP_RATE_ONE: u64 = 100_000_000;

/// The Launch PDA of `market_id` and its bump.
pub fn launch_address(market_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[LAUNCH_SEED, &market_id.to_le_bytes()], &crate::ID)
}
