//! Fees: one helper and the split every trade pays.
//!
//! The defaults the NEAR contract ships with (`Config` in `lib.rs`, as the behaviour tests set them)
//! are protocol 0.5 %, creator 0.5 % and LP 1 %; buys pay protocol + creator, sells pay all three.

use crate::error::FpmmError;

/// Basis-point denominator: fees are `amount * bps / FEE_DENOMINATOR`, floored.
pub const FEE_DENOMINATOR: u128 = 10_000;

/// Protocol + creator + LP fee may not exceed 10 % of a trade (NEAR `MAX_TOTAL_FEE_BPS`).
pub const MAX_TOTAL_FEE_BPS: u128 = 1000;

/// `fee` (NEAR `math.rs:7`): `amount * bps / 10_000`, floored.
pub fn fee(amount: u128, bps: u128) -> Result<u128, FpmmError> {
    amount.checked_mul(bps).ok_or(FpmmError::Overflow).map(|v| v / FEE_DENOMINATOR)
}

/// A trade's fees, and what is left of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fees {
    /// Protocol fee (to the treasury).
    pub protocol: u128,
    /// Creator fee (set aside for the market's creator).
    pub creator: u128,
    /// LP fee (stays in the pool; 0 on a buy).
    pub lp: u128,
    /// The amount after fees: what enters the pool on a buy, what the seller is paid on a sell.
    pub net: u128,
}

/// The fees on a buy (NEAR `markets.rs:1162`): protocol and creator only, so the whole LP share of
/// the spread stays in the pool as a buy moves the price.
pub fn buy_fee_split(amount_in: u128, protocol_bps: u128, creator_bps: u128) -> Result<Fees, FpmmError> {
    check_bps(protocol_bps, creator_bps, 0)?;
    let protocol = fee(amount_in, protocol_bps)?;
    let creator = fee(amount_in, creator_bps)?;
    let net = amount_in
        .checked_sub(protocol)
        .and_then(|v| v.checked_sub(creator))
        .ok_or(FpmmError::Overflow)?;
    Ok(Fees { protocol, creator, lp: 0, net })
}

/// The fees on a sell (NEAR `markets.rs:1218`): all three, off the collateral the pool releases.
pub fn sell_fee_split(amount_out: u128, protocol_bps: u128, creator_bps: u128, lp_bps: u128) -> Result<Fees, FpmmError> {
    check_bps(protocol_bps, creator_bps, lp_bps)?;
    let protocol = fee(amount_out, protocol_bps)?;
    let creator = fee(amount_out, creator_bps)?;
    let lp = fee(amount_out, lp_bps)?;
    let net = amount_out
        .checked_sub(protocol)
        .and_then(|v| v.checked_sub(creator))
        .and_then(|v| v.checked_sub(lp))
        .ok_or(FpmmError::Overflow)?;
    Ok(Fees { protocol, creator, lp, net })
}

/// NEAR enforces the 10 % bound on the sum when the owner sets a fee; each one is at most that.
fn check_bps(a: u128, b: u128, c: u128) -> Result<(), FpmmError> {
    let total = a.checked_add(b).and_then(|v| v.checked_add(c)).ok_or(FpmmError::Overflow)?;
    if total > MAX_TOTAL_FEE_BPS {
        return Err(FpmmError::FeeTooHigh);
    }
    Ok(())
}
