# services/api: notes for the other workstreams

## Contract issues (ARCHITECTURE.md §5, §7, §8) and what this service does about them

1. **Relay fees cannot cover cost at the fixture fee levels.** Every private action creates two nullifier PDAs
   (8 bytes each, 2 × 946,560 lamports of rent). The rent is never recovered, so each action costs about 0.0019 SOL,
   roughly $0.29 at $150/SOL. The fixtures and the UI's examples use fees of 0.05 to 0.1 USDC.
   - What the service does: it quotes the real cost (`quoteRelayFee`: signature, Ed25519 precompile signature,
     priority fee, nullifier rent, ATA rent, plus a margin). On devnet it runs with `RELAYER_SOL_USD=0`, which
     charges only the floors.
   - Suggestion for mainnet: choose a cheaper nullifier set (for example a bitmap or compressed accounts), or
     show the true fee in the UI.
2. **Events use `emit!`, so they live in the logs, and logs truncate at 10 KB.** The indexer reads `emit_cpi!`
   events first and falls back to the logs, tracking the invoke stack so a CPI callee cannot forge our events.
   - If logs are truncated, the indexer stops at that transaction and reports `ALERT`/`lastError` and
     `health=degraded`. It does not skip the transaction, because skipping would leave a hole in the tree.
   - Suggestion to B: switch to `emit_cpi!` for `Leaves`/`Deposited`. No change is needed here.
3. **`Leaves` and `Withdrawn` do not carry the nullifiers.** The indexer gets them by decoding the `transact`
   instruction data, from both outer and inner instructions.
   - This works. The cost is that a client cannot see the spent set from events alone.
   - Suggestion: add `nf1`/`nf2` to `Leaves`.
4. **The `/v1/screen` response format was not specified.** The service returns
   `{address, expires_at, signature (hex), signer, cluster, message (hex)}`. `message` is the exact 57 signed bytes.
   - Validity is capped at the program's `attestation_max_ttl` minus 30 s, so a validator clock behind ours does
     not trip `AttestationTooLong`.
5. **Additive endpoints** (not in §8):
   - `GET /v1/nullifiers?from=`: wallets learn which notes are spent without revealing which notes they own.
   - `POST /v1/admin/relayer/pause`: Bearer `ADMIN_TOKEN`.
   - `/v1/quote` also takes `slippage_bps` and `recipient`. For a WITHDRAW, `recipient` lets the quote include the
     ATA rent.
6. **A WITHDRAW needs the recipient's USDC ATA to exist** (the program checks it). The relayer creates it inline:
   `[create ATA, ed25519, transact]`, with the attestation immediately before `transact` as B's
   `require_screened` expects.
   - If that transaction is over 1232 B, the relayer sends a setup transaction first.
   - ATA creation is budgeted (`RELAYER_ATA_CREATES_PER_HOUR`), and its rent is part of the fee.
7. **Lookup tables.** §8 says "one global ALT + per-market entries". The implementation uses one table holding the
   global accounts plus 8 entries per market, about 30 markets per table, and opens a new table when one is full.
   This keeps every transact to a single table (979 B, spike gotcha 9).
8. **Units: `out_amount > fee` also applies to SELL on-chain**, where shares are compared with micro-USDC
   (`precheck` in `transact.rs`). This is harmless, but it rejects a SELL of fewer shares than the fee even when the
   proceeds would cover it. The relayer mirrors the rule so it fails early.
9. **Idempotency is on (nf1, nf2) only, as specified.** Re-posting the same pair with different args returns the
   first result. A failed attempt (simulation or on-chain failure) frees the pair for a retry.
10. **Registering a market from a user wallet links that wallet to the market** (`register_market` is
    permissionless, and the payer is public).
    - The relayer extends its lookup table when the indexer sees `MarketRegistered`.
    - Suggestion: let the app call a relayer-paid registration, so no user wallet signs it. Not built yet; it needs
      a product decision on who pays.
11. **Encoding of relay bodies.** Fixed-size fields accept hex, 0x-hex or base64. Variable-size fields (memos)
    accept bare hex as the fixtures and the SDK emit it, as well as 0x-hex and base64. This is documented in
    `packages/sdk/src/api/types.ts`.

## Integration points

| What | Where | Notes |
|---|---|---|
| B's IDL | `src/veiled/program.ts` `VeiledProgram.load` | Reads `solana/idl/veiled.json`, then `solana/target/idl`. A provisional IDL built from §5 is the fallback. Account aliases map `relayer_usdc`↔`fee_recipient` and `instructions`↔`instructions_sysvar`. |
| Proof check | `src/veiled/ext.ts` | Uses A's `extDataHash`, `origin`, `verifySpendProof` from `packages/sdk/src`. The statement is rebuilt the way `transact.rs` rebuilds it (kind, asset and sub come from the action and the record, never from the caller). |
| pm-AMM | `packages/sdk/src/pmamm` | Market layout, quotes, gPA listing and holders. `avgPrice` is USDC per share. Quotes throw `MarketClosedError('no_liquidity')` on an empty pool (devnet has markets with L0 = 0). |
| HTTP client | `packages/sdk/src/api` | `VeiledApi` covers every endpoint. `ApiClientError` carries `{status, code, details, retryAfter, retryable}`. |
| e2e | `scripts/e2e` | Localnet with the real pm-AMM, p-token, Metaplex and B's `veiled.so`. Steps 1 to 4 of `veiled-flow.mjs` wait on initialize, deposit and wallet clients. |
