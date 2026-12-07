# services/api: notes for the other workstreams

> Notes between workstreams from 2 Dec 2026, kept as written. The API as it is now is described in
> [README.md](README.md).

## Devnet bootstrap (round 5)

The deployment is documented in `docs/solana/DEVNET.md`; the scripts are in `scripts/devnet/`.

Service changes it needed:
1. **`POST /v1/admin/alts/global`** (Bearer). The relayer creates the global lookup table (it pays and is the
   authority), or returns the existing one (`RelayService.prepareGlobal`). The table lives in the service DB, so a
   table created outside the service would go unused.
2. **RPC rate limits.** The public devnet RPC answered "429 Connection rate limits exceeded" to `getLatestBlockhash`
   during a registration.
   - `TxSender` retries `getLatestBlockhash` and `simulateTransaction` on transient errors (`isTransientRpcError`,
     `retryRpc`: 4 attempts, 0.5/1/2 s).
   - The confirm loop no longer throws on a `getSignatureStatuses` error. Before, a 429 after sending reported a
     failure for a transaction that could still land.
   - A transient error before sending maps to 503 `rpc_unavailable`, not 500 `relay_failed`.

## Security-review fixes (ARCHITECTURE §12, review 2026-12-02): the service side, round 4

Coded against B's generated IDL (`solana/idl/veiled.json`, 13:03) and the corrections B sent (advance_tree(id),
the constant names, error codes 6048–6055). Tests run against that IDL file (`test/helpers/program.ts`).

1. **F-01 fee account = Treasury USDC.** `fee_account` (`/v1/config`) and `fee_recipient` (`/v1/quote`) are the
   `["treasury"]` PDA (Config.treasury_usdc); `transact` gets it as `treasury_usdc`. `RELAYER_FEE_ACCOUNT` is gone:
   setting it refuses to start. Quote and relay never exceed `max_fee` (Config, else `MAX_FEE_CEILING`): the quote
   is capped at it (the relayer absorbs a higher network cost), a proof with `fee > max_fee` gets 400
   `fee_too_high`. Operator reimbursement from Treasury is in the README runbook.
2. **F-04 screening message**, 89 B: `"veiled-screen-v1" ‖ program_id ‖ subject ‖ expires_at i64 LE ‖ cluster u8`.
   The program id is the service's `VEILED_PROGRAM_ID`.
3. **F-02 trees.** DB migration 4 adds `tree` to `leaves`/`roots` (keys `(tree, idx)` / `(tree, leaf_count)`; old
   rows become tree 0). The indexer takes `tree` from `Deposited`/`Leaves` and refreshes Config and trees on
   `TreeAdvanced`. `/v1/tree?tree=` and `/v1/tree/root?tree=` (default active; `active_tree`, `capacity`, `fill`).
   The relayer checks the root in tree `args.tree_id` and passes `tree` = active, `input_tree` = `["tree", tree_id]`
   (the same key twice when equal). Rollover: in the last `ROLLOVER_MARGIN` leaves the relayer sends
   `TREE_ACCOUNT_BYTES / TREE_GROWTH_BYTES` (7) × `advance_tree(active + 1)` in one transaction, from a timer
   (`RELAYER_TREE_CHECK_SEC`), on relays, and before a relay when the active tree is full. Accounts, signer flags,
   the `id` argument and the sizes come from the IDL. With no tree 0 after `initialize` it bootstraps with
   `advance_tree(0)`. Health alarms at 75 %.
4. **F-05 listing and BUY cap.** `POST /v1/admin/markets/:market/list` (Bearer `ADMIN_TOKEN`) returns the unsigned
   `set_market_listed` transaction for `Config.admin`. `/v1/markets` and `/v1/quote` expose `listed` and
   `buy_cap` (= `max_buy_bps` × vault USDC / 10 000). BUY is refused when unlisted (`market_not_listed`) or when
   `(out_amount − fee) × 10 000 > max_buy_bps × vault` (`buy_too_large`, vault read fresh).
5. **I-07** `valid_until > now + MAX_VALID_FOR` (3600) → 400 `valid_until_too_far`; the suggested `valid_until` is
   ≤ now + 600.
6. **UnknownRoot** → 400 `code: "unknown_root"`, message "sync the tree again and prove again… notes are not
   spent", `details: {tree_id, retry: "reprove"}`; a simulation failing with `UnknownRoot` maps to the same code.
   `FeeTooHigh`, `TreeMismatch`, `ValidityTooLong`, `BuyTooLarge`, `BadProofEncoding`, `NotListed`, `TreeFull`,
   `BadFeeRecipient` and `AmountTooSmall` map to their API codes too.
7. **Compressed proof.** `args.proof` is 128 B (the length is read from the IDL's `TransactArgs.proof`); the
   off-chain check decompresses it with A's `proofFrom128` inside `verifySpendProof`.
8. **Transact accounts as B builds them.** The active tree is always derived (`["tree", Config.active_tree]`; Config
   has no tree key any more). Optional accounts an action does not use are passed as `None` (the program id), as
   B's `transactAccounts` does: WITHDRAW names no market, mint or pm-AMM program; trades name no instructions sysvar
   or recipient account. `buildInstruction` takes `null` for an explicit `None` even where the IDL pins an address.
   Each unused account so costs no lookup index. A test checks the relayer's account metas against B's builder.
   Sizes on localnet (round 4): BUY/SELL/REDEEM 933 → 932 B, WITHDRAW 1114 → 1112 B with this change. B measures
   954/1100 B without a priority fee; the relayer's `setComputeUnitPrice` adds 12 B (WITHDRAW = 1100 + 12 exactly),
   and its per-market lookup table holds every market key, so trades come out under B's figure. The e2e asserts
   each size ≤ B's + 12 B (priority fee) + 1 B (input tree ≠ active).

B's SDK sync landed (regenerated `idl.ts`, the `tree` field in the event decoder, `advanceTree(id)`, the 89-byte
`screenMessage`, the new transact). The service runs on the SDK's IDL again (no `VEILED_IDL_PATH` needed), and the
full suite passes: 203 passed, 10 Postgres tests skipped without `PG_TEST_URL` (all 20 repository tests, migration 4
included, pass against a throwaway Postgres 16).

## Contract issues: decided in ARCHITECTURE §12 (a885291), and what the service does now

1. **Nullifier rent is real cost** (2 × 946,560 lamports per action, never recovered; about $0.29 at $150/SOL).
   - Decision: the relayer quotes it, and the UI shows the fee split. Devnet charges floors only. The mainnet
     roadmap is a compressed nullifier set.
   - Done: `/v1/quote` returns the split next to `relayer_fee` and `pmamm_fee`:
     - `network_rent_lamports`: the 2 nullifier PDAs, plus a token account when one is created;
     - `network_fee_lamports`: signatures and priority fee;
     - `network_cost_usdc`: both of the above priced at `sol_usd`;
     - `relayer_margin_usdc`: `relayer_fee − network_cost_usdc`;
     - `sol_usd` and `creates_token_account`.
2. **Events via `emit_cpi!`, with `nf1`/`nf2` in `Leaves` and `Withdrawn`.** Decided, and B has landed it
   (`Deposited`, `Leaves`, `Withdrawn` and `Settled` are self-CPIs; `MarketRegistered` and `ConfigChanged` are
   still `emit!`).
   - Done in `src/indexer/parse.ts`, round 3: one decoder. The indexer calls B's `program.eventsFromTransaction`
     (self-CPI events with B's filter, ALT-loaded keys resolved, plus the `emit!` log events); my own decoder is
     gone. `test/indexer.test.ts` encodes events with Anchor's BorshCoder from the IDL and decodes them with B's
     function, so it cross-tests B's decoder too (including a v0 transaction whose event authority comes from a
     lookup table). The e2e flow checks, for every relayed transaction, that B's decoder and `/v1/tree` agree.
     - Nullifiers come from the events. The `transact` instruction decode is a cross-check: a mismatch logs an
       `ALERT` and the events win.
     - A truncated log cannot hide a leaf. It is reported (`ALERT`, a log event may be missing), and indexing
       continues.
   - `buildInstruction` fills `event_authority` and `program` itself, and the event authority is in the global
     lookup table.
3. **Amount rule.**
   - BUY, REDEEM and WITHDRAW: `out_amount > fee`.
   - SELL: `out_amount > 0` and `proceeds > fee`. The relayer refuses with `proceeds_below_fee` when the worst case
     it accepts does not exceed the fee. The worst case is the larger of two values: the pm-AMM quote at the
     current price less `RELAYER_SELL_GUARD_BPS` (default 100), and the proof's `min_output`.
   - `/v1/quote?action=sell` applies the same check with the caller's `slippage_bps`.
   - Correction to my earlier note: the old rule (`out_amount > fee` for SELL) never refused a viable sale. A share
     pays at most 1 USDC, so proceeds ≤ shares. The new rule is the stricter, correct one.
4. **Relayer-paid registration.** Done: `POST /v1/markets/:market/register`.
   - Checks, as in B's `register`:
     - the address is the canonical pm-AMM PDA for its market id;
     - the collateral is our USDC;
     - the market is not resolved;
     - it ends more than `RELAYER_MARKET_END_MARGIN_SEC` from now.
   - It is idempotent: an existing record, or a concurrent request for the same market, returns
     `idempotent: true`.
   - Limits: `RATE_REGISTER_PER_MIN` per IP, and an hourly budget across all clients
     (`RELAYER_REGISTRATIONS_PER_HOUR`, about 0.0055 SOL each).
   - It extends the lookup table and returns it as `lookup_table`.
   - SDK: `VeiledApi.registerMarket(market)`.
5. **Accepted as built:**
   - the screening response format (`/v1/screen`: `{address, expires_at, signature, signer, cluster, message}`;
     TTL ≤ `attestation_max_ttl` − 30 s);
   - the additive endpoints (`GET /v1/nullifiers`, the admin pause, `slippage_bps`/`recipient` on `/v1/quote`,
     `fee_account` on `/v1/config`);
   - ATA handling (a WITHDRAW creates the recipient's ATA inline, or in a setup transaction past 1232 B);
   - a single lookup table for the global accounts plus 8 per market;
   - idempotency on (nf1, nf2).
6. **Encoding of relay bodies.** Fixed-size fields accept hex, 0x-hex or base64. Memos accept bare hex as well
   (see `packages/sdk/src/api/types.ts`).

## Integration points

| What | Where | Notes |
|---|---|---|
| B's IDL | `src/veiled/program.ts` `VeiledProgram.load` | B's IDL from the SDK (`packages/sdk/src/program/idl.ts`), compiled into the bundle; `VEILED_IDL_PATH` overrides it. (Round 3 fix: the bundle resolved `solana/idl` one directory too high and silently used a provisional IDL, which decoded `Config` wrong. The provisional IDL is deleted; a wrong override path is an error.) Account aliases map `relayer_usdc`↔`fee_recipient` and `instructions`↔`instructions_sysvar`; `treasury_usdc` is passed by name. `event_authority` and `program` (`#[event_cpi]`) are filled automatically. |
| Proof check | `src/veiled/ext.ts` | Uses A's `extDataHash`, `origin`, `verifySpendProof` from `packages/sdk/src`. The statement is rebuilt the way `transact.rs` rebuilds it (kind, asset and sub come from the action and the record, never from the caller). |
| pm-AMM | `packages/sdk/src/pmamm` | Market layout, quotes, gPA listing and holders. `avgPrice` is USDC per share. Quotes throw `MarketClosedError('no_liquidity')` on an empty pool (devnet has markets with L0 = 0). |
| HTTP client | `packages/sdk/src/api` | `VeiledApi` covers every endpoint. `ApiClientError` carries `{status, code, details, retryAfter, retryable}`. |
| e2e | `scripts/e2e` | Localnet with the real pm-AMM, p-token, Metaplex and B's `veiled.so`. `veiled-flow.mts` runs the whole private flow and the relayer refusals (see README). |
| CU limit | `src/relayer/sender.ts` | Round 3 fix: BUY/SELL keep `RELAYER_CU_LIMIT` (now 1.2M, B's `TRANSACT_COMPUTE_UNITS`) instead of the simulation +15%. pm-AMM's accrual costs ~100k CU in the second of the last trade and 450k–750k CU later, so a SELL simulated at 281k CU ran out at 323k on localnet. Other transactions are still tuned. |
