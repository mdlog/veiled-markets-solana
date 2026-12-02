//! Every test of NEAR `math.rs` (its `#[cfg(test)] mod tests`), ported verbatim: the same inputs,
//! the same expected numbers, and the panic cases turned into the matching `Err`.
//!
//! The comments are NEAR's, so the hand-worked expectations stay comparable to the original.

use veiled_fpmm::*;

#[test]
fn buy_matches_leo_step_division() {
    // 2-outcome pool, 10_000 each, buy outcome 1 with a = 1000.
    // x = 10000 * 10000 / 11000 = 9090; shares = 10000 + 1000 - 9090 = 1910.
    let b = fpmm_buy([10_000, 10_000, 0, 0], 2, 1, 1000).unwrap();
    assert_eq!(b.shares_out, 1910);
    assert_eq!(b.reserves, [9090, 11_000, 0, 0]);
    // 3 outcomes: x = 9000*9000/10000 = 8100; x = 8100*9000/10000 = 7290; shares = 9000+1000-7290.
    let b = fpmm_buy([9000, 9000, 9000, 0], 3, 2, 1000).unwrap();
    assert_eq!(b.shares_out, 2710);
    assert_eq!(b.reserves, [10_000, 7290, 10_000, 0]);
}

#[test]
fn sell_inverts_buy_up_to_rounding() {
    let bought = fpmm_buy([10_000, 10_000, 0, 0], 2, 1, 1000).unwrap();
    // Releasing p = 990 from the pool needs fewer shares than were bought.
    let s = try_sell(bought.reserves, 2, 1, 990).unwrap();
    // x = 9090 * 11000 / 10010 = 9989 ; needed = 9989 − 9090 + 990 = 1889
    assert_eq!(s.shares_needed, 1889);
    assert!(s.shares_needed <= bought.shares_out);
    assert_eq!(s.reserves, [9989, 10_010, 0, 0]);
}

#[test]
fn add_liquidity_keeps_dust_in_active_reserves() {
    let l = add_liquidity([3333, 3333, 3334, 0], 3, 10_000, 1000).unwrap();
    assert_eq!(l.lp_shares, 1000);
    assert_eq!(l.reserves, [3333 + 333, 3333 + 333, 3334 + 334, 0]);
    assert_eq!(l.reserves[3], 0);
}

#[test]
fn a_buy_that_would_empty_a_reserve_is_refused() {
    // Four reserves of 2.5 tokens; 400 tokens on one outcome divides its reserve down to 0.
    assert_eq!(fpmm_buy([2_500_000; 4], 4, 4, 400_000_000), Err(FpmmError::PoolDepleted));
}

#[test]
fn a_sell_that_would_empty_a_reserve_is_refused() {
    // Releasing 3000 would take the third reserve from 3000 to 0.
    assert_eq!(try_sell([9000, 9000, 3000, 0], 3, 1, 3000), Err(FpmmError::PoolUnderflow));
}

#[test]
fn sell_max_tokens_finds_the_most_the_offered_shares_cover() {
    // Pool after the 1000 buy above. p = 1000: x = 9090 * 11000 / 10000 = 9999, needs 9999 - 9090 + 1000 = 1909.
    // p = 1001: x = 9090 * 11000 / 9999 = 10000, needs 1911.
    assert_eq!(
        sell_max_tokens([9090, 11_000, 0, 0], 2, 1, 1910, 990),
        Ok(MaxSell { tokens: 1000, shares_used: 1909, reserves: [9999, 10_000, 0, 0] })
    );
}

#[test]
fn sell_max_tokens_is_none_when_the_shares_do_not_cover_the_minimum() {
    // 990 needs 1889 shares (the test above this one's pool, see sell_inverts_buy_up_to_rounding).
    assert_eq!(sell_max_tokens([9090, 11_000, 0, 0], 2, 1, 1888, 990), Err(FpmmError::Slippage));
    assert_eq!(
        sell_max_tokens([9090, 11_000, 0, 0], 2, 1, 1889, 990),
        Ok(MaxSell { tokens: 990, shares_used: 1889, reserves: [9989, 10_010, 0, 0] })
    );
}

#[test]
fn sell_max_tokens_never_empties_another_reserve() {
    // Far more shares than the pool can absorb: the other reserve keeps 1.
    let s = sell_max_tokens([9090, 11_000, 0, 0], 2, 1, u64::MAX as u128, 1000).unwrap();
    assert_eq!((s.tokens, s.reserves[1]), (10_999, 1));
}

#[test]
fn a_sell_reduces_its_own_outcomes_collateral_first() {
    assert_eq!(collateral_after_sell([100, 50, 0, 0], 2, 1, 30), Ok([70, 50, 0, 0]));
}

#[test]
fn a_sell_above_its_outcomes_collateral_takes_the_rest_from_the_others_pro_rata() {
    assert_eq!(collateral_after_sell([10, 90, 0, 0], 2, 1, 50), Ok([0, 50, 0, 0]));
    assert_eq!(collateral_after_sell([10, 60, 30, 0], 3, 1, 40), Ok([0, 40, 20, 0]));
    // 7 over (5, 5, 5): 2 each by floor, the remaining 1 from the first of them.
    assert_eq!(collateral_after_sell([0, 5, 5, 5], 4, 1, 7), Ok([0, 2, 3, 3]));
}

#[test]
fn a_sell_larger_than_all_collateral_leaves_none() {
    assert_eq!(collateral_after_sell([3, 4, 0, 0], 2, 1, 10), Ok([0, 0, 0, 0]));
}

#[test]
fn ties_go_to_the_lower_outcome() {
    assert_eq!(vote_winner([20, 20, 0, 0], 2), 1);
    assert_eq!(vote_winner([10, 30, 30, 0], 3), 2);
    assert_eq!(fee(1_000_000, 50), Ok(5000));
}
