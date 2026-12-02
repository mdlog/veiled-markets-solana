# veiled-fpmm

Veiled's FPMM market-maker math, ported from the NEAR contract
(`near/contract/contracts/veiled/src/math.rs`, 251 lines) to a pure Rust crate the Solana program
can link into an SBF build.

- `no_std` (`#![no_std]`, built and checked for a bare-metal target), no allocation, no floating
  point in any function, no dependencies at all: only `core`.
- Integer-for-integer with NEAR: `u128`, floor division, the same order of operations.
- Panics become `Result<_, FpmmError>`; overflow, which panics on NEAR (its release profile keeps
  `overflow-checks = true`), becomes `FpmmError::Overflow`.

## API

| function | NEAR source | returns |
|---|---|---|
| `fpmm_buy(r, n, outcome, a)` | `math.rs:13` | `Buy { shares_out, reserves }` |
| `try_sell(r, n, outcome, p)` | `math.rs:35` | `Sell { shares_needed, reserves }` |
| `sell_max_tokens(r, n, outcome, shares, min_tokens)` | `math.rs:61` | `MaxSell { tokens, shares_used, reserves }` |
| `add_liquidity(r, n, total_lp_shares, amount)` | `math.rs:119` | `AddedLiquidity { lp_shares, reserves }` |
| `remove_liquidity(lp, total_lp, pool)` | `markets.rs:1345` (inline there) | `u128` |
| `collateral_after_sell(oc, n, outcome, p)` | `math.rs:85` | `[u128; 4]` |
| `prices_bps(r, n, out)` | `math.rs:147` | `&[u128]` (no allocation) |
| `vote_winner(bonds, n)` | `math.rs:136` | `u8` |
| `fee(amount, bps)` | `math.rs:7` | `u128` |
| `buy_fee_split(amount, protocol_bps, creator_bps)` | `markets.rs:1162` | `Fees { protocol, creator, lp, net }` |
| `sell_fee_split(amount, protocol_bps, creator_bps, lp_bps)` | `markets.rs:1218` | `Fees` |
| `buy(r, n, outcome, amount, p_bps, c_bps)` | `markets.rs:1148` | `BuyOutcome` |
| `sell(r, n, outcome, shares, min_tokens, p_bps, c_bps, l_bps)` | `markets.rs:1197` | `SellOutcome` |
| `lp_pool_resolved(...)`, `lp_pool_cancelled(...)` | `markets.rs:1333`, `:1342` | `u128` |
| `lp_tokens_out(lp, total_lp, pool)` | `markets.rs:1345` | `u128` |
| `refund_pro_rata(q, oc_o, shares_o)` | `markets.rs:1304` | `u128` |
| `refund_legacy(q, trader_collateral, outstanding)` | `markets.rs:1312` | `u128` |

`Reserves = [u128; 4]`, `n` in `2..=4`, `outcome` is 1-based, inactive reserve slots are 0 (as on
NEAR). Redeem pays winning shares 1:1 (`markets.rs:1286`): there is no formula to port, the program
pays `q`. Refunds are the two functions above.

Errors: `BadOutcome`, `PoolDepleted`, `PoolUnderflow`, `EmptyPool`, `Slippage`, `Overflow`,
`FeeTooHigh`, each named after the NEAR panic it replaces (see `src/error.rs`).

## Rounding rules

All division is floor (`/` on `u128`), exactly where NEAR divides:

- **Buy**: `x = r_i * Π r_k / (r_k + a)`, one floor per other outcome (not one product then one
  divide). Shares are `r_i + a - x`, so the rounding at each step goes to the buyer.
- **Sell**: `x = r_i * Π r_k / (r_k - p)`, one floor per other outcome; shares needed
  `= x - r_i + p`.
- **Fees**: `amount * bps / 10_000`, floored, three times on a sell.
- **Liquidity**: LP shares `amount * total_lp / total` floored; each outcome but the last gets
  `amount * r_k / total` floored and the last takes the remainder, so dust lands in an active reserve.
- **Prices**: NEAR's own approximation, `p_i ∝ Π (r_k / 1000 + 1)` in basis points. It is a display
  value, exact only to about three significant digits of each reserve, and a very lopsided pool can
  round a price to 0 bps. The SDK's `contract-math.ts` computes the exact product instead; the
  crate ports NEAR, not the SDK.

Consequences of the flooring, measured (they are NEAR's, not introduced here):

- A buy can lower the invariant `k = Π r_i` by a relative amount that shrinks with the reserves:
  at most 1.5e-6 at reserves of 1e6, 4.6e-10 at 1e9 (2.4e-12 at 1e12), for a trade of at most 10 %
  of the pool.
- With the 0.5 % + 0.5 % buy fee and 0.5 % + 0.5 % + 1 % sell fee, a buy-then-sell round trip of at
  most 10 % of the pool never returns more than it paid (property test). On a dust-sized trade
  against large reserves it can gain at most one unit per other outcome (measured: 3 or 4 units for
  four outcomes), far less than the fees it paid.

## Deviations from NEAR

None in the values. The interface differs only where NEAR had no alternative to panicking:

1. **Errors instead of panics.** `require!`/`panic_str`/`unwrap` become `Err`. Same triggers, same
   order of checks.
2. **Checked arithmetic.** NEAR panics on `u128` overflow (`overflow-checks = true` in release);
   the crate returns `FpmmError::Overflow` from the same operation.
3. **No allocation.** `fpmm_sell` (a `try_sell` + panic wrapper) is just `try_sell`.
   `prices_bps` returns `Vec<u128>` on NEAR and writes into a caller array here.
4. **`sell_max_tokens` treats an overflowing probe as unaffordable.** NEAR would panic inside the
   bisection when `try_sell`'s product overflows; here the probe counts as "does not fit" and the
   search continues lower, so a caller gets the largest amount that is actually computable (the
   error suffix in `try_sell` itself still reports `Overflow`).
5. **Fee bound per call.** NEAR checks `protocol + creator + lp <= 1000` when the owner sets them;
   `buy_fee_split`/`sell_fee_split` check the same bound on the fees they are given
   (`FeeTooHigh`), so a bad config cannot be used to overcharge silently.

`add_liquidity` deliberately keeps NEAR's fix over Leo (dust to the last *active* reserve instead of
reserve 4). `collateral_after_sell` keeps NEAR's exact flooring and its "remainder from the first
outcomes that have any" rule.

## NEAR audit findings that touch the math

The audit report (`docs/SECURITY-AUDIT-NEAR-2026-11.md`) is not in this worktree; the findings that
reach this code are the ones summarised in `docs/solana/research/03-feasibility-compliance.md`
§1.8/§6.4:

| finding | does it touch the math? | how the crate handles it |
|---|---|---|
| K-1 parlay pool drain | no (parlay.rs) | outside this crate |
| K-2 cheap resolution capture | no (resolution/bonds) | `vote_winner` is the only piece here and is unchanged |
| T-3 state paid by the contract, two zero-value inputs, tree ceiling | no (notes/tree) | outside this crate |
| T-4 relayer drain | no (relayer fee) | outside this crate |
| T-5 note key in plain storage | no (client) | outside this crate |
| S-3 32-root window, S-4 client drift | no (tree/client) | outside this crate |
| S-7 deposit-then-bet link | no (timing) | outside this crate |

So no audit finding lands inside the market math: they are in the note pool, the resolution
economics, the relayer and the client. What this crate does add for the program's benefit is that
the perimeter the findings exposed (unchecked arithmetic, silent saturation, panics) is now explicit:
every failure is a typed `Err`.

## CU notes

The math is branch-free integer work, so the cost is best counted in operations. For one call with
`n` outcomes (`n-1` factor loops):

| call | u128 mul | u128 div | notes |
|---|---|---|---|
| `fpmm_buy` | n-1 | n-1 | plus a few add/sub |
| `try_sell` | n-1 | n-1 | plus a few add/sub |
| `sell` (with fees) | n+2 | n+2 | 1 bisection + fees |
| `add_liquidity` | n | n | one divide per active outcome |
| `collateral_after_sell` | n-1 | n-1 | plus the remainder pass |
| `prices_bps` | O(n²) | n | n(n-1) mults for the weights |

u128 division is the costly one on SBF (a software routine, many times an add). For calibration,
the repo measured a full Groth16 verify (pairing-heavy) at 113,126 CU on SBF
(`03-feasibility-compliance.md` §2): a single FPMM buy is a handful of 128-bit divides, orders of
magnitude below that.

**The bisection sell is the CU risk.** `sell_max_tokens` runs `2 + ceil(log2(cap - min_tokens + 1))`
probes, each a full `try_sell`, so up to 130 `try_sell`s (bounded by `MAX_BISECTION_STEPS = 128`,
asserted by `the_sell_bisection_takes_at_most_one_probe_per_bit`). A four-outcome sell at 1e15
reserves is therefore about 130 × 3 ≈ 390 u128 divisions for the bisection, plus the fee split: the
worst-case sell is the most expensive call in the crate by two orders of magnitude. If that does not
fit the program's budget, the options are to cap the cap (search below `min_{k} r_k - 1`), to start
the bisection from a price estimate instead of `min_tokens`, or to accept an approximate sell.
This has not been measured on SBF: doing so needs a litesvm harness (as `solana/tests` has for the
program), which was not available to this worktree.

## Tests

    cargo test -p veiled-fpmm

| file | what |
|---|---|
| `tests/near_port.rs` | all 12 tests of NEAR `math.rs`, verbatim inputs and expected values |
| `tests/near_behaviour.rs` | the market-level numbers from NEAR `behaviour_tests.rs` that go through the math |
| `tests/properties.rs` | no free money, invariant, prices, fee conservation, no overflow at 1e15, bisection bound |
| `tests/vectors.rs` | 2,400 differential vectors from `vectors/near_vectors.txt` |

The property tests use a small deterministic xorshift generator (no `proptest` dependency); each
failure prints the seed and the pool.

### Differential vectors

`vectors/near_vectors.txt` is generated by `vectors/gen`, an independent transcription of NEAR
`math.rs` that shares no code with this crate (it has its own workspace, so the crate is not even a
dependency of it). Regenerate after a NEAR change:

    cd vectors/gen && cargo run --offline -q > ../near_vectors.txt

It caught one deviation while the port was written: a `saturating_mul` where NEAR's final price
multiply is plain `*` and panics on overflow.
