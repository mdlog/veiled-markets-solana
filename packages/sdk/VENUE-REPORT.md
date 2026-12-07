# Venue SDK support (W5, part 1) — report

> Record of 2 Dec 2026, kept as written. The SDK as it is now is described in [README.md](README.md).

## What was added (all under `packages/sdk/`)

| File | What |
|---|---|
| `src/constants.ts` | `KIND` 3 `LP`, 4 `TURBO`, 5 `PARLAY`, 6 `VENUE_SHARES`; `ACTION` 5–15 (`MKT_BUY`…`PARLAY_CLAIM`) exactly as NEAR-PORT §2.2; `VENUE_PROGRAM_ID = 8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos` (also re-exported flat from `src/index.ts`) |
| `src/api/types.ts` | Wire type `ActionName` extended with `mkt_buy`, `mkt_sell`, `mkt_redeem`, `mkt_refund`, `lp_add`, `lp_withdraw`, `mkt_create`, `turbo_bet`, `turbo_claim`, `parlay_buy`, `parlay_claim` |
| `src/wallet.ts` | `planTransact` accepts actions 5–11 with §2.2 spent/minted kinds, side and amount rules, `reveal_origin = 0`, `recipient = default`; actions 12–15 throw the typed `UnsupportedAction` error (class with `code`/`action`); actions 1–4 untouched |
| `src/venue/math.ts` | FPMM math twin of `veiled-fpmm`: `fpmmBuy`, `trySell`, `sellMaxTokens` (same bisection, `MAX_BISECTION_STEPS = 128`), `addLiquidity`, `removeLiquidity`/`lpTokensOut`, `collateralAfterSell`, `pricesBps`, `voteWinner`, `fee`, `buyFeeSplit`, `sellFeeSplit`, `buy`, `sell`, `lpPoolResolved`, `lpPoolCancelled`, `refundProRata`, `refundLegacy`; snake_case aliases of every Rust name; `bigint` throughout, checked u128 arithmetic |
| `src/venue/ids.ts` | Deterministic market/round/ticket ids and every §2.3 PDA derivation (`venueConfigPda`, `committeePda`, `vaultPda`, `marketPda`, `votePda`, `committeeVotePda`, `turboFeedPda`, `turboRoundPda`, `parlayGlobalsPda`, `ticketPda`) |
| `src/venue/turbo.ts` | NEAR `turbo.rs` math: 50 bps fee/stake, betting deadline (last fifth), winner (tie goes DOWN), round close (no winning stake → cancelled), pari-mutuel payout and claim |
| `src/venue/parlay.ts` | NEAR `parlay.rs` math: `legOddsBps` (1e30 weight scale), `legDepth`, `combineOdds` (floor per step), `priceLegs`, `quoteParlay` (incl. `maxStake` from pool/payout-cap/leg caps in NEAR's floor order), `checkParlayBuy` (min stake, combined-odds cap, slippage, `max_payout`, pool ≥ 110% of exposure, leg-depth cap), claim amounts (2% win fee, cancel refund), settlement from leg states |
| `src/venue/index.ts`, `src/index.ts`, `package.json` | New `@veiled/sdk/venue` entry point (`venue.math`, `venue.ids`, `venue.turbo`, `venue.parlay` namespaces) |
| `scripts/convert-venue-vectors.mjs` | Converts `solana/crates/veiled-fpmm/vectors/near_vectors.txt` to `test/vectors/venue-math.json` |
| `test/vectors/venue-math.json` | Generated: 2,400 cases |
| `test/venue-math.test.ts`, `test/venue-ids.test.ts`, `test/venue-turbo-parlay.test.ts`, `test/venue-planner.test.ts` | 34 new tests |
| `README.md` | New "Venue" section with the encoding contract |

## Encoding choices the program must match

- **Market id**: low 63 bits of `sha256(metadata bytes)` (u64). A `Uint8Array` is hashed as-is, a
  string as UTF-8, any other value as canonical JSON (object keys sorted recursively, no whitespace,
  UTF-8). The API/relayer must store and serve exactly the bytes that were hashed.
- **Round id**: `sha256(symbol_utf8 ‖ open_ts_i64_LE)` — 32 bytes; symbol has no length prefix or
  terminator; `open_ts` is unix seconds, i64 little-endian.
- **Ticket id**: `sha256(legs ‖ nf1)` — 32 bytes; each leg is `market_id u64 LE (8 B) ‖ outcome u8
  (1 B)` in slip order; `nf1` is the 32-byte big-endian first nullifier of the buying spend.
- **Note `asset` for 32-byte ids**: `assetIdFromHash` = low 63 bits of the hash (the market-id rule).
  PDAs always seed with the full 32-byte hash.
- **PDA seeds** (§2.3): market ids as u64 LE; round/ticket ids as the full hash; `market` in vote
  seeds is the 32-byte Market PDA; feed symbols as UTF-8 text, or one u8 byte for a numeric symbol id.

## Planner rules implemented (§2.2)

| Action | Spends → mints | `side` | Amount rule (on top of the shared fee/`validUntil` rules) |
|---|---|---|---|
| 5 MKT_BUY | 1 → 6 | outcome 1..4 | `outAmount > fee`; `minOutput` = min shares |
| 6 MKT_SELL | 6 → 1 | outcome 1..4 | shares > 0 and `minOutput > fee` (as SELL) |
| 7 MKT_REDEEM | 6 → 1 | outcome 1..4 | amount > fee (fee from 1:1 proceeds); `minOutput` must be 0 |
| 8 MKT_REFUND | 6 → 1 | outcome 1..4 | same as redeem |
| 9 LP_ADD | 1 → 3 | 0 | `outAmount > fee`; `minOutput` = min LP |
| 10 LP_WITHDRAW | 3 → 1 | 0 | amount > fee; `minOutput` = min USDC |
| 11 MKT_CREATE | 1 → 3 | outcome count 2..4 | `outAmount > fee`; `minOutput` = min LP |

## Tests

- Existing suite: unchanged and green (59 tests).
- New: 34 tests (planner 8, ids/PDA 8, turbo/parlay 13, math 5).
- Differential vectors: **2,400 / 2,400 exact matches** (values and error codes), asserted as a count
  in `test/venue-math.test.ts`.
- `npx tsc --noEmit`, the full `npx vitest run`, and `npm run build` all pass.

## Deviations from `veiled-fpmm` / NEAR

- **None in values.** The TS twin reproduces Rust's checked-u128 failures as `FpmmError` throws with
  the same code union; `sellMaxTokens` treats an overflowing/unaffordable probe as not fitting,
  exactly as the crate's bisection does.
- Interface only: Rust `prices_bps` writes into a caller array; `pricesBps` returns a fresh `bigint[]`
  of length `n`. `voteWinner` clamps `n` to 4 like the crate.
- Planner: actions 12–15 are deliberately not planned yet (`UnsupportedAction`), per the brief.
- Parlay `priceLegs`/`quoteParlay` are pure pricing: NEAR's on-chain checks that need chain state
  (leg approval, market open/resolved status) stay with the program/indexer; every arithmetic check
  (odds, caps, pool capacity, exposure) is ported and tested.
- Turbo times: NEAR ticks become unix seconds at the program layer; the payout math ported here is
  time-free (the betting-deadline helper keeps NEAR's `deadline - duration/5` shape).
