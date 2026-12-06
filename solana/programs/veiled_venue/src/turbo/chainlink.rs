//! Chainlink glue: the program-side checks `veiled-chainlink` cannot do (the feed identity convention), the parse, and
//! the mapping of a Chainlink round onto the turbo price. The store-program owner and the account key are checked by
//! `oracle::read_price` before it dispatches here.
//!
//! A Chainlink `TurboFeed` names its `Transmissions` account twice: as `price_account` and, byte for byte, as
//! `feed_id` (the feed account address is the feed's identity; the account carries no separate feed id). The account
//! is read directly, as Chainlink's `chainlink_solana::v2::read_feed_v2` does: no CPI into the store.
use anchor_lang::prelude::*;
use veiled_chainlink::ChainlinkError;

use super::constants::CHAINLINK_MAX_DECIMALS;
use super::oracle::OraclePrice;
use crate::errors::VenueError;

fn map(e: ChainlinkError) -> anchor_lang::error::Error {
    error!(match e {
        ChainlinkError::Stale { .. } => VenueError::TurboStalePrice,
        _ => VenueError::TurboBadPriceUpdate,
    })
}

/// Reads the latest round of the store-owned `acc` (key and owner already checked by the caller) as an oracle price:
/// `price = answer` (positive, at most `i64::MAX`), `conf = 0`, `exponent = −decimals` (decimals ≤ 18),
/// `publish_time = timestamp`. `feed_id` must be `acc`'s own address. `max_age` bounds `now − timestamp` (a future
/// timestamp counts as fresh, as for Pyth). The header's flagged state is not checked: devnet feeds always carry it.
pub fn read_price(acc: &AccountInfo, feed_id: &[u8; 32], now: i64, max_age: i64) -> Result<OraclePrice> {
    require!(*feed_id == acc.key().to_bytes(), VenueError::TurboWrongFeedId);
    let data = acc.try_borrow_data()?;
    let feed = veiled_chainlink::parse(&data).map_err(map)?;
    require!(feed.decimals <= CHAINLINK_MAX_DECIMALS, VenueError::TurboBadPriceUpdate);
    let round = feed.latest_no_older_than(now, max_age).map_err(map)?;
    require!(round.answer > 0 && round.answer <= i64::MAX as i128, VenueError::TurboBadPrice);
    Ok(OraclePrice {
        price: round.answer as i64,
        conf: 0,
        exponent: -(feed.decimals as i32),
        publish_time: round.timestamp as i64,
    })
}
