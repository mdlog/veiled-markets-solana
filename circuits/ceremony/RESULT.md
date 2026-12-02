# spend_v2 phase-2 ceremony: result (2 December 2026)

The proving and verifying keys in `circuits/build/` come from this ceremony. `verification_key.json` carries
`"veiled_setup": "ceremony"` and `vk.rs` carries `SETUP_LEVEL = "ceremony"`. The full transcript is
[`transcript.json`](transcript.json); each contributor's attestation is in [`attestations/`](attestations/).

| Step | Who / what | When (UTC) | Hash |
|---|---|---|---|
| Initial key | coordinator, from `spend_v2.r1cs` + PSE `ppot_0080_15.ptau` | 09:47 | zkey `1861377c…` |
| Contribution 1 | "veiled-markets": the project owner, on the project owner's desktop | 09:52:17 | contribution `23fc8d56…` |
| Contribution 2 | "veiled-markets (Google Cloud Shell)": the project owner's Google Cloud Shell VM | 09:57:55 | contribution `0a678176…` |
| Beacon announced | Solana **mainnet** slot 476536521 (9,298 slots ahead of the finalized slot 476527223) | 10:00:50 | |
| Contribution 3 | "veiled-markets (Google Cloud Shell, last)": same VM, after the announcement | 10:05:51 | contribution `a2315fce…` |
| Beacon applied | blockhash of slot 476536521, `HW65NUXPAWvAo2hEYFuTPXfnMrrJECoN9aEHRkUceLBL`, 2^10 iterations | 10:34 | beacon `b02547e4…` |
| Final key | `spend_v2_final.zkey` | 10:35 | sha256 `67002d77…` |

`node ceremony/ceremony.mjs verify` passed on the whole transcript. It checks:
- the r1cs and ptau hashes;
- the sha256 chain from each zkey to the previous one;
- each contribution hash;
- the announcement lead and the order: the announcement came before the last contribution, and the beacon block
  was produced after it;
- `snarkjs zkey verify`.

Anyone can re-run it (see [README](README.md#verifying-anyone)).

## What this does and does not give

- **Contributors.** All three contributions come from **one party**, the project owner. They ran on two machines:
  a desktop and a Google Cloud Shell VM. In contributions 2 and 3 the entropy came from the VM's `/dev/urandom`,
  was never displayed, and was not stored.
- **Who can forge.** The key is secure unless whoever controls the project owner's desktop **and** that Cloud
  Shell VM kept the randomness. That is stronger than the single-contributor development key it replaced. It is
  **not** a multi-party ceremony with independent contributors.
- **Beacon.** It is a future Solana mainnet blockhash, fixed in advance, so nobody chose the final randomness.
- **Before mainnet:** run the ceremony again with at least three independent contributors, using `make-kit.sh`.

## Deployed

- The devnet program `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i` was upgraded to the ceremony verifying key in
  slot 528642576 (signature `5WBdttDwKcbNYYLM3xjHEt7D1qwJ2EbaJ1J7x8GDzzveHpSQ8k2X2XU3x1Sp81WSpy2ExSLn3XieTgQ5DYVGESrv`).
- The devnet smoke test then passed with proofs from the new key (see `docs/solana/DEVNET.md`).
