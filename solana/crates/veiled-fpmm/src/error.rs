//! The one error type: every failure NEAR expressed as a panic string is a variant here.

/// Why an FPMM operation could not be computed.
///
/// Each variant names the NEAR panic it replaces, so a caller can map it back to the same message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum FpmmError {
    /// `outcome` was not in `1..=n`, or `n` was not in `2..=4` (`ERR_OUTCOME`, `ERR_OUTCOMES`).
    BadOutcome,
    /// A reserve would have reached zero: a buy priced every other outcome at nothing
    /// (NEAR `ERR_POOL_DEPLETED`).
    PoolDepleted,
    /// The pool cannot release the collateral asked of it: a reserve would be emptied
    /// (NEAR `ERR_POOL_UNDERFLOW`, or `None` from `try_sell`).
    PoolUnderflow,
    /// Every reserve is zero, so liquidity cannot be priced (NEAR `ERR_EMPTY_POOL`).
    EmptyPool,
    /// The shares offered do not cover the minimum the seller asked for
    /// (NEAR `ERR_SLIPPAGE` from `act_sell`).
    Slippage,
    /// The arithmetic left `u128`: NEAR would have panicked on an overflow (its release profile
    /// keeps `overflow-checks = true`).
    Overflow,
    /// A fee in basis points was above [`crate::MAX_TOTAL_FEE_BPS`]
    /// (NEAR `ERR_FEES`, which bounds the sum rather than each fee).
    FeeTooHigh,
}
