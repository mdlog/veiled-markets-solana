# Pyth on Solana devnet (W4 spike, 2026-12-02)

What the turbo rounds need from Pyth, what devnet actually has, and the parser crate
that reads it. **Finished 2026-12-02**: the SOL/USD account is verified, its cadence
measured over 10 minutes, and `cargo test -p veiled-pyth` passes against the real
bytes. BTC/USD and ETH/USD live at their mainnet addresses; turbo runs SOL and BTC,
ETH stays disabled until its feed updates (see §4).

## 1. Account table

| symbol | feed id | devnet `PriceUpdateV2` account | owner | data len | updating? |
|---|---|---|---|---|---|
| SOL/USD | `ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` | `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` | 134 (space = SDK `LEN`; Full leaves the last byte unused — the capture parses as Full) | yes: 19 updates in 10 min, 31–35 s apart (see §2) |
| BTC/USD | `e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43` | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` | `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` | 134, parses as Full | yes: live, ~1 min old at capture ($59,933.29); cadence sampling below |
| ETH/USD | `ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace` | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` | `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` | 134, parses as Full | **stale**: `publish_time` ~15 days old — disabled until it updates |

Feed ids are from the NEAR keeper (`backend/src/near-turbo-oracle.ts` `PYTH_FEED_IDS`).
The SOL/USD row was verified live on 2026-12-02: `fetch.sh` captured the account
(`fixtures/sol-usd.base64` + `sol-usd.json`: owner, 134 bytes, slot 528650805), and
`fixtures_parse` checks the discriminator, the feed id, a positive price
($72.20845769 ± $0.04538331 at capture), a plausible `publish_time` and a non-zero
`posted_slot`. Its `write_authority` bytes decode to the account's own address.

**How the addresses are derived (verified 2026-12-02):** PDA seeds `[shard as u16
LE (2 bytes), feed_id]` under the **push-oracle program**
`pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT`, shard 0. A throwaway std-only harness
(SHA-256 + base58 + ed25519 off-curve check, each primitive self-tested, since removed)
reproduces all three devnet addresses: SOL bump 252, BTC bump 254, ETH bump 255.
An earlier spike derived under the receiver `rec5EKMG…` — the program that *owns*
the accounts — and matched nothing across 48 seed/program/shard recipes; the recipe
was right, the program was wrong. Owner ≠ derivation program: the program must still
check ownership against the receiver id on every use.

The devnet background, via `getProgramAccounts` on the receiver program with `memcmp`
on the feed id (offset 41 for Full-tagged, 42 for Partial-tagged 134-byte accounts):
tens of thousands of rent-minimum ephemeral keypair-posted accounts per feed in both
tag flavors (~11 MB + ~9 MB of pubkeys for BTC). Tag and size do not identify the
sponsored accounts — their published PDA addresses (plus balance and update activity)
do. `fetch.sh` + the `fixtures_parse` feed-id check verify each capture on the spot.

## 2. Cadence (measured 2026-12-02)

`python3 scripts/sample.py 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE sol-usd
--count 40 --interval 15` — 40 polls at ~15 s intervals (~10 min), raw rows in
`solana/crates/veiled-pyth/samples/sol-usd.jsonl`. All 40 polls succeeded, every update
at Full verification:

- samples: 40 · distinct updates: 19 · interval min/median/max: 31/32/35 s ·
  staleness (wall − publish_time) min/median/max: 5/20.5/36 s

The account updates like clockwork roughly every 32 s (two polls per update at a 15 s
poll rate, three polls once). Staleness never exceeds one interval plus the poll
period, so a 60 s freshness bound always sees at least one live update in the worst
measured case (36 s).

BTC/USD (`samples/btc-usd.jsonl`, same 40×15 s method): 40 samples, 10 distinct
updates, all Full — interval min/median/max 62/65/89 s, staleness 31/74.0/138 s.
Live, but roughly half SOL's cadence and with a long tail (89 s).

ETH/USD (`samples/eth-usd.jsonl`, same method): 40 samples, 1 distinct update —
`publish_time` frozen ~1,292,000 s (~15 days) behind the wall clock the whole time.
No intervals to report. Stale, as captured; the account exists but tells nothing new.

**Design consequence (measured):** one window does not fit all. SOL's worst gap
(35 s) fits a 60 s close window with margin; BTC's worst gap (89 s) does not — the
first post-close update can land outside a 60 s window and strand the round. Give
each symbol its own close window (e.g. ≥ 60 s SOL, ≥ 150 s BTC, both within NEAR's
10–300 s range), and have the keeper act event-driven: open on a fresh update
(else the 60 s baseline bound fails on BTC three times out of four) and settle on
the first update with `publish_time ≥ close_ts`. Narrow a window only on a fresh
measurement of that symbol.

## 3. Parser crate: `solana/crates/veiled-pyth`

`no_std`, zero dependencies, `forbid(unsafe_code)`; in the workspace members next to
`veiled-fpmm`. Layout checked against `pyth-solana-receiver-sdk` **v2.0.0**
(`price_update.rs`: `PriceUpdateV2 { write_authority, verification_level,
price_message, posted_slot }`, `LEN = 8+32+2+32+8+8+4+8+8+8+8+8`), `VerificationLevel`
in the same file, and `PriceFeedMessage` from `pythnet-sdk` (`feed_id, price, conf,
exponent, publish_time, prev_publish_time, ema_price, ema_conf`, Borsh LE).

| API | behaviour |
|---|---|
| `parse(&[u8]) -> Result<PriceUpdate, PythError>` | Anchor discriminator, verification tag, length (accepts 133 or 134 bytes under Full, requires 134 under Partial); all integers LE |
| `PriceUpdate::price_no_older_than(now_unix, max_age_secs, expected_feed_id, require_full)` | feed match → `PartialVerification` if Full required → `Stale` if `now − publish_time > max_age`; a slightly future `publish_time` counts as fresh (publisher/clock skew) |
| `PythError` | `Truncated{g}`, `BadDiscriminator`, `UnknownVerificationLevel(u8)`, `WrongFeedId`, `Stale{publish_time, now_unix, max_age_secs}`, `PartialVerification{num_signatures}` |

What the crate deliberately does **not** do (the program owns these): check the account
owner against `RECEIVER_PROGRAM_ID` (exported as a constant for the program to use),
or check that the account is the round's configured feed account — bytes can't prove
either. Tests: 12 synthetic vectors (every field, every error) plus `fixtures_parse`,
which replays the three real devnet captures (SOL $72.21 live, BTC $59,933.29 live,
ETH $1,820.36 stale — the last exercises the `Stale` path) and checks each capture's
owner metadata against the receiver program id; `cargo build -p veiled-pyth --target thumbv7em-none-eabi` passes.

## 4. Turbo baseline proposal

NEAR today (`turbo.rs`, `turbo_oracle.rs`): the baseline is a price at most 60 s old
(`BASELINE_MAX_AGE_SECS`), stored with the virtual tick of its `publish_time`; the
close must be published inside `[deadline, deadline + close_window]` (10–300 s) while
the round is still inside its resolution grace; conf ≤ price/200 and |move| ≤ price/2
on both ends; a tie (close ≤ baseline... strictly, close > baseline wins UP, else
DOWN) goes DOWN; no winning stake → CANCELLED and stakes refund.

Solana port (program `turbo/pyth.rs` + keeper), with time in unix seconds from
`Clock::unix_timestamp`:

- **Open.** `open_round` reads the feed account: owner check, `parse`, then
  `price_no_older_than(now, 60, feed, require_full = true)`. The baseline is
  `(price, expo, publish_time)` as published — no operator value anywhere (closes
  NEAR S-1). Keep NEAR's rails: conf ≤ price/200, and record `open_ts = now`.
- **Close.** Permissionless `settle_round` takes the feed account and requires the
  **first update with `publish_time ≥ close_ts`** (compare against the stored
  `open_ts + duration`, not the slot: slots don't tick uniformly on a busy devnet),
  with `publish_time ≤ close_ts + window` for the symbol's window (measured §2:
  ≥ 60 s SOL, ≥ 150 s BTC) and the same conf/move
  rails, re-checked against the baseline (`|close − baseline| ≤ baseline/2`,
  `conf ≤ price/200`). Settle must also land while `Clock` is inside the window, so
  nobody can wait out the market and pick a convenient late update.
- **Tie → DOWN**, exactly as NEAR (`close > baseline` wins UP, else DOWN, including
  equal). No winning stake → CANCELLED, stakes refundable.
- **Rolling chain.** The keeper opens every 5 min per symbol; the next baseline is the
  previous close (same as the NEAR keeper), so the chain is gap-free by construction.
- **Symbols on devnet: SOL and BTC live, ETH disabled.** ETH's feed account exists but
  its `publish_time` is ~15 days old, so every `price_no_older_than` fails and no round
  could open or settle — the keeper must refuse ETH rounds (and surface why) until the
  feed updates, rather than fall back to a weaker check. Re-enable by flipping the
  symbol list once a fresh capture passes; no code change.

**When no fresh price exists** the keeper must never invent one:

1. Inside the window: keep polling each update; settle on the first one with
   `publish_time ≥ close_ts`. A `Partial` update is retried, not settled
   (`require_full`); if only Partial updates arrive for the whole window, the round is
   treated as unsettled (case 2), never settled on weak verification.
2. Window elapsed with no qualifying update: the round is left for `emergency_cancel`
   (anyone after the grace, as NEAR `emergency_cancel_turbo`), which refunds all stakes.
   No settle path accepts a stale price — a missed window costs the keeper rent, never
   the bettors.
3. Feed account unparseable / wrong owner / wrong feed: alert and skip the round
   (misconfiguration, not a settle); same refund path applies at the deadline.

## 5. Risks

- **R-4 (Pyth on devnet) is contained.** SOL and BTC are verified live with measured
  cadence; ETH's sponsored account exists but is ~15 days stale, so it stays disabled
  (the guard refuses it by construction). Re-enable ETH by flipping the symbol list
  once a fresh capture passes — no code change.
- **Parser ≠ program checks.** `veiled-pyth` can't see owners or which account was passed.
  The program must enforce, per settle/open: owner == receiver program, account == the
  `TurboFeed`-configured key, feed id == the symbol's — with LiteSVM tests that pass the
  wrong account, the wrong feed and a Partial update. A parser-only review would miss all three.
- **Time, not slots.** Rounds keyed to slots would drift against the 5-minute UX promise
  whenever devnet stalls; every comparison above uses `publish_time` vs `unix_timestamp`.
  The residual is publisher-to-chain skew (seconds), absorbed by the future-tolerant
  freshness check and the ≥ 60 s window.
- **`no_std` drift.** The crate has no dependencies today; adding `pyth-solana-receiver-sdk`
  later (e.g. for CPI) would pull Anchor into the program workspace — the NEAR-PORT §2.6
  version-conflict worry. Keep the hand parser; the SDK stays a source document, not a dep.
