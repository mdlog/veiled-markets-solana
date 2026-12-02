//! Pyth glue: the program-side checks `veiled-pyth` cannot do (the account's owner and identity), the parse, and the
//! price rails. Every price the turbo rounds use comes through here, from a `PriceUpdateV2` account; no instruction
//! takes a price argument (NEAR finding S-1).
use anchor_lang::prelude::*;
use veiled_pyth::{PriceFeedMessage, PythError};

use super::constants::{CONF_DIVISOR, MAX_MOVE_DIVISOR, PYTH_RECEIVER};
use crate::errors::VenueError;

fn map(e: PythError) -> anchor_lang::error::Error {
    error!(match e {
        PythError::WrongFeedId => VenueError::TurboWrongFeedId,
        PythError::Stale { .. } => VenueError::TurboStalePrice,
        PythError::PartialVerification { .. } => VenueError::TurboPartialPrice,
        _ => VenueError::TurboBadPriceUpdate,
    })
}

/// Reads a fully verified price for `feed_id` from `acc`, which must be `expected` and owned by the Pyth receiver.
/// `max_age` bounds `now − publish_time` (a future `publish_time` counts as fresh, as the parser defines).
pub fn read_price(acc: &AccountInfo, expected: &Pubkey, feed_id: &[u8; 32], now: i64, max_age: i64) -> Result<PriceFeedMessage> {
    require_keys_eq!(acc.key(), *expected, VenueError::TurboBadPriceAccount);
    require_keys_eq!(*acc.owner, PYTH_RECEIVER, VenueError::TurboBadPriceAccount);
    let data = acc.try_borrow_data()?;
    let update = veiled_pyth::parse(&data).map_err(map)?;
    let msg = update.price_no_older_than(now, max_age, feed_id, true).map_err(map)?;
    Ok(*msg)
}

/// NEAR's rails on one price: positive, and conf ≤ price / 200.
pub fn check_price(msg: &PriceFeedMessage) -> Result<()> {
    require!(msg.price > 0, VenueError::TurboBadPrice);
    require!(msg.conf <= (msg.price as u64) / CONF_DIVISOR, VenueError::TurboBadPrice);
    Ok(())
}

/// NEAR's move rail: `|close − baseline| ≤ baseline / 2`.
pub fn check_move(baseline: i64, close: i64) -> Result<()> {
    let diff = (close as i128 - baseline as i128).unsigned_abs();
    require!(baseline > 0 && diff <= (baseline as u128) / (MAX_MOVE_DIVISOR as u128), VenueError::TurboPriceMove);
    Ok(())
}
