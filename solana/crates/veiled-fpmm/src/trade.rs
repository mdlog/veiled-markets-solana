//! Whole trades: the pool math plus the fee split, as `act_buy` / `act_sell` (NEAR
//! `markets.rs:1148` and `:1197`) combine them. The market's state writes stay in the program; this
//! is everything about a trade that is arithmetic.

use crate::error::FpmmError;
use crate::fees::{buy_fee_split, sell_fee_split, Fees};
use crate::fpmm::{fpmm_buy, sell_max_tokens, Buy, MaxSell, Reserves};

/// A buy, priced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BuyOutcome {
    /// Outcome tokens minted.
    pub shares_out: u128,
    /// The pool afterwards.
    pub reserves: Reserves,
    /// Fees taken off `amount_in`, and the collateral that entered the pool.
    pub fees: Fees,
}

/// A sell, priced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SellOutcome {
    /// The pool's side of the sell (collateral released, shares burned, reserves after).
    pub sell: MaxSell,
    /// Fees off the released collateral, and what the seller is paid.
    pub fees: Fees,
}

/// A buy of `outcome` with `amount_in` collateral (NEAR `act_buy`): fees off the top, then
/// [`fpmm_buy`] with what is left.
pub fn buy(
    r: Reserves,
    n: u8,
    outcome: u8,
    amount_in: u128,
    protocol_bps: u128,
    creator_bps: u128,
) -> Result<BuyOutcome, FpmmError> {
    let fees = buy_fee_split(amount_in, protocol_bps, creator_bps)?;
    let Buy { shares_out, reserves } = fpmm_buy(r, n, outcome, fees.net)?;
    Ok(BuyOutcome { shares_out, reserves, fees })
}

/// A sell of `shares` of `outcome` for at least `min_tokens` (NEAR `act_sell`): [`sell_max_tokens`]
/// then all three fees off the released collateral.
pub fn sell(
    r: Reserves,
    n: u8,
    outcome: u8,
    shares: u128,
    min_tokens: u128,
    protocol_bps: u128,
    creator_bps: u128,
    lp_bps: u128,
) -> Result<SellOutcome, FpmmError> {
    let sell = sell_max_tokens(r, n, outcome, shares, min_tokens)?;
    if sell.shares_used == 0 {
        return Err(FpmmError::Slippage);
    }
    let fees = sell_fee_split(sell.tokens, protocol_bps, creator_bps, lp_bps)?;
    Ok(SellOutcome { sell, fees })
}
