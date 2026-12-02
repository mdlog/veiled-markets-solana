//! The per-outcome collateral ledger and the LP pools: what a cancelled market refunds, and what LPs
//! can take out.

use crate::error::FpmmError;
use crate::fpmm::{remove_liquidity, MAX_OUTCOMES};

/// `collateral_after_sell` (NEAR `math.rs:85`): the per-outcome collateral ledger after `p` leaves
/// the pool for shares of `outcome`.
///
/// The outcome's own collateral goes first; anything beyond it (the seller's gain) comes from the
/// other outcomes in proportion to theirs, so the ledger keeps adding up to the traders'
/// collateral. Flooring leaves less than one unit per outcome behind, and that remainder comes off
/// the first of them that still has any.
pub fn collateral_after_sell(oc: [u128; 4], n: u8, outcome: u8, p: u128) -> Result<[u128; 4], FpmmError> {
    if n < 2 || n > MAX_OUTCOMES || outcome < 1 || outcome > n {
        return Err(FpmmError::BadOutcome);
    }
    let i = (outcome - 1) as usize;
    let n = n as usize;
    let mut oc = oc;
    let own = p.min(oc[i]);
    oc[i] -= own;
    let mut rest = p - own;
    if rest == 0 {
        return Ok(oc);
    }
    let mut others = 0u128;
    for k in (0..n).filter(|&k| k != i) {
        others = others.checked_add(oc[k]).ok_or(FpmmError::Overflow)?;
    }
    if rest >= others {
        for k in (0..n).filter(|&k| k != i) {
            oc[k] = 0;
        }
        return Ok(oc);
    }
    let before = oc;
    for k in (0..n).filter(|&k| k != i) {
        let take = rest.checked_mul(before[k]).ok_or(FpmmError::Overflow)? / others;
        oc[k] -= take;
    }
    let mut taken = 0u128;
    for k in (0..n).filter(|&k| k != i) {
        taken = taken.checked_add(before[k] - oc[k]).ok_or(FpmmError::Overflow)?;
    }
    rest -= taken;
    // What flooring left over (less than one unit per outcome) comes from the first outcomes that
    // have any.
    for k in (0..n).filter(|&k| k != i) {
        let take = rest.min(oc[k]);
        oc[k] -= take;
        rest -= take;
    }
    Ok(oc)
}

/// The collateral LPs share on a resolved market (NEAR `markets.rs:1333`, `act_withdraw_lp`): market
/// credits less the winning outcome's unredeemed shares and the creator fees nobody claimed.
pub fn lp_pool_resolved(market_credits: u128, winning_shares: u128, creator_fees: u128, creator_fees_claimed: bool) -> u128 {
    let reserved = winning_shares.saturating_add(if creator_fees_claimed { 0 } else { creator_fees });
    market_credits.saturating_sub(reserved)
}

/// The collateral LPs share on a cancelled market (NEAR `markets.rs:1342`): market credits less what
/// the traders are still owed.
pub fn lp_pool_cancelled(market_credits: u128, trader_collateral: u128) -> u128 {
    market_credits.saturating_sub(trader_collateral)
}

/// What an LP note pays out (see [`crate::remove_liquidity`]).
pub fn lp_tokens_out(lp_shares: u128, total_lp_shares: u128, pool: u128) -> Result<u128, FpmmError> {
    remove_liquidity(lp_shares, total_lp_shares, pool)
}

/// A cancelled market's refund for `q` shares of one outcome, by the per-outcome ledger
/// (NEAR `markets.rs:1299`, `act_refund`): `q * oc[o] / outcome_shares[o]`.
pub fn refund_pro_rata(q: u128, collateral: u128, outcome_shares: u128) -> Result<u128, FpmmError> {
    if outcome_shares == 0 || q > outcome_shares {
        return Err(FpmmError::Slippage);
    }
    q.checked_mul(collateral).ok_or(FpmmError::Overflow).map(|v| v / outcome_shares)
}

/// A cancelled market's refund for a market with no ledger (NEAR `markets.rs:1312`): `q` shares get
/// their pro-rata part of all trader collateral.
pub fn refund_legacy(q: u128, trader_collateral: u128, outstanding_shares: u128) -> Result<u128, FpmmError> {
    if outstanding_shares == 0 || q > outstanding_shares {
        return Err(FpmmError::Slippage);
    }
    q.checked_mul(trader_collateral).ok_or(FpmmError::Overflow).map(|v| v / outstanding_shares)
}
