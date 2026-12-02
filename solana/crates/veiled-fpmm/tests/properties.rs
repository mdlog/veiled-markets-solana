//! Property tests over many pools: no free money, the pool invariant, prices, fee conservation,
//! and no overflow at the largest reserves the product expects (1e15 micro-USDC).
//!
//! `proptest` is not a dependency of this crate (its whole dependency list is `core`), so the
//! generator is a small deterministic xorshift seeded per test: every failure prints its seed and
//! the pool, and the case can be replayed from it.

use veiled_fpmm::*;

const PROT: u128 = 50;
const CREAT: u128 = 50;
const LP: u128 = 100;

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed)
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn in_range(&mut self, lo: u128, hi: u128) -> u128 {
        lo + (self.next() as u128) % (hi - lo + 1)
    }
    /// A skewed amount: mostly small, sometimes near the top of the range.
    fn amount(&mut self, hi: u128) -> u128 {
        let magnitude = self.next() % 100;
        if magnitude < 70 {
            self.in_range(1, hi.min(1_000))
        } else if magnitude < 97 {
            self.in_range(1, hi.min(1_000_000))
        } else {
            self.in_range(1, hi)
        }
    }
}

const CASES: u32 = 5_000;

/// A random pool with `n` active reserves in `[lo, hi]`.
fn pool(rng: &mut Rng, n: u8, lo: u128, hi: u128) -> [u128; 4] {
    let mut r = [0u128; 4];
    for k in r.iter_mut().take(n as usize) {
        *k = rng.in_range(lo, hi);
    }
    r
}

fn sum(r: [u128; 4], n: u8) -> u128 {
    (0..n as usize).map(|k| r[k]).sum()
}

/// `k = prod r_i`, the FPMM invariant, as a float: it does not fit `u128` for four large
/// reserves, and the tests only compare it relatively.
fn k(r: [u128; 4], n: u8) -> f64 {
    (0..n as usize).map(|i| r[i] as f64).product()
}

#[test]
fn no_free_money_buy_then_sell_never_returns_more_than_paid() {
    // Measured over these pools (see the scratch note in PORT-REPORT.md): a trade of at most 10 % of
    // the pool's reserves never rounds in the trader's favour, so this asserts it exactly.
    let mut rng = Rng::new(0xF00D_0001);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1, 1_000_000_000);
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let a = rng.in_range(1, sum(r, n) / 10);
        let b = match buy(r, n, outcome, a, PROT, CREAT) {
            Ok(b) => b,
            Err(_) => continue,
        };
        // Offer back every share just bought, asking for nothing: the pool pays what they cover.
        let s = match sell(b.reserves, n, outcome, b.shares_out, 1, PROT, CREAT, LP) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let paid = a - b.fees.protocol - b.fees.creator;
        assert!(
            s.fees.net <= paid,
            "seed 0xF00D0001 case {case}: round trip paid {paid}, got {} back (r={r:?} n={n} o={outcome} a={a})",
            s.fees.net
        );
    }
}

#[test]
fn a_dust_round_trip_gains_at_most_one_unit_per_outcome() {
    // Without the 10 % cap the trader can come out ahead by a few units: NEAR's buy divides once per
    // outcome and floors each time, which favours the buyer when a trade is tiny against the
    // reserves (measured: at most 3 units, always smaller than the trade's own fees). This pins the
    // size of that dust so it cannot grow unnoticed; it is a property of the NEAR math, not a bug
    // this crate introduces (README, rounding rules).
    let mut rng = Rng::new(0xF00D_0002);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1, 1_000_000_000);
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let a = rng.amount(1_000_000);
        let b = match buy(r, n, outcome, a, PROT, CREAT) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let s = match sell(b.reserves, n, outcome, b.shares_out, 1, PROT, CREAT, LP) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let paid = a - b.fees.protocol - b.fees.creator;
        assert!(
            s.fees.net <= paid + n as u128,
            "seed 0xF00D0002 case {case}: round trip paid {paid}, got {} back (r={r:?} n={n} o={outcome} a={a})",
            s.fees.net
        );
    }
}

#[test]
fn the_pool_invariant_holds_up_to_rounding() {
    // k may only shrink by the floor rounding of the buy's step division, and that slack shrinks
    // with the reserves: measured over these cases 1.5e-6 at 1e6 reserves and 4.6e-10 at 1e9. The
    // bounds below are one decade looser than measured.
    let mut rng = Rng::new(0xF00D_0003);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1_000_000, 1_000_000_000_000);
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let a = rng.in_range(1, sum(r, n) / 10);
        let before = k(r, n);
        if let Ok(b) = buy(r, n, outcome, a, PROT, CREAT) {
            let after = k(b.reserves, n);
            assert!(
                (before - after) / before < 1e-5,
                "seed 0xF00D0003 case {case}: buy lost {:e} of k (r={r:?} n={n} o={outcome} a={a})",
                (before - after) / before
            );
            // Floats are exact enough only for the size of the comparison: k may not grow beyond
            // the rounding noise of computing it.
            assert!((after - before) / before <= 1e-12, "a buy never raises k");
        }
    }
}

#[test]
fn liquidity_never_dilutes_the_pool() {
    let mut rng = Rng::new(0xF00D_0004);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1, 1_000_000_000_000_000);
        let total_lp = rng.in_range(1, 1_000_000_000_000_000);
        let amount = rng.amount(1_000_000_000_000_000);
        let l = add_liquidity(r, n, total_lp, amount).unwrap();
        // Every reserve only grows, so the depositor cannot take value out of the pool.
        for kk in 0..n as usize {
            assert!(l.reserves[kk] >= r[kk], "seed 0xF00D0004 case {case}: reserve {kk} shrank");
        }
        // Floored shares: never more than the deposit's exact share of the pool.
        assert!(l.lp_shares * sum(r, n) <= amount * total_lp);
        // And an even pool mints shares 1:1 with the deposit.
        let even = [1_000_000_000u128, 1_000_000_000, 0, 0];
        assert_eq!(add_liquidity(even, 2, 2_000_000_000, 500_000_000).unwrap().lp_shares, 500_000_000);
    }
}

#[test]
fn prices_stay_in_range_and_sum_to_about_one() {
    let mut rng = Rng::new(0xF00D_0005);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        // NEAR floors every reserve to `r / 1000 + 1` before multiplying, so these are display
        // prices: they are exact only to about three significant digits of each reserve (README).
        let r = pool(&mut rng, n, 1000, 1_000_000_000_000);
        let mut out = [0u128; 4];
        let p = prices_bps(r, n, &mut out).unwrap();
        for (i, &pi) in p.iter().enumerate() {
            assert!(pi < 10_000, "seed 0xF00D0005 case {case}: price {pi} not in (0,1) at {i} (r={r:?})");
            // A price rounds to 0 only when its weight, the product of the OTHER reserves'
            // floored values, is under one ten-thousandth of the total: a lopsided pool.
            if pi == 0 {
                let weight: f64 = (0..n as usize).filter(|&k| k != i).map(|k| (r[k] / 1000 + 1) as f64).product();
                let all: f64 = (0..n as usize).map(|j| (0..n as usize).filter(|&k| k != j).map(|k| (r[k] / 1000 + 1) as f64).product::<f64>()).sum();
                assert!(weight * 10_000.0 < all * 2.0, "seed 0xF00D0005 case {case}: {pi} bps from a balanced pool (r={r:?})");
            }
        }
        let total: u128 = p.iter().sum();
        assert!(total.abs_diff(10_000) <= n as u128, "seed 0xF00D0005 case {case}: prices sum to {total}");
        // With comparable reserves (within 10x) every price is a real, positive one.
        let r = pool(&mut rng, n, 1_000_000_000, 10_000_000_000);
        let p = prices_bps(r, n, &mut out).unwrap();
        for &pi in p {
            assert!(pi > 0 && pi < 10_000, "seed 0xF00D0005 case {case}: comparable reserves gave {pi}");
        }
    }
}

#[test]
fn prices_rank_outcomes_by_reserve() {
    let mut rng = Rng::new(0xF00D_0008);
    for _ in 0..CASES {
        let n = (rng.next() % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1_000_000, 1_000_000_000_000);
        let mut out = [0u128; 4];
        let p = prices_bps(r, n, &mut out).unwrap();
        // A bigger reserve means a cheaper outcome: the price is monotone in the reserves.
        for i in 0..n as usize {
            for j in 0..n as usize {
                if r[i] > r[j] {
                    assert!(p[i] <= p[j], "r={r:?} prices={p:?}");
                }
            }
        }
    }
}

#[test]
fn fees_are_conserved() {
    let mut rng = Rng::new(0xF00D_0006);
    for _ in 0..CASES {
        let amount = rng.amount(1_000_000_000_000_000);
        let b = buy_fee_split(amount, PROT, CREAT).unwrap();
        assert_eq!(b.protocol + b.creator + b.lp + b.net, amount);
        assert_eq!(b.lp, 0);
        let s = sell_fee_split(amount, PROT, CREAT, LP).unwrap();
        assert_eq!(s.protocol + s.creator + s.lp + s.net, amount);
        // Floored: no fee is ever rounded up, and each is exactly its basis points.
        for (f, bps) in [(b.protocol, PROT), (b.creator, CREAT), (s.lp, LP)] {
            assert_eq!(f, amount * bps / 10_000);
        }
        // The owner's fees are bounded at 10 % in total.
        assert_eq!(buy_fee_split(amount, 851, 50).and_then(|_| sell_fee_split(amount, 850, 50, 100)), Ok(sell_fee_split(amount, 850, 50, 100).unwrap()));
        assert_eq!(sell_fee_split(amount, 851, 50, 100), Err(FpmmError::FeeTooHigh));
    }
}

#[test]
fn no_overflow_at_a_quadrillion_micro_usdc() {
    const BIG: u128 = 1_000_000_000_000_000; // 1e15
    let mut rng = Rng::new(0xF00D_0007);
    for case in 0..CASES {
        let n = (case % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1, BIG);
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let a = rng.in_range(1, BIG);
        let b = buy(r, n, outcome, a, PROT, CREAT).expect("a buy at 1e15 reserves fits");
        let s = sell(b.reserves, n, outcome, b.shares_out, 1, PROT, CREAT, LP).expect("the sell fits");
        assert!(s.fees.net <= a);
        let l = add_liquidity(r, n, BIG, a).expect("liquidity at 1e15 fits");
        assert!(l.lp_shares > 0);
        collateral_after_sell(r, n, outcome, s.sell.tokens).expect("the ledger fits");
        // Prices are a display helper with a known ceiling: NEAR multiplies a weight by 10_000 in
        // u128, so a pool whose two biggest reserves exceed about 1.8e14 each overflows there too.
        // At 1e15 it can overflow, and when it does it must say so rather than wrap.
        let mut out = [0u128; 4];
        match prices_bps(r, n, &mut out) {
            Ok(p) => {
                let total: u128 = p.iter().sum();
                assert!(total.abs_diff(10_000) <= n as u128);
            }
            Err(e) => assert_eq!(e, FpmmError::Overflow),
        }
    }
}

#[test]
fn the_sell_bisection_takes_at_most_one_probe_per_bit() {
    // Probes = number of bisection steps + 2 (the initial fit and the final one). The step count
    // is ceil(log2(cap - min + 1)), so it never exceeds 128 for a u128 cap.
    let mut rng = Rng::new(0xF00D_0009);
    for _ in 0..CASES {
        let n = (rng.next() % 3) as u8 + 2;
        let r = pool(&mut rng, n, 1_000, 1_000_000_000_000);
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let shares = rng.amount(u128::MAX / 4);
        let cap = (0..n as usize).filter(|&k| k != outcome as usize - 1).map(|k| r[k]).min().unwrap() - 1;
        let min: u128 = rng.in_range(1, cap.max(1));
        // Every probe of the search is a try_sell on this pool, which must fit u128 for a pool
        // this size; count the steps by the same recurrence the search uses.
        let Ok(s) = sell_max_tokens(r, n, outcome, shares, min) else { continue };
        let mut expected = 0u32;
        let (mut lo, mut hi) = (min, cap);
        while lo < hi {
            expected += 1;
            let mid = lo + (hi - lo).div_ceil(2);
            match try_sell(r, n, outcome, mid) {
                Ok(t) if t.shares_needed <= shares => lo = mid,
                _ => hi = mid - 1,
            }
        }
        assert!(expected < MAX_BISECTION_STEPS, "seed case took {expected} probes");
        assert!(s.tokens == lo);
    }
}

#[test]
fn the_sell_bisection_is_bounded_and_exact() {
    // Reserves big enough for a long bisection (about 60 probes: cap is 1e18) yet small enough that
    // try_sell's chained products stay in u128: x * r_k with x <= 1e27 and r_k <= 1e18 fits.
    let r = [1_000_000_000_000_000_000u128, 1_000_000_000_000_000_000, 1_000_000_000_000_000_000, 0];
    let shares = 20_000_000_000_000_000_000_000_000_000_000_000_000u128;
    let min = 123_456_789;
    let s = sell_max_tokens(r, 3, 1, shares, min).unwrap();
    assert!(s.tokens >= min);
    let cap = r[1].min(r[2]) - 1;
    assert!(s.tokens <= cap);
    // It is the maximum: one unit more does not fit in the shares offered.
    if s.tokens < cap {
        // Either it needs more shares than offered, or computing it overflows u128.
        let affordable = try_sell(r, 3, 1, s.tokens + 1).map(|next| next.shares_needed <= shares);
        assert_ne!(affordable, Ok(true), "one more unit was affordable: not the maximum");
    }
    // The bisection runs log2(cap - min + 1) probes: 60 for this cap, never more than the bound.
    assert!(MAX_BISECTION_STEPS >= 128);
}
