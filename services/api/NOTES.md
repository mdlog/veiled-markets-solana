# services/api: notes for the other workstreams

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
   - Done in `src/indexer/parse.ts`:
     - Events are decoded from inner instructions to the program whose first account is the event-authority PDA
       (`__event_authority`). The data is `EVENT_IX_TAG ‖ discriminator ‖ borsh`. A top-level instruction, or one
       with another first account, is ignored.
     - Log events are still read for the `emit!` events. The two sources never overlap.
     - Nullifiers come from the events. The `transact` instruction decode is now a cross-check: a mismatch logs an
       `ALERT` and the events win. The instruction decode is also the source for a program whose events lack the
       pair.
   - Truncated logs:
     - For a program with `#[event_cpi]` (its `transact` takes `event_authority`), a truncated log cannot hide a
       leaf. It is reported (`ALERT`), and indexing continues.
     - For an `emit!`-era program, a truncated log still blocks the scan.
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
| B's IDL | `src/veiled/program.ts` `VeiledProgram.load` | Reads `solana/idl/veiled.json`, then `solana/target/idl`. A provisional IDL built from §5 is the fallback. Account aliases map `relayer_usdc`↔`fee_recipient` and `instructions`↔`instructions_sysvar`. `event_authority` and `program` (`#[event_cpi]`) are filled automatically. |
| Proof check | `src/veiled/ext.ts` | Uses A's `extDataHash`, `origin`, `verifySpendProof` from `packages/sdk/src`. The statement is rebuilt the way `transact.rs` rebuilds it (kind, asset and sub come from the action and the record, never from the caller). |
| pm-AMM | `packages/sdk/src/pmamm` | Market layout, quotes, gPA listing and holders. `avgPrice` is USDC per share. Quotes throw `MarketClosedError('no_liquidity')` on an empty pool (devnet has markets with L0 = 0). |
| HTTP client | `packages/sdk/src/api` | `VeiledApi` covers every endpoint. `ApiClientError` carries `{status, code, details, retryAfter, retryable}`. |
| e2e | `scripts/e2e` | Localnet with the real pm-AMM, p-token, Metaplex and B's `veiled.so`. Steps 1 to 4 of `veiled-flow.mjs` wait on B's builders in `packages/sdk/src/program/`. |
