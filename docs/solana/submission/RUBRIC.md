<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
# Rubric self-score

Scored on 2 Dec 2026 at commit `0c16fa4`, plus the devnet bootstrap and smoke test recorded in `docs/solana/DEVNET.md`
(09:49–09:59 UTC). Scored against the **built project**, not the idea.

**JUDGING WEIGHTS NOT PUBLISHED.** The rules give one question and four things judges look for, with no
percentages (`docs/solana/RULES_2026-12-02.md`). The lines below are scored 1–5 in the rules' own order, with no
weighting. Spark's bounty names "Traction (biggest weight)" and five other criteria, also without percentages. Helius
judges nothing.

## Main track (Solana Foundation; partners World, Phoenix, Solflare)

> "One question: **could this be a real product that people will actually use?** Judges look for a real user and
> problem, a working end-to-end demo, a reason it belongs on Solana, and quality of execution. If you're extending an
> existing project, judges score what you built during the hackathon, so make it clear what's new."

| Rubric line | Now | After the fixes below | Evidence a judge will see | What holds it back |
|---|:-:|:-:|---|---|
| Could this be a real product people will actually use? | **3** | 3.5 | A production web app (Lighthouse 100 on Landing and Markets), a Trust page with the full trust model and limits, an ops runbook, a mainnet gate enforced in code | Devnet only. No users yet. Mainnet needs a ceremony, an audit and a legal review. Nullifier rent (~$0.29 per action) makes the unit economics unproven. The anonymity set is small at launch. |
| A real user and problem | **3** | 3.5 | Radar shows every pm-AMM holder by wallet on live devnet data. The problem evidence (OffMarket, ShieldTX, Bloomberg) is cited with caveats. | No interviews or testers. Insider-trading optics. Radar shows devnet test wallets, not real traders. |
| A working end-to-end demo | **3** | 4.5 | Localnet: the full flow through the real program, relayer, circuit and pm-AMM binary (`scripts/e2e`). Devnet, 2 Dec: initialized; tree 0; Treasury; 2 curated and 5 listed external markets. A scripted deposit → BUY → SELL → WITHDRAW, with explorer links, where the user's key appears only in the deposit and the withdrawal. | **Judges can't click it.** The service runs on the team's machine (`127.0.0.1:18790`), with no public URL and no video. The browser path against the devnet service has not been rehearsed. REDEEM has not run on devnet yet. |
| A reason it belongs on Solana | **4** | 4.5 | One instruction per private action: verify, nullify, pm-AMM CPI and insert. Measured CU (LiteSVM BUY 404,616–415,490, worst 858,447; devnet BUY 679,988) and bytes (devnet 931 / 1,112 of 1,232). The 128-byte proof via the alt_bn128 compression syscalls. The same pm-AMM on mainnet. | Devnet BUY/SELL sit in pm-AMM's slower band (630k–680k CU), which needs explaining. No fee-per-action comparison with a public trade. |
| Quality of execution | **4** | 4.5 | 500 automated tests (circuit 32, vkgen 8, SDK 59, program 86, SDK client 15, services 216, web 54 + 30). The circuit, SDK, program, services and web-unit suites were re-run green on 2 Dec. The review has PoCs, and all six findings are fixed with regression tests. A design system with WCAG contrast. | Single-contributor setup. Unaudited. Stale numbers in some judge-visible copy (gap 4). The devnet admin and upgrade authority is a single key (`DcrXyn…`), and the trust table says "Admin multisig". |
| "Make it clear what's new" | **5** | 5 | README "What's new during the hackathon": 360 files added after `pre-solana-hackathon`, none modified, first commit after launch, reuse disclosed | — |

**Lowest lines: three at 3.** The working end-to-end demo is the cheapest to lift: the private trade works on devnet, but
only through a script on the team's machine. The cheapest move is gap 2: host it, click it through, record it.

### What each judge is likely to reward or punish

From `research/01`; the identities are inferred.

| Judge | Rewards | Punishes | Our exposure |
|---|---|---|---|
| Solana Foundation privacy lead | An honest trust model, real ZK engineering | Overclaimed anonymity, hidden trust assumptions | A single-contributor setup *and* an unaudited program. Q8 must be answered precisely. |
| Solflare | An honest trust table, wallet-friendly opt-in privacy, mobile | Forcing users out of the wallet | Unlock and deposit happen in the wallet. The mobile layout is tested (Playwright mobile). |
| World | Public, auditable books, objective resolution | Opaque state, operator-controlled resolution | Books stay public. Curated markets are admin-resolved, so say so (Q9). |
| Phoenix | A business and a distribution path | No user acquisition story | Revenue exists on paper only, and perps are v2 (Q15) |

## Spark: "Best use of the pm-AMM by PREDICT"

| Criterion | Now | After fixes | Evidence | Gap |
|---|:-:|:-:|---|---|
| Traction (biggest weight) | **1** | 2 | The team's devnet smoke test only: 1 wallet, 3 relayed actions, 0.6 mUSDC of relay fees and 0.07 mUSDC of pm-AMM creator fees into Treasury | Devnet only, no users. Spark judges "real, on-chain results", so devnet numbers will count for little, and a team test counts for nothing. |
| Why the pm-AMM | **4** | 4 | Atomic PDA trading inside the proof-checking instruction, a quote from public state, SELL before expiry, SPL outcome tokens, one claim per market (README, Q12) | No benchmark against LMSR or an order book |
| Narrative | **4** | 4 | "Public markets, private positions": the Solana Foundation's own Privacy Rings line applied to prediction markets | Insider optics |
| Depth of pm-AMM integration | **5** | 5 | CPIs to `swap`, `claim_winnings`, `initialize_market`, `deposit_liquidity` and `resolve_market`. The buy cap reads the pm-AMM vault. Quotes and Radar use `@pm-amm/sdk` math. The spike proved one transaction. | — |
| Product today | **3** | 4 | Localnet e2e. A devnet round trip on 2 curated pm-AMM markets created through Veiled's CPIs, plus 5 listed external markets. The web app on live devnet pm-AMM data. | No public URL; the browser path is not yet rehearsed on devnet |
| Standalone potential | **3** | 3 | A private account for any pm-AMM market, with perps on the same account in v2 | The mainnet gates and the legal limit |
| Eligibility: "public repo and a short demo" | ✗ | ✓ | — | **The repo is private** (gap 1). There is no public demo URL or video yet. |

## Gaps still fixable before 8 Dec 21:00 UTC, ranked by impact per hour

Impact is scored 1–10 by how many rubric points the fix lifts, counting what it unblocks. Hours are focused work.
Eligibility blockers come first whatever their ratio. Everything else is ordered by impact ÷ hours.

| Rank | Gap | Fix | Lifts | Hours | Impact | Per hour |
|:-:|---|---|---|--:|--:|--:|
| 1 | **The repo is private.** The GitHub link is the only link in the form, judges get a 404, and Spark requires a public repo. | Run a full-history secret scan (`gitleaks`), then make `mdlog/veiled-markets-solana` public. Only the user can do this. | Eligibility; every line becomes checkable | 0.5 | 10 | blocker |
| 2 | **Judges can't reach the devnet flow.** The program, markets and a scripted round trip are live on devnet (`DEVNET.md`), but the service runs on `127.0.0.1:18790`, so a judge's browser falls back to the labelled demo pool. | 1. Host the service, and `web/dist` behind `scripts/deploy/serve-web.mjs` (the Cloudflare Tunnel). 2. Open the app in a fresh browser and click deposit → BUY → SELL → WITHDRAW with a non-team wallet; the DEMO banner must be gone. 3. Run REDEEM once a market resolves. The short curated market ended 2 Dec 10:35 UTC, so resolve it with `resolve_curated_market`, then `settle`. 4. Rerun `bootstrap`, because 3 of the 5 external listings end by 4 Dec. | E2E demo 3 → 4.5; Spark product 3 → 4; the videos' wow beat | 3 | 10 | blocker |
| 3 | **The devnet record is not in git.** `docs/solana/DEVNET.md` is untracked, and `scripts/devnet/` is hidden by `/scripts/*` in `.git/info/exclude`. The README and FORM link DEVNET.md, and DEVNET.md's "How to run it again" points at scripts judges cannot see. | Commit `DEVNET.md` and `git add -f scripts/devnet` (not its `node_modules/`, and no key paths). Fix DEVNET.md's line "Four of the five listed markets end within two days": its own table shows three. | E2E demo and execution: the devnet claims become checkable | 0.25 | 4 | 16.0 |
| 4 | **Stale or contradictory numbers in judge-visible copy** | 1. The Landing "Any market" tile contradicts F-05 listing; say "any listed pm-AMM market". 2. The Landing "~113k CU" is a spike figure; use "~100k CU to verify" from `solana/README.md`. 3. PRD §3 gives "0.64M CU typical, 0.91M worst, 979 bytes" (spike); point it to the `solana/README.md` table. 4. `services/api/README.md` says 213 tests; it is 216. 5. POSITIONING says Radar reads mainnet; the web reads devnet. 6. The Radar hero market `EYuVxt…` has resolved, so set `DEVNET_EXAMPLES.heroMarket` to a listed one (`DEVNET.md`). | Execution; avoids "which number is true?" | 0.5 | 3 | 6.0 |
| 5 | **The devnet service runs on the public RPC.** On 2 Dec it hit "429 Connection rate limits exceeded" while indexing the 315 markets (`DEVNET.md`). | Sign up for Helius (user-only: use the email that goes in the form), set `HELIUS_RPC_URL`, re-run `run-service.sh`. Mention Helius only once it is true. | Demo reliability during judging; an honest Helius mention | 0.5 | 3 | 6.0 |
| 6 | **"Admin multisig" is claimed, but on devnet the admin and upgrade authority is one key** (`DcrXyn…`) | Create a Squads multisig on devnet. Hand `Config.admin` to it with `propose_admin` / `accept_admin`, and move the upgrade authority with `solana program set-upgrade-authority`. Record both in DEVNET.md. Or, if there's no time, keep the single-key disclosure in the README and Q3. | Q3 answered with addresses; execution | 1.5 | 3 | 2.0 |
| 7 | **No videos** | Record the pitch (≤ 3:00) and technical (≤ 5:00) videos from `PITCH_VIDEO.md` and `TECH_VIDEO.md`, after gap 2. All five Stocklana winners had both. | How most judges first see the project | 5 | 8 | 1.6 |
| 8 | **Radar opens on devnet test wallets** | The API already serves `?cluster=mainnet` (`services/api/README.md`) and the SDK client takes a cluster. Add a devnet/mainnet toggle on Radar for the opening shot. First check that mainnet pm-AMM has holders worth showing (unverified). | Real user and problem 3 → 3.5; a stronger video hook | 2 | 3 | 1.5 |
| 9 | **Single-contributor setup** | Run the ceremony: at least 3 contributors with the kit, an announced beacon slot about 1 h ahead, `verify`, `finalize`. `initialize` already ran on devnet with the single-contributor key, and `vk.rs` is compiled in, so a ceremony now also means rebuild, program upgrade and a re-run of the devnet smoke test. | Q8; execution 4 → 4.5; the privacy-lead judge | 6 | 5 | 0.8 |
| 10 | **No traction** | Invite traders to devnet (the Spark Telegram, the launch-thread testers). Publish exact counts from the indexer, leaving out team wallets. Never estimate. | Spark traction 1 → 2 | 6 | 3 | 0.5 |
| — | Not before the deadline | Privacy Rings exit rail (~10 h on an alpha SDK); an AI resolver for curated markets; relayer batching and random delays; a compressed nullifier set | Roadmap only. Do not claim them. | — | — | — |

Ranks 7 and 9 are long jobs, but both are worth doing: the videos are how most judges first meet the project, and the ceremony answers the privacy lead's first question. If hours are short, cut 8 and 10 first.

## What will lose us points

1. **A working end-to-end demo (3/5).** The private trade works on devnet, but only through a script on the team's
   machine. Cheapest lift: gaps 2 and 3. Host the app, click it through, and commit `DEVNET.md` with the explorer links.
2. **Spark traction (1/5).** Devnet only, no users. Cheapest lift: publish exact devnet tester counts (team wallets left out) after gap 2. Expect the
   lowest score here regardless.
3. **Real user and problem (3/5).** Radar shows devnet test wallets, and no trader has used it. Cheapest lift: gap 8 (a
   mainnet Radar view for the opening shot), plus one or two devnet testers quoted by name only with their consent.
