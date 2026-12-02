# Spike: verify + nullify + pm-AMM CPI + insert in one instruction (2 Dec 2026)

Question: can one Veiled instruction, inside one transaction, (1) verify a Groth16 proof from the unchanged
`spend.circom`, (2) record two nullifiers and insert the new note pair into the depth-20 Poseidon tree, and (3) CPI
into pm-AMM `swap` from a pool-owned PDA, with the outcome tokens landing in a pool-owned token account? And do the
same for selling and for `claim_winnings` after resolution?

**Answer: yes, for every action. No split is needed.** Measured locally in Mollusk against the real pm-AMM binary
dumped from devnet (identical to mainnet's), the devnet SPL Token (p-token) and Metaplex binaries. Nothing was
deployed and no transaction was sent to any cluster.

| | Result |
|---|---|
| Typical private BUY (verify + 2 nullifier PDAs + CPI swap USDC->YES + insert) | **636,941 CU**, of which pm-AMM 473,918 |
| Worst private BUY found (99% market, pm-AMM accrual in its tail branch) | **913,714 CU**, of which pm-AMM 750,691 (cap 1,400,000; 486k headroom) |
| Veiled's own share of any action | 157k–167k CU (approx.: Groth16 ~115k; accounts, 2 nullifier PDAs, root and hash checks ~20k; insert + commitment + fee transfer ~22k; CPI glue ~5k) |
| Accounts | 21 in the instruction, 23 keys in the transaction |
| Transaction size | **979 B** as v0 with one ALT (limit 1,232); **1,465 B** as v1 (limit 4,096); 1,501–1,503 B as legacy/v0 without ALT (does not fit) |
| v1 transactions live? | Yes, verified by RPC: feature `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL` activated at slot 447,120,000 on mainnet (cluster 4.4.2) and 492,480,000 on devnet |

## What was built

- `program/`: Anchor 1.2.2 program `veiled_pmamm_spike` (ID `Bieir5AX…LZH6i`, throwaway, never deployed).
  CPIs go through `declare_program!(pm_amm)` with the IDL from `@pm-amm/sdk` 0.2.0 (`program/idls/pm_amm.json`,
  identical to GitHub `sparkfun-labs/pm-amm` main `d5b407b` for the five instructions used). The IDL matched the
  devnet binary; no remaining accounts or hand-built instructions were needed for pm-AMM.
  - `initialize`: config, zero-copy tree (depth 20, `filled[20]`, `zeros[21]`, ring of 128 roots), pool USDC token
    account at PDA `["usdc"]` owned by the data-less authority PDA `["authority"]`.
  - `register_market`: checks the pm-AMM market (owner, discriminator, collateral = pool USDC mint), creates a
    `MarketRecord` `["mkt", market]` and the pool's YES and NO token accounts `["pos", market, 1|2]` (owner = authority).
  - `deposit`: public USDC deposit, mints a balance note `(1, USDC=1, 0, amount, ownerBlind)`, inserts `(note, 0)`.
  - `transact(nf1, nf2, args)`: one instruction for BUY / SELL / REDEEM. Checks pause, fee floor, root in ring,
    `nf1 != nf2`; Anchor `init`s the PDAs `["nf", nf]` (a reused nullifier fails at creation); recomputes
    `extDataHash`; rebuilds the 9 public inputs (kind/asset/sub come from the action and the market record, so the
    proof is bound to them); Groth16 verify; then
    - BUY: CPI `swap(UsdcToYes|UsdcToNo, out_amount - fee, min_output)` signed by the authority PDA; minted note =
      `(2, market_id, side, Δ pool YES)`; relayer fee paid from the pool USDC account.
    - SELL: CPI `swap(YesToUsdc|NoToUsdc, out_amount, min_output)`; minted note = `(1, USDC, 0, Δ pool USDC - fee)`.
    - REDEEM: if the market is not yet settled, CPI `claim_winnings` for the pool's whole position first; then the
      winning-side note becomes a USDC note 1:1 minus fee.
    - inserts `(change, minted)` and emits `Leaves` (index, both commitments, minted amount, new root, memos).
  - `settle`: permissionless CPI `claim_winnings` for the pool's whole YES+NO position after resolution.
- `prover/prove.mjs`: proves a spend with the **unchanged** circuit (`frontend/public/zk/spend.wasm` +
  `spend_final.zkey`, sha256 `b737dc73…`) against the live tree, with an `extDataHash` supplied by the harness. So the
  proofs in this spike are fresh and do bind the Solana action (not the NEAR `fixtures/pool.json` ones).
- `harness/`: Mollusk 0.14.0 (Agave 4.1.2 runtime). `tests/flow.rs` creates a USDC-like mint, a pm-AMM market by an
  external creator (with the Metaplex CPI), 1,000 USDC of liquidity, then runs deposit -> BUY -> SELL -> resolve ->
  SETTLE + REDEEM and REDEEM-with-inline-claim, re-proving each step against the on-chain root, checks the on-chain
  root equals the host-computed one after every insert, checks `pool USDC == unspent USDC notes` at the end, runs
  negative cases, a pm-AMM CU scan, and serializes every transaction as legacy, v0 (0/1/2 ALTs) and v1.

## Results

CU from Mollusk (all features enabled; per-transaction cap 1,400,000). Sizes include one signature (the relayer)
and, for legacy/v0, `SetComputeUnitLimit` + `SetComputeUnitPrice`; v1 carries those in its config. "over" = above
the limit (1,232 B legacy/v0; 4,096 B v1).

| Action (one instruction) | CU total | pm-AMM CPI | Veiled | ix accounts | tx keys | legacy | v0, no ALT | v0, 1 ALT | v0, 2 ALTs | v1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BUY 20 USDC note -> YES, 10 min after last trade | 636,941 | 473,918 | 163,023 | 21 | 23 | 1,501 over | 1,503 over | **979** | 1,013 | 1,465 |
| SELL half the YES note -> USDC, 10 min later | 585,489 | 419,470 | 166,019 | 21 | 23 | 1,501 over | 1,503 over | **979** | 1,013 | 1,465 |
| SETTLE (no proof): CPI `claim_winnings` | 31,084 | 19,818 | 11,266 | 13 | 16 | 658 | 660 | 291 | 325 | 623 |
| REDEEM, pool already settled (no CPI) | 157,561 | 0 | 157,561 | 21 | 23 | 1,501 over | 1,503 over | **979** | 1,013 | 1,465 |
| REDEEM with inline CPI `claim_winnings` | 182,144 | 19,818 | 162,326 | 21 | 23 | 1,501 over | 1,503 over | **979** | 1,013 | 1,465 |
| Worst BUY found (market at 99%, 1 min after last touch) | 913,714 | 750,691 | 163,023 | 21 | 23 | same | same | 979 | 1,013 | 1,465 |
| Worst SELL found (same market) | 824,679 | 657,160 | 167,519 | 21 | 23 | same | same | 979 | 1,013 | 1,465 |

Instruction data is 618 B: discriminator 8, nullifiers 64, proof 256, root 32, change 32, out_amount 8, action 1,
side 1, min_output 8, fee 8, new_owner_blind 32, two length-prefixed 80-byte memos. REDEEM reuses the swap account
layout here; a dedicated redeem instruction would drop ~7 accounts.

Other steps: `initialize` 43,412; `register_market` 25,359; `deposit` 25,387; pm-AMM `initialize_market` 125,745;
`deposit_liquidity` 442k–461k (varies run to run with the random keys, likely the PDA bump search); `resolve_market` 8,839.

### Where pm-AMM's CU goes (the dominant cost)

`swap` first runs `accrue_first`. If the market was last touched in an earlier second, accrual recomputes reserves
through fixed-point Φ⁻¹ (Acklam + 2 Newton steps, with `ln`/`sqrt` in the tails); in the same second it is a no-op.
Buys also run a fixed 6+3 root search (6+14 in the tails). Size barely matters (buy 1 USDC vs 900 USDC: ±2k CU).
Direct swaps by a plain wallet, same binary (`pmamm_swap_cu_worst_case`):

| Market price at creation | buy, same second | buy, +1 min | buy, +12 h | sell, same second | sell, +1 min |
|---|---:|---:|---:|---:|---:|
| 50% | 191k | 508k | 500k | 97k | 460k |
| 25% / 75% | 192k | 651k | 642k | 98k | 531k / 558k |
| 10% / 90% | 191k | 669k | 661k | 97k | 573k / 576k |
| 1% / 99% | 192k | **750k** | 741k | 98k | 572k / 655k |

The CPI adds nothing inside pm-AMM (473,918 CU via Veiled vs 473,954 for the same direct buy); Veiled's overhead is
its own ~163k. The SDK's `CU.HEAVY = 1,400,000` was not reached by any swap in the scan.

### Safety properties exercised (negative tests)

- Slippage: a valid proof binding `minOutput = 1,000 USDC` makes pm-AMM fail with `SlippageExceeded`; the whole
  transaction reverts and **the nullifier PDAs do not persist** (notes stay spendable). It burned 605,256 CU first,
  so the relayer must simulate before sending.
- Relayer raises the fee without a new proof: `extDataHash` differs, Groth16 fails (`Custom(6000)`), 135,665 CU.
- Replay of a successful BUY: fails at nullifier PDA creation (`Custom(0)`, account in use), 13,470 CU.
- After SETTLE, pm-AMM has closed the pool's YES/NO accounts; REDEEM still works; pool USDC equals the sum of unspent
  USDC notes (108,927,910 = 108,927,910 micro-USDC).

## One transaction or two?

One. The largest action measured needs 913,714 CU (65% of the cap) and every action fits a v0 transaction with one
address lookup table at 979 B, or a v1 transaction at 1,465 B with no ALT. Set the CU limit from simulation
(about 1,000,000 for swaps covers every case seen).

If a future pm-AMM upgrade made one transaction impossible, the split would be tx 1 = verify + nullify + store an
`Intent` PDA (market, side, amount, minOutput, deadline, newOwnerBlind), tx 2 = execute the swap + insert. What that
costs in safety:

- **Atomicity is lost.** Notes are burned in tx 1; if tx 2 fails (slippage, market expired or resolved, pm-AMM
  paused or upgraded) the money is in limbo. Needs a `refund_intent` path after a deadline that re-mints the note,
  which is new code with its own bugs.
- **The order is public before it executes.** Market, side, size and minOutput sit on chain between the two
  transactions, so searchers can sandwich it up to minOutput, and the tx1/tx2 timing becomes a correlation signal.
- **Relayer discretion.** The relayer can delay or never send tx 2 (griefing, or picking a moment). Needs a deadline
  and a permissionless executor.
- **Cost and capacity.** Two fees, a temporary Intent PDA (~0.0014 SOL, refundable), double latency, and the change and
  minted notes are inserted separately: twice the Poseidon work and twice the tree capacity per trade.
- A Jito bundle could make the pair atomic again, but that is an off-protocol dependency.

A cheaper lever exists if CU ever gets tight: pm-AMM accrual is skipped when the market was already touched in the
same second, so a public `accrue` transaction placed just before the private one (e.g. in a bundle) moves
290k–560k CU out of the private transaction. Not needed today.

## Gotchas for the real implementation

1. **PDA signer.** One data-less PDA (`["authority", bump]`, system-owned) must sign every pm-AMM call *and* own the
   pool's USDC, YES and NO token accounts: pm-AMM requires `user_collateral.owner == user_yes.owner ==
   user_no.owner == signer`. pm-AMM marks `signer` as `mut` in `swap` and `claim_winnings`, so the authority is
   write-locked in every private trade (alongside the tree and pool USDC), and it receives the rent of the token
   accounts `claim_winnings` closes.
2. **Both outcome accounts must exist** for every swap direction (else `AccountNotInitialized 3012`). Create the
   pool's YES and NO accounts when a market is registered (2 × 1,488,440 lamports on mainnet today).
3. **`claim_winnings` is pool-wide.** It burns *all* YES and NO the signer holds in that market, pays the winning
   balance 1:1, and **closes both token accounts**. With pooled custody that means one settlement per market (done
   here by `settle`, or lazily by the first REDEEM), after which per-note redemption is internal accounting with no
   CPI. Losing-side notes are worth 0. Guard the "pool holds nothing" case: pm-AMM fails with `InsufficientBalance`.
4. **creatorAuthority / `creator_usdc`.** pm-AMM requires it unless `signer == market.authority`, and checks
   `creator_usdc.owner == market.authority` and its mint. For third-party markets the relayer must pass the
   creator's USDC token account; if the creator has none the swap cannot run until someone creates it (rent
   ~0.0015 SOL). For markets Veiled creates with the authority PDA as `market.authority`: pass `None` (Anchor optional
   sentinel = the pm-AMM program ID; `creator_usdc = pool USDC` would be a duplicate mutable account), the creator
   half of the fee then stays in pool USDC as surplus (track it so it is not mistaken for note backing), and
   `resolve_market` needs a Veiled instruction that CPIs it under multisig control.
5. **`dao_usdc`**: any token account with owner `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph` and the collateral
   mint. The DAO's ATAs exist on devnet for mUSDC (`8b3zL2mX…m7Dp`) and on mainnet for USDC (`HdLPMNJ9…5QN6`)
   (checked read-only).
6. **The minted amount is only known after the CPI.** The program measures the pool account's balance delta and
   computes the minted commitment on chain from `newOwnerBlind`; the user cannot pre-encrypt the amount in the memo,
   so it is emitted in the event (it is public anyway: the swap is public). Only `minOutput` can be bound in advance.
7. **Nullifier PDA bumps.** Keep Anchor's canonical bump search (`init` + `seeds` + `bump` with no value). Accepting a
   caller-supplied bump would allow a second, non-canonical PDA for the same nullifier = double spend. The search costs
   ~1.5k CU per extra iteration, so CU varies slightly per nullifier.
8. **Remaining accounts**: none. `declare_program!` builds `swap` (12 accounts incl. optional `creator_usdc`) and
   `claim_winnings` (10). CPI depth is 3 (Veiled -> pm-AMM -> Token).
9. **ALT contents.** Static (must stay inline): relayer (signer), the two nullifier PDAs (new every time), the Veiled
   program ID, ComputeBudget. Global ALT: config, tree, authority PDA, pool USDC, relayer fee account, pm-AMM
   program, USDC mint, `dao_usdc`, Token, System (10). Per market, appended at `register_market`: market record, pool
   YES, pool NO, market, YES mint, NO mint, market vault, `creator_usdc` (8). One combined ALT gives 979 B; two ALTs
   1,013 B. 256 addresses per ALT = ~30 markets per table; new entries are usable one slot after extension. SIMD-0741
   (remove v0) is in review, so treat v1 as the primary format and v0 + ALT as the fallback.
10. **Local validator vs clusters.** Devnet and mainnet run p-token at `Tokenkeg…` (transfer ~76–131 CU). The genesis
    SPL Token in `solana-test-validator` is the old one (several thousand CU per call); load the dumped p-token with
    `--bpf-program` to get realistic numbers. pm-AMM's devnet and mainnet ELFs are identical (sha256 of the trimmed ELF
    `dab7aee15bab8578…`).
11. **Failure costs the relayer.** A reverted swap still burns ~600k CU of fee budget: simulate, then send.
12. **Throughput.** Tree, authority and pool USDC are written by every private action, so they serialize. With a
    per-account write budget of 12M–24M CU per block and ~0.65M–1M CU per private trade, expect roughly 12–37 private
    trades per block. Fine for v1; sharding would need per-shard authorities too (point 1).
13. **Expiry.** pm-AMM rejects swaps once `now >= end_ts` (`MarketExpired`); the relayer must check before sending.

## What the production `extDataHash` must bind

The spike already binds (program and harness compute the same preimage, top 3 bits cleared):

```
sha256("veiled-pmamm-v1" || veiled_program_id || action u8 || side u8 || market pubkey
       || min_output u64 LE || fee u64 LE || fee recipient token account
       || new_owner_blind (32) || u16 len || new_memo || u16 len || change_memo)
```

Bound through the public inputs instead (the program rebuilds them, the circuit already has them): the spent note's
kind/asset/sub (BUY: USDC balance note; SELL/REDEEM: `asset = pm-AMM market_id`, which determines the market PDA,
and `sub = side`), `outAmount`, root, nullifiers, change commitment. Derived, so not needed in ext: `amountIn`
(`outAmount - fee` for buys, `outAmount` for sells), swap direction (action + side), `dao_usdc`/`creator_usdc` and the
mints (pm-AMM and the market record check them).

Add for production:
- `valid_until` (unix time or slot), checked against `Clock`: limits how long a relayer can hold a proven order.
- An encoding version byte, and a cluster tag (devnet and mainnet share pm-AMM's program ID, and may share ours).
- For withdrawals: the recipient, and the origin-wallet binding (B1), which belongs in the circuit itself.
- The venue program ID if more than one AMM is supported (today the market record pins pm-AMM).

The circuit does not change for any of this: `extDataHash` is opaque to it.

## Reproduce

Solana CLI 3.1.x (`cargo-build-sbf` 3.1.14), Rust 1.95, Node 22. If `/home` is short on space, point
`CARGO_HOME` and `CARGO_TARGET_DIR` at `/tmp`.

```sh
cd spikes/pmamm-cpi
./fetch-programs.sh                                   # read-only dumps: pm-AMM, p-token, Metaplex -> programs/
(cd prover && npm ci --ignore-scripts)                 # snarkjs 0.7.5, circomlibjs 0.1.7
(cd program && cargo-build-sbf --sbf-out-dir ../deploy)
(cd harness && RUST_LOG=error cargo +1.95.0 test --release -- --nocapture --test-threads 1)
```

The harness calls `node prover/prove.mjs` for each spend (~1.6 s each, 7 proofs per run) and reuses
`../solana-zk/native` for proof conversion (negate A, swap G2 limbs, big-endian).

## Caveats and what was not done

- Mollusk enables every feature gate and uses Agave 4.1.2 runtime crates; mainnet runs 4.4.2, devnet 4.5.0-rc.1.
  Not re-run on `solana-test-validator` (local 3.1.14 is older than both clusters) or on devnet.
- Sizes come from `solana-message` 4.6.0 serialization (v1 = message + 64 B per signature); no transaction was
  sent, and RPC/explorer/indexer support for v1 is still unverified.
- pm-AMM is an upgradeable third-party program; every number above can change with an upgrade. Re-run this
  harness against a fresh dump before the demo.
- The proving key still has a single contributor (see `../solana-zk/README.md`).
