# Workstream B notes: Solana program

## Deviations from ARCHITECTURE.md

Each item below differs from, or adds to, §5–§7 of `docs/solana/ARCHITECTURE.md`. The reason follows each one.

1. **Events are self-CPIs (§12, 2 Dec).**
   - `Deposited`, `Leaves`, `Withdrawn` and `Settled` use `emit_cpi!`. `deposit`, `transact` and `settle` gain two
     trailing accounts, `event_authority` (PDA `["__event_authority"]` = `2bZ5ESJM…`) and `program`.
   - `transact` now has 25 accounts.
   - `Leaves` and `Withdrawn` carry `nf1` and `nf2`.
   - `MarketRegistered` and `ConfigChanged` stay log events.
   - Cost: ~1.6k CU per event; +3 B per v0 transaction (the event authority is in the protocol ALT).
2. **Amount rule (§12).**
   - BUY, REDEEM and WITHDRAW need `out_amount > fee`.
   - SELL needs `out_amount > 0` and USDC proceeds > fee after the swap. Shares are not compared with micro-USDC.
   - Error: `AmountTooSmall`.
3. **Nullifiers are created manually**, not with Anchor `init`. `nullifier1` and `nullifier2` are seeds-checked
   (canonical bump) `UncheckedAccount`s. The handler first checks that they are empty and not program-owned
   (`NullifierSpent`) and that `nf1 ≠ nf2` (`DuplicateNullifier`). Only after the proof verifies does it create them
   with allocate/assign, topping up any pre-funded lamports (`token::create_pda_account`).
   - Why: Anchor's `init` runs during account loading, before any other check. A duplicate nullifier then failed with
     a System "already in use" error instead of a program error. It also cost the relayer the account creations
     before the proof was checked.
   - New errors, appended after `Overflow` so the existing codes are unchanged: `AccountInUse`, `NullifierSpent`.
4. **Config has extra fields**: `version`, `authority_bump`, `pending_admin` (two-step admin transfer:
   `propose_admin` / `accept_admin`) and `attestation_max_ttl` (the longest an attestation may claim,
   ≤ `MAX_ATTESTATION_TTL` = 24 h).
5. **`initialize` is gated by the program's upgrade authority** (`program_data.upgrade_authority == admin`, else
   `NotUpgradeAuthority`). This stops anyone from front-running initialization after deploy. Cluster ∈ {1, 2, 3} must
   be allowed by `vk::SETUP_LEVEL` (§12): `single-contributor` covers devnet and localnet only, and mainnet needs
   `ceremony`.
6. **Attestation format and placement (A1/A3).**
   - The Ed25519 instruction must be the one immediately before `deposit` or WITHDRAW `transact`.
   - All three offset-instruction indices must be `u16::MAX`, so key, signature and message all sit inside that
     instruction.
   - Message: `"veiled-screen-v1" || subject(32) || expires_at i64 LE || cluster u8` (57 B).
   - `expires_at − now ≤ attestation_max_ttl`.
7. **WITHDRAW pays only the recipient's canonical USDC ATA**, which must exist and be owned by `recipient`. The
   relayer creates it if needed. It is passed as the optional account `recipient_usdc`.
8. **`tvl`** = Σ deposits − Σ withdrawn `out_amount`, saturating at 0, so trading profits can exit. The 24 h wallet
   window starts at the first deposit of the window and resets after `WINDOW_SECS`.
9. **`register_market` checks more**: the market account must be the canonical pm-AMM PDA `["market", id LE]` of the
   current 443-byte layout (older devnet layouts have other offsets), with our collateral mint, unresolved and before
   `end_ts`. Pool YES/NO accounts that were pre-funded with lamports are still created. `curated` = the market's
   authority is our Authority PDA. The payer is any signer. In practice the relayer pays (§12).
10. **`create_curated_market` takes `authority_funding`** (lamports from the admin to the Authority PDA, which pays
    pm-AMM's rent for the market accounts). Liquidity comes from the Treasury. Recovering curated liquidity after
    resolution (`withdraw_liquidity`) is not implemented.
11. **`withdraw_treasury(amount)` takes the destination as an account `to`.** It can be any USDC token account except
    the pool's or the Treasury's own.
12. **`dao_usdc` is not pinned in `transact`.** pm-AMM itself checks it, by owner (protocol DAO) and mint. `Config.dao_usdc`
    is kept for clients and the ALT, and is updatable with `update_config(dao_usdc)`.
13. **REDEEM passes the full market account set**, because the first REDEEM of a market settles the pool's position
    inline (`claim_winnings`). After that the accounts are only checked against the record.
14. **No tree rollover.** `insert_pair` fails with `TreeFull` at 2^20 leaves.

## Test environment

- LiteSVM 0.18.3 (Agave 4.3) needs Rust ≥ 1.97.1. `scripts/test.sh` installs 1.98.1 into `$VEILED_B/rustup` and
  never touches the system toolchain.
- LiteSVM's `add_program` has no upgrade authority, so the harness rewrites ProgramData (loader v3) to make the test
  admin the upgrade authority.
- Address lookup tables are written directly in the table format, then the slot is advanced by one.
- Third-party binaries are dumped from devnet: pm-AMM, SPL Token (p-token, as on devnet and mainnet) and Metaplex.
- Proofs come from `circuits/scripts/prove-cli.mjs` (A's prover) with the current `circuits/build` artifacts.
- `fixtures.rs` checks A's `circuits/fixtures/v2.json` on chain.

## Integration findings

- pm-AMM: markets need ≥ 300 s duration (`InvalidDuration`). `claim_winnings` ignores its amount argument and claims
  the whole balance. `swap` fails with `InsufficientOutput` when the output is 0, even with `min_output = 0`, so dust
  sales cannot reach the program's own proceeds check.
- The runtime rejects a transfer that would leave a new account with 0 < lamports < the 0-byte rent minimum. The
  smallest pre-fund grief is therefore that minimum. The tests cover it and a larger one.
- `wallet.planTransact` (A) still requires `outAmount > fee` for SELL. That is stricter than the program, so it is
  harmless, but it could be relaxed to `> 0` under the §12 rule.
- On localnet (scripts/e2e harness, separate ports), the SDK's `initialize`, `update_config`, `register_market` and
  deposit-through-ALT work against the real validator. `eventsFromTransaction` reads `Deposited` back from
  `getTransaction`, including the ALT-loaded event authority. See `sdk-tests/localnet.test.ts`.
