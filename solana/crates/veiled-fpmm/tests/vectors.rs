//! Differential vectors: `vectors/near_vectors.txt` holds expected values derived from an
//! independent transcription of NEAR `math.rs` (`vectors/gen`, which shares no code with this
//! crate). Every line is replayed against the crate here.

use veiled_fpmm::*;

fn arr(s: &str) -> [u128; 4] {
    let inner = s.trim_start_matches('[').trim_end_matches(']');
    let mut out = [0u128; 4];
    for (i, v) in inner.split(',').enumerate() {
        out[i] = v.parse().unwrap_or_else(|_| panic!("bad reserve {v} in {s}"));
    }
    out
}

/// The error a NEAR panic (or a `None`) maps to.
fn err(marker: &str) -> FpmmError {
    match marker {
        "ERR_POOL_DEPLETED" => FpmmError::PoolDepleted,
        "ERR_POOL_UNDERFLOW" => FpmmError::PoolUnderflow,
        "ERR_EMPTY_POOL" => FpmmError::EmptyPool,
        "ERR_SLIPPAGE" => FpmmError::Slippage,
        "ERR_OVERFLOW" => FpmmError::Overflow,
        other => panic!("unknown marker {other}"),
    }
}

fn fmt_reserves(r: [u128; 4]) -> String {
    format!("[{},{},{},{}]", r[0], r[1], r[2], r[3])
}

#[test]
fn the_crate_matches_the_near_transcription() {
    let file = include_str!("../vectors/near_vectors.txt");
    let mut count = 0u32;
    for (number, raw) in file.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        count += 1;
        let (input, expected) = line.split_once(" => ").unwrap_or_else(|| panic!("line {number}: no arrow"));
        let mut parts = input.split(' ');
        let name = parts.next().unwrap();
        let args: Vec<&str> = parts.collect();
        let got: Result<String, FpmmError> = match name {
            "fpmm_buy" => {
                let (s, n, o, a) = (args[0], args[1].parse().unwrap(), args[2].parse().unwrap(), args[3].parse().unwrap());
                fpmm_buy(arr(s), n, o, a).map(|b| format!("{} {}", b.shares_out, fmt_reserves(b.reserves)))
            }
            "try_sell" => {
                let (s, n, o, p) = (args[0], args[1].parse().unwrap(), args[2].parse().unwrap(), args[3].parse().unwrap());
                try_sell(arr(s), n, o, p).map(|t| format!("{} {}", t.shares_needed, fmt_reserves(t.reserves)))
            }
            "sell_max_tokens" => {
                let (s, n, o) = (args[0], args[1].parse().unwrap(), args[2].parse().unwrap());
                let (sh, m) = (args[3].parse().unwrap(), args[4].parse().unwrap());
                sell_max_tokens(arr(s), n, o, sh, m).map(|t| format!("{} {} {}", t.tokens, t.shares_used, fmt_reserves(t.reserves)))
            }
            "add_liquidity" => {
                let (s, n) = (args[0], args[1].parse().unwrap());
                let (lp, amount) = (args[2].parse().unwrap(), args[3].parse().unwrap());
                add_liquidity(arr(s), n, lp, amount).map(|l| format!("{} {}", l.lp_shares, fmt_reserves(l.reserves)))
            }
            "collateral_after_sell" => {
                let (s, n, o, p) = (args[0], args[1].parse().unwrap(), args[2].parse().unwrap(), args[3].parse().unwrap());
                collateral_after_sell(arr(s), n, o, p).map(fmt_reserves)
            }
            "prices_bps" => {
                let (s, n) = (args[0], args[1].parse().unwrap());
                let mut out = [0u128; 4];
                prices_bps(arr(s), n, &mut out).map(|p| p.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","))
            }
            other => panic!("line {number}: unknown function {other}"),
        };
        match got {
            Ok(values) => assert_eq!(values, expected, "line {number}: {line}"),
            Err(e) => assert_eq!(format!("{e:?}"), format!("{:?}", err(expected)), "line {number}: {line}"),
        }
    }
    // 400 random cases, six lines each.
    assert_eq!(count, 2400);
}
