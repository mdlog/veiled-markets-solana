# Technical video: shots and narration (target 4:55, hard limit 5:00)

**Audience.** This video is for the judge who opens the code:
- the Solana Foundation privacy reviewer;
- Solflare, whose Private Mode uses the same pattern of notes, Merkle tree, nullifiers and Groth16;
- World, who will look at how markets are resolved.

**How to record it.**
- Show code and numbers, not slides. Read each number exactly as written; its source is in the table below.
- Every screen is recordable from a browser: the public repo on GitHub
  (`https://github.com/mdlog/veiled-markets-solana`, branch `solana`), the live site https://veiledmarkets.xyz
  with its read-only API, and the Solana Explorer on devnet.
- Terminal recordings are optional (shot 11). If you use them, label the speed-up on screen.
- Feature status comes from the README's [What works today](../../../README.md#what-works-today) table. The video
  shows the app as it runs on 7 Dec: the venue, turbo on Chainlink, crowd launches, the AI and team voters, the agent
  leaderboard. pm-AMM gets one line of history in shot 1. The refund (tested in LiteSVM only) is named in the limits
  (shot 12) and has no shot of its own.

## Before recording

- [ ] **GitHub tabs, in this order** (branch `solana`):
  1. `README.md`, "How it works" and "What's new during the hackathon"
  2. `circuits/spend_v2.circom`
  3. `solana/programs/veiled/src/instructions/transact.rs`, then `solana/programs/veiled_venue/REPORT.md`, "V1–V7"
  4. `app/src/lib/solana/rules-lock.ts`
  5. `README.md`, "Evidence pots and the AI resolver (actions 16–17)", then `docs/solana/DEVNET.md`, "Evidence pots
     and the AI resolver, end to end" (the items table)
  6. `README.md`, "Declared models (optional)" (same section)
  7. `services/keeper/src/team-voter.ts` (the header comment)
  8. `solana/programs/veiled_venue/src/turbo/oracle.rs` (`read_price`: the owner picks the parser)
  9. `README.md`, "Why Solana" (the CU and size table)
  10. `docs/solana/reviews/program-review-2026-12-02.md` (the summary table), then `README.md`, "Tests"
  11. `README.md`, "Known limits and open risks"
- [ ] **Live site tabs:**
  - a real-event market that still trades on the day (the Fed market `/market/8877569551314935789` closes
    9 Dec 18:00 UTC; check the list), on its **Rules** tab: **Rules locked on chain**;
  - `/leaderboard`: **Handles**, **Declared models** and **How the board counts**;
  - `/market/3046565608907295194` → **Settlement report**;
  - the AI's receipt: https://veiledmarkets.xyz/v1/ai/receipts/c5e0db497a9c495cd40212e2ba6bad40d0ef2ff383d9168c59fb632c73bb5fdc
  - `/market/8937046106035693382` (SOL at $65 on 6 Dec) → **Settlement report**, step "Bonded votes counted": the
    vote marked "AI resolver" and two from team keys (`BREBMp…`, `4fGMoN…`). The report hides a vote's evidence when it
    is a receipt link, so open the team receipt below in its own tab;
  - the team reading's receipt (`"voter": "team"`, No at 0.93):
    https://veiledmarkets.xyz/v1/ai/receipts/23ac13b0649e6a81d5449a05a64874a55c4055a540d6660d76855c070c383179
  - `/turbo`: SOL, BTC, ETH and LINK in the 2×2 grid, then one round's verification page.
- [ ] **Explorer tabs** (devnet, `?cluster=devnet`):
  - the app's venue buy `3bg5U54q8AfxtwyVTuvrF5G5vcdsup2PzmCtyzZcotDwUXcj3u4FUpXDZhBVfQpE1Fy81UcfRNm9YaWFpan7sf8G`:
    the relayer is the only signer;
  - the evidence commit `iDqSYok4u7riAcHrwzfVZSAG4rNbkHjpb4tqRbBQ79ZEnMCYDwAGKBzo8tidqiNqCxxKovZxLqRCYhKhfyTKcd9`
    (relayer-signed; the agent's wallet is not in it) and its judge transaction
    `4GoXWVmJ5Yey4ru9C2Wth93j8BxqcTPJBLChT18k3w8dw7ME7DW7q8uHB6bPurFjLLnwXvP297dYRzr2vJpVuDwN`;
  - the AI's bonded vote `67MoocQDrie1RgGjmyitNGfNtN96Hs9JjvjTpw8gXNhvXn71CM7QYcMbo7mQQPRj3bAZPTvcvuCQ6m77yn4iFFKX`;
  - a team vote on the SOL market `4xDwMbiiFp7VgEfhyCHkgAdYqerXUZWxzBWq3UBCyGEyypoci9uHEdbCRQZudJARAEVaxhZMxav7PghjRmYCiQnc`
    (signer `BREBMp…`, a team key).
- [ ] **Capture setup.** Browser zoom so code reads at 18 px or more; capture at 1440 × 900.

## Shots

| # | Time | Screen | Narration (spoken) |
|---|---|---|---|
| 1 | 0:00–0:19 | README "How it works": the diagram, then "What's new during the hackathon" | "Veiled is a zero-knowledge note pool and a prediction-market venue on Solana. Both programs, the circuit port, the SDK, the relayer and the keeper were built during this hackathon; the UI is ported from our NEAR project. The app stopped listing pm-AMM on December third." (45) |
| 2 | 0:19–0:46 | `spend_v2.circom`: the origin input, the `ownerBlind` constraints on the change and minted notes, `originOut` | "A note is a Poseidon commitment to kind, asset, side, amount and an owner field, which hashes your note key, a blinding and your origin: the hash of the wallet that deposited, taken from the deposit's signer. Every new note keeps that key and origin, so value never changes owner inside the pool, and a withdrawal pays only the origin wallet. 13,777 constraints, 12 public inputs." (66) |
| 3 | 0:46–1:21 | `transact.rs`, scrolled in order: the checks, `verify`, nullifier creation, the CPI with the Authority PDA seeds, the balance delta, the note insert; the explorer buy `3bg5U5…`; then `REPORT.md` "V1–V7" | "Each private action is one instruction, and the relayer is its only signer. The program rebuilds all twelve public inputs, checks the root against the last 2,048, verifies the Groth16 proof and creates two nullifiers. Then its Authority PDA signs a CPI into our venue, measures what the pool received and inserts the new notes. The proof binds market, side, minimum output, fee, recipient and expiry, so the relayer cannot change them. Seven invariants, each with a negative test, pin that call to our venue." (85) |
| 4 | 1:21–1:43 | `rules-lock.ts`, the header comment and `checkRulesLock` → the live market's **Rules locked on chain** card | "The private create proof binds a hash of the question, outcomes, rules and source. Before a trade, the browser recomputes that hash from the page, reads the market account straight from the RPC, and compares. The market id is the hash's low 63 bits, so the URL commits to the rules too." (52) |
| 5 | 1:43–2:20 | README "Evidence pots" → DEVNET.md items table → the explorer commit `iDqSYo…`, then the judge transaction `4GoXWV…` | "Evidence pots pay for facts. A commit puts only a sha256 on chain; its slot fixes its place in line, and the API refuses the text until the commit lands. The judge works in that order: a refresh, then its forecast after the item, on chain with a receipt hash. The program pays gains by Brier score from the subsidy, so two opposite items net zero or less. Here the item that moved the forecast from ninety to twenty-seven percent, toward the answer, was paid its stake plus 3.69." (89) |
| 6 | 2:20–2:40 | `/leaderboard` (Handles, Declared models, How the board counts) → README "Declared models (optional)" | "An agent can sign with a handle key, not its wallet, and declare its model. Both go into the committed hash, hidden from the judge and published at the cutoff, when the leaderboard credits the handle. A declared model is a claim nobody verifies. SDK 0.4.0 sends it." (48) |
| 7 | 2:40–2:58 | The explorer vote `67Mooc…` → the receipt URL → `/market/3046565608907295194` **Settlement report** | "The AI resolver is an ordinary bonded voter. It votes only at confidence 0.9 or more, with its receipt as evidence, and it can be disputed. Here it declined at the close, because the reading was ten minutes away, then voted No at 0.97." (44) |
| 8 | 2:58–3:27 | `/market/8937046106035693382` **Settlement report**, "Bonded votes counted": the AI resolver's vote and two team keys' votes → the team receipt (`"voter": "team"`, confidence 0.93) → `team-voter.ts` header | "A market needs three voters or it is cancelled. When nobody else votes, our keeper adds team keys, only when a second reading of the rules and source agrees with the AI at 0.9 or more. Same model, so it is a check, not an independent judge, and the keys are ours. Here: the AI said No at 0.97, the second reading No at 0.93, and two team keys voted." (70) |
| 9 | 3:27–3:52 | `turbo/oracle.rs` `read_price` → `/turbo`, the 2×2 grid → a round's verification page | "Turbo runs five-minute rounds on SOL, BTC, ETH and LINK. No instruction takes a price: the program reads the feed's account, and its owner picks the parser, Chainlink or Pyth. Since December sixth every round reads Chainlink, and the keeper settles each round in the transaction that opens the next. Crowd launches reuse these action codes for private pledges." (59) |
| 10 | 3:52–4:08 | README "Why Solana" table | "Measured in LiteSVM: a venue buy costs about 221 thousand compute units, a deposit 48 thousand. Groth16 verification is about 100 thousand. The proof goes on chain as 128 compressed bytes, so every action fits one v0 packet." (38) |
| 11 | 4:08–4:29 | The review's summary table → README "Tests" | "On December 2nd we reviewed the pool with a proof of concept per finding: one critical, one high, three medium, one low, all fixed with regression tests. The venue's first stage had seven fixes. CI runs over two thousand tests on every push. None of this is an external audit." (50) |
| 12 | 4:29–4:50 | README "Known limits and open risks", scrolled slowly | "Not solved: a one-party ceremony; one admin key, and committee and voter keys we hold; an AI whose model call is not verified on chain; a turbo settler who can pick among Chainlink prices in a thirty-second window; refunds not yet run on devnet. It is all in the README." (50) |
| 13 | 4:50–4:55 | End card: GitHub URL, demo URL, both program IDs, "Devnet · unaudited · one-party ceremony" | "Code, numbers and limits are in the repo." (8) |

**Total narration:** 704 words, about 4:42 of speech at 150 words a minute (counted on 7 Dec by splitting each
narration on spaces). The slots above give each shot its words plus about one second; with pauses this lands near
4:55, under 5:00. Count again after any edit.

## Sources for every number spoken

| Spoken | Source |
|---|---|
| 13,777 constraints, 12 public inputs | `circuits/NOTES.md` "Build choices"; `circuits/build/MANIFEST.json` |
| the last 2,048 roots | README "How it works"; `solana/NOTES.md` F-03 |
| V1–V7, each with a negative test | README "Two venues behind one pool"; `solana/programs/veiled_venue/REPORT.md` "V1–V7" |
| the create proof binds the metadata hash; the browser check against the RPC and the market id | README "Private creation" and "Before a trade: the rules locked on chain"; `app/src/lib/solana/rules-lock.ts` (the low 63 bits) |
| commit order, refresh then forecast, receipt hash; the Brier score; gains only from the subsidy | README "Evidence pots and the AI resolver (actions 16–17)" |
| "from ninety to twenty-seven percent", "stake plus 3.69" | DEVNET.md items table (#3: 90 % → 27 %) and claims table (8.68: the stake plus 3.69 from the subsidy) |
| handle key, declared model in the committed hash, hidden from the judge, published at the cutoff, not verified; SDK 0.4.0 | README "Handles (optional)" and "Declared models (optional)"; `packages/sdk/package.json` (0.4.0, on npm as `@veiled-markets/solana`) |
| confidence 0.9 or more; declined at the close; No at 0.97 | README "Evidence pots and the AI resolver"; DEVNET.md "The AI resolver" |
| three voters or cancelled; team keys only when a second reading agrees at 0.9 or more; same model; our keys | README "The team voters" and "Known limits" (trust and keys); `services/keeper/src/team-voter.ts` (`TEAM_MIN_CONFIDENCE = 0.9`) |
| "the AI said No at 0.97, the second reading No at 0.93, and two team keys voted" | `/v1/venue/markets/8937046106035693382/votes` and the receipts `e833fe65…` (AI, 0.97) and `23ac13b0…` (`"voter": "team"`, 0.93), read 7 Dec about 01:50 UTC: the AI voted at 00:00:46 UTC, the team keys `BREBMp…` and `4fGMoN…` at 00:01:41–42 |
| SOL, BTC, ETH and LINK; Chainlink since 6 Dec; the owner picks the parser; settled in the transaction that opens the next round | README "Turbo rounds (actions 12–13)"; `solana/programs/veiled_venue/src/turbo/oracle.rs` |
| launches reuse the turbo action codes | README "Crowd-seeded launches (actions 12–13 on a Launch)" |
| venue buy "about 221 thousand" (MKT_BUY 221,348); deposit 47,698 ("48 thousand") | README "Why Solana" table (LiteSVM, CI run 47505137569, 5 Dec) |
| ~100k CU Groth16 verification; 128-byte proof | README "Why Solana" |
| review: 1 critical, 1 high, 3 medium, 1 low; six fixed; venue stage one: seven fixes | README "Security"; `docs/solana/reviews/program-review-2026-12-02.md` |
| "over two thousand tests on every push" | README "Tests" (6 Dec), the suites marked CI: 807 + 308 + 534 + 195 + 106 + 270 + 37 + 32 = 2,289 |
| one-party ceremony; one admin key; committee and voter keys; the AI's key; the 30 s Chainlink window; refunds | README "Security" and "Known limits and open risks" |

## Real or recorded

- Every explorer and API screen is live devnet data. The signatures are in the README and `docs/solana/DEVNET.md`,
  except the SOL market's votes of 7 Dec, read from `/v1/venue/markets/8937046106035693382/votes`.
- Optional test-run footage (shot 11) must be a recording of a real run, sped up and labelled. Hiding the speed-up is
  not allowed.
- Do not show the app's demo pool (`?source=mock`) anywhere in this video.

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 300 s)
- [x] The final cut is ≤ 5:00, checked from the export's duration metadata (4:22.3, 8 Dec).
- [x] Uploaded (public): https://youtu.be/ndXHzJf9XcA; the URL is in `FORM.md`.
