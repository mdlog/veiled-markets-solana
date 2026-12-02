# 03 — Feasibility and compliance: porting Veiled Markets to Solana

Status: research, 2026-12-02. Hackathon: Solana "Perps and Prediction Markets", submissions close 2026-12-08 21:00 UTC
(`docs/solana/RULES_2026-12-02.md`). Branch `solana`, a copy of the NEAR build; no code in the repository was changed
for this report. Every web fact carries its URL and the date seen on the page; anything not checked on a live page
is marked **UNVERIFIED**. Measurements marked **MEASURED** were run today on this machine (section 2).

## Verdict

**The port is feasible in six days with about four engineers, as a devnet product with a mainnet-ready design.**
The hard part is proven: the existing NEAR proofs verify unchanged on Solana, and Solana's Poseidon equals
circomlib's (section 2, MEASURED).

| Component | Verdict | Why |
|---|---|---|
| Groth16 verify (`groth16-solana` 0.3.1) + Poseidon parity | GREEN | Fixtures verify on host and SBF; 113k CU (pinocchio), 115k (Anchor 1.2.2); depth-20 roots match |
| Circuit `spend.circom` reuse | GREEN | Unchanged for devnet; mainnet needs a multi-party phase-2 (4 h) |
| Tree + nullifiers | GREEN | 20 Poseidon2 + Poseidon5 insert measured; nullifier PDAs 0.0013 SOL per spend |
| Transaction size + compute | GREEN | v1 tx (4,096 B) active on mainnet; v0 + ALT measured at 1,013 B as fallback |
| Pool program (deposit / transact / withdraw) | GREEN | Straight port of `lib.rs` flow; ≈ 12 h |
| Markets + resolution port | YELLOW | Volume (1,352-line state machine) and a new resolution flow |
| Relayer (fee payer) | GREEN | Guards reused; v1 submission new |
| Indexer | YELLOW | New component (NEAR used contract views) |
| Frontend data layer | YELLOW | ≈ 30 h of chain plumbing; wallet `signMessage` determinism unverified |
| Compliance tier A (screening, caps, screened exits, deposit pause, viewing keys) | GREEN | No circuit change, ≈ 15 h |
| Compliance tier B1 (exit only to depositor) | YELLOW | Circuit change + new setup, 16–20 h; only with a dedicated circuit engineer |
| Privacy Pools association set (C1) | RED (6 days) | Needs B1 + ASP path + ASP operator; roadmap |
| Token-2022 Confidential Balances or Arcium as the privacy layer | RED | Do not hide the wallet ↔ position link; USDC not supported by CT |
| Helius Privacy Rings as the privacy layer | RED (6 days) | Default Ring exposes the trader; anonymous Custom Rings are devnet-only (MEASURED); circuits would be rewritten in gnark/Xark (4.4) |
| Helius Privacy Rings as an exit rail (hybrid) | YELLOW | ≈ 10 h stretch on an alpha SDK; sponsor/judge-aligned (4.4) |
| Mainnet with real funds | YELLOW/RED | Needs the ceremony, an audit of the new Solana program, and a hardened key derivation |

**Top three risks**

1. **Scope:** ≈ 175 focused hours of core work.
   - Four engineers are needed; one engineer cannot do it.
   - Mitigation: cut turbo and parlays, and freeze on 7 Dec (6.2, 6.3).
2. **"Mixer" perception.** Recipients and `new_owner_blind` are free today, so value can move between people.
   - Mitigation: ship tier A on day 2–3.
   - Pitch B1 and Rings as the path forward (section 5, 4.4).
3. **Production soundness.** Three gaps:
   - the proving key has a single contributor;
   - the Solana program is unaudited;
   - note keys are derived from wallet `signMessage` (6.5, risks 3–4).

Spike code and measurements: `/tmp/claude-1000/solana-zk-spike/` (outside the repository).

## 1. What exists today (the basis for the port)

Read from `near/circuits/spend.circom`, `near/circuits/lib/notes.mjs`, `near/contract/contracts/veiled/src/*.rs`,
`frontend/src/lib/near/**`, `backend/src/near-relayer.ts`, `docs/near/DESIGN.md`, `docs/near/RESOLUTION.md` and the
NEAR audit `docs/SECURITY-AUDIT-NEAR-2026-11.md`.

### 1.1 Note pool (the "veil")

- A note is a hidden UTXO: `pk = Poseidon(sk)`, `ownerBlind = Poseidon(pk, blinding)`,
  `commitment = Poseidon(kind, asset, sub, amount, ownerBlind)`, `nullifier = Poseidon(sk, commitment)`.
  Kinds: 1 balance (asset = token slot), 2 outcome shares (asset = market id, sub = outcome 1..4), 3 LP, 4 turbo,
  5 parlay ticket. Amounts are 6-decimal micro units (USDC base units).
- `sk` is the first 31 bytes of `sha256(signature)` over a fixed message signed with the wallet (NEP-413 on NEAR;
  ed25519 is deterministic, so the same wallet recovers the same key anywhere). The memo key is `HKDF(seed)`.
- Every leaf carries an encrypted memo (AES-256-GCM, JSON payload, base64 text, under 300 bytes) so a wallet finds its
  notes by trial-decrypting memos. Minted notes also expose their public fields (kind, asset, sub, amount,
  owner_blind) in the leaf record, because the contract computed them.
- Deposits are public: the wallet sends NEAR/USDC and the contract mints a balance note `(note, 0)` pair.

### 1.2 Circuit (`spend.circom`, Groth16/BN254, circomlib 2.0.5, snarkjs 0.7.5)

- One circuit for every private action. It spends two notes of the same `(kind, asset, sub)` (the second may be a
  zero-amount dummy whose Merkle check is skipped through `ForceEqualIfEnabled`), proves membership under `root`
  (depth 20, Poseidon(2) nodes), proves both nullifiers, releases `outAmount <= in1 + in2` and commits the change to
  the same `pk`. All amounts are range-checked to 128 bits. `extDataHash` is bound by a dummy square constraint.
- Public inputs, in order: `root, nullifier1, nullifier2, changeCommitment, kind, asset, sub, outAmount, extDataHash`
  (9). **MEASURED** from `near/circuits/build/spend.r1cs`: 26,871 constraints, 26,918 wires, 86 private inputs;
  setup on PSE perpetual powers of tau 2^15 with a single testnet phase-2 contribution (`scripts/build.sh`).
- Nothing in the circuit is NEAR-specific: `extDataHash` is an opaque field element (`sha256(bytes)` big-endian with
  the top 3 bits cleared), so a Solana program can bind Solana pubkeys and a Borsh-encoded action the same way.

### 1.3 Merkle tree and nullifiers (`tree.rs`, `lib.rs`)

- Append-only incremental tree, depth 20, leaves inserted in pairs (change note, minted note; a deposit inserts
  `(note, 0)`), zero leaf 0, `zeros[i+1] = H(zeros[i], zeros[i])`, `filled[]` subtrees, last 32 roots kept.
  Capacity 2^20 leaves = 524,288 operations for the lifetime of the pool (audit finding T-3).
- Nullifiers live in a `LookupSet<Felt>`; `transact` rejects equal nullifiers and spent ones before verifying.
- Leaves (commitment, optional public note, memo) are stored in contract state and served by `get_leaves(from, limit)`;
  the browser rebuilds the whole tree from them (audit S-4: does not scale, no indexer).

### 1.4 Proof verification (`zk.rs`, `vk.rs`)

NEAR host functions `alt_bn128_g1_multiexp`, `alt_bn128_g1_sum`, `alt_bn128_pairing_check`; little-endian
encoding; `e(-A,B)·e(α,β)·e(vk_x,γ)·e(C,δ) = 1`. The verifying key is generated into `vk.rs` by
`scripts/gen-vk-rs.mjs`. On Solana the same equation runs through `sol_alt_bn128_group_op` (big-endian) via
`groth16-solana`; section 2 shows the existing proofs verify unchanged.

### 1.5 `transact` (one call per private action)

`transact(proof, public, ext_data)`: check `sha256(ext_data) == extDataHash`, root known, nullifiers distinct and
unspent, Groth16 verify, mark nullifiers, parse `ext_data` JSON `{action, new_owner_blind, new_memo, change_memo,
relayer?, fee}`, run the action (withdraw / buy / sell / add_liquidity / redeem / refund / withdraw_lp / turbo_buy /
turbo_claim / parlay_buy / parlay_claim), mint the result note to `new_owner_blind`, insert `(change, minted)`.
The relayer fee is only allowed on withdraw (audit T-4 asks for it on every action).

### 1.6 Relayer (`backend/src/near-relayer.ts`, `relay-guards.ts`)

HTTP `POST /relay {proof, public, ext_data}`; verifies the proof locally with snarkjs before paying gas, checks root
and nullifiers, rate-limits per client and globally, queues, then signs `transact` with its own account (300 TGas).
The user's account never signs a private action. Optional gasless USDC deposits via NEP-366 delegate actions, and
1Click cross-chain USDC. The relayer cannot redirect funds (recipient, fee, action are inside `extDataHash`).

### 1.7 AMM and markets (`math.rs`, `markets.rs`, `turbo*.rs`, `parlay.rs`, `governance.rs`)

- FPMM (Gnosis-style fixed-product) for 2–4 outcomes, integer u128 math, floor division, ported from the Aleo
  program: `fpmm_buy`, `try_sell`/`sell_max_tokens` (bisection), `add_liquidity`, per-outcome collateral ledger
  for refunds; fees protocol 0.5% / creator 0.5% / LP 1% (sell). `math.rs` is 251 lines of pure arithmetic with only
  `near_sdk::require` as a dependency: it ports to Solana almost verbatim.
- Markets: public creation (creator funds liquidity, receives a private LP note), bonded multi-voter resolution
  with dispute window and committee escalation, "settlement on use" (`MarketState::advance`), early close by an AI
  resolver whose model runs in a TEE. Turbo: pari-mutuel UP/DOWN rounds priced from a Pyth-compatible oracle.
  Parlays: 2–4 legs paid from an operator pool. Governance: two-step owner, committee, upgrade via raw wasm.
- The trade itself is public (market, outcome, amount; the pool is public state). What is hidden is which wallet
  holds which position. Deposit and withdraw are public.

### 1.8 Known NEAR audit findings that carry over (`docs/SECURITY-AUDIT-NEAR-2026-11.md`)

K-1 parlay pool drain, K-2 cheap resolution capture, T-3 state paid by the contract + two-zero-input spends accepted +
tree capacity 524,288 ops, T-4 relayer drain (fee only on withdraw), T-5 note key in plain `localStorage`,
S-3 32-root window, S-4 client tree drift, S-7 deposit-then-bet timing link. Several of these become cheaper or more
expensive on Solana (section 6.4); none blocks the port.

## 2. Spike run today (local, no deployment) — **MEASURED**

All work under `/tmp/claude-1000/solana-zk-spike/` (outside the repository; scratch, may be cleared on reboot). Inputs
are the repository's own artifacts: `near/contract/integration-tests/fixtures/pool.json` (proofs made by snarkjs with
the deployed NEAR zkey), `near/circuits/build/verification_key.json` (identical to `frontend/public/zk/`, checked
with `cmp`), `frontend/public/zk/spend_final.zkey` (sha256 `b737dc73…df97`).

| Check | Tooling | Result |
|---|---|---|
| circomlib Poseidon([1,2]) = `7853200120…13530` | `solana-poseidon` 5.0.1 `hashv(Bn254X5, BigEndian)` (the code path the validator runs for `sol_poseidon`, backed by `light-poseidon` 0.4.1) and `light-poseidon` 0.5.0 `new_circom(2)` | equal |
| Poseidon(5) note commitment of fixture deposit A | same, 5 inputs (t = 6) | equal to the fixture commitment |
| Depth-20 pair-insert tree roots R1–R4 from the fixture leaves | same algorithm as `tree.rs`, hashed with `solana-poseidon` | all four roots equal |
| NEAR proofs W1, DD, M verify; `M_bad_proof` and W1 with `out_amount` changed fail | `groth16-solana` 0.3.1 host path (`solana-bn254` 3.2.1), vk generated by its `circom-vk` generator from `verification_key.json` | pass / fail as expected |
| `ext_data_hash` = sha256 with top 3 bits cleared, big-endian | `sha2` on the fixture text | equal to public input 9 |
| Same checks **on SBF** | program built with `cargo-build-sbf` 3.1.14 (platform-tools v1.52, rustc 1.89), `pinocchio` 0.10.2, executed in `mollusk-svm` 0.14.0 (Agave 4.1.2 runtime, `SVMFeatureSet::all_enabled()`) | verify **113,126 CU**; bad proof rejected (`0x1`) |
| Compressed proof (A 32 + B 64 + C 32 bytes) decompressed on chain then verified | `sol_alt_bn128_compression` | **128,271 CU** (+15,145; G2 decompress costs 13,610) |
| One depth-20 pair insert (20 × Poseidon(2)) + one Poseidon(5) commitment | `sol_poseidon` | **19,245 CU** |
| Verify + insert + `sol_sha256` over the 124-byte ext_data | all of the above in one instruction | **132,522 CU** |
| Same verify inside an **Anchor 1.2.2** program | `anchor-lang` 1.2.2 + `groth16-solana` 0.3.1 build for SBF without conflicts | **115,289 CU** |
| Size of a signed v0 `transact` transaction (1 signer, 14 accounts, 2 compute-budget ixs) | `solana-message` 4.6.0 `v0::Message::try_compile` + wincode | see table below |

Transaction size of a v0 transaction (limit 1,232 bytes; v1 allows 4,096, see 3.4):

| Proof | Memos | Address lookup table | Bytes | Headroom |
|---|---|---|---|---|
| 256 B uncompressed | 2 × 80 B | yes (9 fixed accounts) | 1,013 | 219 |
| 128 B compressed | 2 × 80 B | yes | 885 | 347 |
| 256 B | 2 × 80 B | no | 1,258 | **−26** |
| 128 B | 2 × 80 B | no | 1,130 | 102 |
| 256 B | 2 × 120 B | yes | 1,093 | 139 |
| 256 B | 2 × 160 B | yes | 1,173 | 59 |

Instruction data assumed: 8-byte Anchor discriminator, proof, 4 × 32-byte field elements, kind u8, asset u64,
sub u8, out_amount u64 (the 9th input, `extDataHash`, is recomputed on chain, not sent), action 18 B,
new_owner_blind 32 B, fee 8 B, two length-prefixed memos. Consequences for a **v0** transaction: an address lookup
table and binary memos are mandatory (today's JSON/base64 memos are 200–300 B each and would not fit); compressing the
proof buys 128 B for 15k CU. A **v1** transaction (4,096 B, active on mainnet since 2026-09-15, section 3.4) removes
the constraint altogether, and the relayer is the only party that builds `transact`, so it can use v1.

Conversion rules learned (needed by the relayer and frontend): `groth16-solana` wants big-endian bytes, proof A
negated (`negate_g1_be`), and G2 coordinates as `c1 || c0` (snarkjs gives `[c0, c1]`). Public inputs are 32-byte
big-endian; `Groth16Verifier::verify()` rejects inputs ≥ r.

Caveats: Mollusk enables every feature gate, including ones that may not be active on mainnet-beta; CU costs come
from the Agave 4.1.2 cost table (`alt_bn128` G1 mul 3,840, pairing 36,364 + 12,121 per extra pair, Poseidon
`61·n² + 542`, G2 decompress 13,610; `solana-program-runtime` 4.1.2 `execution_budget.rs`). A real `transact` adds
two nullifier PDA creations, one or two SPL token CPIs, the AMM math and Anchor account checks; estimate 180k–260k CU
(UNVERIFIED until the program exists), far below the 1.4M per-transaction cap. The remaining step of the first spike
(section 6.6) is to run the same `.so` on `solana-test-validator`/devnet with the real feature set.

Reproduce (any machine with Solana CLI 3.x and Rust 1.95):

```sh
cd /tmp/claude-1000/solana-zk-spike
export CARGO_HOME=$PWD/cargo-home
(cd native && CARGO_TARGET_DIR=../target cargo test --release)          # parity on host
(cd program && cargo-build-sbf --sbf-out-dir ../deploy)                  # pinocchio program
(cd anchor-prog && cargo-build-sbf --sbf-out-dir ../deploy)              # Anchor 1.2.2 program
(cd harness && CARGO_TARGET_DIR=../target-h cargo +1.95.0 test --release -- --nocapture)  # CU + tx size
```

## 3. Question 1 — Solana primitives as of December 2026

Feature-gate activations were read from the feature accounts over public RPC (`getAccountInfo` /
`getMultipleAccounts` on `api.mainnet-beta.solana.com` and `api.devnet.solana.com`, 2026-12-02). Mainnet nodes
report `solana-core 4.4.2`, devnet `4.5.0-rc.1` (`getVersion`, 2026-12-02).

### 3.1 alt_bn128 syscalls

| Feature | Feature id | Mainnet | Devnet |
|---|---|---|---|
| `sol_alt_bn128_group_op` (G1 add, G1 mul, pairing) | `A16q37opZdQMCbe5qJ6xpBB9usykfv8jZaMkxvZQi4GJ` | active, epoch 638 (2024-07-04) | active, epoch 546 |
| `sol_alt_bn128_compression` | `EJJewYSddEEtSZHiqugnvhQHiWyZKjkFDQASd7oKSagn` | active, epoch 641 (2024-07-11) | active |
| SIMD-0284 little-endian variants | `bn2oPgpkzQPT3tohMaAsMVGjhDmmDa4jCaVPqCFmtxM` | active, epoch 984 (2026-06-08) | active, epoch 1056 |
| SIMD-0302 G2 add/sub/mul | `bn1hKNURMGQaQoEVxahcEAcqiX3NwRs6hgKKNSLeKxH` | active, epoch 985 (2026-06-10) | active, epoch 1058 |
| SIMD-0334 pairing length fix | `bnYzodLw…` | active, epoch 942 (2026-03-17) | — |

Sources: feature ids from https://github.com/anza-xyz/agave/blob/master/feature-set/src/lib.rs (fetched
2026-12-02); activation epochs from RPC; SIMD statuses "Activated" in
https://github.com/solana-foundation/solana-improvement-documents (0284 and 0302 last edited 2026-10-28). No
repricing SIMD was found. CU costs (Agave v4.4.2 `program-runtime/src/execution_budget.rs`, tag 2026-11-27, and the
4.1.2 crate read locally, identical): G1 add 334, G1 mul 3,840, pairing 36,364 + 12,121 per extra pair (4 pairs ≈
73.6k), G1 decompress 398, G2 decompress 13,610. The `groth16-solana` path uses the big-endian ops, active since 2024.

### 3.2 Poseidon syscall and circomlib parity

- `sol_poseidon` feature `FL9RsQA6TVUoh5xJQ9d936RHSebA1NLQqe3Zv9sXZRpr`: active on mainnet (epoch 644,
  2024-07-18) and devnet (epoch 719) (RPC). SIMD-0359 (every input exactly 32 bytes) active on mainnet since epoch 940
  (2026-03-13).
- One parameter set, `Bn254X5`: x^5 S-box, width 2–13 (1–12 inputs), 8 full rounds, partial rounds
  `[56,57,56,60,60,63,64,63,60,66,60,65]`, big- or little-endian I/O; host-side it calls
  `light_poseidon::Poseidon::new_circom(n)` (`solana-poseidon` 5.0.1, 2026-10-10,
  https://github.com/anza-xyz/solana-sdk/blob/HEAD/poseidon/src/lib.rs). Cost `61·n² + 542` CU: 786 for 2 inputs,
  2,067 for 5.
- **Parity with circomlib: confirmed three ways.** (1) Our spike (section 2): Poseidon(2) and Poseidon(5) and the
  depth-20 roots equal the values the NEAR contract and `circomlibjs` produced. (2) The research agent rebuilt the
  t = 3 and t = 5 permutations from light-poseidon's constants and reproduced circomlibjs's own test vectors
  (https://github.com/iden3/circomlibjs/blob/main/test/poseidon.js, last commit 2024-09-10). (3) The partial-round
  table above is circomlib's `N_ROUNDS_P` for t = 2..13, and both use the capacity element 0 first.
  So the circuit is reused unchanged.
- Pitfalls: empty input and inputs ≥ r are rejected; each input must be 32 bytes; the syscall returns an error code
  rather than aborting, so the program must check it (`solana_poseidon::hashv` returns `Result`).

### 3.3 `groth16-solana` (Light Protocol)

- Latest 0.3.1, published 2026-10-27 (crates.io API); repository https://github.com/Lightprotocol/groth16-solana.
  On the SBF target it depends only on `pinocchio` 0.10 and `thiserror`; `solana-bn254` 3 is host-only. License MIT.
- CU, from its `BENCHMARKS.md` (Mollusk, same crate version): 78,293 / 82,704 / 91,448 / 108,762 CU for 1 / 2 / 4 / 8
  public inputs, about +4.3k per input. **MEASURED for our 9 inputs: 113,126 CU** (pinocchio) and **115,289 CU**
  (Anchor 1.2.2), section 2.
- Encoding: big-endian; proof A negated (`negate_g1_be`); G2 as `c1 || c0`. The old `parse_vk_to_rust.js` is gone;
  the `circom-vk` feature generates the vk from `verification_key.json` and embeds the proving-key SHA-256 and an
  insecure-setup marker (refuses `Production` if delta = gamma).
- Anchor: the crate has no Anchor dependency; **MEASURED** that it builds and runs inside an Anchor 1.2.2 program
  (`anchor-lang` 1.2.2 is the latest stable, 2026-10-28, crates.io; 2.0.0-rc.4 exists). The local `anchor-cli` here is
  0.31.1, so the team needs AVM to install the 1.2.x CLI.
- Audit: only release 0.0.1 was audited as part of Light v3; the current README says "as-is" (research agent,
  repository README, 2026-12-02). Privacy Cash ships a copy of this verifier on mainnet with six audit reports in its
  repository (3.8).

### 3.4 Transaction size and compute budget

- **Legacy and v0 transactions: still 1,232 bytes.** **v1 transactions: 4,096 bytes, active on mainnet** since
  slot 447,120,000 (2026-09-15), feature `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL` — **verified by us over RPC**
  (mainnet activation slot 447,120,000; devnet 492,480,000). Source of the rules: SIMD-0385 and
  `agave-transaction-view` 7.0.0 `sanitize.rs`; summary at https://docs.chainstack.com/docs/solana-transaction-v1
  (research agent, 2026-12-02). v1 has no address lookup tables (up to 64 inline accounts), takes the CU limit,
  heap and priority fee in the message config (compute-budget instructions are ignored; an unset CU limit fails),
  must be sent base64. `@solana/kit` 8.6.0 (npm, 2026-10-28) exports `V1TransactionMessage` types (checked in the
  package tarball).
- Consequence for this port: **the size limit is no longer a design constraint for relayer-built transactions.**
  The relayer, not the user's wallet, builds and signs `transact`, so it can send v1 (4,096 B) with today's proof,
  inputs and even the current memo sizes. Our measured v0 + ALT layout (1,013 B, section 2) remains the fallback.
  Watch: SIMD-0741 (remove v0) entered Review on 2026-11-29 and SIMD-0296 is still in Review (research agent); a
  design that depends on ALTs has a deprecation risk, a v1 design does not.
- Compute: 1,400,000 CU max per transaction, 200,000 default per instruction, heap up to 256 KiB
  (`solana-program-runtime` 4.1.2 `execution_budget.rs`, read locally; same in 4.4.2 per the agent). Block limit
  100M CU since SIMD-0286 (mainnet epoch 1009, 2026-07-29); 24M CU per writable account per block
  (`solana-cost-model` 4.4.2 `block_cost_limits.rs`, read locally). Max account 10 MiB; realloc 10 KiB per call.

### 3.5 On-chain Merkle tree options

| Option | Hash | Fits the existing circuit? | Notes |
|---|---|---|---|
| SPL Account Compression concurrent Merkle tree | keccak256 (`concurrent-merkle-tree/src/hash.rs`, https://github.com/solana-program/account-compression; `spl-account-compression` 1.0.0, 2025-05-01) | **No** | Would need a keccak circuit: rewrite |
| Light ZK Compression state/address trees | Poseidon via `sol_poseidon`, circom-compatible (`program-libs/hasher/src/poseidon.rs`) | **No without circuit changes**: depth 26 (V1) / 32 state, 40 address (V2), and a leaf is Light's compressed-account hash (owner, leaf index, tree, address, discriminator, data hash) | Light's zk-id example shows an app circuit proving inclusion in a Light tree (https://github.com/Lightprotocol/program-examples/tree/main/zk/zk-id), but it needs Light's indexer for paths and a new circuit |
| **Own zero-copy incremental tree** (recommended) | `sol_poseidon` | **Yes** (section 2) | Depth 20, `filled[20]`, root ring; **MEASURED** 19,245 CU per pair insert incl. one Poseidon(5). Privacy Cash runs this pattern on mainnet at depth 26 with 100 roots (3.8). Libraries: `light-concurrent-merkle-tree` 7.0.0, `light-merkle-tree-reference` 6.0.0 (crates.io, 2026-09-10) |

### 3.6 Nullifier storage

- Rent formula is now `(128 + data_len) × lamports_per_byte`: SIMD-0194 removed the 2-year multiplier (mainnet
  epoch 943, 2026-03-19) and SIMD-0437 is stepping the rate down; mainnet is at 5,080 lamports/byte, devnet 2,575
  (research agent, RPC). **Verified by us** with `getMinimumBalanceForRentExemption` on 2026-12-02: mainnet 0 B =
  **650,240 lamports**, 8 B = 690,880; devnet 0 B = 329,600, 8 B = 350,200.
- PDA per nullifier (seeds `["nf", nullifier]`, 0 data bytes, `init` fails if it exists): 2 × 650,240 =
  **1,300,480 lamports ≈ 0.0013 SOL per private action on mainnet**, permanent (nullifiers can never be closed).
  This is what Privacy Cash does (two `init` PDAs of 9 bytes per transaction, 3.8).
- Alternative: Light's nullifier program (`NFLx5WGPrTHHvdRNsidcrNcLxRruMC92E4yv7zhZBoT`, mainnet and devnet) stores
  a nullifier as a compressed address in the V2 address tree for about 15,000 lamports, but needs a Light validity
  proof (extra CPI, CU and bytes) and its README says unaudited
  (https://www.zkcompression.com/compressed-pdas/guides/how-to-create-nullifier-pdas, undated; research agent).
  Not worth the integration risk in six days; revisit when rent per action matters.

### 3.7 Relayer as fee payer; USDC flows

- "The fee payer is always the first signer. It does not have to be the person moving the money"
  (Solana docs `core/fees/fee-sponsorship.mdx`, commit 2026-11-24, research agent). The `transact` instruction has
  no user signer at all: authorization is the proof. Base fee 5,000 lamports per signature plus priority fee.
- Privacy Cash's mainnet transactions show exactly this shape: one signer (the relayer, the same address in 9 of 12
  samples), recipient as an unchecked account, priority fee 160,000 lamports at a 400k CU limit (research agent,
  12 transactions sampled 2026-12-02).
- USDC deposit: the user signs `deposit(amount, owner_blind, memo)`; the program CPIs `transfer_checked` from the
  user's associated token account to a vault token account owned by a program PDA, then inserts `(note, 0)`. Fee
  payer: the user, or a Kora node that co-signs as fee payer and is paid in USDC (https://solana.com/docs/tools/kora,
  2026-12-02). Withdraw: `transact` with `action = withdraw`; the program signs the vault transfer with the PDA seeds
  to the recipient's associated token account (created idempotently by the relayer if missing, ~0.002 SOL,
  UNVERIFIED at the new rent rate) and pays the relayer fee in USDC to the relayer's token account.

### 3.8 Closest prior art: Privacy Cash (mainnet)

Research agent, from https://github.com/Privacy-Cash/privacy-cash (last commit 2026-09-29) and mainnet RPC on
2026-12-02: program `9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD`; Anchor 0.31, light-poseidon 0.4, circom 2.2.2;
circuit `Transaction(26, 2, 2)` (2-in/2-out JoinSplit, 7 public inputs, 4-party ceremony on ptau 2^18); verifier
copied from `groth16-solana`; zero-copy Poseidon tree depth 26, 100 roots; two nullifier PDAs per transaction.
**Measured on mainnet: 245,806–258,432 CU and 1,098–1,157-byte v0 transactions with one 5-entry ALT**, proof and
encrypted outputs in one transaction. 9 trees, the largest with 914,636 leaves. Six audit reports in the repository.
This is the strongest evidence that our design (same primitives, smaller tree, 9 public inputs) fits Solana's limits
in production. Compliance claims about it (OFAC screening, a deposit pause on 2026-11-04) come from a third-party
directory and are UNVERIFIED (section 5).

## 4. Question 2 — Alternatives to the Groth16 note pool

### 4.1 Token-2022 Confidential Transfers ("Confidential Balances")

- **Disabled and re-enabled: yes.** A missing component in the Fiat-Shamir transcript (reported 2025-06-10 by
  zkSecurity) allowed forged proofs; Token-2022 disabled confidential transfers on 2025-06-11 and the ZK ElGamal
  Proof program was switched off at epoch 805 (~2025-06-19), the second ElGamal bug after one in May 2025
  (post-mortem: https://github.com/solana-foundation/solana-com/blob/main/apps/media/content/posts/post-mortem-june-25-2025.mdx,
  published 2025-06-25). **Re-enabled: verified by us over RPC** — feature `reenable_zk_elgamal_proof_program`
  (`zkexuyPRdyTVbZqEAREueqL2xvvoBhRgth9xGSc1tMN`) active on mainnet at slot 424,224,000 (block time 2026-06-04
  10:18 UTC) and on devnet at slot 455,760,000. Token-2022 program v11.0.0 (2026-05-08) "contains confidential
  transfers re-enabled"; v11.1.0 cites a Zellic audit dated 2026-09-24
  (https://github.com/solana-program/token-2022/releases). Code4rena reviewed the zk-sdk, the proof program and the
  confidential-transfer code 2025-08-21 → 2025-09-23 with no High/Medium findings
  (https://code4rena.com/reports/2025-08-solana-foundation, 2025-11-03). Browser proofs: `@solana/zk-sdk` 0.5.4
  WASM (npm, modified 2026-11-06). (Research agent; feature state re-checked by us.)
- **What it hides:** amounts and balances. Mint, token accounts, owners and "A paid B" stay public; entering and
  leaving the confidential balance shows the amount; an optional auditor ElGamal key per mint decrypts transfer
  amounts (Solana docs `docs/en/finance/privacy.mdx`, "October 2026", last commit 2026-11-24). USDC is a classic SPL
  Token mint, so it cannot use the extension at all.
- **Fit:** poor. A position would be a balance of an outcome mint in the holder's own token account, so the
  wallet ↔ market ↔ outcome link — the thing Veiled Markets hides — stays public; only the size is hidden. An AMM
  also needs plaintext amounts to price trades. At most a later complement (hide position size), not a replacement.

### 4.2 Arcium (MPC) and other compute-privacy layers

- **Arcium:** Mainnet Alpha since 2026-02-02 (https://www.theblock.co/post/387564, 2026-02-02), in a
  "permissioned configuration" with a trusted dealer until preprocessing-based MPC lands "following final audits"
  (https://arcium.substack.com/p/arcium-mainnet-alpha-is-live, 2026-02-04). Cerberus is dishonest-majority,
  detect-and-abort; privacy holds if one cluster member is honest
  (https://docs.arcium.com/multi-party-execution-environments-mxes/mpc-protocols, n.d.). Fees are per-CU with a
  callback cost; no published latency or price per computation (UNVERIFIED). A prediction market with MPC-encrypted
  stakes (Benchdot) went live 2026-08-24 (Solana Compass, 2026-08-25, secondary source).
- **What it hides:** values (encrypted inputs/outputs, X25519 + Rescue), **not the signer**
  (https://docs.arcium.com/developers/encryption, n.d.). Umbra had to add a separate ZK anonymity layer to hide
  sender and recipient (https://www.theblock.co/post/394892, 2026-03-27).
- **Could it hide positions more simply?** No. It could hide a bet's side and size inside encrypted state, but the
  wallet that calls the program is public, so "which wallet trades this market" leaks; hiding that brings back a
  relayer and a note scheme. It also replaces our on-chain verification with a permissioned MPC cluster, needs an
  async request/callback flow, and would mean rewriting the AMM in Arcis — a larger and riskier six-day job than the
  port, with a weaker trust model.
- **Helius "Solana Privacy Rings":** assessed in its own section, 4.4.
- **Others, none usable for this build:** Inco Lightning (devnet beta, TEE;
  https://docs.inco.org/svm/introduction.md); MagicBlock Private Ephemeral Rollup (devnet, page marked "no longer
  maintained"; https://docs.magicblock.gg/pages/tools/tee/introduction.md). Encifher, Encrypt, Hush: UNVERIFIED.

### 4.3 Comparison

| | Groth16 note pool (reuse) | Token-2022 Confidential Balances | Arcium MPC | Privacy Rings, Default Ring | Privacy Rings, anonymous Custom Ring |
|---|---|---|---|---|---|
| Hides wallet ↔ position link | **Yes** (relayer + notes) | No | No (signer public) | **No** (owner signs; sender and recipient public) | Yes (relayer) |
| Hides size | No (AMM trade public) | Yes | Yes | Transfers yes; an AMM trade no (reserves move publicly) | Same as Default Ring |
| Trust | Trusted setup (phase 2) + code | Proof program + code | ≥1 honest node in a permissioned cluster; trusted dealer today | Helius setup ceremony + audited SPP; our market circuit needs its own setup | Same, plus an authorized RPC provider that can read user history (delegated decryption only) |
| Mainnet today | Same primitives as Privacy Cash (3.8) | Yes, since 2026-06-04 | Alpha, permissioned | Yes | **No** (governance activation; none active, MEASURED 4.4) |
| Works with USDC | Yes | **No** (USDC is classic SPL Token) | Yes | Yes | Yes |
| Six-day effort | Port (section 6) | Rewrite of the privacy model | Rewrite of AMM + flows | Rewrite of circuits in gnark/Xark | Same + a Custom Ring program |
| Reuses existing code | Circuit, prover, notes, AMM math, relayer guards | Little | Little | AMM math, frontend | AMM math, frontend |

**Recommendation:** reuse the Groth16 design. It is the only option that hides the property the product sells on
mainnet primitives today, it runs on syscalls active on mainnet since 2024, and Privacy Cash shows the same shape in
production. Privacy Rings fit as an exit rail now and as a migration target later (4.4).

### 4.4 Helius Solana Privacy Rings (added at the coordinator's request)

**What is live, checked 2026-12-02.**

- One Solana Privacy Program (SPP) `ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW`, a User Registry and one state
  tree, with "the same addresses" on mainnet and devnet (https://www.helius.dev/docs/privacy/addresses.md, seen
  2026-12-02). **MEASURED:** `solana program dump` from both clusters gives byte-identical binaries (641,904 B,
  sha256 `d1fba8e502d5c0e3…`) that embed 136 Groth16 verifying-key markers, all `insecure_test_setup=false`. The
  optional `confidential-eddsa` circuit feature is compiled in with `enabled false`.
- Source: `helius-labs/privacy-rings`, Apache-2.0, last pushed 2026-12-01. Its `audits/` folder holds v1 reports by
  Certora, OtterSec and zkSecurity, and `docs/core-ceremony.{md,json}` holds the trusted-setup record; we read the
  file names only, not the reports. Solflare's own page reportedly still calls the audits ongoing (Solana Compass,
  below), and the Solana Foundation post of 2026-11-10 says formal verification should finish by the end of 2026
  (https://solana.com/news/solana-privacy-rings-bring-programmable-privacy-onchain, seen via search snippet only:
  **UNVERIFIED** wording).
- **Notes and proofs.**
  - UTXO notes: owner hash, asset, amount (u64), blinding, `program_data`, `policy_data`, `policy_program_id`.
  - Groth16 circuits for 1–49 inputs, written in gnark (Go) or Xark (Rust), not circom.
  - Notes are encrypted with AES-256-CTR under an X25519 viewing key.
  - Sources: https://www.helius.dev/docs/privacy/concepts/utxo.md and
    https://www.helius.dev/docs/privacy/concepts/encryption.md.
  - Proofs come from a hosted prover in a TEE (`SignedTeePolicy::for_network(TeeNetwork::Devnet)` in the deposit
    guide) or are made locally.
  - An indexer runs at `https://{devnet,mainnet}.helius-rpc.com/v1/spr/{method}`, and `zolana dev start` gives a
    localnet (https://www.helius.dev/docs/privacy/endpoints.md).
- **Package names have moved on.**
  - The SDK page now lists `@heliuslabs/spr` 0.9.0-alpha (npm, published 2026-11-04) and the crates `spr-client`,
    `spr-program` and `spr-interface` 0.10.0 (crates.io, 2026-11-16) (https://www.helius.dev/docs/privacy/sdk.md).
  - The names in the brief are older: `@heliuslabs/zolana` is at latest 0.5.0-alpha (2026-10-23; the alpha tag is
    0.8.0-alpha, 2026-11-03) and `zolana-client` at 0.1.0 (2026-07-17).
  - The examples README says the npm SDK "predates the deployed 1.0 programs' per-tree fee defaults"
    (https://github.com/helius-labs/zolana-examples, pushed 2026-11-17).
- **Default Ring vs Custom Rings.**
  - The Default Ring is "confidential": asset, amount and memo are private; sender and recipient are public. In it,
    "spending always requires the owner's signature" (https://www.helius.dev/docs/privacy/concepts/overview.md).
  - Anonymous Custom Rings also hide sender and recipient, and "a relayer submits transfers".
  - "Anonymous rings (Custom Rings only) support only delegated decryption", meaning an authorized RPC provider holds
    the viewing key and can read balances and history (encryption.md).
  - Custom Rings "are currently being audited, with a target mainnet release in Q4 2026"
    (https://www.helius.dev/docs/privacy/integration/custom-ring.md).
- **Solflare "Private Mode"** hides balances and payment amounts while identities stay public, which is Default-Ring
  behaviour. Solflare's page credits Helius with the protocol
  (https://solanacompass.com/news/solflare-launches-private-mode-with-helius-hiding-wallet-balances-and-payment-amounts,
  secondary source; Solflare's page was not opened: **partly verified**).

**(1) Can a market program compose with Rings, or are Rings only for transfers?**

Mechanically, a market program can compose with Rings. "ZK Solana programs" verify a proof of their own logic and then
CPI into SPP (https://www.helius.dev/docs/privacy/concepts/architecture.md). Helius ships two such programs:

- `zolana-examples/swap`, a maker/taker confidential swap;
- `zolana-examples/escrow`, a timelock escrow.

Both programs:
- keep escrowed value as a UTXO owned by a per-user authority PDA, with the terms in `program_data`;
- "store no state and own no accounts";
- carry the warning "Not for production… insecure test keys… anyone can forge their proofs".

Their measured costs (swap/BENCHMARK.md, Mollusk):

| Measure | Value |
|---|---|
| Compute per instruction (total) | 240–250k CU |
| App proof verification | ≈ 94.5k CU (1 public input) |
| SPP CPI | 142–150k CU |
| v1 transaction size | 945–1,373 B |

So "spend a private USDC note into a trade, get a position note back" can be built on Rings. It does **not** give us
the product's privacy property:

- **The Default Ring exposes the trader.** The owner signs every spend, and sender and recipient are public. An AMM
  must also move public reserves, which reveals the trade size. A market on the Default Ring therefore hides neither
  who trades nor how much. It is worse than our pool for this use.
- **Hiding the link needs an anonymous Custom Ring** (plus a relayer), and that is not on mainnet (point 2). Its
  users must also accept delegated decryption: Helius, or another authorized provider, can read their history.
  Our pool decrypts memos locally.
- **It means rewriting the circuit layer.** Buy, sell, LP and redeem would become gnark/Xark circuits, each with its
  own trusted setup, plus a Custom Ring program and a public market-state account. Only SPP's transfer layer is
  audited; everything we add is new and unaudited, as it would be in our own port.

**(2) Are Custom Rings usable on devnet today? Yes on devnet, no on mainnet (MEASURED 2026-12-02).**

`getProgramAccounts` on SPP, decoded with `program-libs/interface/src/state/{protocol_config,ring_config}.rs` at
`main`:

| Cluster | `ring_activation_is_permissionless` | RingConfig accounts | Of which `activated = 1` |
|---|---|---|---|
| devnet | 1 | 8 | 8 |
| mainnet | 0 | 2 | 0 |

- `create_ring_config` is permissionless. It activates the ring at creation only when that protocol flag allows it.
- On mainnet, `set_ring_activation` needs the ring-creation authority (Helius governance), which can also deactivate
  a ring and so strand its notes (`programs/shielded-pool/src/instructions/ring_config/{create,set_activation}.rs`).
- On devnet, therefore, anyone can create and use a Custom Ring today.
- Not exercised here: an anonymous transfer end-to-end on devnet. The repo has the circuit
  (`prover/server/circuits/spp_transaction/custom/anonymous_eddsa.go`) and a lifecycle test
  (`program-tests/ring-test-program/tests/anonymous_ring_lifecycle.rs`); **UNVERIFIED** that the hosted devnet prover
  serves it.
- The enterprise controls behind Custom Rings (reporting, freeze/thaw, webhooks at `privacy.helius.xyz/v1/`) need
  Helius to grant access (https://www.helius.dev/docs/privacy/llms.txt).

**(3) Rings, our own pool, or a hybrid, for a production-grade, compliance-friendly 6-day build?**

| | Build on Rings | Own Groth16 pool (this report) | **Hybrid (recommended)** |
|---|---|---|---|
| Hides wallet ↔ position on mainnet | No (Default Ring) / not yet (Custom Ring) | Yes | Yes (our pool) |
| Audited code on the critical path | SPP only; our market circuits and Ring program are new | None yet; circuit audited on NEAR, Solana program new | Same as own pool; SPP at the edge |
| Compliance on paper | Strongest: whitelist, blocklist, freeze, co-sign, delegate, auditor key, pause, enforced by a Ring program (custom-ring.md); devnet only | Tier A (screening, caps, screened exits, deposit pause, viewing keys) + B1 | Tier A + B1, and "proceeds land in a confidential balance the user's wallet already shows" |
| Effort in 6 days | **Red**: ~120–160 h of new circuits, setups, Ring program and SDK learning *on top of* the market/frontend port (estimate) | ≈ 175 h core (6.2) | ≈ 175 h + 10 h stretch |
| Sponsor and judge fit | High (Helius, Solflare) | Neutral | High enough: uses Rings where it works today |

The hybrid is the strongest story for this build. It keeps our pool as the anonymity core and adds Rings at the exit
as a day-6 stretch, about 10 h:

- **Where proceeds go.** On `withdraw` or `redeem`, the relayer appends an SPP deposit to the same v1 transaction, so
  proceeds land in the recipient's Default-Ring balance, the one Solflare Private Mode shows, instead of a public ATA.
- **What leaks.** A deposit from a public balance shows amount, sender and recipient (overview.md). Our withdraw
  already shows these, so the exit leaks nothing new.
- **What it buys.** Onward spending of the proceeds is confidential.
- **Open questions** for a 2 h spike on devnet with `@heliuslabs/spr` 0.9.0-alpha:
  - Does the recipient need a registered private wallet first? The docs have a `register_private_wallet` step.
  - Can the SPP deposit be composed with our instruction, or is it client-built?

Pitch Rings-native as the v2 path: when anonymous Custom Rings activate on mainnet, the market becomes a ZK program in
a Custom anonymous Ring whose policy holds the auditor key and blocklist, which replaces tier B and C1. Use Helius
RPC, webhooks and indexer for our own indexer in any case; that also serves the RPC bounty.

**Two facts to carry into the design:**

1. **Write-lock budget.** Helius' docs cite "Solana's 12 million CU per-account write-lock limit per block"
   (architecture.md); `solana-cost-model` 4.4.2 has 24M (6.5, risk 5). Plan with 12M: about 48 tree-writing
   spends per block at 250k CU.
2. **Nullifier rent.** SPP's nullifier PDAs are temporary: a Forester batches them into a nullifier tree and
   reclaims the rent (`close_nullifier_pdas`, `batch_update_nullifier_tree`). Ours are permanent, at 0.0013 SOL per
   spend. A batched nullifier tree is the post-hackathon cost fix.

## 5. Question 3 — Compliance-friendly privacy

### 5.1 The problem a judge will see

As built, the pool can work as a mixer: a deposit from wallet X can end as a withdrawal to any wallet Y
(`Action::Withdraw { recipient }` is free), and `new_owner_blind` in `ext_data` is not tied to the spender, so a
spend can mint a share or balance note to someone else's key (a private transfer). The product only needs to hide
*which wallet holds which position*; it does not need to move value between people. The compliance story should
make that structural. Context: the Solana Foundation's own docs present privacy products together with auditor keys
and screening (Privacy Rings, `privacy.mdx`), its Privacy Hack (January 2026) carried a Range bounty asking for
"screening, selective disclosure or risk verification"
(https://www.range.org/blog/sponsoring-the-solana-privacy-hack, 2026-01-28), and Privacy Cash paused deposits on
2026-11-04 after about $1.2M of Binance-hack funds was traced into its pools
(https://crypto.news/privacy-cash-pauses-deposits-binance-hack, 2026-11-04; research agent). The judging criteria
of this hackathon do not mention compliance (`docs/solana/RULES_2026-12-02.md`); "could this be a real product"
does.

### 5.2 Options, how they fit the circuit, and whether they fit in days

| Option | How | Circuit change? | Effort | Realistic by 8 Dec? |
|---|---|---|---|---|
| **A1. Screened deposits** | Backend calls Range `GET /v1/risk/address?network=solana` (score 1–10; guide suggests reject ≥ 7, review 4–6; https://docs.range.org/risk-api/guides/privacy-protocol-screening, n.d.) and signs an Ed25519 attestation `"{ts}_{depositor}_{riskCallId}_{score}"`; the program verifies it (Ed25519 precompile + instructions-sysvar introspection, or `brine-ed25519` in program as in Range's example, https://docs.range.org/risk-api/guides/onchain-risk-verifier, n.d.), checks signer = depositor, score below threshold, age ≤ 60 s. Fix two weaknesses of the sample: it accepts future timestamps (`saturating_sub`) and does not sign the score by default. Switchboard, which Umbra used to bring Range scores on chain, shut down on 2026-09-25 (https://solanacompass.com/news/switchboard-oracle-protocol-shuts-down-giving-solana-defi-six-days-to-migrate, 2026-09-19; several outlets), so use the signed-attestation pattern | No | 6 h | **Yes** |
| **A2. Caps** | Per-deposit cap (e.g. 1,000 USDC in beta), per-wallet rolling cap (depositor PDA), pool TVL cap, all set by the multisig. Precedents: Umbra launched with a $500 cap and 100 users/week; Privacy Pools with 1 ETH; Privacy Cash 1,000 SOL / 200k USDT per deposit (research agent: substack 2026-02-04, crypto.news 2025-04-01, Privacy Cash source) | No | 2 h | **Yes** |
| **A3. Exits only to screened addresses** | `withdraw` requires the same attestation for the recipient (the relayer fetches it), so funds cannot leave to a flagged wallet; does not link deposit and exit | No | 2 h | **Yes** |
| **A4. Deposit pause, never an exit pause** | Multisig can stop new deposits (the Privacy Cash response); withdrawals and redemptions always stay open | No | 1 h | **Yes** |
| **A5. Selective disclosure** | (a) Per-note receipt: the user reveals a note's opening (kind, asset, sub, amount, ownerBlind, leaf index); anyone recomputes the commitment and finds it in the tree — Privacy Pools v2 does per-note disclosure the same way (https://docs.privacypools.com/llms-full.txt). (b) Viewing key = the memo key: decrypts every memo the user wrote, i.e. the full history of notes created and received, without spend power (Zcash/Penumbra pattern). Spent status needs nullifiers, which need `sk`, so a full audit export is opt-in and labeled as spend-capable | No | 4 h | **Yes** |
| **B1. Origin-bound notes: exit only to the depositor, no transfers** | Put the depositor into the owner hash: the program computes `ownerBlind = Poseidon(Poseidon(pk, blinding), origin)` at deposit with `origin = H(depositor pubkey)` (so the user cannot lie about it). In the circuit, both inputs and the change use the same private `origin`; a new public output `mintOwnerBlind = Poseidon(Poseidon(pk, b'), origin)` replaces the free `new_owner_blind`, so minted notes go only to the same key and origin; a new public `exitOrigin = isWithdraw · origin` lets the program require `H(recipient) == exitOrigin` on withdraw. Effect: value can never move between wallets; deposit → exit is linked (net PnL visible), positions stay hidden. About +4 Poseidon, +2 public inputs (≈ +9k CU verify) | **Yes**: new zkey, vk, fixtures; commitment still Poseidon(5) | 16–20 h incl. tests and a new setup | **Maybe**: only with a dedicated circuit engineer from day 1, and it gives up today's audited circuit |
| **C1. Privacy Pools association set** | 0xbow v1 (`privacy-pools-core`, Apache-2.0): commitment = Poseidon(value, label, Poseidon(nullifier, secret)); withdraw proves state-tree membership **and** label membership in an ASP tree (second root), change keeps the label; rejected deposits "ragequit" to the depositor (https://github.com/0xbow-io/privacy-pools-core, pushed 2026-10-24; v2 live on Ethereum/BNB/Citrea since 2026-09-01). Our 2-in circuit merges notes, so labels would have to be equal across inputs (that is B1's `origin`) plus one depth-20 ASP path and an ASP operator. No Solana implementation found (negative search, research agent). Paper: Buterin, Illum, Nadler, Schär, Soleimani, *Blockchain: Research and Applications*, DOI 10.1016/j.bcra.2023.100176 | Yes (B1 + ASP path) | 30 h + an ASP service | **No**; roadmap |
| Deposit standby window (Railgun's 1-hour origin-only period, https://docs.railgun.org/wiki/assurance/private-proofs-of-innocence) | Would need the program to know which note is spent; only possible by accepting old roots only, which would delay every trade | — | — | No |

### 5.3 Recommendation for the build

Ship **A1–A5** in the program and relayer (about 15 h, no circuit change), and explain them on one page: screened
entry, capped amounts, screened exits, deposits pausable but exits never frozen, per-note and full-history
disclosure in the user's hands. Present **B1** as the next release — "every exit pays the wallet that entered, so
the pool cannot move money between people" — with the circuit diff already written if the team has a circuit
engineer free; it is the strongest answer to "is this a mixer?" and it also prepares C1. Keep the language
precise: the pool hides positions, not flows of funds between people.

## 6. Port plan

### 6.1 Minimal production-grade architecture for a 6-day build

```
 Browser (React/Vite, existing pages)                        Solana (devnet for the demo; mainnet-beta behind caps)
 ┌──────────────────────────────────────┐                    ┌───────────────────────────────────────────────────┐
 │ Wallet Standard (Solflare, Phantom,  │ deposit (user      │ veiled program (Anchor 1.2, one program)          │
 │ Backpack): signMessage -> note seed  │ signs; fee payer   │  Config PDA: admin = Squads multisig, caps,       │
 │ snarkjs worker: spend.wasm/zkey      │ = user or Kora)    │   screening authority, fee floor, pause           │
 │ (unchanged circuit, ~27k constraints)├───────────────────►│  Vault PDA token account per mint (USDC)          │
 │ note store + memo decrypt (AES-GCM,  │                    │  Tree account (zero-copy): depth 20, filled[20],  │
 │ binary payload)                      │                    │   root ring 128, tree id (rollover when full)     │
 └──────────────┬───────────────────────┘                    │  Nullifier PDA ["nf", nullifier] per spend (x2)   │
                │ proof + public + ext (HTTPS)               │  Market PDA: FPMM reserves, fees, status,         │
                ▼                                            │   collateral ledger; Resolution PDA               │
 ┌──────────────────────────────────────┐ transact (relayer  │  transact: sha256(ext)==extDataHash, root in ring,│
 │ Relayer (Node, @solana/kit 8.6)      │ is the only signer │   nullifier PDAs init (fail if exist), groth16    │
 │ verify proof locally (snarkjs),      │ and fee payer; v1  │   verify, action, mint note, insert pair, emit    │
 │ simulate, priority fee, rate limits, ├───────────────────►│   event (emit_cpi)                                │
 │ fee floor, deposit screening         │ tx, 4,096 B; v0+ALT└───────────────────────────────────────────────────┘
 └──────────────┬───────────────────────┘                                    │ events (leaf index, commitment,
                │                                                            │ public note fields, memo)
 ┌──────────────▼───────────────────────┐   getSignaturesForAddress /        ▼
 │ Indexer (Node + Postgres/Supabase)   │◄── getTransaction or Helius webhook
 │ /leaves?from=, /markets, /trades;    │    Client recomputes the root from the leaves and checks it against the
 │ client checks root == on-chain root  │    tree account, so the indexer can withhold but not lie.
 └──────────────────────────────────────┘
 AI resolver / closer (existing service, Solana calls) proposes outcomes with a bond; committee = Squads multisig.
```

Design choices, each tied to a measured or cited fact:

- **One program, one `transact` instruction**, as on NEAR: verify + nullifiers + action + insert in one
  instruction keeps atomicity without CPI between our own programs. Measured verify cost (113k–115k CU) plus
  hashing (19k) leaves more than 1.1M CU of the 1.4M cap for the action.
- **Circuit unchanged** (section 2). `ext` becomes a Borsh struct; the program hashes
  `sha256(program_id || action bytes || recipient pubkey || relayer pubkey || fee || new_owner_blind || memos)`
  and clears the top 3 bits, which the circuit accepts as is.
- **Own zero-copy Poseidon tree**, not SPL Account Compression (keccak, section 3.5) and not Light Protocol state
  trees (their leaf is Light's compressed-account hash, so our circuit would have to change). Root ring of 128
  (audit S-3 asked for more than 32). **Rollover instead of a deeper tree**: when a tree is full its last root never
  changes again, so proofs against it stay valid forever; the program opens tree `n+1` and keeps every full tree's
  final root. This fixes the 524,288-operation ceiling (audit T-3) without touching the circuit.
- **Nullifier = PDA** seeded `["nf", nullifier_bytes]`, created with `init` so a second use fails at account
  creation. Two per spend, 1,300,480 lamports (≈ 0.0013 SOL) of permanent rent on mainnet at today's rate (3.6);
  the relayer pays it and recovers it through a fee that the program now allows (and requires, with a floor) on
  every action. The floor also closes the "two zero-value inputs" spam path from audit
  T-3: a spend that releases less than the fee is rejected.
- **Leaves are not stored on chain** (NEAR stored them, paid by the contract). They are emitted as events; the
  indexer serves them; the client verifies the root. This is the standard Solana pattern and keeps per-action rent to
  the two nullifier PDAs.
- **v1 transactions for `transact`** (4,096 B, section 3.4), built and signed only by the relayer; v0 + one ALT as
  the fallback (measured 1,013 B, section 2). **Binary memos** of ≤ 80 bytes anyway (12-byte IV + payload + 16-byte
  tag; payload = kind u8, asset u64, sub u8, amount u64, blinding 31 B), so both formats fit with room for the
  compliance fields of section 5. Same AES-GCM key derivation as today.
- **Relayer is the only signer and fee payer of `transact`**; the user never signs a private action. Deposits are
  signed by the user (public by design); fees for them can be sponsored through the Solana Foundation's Kora
  paymaster, which "co-signs the transaction as the fee payer" and takes payment in SPL tokens
  (https://solana.com/docs/tools/kora, seen 2026-12-02; `@solana/kora` 0.3.0 on npm, 2026-11-25).
- **USDC only for v1** (classic SPL Token mint; Token-2022 support through the token interface later). SOL and the
  retired mock tokens are dropped.
- **Scope cut for six days**: FPMM markets (create, buy, sell, add/withdraw LP, redeem, refund), deposit, withdraw,
  resolution by bonded proposal + dispute window + committee multisig (the AI resolver proposes; this also answers
  audit K-2 by making the final say a multisig, not a bond race). Turbo rounds only if time remains (Pyth pull
  oracle). Parlays are dropped (audit K-1).

### 6.2 Component by component

| Component | Reuse as is | Rewrite / new | Effort (focused h) | Verdict |
|---|---|---|---|---|
| Circuit `spend.circom` | All of it; wasm and zkey for devnet | Fixture generator for the new `ext` encoding; multi-party phase-2 for mainnet | 3 + 4 (ceremony) | Green |
| Groth16 verify | — (NEAR host fns) | `groth16-solana` 0.3.1 + generated vk; proof conversion (negate A, swap G2) in relayer/client | 3 (done in spike) | Green |
| Poseidon / tree | Algorithm of `tree.rs` (proven equal) | Zero-copy account, `sol_poseidon`, root ring, rollover | 8 | Green |
| Nullifiers | Semantics | PDA per nullifier, fee floor | 3 | Green |
| Pool: deposit / withdraw / transact skeleton | Flow of `lib.rs` | Anchor accounts, vault PDA, SPL CPI, events, pause, caps | 12 | Green |
| AMM `math.rs` | ~95% verbatim (replace `require!` with errors) | — | 3 | Green |
| Markets `markets.rs` (1,352 lines) | State machine logic, fee rules, collateral ledger | Storage as PDAs, metadata off-chain with on-chain hash, simplified resolution | 22 | Yellow (volume) |
| Resolution | Rules doc, AI resolver logic | Proposal/bond/dispute/committee on Solana; Squads as committee | 10 | Yellow |
| Turbo (Pyth) | Round logic | Pyth pull-oracle reads | 12 (stretch) | Yellow, optional |
| Parlays, NEAR governance, 1Click, NEP-366 | — | Dropped (Squads replaces governance; Kora replaces NEP-366) | 0 | — |
| Program tests | Behaviour test cases as a spec | Mollusk/LiteSVM Rust tests + TS e2e on localnet | 14 | Green |
| Browser prover | `prover.worker.ts`, `prove.ts`, snarkjs 0.7.x, zk files | Input builder for new `ext`; proof/inputs to big-endian bytes | 4 | Green |
| Note keys | `notes/keys.ts` logic (seed = sha256(signature)) | Solana `signMessage` adapter; domain-bound message (audit T-5) | 3 | Yellow (wallet determinism, 6.5) |
| Memos | AES-GCM + HKDF | Binary packing ≤ 80 B | 2 | Green |
| Relayer | `relay-guards.ts` (rate limit, local verify), queue design | Solana submission: v1 (v0 + ALT fallback), simulate, priority fee, confirm, fee floor, balance alarms | 12 | Green |
| Indexer | — (NEAR used contract views) | Event decoder, backfill, `/leaves`, `/markets`; client root check | 10 | Yellow (new) |
| Frontend data layer (`lib/near`, 6,355 lines incl. tests) | Pages and components (38.6k lines of `.tsx`), AMM math `lib/amm.ts`, note store logic | Wallet adapter, chain reads (Anchor IDL accounts + indexer), executor, deposit/withdraw | 30 | Yellow (volume) |
| AI resolver / closer backend | Model call, TEE receipt checks, source reader | Solana writes (propose, close_trading) | 8 | Green |
| Compliance tier A (section 5) | — | Screening attestation, caps, screened exits, deposit pause, viewing-key export | 15 | Green |
| Rings exit rail (4.4, stretch) | — | SPP deposit of proceeds into the recipient's Default-Ring balance | 10 (stretch) | Yellow (alpha SDK) |
| Devnet deploy, ALT, monitoring | — | Scripts, Squads setup | 6 | Green |
| QA, demo, docs, video | Existing docs as templates | Solana versions | 16 | Green |
| **Total core** | | | **≈ 175 h** (+12 h turbo, +16–20 h compliance tier B, +10 h Rings exit rail) | |

At about 10 focused hours per engineer per day, four engineers over five working days give about 200 hours: the core
fits with a thin margin; one engineer alone cannot do it. Suggested split: (A) program, (B) frontend, (C) relayer +
indexer + backend, (D) circuit/ceremony, compliance, tests, demo.

### 6.3 Day plan (2–8 December, UTC; submission 8 Dec 21:00)

| Day | Program (A) | Frontend (B) | Relayer/indexer (C) | Circuit, compliance, QA (D) |
|---|---|---|---|---|
| 2 Dec | Spikes 6.6 steps 2–3; Anchor skeleton; tree account | Wallet adapter; signMessage determinism spike | v1 and v0 + ALT tx spike | Fixture generator for new `ext`; ceremony plan |
| 3 Dec | deposit, transact(withdraw), nullifier PDAs, events | Note keys, binary memos, deposit/withdraw UI | Relayer v1 (verify, simulate, send); indexer v1 | Mollusk tests for pool; screening attestation design |
| 4 Dec | Markets: create, buy, sell, LP, redeem, refund | Trade flows on devnet | Fee floor, rate limits, balance alarms | Caps + attestation in program; viewing-key export |
| 5 Dec | Resolution (propose/dispute/committee); pause; caps | Resolve tab, portfolio | AI resolver on Solana | e2e TS tests on localnet; 3–5 party phase-2 ceremony |
| 6 Dec | Hardening, CU/tx-size budget per action, audit pass | Polish, error states | Load test (concurrent spends); stretch: Rings exit rail (4.4) | Internal review against NEAR audit findings |
| 7 Dec | Devnet redeploy with ceremony key; freeze | Freeze | Freeze; runbook | Demo script, video, README "what is new" |
| 8 Dec | Buffer | Buffer | Buffer | Submit before 21:00 UTC |

### 6.4 How the NEAR audit findings change on Solana

| NEAR finding | On Solana |
|---|---|
| T-3 state paid by the contract | Leaves move to events; per-action rent is two nullifier PDAs, charged to the user through the fee floor |
| T-3 two zero-value inputs accepted | Still accepted by the circuit; harmless once every spend must pay the fee floor out of `out_amount` |
| T-3 524,288-operation ceiling | Tree rollover (6.1) |
| T-4 relayer drain | Proof verified locally before simulate/send; fee on every action; per-IP and global limits kept |
| T-5 key in plain storage | Same code; add domain-bound key message and in-memory key by default |
| S-3 32-root window | Root ring 128 (4 KB in the tree account) |
| S-4 client tree drift | Client always re-syncs from the indexer and checks the on-chain root |
| S-7 deposit-then-bet timing link | Unchanged by the chain; product fix: deposit first, nudge to wait, show anonymity-set size |
| K-2 cheap resolution capture | Committee multisig has the final word; bonds only order the queue |

### 6.5 Top technical risks and the spike that retires each

| # | Risk | Spike | Time | Status |
|---|---|---|---|---|
| 1 | Existing proofs do not verify on Solana / Poseidon differs from circomlib | Section 2 | done | **Retired** on host and SBF (Mollusk); confirm on a real validator in 6.6 step 2 |
| 2 | `transact` does not fit in one transaction | Send one v1 transaction (4,096 B) from the relayer on devnet with `@solana/kit` 8.6, and one v0 + ALT transaction, both carrying a real proof; check RPC, explorer and indexer handle v1 | 2 h | Mostly retired: v1 is active on mainnet (verified over RPC); v0 + ALT measured at 1,013 B (section 2); Privacy Cash ships 1,098–1,157 B v0 on mainnet. Residual: v1 support in RPC providers, explorers, Jito (UNVERIFIED) |
| 3 | Mainnet soundness of the proving key (single testnet contribution) | Run a 3–5 party phase-2 (`snarkjs zkey contribute` × n + `beacon`), publish the transcript, regenerate vk with `SetupKind::Production` and the zkey hash that `groth16-solana` embeds | 4 h | Open; devnet demo can use the existing key |
| 4 | Wallet `signMessage` not deterministic or not supported (Ledger, some mobile wallets) so the note key changes | Sign the key message twice in Solflare, Phantom, Backpack (extension + mobile) and a Ledger-backed account; compare | 1 h | Open (UNVERIFIED either way) |
| 5 | Write-lock contention and stale roots: every `transact` writes the one tree account | Localnet load test: 50 concurrent spends against one tree; count root-not-found and lock retries. Budget: 24M CU per writable account per block (`solana-cost-model` 4.4.2 `MAX_WRITABLE_ACCOUNT_UNITS`), ~100 spends per block at ~250k CU; Helius' docs cite 12M, so plan with ~48 (4.4) | 2 h | Low risk on paper |
| 6 | Relayer economics: 0.0013 SOL rent for two nullifier PDAs + base and priority fee per action | Measure lamports per action on devnet; set the fee floor in USDC from a SOL price feed | 1 h | Open; cost known (3.6) |
| 7 | Indexer misses events (log truncation, RPC gaps) | `emit_cpi!` events + backfill by `getSignaturesForAddress`; client root check | 2 h | Open |
| 8 | "Mixer" perception by judges / regulators | Ship compliance tier A on day 2–3, with a one-page explanation (section 5) | — | Open |
| 9 | Anchor + `groth16-solana` dependency conflicts | Section 2: Anchor 1.2.2 + `groth16-solana` 0.3.1 + `solana-poseidon` 5.0.1 build for SBF with platform-tools v1.52 | done | **Retired** |

### 6.6 The exact first spike

Goal: a proof produced by the existing circuit verifies inside a Solana program, and Solana's Poseidon equals
circomlib's. Steps 1 is done (section 2); steps 2–3 need a validator.

1. **Host + SBF parity (done, 2026-12-02).** `native/tests/spike.rs`: Poseidon(1,2), Poseidon(5) commitment,
   depth-20 roots R1–R4, Groth16 verify of W1/DD/M and rejection of `M_bad_proof`. `program/` (pinocchio) and
   `anchor-prog/` (Anchor 1.2.2) built with `cargo-build-sbf` 3.1.14; `harness/tests/cu.rs` and `anchor_cu.rs` run
   them in Mollusk: 113,126 / 115,289 CU.
2. **Real validator (not run here: the brief forbids deployments).**
   ```sh
   solana-test-validator --reset \
     --bpf-program 2H9cRvBzbNKyAWx7kQ9zjYptjYWCL8zsjR4Z4wkra6D6 /tmp/claude-1000/solana-zk-spike/deploy/veiled_spike_program.so
   # client: send instruction data 0x00 || A' || B' || C || 9 inputs (845 bytes) for W1 with
   #   SetComputeUnitLimit(200_000); expect success and "consumed ~113k"; resend M_bad_proof, expect custom error 0x1.
   # repeat op 0x02 with the fixture ext_data and two leaves; expect ~133k CU.
   ```
   Then the same against devnet (`solana program deploy`), which checks the live feature set rather than
   Mollusk's all-enabled one.
3. **Browser round trip.** In the existing frontend, generate a fresh proof with `prover.worker.ts` for a deposit
   made on localnet, convert it (negate A, swap G2 limbs, big-endian), send it through a 30-line relayer stub as a v1
   transaction (and once as v0 + ALT), and read the new root back from the tree account. This retires risks 2 and 5 for real
   rather than on paper.

## Sources

All URLs below were seen on 2026-12-02 unless the inline citation gives another date; inline citations carry the
page date where the page has one.

**Solana runtime and tooling.**

- Agave feature set: https://github.com/anza-xyz/agave/blob/master/feature-set/src/lib.rs
- SIMDs: https://github.com/solana-foundation/solana-improvement-documents
- Poseidon syscall: https://github.com/anza-xyz/solana-sdk/blob/HEAD/poseidon/src/lib.rs
- circomlibjs Poseidon tests: https://github.com/iden3/circomlibjs/blob/main/test/poseidon.js
- groth16-solana: https://github.com/Lightprotocol/groth16-solana
- Light zk-id example: https://github.com/Lightprotocol/program-examples/tree/main/zk/zk-id
- Account compression: https://github.com/solana-program/account-compression
- Nullifier PDAs: https://www.zkcompression.com/compressed-pdas/guides/how-to-create-nullifier-pdas
- Transaction v1: https://docs.chainstack.com/docs/solana-transaction-v1
- Kora: https://solana.com/docs/tools/kora
- Token-2022 releases: https://github.com/solana-program/token-2022/releases
- Code4rena Solana Foundation report: https://code4rena.com/reports/2025-08-solana-foundation
- June 2025 post-mortem: https://github.com/solana-foundation/solana-com/blob/main/apps/media/content/posts/post-mortem-june-25-2025.mdx
- RPC reads (rent, feature accounts, `getBlockTime`, `getProgramAccounts`, `solana program dump`): api.mainnet-beta.solana.com and api.devnet.solana.com, run on 2026-12-02.

**Prior art and alternatives.**

- Privacy Cash: https://github.com/Privacy-Cash/privacy-cash
- Arcium mainnet alpha: https://arcium.substack.com/p/arcium-mainnet-alpha-is-live
- Arcium MPC protocols: https://docs.arcium.com/multi-party-execution-environments-mxes/mpc-protocols
- Arcium encryption: https://docs.arcium.com/developers/encryption
- The Block: https://www.theblock.co/post/387564
- The Block: https://www.theblock.co/post/394892
- Inco: https://docs.inco.org/svm/introduction.md
- MagicBlock TEE: https://docs.magicblock.gg/pages/tools/tee/introduction.md

**Helius Privacy Rings.**

- Blog announcement: https://www.helius.dev/blog/solana-privacy-rings
- Docs index: https://www.helius.dev/docs/privacy/llms.txt
- Concepts:
  - overview: https://www.helius.dev/docs/privacy/concepts/overview.md
  - architecture: https://www.helius.dev/docs/privacy/concepts/architecture.md
  - UTXO model: https://www.helius.dev/docs/privacy/concepts/utxo.md
  - encryption: https://www.helius.dev/docs/privacy/concepts/encryption.md
- Integration and reference:
  - Custom Rings: https://www.helius.dev/docs/privacy/integration/custom-ring.md
  - addresses: https://www.helius.dev/docs/privacy/addresses.md
  - endpoints: https://www.helius.dev/docs/privacy/endpoints.md
  - SDK: https://www.helius.dev/docs/privacy/sdk.md
- Source code:
  - https://github.com/helius-labs/privacy-rings (programs, `docs/ring-policy.md`, `audits/`)
  - https://github.com/helius-labs/zolana-examples (swap and escrow programs, `swap/BENCHMARK.md`)
- Packages:
  - https://registry.npmjs.org/@heliuslabs/spr
  - https://registry.npmjs.org/@heliuslabs/zolana
  - https://crates.io/crates/spr-client
  - https://crates.io/crates/zolana-client
- Solana Foundation announcement: https://solana.com/news/solana-privacy-rings-bring-programmable-privacy-onchain
- Solflare Private Mode coverage: https://solanacompass.com/news/solflare-launches-private-mode-with-helius-hiding-wallet-balances-and-payment-amounts

**Compliance.**

- Range, privacy-protocol screening: https://docs.range.org/risk-api/guides/privacy-protocol-screening
- Range, on-chain risk verifier: https://docs.range.org/risk-api/guides/onchain-risk-verifier
- Range, Solana Privacy Hack sponsorship: https://www.range.org/blog/sponsoring-the-solana-privacy-hack
- Privacy Pools core: https://github.com/0xbow-io/privacy-pools-core
- Privacy Pools docs: https://docs.privacypools.com/llms-full.txt
- Railgun Private Proofs of Innocence: https://docs.railgun.org/wiki/assurance/private-proofs-of-innocence
- Privacy Cash deposit pause: https://crypto.news/privacy-cash-pauses-deposits-binance-hack
- Switchboard shutdown: https://solanacompass.com/news/switchboard-oracle-protocol-shuts-down-giving-solana-defi-six-days-to-migrate
- Privacy Pools paper: Buterin et al., *Blockchain: Research and Applications*, DOI 10.1016/j.bcra.2023.100176.

**Repository files read, not modified.**

- `near/circuits/spend.circom`
- `near/circuits/lib/notes.mjs`
- `near/contract/contracts/veiled/src/*.rs`
- `near/contract/integration-tests/fixtures/pool.json`
- `frontend/src/lib/near/notes/*.ts`
- `backend/src/near-relayer.ts`
- `docs/near/DESIGN.md`
- `docs/near/RESOLUTION.md`
- `docs/SECURITY-AUDIT-NEAR-2026-11.md`
- `docs/solana/RULES_2026-12-02.md`
