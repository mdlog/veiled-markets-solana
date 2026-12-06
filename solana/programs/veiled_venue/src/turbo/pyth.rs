//! Pyth glue: the program-side checks `veiled-pyth` cannot do (the account's owner and identity) and the parse.
//! `oracle::read_price` dispatches here for accounts owned by the Pyth receiver; the price rails are in `oracle.rs`.
use anchor_lang::prelude::*;
use veiled_pyth::PythError;

use super::constants::PYTH_RECEIVER;
use super::oracle::OraclePrice;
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
pub fn read_price(acc: &AccountInfo, expected: &Pubkey, feed_id: &[u8; 32], now: i64, max_age: i64) -> Result<OraclePrice> {
    require_keys_eq!(acc.key(), *expected, VenueError::TurboBadPriceAccount);
    require_keys_eq!(*acc.owner, PYTH_RECEIVER, VenueError::TurboBadPriceAccount);
    let data = acc.try_borrow_data()?;
    let update = veiled_pyth::parse(&data).map_err(map)?;
    let msg = update.price_no_older_than(now, max_age, feed_id, true).map_err(map)?;
    Ok(OraclePrice { price: msg.price, conf: msg.conf, exponent: msg.exponent, publish_time: msg.publish_time })
}
