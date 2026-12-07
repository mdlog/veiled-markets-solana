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
| `set_creation_fee(fee)` | admin | Immediate (no timelock): what each new market pays into its fee pot, `≤ MAX_CREATION_FEE` (100 mUSDC; `BadConfig`). `initialize` writes 5 mUSDC; 0 = no fee. Emits `CreationFeeSet` |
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
| 10 LP_WITHDRAW | LP units | LP class: 0 regular, 1 founder | min USDC | — | pays from the LP pool, after the winner-claim priority window; a founder unit also takes its part of the unpaid creator fees |
| 11 MKT_CREATE | USDC already in the vault | 0 | 0 | `n u8 ‖ close_ts i64 ‖ resolution_deadline i64 ‖ metadata_hash [32]` | creates the Market PDA (the relayer pays rent); `amount_in ≥ creation_fee + min_liquidity` (`BelowMinLiquidity`); `creation_fee` goes to `protocol_fees`, the rest is the liquidity; `minted` = LP units = `amount_in − creation_fee`, all founder units (`founder_lp`) |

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

`VenueConfig` and `Market` end with `reserved: [u8; 128]`. The resolution, turbo and multi stages carve new fields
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
  "an action this program does not know". It now uses 14 (multi, still unknown → `BadAction`), and also checks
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
| `claim_voter_bond` | the voter (gets the rent) | `vote` (closed to the voter), `voter_usdc`, `vault`, token program | Final market only (`NotFinal`). Cancelled: the bond. Winning vote: bond + K-2 share + its share of the resolver reward (`advance::voter_reward`). Losing vote: 0. The Vote account is always closed, so a second claim fails |
| `claim_dispute_bond` | the disputer | `disputer_usdc`, `vault`, token program | Cancelled: the bond. Won: bond + K-2 share + its share of the resolver reward (all of it if nobody voted that outcome). Lost: `LosingDispute`. Once (`AlreadyClaimed`) |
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
  `market.resolver_reward`, out of reach of `withdraw_fees`. Every winning bond (votes, and the dispute when it
  proposed the winner) shares it by stake (economics stage; it used to go to the first bond): a claim of stake `s`
  takes `floor(resolver_reward × s / (W − win_claimed))` and the claim that brings `win_claimed` to W takes the rest,
  so the claims pay it exactly, each at least `floor(R × s / W)`, in any order. The Vote's `first` flag is kept as a
  record and decides nothing.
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
- The LP fees belong to the LPs and the creator fees to the founder LP units (the creator's own); both are withdrawn
  with LP_WITHDRAW.
- The creation fee (economics stage) is in `protocol_fees` too, so a market created only to be cancelled still pays
  it to the Treasury.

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
- **The resolver reward is pulled, not pushed, and shared.**
  - It is set aside on the Market at resolution; each winning bond's `claim_voter_bond` (or `claim_dispute_bond`)
    takes its share by stake. NEAR paid it all to one resolver.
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
- `withdraw_fees` refuses a market that is not final (`NotFinal`, after settling on use): the voters' reward is a share
  of the fee pot present at resolution, so the pot cannot leave before it is set aside.
- On devnet the committee is operator keys (NEAR-PORT N-21). That must be disclosed.
- The IDL was not regenerated (`--no-idl`). The SDK and indexer need the new instructions, events and accounts from
  it.

# Multis (Stage 4, NEAR-PORT N-33 to N-38)

Combined bets of 2–4 legs against a house pool (a parlay elsewhere; the code keeps that name), ported from NEAR
`parlay.rs` and bought and claimed privately
through `veiled` (actions 14 and 15). Everything multi-specific is in `src/parlay/` (`constants.rs`, `math.rs`,
`state.rs`, `events.rs`, `execute.rs`, `instructions.rs`). The shared files changed only as the brief allows:
- `lib.rs`: `pub mod parlay`, and eight instructions appended at the end of `#[program]`;
- `instructions/execute.rs`: one match arm, 14 | 15 → `parlay::execute::execute_parlay`. `lp_add` now also takes
  the slot (see K-1 below);
- `market_ops.rs`: `lp_add` calls `m.snapshot(slot)` before it moves the reserves;
- `constants.rs`: `PAUSE_PARLAY = 16`, included in `PAUSE_ALL`;
- `errors.rs`: 22 variants appended after `VoteInProgress` (6091): `ParlayDisabled` (6092) … `ParlayTicketOpen` (6113);
  the economics stage appends `ParlayLegOddsTooLow` (6133) and `ParlayLegExposure` (6134) at the end;
- `state.rs`: `Market.parlay_leg: bool` and `Market.parlay_leg_cap_bps: u16`, carved from `reserved` (35 → 32 bytes).
  `Market` stays 472 B and `VenueConfig` 526 B.

## Accounts and rent (devnet: (128 + bytes) × 2,575 lamports)

| Account | Seeds | Bytes | Rent | Payer |
|---|---|---|---|---|
| ParlayGlobals | `["parlay"]` | 110 | 0.00061 SOL | admin, once (`init_parlay`) |
| Ticket | `["ticket", ticket_id]` | 218 | 0.00089 SOL | the relayer (`execute`'s payer), per ticket; returned by `close_ticket` |

- `ParlayGlobals`: `enabled`, `pool`, `exposure`, `fees` (the win-fee pot for Treasury), `min_stake`, `max_payout`,
  `fee_bps`, `default_leg_cap_bps`, `max_combined_odds_bps`, `tickets`, `active_tickets`, `leg_margin_bps`,
  `leg_exposure_cap_bps` (both carved from the reserve, see "House margin and aggregate cap"), 28 reserved bytes.
- `Ticket`: `asset_id: u64` first after the discriminator (the low 63 bits of big-endian bytes 24..32 of the id, the
  SDK's `assetIdFromHash`), where `Market.id` sits, so `veiled`'s `market_id_of` reads it unchanged. Then the id,
  bump, `n`, four `(market_id, outcome, odds_bps)` legs, `stake`, `payout`, `combined_odds_bps`, the `fee_bps` it was
  bought at, `status`, `claimed`, created/settled times, the creation slot, the rent `payer`, `exposure_booked`
  (true when the buy added the payout to its legs' `parlay_exposure`; false on tickets from before), 15 reserved bytes.
- `ticket_id = sha256(id_1 u64 LE ‖ outcome_1 ‖ … ‖ id_n LE ‖ outcome_n ‖ nf1)`, `nf1` = the buy's first nullifier.
- The ticket is created by the handler with the top-up, allocate and assign pattern (not Anchor `init`), so lamports
  sent to its predictable address cannot block the buy (`parlay_buy_survives_a_prefunded_ticket_address`, venue
  alone and through `veiled`).
- Every account is loaded through owner, discriminator and the PDA re-derived from its stored seeds and bump; a wrong
  account is `ParlayBadGlobals`, `ParlayBadTicket` or `MarketMismatch` (never a raw cast).

## Instructions

| Instruction | Who | What |
|---|---|---|
| `init_parlay(params)` | admin | Creates `ParlayGlobals` (once). |
| `set_parlay_config(params)` | admin | `min_stake > 0`, `max_payout > 0`, `fee_bps ≤ 1,000`, `10,000 < max_combined_odds_bps ≤ 10,000,000`, `1 ≤ default_leg_cap_bps ≤ 10,000`, `enabled`. Else `BadConfig`. |
| `fund_parlay_pool(amount)` | admin | From the admin's own USDC account into the vault (vault delta checked); `pool += amount`. |
| `withdraw_parlay_pool(amount)` | admin | To `TREASURY_USDC` only; `0 < amount ≤ pool` and the pool left must hold 110 % of the exposure (`ParlayPoolReserved`). |
| `withdraw_parlay_fees` | admin | Sweeps the whole fee pot to `TREASURY_USDC`. |
| `set_parlay_leg(approved, cap_bps)` | admin | Approves a market as a leg; `cap_bps ≤ 10,000`, 0 = the default cap. |
| `set_parlay_risk(leg_margin_bps, leg_exposure_cap_bps)` | admin (`set_parlay_config`'s accounts) | The house margin per leg (`≤ 2,000`) and the aggregate cap per leg market (`≤ 10,000` bps of depth, 0 = none). Else `BadConfig`. `set_parlay_config` leaves both as they are. |
| `execute` 14 PARLAY_BUY | `veiled` | Below. Refused under `PAUSE_PARLAY` or while disabled. |
| `execute` 15 PARLAY_CLAIM | `veiled` | Below. Never pausable. |
| `settle_ticket` | anyone | Settles an ACTIVE ticket from its legs (writable, in order): LOST frees its exposure, CANCELLED keeps only the stake owed; a booked ticket's payout leaves each leg's `parlay_exposure`. |
| `close_ticket` | anyone | Once the ticket is claimed or LOST, closes it; the rent goes to the stored payer only. |

Events: `ParlayPlaced`, `ParlaySettled` (ticket, legs, leg states, stake, payout, status, paid, fee, pool, exposure),
`ParlayConfigSet`, `ParlayRiskSet` (margin, aggregate cap), `ParlayPoolChanged`, `ParlayLegSet`, `TicketClosed`.

## PARLAY_BUY and PARLAY_CLAIM

- **Accounts.** `execute`'s `market` is the Ticket. The remaining accounts are `[ParlayGlobals (writable), leg 1 … n]`.
  Buy legs must be writable (`ParlayLegAccounts` otherwise): the buy adds its payout to each leg's
  `parlay_exposure`. Claim and `settle_ticket` legs are writable (each is settled on use and written back).
- **Buy.** `amount_in` = stake, `side` = n (2–4), `min_output` = minimum payout, `extra = nf1 ‖ outcome_1 … outcome_n`.
  Order: pause, enabled, `stake ≥ min_stake`, n, `extra` length, leg count; per leg: the market (PDA), not a duplicate,
  approved, ACTIVE and `now < close_ts`, writable; then the pricing checks in the SDK's order (outcome, leg odds, the
  odds after the margin, combined odds, slippage, max payout, pool capacity, leg cap, aggregate cap). The ticket
  account must be the PDA of the id the venue computes from the leg accounts' ids, the outcomes and `nf1`
  (`ParlayBadTicket`), and empty and system-owned (`ParlayTicketExists`). Then `pool += stake`, `exposure += payout`,
  each leg's `parlay_exposure += payout`, and `minted = payout` (the kind-5 note).
- **Claim.** `amount_in` must be the whole payout (`ParlayWrongAmount`: a split ticket note claims nothing), side 0,
  `min_output` 0, no `extra`. An ACTIVE ticket is settled on use: a lost leg is `TicketLost` (final even while
  another leg is pending), a pending one `ParlayNotFinal`. WON pays `payout − fee` and keeps the fee in the pot
  (`pool −= payout`, `exposure −= payout`, `fees += fee`). CANCELLED pays the stake back, no fee. Once
  (`ParlayAlreadyClaimed`). A ticket settled by `settle_ticket` is claimed with or without its legs. Settling on use
  releases a booked ticket's payout from its legs, as `settle_ticket` does (once: only ACTIVE → settled releases).
- **Settlement rule** (NEAR `settle_status`): any leg lost → LOST; else any pending → ACTIVE; else any cancelled →
  CANCELLED; else WON. A leg is cancelled when its market is (by the admin, or past its resolution deadline: the
  claim's settle on use writes that cancellation).

## Through `veiled` (actions 14 and 15)

| Action | Spends | Mints | Leg binding |
|---|---|---|---|
| 14 PARLAY_BUY | `(1, 1, 0)` USDC | `(5, ticket asset_id, 0)`, amount = payout | `recipient` byte i = outcome of leg i (1–4), the rest 0; `side` = n (2–4); `ext.market` = the Ticket PDA |
| 15 PARLAY_CLAIM | `(5, asset_id, 0)`, the whole note | `(1, 1, 0)` USDC: what the pool measured, less the relayer fee | `recipient` 0, `side` 0, `min_output` 0 |

- The proof binds `ext.market` (the ticket), `recipient` (outcomes), `side` (n), `min_output` (minimum payout) and
  `nf1`. Before the CPI, `veiled` reads each leg's id (`market_id_of`), recomputes `sha256(legs ‖ nf1)` and requires
  the ticket account to be its PDA (`ParlayTicketMismatch`), so a relayer can swap no leg, outcome or order. After the
  CPI it checks the created ticket is the venue's and its asset is that id's.
- The remaining accounts must all be owned by the venue (V1, `BadVenueAccount`): exactly `1 + n` for 14, 1–5 for 15.
- The relayer fee is USDC only (F4): out of `out_amount` before the venue for 14 (`stake = out_amount − fee`), out of
  the measured proceeds for 15 (they must exceed it). V3/V4 measure the pool and the vault as for 5–13.
- Only MKT_CREATE and PARLAY_BUY may carry a non-zero `recipient` among 5–15. `TransactArgs` and every existing
  layout are unchanged; `tests/tests/transact.rs` now uses action 16 as "an action this program does not know".

## K-1

Legs are priced on `snap_reserves` when `snap_slot` is the current slot, else on the live reserves. `Market::snapshot`
runs on MKT_BUY, MKT_SELL and now LP_ADD, so a trade or an LP add earlier in the same slot moves neither a leg's odds
nor its depth (the leg cap) for a multi bought in that slot (`k1_*` tests: refused in the add's slot, accepted the
next). Market creation sets the snapshot to the opening reserves.

## Pricing and payout (NEAR integer for integer)

- `odds_i = Σ_k (W / r_k) × 10,000 / (W / r_i)` with `W = 10^30`, `r` floored at 1; above 1× and at most 100×
  (`MAX_LEG_ODDS` 1,000,000 bps). Each leg is then sold at `odds'_i = odds_i × (10,000 − leg_margin_bps) / 10,000`,
  floored; `odds'_i ≤ 10,000` is `ParlayLegOddsTooLow`. Combined: fold `acc × odds' / 10,000`, at most
  `max_combined_odds_bps` (default and ceiling 1,000×). `payout = stake × combined / 10,000`, at most `max_payout`.
- Capacity: `(pool + stake) × 10,000 ≥ (exposure + payout) × 11,000` (`SAFETY_BPS`).
- Leg cap: `payout × 10,000 ≤ min_i(depth_i × cap_i)`, `depth = n × min(reserves)`, `cap_i` = the market's
  `parlay_leg_cap_bps` or the default (100 bps = 1 %).
- Aggregate cap (when `leg_exposure_cap_bps > 0`): `parlay_exposure_i + payout ≤ depth_i × leg_exposure_cap_bps /
  10,000` (floored) for every leg, else `ParlayLegExposure`; checked after the leg cap.
- Fee: `floor(payout × fee_bps / 10,000)`, default 200 bps, on wins only. Every quantity is `u128`, checked, floored.
- `math.rs` is pure and is the SDK twin (`packages/sdk/src/venue/parlay.ts`) step for step; the shared vectors
  (`packages/sdk/test/vectors/parlay.json`, 46 buys covering every refusal plus claims and settlements, generated
  from `parlay.ts`) are replayed by vitest, by the venue's host math and by PARLAY_BUY on LiteSVM.

### Deviations from NEAR (the safer choice where the brief was open)
- **The fee is fixed at buy** (`Ticket.fee_bps`). NEAR read the current fee at claim, so a later fee change could
  reprice a ticket already sold. The fee is capped at 10 %.
- **Funding is admin-only**, from the admin's own USDC account. NEAR let anyone fund.
- **Per-market leg caps** (`set_parlay_leg`) on top of NEAR's single cap; the bound is the tightest leg's
  `depth × cap`. With no per-market cap this is NEAR's `cap × depth of the thinnest leg`. The SDK twin takes an
  optional `capBps` per leg.
- **Approved legs only** (`Market.parlay_leg`); NEAR accepted any active market.
- **The fee pot is separate** (`fees`), swept to Treasury by `withdraw_parlay_fees`; it is not pool capital.
- **Withdrawals go to `TREASURY_USDC` only** and leave 110 % of the exposure.
- **`close_ticket`** returns a finished ticket's rent to the relayer that paid it (NEAR stored tickets in a map).
- **Checked subtraction** everywhere NEAR saturated: an underflow is an error, never a silent zero.
- **A LOST ticket's claim is refused** (`TicketLost`), as NEAR; settlement to LOST is permissionless.

## House margin and aggregate cap (economics stage)

The fields were carved from reserved space in 834274e; account sizes are unchanged and an account from before reads 0.
- **Margin.** `ParlayGlobals.leg_margin_bps` (m). Each leg is priced, the fair odds checked (above 1×, at most 100×),
  then sold at `floor(odds × (10,000 − m) / 10,000)` before the legs are combined. The ticket stores and pays the
  margined odds (`TicketLeg.odds_bps`, `ParlayPlaced.legs`), and the quote shows them. A margined leg at or below 1×
  is `ParlayLegOddsTooLow`, so no ticket pays less than its stake. m = 0 is the old pricing exactly.
- **Aggregate cap.** `Market.parlay_exposure` is Σ payout of the ACTIVE tickets with the market as a leg. With
  `leg_exposure_cap_bps` (c) > 0, a buy needs `parlay_exposure + payout ≤ depth × c / 10,000` on every leg (depth =
  the K-1 depth the per-ticket cap uses). Every buy adds its payout to each leg (also when c = 0, so a cap set later
  sees true totals) and sets `Ticket.exposure_booked`. Settlement (ACTIVE → WON, LOST or CANCELLED, by
  `settle_ticket` or a claim's settle on use) subtracts the payout from each leg once, saturating at 0; a ticket
  without `exposure_booked` (bought before) releases nothing.
- **Quote.** `max_stake` also takes `by_agg = min_i(cap_i − parlay_exposure_i) × 10,000 / combined` (0 where a leg is
  at or over its cap).
- **Admin.** `set_parlay_risk(leg_margin_bps ≤ 2,000, leg_exposure_cap_bps ≤ 10,000)`, emitting `ParlayRiskSet`.
  Both start at 0 on devnet; mainnet is to run m = 300.
- **Tests.** `parlay_venue.rs`: the margin priced and stored (3 % on two 2× legs: 1.94× each, 0.2 pays 0.75272),
  `ParlayLegOddsTooLow` on a 1.03× leg, margin 0 = the old odds; the aggregate cap booked per leg, refused at the
  cap, released by `settle_ticket` and by a claim's settle on use (once); a ticket from before (not booked) settling
  and claiming without releasing anything, and a booked release saturating at 0; `set_parlay_risk` admin-only and
  bounded, untouched by `set_parlay_config`; a read-only buy leg refused (`ParlayLegAccounts`); the 46 shared vectors
  (margin, min odds, aggregate cap and room among them) on the host math and on chain. `parlay_transact.rs`: margin
  and cap through `veiled` (the refused buy leaves the note unspent). `math.rs` unit tests with the same numbers as
  the SDK's `venue-turbo-parlay.test.ts`.

## Solvency

After every step the tests check `vault = Σ market books (credits, fee pots, bonds, resolver reward) + multi pool +
multi fees`, and `pool ≥ exposure` (a buy keeps the pool at 110 % of the exposure; every payout is at least its
stake, as combined odds are above 1×). Through `veiled` they also check that every unclaimed ticket's kind-5 note is
unspent and worth its payout, and that the exposure is exactly what the open tickets owe (ACTIVE or WON: the payout;
CANCELLED: the stake; LOST: nothing).

## Residual risks
- **An unclaimed WON ticket locks its payout in the exposure forever** (as on NEAR): there is no expiry, so the pool
  cannot withdraw it. A sweep after a long timeout would need a policy decision (the note holder's funds).
- The pool takes the house side: a run of winning tickets can drain it down to what the 110 % rule and the leg caps
  allow. The aggregate cap bounds the sum of open tickets on one leg only once `set_parlay_risk` sets it (0 = off),
  and tickets bought before the upgrade are not in any leg's total.
- The relayer pays a ticket's rent (0.00089 SOL) and gets it back only via `close_ticket` after the claim or a loss.
- `veiled_venue.so` grew by 167,912 bytes (see below); a devnet upgrade must extend the program data first.
- The IDL was not regenerated (`--no-idl`); clients need the new instructions, events and accounts from it.

## Tests

`bash scripts/build.sh --no-idl && bash scripts/test.sh`: **201 passed, 0 failed** (the 179 before this stage plus
22 new; the one compiler warning, `venue_market.rs` `lp_add` unused, is in the base):
- `parlay_venue.rs`, 17 venue-only tests: account sizes and rent; NEAR's behaviour (0.2 at 4× pays 0.8, 0.3 refused,
  0.25 exactly at the cap); every buy refusal moving nothing (unapproved and re-unapproved legs, leg count 1 and 5,
  duplicates, outcomes 0 and 3, min stake, slippage, leg odds, combined odds, max payout, disabled, `PAUSE_PARLAY`
  and `PAUSE_ALL` (not `PAUSE_TRADING`), wrong ticket, wrong or missing globals, a non-market leg, too many or too few
  leg accounts, `extra` length, an existing ticket, a closed, resolved or cancelled leg); pool capacity at exactly
  110 %; the prefunded ticket address (below and above the rent); K-1 for a trade and for an LP add; claims (win with
  the fee to the pot, lost, cancelled, cancelled + lost, cancelled via `settle_ticket`, deadline cancel on use, not
  final, wrong amount, wrong leg order or count, `BadExtra`, double claim, never paused); `settle_ticket`;
  `close_ticket`; fund and withdraw limits; the fee sweep; config and leg bounds and admin checks; the twin vectors on
  the host math and on chain.
- `parlay_transact.rs`, 5 through-`veiled` tests: buy → resolve → claim (the note, ticket, fee and relayer fee, a
  claim before final, the replay refused by its nullifier); a swapped leg, outcome or order (`ParlayTicketMismatch`,
  or `InvalidProof` when the ticket is swapped to match), leg count and outcome bytes, missing or foreign leg and
  globals accounts (V1), the venue program (V5), a taken ticket address (V1), a claim against another ticket (V2);
  lost and cancelled tickets; the prefunded ticket address; 4-leg CU and size.
- `venue_market.rs` `reserved_space_is_zero_and_sizes_are_fixed` also checks the two carved fields and the zero tail.
- Venue unit tests (`cargo test --lib`): 19 passed, 6 of them multi math (NEAR's odds and behaviour numbers,
  per-leg caps, settlement, claims, the ticket id preimage).
- SDK: `npx tsc --noEmit` clean; `npx vitest run` **107 passed** (10 files), with `venue-parlay-vectors.test.ts`
  and the multi cases in `venue-planner.test.ts`.

## Compute and size

| Action (through `veiled`) | CU (incl. CPIs) | v0 + 2 ALT size (B) |
|---|---|---|
| PARLAY_BUY, 4 legs | 256,187 | 992 |
| PARLAY_CLAIM, 4 legs, settled on use | 259,126 | 992 |
| PARLAY_CLAIM, 2 legs, settled on use | 231,262 | 1,352 legacy |

Measured before the buy booked, and settlement released, the payout on each leg: 241,776 and 240,774.

The ALTs are the global one and `[VENUE, VENUE_CONFIG, VENUE_VAULT, ParlayGlobals, the legs]`; the ticket is a static
key. Like actions 5–13, a legacy `transact` for 14 or 15 is over 1,232 bytes, so it needs the v0 transaction.

## Binaries

- `veiled_venue.so`: **1,020,416 bytes** (base 852,504: +167,912). A first deploy needs about 2.63 SOL of program-data
  rent on devnet; an upgrade of a 852,504-byte deploy must extend by at least 167,912 bytes (about 0.43 SOL).
- `veiled.so`: **724,352 bytes** (base 714,968: +9,384).

## SDK

`planTransact` plans 14 and 15 (`UNSUPPORTED_ACTIONS` is empty; `UnsupportedAction` stays exported). For 14, a
`parlay: { legs: [{ marketId, outcome }] }` option (2–4 legs, outcomes 1–4, no market twice) derives `nf1 =
P(sk, commitment of the first note)`, the ticket id, its PDA (`ext.market`) and its asset id (`marketId`); given ones
must match. `recipient` holds the outcomes, `side` the leg count, `minOutput` the minimum payout; it spends USDC and
mints `(5, asset, 0)`. The plan carries `parlay` (ticket id, PDA, asset, legs, and the remaining accounts
`[parlayGlobalsPda(), marketPda(leg) …]`), and `rebasePlan` keeps the same ticket. For 15: side 0, `minOutput` 0,
`outAmount` = the whole note; it spends `(5, marketId, 0)` and mints USDC. `encodeExt` allows a non-zero `recipient`
only for WITHDRAW, MKT_CREATE and PARLAY_BUY (outcomes 1–4 in bytes `[0, side)`, the rest zero). The SDK README line
"Actions 12–15 … reject" is stale (outside this brief's files).

# Economics stage

Three rule changes, no account size change (`VenueConfig.creation_fee` was carved in 834274e) and no change to an
existing instruction's arguments. Two instructions are new: `set_creation_fee(fee)` and `sweep_evidence_pot()`.

## Every correct voter shares the resolver reward
- `advance::voter_reward(m, stake)`: `left = W − win_claimed` (before this claim is booked); the reward is
  `resolver_reward` when `stake == left`, else `floor(resolver_reward × stake / left)`, and comes off
  `m.resolver_reward`. `claim_voter_bond` and `claim_dispute_bond` call it before `winning_share` and
  `book_winning_claim`. `BondClaimed.reward` carries the share.
- Order does not matter: each claim gets `floor(R × s / W)` or more, and the claims sum to R exactly (unit tests in
  `advance.rs`; LiteSVM in `venue_resolution.rs`: three equal bonds in three orders, unequal bonds with a loser, a
  disputer nobody sided with). A disputer that alone bonded the winner is the whole W, so it keeps the whole reward
  as before; a disputer that shares the winner with voters shares by stake.
- A market resolved before the upgrade with `resolver_reward > 0` and no claim yet pays the new rule.

## A creation fee funds each market's resolution
- MKT_CREATE requires `amount_in ≥ creation_fee + min_liquidity` (`BelowMinLiquidity`), books `creation_fee` into
  `protocol_fees` and creates the market on `amount_in − creation_fee` (reserves, `market_credits`, LP units).
  `MarketCreated` appends `creation_fee`; its `liquidity` is net of it. `veiled` is unchanged: the venue reports
  `minted` = LP units and keeps the vault delta = `amount_in`.
- On a market nobody trades, `resolver_reward_bps` (5,000 on devnet) of the fee pays the voters and the rest is the
  Treasury's (`withdraw_fees`). A cancelled market keeps the fee for the Treasury.
- `set_creation_fee(fee)`: admin only, immediate (it taxes only creation, never an exit), `fee ≤ MAX_CREATION_FEE`
  (100 mUSDC). `initialize` writes 5 mUSDC. An account from before the upgrade reads 0: no fee until the admin sets
  one. `require_valid_config` checks the bound too.

## Evidence pots stop locking forfeits
- `sweep_evidence_pot()`: anyone, on a closed pot of a final market, once `pot.claimed == pot.items` or
  `EVIDENCE_SWEEP_DELAY` (30 days) has passed since the market became final. It moves `pot.balance` to Treasury USDC
  (the `to` account is fixed to `TREASURY_USDC`), sets `balance = 0` and `claimed = items`, and emits
  `EvidencePotSwept { pot, market_id, amount, unclaimed_items }`. A second sweep has nothing to move
  (`NothingToWithdraw`); an open pot is `EvidencePotOpen`; too early is `EvidenceSweepTooEarly`.
- "Final since": `resolved_at` for a resolved market. A cancelled market stores no time, so the delay runs from the
  latest moment the clock could have cancelled it, `max(resolution_deadline, escalated_at + disputed_timeout if
  escalated) + 1`; an admin cancel is earlier, so its items only get a longer window.
- The pot has no spare byte for a flag, so the sweep marks itself with `claimed = items`: an unclaimed item cannot
  coexist with that otherwise. `EVIDENCE_CLAIM` of an item after a sweep fails with `EvidencePotSwept`, before any
  arithmetic on the emptied balance.


# Launches (the minimal cut of `docs/solana/LAUNCH-DESIGN.md`)

A market can start as a launch: anyone proposes its metadata with a funding deadline and a threshold, note holders
pledge to Yes or No privately, and once the pledges reach the threshold with each side at 5 % or more anyone
graduates it into a Market that opens at the pledged odds. Venue-only: `veiled` is unchanged, and the private pledge,
withdrawal and exit ride on turbo's codes 12 and 13 (design §4 "Alias"). Everything launch-specific is in
`src/launch/` (`constants.rs`, `state.rs`, `math.rs`, `events.rs`, `instructions.rs`, `execute.rs`). The shared files:
- `lib.rs`: `pub mod launch`, and `propose_launch`, `graduate_launch`, `cancel_launch` appended to `#[program]`;
- `instructions/execute.rs`: the 12 | 13 arm asks `launch::execute::alias_of` what the account is; anything that is
  not a Launch, or for 13 a launched Market, goes to `execute_turbo` exactly as before;
- `market_ops.rs`: `seed_launch(m, g)` writes the pledged book over the even one `create` made;
- `state.rs`: `Market.launch_lp_rate: [u32; 2]` carved from the last 8 reserved bytes (offsets 464..472; `Market`
  stays 472 B, and its next field needs a side account), and `Market::is_launched()` (`launch_lp_rate != [0, 0]`);
- `errors.rs`: 12 variants appended after `EvidenceSweepTooEarly` (6137): `LaunchMismatch` (6138), `LaunchExists`,
  `LaunchBadFunding`, `LaunchBadThreshold`, `LaunchNotFunding`, `LaunchExpired`, `LaunchMinPledge`,
  `LaunchBelowThreshold`, `LaunchSideTooSmall`, `LaunchAlreadyGraduated`, `LaunchOverWithdraw`,
  `LaunchExitTooEarly` (6149).

## Accounts and rent (devnet: (128 + bytes) × 2,575 lamports)

| Account | Seeds | Bytes | Rent | Payer |
|---|---|---|---|---|
| Launch | `["launch", market_id u64 LE]` | 190 | 0.00082 SOL | `propose_launch`'s payer (the relayer through the API) |
| Market (at graduation) | `["market", id]` | 472 | 0.00155 SOL | `graduate_launch`'s payer |

`Launch`, Borsh in this order: `market_id u64` (byte 8, where `Market.id` sits, so `veiled`'s `market_id_of` reads a
launch note's asset unchanged), `bump`, `status` (FUNDING 1, GRADUATED 2, CANCELLED 3; expiry is the clock past
`funding_deadline`, never written), `metadata_hash`, `close_ts`, `resolution_deadline`, `funding_deadline`,
`threshold`, `pledged [u64; 2]` (Yes, No; frozen at graduation), `pledge_count u32`, `proposer`, `created_at`,
`graduated_at`, `launch_fee`, 32 reserved bytes. It is loaded through owner, discriminator and the PDA of its stored id
and bump (`LaunchMismatch`), never a raw cast; its market through owner, discriminator and `["market", id]`
(`MarketMismatch`).

## Instructions

| Instruction | Who | What |
|---|---|---|
| `propose_launch(LaunchParams { metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold })` | any payer | Refused under `PAUSE_CREATE`; for a zero hash (`BadMetadataHash`); when `market` is not `["market", id]` of the hash (`BadMarketId`) or has data (`MarketExists`); when `launch` is not `["launch", id]` (`LaunchMismatch`) or exists (`LaunchExists`); when `funding_deadline − now ∉ [3,600, 14 d]` (`LaunchBadFunding`); when `close_ts < funding_deadline + CREATE_CLOSE_MIN_DELAY` or `close_ts − now > CREATE_CLOSE_MAX_DELAY` (`BadCloseTime`); when `resolution_deadline − close_ts ∉ [2 × vote_window + dispute_window, 90 d]` (`BadResolutionDeadline`); when `threshold < max(100 USDC, creation_fee × 20)` (`LaunchBadThreshold`). Emits `LaunchProposed` |
| `graduate_launch()` | anyone | FUNDING (`LaunchNotFunding`), `now < funding_deadline` (`LaunchExpired`), not `PAUSE_CREATE`, `Σ pledged ≥ threshold` (`LaunchBelowThreshold`), each side ≥ 5 % of it (`LaunchSideTooSmall`), the Market PDA empty (`MarketExists`: a direct MKT_CREATE of the hash got there first). Creates the Market with `pda::create_pda` (pre-funded lamports cannot block it), books it as below, emits `MarketCreated` (as MKT_CREATE does, `creation_fee` = the launch fee) and `LaunchGraduated` |
| `cancel_launch()` | admin | FUNDING (before or after its deadline) → CANCELLED (`LaunchNotFunding` otherwise). Emits `LaunchCancelled` |
| `execute` 12 against a Launch: LAUNCH_PLEDGE | `veiled` | `side ∈ {1, 2}` (`BadOutcome`), `min_output == 0` and no `extra` (`BadExtra`), not `PAUSE_CREATE`, FUNDING, `now < funding_deadline`, `amount_in ≥ 1 USDC` (`LaunchMinPledge`). `pledged[side] += amount_in`; `minted = amount_in`, `usdc_out = 0`. Emits `LaunchPledged` |
| `execute` 13 against a Launch: LAUNCH_WITHDRAW | `veiled` | Refused once GRADUATED (`LaunchAlreadyGraduated`); FUNDING (before or after the deadline) or CANCELLED. `pledged[side] −= amount_in` (`LaunchOverWithdraw`); pays `amount_in`. Never paused. Emits `LaunchWithdrawn` |
| `execute` 13 against a launched Market: LAUNCH_EXIT | `veiled` | Settles on use, then a final market (`NotFinal`); on a resolved one `now ≥ resolved_at + winner_claim_priority` (`LaunchExitTooEarly`). Pays the shares part and the LP part below; refused when both are 0 (`BelowMinTrade`). Never paused. Emits `LaunchExited` |

`PAUSE_TURBO` does not stop a pledge (a launch is not a round); `PAUSE_CREATE` stops propose, pledge and graduate.

## Graduation and the exit (u128, floors throughout)

```
Y, N = pledged          fee_s = veiled_fpmm::fee(S, 500)        Y' = Y − fee_Y, N' = N − fee_N, A' = Y' + N'
market_ops::create(m, id, bump, 2, A', fee_Y + fee_N, …)        credits = total_lp = founder_lp = A', protocol fees = launch fee
seed_launch:  reserves = snap_reserves = [N', Y', 0, 0]          (opening Yes price Y'/A')
              outcome_shares = [Y', N', 0, 0]                    outcome_collateral = [Y'²/A', N'²/A', 0, 0]
              trader_collateral = refunds_owed = Σ collateral
              lp_half = [A'/2, A' − A'/2]                        launch_lp_rate[s] = lp_half[s] · 1e8 / S
exit of u units of side s:
  shares(u) = u · 9,500 / 10,000                                 lp(u, s) = u · launch_lp_rate[s] / 1e8
  resolved:  redeem(shares) if s won, else 0                    cancelled: refund(shares), skipped if it would pay 0
  then the founder LP withdrawal of lp(u, s), skipped if its split pays 0;   pays the sum, minted = usdc_out = it
```

The worked example (Y 50, N 55) is a LiteSVM fixture: reserves [52.25, 47.5], collateral [22.619047, 27.369047], rates
[99,750,000, 90,681,818]; A's 40 Yes pays 38 + 20.9 = 58.9 if Yes wins and 19.0 if No wins.

## Through `veiled` (no change there)

| Action | Account | Spends | Mints |
|---|---|---|---|
| 12 TURBO_BET = LAUNCH_PLEDGE | the Launch | `(1, 1, 0)` USDC | `(4, market_id, side)`: the amount the venue booked (`out_amount − fee`) |
| 13 TURBO_CLAIM = LAUNCH_WITHDRAW | the Launch | `(4, market_id, side)` | USDC: the units, less the relayer fee |
| 13 TURBO_CLAIM = LAUNCH_EXIT | the launched Market | `(4, market_id, side)` | USDC: the payout, less the relayer fee |

`veiled` derives both classes from the action and the id at byte 8 of the venue account, which the Launch and its
Market share, so the note that pledged is the note that withdraws or exits. A launch note sent against a TurboRound
(or a stake note against a Launch) proves a class that is not its own and fails (`InvalidProof`). Round asset ids and
market ids are disjoint 63-bit hashes.

## Solvency

`vault = Σ market books + Σ round holdings + parlay pool and fees + Σ pot balances + Σ pledged of every launch not
graduated` (funding, expired or cancelled: their pledges stay until withdrawn). At graduation the pledges become the
market's `market_credits` (A′) and `protocol_fees` (the launch fee) and `reserves[k] + outcome_shares[k] =
market_credits` for both outcomes. Exits never over-claim: `Σ floor(0.95 u) ≤ Y'` and `Σ lp(u, s) ≤ lp_half[s]`; the
floors leave the dust in the market.

## Choices where the brief was open

- `propose_launch`'s `launch` is an `UncheckedAccount` created by the handler with `pda::create_pda`, not Anchor
  `init`: its seed is the id of a hash in the arguments, and lamports sent to the public address must not block it
  (as tickets, rounds and the graduated Market). The account metas are those `init` would have (writable, not signer).
- The book identity counts cancelled launches as well as funding ones (their pledges are still owed).
- `cancel_launch` also takes an expired launch (still FUNDING): it only stops pledges that the clock already stops.
- An exit on a resolved market waits out `winner_claim_priority` as a whole (`LaunchExitTooEarly`), since its LP part
  must; a cancelled market has no window.
- `alias_of` deserializes a Market only for 13; 12 against any Market, and 13 against a Market that did not come from
  a launch, reach `execute_turbo` and fail there as before (Anchor `AccountDiscriminatorMismatch`, 3002).

## Tests

`bash scripts/build.sh && bash scripts/test.sh`: **263 passed, 0 failed** (19 files and the unit tests, 18 of them new).
Venue unit tests (`cargo test --lib`): 37 passed. SDK: `tsc` clean (`tsconfig.json`, `tsconfig.core.json`),
`vitest run` 272 passed.

- `launch.rs`, 15 venue-only tests: the 190 B layout field by field (the id at byte 8) and the Market's last 8 bytes;
  every `propose_launch` bound at both edges, the accounts, `MarketExists`, `LaunchExists`, pause, any payer, a
  pre-funded launch address; pledge refusals (sides, minimum, `BadExtra`, the caller's USDC, pause, `PAUSE_TURBO`
  not pausing it, the deadline, graduated and cancelled) and totals; withdrawal while funding, expired, paused and
  cancelled, refused once graduated; copies of a Launch or its Market elsewhere; cancel rules; graduation refusals
  (threshold, 5 % at the edge, accounts, pause, deadline) and a direct MKT_CREATE of the same hash; the §2.3 market
  field by field with a pre-funded Market PDA, `prices_bps` within 1 bp, `MarketCreated` and `LaunchGraduated`; the
  worked example's exits resolved Yes, resolved No and cancelled; exit refusals; buys, a sell and an LP_ADD after
  graduation, then the four notes exiting in all 24 orders, resolved and cancelled, with dust ≤ the exit count; the
  alias regressions (a real round bets and claims beside a launch; TURBO_BET on a Market and TURBO_CLAIM on one not
  launched fail as before); and `sdk_vectors`, which writes `packages/sdk/test/vectors/launch.json`
  (`LAUNCH_VECTORS_OUT=<file>`) and otherwise checks the file is current.
- `launch_transact.rs`, 3 tests with the prover: pledge, withdraw, graduate, exit (the notes, the relayer fee, a
  withdrawal after graduation and an exit before final refused, the side bound by the proof); a launch note against a
  TurboRound and a stake note against a Launch (`InvalidProof`); sides, V1 and V4.
- `venue_market.rs` `reserved_space_is_zero_and_sizes_are_fixed` and `venue_resolution.rs` (`account_sizes_are_pinned`,
  the Stage 1 layout test) now check `launch_lp_rate == [0, 0]` where they checked the 8 reserved bytes.
- Venue unit tests: `launch::math` (the worked example, solvency and no over-claim, eligibility) and the layout.

Through `veiled` (legacy transaction, 1,253 B, so v0 with ALTs as for every venue action): LAUNCH_PLEDGE 210,920 CU,
LAUNCH_WITHDRAW 209,228 CU, LAUNCH_EXIT 213,661–215,111 CU. The dispatch costs a real round about 95 CU (TURBO_BET via
`execute` 10,900 → 10,994, TURBO_CLAIM 12,439 → 12,535, `turbo_round.rs` on the economics build and on this one).

## Binaries and upgrade

- `veiled_venue.so`: **1,091,776 bytes** (the evidence and economics build: 1,016,608, so +75,168).
- `veiled.so`: unchanged, 632,960 bytes, sha256 `647960af…`.
- The devnet venue ProgramData (1,016,616 B) must be extended by at least 75,205 B (the ELF plus the loader's 45-byte
  header) before the upgrade: one 65,536 B extend is not enough; 81,920 B is.

# Turbo on Chainlink Data Feeds (f856003, 6 Dec)

Turbo rounds read Chainlink Data Feeds as well as Pyth. Devnet's sponsored Pyth accounts update about every 32 s
(SOL) and 62–89 s (BTC), and ETH/USD was stale, so turbo needed 60–150 s close windows and could not offer ETH
(`docs/solana/research/pyth-devnet.md` §2). Devnet's Chainlink feeds for SOL, BTC, ETH and LINK update about every
3 s (`docs/solana/research/chainlink-devnet.md` §3). No account layout, instruction argument, account list or error
changed, and `veiled` is untouched. The files:
- `src/turbo/oracle.rs` (new): `read_price` checks the account's key against the feed (open) or the round (settle),
  then the account's owner picks the parser: the Pyth receiver → `pyth.rs`, the Chainlink store → `chainlink.rs`,
  anything else `TurboBadPriceAccount`. Both return one `OraclePrice { price, conf, exponent, publish_time }`.
  `check_price` (positive, conf ≤ price/200) and `check_move` (≤ 50 %) moved here from `pyth.rs` unchanged.
- `src/turbo/chainlink.rs` (new): the feed identity check, the parse, and the mapping below.
- `src/turbo/pyth.rs`: the same checks as before, now returning an `OraclePrice`.
- `src/turbo/constants.rs`: `CHAINLINK_STORE` (`HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`),
  `CHAINLINK_MIN_CLOSE_WINDOW` (20 s) and `CHAINLINK_MAX_DECIMALS` (18).
- `src/turbo/instructions.rs`: `set_turbo_feed`'s close-window floor (below); `open_round` and `settle_round` call
  `oracle::read_price`, `check_price` and `check_move`.
- `lib.rs`, `state.rs`, `events.rs`, `turbo/mod.rs`: doc comments only. The IDL (`solana/idl/veiled_venue.json`)
  changed in those docs only.
- `Cargo.toml`: the path dependency `veiled-chainlink`, a new workspace crate (`solana/crates/veiled-chainlink`,
  `no_std`, no dependencies).

## The parser (`veiled-chainlink`)

It reads the store's `Transmissions` account as `chainlink-solana`'s `contracts/programs/store/src/state.rs` lays it
out (Anchor, Borsh, little-endian): the discriminator (`sha256("account:Transmissions")[..8]`), `version` (only 2),
`state`, `decimals` at byte 138, `latest_round_id` at 143, the live ring's length and cursor at 148 and 152, and the
ring from byte 200 in 48-byte `Transmission`s (`slot u64`, `timestamp u32`, `answer i128`). The latest round is
`live[(live_cursor + live_length − 1) % live_length]`. `parse` refuses a short account, another discriminator or
version, `latest_round_id == 0`, an empty ring and a cursor out of range. The devnet feed accounts are 248 B with one
live entry. `latest_no_older_than(now, max_age)` is Pyth's freshness rule: a future timestamp counts as fresh.

## How a Chainlink round becomes a turbo price (`chainlink::read_price`)

| Step | Rule | Error |
|---|---|---|
| Identity | `feed_id` must equal the account's own 32 bytes (a `Transmissions` account carries no feed id) | `TurboWrongFeedId` |
| Parse | as above | `TurboBadPriceUpdate` |
| Decimals | ≤ 18 | `TurboBadPriceUpdate` |
| Freshness | the open's baseline at most 60 s old; settle bounds `timestamp` by the window instead | `TurboStalePrice` |
| Price | `answer > 0` and ≤ `i64::MAX` | `TurboBadPrice` |
| Mapping | `price = answer`, `conf = 0`, `exponent = −decimals`, `publish_time = timestamp` | |

The account is read directly, as Chainlink's `chainlink_solana::v2::read_feed_v2` does: no CPI into the store, no
extra account. Everything after the read is shared with Pyth: the conf rail (always met at conf 0), the baseline's
exponent at settle (`TurboExpoMismatch`), the 50 % move rail, and `close_ts ≤ publish_time ≤ close_ts + close_window`.

## Feeds and close windows

`set_turbo_feed` picks the floor by the convention: `feed_id == price_account` (a Chainlink feed) → 20 s; the Pyth
BTC/USD feed id → 150 s; any other feed → 60 s. The maximum stays 300 s. A Chainlink account set under any other
feed id gets the Pyth floor and cannot open a round (`TurboWrongFeedId`).

| Symbol | Devnet feed account | Decimals | Duration | `close_window` |
|---|---|---|---|---|
| SOL/USD | `99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR` | 8 | 300 s | 30 s |
| BTC/USD | `6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe` | 8 | 300 s | 30 s |
| ETH/USD | `669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P` | 8 | 300 s | 30 s |
| LINK/USD | `HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv` | 8 | 300 s | 30 s |

Accounts and decimals: the research note §2. Duration, window and `enabled`: `GET /v1/venue/turbo/feeds` on
7 Dec 2026. The venue was upgraded on devnet on 6 Dec at 07:47 UTC (slot 530,032,839, upgrade `646Frt…TB9o`); every
round opened since 07:50 UTC reads Chainlink.

## Choices

- **The owner picks the oracle, not a flag.** No `TurboFeed` or `TurboRound` field was added, so the deployed accounts
  read as before. The two owners are constants: Chainlink bytes under the Pyth receiver, or Pyth bytes under the
  store, fail to parse (`open_refusals_on_chainlink`).
- **A round keeps its oracle.** A round copies `price_account`, `feed_id` and `close_window` at open, so a round
  opened on Pyth settles on its own Pyth account, within its own 60 s window, after `set_turbo_feed` moves the
  symbol to Chainlink. It refuses the new Chainlink account, and a Chainlink round refuses the Pyth one.
- **The flagged state is not checked.** Devnet feeds run with `flagging_threshold` 0, so every transmission sets
  `state` to 1. It marks a deviation for off-chain monitoring and says nothing about freshness, which comes from
  `timestamp`.
- **A 30 s window over the 20 s floor.** At ~3 s per transmission the first update after the close lands within
  seconds; 30 s leaves about ten intervals for a slow update or a late settle, and an unsettled round becomes
  cancellable 30 s after its close instead of 60–150 s.

## Residual risks

- **Choice of update inside the window.** As for Pyth, any transmission with `timestamp` in
  `[close_ts, close_ts + close_window]` settles, so whoever settles first can choose among about ten real prices.
  The keeper narrows this: since 7cc00d7 it settles the ending round on the first update at or after the boundary,
  in the transaction that opens the next round.
- **Trust in the store's writer.** The program trusts a store-owned account at the configured address. It does not
  read the feed's `owner` or `writer` fields, and a Chainlink price carries no confidence interval, so the conf rail
  gives no protection; the 50 % move rail still applies.
- **Decimals that change under a round** fail the exponent check (`TurboExpoMismatch`); the round is then cancelled
  after its window and every stake refunds.

## Tests

`turbo_chainlink.rs`, 7 venue-only tests on the captured devnet bytes (`crates/veiled-chainlink/fixtures/`, patched
per test), with the solvency rule after every step that moves USDC:
- `chainlink_feed_window_floor_is_20s`: 20 and 300 s pass, 19 and 301 fail; Chainlink BTC has no 150 s floor; Pyth
  keeps 60 and 150 s; a Chainlink account under a Pyth feed id gets the Pyth floor.
- `open_reads_the_chainlink_baseline`: the baseline, `RoundOpened` (conf 0, exponent −8).
- `every_devnet_capture_opens_at_its_own_time`: SOL, BTC, ETH and LINK, unpatched.
- `open_refusals_on_chainlink`: stale (61 s), wrong owner, Chainlink bytes under the Pyth receiver and Pyth bytes
  under the store, another feed's account, `feed_id` not the account, answers 0, −1 and above `i64::MAX`, 19
  decimals, another version, no round, an empty ring, a cursor out of range, a truncated account, garbage; the
  edges that pass (exactly 60 s old, flagged, 18 decimals, a timestamp ahead of the clock).
- `settle_up_and_down_on_chainlink`: UP, DOWN, and a tie going DOWN, with `RoundSettled`.
- `settle_rules_and_windows_on_chainlink`: before the close, a price too early or too late, a call after the window,
  other accounts and owners, decimals changed under the round, the price and move rails, the last second of the
  window, settle once.
- `a_pyth_round_still_settles_on_pyth_after_the_switch`.

The LiteSVM suite: **270 passed, 0 failed** (the 263 of the launch stage plus these 7), and the venue's 37 unit tests,
in CI run 47704498985 (commit 1de0da7; nothing under `solana/` changed after f856003).

`crates/veiled-chainlink/tests/parse.rs`, 16 tests: the store's constants, every header field and the latest round,
trailing bytes, negative and wide answers, truncation, discriminator, version, the unchecked state, no round, an
empty ring, a cursor out of range, the wraparound of a 3-entry ring, freshness, the description, and `fixtures_parse`
(the four devnet captures, taken together at slot 530,023,700, checked against each capture's JSON). Run with
`cargo test -p veiled-chainlink`; CI's crate step runs `--lib` only, which does not include them.

## Compute and size

| Instruction | Chainlink | Pyth |
|---|---|---|
| `open_round` | 16,496 CU, 398 B | 16,484 CU, 398 B |
| `settle_round` | 6,681 CU, 283 B | 6,669 CU, 283 B |

Legacy transactions, from the same CI run. TURBO_BET and TURBO_CLAIM do not read the oracle and are unchanged.

## Binaries

- `veiled_venue.so`: the CI build of 1de0da7 has sha256 `58d5b504…`. Its size is not recorded here.
- `veiled.so`: unchanged, sha256 `647960af…`.
