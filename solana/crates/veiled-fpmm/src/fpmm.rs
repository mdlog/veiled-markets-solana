//! The pool itself: buy, sell (exact collateral, and the most a share note can take), liquidity, prices.
//!
//! Every function here mirrors one in NEAR `math.rs` line for line; the doc comment on each names
//! the NEAR item and what it does.

use crate::error::FpmmError;
use crate::fees::FEE_DENOMINATOR;

/// The most outcomes a market can have (NEAR: four reserves).
pub const MAX_OUTCOMES: u8 = 4;

/// Hard bound on the bisection in [`sell_max_tokens`]: `ceil(log2(cap - min_tokens + 1))` for any
/// `u128` cap is at most 128, so the loop always stops well inside this.
pub const MAX_BISECTION_STEPS: u32 = 128;

/// Four reserves, one per outcome. Slots `>= n` are inactive and stay 0, as on NEAR.
pub type Reserves = [u128; 4];

/// What a buy returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Buy {
    /// Outcome tokens minted to the buyer.
    pub shares_out: u128,
    /// The pool's reserves afterwards.
    pub reserves: Reserves,
}

/// What [`try_sell`] returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sell {
    /// Shares the pool burns for the collateral it releases.
    pub shares_needed: u128,
    /// The pool's reserves afterwards.
    pub reserves: Reserves,
}

/// What [`sell_max_tokens`] returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaxSell {
    /// Collateral the pool releases (the largest amount the offered shares cover).
    pub tokens: u128,
    /// Shares the pool burns for it (never more than were offered).
    pub shares_used: u128,
    /// The pool's reserves afterwards.
    pub reserves: Reserves,
}

/// What [`add_liquidity`] returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AddedLiquidity {
    /// LP shares minted.
    pub lp_shares: u128,
    /// The pool's reserves afterwards.
    pub reserves: Reserves,
}

/// Checks `n` active outcomes and a 1-based `outcome` within them, returning the reserve index.
fn outcome_index(n: u8, outcome: u8) -> Result<usize, FpmmError> {
    if n < 2 || n > MAX_OUTCOMES || outcome < 1 || outcome > n {
        return Err(FpmmError::BadOutcome);
    }
    Ok((outcome - 1) as usize)
}

/// `fpmm_buy` (NEAR `math.rs:13`, Leo `buy_shares_priv_fin`): outcome tokens out for `a`
/// collateral after fees. Inactive reserves (`k >= n`) are forced to 0.
///
/// `x = r_i * prod_{k != i, k < n} r_k / (r_k + a)`, each factor divided in turn (floor), and
/// `shares_out = r_i + a - x`.
pub fn fpmm_buy(r: Reserves, n: u8, outcome: u8, a: u128) -> Result<Buy, FpmmError> {
    let i = outcome_index(n, outcome)?;
    let mut x = r[i];
    for k in 0..MAX_OUTCOMES as usize {
        if k != i && (k as u8) < n {
            let denom = r[k].checked_add(a).ok_or(FpmmError::Overflow)?;
            x = x.checked_mul(r[k]).ok_or(FpmmError::Overflow)? / denom;
        }
    }
    // A reserve of 0 would price every other outcome at nothing: the pool keeps at least one unit
    // of each.
    if x == 0 {
        return Err(FpmmError::PoolDepleted);
    }
    let shares_out = r[i].checked_add(a).ok_or(FpmmError::Overflow)? - x;
    let mut out = [0u128; 4];
    for k in 0..(n as usize) {
        out[k] = if k == i { x } else { r[k].checked_add(a).ok_or(FpmmError::Overflow)? };
    }
    Ok(Buy { shares_out, reserves: out })
}

/// `try_sell` (NEAR `math.rs:35`, Leo `sell_shares_finalize`): burns shares of `outcome` for `p`
/// collateral leaving the pool.
///
/// Every other reserve must keep at least one unit (`r_k > p`), and
/// `x = r_i * prod_{k != i, k < n} r_k / (r_k - p)`; `shares_needed = x - r_i + p`.
pub fn try_sell(r: Reserves, n: u8, outcome: u8, p: u128) -> Result<Sell, FpmmError> {
    let i = outcome_index(n, outcome)?;
    let mut x = r[i];
    let mut out = [0u128; 4];
    for k in 0..(n as usize) {
        if k != i {
            if r[k] <= p {
                return Err(FpmmError::PoolUnderflow);
            }
            x = x.checked_mul(r[k]).ok_or(FpmmError::Overflow)? / (r[k] - p);
            out[k] = r[k] - p;
        }
    }
    // Same underflow NEAR checks: `x - r_i` (x only grows, so this cannot be negative) plus p.
    let shares_needed = (x - r[i]).checked_add(p).ok_or(FpmmError::Overflow)?;
    out[i] = x;
    Ok(Sell { shares_needed, reserves: out })
}

/// `sell_max_tokens` (NEAR `math.rs:61`): the most collateral `shares` of `outcome` take out of the
/// pool, never less than `min_tokens`.
///
/// The shares a release needs grow with the collateral released, so the largest feasible amount is
/// found by bisection over `[min_tokens, cap]`, `cap = min_{k != i} r_k - 1` (the largest release
/// that leaves every other reserve at least one unit). At most [`MAX_BISECTION_STEPS`] probes,
/// each one a [`try_sell`].
pub fn sell_max_tokens(
    r: Reserves,
    n: u8,
    outcome: u8,
    shares: u128,
    min_tokens: u128,
) -> Result<MaxSell, FpmmError> {
    let i = outcome_index(n, outcome)?;
    // `min()?` in NEAR: an empty range (impossible for n >= 2) and `checked_sub(1)?` on a 0 reserve.
    let mut cap = u128::MAX;
    for k in 0..(n as usize) {
        if k != i {
            cap = cap.min(r[k]);
        }
    }
    if cap == 0 {
        return Err(FpmmError::PoolUnderflow);
    }
    let cap = cap - 1;
    // A release whose products overflow u128 is one the pool cannot compute, let alone pay (NEAR
    // would panic there): for the search it is simply not affordable, like one above `shares`.
    let fits = |p: u128| -> Result<Sell, FpmmError> {
        let s = try_sell(r, n, outcome, p).map_err(|_| FpmmError::Slippage)?;
        if s.shares_needed <= shares {
            Ok(s)
        } else {
            Err(FpmmError::Slippage)
        }
    };
    if min_tokens > cap {
        return Err(FpmmError::Slippage);
    }
    fits(min_tokens)?;
    let (mut lo, mut hi) = (min_tokens, cap);
    let mut steps = 0u32;
    while lo < hi {
        if steps >= MAX_BISECTION_STEPS {
            return Err(FpmmError::Overflow);
        }
        steps += 1;
        // NEAR: lo + (hi - lo + 1) / 2, rounded up so the range always shrinks.
        let mid = lo + (hi - lo).div_ceil(2);
        if fits(mid).is_ok() {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    let s = fits(lo)?;
    Ok(MaxSell { tokens: lo, shares_used: s.shares_needed, reserves: s.reserves })
}

/// `add_liquidity` (NEAR `math.rs:119`, Leo `add_liq_finalize`): LP shares for `amount` collateral,
/// and the reserves after it.
///
/// `lp = amount * total_lp_shares / total` with `total` the sum of the active reserves; outcome
/// `k < n-1` gets `amount * r_k / total` and the last outcome takes the remainder, so rounding
/// dust stays in an active reserve (NEAR fixed the Leo version, which leaked it into reserve 4).
pub fn add_liquidity(
    r: Reserves,
    n: u8,
    total_lp_shares: u128,
    amount: u128,
) -> Result<AddedLiquidity, FpmmError> {
    if n < 2 || n > MAX_OUTCOMES {
        return Err(FpmmError::BadOutcome);
    }
    // NEAR sums all four slots; inactive ones are 0 by construction.
    let mut total = 0u128;
    for k in r {
        total = total.checked_add(k).ok_or(FpmmError::Overflow)?;
    }
    if total == 0 {
        return Err(FpmmError::EmptyPool);
    }
    let lp_shares = amount.checked_mul(total_lp_shares).ok_or(FpmmError::Overflow)? / total;
    let mut out = r;
    let mut added = 0u128;
    let last = (n - 1) as usize;
    for k in 0..last {
        let add = amount.checked_mul(r[k]).ok_or(FpmmError::Overflow)? / total;
        out[k] = out[k].checked_add(add).ok_or(FpmmError::Overflow)?;
        added = added.checked_add(add).ok_or(FpmmError::Overflow)?;
    }
    out[last] = out[last]
        .checked_add(amount.checked_sub(added).ok_or(FpmmError::Overflow)?)
        .ok_or(FpmmError::Overflow)?;
    Ok(AddedLiquidity { lp_shares, reserves: out })
}

/// NEAR has no pool-side remove-liquidity function: `act_withdraw_lp` (NEAR `markets.rs:1325`) computes
/// the payout itself from the market's accounting. This is that formula, as the frontend
/// (`frontend/src/lib/near/lp-math.ts`) also computes it: `lp * pool / total_lp_shares` (floor).
///
/// `pool` is the collateral LPs share: on a resolved market `market_credits` less the winners'
/// unredeemed shares and unclaimed creator fees (see [`crate::lp_pool_resolved`]), on a cancelled one
/// `market_credits` less the traders' collateral (see [`crate::lp_pool_cancelled`]).
pub fn remove_liquidity(lp_shares: u128, total_lp_shares: u128, pool: u128) -> Result<u128, FpmmError> {
    if total_lp_shares == 0 {
        return Err(FpmmError::EmptyPool);
    }
    lp_shares.checked_mul(pool).ok_or(FpmmError::Overflow).map(|v| v / total_lp_shares)
}

/// `prices_bps` (NEAR `math.rs:147`): outcome prices as the frontend computes them,
/// `p_i ∝ prod_{k != i} r_k`, in basis points of [`FEE_DENOMINATOR`].
///
/// Faithfully including NEAR's rounding of each reserve: a factor is `r_k.max(1) / 1000 + 1`, and
/// the accumulator saturates rather than overflowing. Writes `n` entries into the front of `out`
/// and returns that slice; no allocation.
pub fn prices_bps(r: Reserves, n: u8, out: &mut [u128; 4]) -> Result<&[u128], FpmmError> {
    if n < 2 || n > MAX_OUTCOMES {
        return Err(FpmmError::BadOutcome);
    }
    let n = n as usize;
    let mut weights = [0u128; 4];
    for i in 0..n {
        let mut acc = 1u128;
        for k in 0..n {
            if k != i {
                acc = acc.saturating_mul(r[k].max(1) / 1000 + 1);
            }
        }
        weights[i] = acc;
    }
    // NEAR sums with plain `+` and multiplies with plain `*` here (only the weight loop
    // saturates), so an overflow is a panic there and FpmmError::Overflow here.
    let mut total = 0u128;
    for w in weights.iter().take(n) {
        total = total.checked_add(*w).ok_or(FpmmError::Overflow)?;
    }
    for i in 0..n {
        out[i] = weights[i].checked_mul(FEE_DENOMINATOR).ok_or(FpmmError::Overflow)? / total.max(1);
    }
    Ok(&out[..n])
}
