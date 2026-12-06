//! The turbo oracle: every price a round uses comes through `read_price`, from the round's own price account; no
//! instruction takes a price argument (NEAR finding S-1). The account's owner picks the parser at read time:
//!
//! - the Pyth receiver → a `PriceUpdateV2` (`pyth.rs`): fully verified, for the feed id the account carries;
//! - the Chainlink store → a `Transmissions` account (`chainlink.rs`): its latest round, with `feed_id` equal to the
//!   account's own address;
//! - anything else → `TurboBadPriceAccount`.
//!
//! No account layout or instruction changed for Chainlink, so a round opened on a Pyth account settles on that same
//! Pyth account even after its feed moves to Chainlink (a round copies `price_account` and `feed_id` at open).
use anchor_lang::prelude::*;

use super::constants::{CHAINLINK_STORE, CONF_DIVISOR, MAX_MOVE_DIVISOR, PYTH_RECEIVER};
use super::{chainlink, pyth};
use crate::errors::VenueError;

/// One price as the round logic uses it, from either oracle: `price × 10^exponent` USD, give or take
/// `conf × 10^exponent` (0 for Chainlink), published at `publish_time` (unix seconds).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OraclePrice {
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

/// Reads the price for `feed_id` from `acc`, which must be `expected`; the oracle is chosen by `acc`'s owner.
/// `max_age` bounds `now − publish_time` (a future `publish_time` counts as fresh).
pub fn read_price(acc: &AccountInfo, expected: &Pubkey, feed_id: &[u8; 32], now: i64, max_age: i64) -> Result<OraclePrice> {
    require_keys_eq!(acc.key(), *expected, VenueError::TurboBadPriceAccount);
    if *acc.owner == PYTH_RECEIVER {
        pyth::read_price(acc, expected, feed_id, now, max_age)
    } else if *acc.owner == CHAINLINK_STORE {
        chainlink::read_price(acc, feed_id, now, max_age)
    } else {
        err!(VenueError::TurboBadPriceAccount)
    }
}

/// NEAR's rails on one price: positive, and conf ≤ price / 200 (a Chainlink price has conf 0).
pub fn check_price(p: &OraclePrice) -> Result<()> {
    require!(p.price > 0, VenueError::TurboBadPrice);
    require!(p.conf <= (p.price as u64) / CONF_DIVISOR, VenueError::TurboBadPrice);
    Ok(())
}

/// NEAR's move rail: `|close − baseline| ≤ baseline / 2`.
pub fn check_move(baseline: i64, close: i64) -> Result<()> {
    let diff = (close as i128 - baseline as i128).unsigned_abs();
    require!(baseline > 0 && diff <= (baseline as u128) / (MAX_MOVE_DIVISOR as u128), VenueError::TurboPriceMove);
    Ok(())
}
