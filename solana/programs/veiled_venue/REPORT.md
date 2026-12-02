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
- **Pre-funded addresses (fixed 3 Dec).** Market and round addresses are predictable. A market's address is public
  once its metadata is posted, so anyone could send about 0.0009 SOL there first, and a plain `create_account`
  would then fail for that market forever. `MKT_CREATE` and `open_round` share `pda::create_pda`, which tops up,
  allocates and assigns an account that already holds lamports. Tests: `create_survives_a_prefunded_market_address`
  and `open_survives_a_prefunded_round_address`.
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

# Resolution (Stage 2, W3: NEAR-PORT N-18 to N-24)

Markets now resolve by bonded vote, dispute and committee, as on NEAR, with the clock applied on use. The code is in
`src/advance.rs` (the pure state machine), `src/instructions/{resolution,votes,committee}.rs`, and the new accounts
in `src/state.rs`. `execute`'s ABI (I-1) and `solana/programs/veiled/` are unchanged.

## Instructions

Every resolution instruction first runs `advance` on the market (settle on use, N-22) and emits what it did. All of
them take `config` (`["venue"]`) and the `market` (`["market", id]`, writable), except `set_committee`. Every bond
moves in USDC through the SPL Token program: between the signer's own USDC account (owner and mint checked) and the
vault (`["vault"]`, checked against the config). Each transfer is checked against the vault balance before and after.

| Instruction | Signer | Other accounts | What it does |
|---|---|---|---|
| `close_market` | anyone at or after `close_ts`; before it, the admin, or the trading closer on a market not withdrawn from early close | | Writes CLOSED (before `close_ts`: moves `close_ts` to now, `FLAG_EARLY_CLOSE`, `TradingClosed`) |
| `close_trading(evidence ≤ 300 B)` | the admin, or the trading closer on a market not withdrawn from early close | | NEAR `close_trading`: ends trading now on an ACTIVE market before `close_ts`; emits `TradingClosed` with the evidence. Works while paused |
| `set_early_close(allowed)` | admin | | NEAR `set_early_close`: withdraws a market from (or reopens it to) early close by the trading closer |
| `admin_resolve(winner)` and `resolve_admin(winner)` | admin | | **One handler, one accounts struct** (`ResolveAdmin`). (a) NEAR `governance_resolve`: writes the committee's decision, and refuses any other outcome. (b) A market nobody has bonded a vote on, once trading is over (Stage 1's curated path). Once a bonded vote exists, refused with `VoteInProgress`. Both cases go through `advance::resolve`, the only code that writes RESOLVED |
| `cancel_market` | anyone, when the clock has cancelled the market; otherwise the admin, and only before any bonded vote | | Opens REFUND (T-1) |
| `vote_outcome(outcome, evidence ≤ 300 B)` | any wallet (pays the Vote rent) | `vote` (init), `voter_usdc`, `vault`, token and system programs | NEAR `vote_outcome`. Open from `close_ts` (no `close_market` needed) to `resolution_deadline`. The bond is `max(vote_bond, ceil(market_credits × bond_floor_bps / 10,000))` (K-2). The first vote opens the window: `voting_deadline = now + vote_window`, `dispute_deadline = voting_deadline + dispute_window`. A window that closed short of `min_voters` reopens with the next vote (NEAR `:538`). One vote per voter per market (`AlreadyVoted`) |
| `finalize_votes` | anyone | | NEAR `finalize_votes`: counts a vote whose window closed with its quorum. Optional |
| `dispute_resolution(outcome)` | any wallet | `disputer_usdc`, `vault`, token program | NEAR `dispute_resolution`, one per market, from the count to `dispute_deadline`, for another outcome. Bond = `dispute_bond_multiplier × total_bonded` exactly |
| `confirm_resolution` | anyone | | NEAR `confirm_resolution`: final once the dispute window passed undisputed. Optional |
| `settle_market` | anyone | | Writes the stage the clock has reached. Return data: the status byte |
| `set_committee(members, quorum)` | admin (pays the rent the first time) | `committee` (`["committee"]`, init_if_needed), system program | NEAR `set_committee` / `check_committee`: 1–15 distinct members, `n/2 < quorum ≤ n`. The quorum is mirrored into `cfg.committee_quorum` |
| `initiate_escalation` | anyone | | NEAR `initiate_escalation`: sends a dispute to the committee now. The committee has `disputed_timeout` from then |
| `committee_vote_resolve(outcome)` | a committee member (pays the CommitteeVote rent) | `committee`, `cvote` (init) | One vote per member per market, on an escalated market not yet decided |
| `finalize_committee_vote` | anyone | `committee`; remaining accounts: the CommitteeVote PDAs to count | NEAR `finalize_committee_vote`. Each account must be owned by the program, deserialize as CommitteeVote, sit at its PDA, belong to this market, and appear once. Votes of members no longer on the committee are skipped. One outcome needs `quorum` votes and no tie (`NoQuorum`, `NoMajority`). Writes `committee_outcome`, `committee_at` and `FLAG_COMMITTEE_FINALIZED`; the next touch resolves |
| `claim_voter_bond` | the voter (gets the rent) | `vote` (closed to the voter), `voter_usdc`, `vault`, token program | Final market only (`NotFinal`). Cancelled: the bond. Winning vote: bond + K-2 share + the resolver reward if it is the resolver's vote. Losing vote: 0. The Vote account is always closed, so a second claim fails |
| `claim_dispute_bond` | the disputer | `disputer_usdc`, `vault`, token program | Cancelled: the bond. Won: bond + K-2 share (+ the reward if nobody voted that outcome). Lost: `LosingDispute`. Once (`AlreadyClaimed`) |
| `close_committee_vote` | the member (gets the rent) | `cvote` (closed) | Final market only |
| `execute` actions 5–10 | unchanged | unchanged | Run `advance` after loading the market, so a REDEEM, REFUND or LP_WITHDRAW needs no crank first. BUY, SELL and LP_ADD are refused from `close_ts` on (`MarketEnded`), even if nobody wrote CLOSED. MKT_REDEEM still pays only on RESOLVED, MKT_REFUND only on CANCELLED |

Config changes (timelocked): `bond_floor_bps` (new, ≤ 10,000; `initialize` writes 100). `propose_config` now refuses
`committee_quorum`: the quorum belongs to the committee it counts, and `set_committee` checks both together.

## The state machine (`advance`, pure: market, config, clock in; market out)

| # | From | To | When | Event |
|---|---|---|---|---|
| — | ACTIVE or CLOSED | PENDING_RESOLUTION | first `vote_outcome` (from `close_ts`) | `Voted` |
| 1a | PENDING_RESOLUTION | PENDING_FINALIZATION | `now > voting_deadline`, `total_voters ≥ min_voters`, one outcome holds the most bond | `VotesCounted` |
| 1b | PENDING_RESOLUTION | DISPUTED, with the committee (tier 2, `FLAG_VOTE_TIE`) | as 1a, but the top bond is tied | `VotesCounted(0)`, `Escalated(tie)` |
| — | PENDING_FINALIZATION | DISPUTED | `dispute_resolution`, until `dispute_deadline` | `Disputed` |
| 2 | PENDING_FINALIZATION | RESOLVED (by votes), `resolved_at = dispute_deadline + 1` | `now > dispute_deadline`, no dispute | `Resolved(votes)` |
| — | DISPUTED, tier 0 | DISPUTED, tier 2 | `initiate_escalation` | `Escalated(manual)` |
| 3a | DISPUTED with a committee decision | RESOLVED (by dispute if the disputer proposed it, else by committee), `resolved_at = committee_at` | the next touch after `finalize_committee_vote` | `Resolved` |
| 3b | DISPUTED, tier 0 | DISPUTED, tier 2, `escalated_at = disputed_at + disputed_timeout` | `now > disputed_at + disputed_timeout` (T-2: to the committee first) | `Escalated(timeout)` |
| 3c | DISPUTED, tier 2, undecided | CANCELLED | `now > escalated_at + disputed_timeout` | `Cancelled(committee timeout)` |
| 4 | ACTIVE, CLOSED or PENDING_RESOLUTION | CANCELLED | `now > resolution_deadline`, unless a vote window is still open (it closes first, and a counted vote is never cancelled) | `Cancelled(deadline)` |
| — | ACTIVE or CLOSED, no bonded vote | RESOLVED (by admin) or CANCELLED | `admin_resolve` / `cancel_market` by the admin | `Resolved(admin)` / `Cancelled(admin)` |

One pass applies every step the clock has reached (for example 1a then 2, or 3b then 3c), and a second pass at the
same time changes nothing. RESOLVED and CANCELLED never move. A client can show the live stage by running
`veiled_venue::advance::advance` on a copy of the account.

**K-2 split, fixed at resolution.** W is the winning stake: the bonds on the winner, plus the dispute bond if the
disputer proposed it. L is everything else bonded (losing votes, and a losing dispute).
- **W > 0.** Each winning bond claims `bond + floor(bond × L / W)`. When the whole of W has claimed, the rounding
  dust left in `bond_pool` goes to the protocol fee pot.
- **Resolver reward (W > 0).** `floor(protocol_fees × resolver_reward_bps / 10,000)` moves from `protocol_fees` to
  `market.resolver_reward`, out of reach of `withdraw_fees`. The resolver is the first bond on the winner (the Vote's
  `first` flag); if no vote was on the winner, it is the disputer who proposed it.
- **W = 0** (nobody bonded the winner). L goes to the protocol fee pot (NEAR sent it to the treasury), and there is
  no reward.

Vault solvency is now Σ over markets of (`market_credits + protocol_fees + bond_pool + resolver_reward`) = the vault
balance. `Env::check_venue_books` checks it after every step of every resolution test.

## New accounts, carved fields and rent (devnet: (128 + bytes) × 2,575 lamports)

| Account | Seeds | Bytes | Rent | Payer, recovered by |
|---|---|---|---|---|
| Vote | `["vote", market, voter]` | 404 (outcome, first, bond, reward, voted_at, evidence ≤ 300 B) | 0.00137 SOL | the voter; returned when `claim_voter_bond` closes it (a losing vote too) |
| CommitteeVote | `["cvote", market, member]` | 83 | 0.00054 SOL | the member; returned by `close_committee_vote` once final |
| Committee | `["committee"]` | 535 (quorum, ≤ 15 members, updated_at, 32 reserved) | 0.00171 SOL | the admin, once (reused by later `set_committee`) |

The sizes stay **526 / 472**, pinned by a `const` assert in `state.rs` and by tests. The fields are carved from
`reserved`:
- `VenueConfig` (5 of its 128 bytes): `bond_floor_bps: u16`, and an `Option<u16>` appended to `TimelockedUpdate`.
  On a Stage 1 account the new option tag reads from the first old reserved byte (0 = None). `reserved` is now
  `[u8; 123]`.
- `Market` (93 bytes): `disputer`, `dispute_bond`, `disputed_at`, `dispute_outcome`, `dispute_claimed`,
  `escalation_tier`, `escalated_at`, `committee_outcome`, `committee_at`, `resolved_by`, `bond_pool`,
  `resolver_reward` and `win_claimed`. `reserved` is now `[u8; 35]`.
- **Deploy note.** A config written by Stage 1 reads `bond_floor_bps = 0`, so the floor is off until the admin
  proposes and applies `bond_floor_bps: Some(100)`. Do that in the upgrade window.

## R-4: fee pots on cancel. Choice: keep NEAR's behaviour (no fee refund)
A cancel refunds traders by collateral (T-1) and returns every bond in full. The fee pots are not refunded:
- Fees were charged for trades that were executed.
- Private notes cannot be attributed to traders, so a pro-rata fee refund has no fair key.
- The protocol fees may already have been withdrawn (`withdraw_fees` works on an open market; F7 test).
- The creator and LP fees belong to the LPs, who withdraw them with LP_WITHDRAW.

## Choices where the brief left room (the safer one for user funds)
- **Collateral for the bond floor** is `market_credits`, which does not change after trading ends. All bonds on a
  market are therefore equal.
- **Rounding:**
  - the bond floor rounds up;
  - shares of the losing bonds and the reward round down;
  - dust goes to the protocol pot, never to a claimant.
- **A tie goes to the committee** (R-5). It never goes to the lower outcome.
- **The admin's hand.**
  - `admin_resolve` and `cancel_market` are refused once a bonded vote exists. The only exception is writing a
    committee decision.
  - So the admin cannot override bonded voters, and cannot cancel to dodge a slash.
- **A dispute bond is taken exactly** at the minimum, so no excess is ever stuck.
- **Early close is allowed by default** (per-market opt-out). This keeps Stage 1's rule for markets already
  deployed.
- **`committee_vote_resolve` and `finalize_committee_vote`** report `CommitteeDecided` before settling.

## Test counts
- `bash scripts/build.sh --no-idl && bash scripts/test.sh`: **151 passed, 0 failed**.
  - This is the 126 earlier tests plus 25 new ones in `venue_resolution.rs`.
  - `venue_market.rs` `reserved_space_is_zero_and_sizes_are_fixed` now checks that the remaining reserved bytes are
    zero. The 526 / 472 pins are unchanged.
- `cargo test -p veiled-venue --lib`: **13 passed**. These are unit tests of `advance`: one or more per transition
  (1a, 1b, 2, 3a, 3b/3c, 4), plus ties, the K-2 split and dust, and the bond floor.

What `venue_resolution.rs` covers:
- **NEAR paths:**
  - the lifecycle;
  - the reopened window and a raised quorum;
  - the legacy dispute deadline (unit test);
  - views;
  - a REDEEM that settles, and a REDEEM refused in the dispute window;
  - a dispute without `finalize_votes`, and a late dispute;
  - the resolver reward, including a change to its bps;
  - the deadline cancel and refund;
  - an open vote at the deadline;
  - a short quorum refund;
  - T-2 timeout → committee → cancel, and the committee past its time limit;
  - a committee decision for and against the disputer;
  - a paid disputer's double claim;
  - committee rotation and `set_committee` bounds;
  - the evidence bound;
  - the `close_trading` suite.
- **Also:**
  - a tied vote, and a committee split (`NoMajority`);
  - forged, repeated or foreign CommitteeVotes;
  - slashing sums and the dust sweep;
  - W = 0;
  - the K-2 floor and its rounding;
  - rent returned on a losing claim;
  - unauthorized callers;
  - a double vote and a double claim, and claims before final;
  - sizes;
  - Stage 1 `VenueConfig` (with and without a pending update) and `Market` values, serialized from the base
    commit's layout, read with the new one. `settle_market` runs on such a market.
- `cargo clippy -p veiled-venue --all-targets`: no new warnings. The 4 it reports are all in Stage 1 lines.

## Deviations from NEAR
- **Time** is unix seconds, not ticks.
- **The resolver reward is pulled, not pushed.**
  - It is set aside on the Market at resolution, then credited to the resolver's Vote and paid by
    `claim_voter_bond` (or `claim_dispute_bond`).
  - It cannot be written to the Vote at resolution: settle on use runs in instructions that do not carry that
    account.
- **Losing bonds go to the winning side pro rata** (K-2), not to the treasury. They go to the protocol fee pot only
  when nobody bonded the winner.
- **A losing vote's claim** pays 0 and closes the Vote for its rent. NEAR returned an error.
- **A tied vote** goes to the committee (R-5). NEAR's `vote_winner` picked the lowest tied outcome.
- **T-2.** A dispute timeout escalates to the committee, which gets another `disputed_timeout`. NEAR cancelled at the
  timeout.
- **`governance_resolve`** is `admin_resolve` (admin only). `settle_market`, or any touch, applies the same decision
  permissionlessly.
- **Committee votes** are PDAs counted from remaining accounts. NEAR used an in-state list. As on NEAR, only current
  members count.
- **Early close** is allowed unless the admin withdraws the market. NEAR opted in per market. The admin may always
  close early.
- **Trading** ends at `close_ts` by itself (`MarketEnded`). Stage 1 waited for `close_market`.

## Residual risks
- `total_voters` is a `u8`, so a market takes at most 255 votes (`TooManyVoters`).
  - Someone could fill a market with wrong votes. Each costs a bond that is slashed if it loses, and the vote can
    still be disputed and sent to the committee.
- `withdraw_fees` before resolution lowers the resolver's reward. It is a share of the fees present at resolution.
- On devnet the committee is operator keys (NEAR-PORT N-21). That must be disclosed.
- The IDL was not regenerated (`--no-idl`). The SDK and indexer need the new instructions, events and accounts from
  it.
