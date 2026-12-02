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
