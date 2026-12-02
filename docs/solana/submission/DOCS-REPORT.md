# DOCS-REPORT: README and submission package rewrite (W9, branch `port/docs`)

- **Base.** Worktree from `solana` at `33a7052`. Nothing was committed, pushed or deployed.
- **Files edited:** `README.md` and `docs/solana/submission/{FORM,JUDGE_QA,RUBRIC,PITCH_VIDEO,TECH_VIDEO}.md`. This
  report is new.
- **Live data.** Read with GETs on `http://127.0.0.1:18790`, 2 Dec 2026, 22:30–22:45 UTC:
  - `/v1/tree`, `/v1/config`, `/v1/markets?listed=true`;
  - `/v1/venue/markets`, `/v1/venue/rounds`, `/v1/venue/parlay`.
  - `/v1/stats` returned 404.
- **One call outside the allowed API.** Early on I also sent one GET to the keeper's health endpoint
  (`127.0.0.1:18792/health`). It was read-only, but it is outside the API the brief allows, so **nothing from it is
  used in any file**.
- **Re-check.** Every `TODO(...)` left is listed at the end. Re-list them with
  `grep -rn 'TODO(' README.md docs/solana/submission/`.

## Per file

### `README.md` (rewritten)

**What changed.** The 2 Dec README described "private positions on pm-AMM" with `web/` as the app. The rewrite
covers the product as it is on 3 Dec:
- **First screen.** The lead in two sentences, the live demo link, and "Devnet only · unaudited · one-party ceremony".
- **The problem and the user**, from POSITIONING.md.
- **"What works today".** The single per-feature status table: on chain (devnet), in the app (from `FEATURES`), and
  a proof link. Each venue row is marked `TODO(ui)`.
- **How it works.** `veiled` plus the two venues; then short sections on pm-AMM, venue markets, resolution, turbo
  and parlays; then a public-versus-hidden table.
- **Why Solana** (adds the venue CU rows and the devnet parlay) and **Why the pm-AMM** (adds why a second AMM
  exists).
- **What's new during the hackathon**, with git evidence.
- **Traction** (devnet, with `TODO(traction)`).
- **Trust model.** Adds a venue committee row.
- **Security status** and **Known limits and open risks.** Every item the brief listed, plus the rest of the venue
  REPORT's residual risks and NEAR-PORT §6.
- **Roadmap, repository map, how to run, devnet addresses, docs, open-source components, license.**

**Removed claims that are no longer true:**
- `web/` as the app;
- "single-contributor setup" (now a one-party ceremony);
- "the program refuses mainnet" (only the relayer does now);
- "NEAR turbo and parlays are not part of this";
- `TODO(devnet)` placeholders.

**Claims I was unsure about, and their sources:**

| Claim | Source | Note for the reviewer |
|---|---|---|
| The venue transaction links (MKT_CREATE `4wsCs3…`, MKT_BUY `CrS2jM…`, MKT_SELL `g8DTQS…`, LP_ADD `5UabYg…`) | `/v1/tree` leaves (action 11 on market `9fjasR…`; actions 5, 6 and 9 on the smoke market `33nMFd8K…`) | They are not in DEVNET.md. Only the parlay signature is |
| Traction counts: 10 deposits; 29 relayed actions (BUY 9, SELL 5, REDEEM 1, WITHDRAW 5, MKT_CREATE 5, MKT_BUY 1, MKT_SELL 1, LP_ADD 1, PARLAY_BUY 1); 5 distinct pm-AMM markets traded | `/v1/tree`: distinct signatures by `action`, about 22:30 UTC. Re-checked at 22:45 UTC, unchanged | Counted by me from the leaf list. The API has no `/v1/stats` |
| 11 listed pm-AMM markets (3 curated, 2 of them resolved; 8 external) | `/v1/markets?listed=true` | — |
| Venue: 5 markets, 2 trades, 4.688424 mUSDC volume; no votes on any market | `/v1/venue/markets` (`trades`, `volume`, `resolution.total_voters = 0`) | — |
| 10 turbo rounds settled from Pyth, all with no bets, so CANCELLED and closed | `/v1/venue/rounds` at 22:45 UTC: each has a `close_price` and `status: cancelled`; opens 22:20–22:40 UTC | Earlier rounds (from 16:00 UTC) are not in the index, so this undercounts. The README says so |
| Parlay pool 302 mUSDC, exposure 12 mUSDC | `/v1/venue/parlay`; DEVNET.md (300 funded, stake 2, payout 12) | — |
| 881 added + 1 modified files; per-folder added counts (131, 36, 66, 125, 299, 135, 33, 39, 17); copy commit `08192e9` with 263 files; +22,228 / −26,045 | `git diff --name-status pre-solana-hackathon..solana` at `33a7052`; `git show --stat 08192e9`; `git diff --shortstat pre-solana-hackathon:frontend solana:app` | The per-folder counts sum to 881 |
| `docs/near/README-near.md` is identical to the old root README | `git diff pre-solana-hackathon:README.md solana:docs/near/README-near.md` is empty | — |
| Tag `7dab99f` 15 Nov; first Solana commit `98e1e48` at 2 Dec 01:34 UTC; event opened 1 Dec 13:30 UTC | `git log`; `docs/solana/RULES_2026-12-02.md` | — |
| "The program's setup-level check no longer blocks mainnet with the ceremony key" | `solana/programs/veiled/src/crypto.rs:140` (`"ceremony" => matches!(cluster, DEVNET \| MAINNET \| LOCALNET)`) | The relayer still refuses mainnet (`services/api/src/config.ts:226`) |
| "Betting closes for the last fifth of the round" | `/v1/venue/rounds`: `betting_deadline` is 60 s before `close_ts` on a 300 s round | Not stated as a fraction in REPORT |
| Seven invariants V1–V7, one enforced in the venue (V7) | `solana/programs/veiled_venue/REPORT.md` "V1–V7" | — |
| "Settle on use" covers resolution instructions and venue actions 5–10 | `REPORT.md` "Instructions" (resolution) and the `execute` row | — |
| Turbo rails: confidence ≤ price/200, move ≤ baseline/2, Full only | `REPORT.md` "Open and settle rules" | — |
| SDK 154 and API 338 (+10 skipped) tests | `services/api/VENUE-REPORT.md` W3.6 | **The test counts were not re-run.** Each is the latest that its source reports |
| LiteSVM 202 | `docs/solana/DEVNET.md` (v3 ELFs) | — |
| Keeper 88; resolver 70; app 142 + 38 | `services/keeper/README.md`; `services/resolver/README.md`; `app/PORT-REPORT.md` | — |
| Trust table rows | `app/src/pages/Trust.tsx` `TRUST` | **Two additions beyond the app.** The venue committee row comes from DEVNET.md and REPORT. "10 min on devnet" is in Trust.tsx's F-04 row. Neither claims more safety than the app; the committee row adds a trust assumption |
| "AI resolver" | `services/resolver/README.md`, `REPORT.md` | **The brief lists the AI resolver under resolution.** Only AI drafting, review and source check were ported. The NEAR loop that casts bonded votes was not. The README says this under "Not built" |

### `docs/solana/submission/FORM.md` (rewritten)

**What changed.**
- **Mentions of the repo's visibility removed.**
- **Text fields.** Short Description is 274 of 280 characters. Full Description is 4,374 of 5,000, measured by
  script. It now covers the venue, says what was built during the hackathon and what was reused, and states the
  devnet, unaudited and one-party-ceremony limits.
- **Links.** GitHub `https://github.com/mdlog/veiled-markets-solana` and the demo https://veiled.mdloglabs.org.
- **Videos.** `TODO(video)`.
- **Tracks.** The main track and the Spark pm-AMM bounty. The RPC bounties are optional and marked `TODO(user)`.
- **Tech stack.** A new block.
- **Contact and wallet.** `TODO(user)`. No email or handle anywhere.

**Unsure.**
- **The form limits** (280, 5,000, 300, 3 tracks) are carried over from the 2 Dec version, which read them from the
  form's code. I did not re-check them.
- **The 3- and 5-minute video limits** come from `research/01` §4. The rules set none.

### `docs/solana/submission/JUDGE_QA.md` (rewritten)

**What changed.**
- **18 questions.** New ones:
  - Q1, the committee;
  - Q2, relayer censorship;
  - Q3, devnet only;
  - Q4, who the users are;
  - Q12, the turbo settler window;
  - Q13, parlay drain;
  - Q14, why the venue is not in the app;
  - Q15, what is new.
- **Updated for the venue:** Q5, Q7, Q8, Q10, Q11 and Q18.

**Unsure.**
- **"Anyone can submit your valid proof"** (Q2) rests on `transact.rs`: `relayer: Signer` has no address
  constraint. NEAR-PORT §3 K-1 also says "`transact` is permissionless". I did not find a test of a non-relayer
  signer.
- **The IP logging line** comes from `services/api/README.md`, section "Configure" ("IPs are used in memory for
  rate limits and never stored").
- **The OffMarket, ShieldTX and Bloomberg figures** come from `research/02`, with the caveats it gives.

### `docs/solana/submission/RUBRIC.md` (rewritten)

**What changed.**
- **Scores.** The main-track lines and every Spark criterion are scored against the current state.
- **Spark traction** stays at 1/5.
- **Gaps.** A ranked gap table adds:
  - the venue not being in the app;
  - the unrecorded devnet click-through;
  - the `/risk-disclosure` page;
  - the unreviewed venue stages;
  - the one-key admin.

### `docs/solana/submission/PITCH_VIDEO.md` and `TECH_VIDEO.md` (rewritten)

**What changed.**
- **Where the scenes come from.** Every scene can be recorded from the live site, its read-only `/v1` API, the
  explorer, or the public GitHub repo.
- **Labels.** The UI labels are taken from the app's source:
  - **Unlock private balance**, **Trade privately** and **Buy YES privately**;
  - the progress steps;
  - **What the chain shows** / **What only you see**;
  - **Find the wallet** and **Recipient (fixed)**.
- **The venue.** It is shown on the explorer and through the API, with `TODO(ui)` alternatives for when the flags turn
  on.
- **Narration length.** Counted by script: 357 words for the pitch (about 2:23) and 673 for the technical video
  (about 4:29).

**Unsure.**
- **Recording markets and buy caps** were read from `/v1/markets?listed=true` at 22:41 UTC. They change, and the
  checklist says to re-read them.
- **Explorer decoding.** I did not check that the explorer decodes the venue's Anchor accounts. Shot 9 therefore
  shows the 4-outcome market through the live API page instead.
- **The app's flow has not been clicked on devnet.** No take has been rehearsed. `app/PORT-REPORT.md` §2 says the
  live devnet flow was not run. Both scripts mark this.

## Found in the sources, for their owners (not edited: outside my files)

1. **`app/src/pages/RiskDisclosure.tsx`** still has NEAR-era text that contradicts the Solana build:
   - turbo described with "operator trust" and CoinGecko prices (it is Pyth, read on chain);
   - the note key "cached in localStorage" (Trust and Unlock say keys are never stored);
   - "one voter is enough", "5-member committee", "1 hour on testnet" (devnet has 3 members, quorum 2);
   - "fees changeable at any time" (they are timelocked);
   - "Account Registration";
   - "Two-Step Trades" (auto top-up).

   RUBRIC gap 4 tracks this.
2. **`app/src/pages/Trust.tsx`** has no venue committee row, and its admin row says "upgrade the program"
   (singular). The README adds the committee row.
3. **`docs/solana/ARCHITECTURE.md` §10** ("Trusted setup and keys") says the upgrade authority and `Config.admin` are
   "a Squads multisig on devnet". DEVNET.md and Trust.tsx say the
   admin is one key.
4. **`docs/solana/DEVNET.md` mixes dates.** Some entries are dated "3 Dec" (local time, WITA) beside UTC times on
   2 Dec. One example: "Upgraded 3 Dec to e04dc17 … then on 2 Dec (UTC) to the parlay build". The README uses UTC
   dates throughout.
5. **`app/src/components/solana/primitives.tsx` `SetupBadge`** still says "Single-contributor setup", but it renders
   only when `SETUP_LEVEL` is not `ceremony`. That is harmless now; worth a word change if the level is ever reset.

## Every `TODO(...)` left

| Marker | Where | What closes it |
|---|---|---|
| `TODO(ui)` | README "What works today": the venue markets, venue trading, liquidity, resolution, AI helper, turbo and parlays rows, and the devnet click-through note below the table; FORM "Before pasting"; JUDGE_QA intro and Q14; RUBRIC header, "A working end-to-end demo", "Product today", gap 1; PITCH_VIDEO intro, hard rules, shot 9, alternative shot 9; TECH_VIDEO intro | Flip each cell when its `FEATURES` flag is on at the live site; record `app/tests/e2e/devnet.spec.ts` signatures in DEVNET.md |
| `TODO(video)` | README facts table (×2); FORM links (×2), Spark eligibility, Step 5 checklist, formal requirements; RUBRIC (demo line, product today, eligibility); PITCH_VIDEO and TECH_VIDEO rehearsal logs | Record, upload, paste the URLs |
| `TODO(traction)` | README "Traction"; FORM Full Description "Traction"; JUDGE_QA Q4; RUBRIC Spark traction | Final counts at submission, team wallets left out (method in FORM) |
| `TODO(user)` | FORM: judges' contact, linked wallet (Step 3, Step 5, formal requirements), RPC bounty decision; PITCH_VIDEO: a Helius key if devnet RPC rate-limits | Only the user can do these |
