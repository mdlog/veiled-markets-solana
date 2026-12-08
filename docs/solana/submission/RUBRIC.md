# Rubric self-score

Scored on the **built project**, not the idea, at `solana` commit `e213b02` (3 Dec 2026): the venue-only app, after
the pm-AMM sunset. Re-checked against the README of 4 Dec 2026 (UTC), and again at `7d25d3c` (7 Dec 2026, 00:59 UTC),
after the economics stage, CI, market standards, crowd launches, turbo on Chainlink, the team voters and the agent
leaderboard. The scores did not change: those add product and execution, but the lines that hold each score down (no
outside users, no video, no audit, keys we hold) are still open. Feature status comes from the README's
[What works today](../../../README.md#what-works-today) table. Re-score when that table changes.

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
| Could this be a real product people will actually use? | **3.5** | 4 | A public app (https://veiledmarkets.xyz) on live devnet with one wedge: resolution you can check. Real-event markets that settle within days, the first 14 opened at the AI forecast with an evidence pot. The rules locked on chain, an AI review and seven market standards before a market opens, a bonded AI vote with a receipt, a settlement report, refunds. Closed markets no longer need a person to vote: the keeper's AI and team voters vote, finalize and claim. Crowd-seeded launches, turbo on SOL, BTC, ETH and LINK from Chainlink, multis. A For agents page, the `veiled-agent` CLI on npm (0.4.0) and an agent leaderboard. A Trust page with the limits. Services on Railway, not on one machine | Devnet only. No outside users we count. Mainnet needs a multi-party ceremony, an audit and a legal review. Nullifier rent makes unit economics unproven. Small anonymity set. On devnet the third vote and the committee are keys we hold |
| A real user and problem | **3** | 3.5 | Two problems a judge can see: positions are public by wallet (README, with the Radar screenshot), and a trader cannot always check how a market was decided. Problem evidence (OffMarket, ShieldTX, Bloomberg) cited with caveats (`research/02`). Who decides the outcome, set beside Trueo and Polymarket with links to their code (`COMPARISON.md`) | No interviews or testers. Radar is hidden since the sunset, so the public-position problem is shown by a screenshot, not live. Insider-trading optics (JUDGE_QA Q15) |
| A working end-to-end demo | **4** | 4.5 | Every venue feature in the release build was run through the UI on devnet (`venue-devnet.spec.ts`, the turbo and multi specs), with the wallet absent from each relayed transaction. Resolution end to end on 3 Dec: votes, a dispute, the committee, settle, bond claims, private REDEEM and LP_WITHDRAW. Evidence end to end: four items judged, the AI's bonded vote, claims. The first crowd launch graduated on devnet on 6 Dec at 47.62 % Yes. On 7 Dec a market settled through the keeper: the AI's vote, a second reading, two team votes (JUDGE_QA Q4) | Videos: [pitch](https://youtu.be/HsSBTkabpTw) and [technical](https://youtu.be/ndXHzJf9XcA), 8 Dec. MKT_REFUND is tested in LiteSVM, not run on devnet. No multi claim yet (the legs have not resolved). The first launch ran from a script |
| A reason it belongs on Solana | **4** | 4.5 | One instruction per private action (verify, nullify, CPI, insert). Measured CU and bytes for every action (CI run of 5 Dec), under the 1,232-byte packet. A 128-byte compressed proof. Chainlink Data Feeds read on chain for turbo, the account's owner picking the parser (Chainlink or Pyth). The rules check reads the Market account straight from the Solana RPC | No fee comparison with a public trade |
| Quality of execution | **4** | 4.5 | Tests (README "Tests", 6 Dec): LiteSVM 270 on both programs, program crates 37, services API 534, SDK 308, keeper 195, resolver 106, app 807 unit + 45 Playwright, circuit 32 + 8. CI runs every suite on each push, and publishes the SDK with npm provenance. A review with a PoC per finding, all six fixed. 2,400 shared FPMM vectors between Rust and TypeScript. A ceremony with a verified transcript. Every evidence forecast on chain with a receipt hash. A build that refuses credential-like variables, and a scan of the live site that found no key in the browser | Unaudited. One-party ceremony. Devnet admin is one key; the committee is operator-held; the AI judge and the team voters are keys we run. The venue's resolution, turbo, multi, evidence, economics and launch stages and the Chainlink reader have no review on record beyond tests |
| "Make it clear what's new" | **4.5** | 5 | README "What's new during the hackathon": tag `pre-solana-hackathon`, first commit after launch, the copied UI disclosed with its commit (`08192e9`), and dated rows for the work of 3 Dec (rules locked, settlement report, review scores, refunds, For agents, real-event markets), 4 Dec (the evidence advance, the agent on npm, the deployment), 5 Dec (economics, CI, handles) and 6 Dec (standards, launches, Chainlink, the app day to day, voters and agents), each with its commits | Most of `app/` is the copied NEAR UI. A judge may discount the app's polish. The README says so up front |

**Lowest line: real user and problem (3).** It moves only with people from outside the team (gap 2).

### What each judge is likely to reward or punish

From `research/01`; the identities are inferred.

| Judge | Rewards | Punishes | Our exposure |
|---|---|---|---|
| Solana Foundation privacy lead | An honest trust model, real ZK engineering | Overclaimed anonymity, hidden trust assumptions | One-party ceremony, unaudited, an operator-held committee, an AI judge and team voters we run. JUDGE_QA Q7, Q10, Q12, Q18 and Q26 must be precise |
| Solflare | An honest trust table, opt-in privacy, mobile | Forcing users out of the wallet | Unlock and deposit happen in the wallet. The app was tested on mobile (Playwright smoke) |
| World | Public books, objective resolution | Opaque state, operator-controlled resolution | Books stay public. Each market shows how it was decided, and its rules are checked against the chain; `COMPARISON.md` sets this beside Trueo and Polymarket (Q29). But on devnet the committee is ours (Q10), and team keys often cast the second and third votes (Q26) |
| Phoenix | A business and a distribution path | No user acquisition story | Revenue exists on paper (relayer, venue, turbo and multi fees; `ECONOMICS.md`); perps are v2 (Q25). Agents are a distribution path we can point to (the npm package, the leaderboard), with no outside agent we know of |

## Gaps still open before 8 Dec 21:00 UTC, ranked by impact per hour

Impact 1–10 is how many rubric points the fix lifts, counting what it unblocks. Hours are focused work.

| Rank | Gap | Fix | Lifts | Hours | Impact |
|:-:|---|---|---|--:|--:|
| 1 | **No videos** | Record `PITCH_VIDEO.md` (≤ 3:00) and `TECH_VIDEO.md` (≤ 5:00); both scripts were brought up to the app of 7 Dec | How most judges first see the project; the demo line | 5 | 8 |
| 2 | **No outside traction** | Invite traders and agent builders to devnet (the event's channels; the For agents page). Counts are in `FORM.md` (recounted 6 Dec; the README no longer carries them): all 6 depositing wallets of 4 Dec are the team's | Real user and problem 3 → 3.5; real product | 6 | 5 |
| 3 | **MKT_REFUND not run on devnet** | Run one cancelled market end to end (create, buy, cancel, refund from Portfolio) and record the signatures in DEVNET.md | E2E demo; JUDGE_QA Q8 | 1 | 4 |
| 4 | **Venue stages unreviewed** | The independent review planned in NEAR-PORT R-2 of `veiled_venue` (resolution, turbo, multis, evidence, economics, launches, the Chainlink reader) and the `veiled` venue-action diff, with fixes | Quality; Q12 | 6 | 4 |
| 5 | **Keys we hold: one-key admin, operator-held committee, team voters** | Hand both programs' admin and upgrade authority to a multisig. Give the committee distinct signers. Record both in DEVNET.md. Outside voters, so the team keys stop filling the quorum, need people, not hours (gap 2) | Q10, Q16, Q26; World and the privacy lead | 2 | 3 |
| 6 | **One-party ceremony** | A multi-party rerun with the kit. It needs a rebuild, upgrades of `veiled` and a re-run of the smoke tests | Q18; the privacy lead | 6 | 4 |
| 7 | **Public RPC outside the services** | The services read Helius since 3 Dec; the keeper, the scripts and browsers still read the public endpoint, which rate-limits (README "Known limits") | Demo reliability during judging | 1 | 2 |
| — | Not before the deadline | Privacy Rings exit; relayer batching and random delays; a compressed nullifier set; perps | Roadmap only. Do not claim them | — | — |

**Closed since the 2 Dec score.** The venue is in the app, and its devnet click-through is recorded (README "What
works today"). The `/risk-disclosure` page no longer carries the NEAR-era items listed in `DOCS-REPORT.md` (checked in
`app/src/pages/RiskDisclosure.tsx` at `e213b02`). The README's Roadmap item 1 and risk R-1 no longer say the venue
is being wired into the app.

**Closed since 4 Dec.**
- *The real-event markets close during judging* (was rank 3). Since 6 Dec 21:21 UTC the keeper's AI and team voters
  take every closed listed market, with a last call in the final 3 hours before its resolution deadline, so no one has
  to vote by hand. New markets close as late as 31 Dec. What remains is that the team's keys fill the quorum (rank 5).
- *Turbo skipped boundaries on slow Pyth devnet accounts.* Since 6 Dec 07:50 UTC rounds read Chainlink Data Feeds
  (about every 3 s on devnet) on SOL, BTC, ETH and LINK, and one price ends a round and starts the next (NEAR-PORT R-4
  eased).
- *Multi caps were per ticket only.* Since 5 Dec each leg market has an aggregate exposure cap and each leg a house
  margin.
- *No CI.* Since 5 Dec GitHub Actions runs every suite on each push and publishes the SDK with npm provenance.

## What will lose us points

1. **No outside users.** Devnet only, and nearly every action so far is ours.
2. **The demo line** until the videos are up.
3. **Trust we hold.** The committee keys, the AI judge's key, the team voter keys and the admin key are all ours on
   devnet.
