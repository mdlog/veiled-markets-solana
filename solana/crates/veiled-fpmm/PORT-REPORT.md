# Port report: NEAR FPMM math to `veiled-fpmm`

> Record of the port of 2 Dec 2026, kept as written. The crate is described in [README.md](README.md).

A pure Rust, `no_std`, dependency-free port of `near/contract/contracts/veiled/src/math.rs` into
`solana/crates/veiled-fpmm`, plus the arithmetic that `markets.rs` wraps around it (fee splits,
whole trades, refund and LP pools). Added to `solana/Cargo.toml` as a workspace member.

## Functions ported

| crate | NEAR ref | notes |
|---|---|---|
| `fpmm_buy` | `math.rs:13-29` | `Buy { shares_out, reserves }` |
| `try_sell` | `math.rs:35-51` | `Sell { shares_needed, reserves }`; NEAR `Option` -> `Err(PoolUnderflow)` |
| `sell_max_tokens` | `math.rs:61-80` | bisection, hard bound `MAX_BISECTION_STEPS = 128`, `MaxSell` |
| `collateral_after_sell` | `math.rs:85-114` | per-outcome ledger |
| `add_liquidity` | `math.rs:119-133` | LP shares and reserves; NEAR's dust fix kept |
| `vote_winner` | `math.rs:136-144` | |
| `prices_bps` | `math.rs:147-154` | into a caller array, no `Vec` |
| `fee` | `math.rs:7-9` | |
| `buy_fee_split` | `markets.rs:1162-1164` | protocol + creator |
| `sell_fee_split` | `markets.rs:1218-1221` | protocol + creator + LP |
| `buy` | `markets.rs:1148-1188` | fees then pool |
| `sell` | `markets.rs:1197-1217` | pool then fees |
| `remove_liquidity` / `lp_tokens_out` | `markets.rs:1345` | NEAR computes it inline in `act_withdraw_lp` |
| `lp_pool_resolved` | `markets.rs:1333-1341` | |
| `lp_pool_cancelled` | `markets.rs:1342` | |
| `refund_pro_rata` | `markets.rs:1304` | per-outcome ledger refund |
| `refund_legacy` | `markets.rs:1312` | pre-ledger refund |

Redeem has no formula to port: NEAR pays winning shares 1:1 (`markets.rs:1286`).

Nothing in `math.rs` was left out. NEAR has no pool-side remove-liquidity function; the market's
inline payout is what `remove_liquidity` ports.

## Test counts and output

`cargo test -p veiled-fpmm` (also run in `--release`; the workspace keeps `overflow-checks = true`
in release, as NEAR does):

```
tests/near_port.rs      12 passed   every NEAR math.rs test, verbatim inputs and expected values
tests/near_behaviour.rs  7 passed   market-level numbers from NEAR behaviour_tests.rs
tests/properties.rs     10 passed   no free money, invariant, prices, fees, 1e15 overflow, bisection
tests/vectors.rs         1 passed   2,400 differential vectors, all matching
                        --------
                        30 passed, 0 failed
```

`cargo build -p veiled-fpmm --target thumbv7em-none-eabi` succeeds too: the crate really is
`no_std` with no allocation.

## Deviations

No value differs from NEAR. Interface differences, all where NEAR had only a panic:

1. `Result<_, FpmmError>` instead of `require!`/`panic_str`/`unwrap`; same triggers, same order.
2. Checked arithmetic: overflow returns `FpmmError::Overflow` where NEAR panics (its release keeps
   `overflow-checks = true`).
3. No allocation: `prices_bps` writes into `&mut [u128; 4]`; `fpmm_sell` (a panic wrapper) is
   dropped in favour of `try_sell`.
4. In the `sell_max_tokens` search, a probe whose `try_sell` overflows counts as unaffordable (NEAR
   would panic mid-search). `try_sell` itself still reports `Overflow`.
5. `buy_fee_split`/`sell_fee_split` enforce NEAR's 10 % cap on the fee sum they are handed
   (`FeeTooHigh`), where NEAR enforces it only when the owner sets the fees.

## Audit findings touched

The audit report itself (`docs/SECURITY-AUDIT-NEAR-2026-11.md`) is not in this worktree (nor in the
repo's git history), so this goes by the summary in
`docs/solana/research/03-feasibility-compliance.md` §1.8 and §6.4: K-1, K-2, T-3, T-4, T-5, S-3,
S-4, S-7. None of them is in the market math: they are in the parlay pool, resolution economics,
note/tree handling, the relayer and the client. `vote_winner` is the only function here that any of
them could reach, and it is unchanged (highest bond, ties to the lower outcome).

## CU notes

Counted in operations (see README): a buy or a `try_sell` is `n-1` u128 multiplies and `n-1` u128
divides; `prices_bps` is O(n²) multiplies. The bisection sell is the risk: `2 + ceil(log2(cap -
min + 1))` probes, each a full `try_sell`, up to 130 (bounded at 128 steps, asserted by a test),
so about 390 u128 divides for a worst-case four-outcome sell at 1e15 reserves, the largest cost in
the crate by two orders of magnitude. For calibration the repo measured a full Groth16 verify
(pairing-heavy) at 113,126 CU on SBF, so the bisection is the one call that needs a CU budget check
before it ships. Not measured on SBF: that needs a litesvm harness (as `solana/tests` has), which
was not available to this worktree. u128 division on SBF is a software routine, so the next step is
to measure it there and, if needed, shrink the search range or start the bisection from a price
estimate.

## Method notes

- The differential generator (`vectors/gen`) is a Rust transcription of `math.rs` with its own
  workspace, so it shares no code with the crate it checks.
- It caught one real deviation during development (a saturating multiply in `prices_bps` where
  NEAR's final multiply is plain and panics on overflow); the port was corrected.
- Property tests use a deterministic xorshift generator instead of `proptest` to keep the crate at
  zero dependencies; the measured rounding bounds quoted in the README and tests come from
  300,000-case sweeps run while developing.
