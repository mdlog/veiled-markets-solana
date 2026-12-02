//! Veiled's FPMM (Gnosis-style fixed-product) market-maker math, ported from the NEAR contract
//! (`near/contract/contracts/veiled/src/math.rs`) for use inside the Solana program.
//!
//! The port is integer-for-integer with NEAR: `u128` throughout, floor division, and the same order
//! of operations, so the last digit of every result matches. What changes is the failure mode:
//! NEAR panics (or `unwrap`s to a panic), this crate returns [`Result`] with an [`FpmmError`].
//!
//! - `no_std`, no allocation, no floating point, no dependencies: only `core`.
//! - Reserves are always a `[u128; 4]` with `n` active outcomes (2..=4); inactive slots are 0, as in
//!   the NEAR contract.
//! - Every multiplication, addition and subtraction is checked; an overflow that would have
//!   panicked on NEAR is [`FpmmError::Overflow`].
//!
//! See `README.md` for the API, the rounding rules and the per-call operation counts.

#![no_std]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod error;
mod fees;
mod fpmm;
mod governance;
mod ledger;
mod trade;

pub use error::FpmmError;
pub use fees::{
    buy_fee_split, fee, sell_fee_split, Fees, FEE_DENOMINATOR, MAX_TOTAL_FEE_BPS,
};
pub use fpmm::{
    add_liquidity, fpmm_buy, prices_bps, remove_liquidity, sell_max_tokens, try_sell,
    AddedLiquidity, Buy, MaxSell, Reserves, Sell, MAX_BISECTION_STEPS, MAX_OUTCOMES,
};
pub use governance::vote_winner;
pub use ledger::{
    collateral_after_sell, lp_pool_cancelled, lp_pool_resolved, lp_tokens_out, refund_legacy,
    refund_pro_rata,
};
pub use trade::{buy, sell, BuyOutcome, SellOutcome};
