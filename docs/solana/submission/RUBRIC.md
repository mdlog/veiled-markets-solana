# Rubric self-score

Scored on the **built project**, not the idea. Scored at `solana` commit `33a7052` (2 Dec 2026, 22:25 UTC), plus the
live API read at about 22:30 UTC. Feature status comes from the README's
[What works today](../../../README.md#what-works-today) table. Re-score when a `TODO(ui)` there turns into "Yes".

**JUDGING WEIGHTS NOT PUBLISHED.** The main track gives one question and four things judges look for, with no
percentages (`docs/solana/RULES_2026-12-02.md`). Spark names "Traction (biggest weight)" and five more criteria, also
without percentages. Scores are 1–5, unweighted.

## Main track (Solana Foundation; partners World, Phoenix, Solflare)

> "One question: **could this be a real product that people will actually use?** Judges look for a real user and
> problem, a working end-to-end demo, a reason it belongs on Solana, and quality of execution. If you're extending an
> existing project, judges score what you built during the hackathon, so make it clear what's new."

| Rubric line | Now | If the open gaps close | Evidence a judge will see | What holds it back |
|---|:-:|:-:|---|---|
| Could this be a real product people will actually use? | **3** | 3.5 | A public app (https://veiled.mdloglabs.org) on live devnet. A full prediction-market venue on chain: private creation, trading, LP, bonded resolution, turbo, parlays. A Trust page with the trust model and limits | Devnet only. No outside users. Mainnet needs a multi-party ceremony, an audit and a legal review. Nullifier rent makes unit economics unproven. Small anonymity set |
| A real user and problem | **3** | 3.5 | Radar shows every pm-AMM holder by wallet on live devnet data. Problem evidence (OffMarket, ShieldTX, Bloomberg) cited with caveats (`research/02`) | No interviews or testers. Radar shows devnet test wallets, not real traders. Insider-trading optics (JUDGE_QA Q6) |
| A working end-to-end demo | **3.5** | 4.5 | **pm-AMM.** The app's private flow runs against the deployed program and relayer. Explorer links for a deposit, BUY, SELL, REDEEM and WITHDRAW where the user's key appears only in the deposit and withdrawal. **Venue.** Private create, buy, sell, LP add and a parlay on the explorer. Turbo rounds opened and settled by the keeper | **The venue is not in the app yet** (TODO(ui)). The live devnet click-through of the app is not recorded in the repo (TODO(ui)). No video (TODO(video)). No venue vote, turbo bet or parlay claim on devnet yet |
| A reason it belongs on Solana | **4** | 4.5 | One instruction per private action (verify, nullify, CPI, insert). Measured CU and bytes for every action, under the 1,232-byte packet. A 128-byte compressed proof. pm-AMM, the same program on mainnet. Pyth read on chain for turbo | No fee comparison with a public trade. Devnet pm-AMM BUY/SELL at 630k–680k CU needs explaining (pm-AMM's slower band) |
| Quality of execution | **4** | 4.5 | Tests at the last reported counts: LiteSVM 202 on both programs, services 338, SDK 154, keeper 88, resolver 70, app 142 unit + 38 Playwright, circuit 32 + 8. A review with a PoC per finding, all six fixed. 2,400 shared FPMM vectors between Rust and TypeScript. A ceremony with a verified transcript | Unaudited. One-party ceremony. Devnet admin is one key; the committee is operator-held. The venue's resolution, turbo and parlay stages have no review on record beyond tests. **The app's `/risk-disclosure` page still carries NEAR-era text that contradicts the Solana build** (gap 4) |
| "Make it clear what's new" | **4.5** | 5 | README "What's new during the hackathon": tag `pre-solana-hackathon`, first commit after launch, 881 added files, the copied UI disclosed with its commit (`08192e9`) and its diff | Most of `app/` is the copied NEAR UI. A judge may discount the app's polish. The README says so up front |

**Lowest lines: two at 3.** The cheapest lift is the demo line: wire the venue into the app and record it (gaps 1–3).

### What each judge is likely to reward or punish

From `research/01`; the identities are inferred.

| Judge | Rewards | Punishes | Our exposure |
|---|---|---|---|
| Solana Foundation privacy lead | An honest trust model, real ZK engineering | Overclaimed anonymity, hidden trust assumptions | One-party ceremony, unaudited, an operator-held committee. JUDGE_QA Q1, Q3 and Q9 must be precise |
| Solflare | An honest trust table, opt-in privacy, mobile | Forcing users out of the wallet | Unlock and deposit happen in the wallet. The app was tested on mobile (Playwright smoke) |
| World | Public books, objective resolution | Opaque state, operator-controlled resolution | Books stay public. Venue resolution is bonded votes, but the devnet committee is ours (Q1) |
| Phoenix | A business and a distribution path | No user acquisition story | Revenue exists on paper (relayer, venue and parlay fees); perps are v2 (Q18) |

## Spark: "Best use of the pm-AMM by PREDICT"

| Criterion | Now | If the gaps close | Evidence | Gap |
|---|:-:|:-:|---|---|
| Traction (biggest weight) | **1** | 2 | Devnet, our own testing: 10 screened deposits; on pm-AMM 9 BUY, 5 SELL, 1 REDEEM across 5 markets; 11 pm-AMM markets listed (README "Traction") | No outside users. Spark judges "real, on-chain results". A team test counts for little. TODO(traction) |
| Why the pm-AMM | **4** | 4 | Atomic PDA trading inside the proof-checking instruction; quotes from public state so `min_output` is bound; SELL before expiry; SPL outcome tokens; one claim per market (README, JUDGE_QA Q10) | No benchmark against LMSR or an order book. The second AMM needs its one-line reason (README "Why there is also a second AMM") |
| Narrative | **4** | 4 | "Public markets, private positions": the Solana Foundation's Privacy Rings line applied to prediction markets (`POSITIONING.md`) | Insider-trading optics (Q6). Two AMMs can blur the pm-AMM story; the pitch keeps pm-AMM as the hero |
| Depth of pm-AMM integration | **5** | 5 | CPIs to `swap`, `claim_winnings`, `initialize_market`, `deposit_liquidity` and `resolve_market`; the buy cap reads the pm-AMM vault; quotes and Radar on `@pm-amm/sdk` math; curated markets created and resolved through pm-AMM | — |
| Product today | **3.5** | 4 | The app trades pm-AMM privately on devnet at a public URL; deposit, BUY, SELL, REDEEM and WITHDRAW on the explorer | The live click-through is not recorded (TODO(ui)); no video (TODO(video)) |
| Standalone potential | **3.5** | 3.5 | One private account across pm-AMM, its own multi-outcome markets, turbo and parlays; perps on the same account in v2 | Mainnet gates (ceremony, audit, legal review) and the team's legal limit |
| Eligibility: "public repo and a short demo" | ✓ / ☐ | ✓ | GitHub link and live demo in FORM.md | The short demo video is TODO(video) |

## Gaps still open before 8 Dec 21:00 UTC, ranked by impact per hour

Impact 1–10 is how many rubric points the fix lifts, counting what it unblocks. Hours are focused work.

| Rank | Gap | Fix | Lifts | Hours | Impact |
|:-:|---|---|---|--:|--:|
| 1 | **The venue is not in the app** | Turn on `venueMarkets`, `create`, `liquidity` and `resolution`, then `turbo` and `parlays`, each after its devnet e2e passes (NEAR-PORT §4.3). Update the README table's `TODO(ui)` cells as each one flips | E2E demo 3.5 → 4.5; real product; the pitch's second act | (workstream W7) | 9 |
| 2 | **No videos** | Record `PITCH_VIDEO.md` (≤ 3:00) and `TECH_VIDEO.md` (≤ 5:00) | Spark eligibility; how most judges first see the project | 5 | 8 |
| 3 | **The live click-through is not recorded** | Run `app/tests/e2e/devnet.spec.ts` with a funded non-team devnet key; record the signatures in DEVNET.md | E2E demo; product today | 1 | 6 |
| 4 | **`/risk-disclosure` contradicts the Solana build** | Rewrite its NEAR-era items (the reviewer's list is in `DOCS-REPORT.md`): turbo "operator trust" and CoinGecko prices; the note key "cached in local storage"; "account registration"; "two-step trades"; devnet resolution values; forfeited bonds going to the treasury | Quality of execution; the privacy lead's trust read | 1 | 5 |
| 5 | **No outside traction** | Invite traders to devnet (the Spark Telegram, the event's channels). Publish exact counts from the indexer, team wallets left out | Spark traction 1 → 2 | 6 | 4 |
| 6 | **Venue stages unreviewed** | The independent review planned in NEAR-PORT R-2 (W8) of `veiled_venue` and the `veiled` actions 5–15 diff, with fixes | Quality; Q3 | 6 | 4 |
| 7 | **One-key admin; operator-held committee** | Hand both programs' admin and upgrade authority to a multisig. Give the committee distinct signers. Record both in DEVNET.md | Q1, Q7; World and the privacy lead | 2 | 3 |
| 8 | **Public RPC on devnet** | If the user signs up for Helius, set `HELIUS_RPC_URL` and restart the services | Demo reliability during judging | 0.5 | 2 |
| 9 | **One-party ceremony** | A multi-party rerun with the kit. It needs a rebuild, upgrades of `veiled` and a re-run of the smoke tests | Q9; the privacy lead | 6 | 4 |
| — | Not before the deadline | Privacy Rings exit; relayer batching and random delays; a compressed nullifier set; perps | Roadmap only. Do not claim them | — | — |

## What will lose us points

1. **Spark traction (1/5).** Devnet only, no outside users. Expect the lowest score here regardless.
2. **The demo line (3.5/5)** until the venue is in the app and on video.
3. **Real user and problem (3/5).** Radar shows devnet test wallets, and no trader has used the product.
