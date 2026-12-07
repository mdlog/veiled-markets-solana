# Workstream B notes: Solana program

## Deviations from ARCHITECTURE.md

Each item below differs from, or adds to, §5–§7 of `docs/solana/ARCHITECTURE.md`. The reason follows each one.

1. **Events are self-CPIs (§12, 2 Dec).**
   - `Deposited`, `Leaves`, `Withdrawn` and `Settled` use `emit_cpi!`. `deposit`, `transact` and `settle` gain two
     trailing accounts, `event_authority` (PDA `["__event_authority"]` = `2bZ5ESJM…`) and `program`.
   - `transact` had 26 accounts after this (25 before §12's `input_tree`; `relayer_usdc` became `treasury_usdc`).
     The venue stage added four optional ones (item 15), so it has 30.
   - `Leaves` and `Withdrawn` carry `nf1` and `nf2`.
   - `MarketRegistered`, `ConfigChanged`, `ConfigProposed` and `TreeAdvanced` stay log events.
   - Cost: each event self-CPI uses 421 CU inside the callee plus about 1k CU of invoke overhead (`perf.rs`, CI run
     47704498985, 6 Dec; 580 CU when first measured); +3 B per v0 transaction (the event authority is in the
     protocol ALT).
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
   `propose_admin` / `accept_admin`), `attestation_max_ttl` (the longest an attestation may claim,
   `MIN_ATTESTATION_TTL` 300 s ≤ it ≤ `MAX_ATTESTATION_TTL` 24 h), and the §12 fields `active_tree`, `max_fee`,
   `min_deposit`, `max_buy_bps`, `pending_eta`, `pending` (see "Security review fixes").
5. **`initialize` is gated by the program's upgrade authority** (`program_data.upgrade_authority == admin`, else
   `NotUpgradeAuthority`). This stops anyone from front-running initialization after deploy. Cluster ∈ {1, 2, 3} must
   be allowed by `vk::SETUP_LEVEL` (§12): `single-contributor` covers devnet and localnet only, and mainnet needs
   `ceremony`.
6. **Attestation format and placement (A1/A3).**
   - The Ed25519 instruction must be the one immediately before `deposit` or WITHDRAW `transact`.
   - All three offset-instruction indices must be `u16::MAX`, so key, signature and message all sit inside that
     instruction.
   - Message (§12 I-01): `"veiled-screen-v1" || program_id(32) || subject(32) || expires_at i64 LE || cluster u8`
     (89 B). Ed25519 data offsets are unchanged (pk 16, signature 48, message 112).
   - `expires_at − now ≤ attestation_max_ttl`.
   - The key must be `Config.screening_signer`, or the pending one while a signer rotation is pending (F-04).
7. **WITHDRAW pays only the recipient's canonical USDC ATA**, which must exist and be owned by `recipient`. The
   relayer creates it if needed. It is passed as the optional account `recipient_usdc`.
8. **TVL cap = Pool USDC's live balance** (§12 F-06): a deposit fails with `TvlCapExceeded` if
   `pool_usdc.amount + amount > tvl_cap`. The old `Config.tvl` counter is gone (it drifted from the balance and
   blocked deposits after trading profits). The 24 h wallet window starts at the first deposit of the window and
   resets after `WINDOW_SECS`.
9. **`register_market` checks more**: the market account must be the canonical pm-AMM PDA `["market", id LE]` of the
   current 443-byte layout (older devnet layouts have other offsets), with our collateral mint, unresolved and before
   `end_ts`. Pool YES/NO accounts that were pre-funded with lamports are still created. `curated` = the market's
   authority is our Authority PDA. The payer is any signer. In practice the relayer pays (§12). External markets
   register with `listed = false` (§12 F-05); curated ones are listed. Only the admin lists (`set_market_listed`).
10. **`create_curated_market` takes `authority_funding`** (lamports from the admin to the Authority PDA, which pays
    pm-AMM's rent for the market accounts). Liquidity comes from the Treasury. Recovering curated liquidity after
    resolution (`withdraw_liquidity`) is not implemented.
11. **`withdraw_treasury(amount)` takes the destination as an account `to`.** It can be any USDC token account except
    the pool's or the Treasury's own.
12. **`dao_usdc` is not pinned in `transact`.** pm-AMM itself checks it, by owner (protocol DAO) and mint. `Config.dao_usdc`
    is kept for clients and the ALT, and is updatable with `update_config(dao_usdc)`.
13. **REDEEM passes the full market account set**, because the first REDEEM of a market settles the pool's position
    inline (`claim_winnings`). After that the accounts are only checked against the record.
14. **Tree rollover** replaced the single tree (§12 F-02); see "Security review fixes". A full tree still fails with
    `TreeFull` at 2^20 leaves, but rollover is allowed from `ROLLOVER_MARGIN` free leaves on.
15. **Venue actions 5–17 (2–3 Dec).** `transact` also runs the private actions of `veiled_venue` by CPI: markets 5–11,
    turbo 12–13 (since 6 Dec also the launch pledge, withdrawal and exit), parlays 14–15 and evidence pots 16–17. The
    venue's own report is `programs/veiled_venue/REPORT.md`.
    - Four optional accounts follow the pm-AMM ones: `venue_market`, `venue_program`, `venue_config`, `venue_vault`.
      PARLAY_BUY / PARLAY_CLAIM and EVIDENCE_COMMIT / EVIDENCE_CLAIM add remaining accounts (the legs and the parlay
      globals; the pot and its market). `TransactArgs` is unchanged.
    - Five more note kinds, each derived from the action and the venue account, never from the caller: 3 venue LP
      (sub = LP class: 0 regular from LP_ADD, 1 founder from MKT_CREATE), 4 turbo stake or launch pledge (sub = side),
      5 parlay ticket, 6 venue shares (sub = outcome), 7 evidence item. The asset is the id at byte 8 of the venue
      account (`venue::market_id_of`), or, for an account the action creates, the id derived from bound fields
      (MKT_CREATE's metadata hash, PARLAY_BUY's ticket, EVIDENCE_COMMIT's market id and `nf1`). The circuit did not
      change.
    - The proof's bound fields carry the new parameters, so the ext hash did not change: `recipient` is MKT_CREATE's
      metadata hash, PARLAY_BUY's outcomes (byte i = leg i) and EVIDENCE_COMMIT's content hash; it must be zero for
      every other action 5–17. MKT_CREATE's `side` is the outcome count and its `min_output` packs the close time
      and the resolution deadline; PARLAY_BUY's `side` is the leg count.
    - The CPI target is the constant `VENUE_PROGRAM_ID`, the return data is read only from it, and both USDC deltas
      (Pool USDC and the venue vault) are measured: invariants V1–V7 (REPORT.md "V1–V7").

## Security review fixes (§12, review of 2 Dec)

Interface as in ARCHITECTURE §12 unless noted. Error codes appended (existing codes unchanged): `FeeTooHigh` 6048,
`TreeMismatch` 6049, `TreeNotFull` 6050, `ValidityTooLong` 6051, `BuyTooLarge` 6052, `NoPendingConfig` 6053,
`TimelockNotExpired` 6054, `BadProofEncoding` 6055. `review_poc.rs` now holds one regression test per finding (11).

- **F-01 fee recipient.** `transact`'s fee account is `treasury_usdc`, pinned to the Treasury PDA
  (`CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85`, `BadFeeRecipient`), and the ext hash binds that address. A
  relayer is paid off-chain from the Treasury. `min_fee ≤ fee ≤ max_fee ≤ MAX_FEE_CEILING` (1 USDC; `FeeTooHigh`).
- **F-02 rollover.** Trees are PDAs `["tree", id u32 LE]`; `Config.active_tree` receives every new leaf.
  - **Deviation: `advance_tree(id: u32)` grows the account in steps.** A Tree is 66,880 B (2,048 roots), more than
    one instruction may allocate (10,240 B, `MAX_PERMITTED_DATA_INCREASE`), and a PDA cannot be created by a client
    as a zero-init account. So each call creates (first step) or grows ["tree", id] by 10,240 B, topping up rent
    from the payer; the call that reaches full size writes the header and makes it active. One rollover =
    7 calls in one transaction (442–474 B, ≤ 37.5k CU each). Accounts: payer (signer, mut), config (mut),
    `tree` = ["tree", id − 1] (["tree", 0] for id 0; IDL seed path `id.saturating_sub(1)`, which Anchor TS cannot
    resolve: use the SDK's `ix.advanceTree`), `next_tree` = ["tree", id] (mut), system_program.
  - `id` is an argument (not derived from Config) so that a transaction prepared for one rollover can never grow
    the wrong tree, and so surplus or raced calls are harmless: a call for the already active, complete tree is a
    no-op. `id = 0` bootstraps after `initialize` (which no longer creates a tree). `id = active + 1` needs the
    active tree to have ≤ `ROLLOVER_MARGIN` free leaves (`TreeNotFull`); any other id fails (`TreeMismatch`).
    Permissionless: whoever calls pays the rent (~0.466 SOL). Lamports pre-sent to the next PDA count toward it.
  - `ROLLOVER_MARGIN` = 2^17 leaves. Rationale: an insert pair costs ~44k CU of write-locked work on the active
    tree, so at the 12M CU per-account block limit at most ~545 leaves land per slot; 2^17 free leaves are
    ≥ ~240 slots (~1.5 min) of a sustained worst-case burst for a keeper to finish the 7 steps, and far more at
    realistic load.
  - `transact` takes `args.tree_id` (u32, right after `root`), a read-only `input_tree` and the mutable active
    `tree`. Checks: `tree.id == active_tree`, `input_tree.id == tree_id`, root in `input_tree`'s ring
    (`TreeMismatch` / `UnknownRoot`). When both are the same tree the same account is passed twice. `tree_id` is
    not in the ext hash (circuits/NOTES.md #7): a root determines its tree, and the account checks bind it.
  - Nullifiers stay global across trees (PDA ["nf", nf]), so a note cannot be spent twice via two trees.
  - `deposit` inserts into the active tree only. `Deposited` and `Leaves` start with `tree: u32`.
  - IDL constants: a `usize` cannot be an Anchor `#[constant]`, so the exported names are `ROOT_HISTORY` (u32 2048),
    `TREE_ACCOUNT_BYTES` (u32 66,880), `TREE_GROWTH_BYTES` (u32 10,240), `ROLLOVER_MARGIN` (u64 131,072).
- **F-03 root history** = 2,048 roots per tree, checked newest first. Pushing a pending proof's root out of the ring
  takes 2,048 inserts: by deposits that is ≥ 2,048 USDC locked (`min_deposit` 1 USDC, within wallet caps); by
  `transact` spam it is ≥ 2,048 × `min_fee` (20.48 USDC) plus ~3.7 SOL of unrecoverable nullifier rent. A proof
  whose root did expire is re-proved against a newer root (A's `rebasePlan`). Rollover freezes a closed tree's
  ring, so proofs against a closed tree never expire. Test: `f03_pending_exit_survives_a_deposit_burst`.
- **F-04 bounded and timelocked settings.** `update_config` changes only guardian, `min_deposit`, `max_deposit`,
  `wallet_cap_24h`, `tvl_cap`, `max_buy_bps` and `dao_usdc` (immediate); pause and listing stay immediate.
  The screening signer, `attestation_max_ttl`, `min_fee` and `max_fee` change through `propose_config(update)` →
  `apply_config` after `config_timelock(cluster)` (localnet 0, devnet 600 s, mainnet 72 h), or `cancel_config`.
  The proposal is validated when proposed and again when applied. While a signer rotation is pending, attestations
  by the current and the proposed signer are both accepted, so exits in flight are never cut off.
- **F-05 BUY cap.** External markets register unlisted. A BUY needs `amount_in = out_amount − fee ≤ max_buy_bps ×
  liquidity / 10,000` (`BuyTooLarge`; `max_buy_bps` default 1,000 = 10 %). **Liquidity = the market vault's USDC
  amount** (pm-AMM `market_vault`, checked to be the market's own vault, `MarketMismatch`). Why the vault and not
  pm-AMM's internal liquidity parameter: it is the USDC actually backing the market, it is a plain token balance
  the program can read without depending on pm-AMM's account layout beyond the vault address, it cannot be
  inflated without depositing real USDC, and it grows with trading volume, so the cap scales with genuine depth.
- **F-06** TVL cap against Pool USDC's live balance (item 8).
- **I-01** program id in the attestation message (item 6). **I-07** `valid_until ≤ now + MAX_VALID_FOR` (3,600 s;
  `ValidityTooLong`).
- **Deviation (coordinator decision): 128-byte compressed proof.** `TransactArgs.proof: [u8; 128]` = A (negated,
  compressed G1, 32) ‖ B (compressed G2, x.c1 ‖ x.c0, 64) ‖ C (compressed G1, 32), big-endian, flags in byte 0
  (0x80 = larger y, 0x40 = infinity). Decompressed with groth16-solana 0.3.1 `decompress_g1` / `decompress_g2`.
  Canonical encoding is enforced by re-compressing (`solana_bn254` `alt_bn128_g{1,2}_compress_be`) and
  comparing bytes, and the identity is rejected: a malformed, off-curve or aliased (x + p) point fails with
  `BadProofEncoding`, never a panic and never a different point. A point on the twist outside the G2 subgroup
  decompresses, and the pairing syscall rejects it (`InvalidProof`). Tests: `fixtures.rs`
  `malformed_or_non_canonical_points_fail_with_a_program_error` (21 variants) and A's `proof_not_on_curve` /
  `bad_proof` fixtures.
  - Why: WITHDRAW with input tree ≠ active tree measured 1,229 B with the 256 B proof (3 B under the packet limit);
    with 128 B it is 1,101 B. Extra cost: ~16.3k CU per `transact` (A + B decompression with checks 15,229 CU
    measured, C ~1.1k).
  - Feature gates, checked 2 Dec 2026 on devnet and mainnet-beta: `alt_bn128` compression syscalls
    `EJJewYSddEEtSZHiqugnvhQHiWyZKjkFDQASd7oKSagn` active on devnet since epoch 716 (slot 309,312,000) and on
    mainnet since epoch 641 (slot 276,912,000); `alt_bn128` syscalls `A16q37opZdQMCbe5qJ6xpBB9usykfv8jZaMkxvZQi4GJ`
    active on devnet since epoch 546 and on mainnet since epoch 638.

## Test environment

- LiteSVM 0.18.3 (Agave 4.3) needs Rust ≥ 1.97.1. `scripts/test.sh` installs 1.98.1 into `$VEILED_B/rustup` and
  never touches the system toolchain.
- LiteSVM's `add_program` has no upgrade authority, so the harness rewrites ProgramData (loader v3) to make the test
  admin the upgrade authority.
- Address lookup tables are written directly in the table format, then the slot is advanced by one.
- Third-party binaries are dumped from devnet: pm-AMM, SPL Token (p-token, as on devnet and mainnet) and Metaplex.
- Both programs run: `veiled.so` and `veiled_venue.so` (`VEILED_SO`, `VENUE_SO`; `scripts/test.sh` builds them when
  missing). The through-`veiled` suites set the venue's caller authority to `veiled`'s Authority PDA, as on devnet;
  the venue-only suites use a test key.
- Oracle accounts are captured devnet bytes, patched per test: Pyth `PriceUpdateV2` (`crates/veiled-pyth/fixtures`)
  and Chainlink `Transmissions` (`crates/veiled-chainlink/fixtures`), written with their real owners.
- Proofs come from `circuits/scripts/prove-cli.mjs` (A's prover) with the current `circuits/build` artifacts.
- `fixtures.rs` checks A's `circuits/fixtures/v2.json` on chain, with the clock inside its `submitClockWindow`
  (`valid_until` is fixed at 2,000,000,000; I-07).
- Rollover tests write the active tree's `next_index` to `TREE_CAPACITY − ROLLOVER_MARGIN`, advance, then restore it
  (`Env::roll_over`); roots and frontier are untouched, so the closed tree's notes stay provable.

## Integration findings

- pm-AMM: markets need ≥ 300 s duration (`InvalidDuration`). `claim_winnings` ignores its amount argument and claims
  the whole balance. `swap` fails with `InsufficientOutput` when the output is 0, even with `min_output = 0`, so dust
  sales cannot reach the program's own proceeds check.
- The runtime rejects a transfer that would leave a new account with 0 < lamports < the 0-byte rent minimum. The
  smallest pre-fund grief is therefore that minimum. The tests cover it and a larger one.
- `wallet.planTransact` (A) still requires `outAmount > fee` for SELL. That is stricter than the program, so it is
  harmless, but it could be relaxed to `> 0` under the §12 rule.
- On localnet (a solana-test-validator with the scripts/e2e programs), the SDK's `initialize`, the 7-step tree-0
  bootstrap (real runtime: account growth and rent top-up), `propose_config` + `apply_config` (localnet timelock 0),
  `register_market` and deposit-through-ALT work. `eventsFromTransaction` reads `Deposited` (with `tree`),
  `TreeAdvanced` and `ConfigProposed` back from `getTransaction`. See `sdk-tests/localnet.test.ts`.
  `scripts/e2e/start-localnet.sh` binds gossip to the default port 8000, so a second harness next to C's fails
  ("Address already in use"); B's run started the validator by hand with `--gossip-port 28000
  --dynamic-port-range 28001-28040`.

## Venue: launches (6 Dec, the minimal cut of `docs/solana/LAUNCH-DESIGN.md`)

Details, formulas and tests: `programs/veiled_venue/REPORT.md` "Launches".

- **New account:** `Launch` `["launch", market_id u64 LE]`, 190 B, `market_id` at byte 8 (where `Market.id` sits).
  `Market.launch_lp_rate: [u32; 2]` takes the last 8 reserved bytes (464..472); `[0, 0]` on every other market.
  `Market` stays 472 B and has no reserved bytes left.
- **New instructions:** `propose_launch(LaunchParams)` (any payer), `graduate_launch()` (anyone),
  `cancel_launch()` (admin). No existing instruction's arguments or accounts changed.
- **Private actions, no `veiled` change:** `execute` 12 (TURBO_BET) against a Launch pledges and mints
  `(4, market_id, side)`; 13 (TURBO_CLAIM) against the Launch withdraws 1:1, against its graduated Market exits.
  Any other account goes to `execute_turbo` exactly as before, so turbo rounds are untouched.
- **Errors:** 6138–6149 appended (`LaunchMismatch` … `LaunchExitTooEarly`). **Events:** `LaunchProposed`,
  `LaunchPledged`, `LaunchWithdrawn`, `LaunchGraduated`, `LaunchCancelled`, `LaunchExited` (log events).
- **Upgrade:** the venue ELF is 1,091,776 B, over the devnet ProgramData (1,016,616 B): extend by ≥ 75,205 B
  (one 65,536 B extend is not enough). `veiled.so` is byte-identical to the economics build.

## Venue: turbo on Chainlink Data Feeds (6 Dec, f856003)

Details and tests: `programs/veiled_venue/REPORT.md` "Turbo on Chainlink Data Feeds"; the feeds and the cadence:
`docs/solana/research/chainlink-devnet.md`.

- **No new account, instruction, argument or error.** `open_round` and `settle_round` read the price account through
  `turbo/oracle.rs`, which picks the parser by the account's owner: the Pyth receiver (`PriceUpdateV2`, as before)
  or the Chainlink store `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny` (`Transmissions`, read directly, no CPI).
  Any other owner is `TurboBadPriceAccount`.
- **A Chainlink feed's `feed_id` is its account's own 32 bytes** (the account carries no feed id;
  `TurboWrongFeedId` otherwise). Its latest round maps to `price = answer`, `conf = 0`, `exponent = −decimals`
  (≤ 18), `publish_time = timestamp`; every other round rule is shared with Pyth.
- **Close window floor:** 20 s for a Chainlink feed (`feed_id == price_account`), 60 s for Pyth, 150 s for Pyth
  BTC/USD. Devnet runs SOL, BTC, ETH and LINK on Chainlink with a 30 s window.
- **New crate** `crates/veiled-chainlink` (`no_std`, no dependencies), a workspace member and a path dependency of
  the venue. CI's crate step (`--lib`) does not run its 16 tests in `tests/parse.rs`.
- **Rounds keep their oracle:** a round copies the price account at open, so rounds opened on Pyth before the switch
  settle on Pyth.
- **Upgrade:** `veiled_venue` on devnet on 6 Dec at 07:47 UTC (slot 530,032,839, `646Frt…TB9o`). `veiled` did not
  change (sha256 `647960af…`, as in the launch build).
