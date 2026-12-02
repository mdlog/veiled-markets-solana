//! The market-level numbers of NEAR `behaviour_tests.rs` that go through the math, ported with the
//! same inputs (micro units) and the same hand-worked expectations. Each test names its origin.
//!
//! The NEAR tests drive the whole contract through `act_market`; here the same trade is composed
//! from the crate (fees -> pool -> ledger), which is exactly the arithmetic part of those calls.

use veiled_fpmm::*;

const PROT: u128 = 50; // 0.5 %
const CREAT: u128 = 50; // 0.5 %
const LP: u128 = 100; // 1 %

const NEAR: u128 = 1_000_000;

/// `cancelled_market_refunds_each_outcome_what_its_buyers_paid`: 20 NEAR then 1 NEAR into a 10 NEAR,
/// 2-outcome market, then a refund by the per-outcome ledger.
#[test]
fn cancelled_market_refunds_each_outcome_what_its_buyers_paid() {
    let r = [5 * NEAR, 5 * NEAR, 0, 0];
    let b1 = buy(r, 2, 1, 20 * NEAR, PROT, CREAT).unwrap();
    let mut oc = [0u128; 4];
    oc[0] += b1.fees.net;
    let b2 = buy(b1.reserves, 2, 2, NEAR, PROT, CREAT).unwrap();
    oc[1] += b2.fees.net;
    assert!(b2.shares_out > 10 * NEAR, "outcome 2 was cheap: 1 NEAR bought {} shares", b2.shares_out);

    // Refund: each outcome gets back what its buyers paid.
    assert_eq!(refund_pro_rata(b1.shares_out, oc[0], b1.shares_out), Ok(19_800_000));
    assert_eq!(refund_pro_rata(b2.shares_out, oc[1], b2.shares_out), Ok(990_000));
}

/// `a_market_from_before_the_per_outcome_ledger_refunds_by_share_count`: same two buys, refunded
/// pro rata to all trader collateral instead.
#[test]
fn a_market_from_before_the_per_outcome_ledger_refunds_by_share_count() {
    let r = [5 * NEAR, 5 * NEAR, 0, 0];
    let b1 = buy(r, 2, 1, 20 * NEAR, PROT, CREAT).unwrap();
    let b2 = buy(b1.reserves, 2, 2, NEAR, PROT, CREAT).unwrap();
    assert_eq!((b1.shares_out, b2.shares_out), (23_791_936, 13_277_895));
    let trader_collateral = b1.fees.net + b2.fees.net;
    let outstanding = b1.shares_out + b2.shares_out;
    // 23_791_936 * 20_790_000 / 37_069_831 = 13_343_312 (floor): the old pro-rata rule.
    assert_eq!(refund_legacy(b1.shares_out, trader_collateral, outstanding), Ok(13_343_312));
}

/// `a_sell_pays_for_every_share_offered`: a 200_000 market (reserves 100_000 / 100_000), a 10_000
/// buy, then offering all the shares back with a 9_000 floor.
#[test]
fn a_sell_pays_for_every_share_offered() {
    let r = [100_000, 100_000, 0, 0];
    // Buy 10_000: fees 50 + 50, 9900 into the pool. x = 100000 * 100000 / 109900 = 90991,
    // shares = 100000 + 9900 - 90991.
    let b = buy(r, 2, 1, 10_000, PROT, CREAT).unwrap();
    assert_eq!(b.shares_out, 18_909);
    // Offer all 18_909 shares, asking for at least 9000. The pool [90991, 109900] can release
    //   p = 9900: x = 90991 * 109900 / 100000 = 99999,  shares needed 99999 - 90991 + 9900 = 18908   (fits)
    //   p = 9901: x = 90991 * 109900 /  99999 = 100000, shares needed 100000 - 90991 + 9901 = 18910  (does not)
    // so 9900 leaves the pool; fees 49 + 49 + 99, the seller gets 9703 (asking for 9000 used to pay 8820).
    let s = sell(b.reserves, 2, 1, b.shares_out, 9000, PROT, CREAT, LP).unwrap();
    assert_eq!(s.sell.tokens, 9900);
    assert_eq!((s.fees.protocol, s.fees.creator, s.fees.lp), (49, 49, 99));
    assert_eq!(s.fees.net, 9703);
    assert_eq!((s.sell.reserves[0], s.sell.reserves[1]), (99_999, 100_000));
}

/// `a_sell_fails_when_the_shares_do_not_cover_the_minimum_asked`: 9901 would need 18_910 shares.
#[test]
fn a_sell_fails_when_the_shares_do_not_cover_the_minimum_asked() {
    let b = buy([100_000, 100_000, 0, 0], 2, 1, 10_000, PROT, CREAT).unwrap();
    assert_eq!(sell(b.reserves, 2, 1, b.shares_out, 9901, PROT, CREAT, LP), Err(FpmmError::Slippage));
}

/// `a_market_nobody_voted_on_refunds_once_its_resolution_deadline_passes`: 20 NEAR bought, no vote,
/// cancelled, refunded from the ledger.
#[test]
fn a_market_nobody_voted_on_refunds_once_its_resolution_deadline_passes() {
    let b = buy([5 * NEAR, 5 * NEAR, 0, 0], 2, 1, 20 * NEAR, PROT, CREAT).unwrap();
    // 20 NEAR less 0.5% protocol and 0.5% creator fee went into the pool for these shares
    assert_eq!(refund_pro_rata(b.shares_out, b.fees.net, b.shares_out), Ok(19_800_000));
}

/// `refunds_and_the_lp_exit_together_never_exceed_what_a_cancelled_market_holds`, in its arithmetic:
/// the LP pool on a cancelled market is what the market holds after the traders' collateral, and the
/// refunds plus the LP exit add up to it exactly.
#[test]
fn refunds_and_the_lp_exit_together_never_exceed_what_a_cancelled_market_holds() {
    let id_market_credits = 10 * NEAR + 5 * NEAR - 25_000 + NEAR - 5_000;
    let trader_collateral = 5 * NEAR - 25_000 + NEAR - 5_000;
    let pool = lp_pool_cancelled(id_market_credits, trader_collateral);
    assert_eq!(pool, 10 * NEAR);
    assert_eq!(lp_tokens_out(10 * NEAR, 10 * NEAR, pool), Ok(10 * NEAR));
    // Nothing for traders is left over after both.
    assert_eq!(id_market_credits - pool - trader_collateral, 0);
}

/// A resolved market's LP pool sets aside the winners' shares and the creator fees.
#[test]
fn a_resolved_markets_lp_pool_sets_aside_winners_and_creator_fees() {
    let credits = 100 * NEAR;
    let winners = 30 * NEAR;
    let creator = NEAR;
    assert_eq!(lp_pool_resolved(credits, winners, creator, false), 69 * NEAR);
    assert_eq!(lp_pool_resolved(credits, winners, creator, true), 70 * NEAR);
    // Never negative.
    assert_eq!(lp_pool_resolved(10, 10, 10, false), 0);
}
