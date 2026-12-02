<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
# Technical video: shot list and narration (target 4:50, hard limit 5:00)

This video is for the judge who opens the code: the Solana Foundation privacy reviewer, Solflare (whose Private Mode uses
the same notes + Merkle tree + nullifier + Groth16 pattern) and the Spark team. Show code and numbers, not slides.
Each number below is followed by its source file. Read the numbers exactly as written.

## Before recording

- [ ] Editor tabs open in this order:
  1. `docs/solana/ARCHITECTURE.md` §3
  2. `circuits/spend_v2.circom`
  3. `solana/programs/veiled/src/instructions/transact.rs`
  4. `solana/README.md` (the CU and size tables)
  5. `docs/solana/reviews/program-review-2026-12-02.md` (summary table)
  6. `solana/tests/tests/review_poc.rs`
- [ ] Terminal 1: a recording of `cd solana && ./scripts/test.sh`. All suites take about 3.5 minutes; on 2 Dec the slow ones
  were `invariants` 80 s and `perf` 62 s. Record it beforehand and play it at 8×, with "sped up 8×" on screen.
- [ ] Terminal 2: a recording of `scripts/e2e/run.sh` (about 8 minutes), cut to the private-flow section at 10×, with
  "sped up 10×" on screen. Keep `$E2E_DIR/veiled-flow.json` open for the per-transaction CU, size and signature.
- [ ] Devnet explorer tabs for the 2 Dec smoke test (`docs/solana/DEVNET.md`):
  - BUY `5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3` (relayer the only signer; 679,988 CU, 931 B)
  - WITHDRAW `4Fp7UA2y9xkLiFD1G2tKAmU83SZuLTxqqzP7kjm66zER2iSzu6vvbu3ys1HB6pk2NQD3t8jvups26EcbiSZgLR39` (to the origin wallet; 200,864 CU, 1,112 B)
  - Add `?cluster=devnet` to each explorer URL.
- [ ] Font size 18+ in the editor and terminal, and 1440 × 900 capture.

## Shot list

| # | Time | Screen | Narration (spoken) |
|---|---|---|---|
| 1 | 0:00–0:20 | README "How it works" diagram | "Veiled is a zero-knowledge note pool on Solana that trades public pm-AMM prediction markets on your behalf. It has five parts: a Circom circuit, an Anchor program, a TypeScript SDK, a relayer and indexer service, and the web app. Everything here was built during the hackathon." (46 words) |
| 2 | 0:20–1:15 | `ARCHITECTURE.md` §3, then `spend_v2.circom`: the origin input, the `ownerBlind` constraints on change and minted notes, and `originOut` | "A note is a Poseidon commitment to kind, asset, side, amount and an owner field. The owner field hashes your note key with a random blinding, then hashes that with your origin: the Poseidon hash of the wallet that deposited. The program computes that origin from the deposit signer, so you cannot choose it. In the circuit, the change note and the newly minted note must carry the same key and the same origin as the notes you spend. So value can never move to another person inside the pool. A withdrawal sets revealOrigin, and the program pays only a recipient whose hash equals that origin. The circuit has 13,777 constraints and 12 public inputs." (115 words) |
| 3 | 1:15–2:15 | `transact.rs`, scrolled in order: the checks, `verify`, nullifier creation, the CPI to `pm_amm::swap` with the Authority PDA seeds, the balance delta, `insert_pair`, `emit_cpi!` | "Each private action is a single instruction. The program rebuilds all twelve public inputs itself: the note class comes from the action and the market record, never from the caller. It checks the root against the last 2,048 roots of the input tree and verifies the Groth16 proof. Only then does it create the two nullifier accounts, so a failed action records nothing. Next, the Authority PDA signs a CPI into pm-AMM swap. The program measures exactly how many shares the pool received, inserts the change note and the new position note, and emits the Leaves event as a self-CPI, so a log cutoff can never hide a leaf. The external-data hash binds the program ID, cluster, market, side, minimum output, fee, fee account, recipient, expiry and both memos, so the relayer cannot change any of them." (137 words) |
| 4 | 2:15–2:45 | `solana/NOTES.md`, the compressed-proof section; the test name `malformed_or_non_canonical_points_fail_with_a_program_error` | "The proof goes on chain as 128 bytes: A, B and C as compressed curve points, decompressed with the alt_bn128 compression syscalls. We re-compress each point and compare, so a non-canonical or off-curve encoding is a program error, never a panic. Twenty-one malformed variants are tested. Why bother? With the 256-byte proof, a withdrawal measured 1,229 bytes, three under the packet limit. Now it is 1,101." (66 words) |
| 5 | 2:45–3:15 | `solana/README.md`: the CU table, then the size table, then the README's devnet table (BUY 679,988 CU, 931 B) | "Measured in LiteSVM against the real pm-AMM binary from devnet: a typical private buy costs 404 to 415 thousand compute units, and the worst case we found is 858 thousand, under a 1.2 million budget. Groth16 verification itself is about 100 thousand. On devnet, a buy measured 680 thousand, in pm-AMM's slower band. As a v0 transaction with two lookup tables, a buy is 954 bytes and a withdrawal 1,100." (70 words) |
| 6 | 3:15–4:00 | The review summary table; then `review_poc.rs`, the F-01 and F-05 tests; then ARCHITECTURE §12 | "On December 2nd we reviewed the program and circuit, with a proof of concept for every finding. The critical one: an uncapped relayer fee, paid to any account, could carry value to an unscreened wallet. Others: a full tree, a flushed root history or admin settings could block exits, and a thin creator-owned market could absorb a private buy. All six are fixed. Fees go only to Treasury, capped at one dollar. Trees roll over with 2,048 roots. Exit settings are timelocked. External markets start unlisted, and buys are capped. Each fix has a regression test. The review found no way to steal notes, double-spend or break solvency. It is not an external audit." (114 words) |
| 7 | 4:00–4:25 | Terminal 1 at 8×; then a still of the test table from the README | "The tests: 32 on the circuit, 8 Rust fixture cross-checks, 59 on the SDK, 86 on the program in LiteSVM with the real pm-AMM, token and Metaplex binaries, 216 on the services, and 84 on the web app. That is 500 in total." (43 words) |
| 8 | 4:25–4:52 | Terminal 2 at 10×: deposit, BUY, SELL, REDEEM, WITHDRAW, then the refusals. Cut to the devnet explorer: the BUY `5Bf3SW…` with the relayer as the only signer. | "This is the end-to-end run on a local validator with the real pm-AMM: screened deposit, buy, sell, redeem after resolution, and a withdrawal to the origin wallet, each checked for size, for only the relayer signing, and against the indexer. Then the refusals: a re-addressed withdrawal, a non-origin wallet, a spent note, an expired proof. And here is the same flow on devnet." (63 words) |
| 9 | 4:52–4:58 | End card: repo URL, program ID, "Devnet · single-contributor setup · unaudited" | "Code, numbers and limits are in the README." (8 words) |

Total narration: 662 words, about 4:25 of speech at 150 words a minute, plus pauses: under 5:00.

## Sources for every number spoken

| Spoken | Source |
|---|---|
| 13,777 constraints, 12 public inputs | `circuits/NOTES.md` "Build choices"; `circuits/build/MANIFEST.json` |
| last 2,048 roots per tree | `solana/NOTES.md` F-03; ARCHITECTURE §12 |
| 128-byte proof; 1,229 B → 1,101 B; 21 malformed variants | `solana/NOTES.md` "128-byte compressed proof"; `solana/README.md` `fixtures.rs` row |
| BUY 404,616–415,490 CU, worst 858,447 of 1,200,000; ~100k verification | `solana/README.md` "Measured compute units and transaction sizes" |
| Devnet BUY 679,988 CU ("680 thousand"); pm-AMM's slower accrual band | `docs/solana/DEVNET.md` smoke test; `services/api/NOTES.md` (450k–750k CU for pm-AMM accrual) |
| 954 B / 1,100 B | `solana/README.md` size table |
| Review findings and fixes | `docs/solana/reviews/program-review-2026-12-02.md`; ARCHITECTURE §12; `solana/README.md` `review_poc.rs` row |
| Fee cap "one dollar" (1 USDC, `MAX_FEE_CEILING`) | `solana/NOTES.md` F-01 |
| Test counts 32 / 8 / 59 / 86 / 216 / 84 (54 unit + 30 Playwright) | README "Tests" table; circuit, SDK, program, services and web unit suites re-run 2 Dec |
| e2e checks and refusals | `services/api/README.md`, end-to-end section |

## Real or recorded

- Shots 7–8 use **recordings of real runs**, sped up and labelled as such on screen. That is allowed; hiding the speed-up is not.
- The devnet clip at the end of shot 8 is the live program: the 2 Dec smoke-test BUY `5Bf3SW…` on the explorer. That run
  was scripted, not clicked. If you show the browser instead, use a take recorded against the devnet service, never
  the demo pool.

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each must be ≤ 300 s)
- [ ] The final cut is ≤ 5:00, checked with the export's duration metadata.
