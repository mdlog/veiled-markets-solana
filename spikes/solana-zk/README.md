# Spike: the existing circuit on Solana (2 Dec 2026)

Question: can the Groth16 circuit built for the NEAR version (`near/circuits/spend.circom`, BN254, Poseidon,
Merkle depth 20) be verified unchanged by a Solana program, and does Solana's Poseidon match circomlib's?

Answer: yes. Measured locally in Mollusk (Agave runtime, all features enabled); nothing was deployed.

| Check | Result |
|---|---|
| Poseidon([1,2]) and Poseidon(5) note commitments vs circomlib fixtures | equal (`sol_poseidon` path and `light-poseidon`) |
| Depth-20 Merkle roots vs the JS tree | equal |
| NEAR-circuit proofs (withdraw, deposit-derived, market) through `groth16-solana` 0.3.1 | verify; tampered proof rejected |
| Groth16 verify on SBF (pinocchio / Anchor 1.2.2) | 113,126 CU / 115,289 CU |
| Verify + depth-20 insert + sha256(ext data) | 132,522 CU |
| `transact` transaction size, 256 B proof, 2 x 80 B memos, with ALT | 1,013 B of 1,232 B |

The proving key is `frontend/public/zk/spend_final.zkey` (same sha256 as the fixture used). It has a single
contributor: a multi-party ceremony is required before any mainnet use.

Full analysis: `docs/solana/research/03-feasibility-compliance.md` (section 2).

Reproduce (Solana CLI 3.x, Rust 1.95):

```sh
cd spikes/solana-zk
(cd native && cargo test --release)                                   # parity on host
(cd program && cargo-build-sbf --sbf-out-dir ../deploy)               # pinocchio program
(cd anchor-prog && cargo-build-sbf --sbf-out-dir ../deploy)           # Anchor program
(cd harness && cargo +1.95.0 test --release -- --nocapture)           # CU + tx size
```
