# spend_v2 Phase-2 ceremony

The Groth16 proving key for `spend_v2` needs a circuit-specific setup (phase 2) on top of the PSE Perpetual Powers
of Tau (phase 1). Whoever knows all of the phase-2 randomness could forge proofs: spend notes that don't exist or
exit to any wallet. This ceremony spreads that randomness over several independent people and finishes with a
public value nobody could choose.

**Trust statement.** The final key is secure if at least one contributor generated their randomness honestly and
discarded it, and the beacon (a Solana block hash at a slot announced in advance) was unpredictable at the time of
the last contribution. Phase 1 has the same property across its 80 contributions.

**Status: completed on 2 Dec 2026 as a one-party ceremony; see [RESULT.md](RESULT.md).** Before it, `circuits/build/spend_v2_final.zkey` was the DEV key, with
`SETUP_LEVEL = "single-contributor"`. The program accepts that key on localnet and devnet only, and the UI shows
"single-contributor setup" (ARCHITECTURE §10, §12).

## Roles and timeline

| Step | Who | Command | Measured (dry run, Ryzen 9 5950X) |
|---|---|---|---|
| 1. Initial key from r1cs + ptau | coordinator | `init` | 19.6 s |
| 2. Contributions 1 … n−1 (n ≥ 3) | each contributor, in turn | `contribute` | 0.7–0.8 s each |
| 3. Announce the beacon slot, ≥ 9,000 slots (≈ 1 h) ahead | coordinator, published publicly | `announce` | 0.3 s |
| 4. Last contribution, after the announcement | contributor n | `contribute` | 0.7 s |
| 5. Beacon, once the slot is finalized | coordinator | `beacon` | 0.8 s + wait for the slot |
| 6. Verify | anyone | `verify` | 20.5 s |
| 7. Install the key | coordinator | `finalize --out build` | 20.9 s |

The order in steps 3–5 is what makes the beacon trustworthy:
- The slot is fixed before the last contribution, so the coordinator cannot pick a slot after seeing the
  contributions.
- The beacon block is produced after the last contribution, so no contributor could know the beacon value.

`beacon` and `verify` both enforce this order from the transcript timestamps and the block time.

All commands run from `circuits/`:

```sh
cd circuits && npm ci          # snarkjs 0.7.5, circomlib 2.0.5 (Node 22)
R1CS=<path>/spend_v2.r1cs      # from scripts/build.sh (in $CIRCUITS_CACHE); its sha256 goes in the transcript
PTAU=$(bash scripts/ptau.sh 15)   # downloads + checks the pinned PSE file
```

### Coordinator

```sh
node ceremony/ceremony.mjs init --r1cs $R1CS --ptau $PTAU --dir work
# send work/transcript.json + the latest work/spend_v2_000N.zkey to the next contributor; put back what they return
node ceremony/ceremony.mjs announce --dir work --slot <finalized slot + ≥ 9000> [--rpc <url>]   # publish the slot now
# ... last contribution ...
node ceremony/ceremony.mjs beacon --dir work --slot <announced slot> [--rpc <url>]   # waits until the slot is finalized
node ceremony/ceremony.mjs verify --dir work --r1cs $R1CS --ptau $PTAU
node ceremony/ceremony.mjs finalize --dir work --r1cs $R1CS --ptau $PTAU --out build
node scripts/manifest.mjs $R1CS $PTAU && node scripts/gen-fixtures.mjs
```

Notes on these commands:
- The default RPC is `https://api.devnet.solana.com`. Any RPC works; use a mainnet RPC for the production
  ceremony. `verify` re-fetches the block from the RPC recorded in the transcript, unless you pass `--rpc` or
  `--offline`.
- If the announced slot was skipped (no block), `beacon` uses the first produced block after it and records every
  skipped slot. `verify` checks that each of them really has no block.
- `finalize --out build` refuses to run unless `build/` holds the wasm of the same circuit (it compares the
  circuit hash in `MANIFEST.json`). It then writes `build/spend_v2_final.zkey`, `build/verification_key.json`
  (`"veiled_setup": "ceremony"`) and `build/vk.rs` (`SETUP_LEVEL = "ceremony"`), and copies the transcript to
  `ceremony/transcript.json`.

### Contributor

You need this repository, Node 22, and two files from the coordinator: `transcript.json` and the latest zkey (about
8.7 MB).

```sh
git clone <repo> && cd <repo>/circuits && npm ci
mkdir work && cp ~/Downloads/transcript.json ~/Downloads/spend_v2_000N.zkey work/
node ceremony/ceremony.mjs contribute --dir work --name "<your public name>"
```

- **Entropy.** You are asked to type random text. It is mixed with 64 bytes of OS randomness here, and with another
  64 bytes inside snarkjs, then discarded. It is never written to disk.
- **What to send back.** Return `work/spend_v2_000{N+1}.zkey` and `work/transcript.json` to the coordinator.
- **Attestation.** The tool prints an attestation and saves it as `work/attestation_000{N+1}.txt`. It holds your
  contribution hash. Sign it (for example with your Solana wallet or GPG) and publish it, so anyone can check that
  the hash in the final transcript is yours.
- **Clean up.** Delete `work/` afterwards.
- **Checks before contributing.** The tool refuses an input zkey whose sha256 differs from the transcript, and it
  refuses to contribute after the beacon has been applied.

## Verifying (anyone)

With this tool:

```sh
node ceremony/ceremony.mjs verify --dir <dir with transcript.json + spend_v2_beacon.zkey> --r1cs $R1CS --ptau $PTAU
```

It checks:
- the r1cs and ptau sha256;
- the sha256 chain from each zkey to the previous one;
- that every contribution name and hash read from the zkey matches the transcript;
- the beacon: hash, iterations, slot, skipped slots, the announcement lead, the announcement coming before the last
  contribution, and the block coming after it;
- `snarkjs zkey verify`, which recomputes every phase-2 update from the r1cs and ptau.

The command exits non-zero on any problem.

With snarkjs alone:

```sh
npx snarkjs zkey verify $R1CS $PTAU spend_v2_beacon.zkey     # prints every contribution hash and the beacon
npx snarkjs zkey beacon spend_v2_000N.zkey replay.zkey <beacon.blockhashHex> 10 -n="<beacon.name>"
sha256sum replay.zkey spend_v2_beacon.zkey                   # identical (checked in the dry run)
```

Then fetch the block of `beacon.slotUsed` from any Solana RPC (`getBlock`) and check that its `blockhash`,
base58-decoded, equals `beacon.blockhashHex`.

## transcript.json (`format: "veiled-v2-ceremony/1"`)

| Field | Meaning |
|---|---|
| `circuit`, `circuitHash`, `nPublic` | circuit file, snarkjs circuit hash (blake2b-512 of the R1CS-derived key), number of public inputs (12) |
| `r1cs {file, sha256}` | the R1CS the initial key was built from |
| `ptau {file, sha256, source}` | the phase-1 file and where to download it |
| `initial {file, sha256, createdAt}` | `spend_v2_0000.zkey` (no contribution) |
| `contributions[] {index, name, file, prevSha256, sha256, contributionHash, date}` | one per contributor. `contributionHash` is the hash snarkjs prints and stores in the zkey; `prevSha256` chains to the previous file; `date` is the contributor's clock |
| `beaconAnnouncements[] {slot, announcedAt, finalizedSlotAtAnnouncement, rpc, minLeadSlots[, dryRunOverride]}` | every slot announcement; the last one is binding |
| `beacon {source, announcedAt, slotRequested, slotUsed, skippedSlots[], blockhash (base58), blockhashHex, blockTime, iterationsExp, rpc, name, file, prevSha256, sha256, contributionHash, date[, dryRunOverride]}` | the beacon step (`zkey beacon` with `blockhashHex` and 2^`iterationsExp` hash iterations) |
| `final {file, sha256, verificationKeySha256, vkRsSha256, setupLevel, finalizedAt}` | written by `finalize` |

The production limits are 3 contributions and a 9,000-slot announcement lead. `--min-contributions`, `--min-lead`
and `--allow-unannounced` lower them for dry runs only. Any override used is written into the transcript as
`dryRunOverride`, so a production transcript must not contain that field.

## After the ceremony

1. Run `finalize --out build`, then `scripts/manifest.mjs`. `MANIFEST.json` then says `"setup": "ceremony"`.
2. Run `node scripts/gen-fixtures.mjs`, `npm test` and `(cd vkgen && cargo test --release)`. The fixtures must be
   regenerated because their proofs belong to the old key.
3. Program (workstream B): copy the new `build/vk.rs`, then rebuild and upgrade the program. `initialize` accepts
   any cluster for `SETUP_LEVEL = "ceremony"`.
4. Web: serve the new `spend_v2_final.zkey`. The wasm is unchanged. Proofs made with the old key no longer verify.
5. Trust page: publish `ceremony/transcript.json`, the signed attestations and the beacon announcement.

## Dry run (2 Dec 2026)

- **Setup.** 3 test contributions. The beacon was announced at devnet slot 528,531,721, 150 slots ahead (dry-run
  override `--min-lead 100`), and applied from that live slot's finalized block hash `F2L856hZ…38Usu`.
- **Results.**
  - `verify` passed online.
  - `finalize --out <scratch>` produced a key with `SETUP_LEVEL = "ceremony"`.
  - A proof made with that key verified with the ceremony vk and failed with the DEV vk.
  - Changing one contribution hash in the transcript made `verify` fail with exit code 1.
  - Replaying the beacon with snarkjs CLI reproduced the beacon zkey byte for byte.
- **Not committed.** None of the dry-run files are in the repository.
