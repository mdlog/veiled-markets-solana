# Technical video: shots and narration (target 4:50, hard limit 5:00)

**Audience.** This video is for the judge who opens the code:
- the Solana Foundation privacy reviewer;
- Solflare, whose Private Mode uses the same pattern of notes, Merkle tree, nullifiers and Groth16;
- the Spark team.

**How to record it.**
- Show code and numbers, not slides. Read each number exactly as written; its source is in the table below.
- Every screen is recordable from a browser: the public repo on GitHub
  (`https://github.com/mdlog/veiled-markets-solana`, branch `solana`), the live site https://veiled.mdloglabs.org
  with its read-only API, and the Solana Explorer on devnet.
- Terminal recordings are optional (shot 8). If you use them, label the speed-up on screen.
- Feature status comes from the README's [What works today](../../../README.md#what-works-today) table. The venue is
  shown on the explorer and through the API, because it is not in the app yet. TODO(ui): if a venue flag is on at
  the live site on the recording day, show that screen in shot 6 instead.

## Before recording

- [ ] **GitHub tabs, in this order** (branch `solana`):
  1. `README.md`, "How it works"
  2. `circuits/spend_v2.circom`
  3. `solana/programs/veiled/src/instructions/transact.rs`
  4. `solana/programs/veiled_venue/REPORT.md`: "V1–V7", "The state machine", "Turbo / Open and settle rules", "K-1"
  5. `README.md`, "Why Solana" (the CU and size table)
  6. `docs/solana/reviews/program-review-2026-12-02.md` (the summary table)
  7. `README.md`, "Known limits and open risks"
  8. `README.md`, "Tests"
- [ ] **Live API tabs:**
  - https://veiled.mdloglabs.org/v1/venue/rounds, showing a live SOL round with its Pyth `open_price` and
    `close_window: 60`;
  - https://veiled.mdloglabs.org/v1/venue/parlay, showing the pool, the exposure and `max_payout`.
- [ ] **Explorer tabs** (devnet, `?cluster=devnet`):
  - BUY `5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3`. The relayer is the
    only signer; 679,988 CU, 931 B.
  - WITHDRAW `4Fp7UA2y9xkLiFD1G2tKAmU83SZuLTxqqzP7kjm66zER2iSzu6vvbu3ys1HB6pk2NQD3t8jvups26EcbiSZgLR39`. Paid to the
    origin wallet; 200,864 CU, 1,112 B.
  - PARLAY_BUY `4TsygrGiqw4Zg85RRMjAu8mAE4qkaMA4yfyC137KdCohMCQXMCSFU8PqEGJGVqvPqe4EhNy5b1V6xWe64PJT6fav`. 228,957 CU,
    1,059 B. Its inner instructions show `veiled` calling `veiled_venue`.
  - The keeper `DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r`.
- [ ] **Capture setup.** Browser zoom so code reads at 18 px or more; capture at 1440 × 900.

## Shots

| # | Time | Screen | Narration (spoken) |
|---|---|---|---|
| 1 | 0:00–0:20 | README "How it works": the diagram, then "What's new during the hackathon" | "Veiled is a zero-knowledge note pool on Solana. It trades public pm-AMM markets for you, and it calls a second program we wrote, a full prediction-market venue. Both programs, the circuit port, the SDK, the relayer and the keeper were built during this hackathon. The app's UI is ported from our earlier NEAR project." (54) |
| 2 | 0:20–1:05 | `spend_v2.circom`: the origin input, the `ownerBlind` constraints on the change and minted notes, `originOut` | "A note is a Poseidon commitment to kind, asset, side, amount and an owner field. The owner field hashes your note key with a blinding, then with your origin: the hash of the wallet that deposited. The program computes the origin from the deposit's signer, so you cannot choose it. The circuit makes every new note carry the same key and origin as the notes it spends. So value never changes owner inside the pool, and a withdrawal pays only the origin wallet. 13,777 constraints, 12 public inputs." (88) |
| 3 | 1:05–1:55 | `transact.rs`, scrolled in order: the checks, `verify`, nullifier creation, the CPI with the Authority PDA seeds, the balance delta, the note insert, `emit_cpi!` | "Each private action is one instruction, and the relayer is its only signer. The program rebuilds all twelve public inputs itself. It checks the root against the last 2,048 roots and verifies the Groth16 proof. Then it creates two nullifier accounts, and its Authority PDA signs a CPI. Actions one to four swap or claim on pm-AMM; five to fifteen call our venue. It measures what the pool actually received, inserts the new notes, and emits them as a self-CPI event. The proof binds the market, side, minimum output, fee, recipient and expiry, so the relayer cannot change any of them." (101) |
| 4 | 1:55–2:15 | `REPORT.md` "V1–V7" table | "The venue call is guarded by seven invariants. The venue account must be owned by the venue. The target and the return data must come from the constant program ID. Both USDC balances are measured, not trusted. And the venue checks the Authority's signature. Each one has a negative test." (50) |
| 5 | 2:15–2:55 | `REPORT.md` "The state machine" table → the "Open and settle rules" → https://veiled.mdloglabs.org/v1/venue/rounds | "The venue is our NEAR contract rebuilt in Anchor. The market math is a no-std port, checked against 2,400 vectors shared with the TypeScript twin. Resolution is a state machine: bonded votes, one dispute, then a committee. Resolution instructions and venue trades first apply whatever stage the clock has reached, so nobody needs to crank. Turbo rounds take no price as an argument. Open and settle read Pyth price accounts on chain, require full verification, and reject a wide confidence or an outsized move. Here is a live SOL round with its Pyth baseline." (94) |
| 6 | 2:55–3:20 | `REPORT.md` "K-1" → https://veiled.mdloglabs.org/v1/venue/parlay → the explorer PARLAY_BUY `4Tsygr…`, expanded to its inner instructions | "Parlays price each leg on reserves snapshotted at the start of the slot, so a trade bundled into the same slot cannot move the odds. That snapshot is a fix carried over from our NEAR audit. The ticket address is derived from its legs and a nullifier. Here is the first private ticket on devnet: 229 thousand compute units, 1,059 bytes, with the relayer as the only signer." (68) |
| 7 | 3:20–3:45 | README "Why Solana" table; then the explorer BUY `5Bf3SW…` | "Measured in LiteSVM with the real pm-AMM binary: a private buy costs 404 to 415 thousand compute units; the worst case we found is 858 thousand. A venue trade is about 225 thousand. Groth16 verification is about 100 thousand. The proof goes on chain as 128 compressed bytes, so every action fits one v0 packet. On devnet this buy took 680 thousand, in pm-AMM's slower band." (66) |
| 8 | 3:45–4:15 | The review's summary table → README "Security status" → README "Tests" | "On December 2nd we reviewed the pool with a proof of concept for each finding: one critical, one high, three medium, one low. All six are fixed with regression tests. The venue's first stage had seven fixes. The tests: LiteSVM on both programs with the real pm-AMM binary, the circuit, the SDK, the services, the keeper and the app, over a thousand at their latest counts. None of this is an external audit." (73) |
| 9 | 4:15–4:45 | README "Known limits and open risks", scrolled slowly | "What we have not solved. The proving key comes from a one-party ceremony. On devnet the admin is one key and the committee's three keys are ours. Whoever settles a turbo round can choose among the Pyth prices in its window: sixty seconds for SOL. Unclaimed turbo stakes go to the treasury after thirty days. Parlay caps bound each ticket, not the sum. All of it is listed in the README." (71) |
| 10 | 4:45–4:52 | End card: GitHub URL, demo URL, both program IDs, "Devnet · unaudited · one-party ceremony" | "Code, numbers and limits are in the repo." (8) |

**Total narration:** 673 words, about 4:29 of speech at 150 words a minute. With pauses this lands under 5:00.
Count again after any edit.

## Sources for every number spoken

| Spoken | Source |
|---|---|
| 13,777 constraints, 12 public inputs | `circuits/NOTES.md` "Build choices"; `circuits/build/MANIFEST.json` |
| the last 2,048 roots | `solana/NOTES.md` F-03; `docs/solana/ARCHITECTURE.md` §12 |
| actions 1–4 to pm-AMM, 5–15 to the venue | `docs/solana/NEAR-PORT.md` §2.2; `solana/programs/veiled_venue/REPORT.md` |
| V1–V7, each with a negative test | `solana/programs/veiled_venue/REPORT.md` "V1–V7" |
| 2,400 shared vectors | `solana/programs/veiled_venue/REPORT.md` (math); `crates/veiled-fpmm` |
| full verification, confidence and move rails | `REPORT.md` "Open and settle rules" (`conf ≤ price/200`, `|close − baseline| ≤ baseline/2`) |
| K-1 from the NEAR audit; snapshot reserves | `docs/solana/NEAR-PORT.md` §3 K-1; `REPORT.md` "K-1" |
| PARLAY_BUY 228,957 CU ("229 thousand"), 1,059 B | `docs/solana/DEVNET.md`, first parlay |
| BUY 404,616–415,490 CU; worst 858,447 | `solana/README.md` "Measured compute units and transaction sizes" |
| venue trade "about 225 thousand" | `REPORT.md` "Compute and size": MKT_BUY 224,582, MKT_SELL 237,761 |
| ~100k CU Groth16 verification; 128-byte proof | `solana/README.md`; `solana/NOTES.md` "128-byte compressed proof" |
| devnet BUY 679,988 CU ("680 thousand"); pm-AMM's slower band | `docs/solana/DEVNET.md`; `services/api/NOTES.md` (450k–750k CU) |
| review: 1 critical, 1 high, 3 medium, 1 low; six fixed | `docs/solana/reviews/program-review-2026-12-02.md` |
| venue stage one: seven fixes | `REPORT.md` "Review fixes (2 Dec)" |
| "over a thousand" tests | README "Tests": 32 + 8 + 202 + 154 + 338 + 88 + 70 + 142 + 38 = 1,072. These are the latest reported counts, not one run |
| one-party ceremony | `circuits/ceremony/RESULT.md` |
| SOL window 60 s; 30-day sweep; per-ticket caps | `REPORT.md` "Turbo" residual risks and "Parlays"; `docs/solana/DEVNET.md` |

## Real or recorded

- Every explorer and API screen is live devnet data. The signatures are in `docs/solana/DEVNET.md` and the API.
- Optional test-run footage (shot 8) must be a recording of a real run, sped up and labelled. Hiding the speed-up is
  not allowed.
- Do not show the app's demo pool (`?source=mock`) anywhere in this video.

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 300 s)
- [ ] The final cut is ≤ 5:00, checked from the export's duration metadata.
- [ ] Uploaded; the URL is in `FORM.md`. TODO(video)
