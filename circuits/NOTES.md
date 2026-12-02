# spend_v2: notes for the other workstreams

## Contract issues and clarifications (read first)

No encoding in ARCHITECTURE §3, §4 or §6 had to change: the circuit, the fixtures and the SDK implement them
exactly. These points are things the contract leaves implicit. Each one now has a check somewhere.

1. **Two dummy inputs leave pk and origin unconstrained.** If both inputs have amount 0, no Merkle check runs,
   so `sk` and `origin` are free. A prover could then reveal any `originOut`, or mint to any owner field.
   The only statement such a proof can make is `outAmount = 0` (tested: `outAmount = 1` with two dummies cannot be
   proven).
   - **Requirement on the program:** `out_amount > fee` for every action. That forces at least one real input,
     which binds pk and origin through its commitment.
   - B already enforces this (`solana/programs/veiled/src/instructions/transact.rs`, `out_amount > fee`).
   - `wallet.planTransact` applies the same rule.
2. **WITHDRAW still carries a `mintOwnerBlind`.** The circuit always outputs `P(P(pk, mintBlinding), origin)`,
   which is never 0. For WITHDRAW the program must put the caller's `mint_owner_blind` into the public inputs as
   given and then ignore it (nothing is minted). It cannot require it to be zero.
3. **`scanNotes(memoKey, leaves)` takes keys, not just the memo key.**
   - Rebuilding a commitment needs `pk` and `origin`, and the spent status needs `sk`.
   - The SDK signature is `scanNotes(keys, leaves, { spent })` with `keys = { memoKey, pk, origin[, sk] }`.
   - Without `sk` (a viewing key from a disclosure export) notes come back with `status: 'unknown'`.
4. **Deposits may name any pk in `inner`.** A depositor can create a note for someone else's pk, provided they
   give that person the blinding out of band.
   - The note still carries the depositor's origin.
   - Every exit from it, and from any change or minted note derived from it, pays only the depositor's wallet.
   - B1 holds (value never leaves its origin wallet). Treat this as known behaviour, not a transfer channel.
5. **Key recovery depends on deterministic signatures.**
   - `sk` and the memo key come from the wallet's ed25519 signature over KEY_MESSAGE. ed25519 (RFC 8032) is
     deterministic, and Phantom, Solflare and Backpack sign that way.
   - A wallet that randomises signatures (some MPC/threshold wallets) would derive a different key each time, and
     the user's notes would become unrecoverable.
   - The SDK exposes `notes.verifyKeySignature(pubkey, sig)`. **Web should sign twice on first unlock and refuse
     to continue if the two signatures differ.**
6. **Minted-note memos say amount 0** (§3). Change notes of amount 0 also exist, because the program inserts the
   change leaf on every spend. The SDK keeps both kinds of zero-amount note in the scan but never selects them
   for spending.
7. **`tree_id` is not bound by the proof (§12 F-02), and does not need to be.**
   - The program must check `root` against `input_tree`'s root ring. A relayer could name another tree, but that
     only works if the other tree once had the same root.
   - Distinct trees share no root, except the empty root that every new tree starts with. That would need two dummy
     inputs, which the amount rule already excludes (issue 1).
   - Outputs always go to the active tree, whatever `tree_id` says. The ext hash is therefore unchanged.
8. **Blinding reuse (review I-02).** `nullifier = P(sk, commitment)`, so a blinding reused with the same amount
   gives two equal leaves and only one of them can ever be spent. The circuit cannot prevent this; the SDK does:
   - every blinding (deposit, change, minted note, dummy input) and memo IV comes from `crypto.getRandomValues`;
   - no public API takes one (`prepareDeposit`, `planTransact` and `spend.buildSpendInputs` have no blinding
     parameters);
   - `wallet.rebasePlan` reuses a plan's blindings only for the same nullifiers, which the program accepts once.
   - `scripts/prove-cli.mjs` and the fixtures do choose blindings. They are test tools, never wallet code.
9. **The on-chain proof is 128 bytes (§12).**
   - Layout: A negated ‖ B ‖ C, each compressed. This is solana-bn254's `alt_bn128_g{1,2}_compress_be` form, which
     groth16-solana 0.3.1's `decompress_g1/_g2` read: arkworks flags (0x80 = the larger y; Fq2 compares c1, then c0),
     big-endian, with x.c1 ‖ x.c0 for G2.
   - Three independent implementations agree byte for byte: ffjavascript (generator), the SDK's BigInt code, and
     solana-bn254 (`vkgen` test `compression_matches_groth16_solana_both_ways`).
   - The fixtures cover both flag values for G1 and G2. `proof_not_on_curve` checks that decompression fails;
     `bad_proof` decompresses but fails the pairing.
10. **Fixture clock.** Fixture proofs bind `valid_until = 2,000,000,000`. With `valid_until ≤ now + 3600` (§12 I-07),
    tests that submit them must set the cluster clock in `placeholders.submitClockWindow`.

## Build choices

- `circom 2.2.3 --O2` (full linear simplification): **13,777 constraints**, 12 public inputs, 88 private inputs,
  13,826 wires. The default `--O1` gives 29,458 constraints for the same circuit; v1 (`spend.circom`) had 26,871.
  Measured proving time: 0.40–0.69 s per proof in Node on a Ryzen 9 5950X; the first proof includes warm-up.
- Phase 1: PSE Perpetual Powers of Tau `ppot_0080_15.ptau`. Its sha256 `4a8eb5a7…2f3d` is pinned in
  `scripts/ptau.sh` and was re-checked against a fresh download on 2026-12-02. The domain is 2^14; the 2^15 file
  leaves headroom.
- Phase 2 (DEV): one contribution from 64 bytes of OS randomness that are never stored.
  - `verification_key.json` carries `"veiled_setup": "single-contributor"`, and `vk.rs` carries
    `SETUP_LEVEL = "single-contributor"` (§12).
  - The ceremony (`ceremony/`) replaces `build/spend_v2_final.zkey` at the same path with `"ceremony"`.
- `vk.rs` is written by groth16-solana 0.3.1's own generator (`vkgen/`), `SetupKind::Production`, then
  `SETUP_LEVEL` is appended.

## What checks what

| Check | Where | Implementation |
|---|---|---|
| circuit: valid spends, every §4 negative, R1CS tamper of all 12 public signals | `test/spend_v2.test.mjs` (32 tests) | circomlibjs + snarkjs |
| fixtures: 128-byte proofs decompress (groth16-solana) and verify with the program's verifier, compression matches solana-bn254, inputs rebuilt from args, ext §6, deposit commitment, tree, nullifiers | `vkgen/tests/fixtures.rs` (8 tests) | groth16-solana + solana-bn254 + light-poseidon + sha2 |
| SDK against the fixtures (keys, memos, ext, tree, public signals, 128/256-byte proofs, compression), multi-tree scan and selection, planning rules, re-proving, I-02 | `packages/sdk/test` (59 tests) | poseidon-lite + @noble/* + own BN254 compression |
| ceremony: transcript chain, contribution hashes, beacon slot/announcement order, `zkey verify` | `ceremony/ceremony.mjs verify` (dry run in `ceremony/README.md`) | snarkjs + Solana RPC |

Re-run everything after a circuit or setup change:

```sh
cd circuits && npm ci && bash scripts/build.sh && node scripts/gen-fixtures.mjs && npm test
(cd vkgen && cargo test --release)
(cd ../packages/sdk && npm test)
```
