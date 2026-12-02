# `veiled_venue`: Stage 1 report

The venue is Veiled Markets' own FPMM market program (NEAR-PORT §2). Markets are public; bettors reach them only
through `veiled`'s private `transact` (actions 5–11), which CPIs into `execute` here with its Authority PDA signing.

- **Program id:** `8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos`.
- **Toolchain:** Anchor 1.2.2, the same as `veiled`.
- **Math:** all of it comes from `solana/crates/veiled-fpmm`, a port of NEAR `math.rs` with 2,400 differential vectors
  that the SDK twin matches. This program only books results.

## Instructions

| Instruction | Signer | What it does |
|---|---|---|
| `initialize(params)` | the program's **upgrade authority** (checked against ProgramData) | Creates `VenueConfig` at `["venue"]` and the USDC vault at `["vault"]` (owner = the venue PDA). Sets `caller_authority` once; nothing can change it later |
| `propose_config` / `apply_config` / `cancel_config` | admin | Timelocked change of fees, limits and resolution params. Total fee ≤ 1,000 bps is enforced in code |
| `propose_admin` / `accept_admin` | admin, then the new admin | Two-step admin |
| `set_paused(paused, bits)` | admin or guardian | `PAUSE_TRADING` (BUY and SELL), `PAUSE_CREATE`, `PAUSE_LP_ADD`. REDEEM, REFUND and LP_WITHDRAW have no pause check (D-8) |
| `set_guardian`, `set_trading_closer` | admin | |
| `close_market` | anyone after `close_ts`; the trading closer before it (moves `close_ts` to now) | Ends trading |
| `resolve_admin(winner)` | admin, after trading ends | Interim resolution. The bonded vote, dispute and committee come in the resolution stage; `Market` already carries their fields |
| `cancel_market` | admin, unless resolved | Enables MKT_REFUND by collateral (T-1) |
| `withdraw_fees(market, amount)` | admin | Moves a market's protocol fees from the vault to **`veiled`'s Treasury USDC only**: the account is a constant (F-01, N-10) |
| `execute(VenueCall)` | `caller_authority` (= `veiled`'s Authority PDA) and the payer (the relayer) | The private actions below |

## The I-1 ABI as built

```
execute(VenueCall { action: u8, amount_in: u64, side: u8, min_output: u64, extra: Vec<u8> })
return data: VenueResult { minted: u64 LE, usdc_out: u64 LE }  (16 bytes)
accounts: [caller (signer), payer (signer, writable), config = venue PDA, vault, market,
           caller_usdc, fee_to, token_program, system_program]
```

| Action | `amount_in` | `side` | `min_output` | `extra` | Result |
|---|---|---|---|---|---|
| 5 MKT_BUY | USDC already moved into the vault by `veiled` (`out_amount − fee`) | outcome 1..n | min shares | — | `minted` = shares |
| 6 MKT_SELL | shares (the full `out_amount`) | outcome | min USDC | — | pays the net to `caller_usdc` |
| 7 MKT_REDEEM | winning shares | winner | 0 | — | pays 1:1 |
| 8 MKT_REFUND | shares, cancelled market | outcome | 0 | — | pays pro rata from `outcome_collateral` (T-1) |
| 9 LP_ADD | USDC already in the vault | 0 | min LP | — | `minted` = LP units |
| 10 LP_WITHDRAW | LP units | 0 | min USDC | — | pays from the LP pool, after the winner-claim priority window |
| 11 MKT_CREATE | USDC already in the vault | 0 | 0 | `n u8 ‖ close_ts i64 ‖ resolution_deadline i64 ‖ metadata_hash [32]` | creates the Market PDA (the relayer pays rent); `minted` = LP units |

After every action the vault must equal `before − usdc_out`. The venue checks this itself, and `veiled` measures the
same deltas on its own side.

### How MKT_CREATE is bound by the proof (no circuit change, no new argument)
`ext_data_hash` already binds `recipient`, `side` and `min_output`. For action 11, `veiled` reads:
- `recipient` as the 32-byte metadata hash, which must be non-zero (actions 5–10 still require it to be zero);
- `side` as n, from 2 to 4;
- `min_output` as `(close_ts u32) << 32 | resolution_deadline u32`.

The market id is the SDK rule: the low 63 bits of the big-endian `metadata_hash`
(`u64::from_be_bytes(hash[24..32]) & (2^63−1)`), and its PDA is `["market", id LE]`. A relayer that changes the
hash, n or a time changes the ext hash, so the proof fails. The SDK's `planTransact({ create })` builds exactly these
fields (`packages/sdk`, commit "SDK: MKT_CREATE carries …").

The venue's create bounds:
- `close_ts ≥ now + 1 h`;
- `close_ts ≤ now + 366 d`;
- `2 × vote_window + dispute_window ≤ deadline − close_ts ≤ 90 d`.

## Accounts and rent (devnet: (128 + bytes) × 2,575 lamports)

| Account | Seeds | Bytes | Rent | Payer |
|---|---|---|---|---|
| VenueConfig | `["venue"]` | 526 | 0.00168 SOL | admin, once |
| Vault (SPL token) | `["vault"]` | 165 | 0.00075 SOL | admin, once |
| Market | `["market", id u64 LE]` | 472 | 0.00155 SOL | relayer, per MKT_CREATE (recovered by the fee floor) |

`VenueConfig` and `Market` end with `reserved: [u8; 128]`. The resolution, turbo and parlay stages carve new fields
from it, so deployed accounts keep their size. `reserved_space_is_zero_and_sizes_are_fixed` pins 526 and 472.

## V1–V7 (NEAR-PORT §2.2), where they are enforced and tested

| | Enforced | Test (`solana/tests/tests/venue_transact.rs`) |
|---|---|---|
| V1: the spent class comes from the action and the venue account (owner = venue), never from args | `veiled` `transact.rs` precheck and `handle_transact` (owner check, `market_id_of`) | `v1_venue_account_must_be_owned_by_the_venue` |
| V2: `out_kind` from the action, `out_asset` from the account; the return data gives only the amount | `veiled` `venue_action` | `v2_swapping_the_market_fails_the_proof` |
| V3: a USDC note mints only the measured pool increase minus the fee | `veiled` `venue_action` (`increase − fee`, refused if ≤ fee) | `v3_a_proof_claiming_more_than_the_venue_paid_is_refused` |
| V4: a USDC-spending action lowers Pool USDC by exactly `out_amount`, and the vault rises by `out_amount − fee` | `veiled` `venue_action` (`require_eqs` on both deltas) | `v4_a_failed_venue_payout_mints_nothing` |
| V5: the CPI target is the constant `VENUE_PROGRAM_ID` | `veiled` `venue.rs` `cpi_execute` | `v5_venue_program_is_the_constant` |
| V6: return data is read only from the venue | `veiled` `venue.rs` (`get_return_data` program check) | `v6_no_return_data_is_refused` |
| V7: `execute` requires `caller_authority`'s signature | venue `execute.rs` | `v7_the_venue_checks_the_authority_signature` |

## Review fixes (2 Dec) and their tests

| | Defect found in review | Fix | Test |
|---|---|---|---|
| F1 | New fields inside `veiled`'s `Config` would have made the live 463-byte devnet account unreadable after the upgrade | `Config` is byte-identical to the base | `f1_devnet_config_account_still_deserializes_byte_for_byte` (the real account, captured from devnet, in `tests/data/devnet-config.json`) |
| F2 | `TransactArgs` gained a field (breaking the live relayer and SDK), and the close time was forced to now + 7 d | Parameters go in the bound ext fields (above); `TransactArgs` is unchanged | `f2_create_parameters_are_bound_by_the_proof`, `f2_created_market_stores_exactly_the_proven_parameters`, `f2_create_bounds_are_refused_at_their_edges_through_veiled`, plus `venue_market.rs` `create_time_bounds_at_their_edges` |
| F3 | The market id used a second sha256 and LE bytes, unlike the SDK | The SDK rule, in both programs | `f3_sdk_market_id_vectors` (three SDK vectors) |
| F4 | The relayer fee was subtracted from shares and LP units on SELL, REDEEM, REFUND and LP_WITHDRAW | The full `out_amount` goes to the venue; the fee comes from the USDC proceeds | `f4_fee_is_never_taken_from_shares_or_lp_units` |
| F5 | A payout to a non-token account booked the change and paid 0 | It is now an error | `venue_market.rs` `payout_to_a_bad_caller_usdc_is_an_error_and_books_nothing` |
| F6 | No room to grow | `reserved: [u8; 128]` | `reserved_space_is_zero_and_sizes_are_fixed` |
| F7 | `withdraw_fees` sent protocol fees to any USDC account the admin named | Only `veiled`'s Treasury USDC | `protocol_fees_go_only_to_the_veiled_treasury` |

## Test counts
`bash scripts/build.sh --no-idl && bash scripts/test.sh`: **126 passed, 0 failed**. This includes:
- the 86 tests from before this stage, unchanged;
- 18 venue-only tests in `venue_market.rs`;
- 21 through-`veiled` tests in `venue_transact.rs`;
- a new perf test.

`cargo test -p veiled-fpmm` and `-p veiled-pyth` pass separately.

## Compute and size (`perf.rs` `venue_actions_fit_one_packet_with_alts`, a v0 transaction with 2 ALTs)

| Action | CU (`veiled` plus CPIs) | Bytes |
|---|---|---|
| MKT_CREATE | 223,887 | 951 |
| MKT_BUY | 224,582 | 951 |
| MKT_SELL | 237,761 | 951 |
| LP_ADD | 222,844 | 951 |

All are under the 1,232-byte packet and the relayer's CU limit. The pm-AMM BUY is 414,551 CU for comparison.
MKT_SELL's bisection (`sell_max_tokens`) is not a CU risk.

## Binaries and deploy cost
- `veiled_venue.so`: **474,232 bytes**. A first deploy needs about 1.22 SOL of program-data rent on devnet.
- `veiled.so`: **714,616 bytes**. The live program data holds **675,704 bytes**, so the upgrade must first run
  `solana program extend` by at least **38,912 bytes** (about 0.1 SOL).

## Deviations from NEAR-PORT and open points
- **Pause.** `PAUSE_TRADING` also stops MKT_SELL. D-8 lists the exits that are never pausable (REDEEM, REFUND,
  LP withdraw, claims, WITHDRAW); SELL is not among them. A paused market's holders can still exit by REDEEM after
  resolution, or by REFUND after a cancel.
- **The resolution stage** adds:
  - vote, dispute and committee instructions;
  - `advance()` settling on use;
  - bond claims;
  - the K-2 bond floor;
  - the R-4 choice (fee pots on cancel).

  The `Market` fields for them (`voting_deadline`, `dispute_deadline`, `bonds[4]`, `total_voters`, `total_bonded`,
  `tally_finalized`, `voted_outcome`) already exist and stay zero until then.
- **`resolve_admin`.** It must become the committee's `admin_resolve` path, so there is one way to set a winner.
- **Upgrade order (one window, back to back).** `Transact` gains four optional accounts (`venue_market`,
  `venue_program`, `venue_config`, `venue_vault`) before the `#[event_cpi]` pair, so the account list of every
  action changes. The relayer builds `transact` from the IDL and fills unused optional accounts with the program-id
  sentinel, so with the new IDL actions 1–4 keep working. The relayer and the program must switch together:
  1. regenerate the IDL and the SDK `program/idl.ts`;
  2. rebuild the API;
  3. extend and upgrade `veiled`, then restart the API at once.

  `TransactArgs` (the instruction data) is unchanged.
- **The relayer and indexer** (`services/api`) do not yet accept actions 5–11 or read venue events. They are the next
  services task, together with SDK instruction builders from the IDL.

## Turbo (Stage 3, W4: N-27 to N-30)

Short pari-mutuel UP/DOWN rounds on a Pyth price, in USDC, bet and claimed privately through `veiled` (actions 12
and 13). Everything turbo-specific is in `src/turbo/` (`constants.rs`, `state.rs`, `events.rs`, `pyth.rs`,
`instructions.rs`, `execute.rs`). The shared files changed only by appending:
- `lib.rs`: `pub mod turbo`, and five instructions at the end of `#[program]`;
- `instructions/execute.rs`: one match arm, 12 | 13 → `turbo::execute::execute_turbo`;
- `constants.rs`: `PAUSE_TURBO = 8`, included in `PAUSE_ALL`;
- `errors.rs`: 25 `Turbo*` variants appended after `Lamports` (one `#[error_code]` enum: Anchor's IDL build refuses
  a second one).

`VenueConfig` (526 B) and `Market` (472 B) are unchanged; `layout_is_fixed` pins both. The venue gained the path
dependency `veiled-pyth` (`no_std`, unchanged).

### Instructions

| Instruction | Who | What |
|---|---|---|
| `set_turbo_feed(symbol, params)` | admin | Creates or replaces `TurboFeed`: Pyth account, feed id, duration (60–3,600 s, 0 = 300 s), `close_window` (60–300 s, ≥ 150 s when the feed id is BTC/USD), enabled. Open rounds keep the values they copied. |
| `open_round(symbol, open_ts)` | anyone (keeper) | Creates `TurboRound`, opener pays the rent. Reads the baseline on chain (below). Refused while `PAUSE_TURBO`. |
| `execute` 12 TURBO_BET | `veiled` | USDC (already in the vault) → stake; fee 50 bps (floor) to the round's `fee_pot`; `minted` = `amount − fee`; `amount ≥ 1,000`; refused from `betting_deadline` on and under `PAUSE_TURBO`. |
| `settle_round` | anyone | Settles from the round's Pyth account (below). |
| `cancel_round` | anyone after `close_ts + close_window`; the admin any time before a settle | `CANCELLED`: every stake refunds. |
| `execute` 13 TURBO_CLAIM | `veiled` | Stake → USDC: `floor(stake × payout_pool / winning_stake)` on `RESOLVED` (winner side only), `stake` on `CANCELLED`, nothing to a loser (`TurboNotWinner`). A side's claims never exceed its stake total (`TurboOverclaim`). Never pausable. |
| `close_round` | anyone | Once nothing is owed (every winning or refunded stake claimed), or 30 days after the settle/cancel: sends what the round still holds (fee pot, payout rounding, and at the timeout any unclaimed stake) to `TREASURY_USDC`, and the rent to the opener. Requires `now > close_ts`. |

Events: `TurboFeedSet`, `RoundOpened` and `RoundSettled` (each with the Pyth account, price, conf, expo and
`publish_time`: the N-32 audit log), `RoundCancelled`, `TurboBet`, `TurboClaimed`, `RoundClosed`.

### Accounts and rent (devnet: (128 + bytes) × 2,575 lamports)

| Account | Seeds | Bytes | Rent | Payer |
|---|---|---|---|---|
| TurboFeed | `["feed", symbol utf8]` | 139 | 0.00069 SOL | admin, once per symbol |
| TurboRound | `["round", sha256(symbol ‖ open_ts i64 LE)]` | 344 | 0.00122 SOL | opener, per round; refunded by `close_round` |

`TurboRound` starts with `asset_id: u64` (the low 63 bits of the big-endian round id, the SDK's `assetIdFromHash`)
right after the discriminator, where `Market.id` sits, so `veiled`'s `market_id_of` reads it unchanged. The venue
loads a round through owner + discriminator and re-derives its PDA from the stored id and bump. The round account is
created by the handler (not Anchor `init`) so that lamports sent to its predictable address beforehand cannot block
the round (`open_survives_a_prefunded_round_address`).

### Open and settle rules

- **Open.** `open_ts > 0`, `open_ts % duration == 0`, `|now − open_ts| ≤ 60` (Clock). The baseline is read from the
  feed's configured account only: key = `TurboFeed.price_account`, owner = the Pyth receiver
  `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`, `veiled_pyth::parse`, then
  `price_no_older_than(now, 60, feed_id, require_full = true)`, `price > 0`, `conf ≤ price/200`. No instruction takes
  a price argument (S-1). `close_ts = open_ts + duration`, `betting_deadline = close_ts − duration/5`.
- **Settle.** The round must be active, `close_ts ≤ now ≤ close_ts + close_window`, and the update in the round's own
  account (copied at open) must be Full, of the round's feed id, with `close_ts ≤ publish_time ≤ close_ts +
  close_window`, `conf ≤ price/200`, the baseline's exponent, and `|close − baseline| ≤ baseline/2`.
  `close > baseline` → UP, else DOWN (a tie goes DOWN). A winning side with no stake → `CANCELLED`.
- **Windows per symbol (devnet, measured in `docs/solana/research/pyth-devnet.md` §2):**

| Symbol | Account | Updates | `close_window` |
|---|---|---|---|
| SOL/USD | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` | every 31–35 s | 60 s (minimum) |
| BTC/USD | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` | every 62–89 s | ≥ 150 s, enforced on chain by its feed id |
| ETH/USD | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` | stale (~15 days) | do not enable; an open is refused anyway (`TurboStalePrice`, tested on the real capture) |

### Through `veiled` (actions 12 and 13)

Additive edits in `programs/veiled`: `ACTION_TURBO_BET`/`ACTION_TURBO_CLAIM`, `is_venue_action` now covers 5–13,
`venue_spends_usdc` includes 12, the side must be 1 or 2 for both (`BadSide`), and the spent/minted classes:
- 12: spends `(1, 1, 0)`, mints `(4, round asset_id, side)` for the venue's `minted` (the net stake);
- 13: spends `(4, round asset_id, side)`, mints `(1, 1, 0)` for the measured pool increase less the fee.

The relayer fee is USDC only: off the bet before the venue (12), out of the measured payout (13); a payout that does
not exceed the fee is refused (`AmountTooSmall`). V1–V7 hold as for 5–11: the round must be venue-owned (V1), the
proof binds the round account and the class (V2), the pool/vault deltas are measured (V3/V4), the CPI target is the
constant (V5), return data only from the venue (V6), and `execute` needs the Authority's signature (V7).
`TransactArgs` and every existing account layout are unchanged; no new `veiled` error.

### Solvency

`vault = Σ market (market_credits + protocol_fees) + Σ open rounds (pool_up + pool_down + fee_pot − paid_out)`,
checked after every step of every turbo test (`turbo_common::check_solvent`), together with the note backing of
each round (unspent kind-4 notes of a side ≤ its unclaimed stake). A round's payouts never exceed its pools
(floor rounding, `paid_out ≤ pool_up + pool_down` checked on every claim), and the close moves exactly what the round
held, so a closed round leaves nothing of its own in the vault.

### Choices where the brief was open (the safer one for user funds)

- **Betting cutoff.** `betting_deadline` stores the SDK/NEAR value (`close − duration/5`) and a bet needs
  `now < betting_deadline`: the stored second is the first refused one, as in `turbo.ts` and NEAR. The brief's
  "`now ≤ betting_deadline`" would accept one more second than the twin.
- **Admin cancel** works only before a settle. Cancelling a settled round with winners partly paid would make the
  refunds exceed what is left.
- **Cancel refunds the stake, not the fee**, as `turboClaimAmount` and NEAR; the fee pot goes to Treasury at close
  (R-4 choice for turbo).
- **Claim timeout: 30 days** after the settle or cancel; then `close_round` sweeps unclaimed stake to Treasury.
  Until then a round with any claim outstanding cannot be closed.
- **No reopening.** `close_round` needs `now > close_ts`, and `open_round` needs `now ≤ open_ts + 60` with
  `duration ≥ 60` (a compile-time assertion), so a closed round id can never be opened again: its losing (or
  already-claimed) notes cannot claim from a new round with the same asset id.
- **Snapshot at open.** The round copies the price account, feed id and window; a later `set_turbo_feed` (or
  disabling the feed) changes only new rounds, and an open round still settles.
- **Exponent.** A close price with another exponent than the baseline's is refused (`TurboExpoMismatch`); the round
  then falls to `cancel_round` and refunds.

### Residual risks

- **Choice of update inside the window.** Any Full update of the configured account published in
  `[close_ts, close_ts + close_window]` settles. Pyth's push-oracle update is permissionless (any newer verified price
  can be posted to the sponsored account), so whoever settles first can choose among the real prices published
  between `close_ts` and the moment they settle, up to the window's end (SOL 60 s, BTC 150 s). The keeper limits this
  by settling on the first update with `publish_time ≥ close_ts` as soon as it lands (or by posting that update
  itself); narrower windows shrink it further.
- **Opener timing.** The opener chooses when, within `open_ts ± 60 s`, to read the baseline (any Full update at most
  60 s old). Bets placed after the open see the baseline, so this moves no value between bettors; it only shifts which
  price the round measures from.
- **Unclaimed stakes are forfeited** to Treasury after 30 days. Stakes whose payout does not exceed the relayer fee
  (bets near the 1,000 minimum) cannot be claimed through the relayer at all.
- **Asset-id collisions.** Two rounds whose round ids share their low 63 bits would let one round's stake notes
  claim from the other. At about 10^5 rounds a year the chance is around 10^-9; a round and a market cannot be
  confused (kind 4 vs kind 6 notes).
- **Observation, out of scope:** `MKT_CREATE` creates the market PDA with a plain `create_account`, which lamports
  pre-sent to the address would block. Turbo avoids this with `create_pda`; the market path may want the same.

### What the keeper (next brief) must do

1. **Open** each enabled symbol's next round at every `duration` boundary: `open_round(symbol, open_ts)` with
   `open_ts` the boundary, sent within ±60 s of it, after a Full update ≤ 60 s old is in the account (SOL: always;
   BTC: wait for one if the last is older). Keep SOL at `close_window = 60`, BTC at ≥ 150; never enable ETH while its
   account is stale.
2. **Settle** on the first update with `publish_time ≥ close_ts`, and land the transaction before
   `close_ts + close_window`. Partial updates are retried, never settled.
3. **Cancel** any round still active after `close_ts + close_window` (`cancel_round` is permissionless then), so
   bettors can refund.
4. **Close** every round once it owes nothing (all winners or refunds claimed), or at 30 days: rent back to the
   keeper, fee pot and rounding to Treasury. Read `RoundOpened`/`RoundSettled` for the audit log.

### Tests

`bash scripts/build.sh --no-idl && bash scripts/test.sh`: **154 passed, 0 failed** (the 126 before this stage plus
28 new):
- `turbo_round.rs`, 18 venue-only tests: feed bounds and admin; the on-chain baseline and its event; open refusals
  (stale and partial baselines, wrong owner, another receiver account, wrong feed id, garbage bytes, conf and
  sign rails, misalignment, ±60 s, wrong round account, disabled, paused, duplicate, and both edges passing); ETH's
  real stale capture; a prefunded round address; bets up to and at the deadline, sides, minimum, `min_output`,
  market/round confusion, V7; pause (open and bets stop, settle/claim/close go on); settle before close, a price
  published early or late, a call after the window, other accounts, Partial, exponent, conf and move rails, the
  last second of the window; UP, DOWN, tie → DOWN, no winners → CANCELLED, no bets; BTC's 150 s window; cancel
  rules; win, lose, partial claims, overclaim, zero claim, a payout to someone else's account; close (outstanding
  claims, wrong opener or Treasury, sweep, rent back, no reopening, empty round, the 30-day timeout); the SDK
  vectors on the host functions, on fees and claims, and on four whole rounds through to the close; markets and
  rounds sharing the vault; the account layouts. Solvency is checked after every step.
- `turbo_transact.rs`, 10 through-`veiled` tests: bet → settle → claim (half, then the change; the replay refused
  by its nullifier; a losing note dead after the close); refunds on cancel; the relayer fee rules; sides and
  `min_output`; a losing note sent as the winning side (proof fails); V1, V2 and V4 for both actions; pause;
  CU and size with ALTs.
- One existing assertion changed: `transact.rs` `bad_action_side_reveal_recipient_combinations` used action 12 as
  "an action this program does not know". It now uses 14 (parlay, still unknown → `BadAction`), and also checks
  that 12 and 13 without venue accounts are `MissingMarketAccounts`.

SDK (`packages/sdk`): `npx tsc --noEmit` clean, `npx vitest run` **100 passed** (9 files), including the new
`venue-turbo-vectors.test.ts` and the turbo cases in `venue-planner.test.ts`.

### Compute and size

| Instruction | CU | Transaction bytes |
|---|---|---|
| `open_round` | 17,494 | 398 (legacy) |
| `settle_round` | 7,270 | 283 (legacy) |
| `close_round` | 11,636 | 383 (legacy) |
| TURBO_BET via `execute` (venue only) | 12,010 | |
| TURBO_CLAIM via `execute` (venue only) | 13,528 | |
| TURBO_BET through `veiled` (v0, global ALT + `[VENUE, VENUE_CONFIG, VENUE_VAULT, round]`) | 212,160 | 951 |
| TURBO_CLAIM through `veiled` (same) | 214,001 | 951 |

A legacy `transact` for 12 or 13 is 1,253 bytes, so, like actions 5–11, it needs the v0 transaction with ALTs.

### Binaries

- `veiled_venue.so`: **618,632 bytes** (Stage 1: 474,232; the Pyth parser, sha256 and five instructions). A first
  deploy needs about 1.59 SOL of program-data rent on devnet.
- `veiled.so`: **714,968 bytes** (Stage 1: 714,616). Against the live 675,704-byte program data the upgrade must
  `solana program extend` by at least **39,264 bytes** (about 0.1 SOL).

### Merge notes (with `port/resolution`)

- **Error codes.** The turbo variants are 6044–6068 here (`TurboBadSymbol` … `TurboClaimsOutstanding`), appended after
  `Lamports` (6043). Resolution also appends to `VenueError`; whichever branch merges second keeps its variants
  after the other's, so its codes shift by the other's count. Tests name errors, not numbers, so they need no edit;
  regenerate the IDL and any client error map after the merge.
- `PAUSE_TURBO = 8` is the only change to `constants.rs` besides `PAUSE_ALL`; no `reserved` byte is used.
- `instructions/execute.rs`: the turbo arm sits before `_ => BadAction`; resolution's `advance()` runs only on the
  market actions, so the two edits do not overlap.

### SDK

`planTransact` plans 12 and 13 (`packages/sdk/src/wallet.ts`): side 1|2, `minOutput` 0, 12 spends USDC and mints
`(4, asset_id, side)` with `outAmount − fee ≥ TURBO_MIN_TRADE`, 13 spends `(4, asset_id, side)` and mints USDC with
`outAmount > 0`. An optional `round: { symbol, openTs }` pins `marketId` and `market` to that round. 14–15 still throw
`UnsupportedAction`. `packages/sdk/test/vectors/turbo.json` holds the shared vectors (round ids, fees, deadlines,
winners, payouts, claims, four whole rounds); `test/venue-turbo-vectors.test.ts` checks them against `turbo.ts` and
`turbo_round.rs` `sdk_vectors_*` replays them on the program. The SDK README line "Actions 12–15 … reject" is now
stale (outside this brief's files).
