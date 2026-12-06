# Veiled Markets on Solana — Architecture and interface contracts (v1)

Status: locked 2026-12-02 for the build. Product scope: `PRD.md`. Evidence for every number here:
`spikes/solana-zk/README.md`, `spikes/pmamm-cpi/README.md`, `research/03-feasibility-compliance.md`.
Any change to a section marked **CONTRACT** must be agreed by every workstream that consumes it and recorded in
§12 (change log). Everything else is the owning workstream's call.

## 1. Repository layout

```
solana/              Anchor workspace: programs/veiled (the program), tests (Rust, LiteSVM/Mollusk + pm-AMM .so)
circuits/            spend_v2.circom, circuit tests, build + ceremony scripts, exported vk for the program
packages/sdk/        TypeScript SDK (ESM) shared by web, services and e2e tests
services/api/        Node 22 service: relayer, indexer, screening, market + radar API
web/                 Frontend (Vite, React, TypeScript)
docs/solana/         Product, architecture, runbooks, trust model
spikes/              Evidence from 2 Dec (read-only reference)
```

The pre-hackathon NEAR/Aleo baseline (`frontend/`, `backend/`, `near/`, `sdk/`) is the tag `pre-solana-hackathon`; its
folders left the branch on 5 Dec 2026. Code reused from it says so in its first line and in the commit message.

Build caches go on the external drive (`/home` is nearly full): `CARGO_TARGET_DIR` and `node_modules` under
`/media/mdlog/mdlog/build-cache/veiled-solana/<workstream>/` (symlink `node_modules` if needed, as the NEAR repo did).

Toolchain: Rust 1.95 (host) / `cargo-build-sbf` 3.1.14 (platform-tools v1.52), `anchor-lang` 1.2.2,
Node 22, circom 2.1.x + snarkjs 0.7.5, circomlib 2.0.5. Cluster for v1: **devnet**.

## 2. External programs and constants (CONTRACT)

| Name | Value |
|---|---|
| Veiled program | `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i` (keypair outside the repo, `build-cache/veiled-solana/keys/`) |
| pm-AMM program (devnet + mainnet) | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| Devnet collateral (mUSDC, 6 dp) | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| pm-AMM DAO fee owner | `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph` (devnet ATA for mUSDC `8b3zL2mX…m7Dp`, see spike README) |
| SPL Token | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (p-token on clusters) |
| pm-AMM IDL | `spikes/pmamm-cpi/program/idls/pm_amm.json` (use `declare_program!`) |
| Field | BN254 scalar field `r = 21888242871839275222246405745257275088548364400416034343698204186575808495617` |
| Poseidon | circomlib parameters (`sol_poseidon` Bn254X5 BigEndian; `light-poseidon new_circom`; `circomlibjs`) |
| Tree | depth 20, leaves inserted in pairs, zero leaf 0, `zeros[i+1] = P(zeros[i], zeros[i])`, last 2,048 roots kept per tree; trees roll over (§12) |

## 3. Note scheme v2 (CONTRACT)

```
sk          = field(sha256(walletSignature("Veiled Markets: unlock my private balance on Solana.\nNo transaction. Version 2.")))
pk          = P(sk)
origin      = P(hi128(walletPubkey), lo128(walletPubkey))         // 32-byte pubkey, big-endian halves
inner       = P(pk, blinding)                                    // blinding: random field element
ownerBlind  = P(inner, origin)
commitment  = P(kind, asset, sub, amount, ownerBlind)            // Poseidon(5)
nullifier   = P(sk, commitment)
```

`field(x)` = big-endian integer mod r. Every note of a user carries the **origin** of the wallet that deposited it;
the circuit forces change notes and minted notes to keep the same `pk` and `origin` (no transfers between people),
and a withdrawal can only pay the wallet whose `origin` the notes carry (B1, §7).

| kind | meaning | asset | sub | amount |
|---|---|---|---|---|
| 1 | private USDC balance | 1 | 0 | micro-USDC |
| 2 | outcome shares | pm-AMM `market_id` (u64) | 1 = YES, 2 = NO | outcome token base units |

Memo (per leaf, opaque on chain, ≤ 96 bytes): `iv(12) || AES-256-GCM(key, plaintext) || tag(16)` with
`key = HKDF-SHA256(ikm = sha256(walletSignature), salt = "veiled", info = "memo-v2", 32)`.
Plaintext: `version u8 (=2) || kind u8 || asset u64 LE || sub u8 || amount u64 LE || blinding 32 BE`.
For a minted note the amount is unknown when proving: write 0 and take the amount from the `Leaves` event.
A wallet finds its notes by trial-decrypting memos (the indexer serves them in order).

## 4. Circuit `circuits/spend_v2.circom` (CONTRACT)

Changes from `near/circuits/spend.circom`: origin binding, minted-note binding, origin reveal for withdrawals.
Everything else (two inputs of the same (kind, asset, sub), dummy second input with amount 0, 128-bit ranges,
change for the same owner) is unchanged.

Public signals, **in this order**:

| # | signal | meaning |
|---|---|---|
| 0 | root | a known tree root |
| 1 | nullifier1 | `P(sk, c1)` |
| 2 | nullifier2 | `P(sk, c2)` |
| 3 | changeCommitment | `P(kind, asset, sub, in1+in2-outAmount, P(P(pk, changeBlinding), origin))` |
| 4 | kind | of the spent notes |
| 5 | asset | of the spent notes |
| 6 | sub | of the spent notes |
| 7 | outAmount | amount released to the program |
| 8 | extDataHash | §6, bound (squared) |
| 9 | mintOwnerBlind | `P(P(pk, mintBlinding), origin)` — owner field of the note the program mints |
| 10 | revealOrigin | boolean |
| 11 | originOut | `revealOrigin * origin` |

Private: `sk, origin, inAmount[2], inBlinding[2], pathElements[2][20], pathIndices[2][20], changeBlinding,
mintBlinding`. Input commitments use `ownerBlind = P(P(pk, inBlinding[j]), origin)`.

Deliverables: circuit, tests (valid spends, wrong origin, transfer attempt, reveal mismatch, dummy input, ranges),
`build/` artifacts (wasm, zkey, `verification_key.json`), `vk.rs` generator for the program, fixtures JSON for
program/SDK tests (deposit + buy + sell + redeem + withdraw proofs against a known tree), and the ceremony scripts
(§10). Powers of tau: the same PSE perpetual ptau as v1 (2^15 is enough if the constraint count stays under it; else
2^16).

## 5. Program `veiled` (CONTRACT for accounts, instructions, events)

Anchor 1.2.2. Proof format on chain: `A(negated, 64) || B(128, c1||c0 per coordinate) || C(64)`, big-endian
(conversion as in `spikes/solana-zk/native`). Verification via `groth16-solana` 0.3.1 with the v2 vk.

### 5.1 Accounts and seeds

| Account | Seeds | Contents |
|---|---|---|
| Config | `["config"]` | admin, guardian, screening_signer (ed25519 pubkey), usdc_mint, pmamm_program, dao_usdc, tree, authority + bump, pool_usdc, treasury_usdc, min_fee, max_deposit, wallet_cap_24h, tvl_cap, tvl, deposits_paused, cluster u8, version u8 |
| Tree | `["tree"]` | zero-copy: next_index u64, filled[20], roots[128], root_index |
| Authority | `["authority"]` | system-owned, data-less; signs every pm-AMM CPI and owns pool token accounts |
| Pool USDC | `["usdc"]` | token account, owner = Authority (note backing only) |
| Treasury USDC | `["treasury"]` | token account, owner = Authority (curated-market liquidity, creator fees, protocol fees) |
| MarketRecord | `["mkt", market]` | market, market_id, yes_mint, no_mint, pool_yes, pool_no, curated bool, listed bool, settled bool, winning_side u8 |
| Pool YES / NO | `["pos", market, [side]]` | token accounts, owner = Authority |
| Nullifier | `["nf", nullifier]` | empty; existence = spent (canonical bump only) |
| Depositor | `["dep", wallet]` | window_start i64, amount_in_window u64 |

### 5.2 Instructions

| Instruction | Signer(s) | Effect |
|---|---|---|
| `initialize(params)` | admin | create Config, Tree, Authority, Pool USDC, Treasury USDC |
| `update_config(params)` | admin | caps, fees, screening_signer, guardian, admin (two-step: `propose_admin` / `accept_admin`) |
| `set_deposits_paused(bool)` | guardian or admin | pause/unpause deposits only (withdrawals and trades never pausable) |
| `register_market()` | anyone (payer) | checks the pm-AMM market (owner, collateral mint = config, not resolved, end_ts in the future), creates MarketRecord + pool YES/NO |
| `set_market_listed(bool)` | admin | delist a market for new buys (sells/redeems always allowed) |
| `deposit(amount, inner, memo)` | depositor | requires an Ed25519 screening attestation instruction immediately before (§7); enforces caps; transfers USDC to Pool USDC; `commitment = P(1,1,0,amount,P(inner, origin(depositor)))`; inserts (commitment, 0) |
| `transact(nf1, nf2, args)` | relayer (fee payer) | one private action: BUY, SELL, REDEEM, WITHDRAW (§5.3) |
| `settle()` | anyone | after pm-AMM resolution: CPI `claim_winnings` for the pool's whole position; sets settled + winning_side |
| `create_curated_market(params)` | admin | CPI pm-AMM `initialize_market` (authority = Authority PDA) + `deposit_liquidity` from Treasury; registers the market with curated = true |
| `resolve_curated_market(side)` | admin | CPI pm-AMM `resolve_market` for a curated market after expiry |
| `withdraw_treasury(amount, to)` | admin | move treasury funds (never Pool USDC) |

### 5.3 `transact`

`TransactArgs { proof[256], root[32], change_commitment[32], out_amount u64, action u8, side u8, min_output u64,
fee u64, mint_owner_blind[32], reveal_origin u8, origin_out[32], valid_until i64, recipient Pubkey, new_memo bytes,
change_memo bytes }`, nullifiers passed as separate args first (as in the spike).

Checks common to every action: nf1 ≠ nf2; root known; `fee ≥ min_fee`; `now ≤ valid_until`; public inputs rebuilt
by the program (kind/asset/sub derived from action + MarketRecord, never taken from the caller); proof verifies;
nullifier PDAs created (fails if spent).

| action | spends (kind, asset, sub) | reveal_origin | effect | minted leaf |
|---|---|---|---|---|
| 1 BUY | (1, 1, 0) | 0, origin_out = 0 | swap `out_amount − fee` USDC → side via pm-AMM (min_output), fee to relayer | shares note (2, market_id, side, delta of pool side account) |
| 2 SELL | (2, market_id, side) | 0 | swap `out_amount` shares → USDC (min_output), fee from proceeds | USDC note (1, 1, 0, got − fee) |
| 3 REDEEM | (2, market_id, side) | 0 | settles inline if needed; side must be the winner; 1 share = 1 micro-USDC | USDC note (1, 1, 0, out_amount − fee) |
| 4 WITHDRAW | (1, 1, 0) | 1 | requires `origin_out == origin(recipient)` and a fresh screening attestation for `recipient`; pays `out_amount − fee` to the recipient's USDC ATA | none (inserts (change, 0)) |

Listed check: BUY requires `listed`; SELL/REDEEM/WITHDRAW never blocked. Market expiry: the relayer refuses BUY/SELL
after `end_ts` (pm-AMM would revert).

Accounting invariant (tested): Pool USDC balance ≥ USDC backing of all unspent kind-1 notes; Pool YES/NO balances ≥
unspent kind-2 notes of that market and side (until settlement). Creator fees of curated markets go straight to
Treasury: `transact` passes `creator_usdc = Treasury USDC` (owned by the Authority PDA) for curated markets, so
pm-AMM pays the creator half there inside the same CPI and Pool USDC holds only note backing.

### 5.4 Events

```
Deposited   { index u64, commitment [32], amount u64, depositor Pubkey, memo bytes, root [32] }
Leaves      { index u64, left [32], right [32], action u8, market Pubkey, side u8, minted_amount u64,
              root [32], memo_a bytes, memo_b bytes }          // right = 0 for WITHDRAW
Withdrawn   { recipient Pubkey, amount u64, fee u64 }
Settled     { market Pubkey, winning_side u8, amount u64 }
MarketRegistered { market Pubkey, market_id u64, curated bool }
ConfigChanged    { field string }
```

## 6. extDataHash v2 (CONTRACT)

```
extDataHash = sha256(
  "veiled-v2" || program_id(32) || cluster u8 || version u8(=2) || action u8 || side u8 ||
  market(32, zero for WITHDRAW) || min_output u64 LE || fee u64 LE || fee_recipient_token_account(32) ||
  recipient(32, zero unless WITHDRAW) || valid_until i64 LE ||
  u16 LE len || new_memo || u16 LE len || change_memo
) with the top 3 bits of byte 0 cleared, read big-endian.
```
cluster: 1 = devnet, 2 = mainnet, 3 = localnet. `mint_owner_blind`, `reveal_origin` and `origin_out` are public
inputs, not in ext.

## 7. Compliance controls (A1–A5 + B1)

| Control | Where | Rule |
|---|---|---|
| A1 Screened deposits | services/api + program | `GET /v1/screen?address=` returns `{address, expires_at, signature}`; message = `"veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8`, signed by `screening_signer`. The deposit transaction carries the Ed25519 program instruction right before `deposit`; the program checks it via the instructions sysvar. Provider: Range risk API when a key is configured (reject score ≥ 7), else a local deny list (devnet). |
| A2 Caps | program | `max_deposit` per tx, `wallet_cap_24h` per depositor (Depositor PDA), `tvl_cap` on Config.tvl |
| A3 Screened exits | program | WITHDRAW requires an attestation for `recipient` |
| A4 Pause deposits only | program | guardian/admin; trades, redeems and withdrawals never pausable |
| A5 Selective disclosure | sdk + web | per-note receipt (opening + leaf index, verifiable against chain); full-history export (memo key + note list) |
| B1 Origin-bound notes | circuit + program | §3/§4: value never changes owner; exits only to the origin wallet |

## 8. Services `services/api` (CONTRACT for HTTP)

Node 22, TypeScript. Storage: Postgres in deployment, SQLite for local/dev, behind one repository interface.
Chain data via an RPC URL from env (Helius devnet). Secrets only from env, never logged.

| Method + path | Purpose |
|---|---|
| `GET /v1/config` | program id, cluster, mints, fees, caps, paused flag, relayer fee account, ALT addresses |
| `GET /v1/screen?address=` | attestation (A1/A3) or 403 with reason |
| `POST /v1/relay` | body `{ nf1, nf2, args (hex/base64 fields), market? }` → validates (root known, nullifiers unused, valid_until, market live, fee ≥ quote), simulates, sends v0 tx with the ALTs, returns `{ signature }`; idempotent on (nf1, nf2) |
| `GET /v1/quote?market=&action=&amount=&side=` | expected output + fee (uses pm-AMM math) |
| `GET /v1/tree?from=` | leaves `[ {index, commitment, memo, minted_amount, action, market, side, slot, block_time} ]` in order |
| `GET /v1/tree/root` | current root + next index |
| `GET /v1/markets` | all pm-AMM binary markets on the cluster with price, liquidity, end_ts, resolved, curated, registered |
| `GET /v1/markets/:market` | detail + price history (from indexed swaps) |
| `GET /v1/radar/market/:market` | holders by wallet (side, amount), Veiled pool labelled |
| `GET /v1/radar/wallet/:wallet` | that wallet's pm-AMM positions |
| `GET /v1/health` | indexer lag, relayer balance, last relay, RPC status |

Relayer: fee payer key from env; simulate before send (a revert burns ~0.6M CU); per-IP and per-nullifier rate
limits; maintains one global ALT + per-market ALT entries (extend on `register_market`); creates missing
`creator_usdc` / recipient ATAs when needed (pays rent, recovers via fee). Indexer: subscribes to program logs,
parses Anchor events, backfills from signatures, reorg-safe at `confirmed` with a `finalized` sweep.

## 9. SDK `packages/sdk` (CONTRACT for exported names)

```
notes:    deriveKeys(signature) → { sk, pk, memoKey }; origin(pubkey); inner(pk, blinding); ownerBlind(inner, origin);
          commitment(note); nullifier(sk, commitment)
memo:     encryptMemo(memoKey, plain) / decryptMemo(memoKey, bytes)
ext:      encodeExt(fields) → bytes; extDataHash(fields) → bigint
tree:     IncrementalTree (pairs), pathFor(index)
prover:   proveSpend(inputs, { wasmUrl, zkeyUrl, onProgress }) → { proof256, publicSignals } (Web Worker in web)
program:  ix.deposit / ix.transact / ix.registerMarket / ix.settle …, PDAs, IDL types
pmamm:    listMarkets(conn), readMarket(conn, market), quoteBuy/quoteSell (via @pm-amm/sdk/math)
wallet:   scanNotes(memoKey, leaves) → owned notes with spent status
api:      client for §8
```

## 10. Trusted setup and keys

- Phase 2 ceremony for `spend_v2`: at least three independent contributors (snarkjs `zkey contribute`), then a random
  beacon from a future Solana slot hash; transcript and hashes published in `circuits/ceremony/` and on the Trust page.
  Until then the UI says "single-contributor setup".
- Program upgrade authority and Config.admin: one key on devnet (`DcrXynX…`, DEVNET.md), as the Trust page says;
  mainnet needs a multisig (Squads) for both. Guardian: a separate key. Relayer and screening keys: env only, rotated
  by `update_config`. The venue committee on devnet is three operator-held keys, quorum 2 (NEAR-PORT R-9).
- Never commit keypairs; program keypairs live outside the repo (`/media/mdlog/mdlog/build-cache/veiled-solana/keys/`).

## 11. Testing

| Layer | Tests |
|---|---|
| circuit | circom_tester / snarkjs: positive + negative cases in §4 |
| program | Rust, LiteSVM or Mollusk with the dumped pm-AMM and p-token binaries: every instruction, every check, invariants, CU budget assertions (BUY worst case < 1.2M CU) |
| sdk | vitest: cross-checks against circuit fixtures (commitment, nullifier, ext hash, tree root) |
| services | vitest + localnet: relay happy path and every rejection |
| e2e | `solana-test-validator` with pm-AMM + p-token loaded: deposit → buy → sell → resolve → settle → redeem → withdraw |
| web | Playwright on the e2e stack: F1–F11 from the PRD |

## 12. Change log

- 2026-12-02: v1 locked (coordinator).
- 2026-12-02: program ID fixed (§2). Curated-market creator fees: `creator_usdc = Treasury USDC` instead of a sweep
  (§5.3, proposed by B). Setup level travels with the vk: `verification_key.json` field `"veiled_setup"` and a `SETUP_LEVEL` const in
  the generated `vk.rs`: `local-insecure` (test-only mirror, known toxic waste) → localnet only;
  `single-contributor` (A's dev zkey) → localnet + devnet, UI shows the warning; `ceremony` → any cluster.
  `initialize` checks it against `cluster`.
- 2026-12-02: SDK package is `@veiled/sdk` (subpaths `@veiled/sdk/{notes,memo,ext,tree,spend,prover,prover-worker,
  wallet,program,pmamm,api}`). `wallet.scanNotes(keys, leaves, {spent})` takes `{memoKey, pk, origin[, sk]}` (rebuilding
  a commitment needs pk + origin; spent status needs sk). `wallet.planTransact` returns circuit inputs + a camelCase
  `TransactArgs` draft (32-byte BE `Uint8Array`, u64/i64 as `bigint`, recipient all-zero unless WITHDRAW) for
  `program.ix.transact`.
- 2026-12-02 (from C's NOTES, decided by coordinator):
  - Events via `emit_cpi!` (self-CPI, not log lines) for `Deposited`, `Leaves`, `Withdrawn`, `Settled`, so a 10 KB log
    truncation can never hide a leaf. `Leaves` and `Withdrawn` also carry `nf1`, `nf2`.
  - Amount rule: BUY, REDEEM, WITHDRAW require `out_amount > fee` (same unit); SELL requires `out_amount > 0` and
    `proceeds > fee`. Either way at least one real input is spent (circuits/NOTES.md #1).
  - Nullifier rent (2 × ~0.00095 SOL per action, not recovered) is real cost: the relayer quotes it, the UI shows the
    fee split (network rent vs relayer). Devnet floors only. Mainnet roadmap: compressed nullifier set (indexed Merkle
    tree or Light compressed accounts). Nullifier creation must succeed even if someone pre-funds the PDA address
    (Anchor `init` allocate/assign path) — otherwise a revealed nullifier could be griefed into a dead note.
  - `register_market` is paid by the relayer, never by a user wallet (a user-paid registration links that wallet to
    the market): `POST /v1/markets/:market/register` (rate-limited, pm-AMM binary market with our collateral mint,
    not resolved, not expired). Curated markets are registered at creation.
  - `/v1/screen` response: `{address, expires_at, signature (hex), signer, cluster, message (hex, the 57 signed
    bytes)}`, TTL ≤ on-chain `attestation_max_ttl` − 30 s. Additive endpoints: `GET /v1/nullifiers`,
    `POST /v1/admin/relayer/pause` (Bearer), `/v1/quote` also takes `slippage_bps`, `recipient`. `/v1/config` exposes
    `fee_account` (must equal the fee recipient bound in proofs).
- 2026-12-02 — **security review fixes** (`docs/solana/reviews/program-review-2026-12-02.md`, decided by coordinator):
  - **F-01 (fee channel).** The fee recipient is always **Treasury USDC** (program checks
    `fee_recipient == Config.treasury_usdc`; ext still binds it). `fee ≤ Config.max_fee ≤ MAX_FEE_CEILING`
    (const 1 USDC = 1_000_000) and `min_fee ≤ max_fee`. The relayer operator is reimbursed from Treasury by the admin
    (v2: on-chain relayer registry). `/v1/config.fee_account` = Treasury USDC.
  - **F-02 (tree full).** Tree rollover: trees are `["tree", id u32 LE]`; `Config.active_tree`. A permissionless
    `advance_tree` creates tree `id+1` once the active tree is full (or within `ROLLOVER_MARGIN` leaves of full) and
    makes it active. Closed trees keep their root ring, so their notes stay spendable. `transact` takes
    `input_tree` (read-only, root check; `args.tree_id`) and the active tree (insert); both inputs of one proof must be
    in the same tree. `deposit` inserts into the active tree. `Deposited` and `Leaves` gain `tree: u32`.
    `Config.min_deposit` (default 1 USDC). Services alarm at 75 % of the active tree.
  - **F-03 (root flush).** `ROOTS = 2048` per tree (Tree account > 10 KB: created by the client with
    `create_account`, then initialized with Anchor `zero`). Clients re-prove automatically on `UnknownRoot`.
  - **F-04 (admin freeze).** `min_fee ≤ max_fee ≤ MAX_FEE_CEILING`; `attestation_max_ttl ≥ 300 s`.
    Exit-affecting changes (`screening_signer`, `attestation_max_ttl`, `min_fee`, `max_fee`) are **timelocked**:
    `propose_config` → `apply_config` after `CONFIG_TIMELOCK` (localnet 0, devnet 600 s, mainnet 72 h); during the
    delay attestations from the old and the new screening signer are both accepted. Caps, `min_deposit`, deposit
    pause and listing stay immediate (they cannot block exits).
  - **F-05 (creator-controlled markets).** `register_market` creates the record with `listed = false` unless the
    market is curated; the admin lists external markets after vetting (resolver, liquidity, time to expiry). BUY also
    requires `amount_in ≤ Config.max_buy_bps × market liquidity / 10_000` (default 1_000 = 10 %). SELL/REDEEM never
    depend on `listed`.
  - **F-06 (TVL drift).** The TVL cap reads the Pool USDC balance at deposit time (`pool_usdc.amount + amount ≤
    tvl_cap`); `Config.tvl` is removed.
  - **I-01.** Attestation message adds the program ID:
    `"veiled-screen-v1" || program_id(32) || subject(32) || expires_at i64 LE || cluster u8` (89 B).
  - **I-07.** `valid_until ≤ now + MAX_VALID_FOR` (const 3_600 s).
  - Documented residual risks (PRD §6): trading on any AMM can move value to counterparties economically (B1 holds per
    note); the screening service can refuse a specific wallet's exit; pooled settlement is all-or-nothing per market;
    an expired, never-resolved market locks its shares until resolution.
- 2026-12-02 — **review-fix interface as implemented by B** (supersedes details above where they differ):
  - BUY cap liquidity = pm-AMM `market_vault` USDC balance before the swap; vault pinned to the Market's `vault`
    field; `max_buy_bps ∈ 1..=10_000` (immediate via `update_config`); error `BuyTooLarge`.
  - Trees are PDAs `["tree", id u32 LE]` of 66,880 B (`next_index u64, root_index u64, id u32, pad 4, filled[20],
    zeros[21], roots[2048]`), grown by `advance_tree()` (≤ 10,240 B per call, rent from `payer`; the call reaching
    full size initializes it and sets `active_tree += 1`). One rollover = 7 `advance_tree` ix in one tx; tree 0 is
    built the same way right after `initialize`. Allowed only when `next_index + ROLLOVER_MARGIN ≥ 2^20`
    (`ROLLOVER_MARGIN = 2^17`). `transact`: `tree` (active, mut) then `input_tree` (read-only; same key when equal);
    `args.tree_id: u32` right after `root` (not in ext); error `TreeMismatch`. `Deposited`/`Leaves` gain `tree: u32`
    as their first field; `TreeAdvanced { tree }` is a log event.
  - Config: `active_tree: u32` replaces `tree`; `tvl` removed; adds `max_fee`, `max_buy_bps`, `min_deposit`, pending
    timelock block. Transact account `relayer_usdc` renamed `treasury_usdc` (= PDA `["treasury"]`
    `CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85`, `BadFeeRecipient`). Timelock: `propose_config(TimelockedUpdate
    { screening_signer?, attestation_max_ttl?, min_fee?, max_fee? })` / `apply_config()` / `cancel_config()`.
    `update_config` keeps guardian, max_deposit, wallet_cap_24h, tvl_cap, min_deposit, max_buy_bps, dao_usdc.
  - IDL constants: `ROLLOVER_MARGIN`, `TREE_ACCOUNT_SIZE`, `TREE_GROWTH_STEP`, `ROOTS`, `MAX_FEE_CEILING`,
    `MAX_VALID_FOR`.
- 2026-12-02 — **compressed proof.** On-chain proof format is now 128 B: `A (negated, compressed G1, 32) || B
  (compressed G2, 64) || C (compressed G1, 32)`, decompressed on chain with groth16-solana 0.3.1
  `decompress_g1`/`decompress_g2` (alt_bn128 compression syscalls; feature status recorded in `solana/NOTES.md`).
  Reason: WITHDRAW after the review fixes measured 1,228–1,229 B of 1,232; this saves 128 B on every action for
  ~14k CU. SDK: `spend.proofTo128` / `proofFrom128`; `proofTo256` kept for tools.
- 2026-12-02 — **B corrections.** `advance_tree(id: u32)`: accounts seeded from `id` (`tree` = `["tree", id−1]`
  read-only, `next_tree` = `["tree", id]` mut); bootstrap = 7 × `advance_tree(0)`; rollover = 7 ×
  `advance_tree(active+1)`; `advance_tree(active)` on an initialized tree is a no-op success (safe keeper races).
  IDL constants: `ROOT_HISTORY`, `TREE_ACCOUNT_BYTES`, `TREE_GROWTH_BYTES`, `ROLLOVER_MARGIN`, `MAX_FEE_CEILING`,
  `MAX_VALID_FOR`, `MIN_/MAX_ATTESTATION_TTL`, `CONFIG_TIMELOCK_{LOCALNET,DEVNET,MAINNET}`. New errors 6048–6055
  (FeeTooHigh, TreeMismatch, TreeNotFull, ValidityTooLong, BuyTooLarge, NoPendingConfig, TimelockNotExpired,
  BadProofEncoding). alt_bn128 compression feature `EJJewYSddEEtSZHiqugnvhQHiWyZKjkFDQASd7oKSagn` is active on devnet
  (epoch 716) and mainnet (epoch 641).
