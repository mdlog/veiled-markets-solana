# DOCS-REPORT: the submission package

Three passes so far. The 4 Dec pass synced the package with the rewritten README; the 3 Dec pass brought it in line
with the venue-only app; the 2 Dec pass (W9) wrote the README and the package for the first time.

Re-list every placeholder with `grep -rn 'TODO(' README.md docs/solana/submission/`.

## 4 Dec (UTC): synced with the rewritten README

- **Base.** `solana` after `b4c6359`, whose README was rewritten to a standard structure with the facts of 4 Dec.
- **Counts re-read** on 4 Dec about 16:15 UTC: `/v1/tree` (one per signature and action), `/v1/venue/markets`,
  `/v1/venue/rounds`, `/v1/venue/parlay`, and the signers of each deposit transaction. 32 deposits from 6 wallets, all
  the team's (3 test keys, the lead's wallet, 2 agent-test wallets); 122 relayed actions; 908 turbo rounds.
- **Tests re-run** for the unit suites (app 338, SDK 239, API 412, keeper 119, resolver 90); Playwright 59 listed;
  LiteSVM 215+ (215 at `d08a320`, not re-run).
- **FORM.** Traction line filled; Yes/No markets; the evidence advance; the agent on npm; the tech line (SQLite or
  Postgres, Claude Sonnet 5.5, Railway); the README section names; the linked wallet marked done (seen on 2 Dec). The
  Full Description is 4,944 characters (4,986 if line breaks count twice).
- **JUDGE_QA, RUBRIC, TECH_VIDEO.** New counts; renamed README sections ("Security", "The problem"); the rubric's
  stale-README gap closed. Scores unchanged.

## 3 Dec: venue-only, after the pm-AMM sunset (branch `sunset/sub`)

- **Base.** `solana` at `e213b02`, whose README already describes the sunset.
- **Files edited:** `docs/solana/submission/{FORM,JUDGE_QA,RUBRIC,PITCH_VIDEO,TECH_VIDEO,DOCS-REPORT}.md`.
- **Sources.** The README ("What works today", "How it works", "Why the pm-AMM, and why the app sunset it", "What's
  new during the hackathon", "Traction", "Trust model", "Known limits"); `docs/solana/DEVNET.md` (the real-event
  markets, the evidence and resolution runs, "Service"); `docs/solana/RULES_2026-12-02.md`. The UI labels in the
  video scripts were read from `app/src/`. One read-only GET of `/v1/venue/markets` on the local API confirmed the
  list (the 10 real-event markets, the 2 settled ones of 3 Dec, and 2 older demo markets); no number from it is used.

### Per file

- **`FORM.md`.**
  - Short Description (267 / 280) and Full Description (4,899 / 5,000) rewritten for the venue with the resolution
    wedge: real-event markets, rules locked, the AI review and its refusals, evidence pots, the AI's bonded vote, the
    settlement report, refunds, For agents, and one paragraph on why pm-AMM left the app.
  - Step 4: **no bounty track is entered.** Spark's pm-AMM bounty is dropped as the team's decision of 3 Dec (its
    "core part of the product" rule also no longer holds). Helius and OrbitFlare are free-RPC perks, not tracks; the
    Full Description says once that the devnet services read the chain through a Helius RPC.
  - Traction method moved to venue counts. Checklist: leave Bounty Tracks empty; recount after the traction line;
    check what judges see on closed markets.
- **`JUDGE_QA.md`.** 25 questions. New: why drop pm-AMM (Q1), pm-AMM shares still held (Q2), the rules-locked
  check (Q3), the settlement report (Q4), the AI review and its refusals (Q5), evidence-pot payouts (Q6), the AI judge
  and voter (Q7), refunds (Q8), agents (Q9). Rewritten for the venue: the committee (now with the 3 Dec run), users,
  mixer, insider trading, freezes, creator rugs, turbo (a bet ran in the app), parlays, what's new, revenue (the
  pm-AMM creator fee removed). Removed: the Spark Q&A, "why aren't markets in the app", the pm-AMM entries row.
- **`RUBRIC.md`.** Re-scored at `e213b02`: real product 3.5, real user and problem 3, demo 4, Solana 4, execution 4,
  what's new 4.5. The Spark table is replaced by one line (not entered). New ranked gaps: the real-event markets close
  during judging, MKT_REFUND not run on devnet, stale README lines. Closed: the venue in the app, the click-through,
  `/risk-disclosure`.
- **`PITCH_VIDEO.md`.** New 12-shot script (385 words, cut to 2:50): a settled market's Settlement report as the hook,
  the market list, Rules locked, a private buy with the explorer check, the evidence pot, the AI's vote, the AI review,
  a Portfolio refund (optional), For agents, Trust. pm-AMM and Radar are not shown.
- **`TECH_VIDEO.md`.** New 12-shot script (690 words, cut to 4:50): the circuit, `transact`, V1–V7, `rules-lock.ts`,
  the evidence pots and the Brier payout, the AI vote and the settlement report, `venue-refund.ts`, CU, the review
  and the limits. pm-AMM is one line of history in shot 1.

### Claims to check

| Claim | Where | Source | Note |
|---|---|---|---|
| Helius and OrbitFlare are perks marked "Nothing to judge here" | FORM Step 4 | The coordinator's re-read of the event page on 3 Dec | **Not in `RULES_2026-12-02.md`**, which lists them as bounties. Update the rules snapshot |
| The market id is the hash's low 63 bits | JUDGE_QA Q3 (not in the Say), TECH_VIDEO shot 5 | `app/src/lib/solana/rules-lock.ts` | The README says only "and with the market id" |
| The create proof binds a hash of "the question, outcomes, rules and source" | TECH_VIDEO shot 5 | README "Private creation" (the metadata hash); `rules-lock.ts` (what the hash covers) | — |
| The AI review runs off chain; the program does not check it | JUDGE_QA Q5; FORM ("The app creates a market … only if") | README "AI review" row ("Off chain") | The Full Description says "the app", not "a market", on purpose |
| A committee that misses its deadline ends in a cancel | JUDGE_QA Q8 | `solana/programs/veiled_venue/REPORT.md` state machine, row 3c | Not in the README |
| The evidence pots have no review on record | JUDGE_QA Q12; RUBRIC | No review document mentions them | The README names only the resolution, turbo and parlay stages |
| The `/risk-disclosure` NEAR-era items are gone | RUBRIC "Closed" | `grep` of `app/src/pages/RiskDisclosure.tsx` at `e213b02` | — |
| UI labels (Settlement report steps, Rules locked on chain, the five review labels, For agents sections, the refund line) | PITCH_VIDEO, TECH_VIDEO | `app/src/lib/solana/settlement-report.ts`, `LockedRules.tsx`, `AiReviewPanel.tsx`, `Agents.tsx`, `PrivateAccount.tsx` | Other sunset branches may change copy; re-check on the recording day |
| The settled market shows a **Resolve** tab with the AI's vote | PITCH_VIDEO shot 7 | README "AI resolver" row | Not checked on a settled market; the script has a fallback |

## 2 Dec: the first rewrite (W9, branch `port/docs`)

- **Base.** `solana` at `33a7052`. Files: `README.md` and the five submission files; this report was new.
- **Live data.** GETs on `http://127.0.0.1:18790`, 2 Dec 2026, 22:30–22:45 UTC: `/v1/tree`, `/v1/config`,
  `/v1/markets?listed=true`, `/v1/venue/markets`, `/v1/venue/rounds`, `/v1/venue/parlay`. `/v1/stats` returned 404.
  One read-only GET to the keeper's health endpoint (`127.0.0.1:18792/health`) was outside the allowed API; nothing
  from it was used.
- **What it did.** It rewrote the README around "What works today", added the venue, "What's new during the
  hackathon" with git evidence, Traction, the trust model, Security status and Known limits, and wrote the first
  form text, judge Q&A, rubric and video scripts. At that time the app ran on pm-AMM and the venue was on chain only;
  the 3 Dec pass above replaces that framing.

**Claims from that pass that the README still relies on:**

| Claim | Source | Note |
|---|---|---|
| The venue transaction links (MKT_CREATE `4wsCs3…`, MKT_BUY `CrS2jM…`, MKT_SELL `g8DTQS…`, LP_ADD `5UabYg…`) | `/v1/tree` leaves (action 11 on market `9fjasR…`; actions 5, 6 and 9 on the smoke market `33nMFd8K…`) | Not in DEVNET.md |
| Traction: 10 deposits; 29 relayed actions (BUY 9, SELL 5, REDEEM 1, WITHDRAW 5, MKT_CREATE 5, MKT_BUY 1, MKT_SELL 1, LP_ADD 1, PARLAY_BUY 1) | `/v1/tree`, distinct signatures by `action`, about 22:30 UTC; unchanged at 22:45 | Counted by hand; the API has no `/v1/stats` |
| Venue: 5 markets, 2 trades, 4.688424 mUSDC; parlay pool 302 mUSDC, exposure 12 | `/v1/venue/markets`, `/v1/venue/parlay` | 2 Dec counts; the README dates them |
| 10 turbo rounds settled from Pyth, all with no bets | `/v1/venue/rounds` at 22:45 UTC | Earlier rounds are not in the index, so this undercounts |
| 881 added + 1 modified files; the copy commit `08192e9` with 263 files; +22,228 / −26,045 | `git diff --name-status pre-solana-hackathon..solana` at `33a7052`; `git show --stat 08192e9` | — |
| Tag `7dab99f` 15 Nov; first Solana commit `98e1e48` at 2 Dec 01:34 UTC; event opened 1 Dec 13:30 UTC | `git log`; RULES | — |
| "The program's setup-level check no longer blocks mainnet with the ceremony key" | `solana/programs/veiled/src/crypto.rs` | The relayer still refuses mainnet (`services/api/src/config.ts`) |
| Test counts (SDK 154, API 338, LiteSVM 202, keeper 88, resolver 70, app 142 + 38, circuit 32 + 8) | Each package's latest report | Not re-run at one commit |
| "Anyone can submit your valid proof" (JUDGE_QA Q11) | `transact.rs`: `relayer: Signer` has no address constraint | No test of a non-relayer signer found |

## Found in the sources, for their owners (not edited: outside these files)

1. **README, stale since 3 Dec.**
   - Roadmap item 1, "Wire the venue into the app", and risk R-1, "the venue UI is still being wired": the venue is in
     the app.
   - The facts table's Cluster row calls mUSDC "the test dollar of pm-AMM's devnet". The sunset brief asks for "a
     devnet test dollar". `app/src/pages/FAQ.tsx` says "pm-AMM's test dollar" too.
   - "Why Solana" opens with "The liquidity is already here. pm-AMM … Veiled is a private account on top of that
     public liquidity", which no longer describes the app.
   - "The problem and the user" says Radar "does exactly this on live devnet data"; Radar is hidden in the release
     build.
   - The `TODO(traction)` asks for "volume and fees on pm-AMM"; the venue counts now matter more (FORM gives a
     method).
   - "What works today", venue markets row: "Yes: 5 markets" is the 2 Dec count.
2. **`docs/solana/DEVNET.md` line 4** says the service "is not publicly hosted yet", but the README links live
   receipts at `https://veiledmarkets.xyz/v1/…`.
3. **`docs/solana/RULES_2026-12-02.md`** lists the Helius and OrbitFlare RPC offers as bounties. Per the coordinator,
   the event page re-read on 3 Dec marks them as perks with "Nothing to judge here".
4. **`docs/solana/ARCHITECTURE.md` §10** mentions Squads for mainnet only now; DEVNET.md and Trust.tsx agree the
   devnet admin is one key. Resolved since 2 Dec, as are the `/risk-disclosure` text, Trust.tsx's committee row and
   DEVNET.md's mixed dates.
5. **`app/src/components/solana/primitives.tsx` `SetupBadge`** still says "Single-contributor setup". It renders only
   when `SETUP_LEVEL` is not `ceremony`, so it is harmless now.

## Every `TODO(...)` left

| Marker | Where | What closes it |
|---|---|---|
| `TODO(video)` | README "Hackathon submission" (an HTML comment); FORM links (×2), Step 5 checklist, formal requirements; RUBRIC demo line; PITCH_VIDEO and TECH_VIDEO rehearsal logs | Record, upload, paste the URLs |
| `TODO(traction)` | README "Traction" (an HTML comment); FORM, above the Full Description; JUDGE_QA Q13 | Recount at submission, team wallets left out (method in FORM); the numbers of 4 Dec are already in |
| `TODO(user)` | FORM: the judges' contact (Step 3, Step 5, formal requirements) | Only the user can do this |
