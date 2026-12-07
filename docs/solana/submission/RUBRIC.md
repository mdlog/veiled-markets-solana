# Rubric self-score

Scored on the **built project**, not the idea, at `solana` commit `e213b02` (3 Dec 2026): the venue-only app, after
the pm-AMM sunset. Re-checked against the README of 4 Dec 2026 (UTC); the scores did not change. Feature status comes from the README's [What works today](../../../README.md#what-works-today)
table. Re-score when that table changes.

**JUDGING WEIGHTS NOT PUBLISHED.** The main track gives one question and four things judges look for, with no
percentages (`docs/solana/RULES_2026-12-02.md`). Scores are 1–5, unweighted.

**Tracks.** Main track only. On 3 Dec the team decided not to enter Spark's "Best use of the pm-AMM" (`FORM.md`,
Step 4), so its criteria are no longer scored here.

## Main track (Solana Foundation; partners World, Phoenix, Solflare)

> "One question: **could this be a real product that people will actually use?** Judges look for a real user and
> problem, a working end-to-end demo, a reason it belongs on Solana, and quality of execution. If you're extending an
> existing project, judges score what you built during the hackathon, so make it clear what's new."

| Rubric line | Now | If the open gaps close | Evidence a judge will see | What holds it back |
|---|:-:|:-:|---|---|
| Could this be a real product people will actually use? | **3.5** | 4 | A public app (https://veiledmarkets.xyz) on live devnet with one wedge: resolution you can check. Real-event markets that settle within days, opened at the AI forecast, each with an evidence pot. The rules locked on chain, an AI review before a market opens, a bonded AI vote with a receipt, a settlement report, refunds. A For agents page and the `veiled-agent` CLI on npm. A Trust page with the limits. Services on Railway, not on one machine | Devnet only. No outside users. Mainnet needs a multi-party ceremony, an audit and a legal review. Nullifier rent makes unit economics unproven. Small anonymity set |
| A real user and problem | **3** | 3.5 | Two problems a judge can see: positions are public by wallet (README, with the Radar screenshot), and a trader cannot always check how a market was decided. Problem evidence (OffMarket, ShieldTX, Bloomberg) cited with caveats (`research/02`) | No interviews or testers. Radar is hidden since the sunset, so the public-position problem is shown by a screenshot, not live. Insider-trading optics (JUDGE_QA Q15) |
| A working end-to-end demo | **4** | 4.5 | Every venue feature in the release build was run through the UI on devnet (`venue-devnet.spec.ts`, the turbo and parlay specs), with the wallet absent from each relayed transaction. Resolution end to end on 3 Dec: votes, a dispute, the committee, settle, bond claims, private REDEEM and LP_WITHDRAW. Evidence end to end: four items judged, the AI's bonded vote, claims | No video (TODO(video)). MKT_REFUND is tested in LiteSVM, not run on devnet. No parlay claim yet (the legs have not resolved) |
| A reason it belongs on Solana | **4** | 4.5 | One instruction per private action (verify, nullify, CPI, insert). Measured CU and bytes for every action, under the 1,232-byte packet. A 128-byte compressed proof. Pyth read on chain for turbo. The rules check reads the Market account straight from the Solana RPC | No fee comparison with a public trade |
| Quality of execution | **4** | 4.5 | Tests (README "Tests"): LiteSVM 215+ on both programs, services API 412, SDK 239, keeper 119, resolver 90, app 338 unit + 59 Playwright, circuit 32 + 8. A review with a PoC per finding, all six fixed. 2,400 shared FPMM vectors between Rust and TypeScript. A ceremony with a verified transcript. Every evidence forecast on chain with a receipt hash. A build that refuses credential-like variables, and a scan of the live site that found no key in the browser | Unaudited. One-party ceremony. Devnet admin is one key; the committee is operator-held; the AI judge is one key we run. The venue's resolution, turbo, parlay and evidence stages have no review on record beyond tests |
| "Make it clear what's new" | **4.5** | 5 | README "What's new during the hackathon": tag `pre-solana-hackathon`, first commit after launch, the copied UI disclosed with its commit (`08192e9`), and rows for the 3 Dec work (rules locked, settlement report, review scores, refunds, For agents, real-event markets) and the 4 Dec work (the evidence advance, the agent on npm, the deployment) | Most of `app/` is the copied NEAR UI. A judge may discount the app's polish. The README says so up front |

**Lowest line: real user and problem (3).** It moves only with people from outside the team (gap 2).

### What each judge is likely to reward or punish

From `research/01`; the identities are inferred.

| Judge | Rewards | Punishes | Our exposure |
|---|---|---|---|
| Solana Foundation privacy lead | An honest trust model, real ZK engineering | Overclaimed anonymity, hidden trust assumptions | One-party ceremony, unaudited, an operator-held committee, an AI judge we run. JUDGE_QA Q7, Q10, Q12 and Q18 must be precise |
| Solflare | An honest trust table, opt-in privacy, mobile | Forcing users out of the wallet | Unlock and deposit happen in the wallet. The app was tested on mobile (Playwright smoke) |
| World | Public books, objective resolution | Opaque state, operator-controlled resolution | Books stay public. Each market shows how it was decided, and its rules are checked against the chain. But the devnet committee is ours (Q10) |
| Phoenix | A business and a distribution path | No user acquisition story | Revenue exists on paper (relayer, venue and parlay fees); perps are v2 (Q25). Agents are a distribution path we can point to, with no outside agent yet |

## Gaps still open before 8 Dec 21:00 UTC, ranked by impact per hour

Impact 1–10 is how many rubric points the fix lifts, counting what it unblocks. Hours are focused work.

| Rank | Gap | Fix | Lifts | Hours | Impact |
|:-:|---|---|---|--:|--:|
| 1 | **No videos** | Record `PITCH_VIDEO.md` (≤ 3:00) and `TECH_VIDEO.md` (≤ 5:00) | How most judges first see the project; the demo line | 5 | 8 |
| 2 | **No outside traction** | Invite traders and agent builders to devnet (the event's channels; the For agents page). Counts are in `FORM.md` (recounted 6 Dec; the README no longer carries them): all 6 depositing wallets of 4 Dec are the team's | Real user and problem 3 → 3.5; real product | 6 | 5 |
| 3 | **The real-event markets close during judging** | Ten close between 4 and 9 Dec; judging runs to 15 Dec (DEVNET.md, RULES). Resolve each closed one (the AI casts one vote; a market needs three voters) so its settlement report is complete. Done on 3 Dec: four more (SOL, ETH, BTC closes and a Kp storm window) close between 19 and 31 Dec | E2E demo; real product | 3 | 5 |
| 4 | **MKT_REFUND not run on devnet** | Run one cancelled market end to end (create, buy, cancel, refund from Portfolio) and record the signatures in DEVNET.md | E2E demo; JUDGE_QA Q8 | 1 | 4 |
| 5 | **Venue stages unreviewed** | The independent review planned in NEAR-PORT R-2 of `veiled_venue` (resolution, turbo, parlays, evidence) and the `veiled` venue-action diff, with fixes | Quality; Q12 | 6 | 4 |
| 6 | **One-key admin; operator-held committee** | Hand both programs' admin and upgrade authority to a multisig. Give the committee distinct signers. Record both in DEVNET.md | Q10, Q16; World and the privacy lead | 2 | 3 |
| 7 | **One-party ceremony** | A multi-party rerun with the kit. It needs a rebuild, upgrades of `veiled` and a re-run of the smoke tests | Q18; the privacy lead | 6 | 4 |
| 8 | **Public RPC outside the services** | The services read Helius since 3 Dec; the keeper, the scripts and browsers still read the public endpoint, which rate-limits (README "Known limits") | Demo reliability during judging | 1 | 2 |
| — | Not before the deadline | Privacy Rings exit; relayer batching and random delays; a compressed nullifier set; perps | Roadmap only. Do not claim them | — | — |

**Closed since the 2 Dec score.** The venue is in the app, and its devnet click-through is recorded (README "What
works today"). The `/risk-disclosure` page no longer carries the NEAR-era items listed in `DOCS-REPORT.md` (checked in
`app/src/pages/RiskDisclosure.tsx` at `e213b02`). The README's Roadmap item 1 and risk R-1 no longer say the venue
is being wired into the app.

## What will lose us points

1. **No outside users.** Devnet only, and every action so far is ours.
2. **The demo line** until the videos are up.
3. **Trust we hold.** The committee keys, the AI judge's key and the admin key are all ours on devnet.
