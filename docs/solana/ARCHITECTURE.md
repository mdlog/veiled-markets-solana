# Veiled Markets on Solana — Architecture and interface contracts (v1)

Status: locked 2026-12-02 for the build. §1–§11 were brought up to the code on 2026-12-07; §12 keeps the dated
record of every change since the lock. Product scope: `PRD.md`. Evidence for every number here:
`spikes/solana-zk/README.md`, `spikes/pmamm-cpi/README.md`, `research/03-feasibility-compliance.md`.
Any change to a section marked **CONTRACT** must be agreed by every workstream that consumes it and recorded in
§12 (change log). Everything else is the owning workstream's call.

## 1. Repository layout

```
solana/              Anchor workspace: programs/veiled (the note pool), programs/veiled_venue (the venue), crates
                     veiled-fpmm / veiled-pyth / veiled-chainlink, IDLs, LiteSVM tests with the pm-AMM and p-token .so
circuits/            spend_v2.circom, circuit tests, build + ceremony scripts, exported vk for the program
packages/sdk/        TypeScript SDK (ESM) shared by the app, services, scripts and e2e tests; on npm as
                     @veiled-markets/solana, with the veiled-agent command
services/api/        Node 22 service: relayer, indexer, screening, market, venue and evidence API
services/keeper/     Node 22 service: turbo rounds, launch graduation, the AI judge and voter, the team voters
services/resolver/   Node 22 service: AI drafting, review, source check, market standards, the AI's model calls
app/                 The live frontend (Vite, React, TypeScript): the pre-hackathon NEAR UI ported to Solana
web/                 The first Solana frontend (2 Dec), superseded by app/
deploy/railway/      The Railway deployment kit; scripts/ holds devnet, e2e and deploy scripts
docs/solana/         Product, architecture, runbooks, trust model
spikes/              Evidence from 2 Dec (read-only reference)
```

The pre-hackathon NEAR/Aleo baseline (`frontend/`, `backend/`, `near/`, `sdk/`) is the tag `pre-solana-hackathon`; its
folders left the branch on 5 Dec 2026. Code reused from it says so in its first line and in the commit message.

Build caches, keys and devnet state live outside the repo under `$VEILED_CACHE` (default `~/.cache/veiled-solana`,
set by the `env.sh` scripts; on the authors' machine a symlink to an external drive): `CARGO_TARGET_DIR` and
`node_modules` under `$VEILED_CACHE/<workstream>/` (symlink `node_modules` if needed, as the NEAR repo did).

Toolchain: `cargo-build-sbf` 3.1.14 with platform-tools v1.58 (SBPFv3 builds, which devnet requires since 2 Dec;
`solana/scripts/build.sh`), Rust 1.98.1 for the LiteSVM tests (`solana/scripts/test.sh`), `anchor-lang` 1.2.2,
Node 22, circom 2.2.3 + snarkjs 0.7.5, circomlib 2.0.5. Cluster for v1: **devnet**.

## 2. External programs and constants (CONTRACT)

| Name | Value |
|---|---|
| Veiled program | `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i` (keypair outside the repo, `build-cache/veiled-solana/keys/`) |
| Venue program `veiled_venue` | `8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos` (`VENUE_PROGRAM_ID` in `veiled`: the only CPI target of actions 5–17) |
| pm-AMM program (devnet + mainnet) | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| Turbo oracles (owners the venue reads) | Chainlink Data Feeds store `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`; Pyth receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` |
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
| 3 | venue LP | venue market id | LP class: 0 regular (LP_ADD), 1 founder (MKT_CREATE) | LP units |
| 4 | turbo stake, or launch pledge | round asset id, or the launch's market id | 1 = UP / Yes, 2 = DOWN / No | micro-USDC staked |
| 5 | multi ticket | ticket asset id | 0 | the ticket's payout |
| 6 | venue shares | venue market id | outcome 1–4 | shares |
| 7 | evidence item | item id | 0 | the stake |

Kinds 3–7 came with the venue (§5.5, NEAR-PORT §2.2, EVIDENCE-DESIGN §3.4). The circuit did not change: the program
derives every kind, asset and sub from the action and the venue account, never from the caller.

Memo (per leaf, opaque on chain, ≤ 96 bytes): `iv(12) || AES-256-GCM(key, plaintext) || tag(16)` with
`key = HKDF-SHA256(ikm = sha256(walletSignature), salt = "veiled", info = "memo-v2", 32)`.
Plaintext: `version u8 (=2) || kind u8 || asset u64 LE || sub u8 || amount u64 LE || blinding 32 BE`.
For a minted note the amount is unknown when proving: write 0 and take the amount from the `Leaves` event.
A wallet finds its notes by trial-decrypting memos (the indexer serves them in order).

## 4. Circuit `circuits/spend_v2.circom` (CONTRACT)

Changes from `near/circuits/spend.circom` (at the tag `pre-solana-hackathon`): origin binding, minted-note binding,
origin reveal for withdrawals.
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

Anchor 1.2.2. Proof format on chain: 128 B, `A (negated, compressed G1, 32) || B (compressed G2, x.c1 || x.c0, 64) ||
C (compressed G1, 32)`, big-endian, decompressed on chain with canonical checks (§12, "compressed proof"; it was the
256 B uncompressed form until then). Verification via `groth16-solana` 0.3.1 with the v2 vk.

### 5.1 Accounts and seeds

| Account | Seeds | Contents |
|---|---|---|
| Config | `["config"]` | version u8, cluster u8, bump, authority_bump, admin, pending_admin, guardian, screening_signer (ed25519 pubkey), usdc_mint, pmamm_program, dao_usdc, authority, pool_usdc, treasury_usdc, active_tree u32, min_fee, max_fee, min_deposit, max_deposit, wallet_cap_24h, tvl_cap, max_buy_bps u16, attestation_max_ttl, deposits_paused, pending_eta, pending (the timelocked change, §12 F-04) |
| Tree | `["tree", id u32 LE]` | zero-copy, 66,880 B: next_index u64, root_index u64, id u32, pad, filled[20], zeros[21], roots[2048] (§12 F-02, F-03) |
| Authority | `["authority"]` | system-owned, data-less; signs every pm-AMM CPI and owns pool token accounts |
| Pool USDC | `["usdc"]` | token account, owner = Authority (note backing only) |
| Treasury USDC | `["treasury"]` | token account, owner = Authority (curated-market liquidity, creator fees, protocol fees) |
| MarketRecord | `["mkt", market]` | market, market_id, yes_mint, no_mint, pool_yes, pool_no, curated bool, listed bool, settled bool, winning_side u8 |
| Pool YES / NO | `["pos", market, [side]]` | token accounts, owner = Authority |
| Nullifier | `["nf", nullifier]` | empty; existence = spent (canonical bump only) |
| Depositor | `["dep", wallet]` | window_start i64, amount_in_window u64 |

The venue's accounts (VenueConfig, its vault, markets, votes, turbo feeds and rounds, launches, multi tickets,
evidence pots and items) are in `solana/programs/veiled_venue/REPORT.md`.

### 5.2 Instructions

| Instruction | Signer(s) | Effect |
|---|---|---|
| `initialize(params)` | admin, who must be the program's upgrade authority | create Config, Authority, Pool USDC, Treasury USDC (tree 0 comes from `advance_tree(0)`) |
| `advance_tree(id)` | anyone (payer) | create or grow tree `id` by 10,240 B; 7 calls make a tree. `id = 0` after `initialize`, `id = active + 1` once the active tree is nearly full (§12 F-02) |
| `update_config(update)` | admin | immediate: guardian, min_deposit, max_deposit, wallet_cap_24h, tvl_cap, max_buy_bps, dao_usdc |
| `propose_config(update)` / `apply_config()` / `cancel_config()` | admin | timelocked: screening_signer, attestation_max_ttl, min_fee, max_fee (§12 F-04) |
| `propose_admin` / `accept_admin` | admin, then the new admin | two-step admin transfer |
| `set_deposits_paused(bool)` | guardian or admin | pause/unpause deposits only (withdrawals and trades never pausable) |
| `register_market()` | anyone (payer; the relayer in practice) | checks the pm-AMM market (canonical PDA, collateral mint = config, not resolved, end_ts in the future), creates MarketRecord + pool YES/NO; unlisted unless curated (§12 F-05) |
| `set_market_listed(bool)` | admin | list or delist a market for new buys (sells/redeems always allowed) |
| `deposit(amount, inner, memo)` | depositor | requires an Ed25519 screening attestation instruction immediately before (§7); enforces caps; transfers USDC to Pool USDC; `commitment = P(1,1,0,amount,P(inner, origin(depositor)))`; inserts (commitment, 0) into the active tree |
| `transact(nf1, nf2, args)` | relayer (fee payer) | one private action: BUY, SELL, REDEEM, WITHDRAW (§5.3), or a venue action 5–17 (§5.5) |
| `settle()` | anyone | after pm-AMM resolution: CPI `claim_winnings` for the pool's whole position; sets settled + winning_side |
| `create_curated_market(params)` | admin | CPI pm-AMM `initialize_market` (authority = Authority PDA) + `deposit_liquidity` from Treasury; registers the market with curated = true |
| `resolve_curated_market(side)` | admin | CPI pm-AMM `resolve_market` for a curated market after expiry |
| `withdraw_treasury(amount)` | admin | move treasury funds to the account `to` (never Pool USDC or the Treasury itself) |

### 5.3 `transact`

`TransactArgs { proof[128], root[32], tree_id u32, change_commitment[32], out_amount u64, action u8, side u8,
min_output u64, fee u64, mint_owner_blind[32], reveal_origin u8, origin_out[32], valid_until i64, recipient Pubkey,
new_memo bytes, change_memo bytes }`, nullifiers passed as separate args first (as in the spike).

Checks common to every action: nf1 ≠ nf2; root known in `input_tree` (tree `tree_id`); `min_fee ≤ fee ≤ max_fee`;
the fee account is Treasury USDC; `now ≤ valid_until ≤ now + 3,600`; public inputs rebuilt by the program
(kind/asset/sub derived from the action and the MarketRecord or venue account, never taken from the caller); proof
verifies; nullifier PDAs created (fails if spent); new leaves go into the active tree.

| action | spends (kind, asset, sub) | reveal_origin | effect | minted leaf |
|---|---|---|---|---|
| 1 BUY | (1, 1, 0) | 0, origin_out = 0 | swap `out_amount − fee` USDC → side via pm-AMM (min_output), fee to Treasury USDC | shares note (2, market_id, side, delta of pool side account) |
| 2 SELL | (2, market_id, side) | 0 | swap `out_amount` shares → USDC (min_output), fee from proceeds | USDC note (1, 1, 0, got − fee) |
| 3 REDEEM | (2, market_id, side) | 0 | settles inline if needed; side must be the winner; 1 share = 1 micro-USDC | USDC note (1, 1, 0, out_amount − fee) |
| 4 WITHDRAW | (1, 1, 0) | 1 | requires `origin_out == origin(recipient)` and a fresh screening attestation for `recipient`; pays `out_amount − fee` to the recipient's USDC ATA | none (inserts (change, 0)) |

Listed check: BUY requires `listed`, and `out_amount − fee ≤ max_buy_bps × the market vault's USDC / 10,000`
(§12 F-05); SELL/REDEEM/WITHDRAW never blocked. Market expiry: the relayer refuses BUY/SELL after `end_ts` (pm-AMM
would revert). Since 3 Dec the app lists no pm-AMM market and sends no new BUY; SELL and REDEEM of held shares still
work.

Accounting invariant (tested): Pool USDC balance ≥ USDC backing of all unspent kind-1 notes; Pool YES/NO balances ≥
unspent kind-2 notes of that market and side (until settlement). Creator fees of curated markets go straight to
Treasury: `transact` passes `creator_usdc = Treasury USDC` (owned by the Authority PDA) for curated markets, so
pm-AMM pays the creator half there inside the same CPI and Pool USDC holds only note backing.

### 5.4 Events

```
Deposited   { tree u32, index u64, commitment [32], amount u64, depositor Pubkey, memo bytes, root [32] }
Leaves      { tree u32, index u64, nf1 [32], nf2 [32], left [32], right [32], action u8, market Pubkey, side u8,
              minted_amount u64, root [32], memo_a bytes, memo_b bytes }   // right = 0 for WITHDRAW
Withdrawn   { nf1 [32], nf2 [32], recipient Pubkey, amount u64, fee u64 }
Settled     { market Pubkey, winning_side u8, amount u64 }
MarketRegistered { market Pubkey, market_id u64, curated bool }
ConfigChanged    { field string }
ConfigProposed   { update TimelockedUpdate, eta i64 }
TreeAdvanced     { tree u32 }
```

`Deposited`, `Leaves`, `Withdrawn` and `Settled` are self-CPI events (`emit_cpi!`, §12); the rest are log events.
For a venue action, `market` in `Leaves` is the venue account. The venue's own events are in its IDL
(`solana/idl/veiled_venue.json`).

### 5.5 Venue actions 5–17 (added 2–6 Dec)

For actions 5–17 `transact` calls `veiled_venue::execute(VenueCall { action, amount_in, side, min_output, extra })` by
CPI, with the Authority PDA as signer, and reads back `VenueResult { minted, usdc_out }`. It passes four optional
accounts after the pm-AMM ones (`venue_market`, `venue_program`, `venue_config`, `venue_vault`); multis add
`[ParlayGlobals, leg 1 … n]` and evidence `[EvidencePot, Market]` as remaining accounts. `TransactArgs` and the
circuit did not change.

| action | venue account | spends | mints |
|---|---|---|---|
| 5 MKT_BUY | Market | (1, 1, 0) | (6, market id, outcome) |
| 6 MKT_SELL, 7 MKT_REDEEM, 8 MKT_REFUND | Market | (6, market id, outcome) | USDC |
| 9 LP_ADD | Market | (1, 1, 0) | (3, market id, 0) |
| 10 LP_WITHDRAW | Market | (3, market id, class) | USDC |
| 11 MKT_CREATE | the new Market | (1, 1, 0) | (3, market id, 1): the creator's founder LP |
| 12 TURBO_BET | TurboRound, or a Launch (a pledge) | (1, 1, 0) | (4, id, side) |
| 13 TURBO_CLAIM | TurboRound; a Launch (a withdrawal) or its launched Market (an exit) | (4, id, side) | USDC |
| 14 PARLAY_BUY | the new Ticket | (1, 1, 0) | (5, ticket asset id, 0) of the payout |
| 15 PARLAY_CLAIM | Ticket | (5, ticket asset id, 0) | USDC |
| 16 EVIDENCE_COMMIT | the new EvidenceItem | (1, 1, 0) | (7, item id, 0) of the stake |
| 17 EVIDENCE_CLAIM | EvidenceItem | (7, item id, 0) | USDC; the advance is a claim of part of the note |

- **Bound parameters.** The new parameters ride in fields §6 already binds. `recipient` is MKT_CREATE's metadata hash,
  PARLAY_BUY's outcomes (byte i = leg i) and EVIDENCE_COMMIT's content hash, and zero for every other action 5–17.
  MKT_CREATE's `side` is the outcome count and its `min_output` is `(close_ts u32) << 32 | resolution_deadline u32`;
  PARLAY_BUY's `side` is the leg count.
- **Invariants V1–V7** (NEAR-PORT §2.2, each with a LiteSVM negative test): the venue account is owned by the venue;
  the classes come from the action and that account; a USDC note mints only the measured pool increase less the
  fee; a USDC-spending action lowers Pool USDC by exactly `out_amount` and raises the vault by `out_amount − fee`;
  the CPI target is the constant `VENUE_PROGRAM_ID`; return data is read only from it; `execute` requires the
  Authority's signature.
- **Fees.** The relayer fee is USDC to Treasury USDC: off the USDC put in, or out of the measured payout (a payout not
  above the fee is refused).
- The venue's instructions, rules and residual risks: `solana/programs/veiled_venue/REPORT.md`.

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
inputs, not in ext. The encoding has not changed since the lock, but three fields carry more now: `market` is the
venue account for actions 5–17, `fee_recipient_token_account` must be Treasury USDC (§12 F-01), and `recipient` is
also non-zero for MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT (§5.5).

## 7. Compliance controls (A1–A5 + B1)

| Control | Where | Rule |
|---|---|---|
| A1 Screened deposits | services/api + program | `GET /v1/screen?address=` returns `{address, expires_at, signature, signer, cluster, message}`; message = `"veiled-screen-v1" || program_id(32) || address(32) || expires_at i64 LE || cluster u8` (89 B, §12 I-01), signed by `screening_signer` (or the proposed one while a rotation is pending), `expires_at − now ≤ attestation_max_ttl`. The deposit transaction carries the Ed25519 program instruction right before `deposit`; the program checks it via the instructions sysvar. Provider: Range risk API when a key is configured (reject score ≥ 7), else a local deny list (devnet). |
| A2 Caps | program | `min_deposit` and `max_deposit` per tx, `wallet_cap_24h` per depositor (Depositor PDA), `tvl_cap` against the Pool USDC balance (§12 F-06) |
| A3 Screened exits | program | WITHDRAW requires an attestation for `recipient` |
| A4 Pause deposits only | program | guardian/admin; trades, redeems and withdrawals never pausable in `veiled`. The venue's own pause (`set_paused`, admin or guardian) stops only its entries: trading (MKT_SELL included), market creation and launch pledges, LP adds, turbo bets, multi buys. REDEEM, REFUND, LP withdrawal, the claims and WITHDRAW are never paused |
| A5 Selective disclosure | sdk + web | per-note receipt (opening + leaf index, verifiable against chain); full-history export (memo key + note list) |
| B1 Origin-bound notes | circuit + program | §3/§4: value never changes owner; exits only to the origin wallet |

## 8. Services `services/api` (CONTRACT for HTTP)

Node 22, TypeScript, Fastify 5. Storage: SQLite (`node:sqlite`) or Postgres, behind one repository interface, with
numbered migrations (11 so far, `src/db/migrations.ts`). The live devnet API runs SQLite on a Railway volume
(`deploy/railway/README.md`). Chain data via an RPC URL from env. Secrets only from env or files, never logged.

The routes, grouped. Every request and response shape, and every refusal code, is in `services/api/README.md`
("Endpoints"); the venue's are also in `services/api/VENUE-REPORT.md`.

| Method + path | Purpose |
|---|---|
| `GET /v1/config` | program id, cluster, PDAs, `active_tree`, mints, `fees {min_fee, max_fee}`, caps, paused flag, `pending_change` (the timelocked change), relayer fee payer, `fee_account` (Treasury USDC), ALT addresses; `venue` (VenueConfig: fees, bounds, resolution, committee, pause bits, multi limits) |
| `GET /v1/relayer/fees` | every action's relayer fee now (pm-AMM and venue), with rent and network cost |
| `GET /v1/screen?address=` | attestation (A1/A3) or 403 `screening_refused`; 503 when screening is down (fails closed) |
| `GET /v1/quote?action=&amount=&market=&side=&slippage_bps=&recipient=` | expected output, `min_output`, relayer fee, fee split, suggested `valid_until`; for actions 1–4 and every venue action 5–17 |
| `POST /v1/relay` | body `{ nf1, nf2, market?, legs?, evidence_market_id?, args }` (`args.proof` 128 B, `args.tree_id`) → validates, verifies the proof off-chain, simulates, sends a v0 tx with the ALTs, returns `{ signature, status, idempotent, slot? }`; idempotent on (nf1, nf2) |
| `GET /v1/tree?tree=&from=&limit=` | one tree's leaves in order `{tree, index, commitment, memo, minted_amount, action, market, side, slot, signature, block_time, finalized}` (default: the active tree) |
| `GET /v1/tree/root?tree=` | root, next index, capacity, fill, the last 128 roots |
| `GET /v1/nullifiers?from=&limit=` | spent nullifiers `{seq, nullifier, slot, signature}`; the signature joins them to the leaves of the same transaction |
| `GET /v1/markets`, `GET /v1/markets/:market`, `POST /v1/markets/:market/register` | pm-AMM binary markets (price, liquidity, flags, `buy_cap`), detail and history; relayer-paid `register_market` |
| `GET /v1/radar/market/:market`, `GET /v1/radar/wallet/:wallet` | pm-AMM holders by wallet (Veiled pool labelled); a wallet's pm-AMM positions |
| `GET /v1/venue/markets[/:id[/trades\|/votes\|/history]]`, `GET /v1/venue/activity`, `GET /v1/venue/votes?voter=` | venue markets with `phase` and resolution state, the market standards status, trades, votes, price history, the newest trades across markets, one wallet's public resolution actions |
| `POST /v1/venue/metadata`, `GET /v1/venue/metadata/:hash` | a market's text, stored under the hash MKT_CREATE binds; checked against the market standards first under `MARKET_STANDARDS=enforce` |
| `GET /v1/venue/quote` | a venue trade or LP quote without the relayer fee |
| `GET /v1/venue/launches[/:id]`, `POST /v1/venue/launches` | crowd-seeded launches; a proposal the relayer signs and pays (`propose_launch`), so no proposer wallet is on chain |
| `GET /v1/venue/rounds[/:id]`, `GET /v1/venue/turbo/feeds` | turbo rounds (per-side aggregates only) and feeds, with the oracle (`pyth` or `chainlink`) and the on-chain price |
| `GET /v1/venue/parlay`, `/parlay/legs`, `/parlay/quote`, `/parlay/tickets/:address` | the multi pool, eligible legs, a slip's price, a ticket |
| `GET /v1/evidence/:marketId`, `POST /v1/evidence/:marketId/content`, `POST /v1/evidence/handles`, `GET /v1/evidence/handles/:name`, `GET /v1/evidence/board`, `GET /v1/evidence/receipts/:hash`, `GET /v1/ai/receipts/:hash` | evidence pots, item content (private until the cutoff), handles, the agent leaderboard with declared models, judge and vote receipts |
| `GET /v1/pool/activity` | the pool's deposits of the last day and month: counts, distinct depositors, times, counts by amount (no wallet named) |
| `GET /v1/wallet/:address/balances` | a wallet's SOL and USDC (for other clients: the app reads the Solana RPC itself) |
| `GET /v1/health` | RPC, DB, indexer lag, relayer balance, last relay, market index age, screening, tree fill and alarm |
| `/internal/*` (header `x-evidence-token`) | what the keeper's AI judge reads, receipt storage, the market standards backfill |
| `POST /v1/admin/*` (Bearer `ADMIN_TOKEN`) | relayer pause, an unsigned `set_market_listed` transaction, the global and venue ALTs |

Relayer: fee payer key from env or a file; checks every rule the program will check, in a fixed order, before
anything is sent; verifies the Groth16 proof off-chain; simulates before send (a revert burns ~0.6M CU); per-IP and
per-nullifier rate limits; maintains one global ALT (with the venue's three accounts) + per-market ALT entries
(extend on `register_market`); creates a missing `creator_usdc` or recipient ATA when needed (pays rent, recovers
via fee). Indexer: one instance per program (`veiled` and `veiled_venue`), each polling its address and backfilling
from signatures; one parser decodes both programs' events; reorg-safe at `confirmed` with a `finalized` sweep.

### 8.1 Keeper `services/keeper` (added 2–7 Dec)

Node 22, TypeScript, no state on disk (a restart rereads the chain). Every rule it serves is enforced on chain;
anyone may do what it does. `services/keeper/README.md` has the details and the env.

- **Turbo rounds** (every 2 s): opens a round on each feed's `duration` boundary on the first Full update at or after
  it; since 6 Dec the round ending at that boundary is settled in the same transaction (`settle_round`, then
  `open_round`), so one price ends a round and starts the next; a round settles alone only when no open can carry it
  or fewer than 10 s of its window are left. Cancels missed rounds, closes finished ones. Reads Pyth or Chainlink by
  the price account's owner, as the program does.
- **Launch graduation** (every `KEEPER_GRADUATE_EVERY_S`, default 15 s; `KEEPER_GRADUATE=0` turns it off): sends
  `graduate_launch` for each funding launch that passes the program's gate, read from chain.
- **AI judge and AI voter** (`AI_AGENT=1`): judges evidence pot items (every 20 s) and votes on their markets (every
  minute), each receipt stored in the API before the transaction that carries its hash.
- **Team voters** (`TEAM_VOTER_KEYPAIRS`, every 2 min, since 7 Dec; a person voted by hand before): bring a market
  the AI voted on to the devnet quorum (`min_voters = 3`) when a separate reading by the resolver names the same
  outcome at confidence ≥ 0.9, then send `finalize_votes` and claim their bonds. They and the AI voter cover every
  market the API lists, with or without a pot, and in the last 3 h before the resolution deadline (the last call)
  both retry every 5 min instead of 30.

### 8.2 Resolver `services/resolver` (added 2–7 Dec)

Node 22, TypeScript, holds the model key. Public: `GET /check-source`, `POST /draft`, `POST /review`,
`POST /forecast`, `GET /health` (the NEAR AI resolver's shapes, for the create page). Internal (header
`x-internal-token`): `/internal/judge`, `/internal/vote-decision` (the keeper's AI), `/internal/team-vote-decision`
(the team voters: the rules and the source only, never the evidence or the AI's vote) and `/internal/standards` (the
API's market standards check, `docs/solana/MARKET-STANDARDS.md`). `services/resolver/README.md` has the details.

## 9. SDK `packages/sdk` (CONTRACT for exported names)

```
notes:    deriveKeys(signature) → { sk, pk, memoKey }; origin(pubkey); inner(pk, blinding); ownerBlind(inner, origin);
          commitment(note); nullifier(sk, commitment)
memo:     encryptMemo(memoKey, plain) / decryptMemo(memoKey, bytes)
ext:      encodeExt(fields) → bytes; extDataHash(fields) → bigint
tree:     IncrementalTree (pairs), pathFor(index)
prover:   proveSpend(inputs, { wasmUrl, zkeyUrl, onProgress }) → { proof128, proof256, publicSignals } (Web Worker)
program:  ix.deposit / ix.transact / ix.registerMarket / ix.settle …, PDAs, IDL types
pmamm:    listMarkets(conn), readMarket(conn, market), quoteBuy/quoteSell (via @pm-amm/sdk/math)
wallet:   scanNotes(memoKey, leaves) → owned notes with spent status
api:      client for §8
```

Added since the lock (current version 0.5.0, 7 Dec; published on npm as `@veiled-markets/solana` by
`packages/sdk/scripts/pack-npm.mjs`):

```
spend, bytes, constants   proofTo128 / proofFrom128 / proofTo256, byte helpers, the shared constants
prover-worker             the Web Worker entry of prover
program                   also VENUE_IDL, the venue event decoders, venueLookupTableAddresses, transact's `venue` param
venue                     math (the FPMM twin of crates/veiled-fpmm), ids, turbo, parlay, instructions, evidence,
                          evidenceAuthor, opening, launch
agent                     the evidence agent behind the `veiled-agent` command (Node only)
wallet                    also planTransact / rebasePlan / proveAndSubmit, note selection, balances
```

## 10. Trusted setup and keys

- Phase 2 ceremony for `spend_v2`: at least three independent contributors (snarkjs `zkey contribute`), then a random
  beacon from a future Solana slot hash; transcript and hashes published in `circuits/ceremony/` and on the Trust page.
  Run on 2 Dec (`circuits/ceremony/RESULT.md`): three contributions, all by one party (the project owner, on two
  machines), then a Solana mainnet blockhash beacon announced in advance. The shipped key says
  `SETUP_LEVEL = "ceremony"`, and the devnet program uses it. The Trust page says "one party". Before mainnet the
  ceremony must be run again with independent contributors.
- Program upgrade authority and Config.admin: one key on devnet (`DcrXynX…`, DEVNET.md), as the Trust page says;
  mainnet needs a multisig (Squads) for both. The same key is `veiled_venue`'s upgrade authority and admin. Guardian:
  a separate key. Relayer and screening keys: env or key files, never in the repo; a new screening signer goes through
  the timelocked `propose_config` / `apply_config` (§12 F-04). The venue committee on devnet is three operator-held
  keys, quorum 2 (NEAR-PORT R-9). The keeper key, the AI key (the pots' judge and the AI voter) and up to three team
  voter keys are separate keys, read from files by path and never printed (`services/keeper/README.md`, "Env"); on
  Railway, `deploy/railway/start.sh` writes them to files from the service's secret variables.
- Never commit keypairs; program keypairs live outside the repo (`$VEILED_CACHE/keys/`).

## 11. Testing

| Layer | Tests |
|---|---|
| circuit | circom_tester / snarkjs: positive + negative cases in §4 |
| program | Rust, LiteSVM with the dumped pm-AMM, p-token and Metaplex binaries and both programs: every instruction, every check, invariants, V1–V7, CU budget assertions (BUY worst case < 1.2M CU), packet sizes; the crates' unit tests (`veiled-venue`, `veiled-fpmm`, `veiled-pyth`) |
| sdk | vitest: cross-checks against circuit fixtures (commitment, nullifier, ext hash, tree root) and the FPMM vectors |
| services | vitest for the API (relay happy path and every rejection, with real proofs and a faked chain), the keeper and the resolver; the API against a real validator is the e2e row |
| e2e | `solana-test-validator` with pm-AMM + p-token loaded: deposit → buy → sell → resolve → settle → redeem → withdraw |
| app | vitest; Playwright for the flows (`app/tests/e2e`), with opt-in specs against devnet (`playwright.devnet.config.ts`) |

CI (`.github/workflows/ci.yml`) runs every row above except the e2e row and the app's Playwright specs; it does not
run `web/` (superseded by `app/`, §1). The commands and current counts are in `README.md` ("Tests") and, for the
programs, `solana/README.md`.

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

The entries below are recorded after the fact (7 Dec), from the commits. Dates are commit dates in UTC+8; devnet
times are UTC, as in `DEVNET.md`.

- 2026-12-02/03 — **The venue, actions 5–15** (d192543, 283a9e6, 54a45de, 81bed8f; NEAR-PORT §2). A second program,
  `veiled_venue` (§2), holds FPMM markets with 2–4 outcomes, resolution by bonded vote, dispute and committee, turbo
  rounds and multis. `veiled` calls it by CPI (§5.5): `transact` gains four optional accounts (30 in all), and note
  kinds 3–6 are added (§3). The circuit, `TransactArgs` and the ext encoding did not change. Details per stage:
  `solana/programs/veiled_venue/REPORT.md`.
- 2026-12-03 — **SBPFv3** (e12c8db). Devnet refuses SBPFv0–v2 deploys since 2 Dec (feature `B8JJXCy5…`, slot
  528,768,000). Both programs build as SBPFv3 with platform-tools v1.58 and are upgraded with
  `scripts/devnet/upgrade-program.mts`, because the `solana` CLI 3.1.14 cannot parse those ELFs.
- 2026-12-03 — **Evidence pots, actions 16–17** (d08a320, c25047c; EVIDENCE-DESIGN). Note kind 7; remaining
  accounts `[EvidencePot, Market]`; `recipient` carries the content hash. The API indexes pots and holds item content;
  the keeper runs the AI judge and the AI voter.
- 2026-12-03 — **pm-AMM sunset in the app** (9f0ed74). The `pmamm` flag is off by default: the app lists no pm-AMM
  market and sends no new BUY; held shares still sell and redeem. `veiled` is unchanged.
- 2026-12-04 — **Evidence advance** (648e707). EVIDENCE_CLAIM may take part of an item's payout before the result;
  the SDK gains `veiled-agent`.
- 2026-12-05 — **Economics stage** (834274e … d33b8e3). A creation fee per market, founder LP (kind 3, class 1),
  every correct voter sharing the resolver reward, `sweep_evidence_pot`, and the multi exposure cap and house margin.
  No account changed size.
- 2026-12-05 — **Handles** (501fff6). An evidence item may be signed by a handle key, not a wallet;
  `/v1/evidence/handles` and `/v1/evidence/board`.
- 2026-12-05 — **Baseline removed** (6909784). The pre-hackathon NEAR/Aleo folders left the tree; they stay at tag
  `pre-solana-hackathon` (§4's reference).
- 2026-12-06 — **Market standards** (8e0d9ab, 2946ab0; MARKET-STANDARDS). The resolver checks a market's text
  (`/internal/standards`). With `MARKET_STANDARDS=enforce` the API stores a new text only after it passes, and the
  relayer creates only markets whose text passed (API migration 10).
- 2026-12-06 — **Crowd-seeded launches** (90d51cf, 47388e7, 8f05b02, bc4c95d; LAUNCH-DESIGN). A Launch takes private
  pledges through TURBO_BET (kind 4) and gives them back, or exits them on the graduated Market, through TURBO_CLAIM.
  The keeper graduates funded launches every 15 s; `POST /v1/venue/launches` proposes one, signed and paid by the
  relayer. Venue upgraded at 00:19 UTC.
- 2026-12-06 — **Leaf times** (291d2bf). `/v1/tree` leaves carry `block_time`.
- 2026-12-06 — **Turbo on Chainlink Data Feeds** (f856003, 510fef1, 5d1166f). The price account's owner picks the
  parser (Pyth or Chainlink, §2); a Chainlink feed's id is its account's bytes; the close window floor is 20 s for
  Chainlink. Devnet's SOL, BTC, ETH and LINK feeds read Chainlink with a 30 s window. No account, instruction or error
  changed. Venue upgraded at 07:47 UTC (slot 530,032,839).
- 2026-12-06 — **Nullifiers by signature** (9232200). `/v1/nullifiers` rows carry their transaction's signature, so
  a wallet's history joins what a transaction spent to the leaves it made.
- 2026-12-06 — **Venue activity** (5b6d8ec). `GET /v1/venue/activity`: the newest trades across venue markets.
- 2026-12-06 — **One price ends a round and starts the next** (7cc00d7). The keeper settles the round ending at a
  boundary in the transaction that opens the next round (§8.1).
- 2026-12-07 — **Team voters** (8f74b66). The keeper's team voter keys bring a market to the devnet quorum when the
  resolver's separate reading agrees with the AI vote (§8.1).
- 2026-12-07 — **Every listed market, and the last call** (1de0da7). The AI and team voters also take listed
  markets without a pot, follow `vote_outcome`'s window, and retry every 5 min in the last 3 h.
- 2026-12-07 — **Declared models** (9f8ae2a). An evidence item may declare the model and agent software its sender
  ran (in the committed hash, hidden from the judge); `/v1/evidence/board` ranks handles and models (API migration
  11).
- 2026-12-07 — **SDK 0.4.0** (b7c6d03), on npm as `@veiled-markets/solana`: `veiled-agent send --model / --software`.
- 2026-12-07 — **Evidence files** (3720984): notes of 6,000 characters and up to 2 attached files committed in the
  content hash (API migration 12); the judge reads them. **SDK 0.5.0**: `veiled-agent send --note-file / --file`,
  `repost`.
- 2026-12-07 — **Pot opener**: the keeper's `dist/pot-opener.js` opens an evidence pot on every listed market that
  passed the standards and trades for 6 hours or more, signed by the venue admin; at most 3 a round and 10 a day. On
  devnet the hosted keeper runs it with the admin key (`POT_OPENER_KEYPAIR_JSON`), so it does not depend on the
  operator's machine; mainnet gives it its own role.
- 2026-12-07 — **Votes wait; stale sources flagged** (resolver). The AI resolver's vote prompt answers 0 while the
  result could still change before the times the rules name, as the team reading's already did; a "none published by
  the deadline" rule applies only from the last call. Prompted by the ZIURS turnout market, voted No two days before its
  deadline because the rules' file still held DVK's 2022 template (No was right: turnout 49.14%). The newest date in a
  source's text (`source-dates.ts`): over 180 days old, the source check warns the creator (`newest_date`), the review
  caps source_quality at 6 and the votes are told. The draft asks for the address the publisher updates for the event.
