//! Derives differential vectors from the NEAR implementation.
//!
//! This is a transcription of `near/contract/contracts/veiled/src/math.rs`, written straight from
//! that file and sharing no code with the crate it checks (`veiled-fpmm`), so the two can only
//! agree if the port is faithful. It prints one case per line; `tests/vectors.rs` reads the file
//! and checks the crate against it. Run from the crate directory:
//!
//!     cargo run --manifest-path vectors/gen/Cargo.toml > vectors/near_vectors.txt
//!
//! The NEAR code runs in a u128 world with `overflow-checks = true`, so every arithmetic op here
//! uses `checked_*` and reports `ERR_OVERFLOW` where NEAR would panic. The random cases are kept to
//! sizes where that never happens (the generator reports it if it ever does).

use std::fmt::Write as _;

/// NEAR's panic, as a marker in the output.
struct Fail(&'static str);

fn need(cond: bool, msg: &'static str) -> Result<(), Fail> {
    if cond {
        Ok(())
    } else {
        Err(Fail(msg))
    }
}

fn mul(a: u128, b: u128) -> Result<u128, Fail> {
    a.checked_mul(b).ok_or(Fail("ERR_OVERFLOW"))
}

fn add(a: u128, b: u128) -> Result<u128, Fail> {
    a.checked_add(b).ok_or(Fail("ERR_OVERFLOW"))
}

fn sub(a: u128, b: u128) -> Result<u128, Fail> {
    a.checked_sub(b).ok_or(Fail("ERR_OVERFLOW"))
}

type R = [u128; 4];

/// NEAR math.rs:13
fn fpmm_buy(r: R, n: u8, outcome: u8, a: u128) -> Result<(u128, R), Fail> {
    let i = (outcome - 1) as usize;
    let mut x = r[i];
    for k in 0..4 {
        if k != i && (k as u8) < n {
            x = mul(x, r[k])? / add(r[k], a)?;
        }
    }
    need(x > 0, "ERR_POOL_DEPLETED")?;
    let shares_out = sub(add(r[i], a)?, x)?;
    let mut out = [0u128; 4];
    for k in 0..(n as usize) {
        out[k] = if k == i { x } else { add(r[k], a)? };
    }
    Ok((shares_out, out))
}

/// NEAR math.rs:35
fn try_sell(r: R, n: u8, outcome: u8, p: u128) -> Result<Option<(u128, R)>, Fail> {
    let i = (outcome - 1) as usize;
    let mut x = r[i];
    let mut out = [0u128; 4];
    for k in 0..(n as usize) {
        if k != i {
            if r[k] <= p {
                return Ok(None);
            }
            x = mul(x, r[k])? / (r[k] - p);
            out[k] = r[k] - p;
        }
    }
    let shares_needed = add(sub(x, r[i])?, p)?;
    out[i] = x;
    Ok(Some((shares_needed, out)))
}

/// NEAR math.rs:61
fn sell_max_tokens(r: R, n: u8, outcome: u8, shares: u128, min_tokens: u128) -> Result<Option<(u128, u128, R)>, Fail> {
    let i = (outcome - 1) as usize;
    let cap = (0..n as usize).filter(|&k| k != i).map(|k| r[k]).min().ok_or(Fail("ERR_NONE"))?;
    let cap = cap.checked_sub(1).ok_or(Fail("ERR_NONE"))?;
    let fits = |p: u128| -> Result<Option<(u128, R)>, Fail> {
        Ok(match try_sell(r, n, outcome, p)? {
            Some((needed, reserves)) if needed <= shares => Some((needed, reserves)),
            _ => None,
        })
    };
    if min_tokens > cap {
        return Ok(None);
    }
    if fits(min_tokens)?.is_none() {
        return Ok(None);
    }
    let (mut lo, mut hi) = (min_tokens, cap);
    while lo < hi {
        let mid = lo + (hi - lo + 1) / 2;
        if fits(mid)?.is_some() {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    let (needed, reserves) = fits(lo)?.ok_or(Fail("ERR_NONE"))?;
    Ok(Some((lo, needed, reserves)))
}

/// NEAR math.rs:119
fn add_liquidity(r: R, n: u8, total_lp_shares: u128, amount: u128) -> Result<(u128, R), Fail> {
    let mut total = 0u128;
    for v in r {
        total = add(total, v)?;
    }
    need(total > 0, "ERR_EMPTY_POOL")?;
    let lp = mul(amount, total_lp_shares)? / total;
    let mut out = r;
    let mut added = 0u128;
    let last = (n - 1) as usize;
    for k in 0..last {
        let a = mul(amount, r[k])? / total;
        out[k] = add(out[k], a)?;
        added = add(added, a)?;
    }
    out[last] = add(out[last], sub(amount, added)?)?;
    Ok((lp, out))
}

/// NEAR math.rs:85
fn collateral_after_sell(mut oc: R, n: u8, outcome: u8, p: u128) -> Result<R, Fail> {
    let i = (outcome - 1) as usize;
    let n = n as usize;
    let own = p.min(oc[i]);
    oc[i] -= own;
    let mut rest = p - own;
    if rest == 0 {
        return Ok(oc);
    }
    let mut others = 0u128;
    for k in (0..n).filter(|&k| k != i) {
        others = add(others, oc[k])?;
    }
    if rest >= others {
        for k in (0..n).filter(|&k| k != i) {
            oc[k] = 0;
        }
        return Ok(oc);
    }
    let before = oc;
    for k in (0..n).filter(|&k| k != i) {
        let take = mul(rest, before[k])? / others;
        oc[k] -= take;
    }
    let mut taken = 0u128;
    for k in (0..n).filter(|&k| k != i) {
        taken = add(taken, before[k] - oc[k])?;
    }
    rest -= taken;
    for k in (0..n).filter(|&k| k != i) {
        let take = rest.min(oc[k]);
        oc[k] -= take;
        rest -= take;
    }
    Ok(oc)
}

/// NEAR math.rs:147 (the Vec becomes a fixed array here; same values).
fn prices_bps(r: R, n: u8) -> Result<[u128; 4], Fail> {
    let n = n as usize;
    let mut weights = [0u128; 4];
    for i in 0..n {
        weights[i] = (0..n).filter(|&k| k != i).fold(1u128, |acc, k| acc.saturating_mul(r[k].max(1) / 1000 + 1));
    }
    let mut total = 0u128;
    for w in weights.iter().take(n) {
        total = total.saturating_add(*w);
    }
    let mut out = [0u128; 4];
    // `w * FEE_DENOMINATOR` is a plain u128 multiply in NEAR (it would panic on overflow):
    // `mul` reports that as ERR_OVERFLOW, which the crate reproduces as FpmmError::Overflow.
    for i in 0..n {
        out[i] = mul(weights[i], 10_000)? / total.max(1);
    }
    Ok(out)
}

fn arr(r: R) -> String {
    format!("[{},{},{},{}]", r[0], r[1], r[2], r[3])
}

fn line(name: &str, args: &[String], out: Result<String, Fail>) -> String {
    let args = args.join(" ");
    match out {
        Ok(v) => format!("{name} {args} => {v}"),
        Err(Fail(m)) => format!("{name} {args} => {m}"),
    }
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn range(&mut self, lo: u128, hi: u128) -> u128 {
        lo + (self.next() as u128) % (hi - lo + 1)
    }
    fn pick(&mut self, xs: &[u128]) -> u128 {
        xs[(self.next() as usize) % xs.len()]
    }
}

fn main() {
    let mut rng = Rng(20_261_210);
    let mut out = String::new();
    let mut overflowed = 0u32;
    for _ in 0..400 {
        let n = (rng.next() % 3) as u8 + 2;
        let scale = rng.pick(&[1_000, 1_000_000, 1_000_000_000, 1_000_000_000_000, 1_000_000_000_000_000]);
        let mut r = [0u128; 4];
        for k in r.iter_mut().take(n as usize) {
            *k = rng.range(1, scale);
        }
        let sum: u128 = (0..n as usize).map(|k| r[k]).sum();
        let outcome = (rng.next() % n as u64) as u8 + 1;
        let a = rng.range(1, (sum / 4).max(1));
        let args = [arr(r), n.to_string(), outcome.to_string(), a.to_string()];
        let res = fpmm_buy(r, n, outcome, a).map(|(s, nr)| format!("{s} {}", arr(nr)));
        if matches!(res, Err(Fail("ERR_OVERFLOW"))) {
            overflowed += 1;
        }
        writeln!(out, "{}", line("fpmm_buy", &args, res)).unwrap();

        let mut r2 = [0u128; 4];
        for k in r2.iter_mut().take(n as usize) {
            *k = rng.range(1, scale);
        }
        let outcome2 = (rng.next() % n as u64) as u8 + 1;
        let smallest = (0..n as usize).filter(|&k| k != outcome2 as usize - 1).map(|k| r2[k]).min().unwrap();
        let p = rng.range(1, smallest.max(1));
        let args = [arr(r2), n.to_string(), outcome2.to_string(), p.to_string()];
        let res = try_sell(r2, n, outcome2, p).map(|o| match o {
            Some((needed, nr)) => format!("{needed} {}", arr(nr)),
            None => "ERR_POOL_UNDERFLOW".to_string(),
        });
        writeln!(out, "{}", line("try_sell", &args, res)).unwrap();

        let shares = rng.range(1, 10u128.pow(18));
        let min_tokens = rng.range(1, p.max(1));
        let args = [arr(r2), n.to_string(), outcome2.to_string(), shares.to_string(), min_tokens.to_string()];
        let res = sell_max_tokens(r2, n, outcome2, shares, min_tokens).map(|o| match o {
            Some((t, used, nr)) => format!("{t} {used} {}", arr(nr)),
            None => "ERR_SLIPPAGE".to_string(),
        });
        writeln!(out, "{}", line("sell_max_tokens", &args, res)).unwrap();

        let amount = rng.range(1, scale);
        let total_lp = rng.range(1, scale);
        let args = [arr(r), n.to_string(), total_lp.to_string(), amount.to_string()];
        let res = add_liquidity(r, n, total_lp, amount).map(|(lp, nr)| format!("{lp} {}", arr(nr)));
        writeln!(out, "{}", line("add_liquidity", &args, res)).unwrap();

        let mut oc = [0u128; 4];
        for k in oc.iter_mut().take(n as usize) {
            *k = rng.range(0, scale);
        }
        let oc_sum: u128 = (0..n as usize).map(|k| oc[k]).sum();
        let q = rng.range(0, (oc_sum + scale / 10).max(1));
        let args = [arr(oc), n.to_string(), outcome.to_string(), q.to_string()];
        let res = collateral_after_sell(oc, n, outcome, q).map(|nr| arr(nr));
        writeln!(out, "{}", line("collateral_after_sell", &args, res)).unwrap();

        let args = [arr(r), n.to_string()];
        let res = prices_bps(r, n).map(|p| {
            let v: Vec<String> = p.iter().take(n as usize).map(|x| x.to_string()).collect();
            v.join(",")
        });
        writeln!(out, "{}", line("prices_bps", &args, res)).unwrap();
    }
    if overflowed > 0 {
        eprintln!("WARNING: {overflowed} cases overflowed u128; NEAR would panic there");
    }
    print!("{out}");
}
