# Technical video: shots and narration (target 4:50, hard limit 5:00)

**Audience.** This video is for the judge who opens the code:
- the Solana Foundation privacy reviewer;
- Solflare, whose Private Mode uses the same pattern of notes, Merkle tree, nullifiers and Groth16;
- World, who will look at how markets are resolved.

**How to record it.**
- Show code and numbers, not slides. Read each number exactly as written; its source is in the table below.
- Every screen is recordable from a browser: the public repo on GitHub
  (`https://github.com/mdlog/veiled-markets-solana`, branch `solana`), the live site https://veiledmarkets.xyz
  with its read-only API, and the Solana Explorer on devnet.
- Terminal recordings are optional (shot 10). If you use them, label the speed-up on screen.
- Feature status comes from the README's [What works today](../../../README.md#what-works-today) table. The video
  shows the venue-only app of 3 Dec. pm-AMM gets one line of history in shot 1.

## Before recording

- [ ] **GitHub tabs, in this order** (branch `solana`):
  1. `README.md`, "How it works" and "What's new during the hackathon"
  2. `circuits/spend_v2.circom`
  3. `solana/programs/veiled/src/instructions/transact.rs`
  4. `solana/programs/veiled_venue/REPORT.md`, "V1–V7"
  5. `app/src/lib/solana/rules-lock.ts`
  6. `README.md`, "Evidence pots and the AI resolver (actions 16–17)", then `docs/solana/DEVNET.md`, "Evidence pots
     and the AI resolver, end to end" (the items table)
  7. `app/src/lib/solana/venue-refund.ts`
  8. `README.md`, "Why Solana" (the CU and size table)
  9. `docs/solana/reviews/program-review-2026-12-02.md` (the summary table), then `README.md`, "Tests"
  10. `README.md`, "Known limits and open risks"
- [ ] **Live site tabs:**
  - a real-event market that still trades on the day (DEVNET.md "Real-event markets"; the Fed market
    `/market/8877569551314935789` closes 9 Dec 18:00 UTC), on its **Rules** tab: **Rules locked on chain**;
  - `/market/3046565608907295194` → **Settlement report**;
  - the AI's receipt: https://veiledmarkets.xyz/v1/ai/receipts/c5e0db497a9c495cd40212e2ba6bad40d0ef2ff383d9168c59fb632c73bb5fdc
- [ ] **Explorer tabs** (devnet, `?cluster=devnet`):
  - the app's venue buy `3bg5U54q8AfxtwyVTuvrF5G5vcdsup2PzmCtyzZcotDwUXcj3u4FUpXDZhBVfQpE1Fy81UcfRNm9YaWFpan7sf8G`:
    the relayer is the only signer;
  - the evidence commit `iDqSYok4u7riAcHrwzfVZSAG4rNbkHjpb4tqRbBQ79ZEnMCYDwAGKBzo8tidqiNqCxxKovZxLqRCYhKhfyTKcd9`
    (relayer-signed; the agent's wallet is not in it) and its judge transaction
    `4GoXWVmJ5Yey4ru9C2Wth93j8BxqcTPJBLChT18k3w8dw7ME7DW7q8uHB6bPurFjLLnwXvP297dYRzr2vJpVuDwN`;
  - the AI's bonded vote `67MoocQDrie1RgGjmyitNGfNtN96Hs9JjvjTpw8gXNhvXn71CM7QYcMbo7mQQPRj3bAZPTvcvuCQ6m77yn4iFFKX`.
- [ ] **Capture setup.** Browser zoom so code reads at 18 px or more; capture at 1440 × 900.

## Shots

| # | Time | Screen | Narration (spoken) |
|---|---|---|---|
| 1 | 0:00–0:25 | README "How it works": the diagram, then "What's new during the hackathon" | "Veiled is a zero-knowledge note pool and a prediction-market venue on Solana. Both programs, the circuit port, the SDK, the relayer and the keeper with its AI judge were built during this hackathon. The UI is ported from our NEAR project. Until December third the pool also traded pm-AMM; that code stays, but the app no longer lists those markets." (60) |
| 2 | 0:25–0:57 | `spend_v2.circom`: the origin input, the `ownerBlind` constraints on the change and minted notes, `originOut` | "A note is a Poseidon commitment to kind, asset, side, amount and an owner field. The owner field hashes your note key with a blinding and your origin: the hash of the wallet that deposited. The program computes the origin from the deposit's signer. The circuit makes every new note keep the same key and origin, so value never changes owner inside the pool, and a withdrawal pays only the origin wallet. 13,777 constraints, 12 public inputs." (77) |
| 3 | 0:57–1:31 | `transact.rs`, scrolled in order: the checks, `verify`, nullifier creation, the CPI with the Authority PDA seeds, the balance delta, the note insert, `emit_cpi!`; then the explorer buy `3bg5U5…` | "Each private action is one instruction, and the relayer is its only signer. The program rebuilds all twelve public inputs, checks the root against the last 2,048, and verifies the Groth16 proof. It creates two nullifier accounts, then its Authority PDA signs a CPI into our venue program. It measures what the pool received, inserts the new notes and emits them as an event. The proof binds the market, side, minimum output, fee, recipient and expiry, so the relayer cannot change them." (82) |
| 4 | 1:31–1:50 | `REPORT.md` "V1–V7" table | "Seven invariants guard that call. The venue account must belong to the venue. The target and the return data must come from the constant program ID. Both USDC balances are measured, not trusted. And the venue checks the Authority's signature. Each has a negative test." (45) |
| 5 | 1:50–2:16 | `rules-lock.ts`, the header comment and `checkRulesLock` → the live market's **Rules locked on chain** card | "Checkable resolution starts at creation. The private create proof binds a hash of the question, outcomes, rules and source. Before a trade, the browser recomputes that hash from what the page shows, reads the market account straight from the RPC, not our API, and compares. The market id is the hash's low 63 bits, so the URL commits to the rules too." (62) |
| 6 | 2:16–2:58 | README "Evidence pots" → DEVNET.md items table → the explorer commit `iDqSYo…`, then the judge transaction `4GoXWV…` | "Evidence pots pay for facts. A commit puts only a sha256 on chain; its slot is its place in line, and the API refuses the text until the commit lands. The judge works in commit order: a refresh for the passage of time, then its forecast after the item, both on chain with a receipt hash. The program scores each move with a Brier score and pays gains from the subsidy, so two opposite items net zero or less. On devnet, the item that moved the forecast from ninety to twenty-seven percent, toward the real answer, was paid its stake plus 3.69." (102) |
| 7 | 2:58–3:24 | The explorer vote `67Mooc…` → the receipt URL → `/market/3046565608907295194` **Settlement report** | "The AI resolver is an ordinary bonded voter. It votes only at confidence 0.9 or more, with its receipt as the vote's evidence, and it can be disputed like anyone. Here it declined at the close, because the reading was ten minutes away, then voted No at 0.97. The settlement report puts every step on one tab, each with its transaction." (61) |
| 8 | 3:24–3:41 | `venue-refund.ts` | "If a market is cancelled, MKT_REFUND pays each share its part of what that outcome's buyers paid in, and Portfolio reads it from the market account before you claim. It is tested in LiteSVM, not yet run on devnet." (39) |
| 9 | 3:41–3:59 | README "Why Solana" table | "Measured in LiteSVM: a venue trade costs about 225 thousand compute units, a deposit 46 thousand, a withdrawal 200 thousand. Groth16 verification is about 100 thousand. The proof goes on chain as 128 compressed bytes, so every action fits one v0 packet." (42) |
| 10 | 3:59–4:21 | The review's summary table → README "Tests" | "On December 2nd we reviewed the pool with a proof of concept for each finding: one critical, one high, three medium, one low. All six are fixed with regression tests. The venue's first stage had seven fixes. Over a thousand tests at their latest counts. None of this is an external audit." (52) |
| 11 | 4:21–4:46 | README "Known limits and open risks", scrolled slowly | "What we have not solved: a one-party ceremony; one admin key and our own committee keys on devnet; an AI judge that is one key we run, its model call not verified on chain; a turbo settler who can pick among the Pyth prices in a sixty-second window; refunds not yet run on devnet. It is all in the README." (60) |
| 12 | 4:46–4:50 | End card: GitHub URL, demo URL, both program IDs, "Devnet · unaudited · one-party ceremony" | "Code, numbers and limits are in the repo." (8) |

**Total narration:** 690 words, about 4:36 of speech at 150 words a minute. With pauses this lands under 5:00.
Count again after any edit.

## Sources for every number spoken

| Spoken | Source |
|---|---|
| 13,777 constraints, 12 public inputs | `circuits/NOTES.md` "Build choices"; `circuits/build/MANIFEST.json` |
| the last 2,048 roots | README "How it works"; `solana/NOTES.md` F-03 |
| V1–V7, each with a negative test | README "Two venues behind one pool"; `solana/programs/veiled_venue/REPORT.md` "V1–V7" |
| the create proof binds the metadata hash; the browser check against the RPC and the market id | README "Private creation" and "Before a trade: the rules locked on chain"; `app/src/lib/solana/rules-lock.ts` (the low 63 bits) |
| commit order, refresh then forecast, receipt hash; the Brier score; gains only from the subsidy | README "Evidence pots and the AI resolver (actions 16–17)" |
| "from ninety to twenty-seven percent", "stake plus 3.69" | DEVNET.md items table (#3: 90 % → 27 %) and claims table (8.68: the stake plus 3.69 from the subsidy) |
| confidence 0.9 or more; declined at the close; No at 0.97 | README "Evidence pots and the AI resolver"; DEVNET.md "The AI resolver" |
| MKT_REFUND `q × outcome_collateral / outcome_shares`; LiteSVM only | README "What works today" (refunds and liquidity rows) |
| venue trade "about 225 thousand"; deposit 45,749 ("46 thousand"); WITHDRAW 200,555 ("200 thousand") | README "Why Solana" table (MKT_CREATE / MKT_BUY / MKT_SELL / LP_ADD 222,844–237,761) |
| ~100k CU Groth16 verification; 128-byte proof | README "Why Solana" |
| review: 1 critical, 1 high, 3 medium, 1 low; six fixed; venue stage one: seven fixes | README "Security"; `docs/solana/reviews/program-review-2026-12-02.md` |
| "over a thousand" tests | README "Tests": 32 + 8 + 215 + 239 + 412 + 119 + 90 + 338 + 59 = 1,512. The unit suites were run on 4 Dec; the rest are the latest reported counts |
| one-party ceremony; one admin key; committee keys; the AI judge's key; the 60 s SOL window | README "Security" and "Known limits and open risks" |

## Real or recorded

- Every explorer and API screen is live devnet data. The signatures are in the README and `docs/solana/DEVNET.md`.
- Optional test-run footage (shot 10) must be a recording of a real run, sped up and labelled. Hiding the speed-up is
  not allowed.
- Do not show the app's demo pool (`?source=mock`) anywhere in this video.

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 300 s)
- [ ] The final cut is ≤ 5:00, checked from the export's duration metadata.
- [ ] Uploaded; the URL is in `FORM.md`. TODO(video)
