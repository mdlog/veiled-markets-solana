# Pitch video: shots and narration (target 2:55, hard limit 3:00)

- **Why 3:00.** The rules set no video length. We use the limits that the winners of the platform's previous event
  worked to: 3:00 for the pitch, 5:00 for the technical video (`docs/solana/research/01-judges-organizer.md` §4).
- **The first 15 seconds.** Judges skim, so they must show the wedge on screen, not a title card: a settled market's
  **Settlement report**.
- **Where it is recorded.** Every shot comes from the live site, https://veiled.mdloglabs.org, or from the Solana
  Explorer on devnet.
- **What it shows.** The venue-only app of 3 Dec: real-event markets, the rules locked on chain, a private trade, the
  evidence pot, the AI's bonded vote, the AI review, the settlement report, a Portfolio refund and the For agents
  page. pm-AMM markets are no longer listed, and Radar is hidden; neither appears.
- **Feature status.** It comes from the README's [What works today](../../../README.md#what-works-today) table.
- **Pace.** About 150 words a minute. Each shot shows its word count.

## Hard rules

- **Shot 5 must be real devnet.** That means a relayer-signed `transact` on `DUq696…Ss4i`. If the app shows the
  yellow DEMO banner, or a receipt reads "simulated (demo pool)", the take is unusable. The path is proven: the app's
  venue buy [`3bg5U5…`](https://explorer.solana.com/tx/3bg5U54q8AfxtwyVTuvrF5G5vcdsup2PzmCtyzZcotDwUXcj3u4FUpXDZhBVfQpE1Fy81UcfRNm9YaWFpan7sf8G?cluster=devnet)
  (README "What works today").
- **Words we never say:** "anonymous", "untraceable", "audited", "mainnet", "users" (we have none outside the team),
  "trustless", and "the AI decides" or "the AI resolves". The AI casts one bonded vote of the three a market needs.

## Before recording

- [ ] **The live site is on the real engine.** Open https://veiled.mdloglabs.org/v1/config. It must show
  `"deployed": true` and the relayer enabled, and the app must show no DEMO banner.
- [ ] **A recording wallet** (Phantom or Solflare) on devnet.
  - It must not be the admin, relayer, keeper, screening or AI judge key (`2W4b5V…`).
  - It needs a little devnet SOL for the deposit fee.
  - It needs about 30 mUSDC: after unlocking, **Get test mUSDC** on Portfolio asks the devnet faucet (`/faq`).
- [ ] **The settled market for shots 1, 6 and 7:** `/market/3046565608907295194`, "Will SOL be above $67 at 07:40 UTC
  on 3 December 2026?". Its evidence texts and receipts are public since the cutoff, and the AI voted on it. Backup for
  shot 1: `/market/3130699985079955038`, which went through a dispute and the committee (DEVNET.md).
- [ ] **A trading market for shots 4–5.** The 10 real-event markets close between 4 and 9 Dec (DEVNET.md, "Real-event
  markets"). Primary: the Fed market `8877569551314935789` (closes 9 Dec 18:00 UTC). Backup: the Bank of Canada market
  `5556459122724637314` (9 Dec 13:45 UTC). Check the list on the day.
- [ ] **Record shot 3 early.** The market list looks best while most real-event markets still trade.
- [ ] **"Describe it to AI" for shot 8.** It shows only while the resolver has a model key (`app/.env.production`
  notes `/ai/health`). Check `/create` on the day.
- [ ] **The refund for shot 9.** It needs a cancelled venue market where the recording wallet holds a position.
  MKT_REFUND has not yet run on devnet (README). If there is none on the day, cut shot 9 and give its seconds to
  shot 6.
- [ ] **Space the deposit and the trade.** If the pool sees no other activity, explorer timing alone links your
  deposit to your trade, which undercuts the claim on camera. Deposit, then wait several minutes before the buy.
- [ ] **Warm up.** Open every route once and run one proof, so the proving key is cached.
- [ ] **Capture setup.** 1440 × 900, browser zoom 110 %, notifications off, bookmarks bar hidden.
- [ ] **Backup take.** Record the whole flow once as a raw screen capture before the narrated take.

## Shots

| # | Time | Screen (route, exact action) | Narration (spoken) | Source |
|---|---|---|---|---|
| 1 | 0:00–0:16 | `/market/3046565608907295194` → **Settlement report** tab. Scroll the steps slowly: "Market opened, rules locked", "Evidence pot", "Trading closes", "AI resolver votes", "Bonded votes counted", "Dispute window", "Settled", "Bonds returned". Hover one transaction link. | "Who decided this market, and can you check it? Here every step is on the page: the rules it was locked to, the evidence, the AI's vote, the bonded votes and the settlement. Each one links its transaction." (38) | Real devnet; DEVNET.md "Evidence pots and the AI resolver" |
| 2 | 0:16–0:26 | `/` hero: "Predict freely. Bet privately." | "Veiled is a prediction market on Solana. Your positions are private. How each market is decided is public, and you can check it." (23) | — |
| 3 | 0:26–0:38 | **Launch app** → the market list. Slow pan over the real-event markets: US payrolls, Nvidia, a geomagnetic storm, Slovenia's referendum, the Rhine, the ECB, Bank of Canada and Fed rates. | "These are real events that settle within days: jobs numbers, a referendum's turnout, central-bank rates. Each opened at an AI forecast, and each has an evidence pot." (27) | DEVNET.md "Real-event markets, opened at the AI forecast" |
| 4 | 0:38–0:55 | The trading market → **Rules** tab: the **Rules locked on chain** card, open, with the resolution schedule. | "Before I trade, my browser hashes the rules on this page and checks them against the hash stored on the market's account on Solana. If one word changed, this card would say the rules do not match the chain." (39) | README "Before a trade: the rules locked on chain"; `LockedRules.tsx` |
| 5 | 0:55–1:17 | Connect the wallet → **Unlock private balance** (the sign-message popup, no transaction) → **Deposit** (cut the wait) → back on the market, a private buy → the proof progress → the receipt. Open its explorer link: one signer, the relayer `WryP7s…`; scroll the accounts: no user wallet. | "Connect, and sign one message: no transaction. Deposit once. That part is public on purpose, screened and capped. After that, my browser proves each trade and a relayer submits it. On the explorer the only signer is the relayer. My wallet isn't there." (43) | **Real devnet**. The path was proven by the app's buy `3bg5U5…` |
| 6 | 1:17–1:42 | `/market/3046565608907295194` → **AI forecast and evidence**: the forecast path, then the items: "new information" (50 % → 66 %), "duplicate of #0", and the item that moved the forecast toward No (90 % → 27 %). | "Anyone, usually an AI agent, can send a dated, sourced fact. Only its hash goes on chain first, so its place in line is fixed. An AI judge moves the public forecast item by item, and the program pays each fact by how far it moved the forecast toward the real outcome. A restatement is marked duplicate and earns nothing." (60) | DEVNET.md, the four items and their claims |
| 7 | 1:42–1:59 | The same market → **Resolve**: the AI's vote, its confidence, its reasoning and the receipt link. Open the receipt. | "When trading closed, the AI waited for the deciding price, then cast a bonded vote for No at ninety-seven percent confidence, with a public receipt of what it read. It is one of three voters, and anyone can dispute it." (40) | DEVNET.md: declined at 07:30, voted No at 0.97; README "AI resolver" row |
| 8 | 1:59–2:19 | `/create` → **Describe it to AI** → type one sentence → the draft → the AI review: **Clarity**, **Verifiability**, **Timing**, **Source**, **Manipulation resistance**, and the duplicate check. Do not submit. | "Anyone can create a market, privately. Describe it in a sentence and the AI drafts the question, rules and source. Then it scores it on five lines, including manipulation and insider risk, and checks for duplicates. It has refused a chess market and a Swiss election market." (47) | README "AI review" row; DEVNET.md (the refused specs) |
| 9 | 2:19–2:26 | `/portfolio`: a position on a cancelled market, "Cancelled: refund …", and its **Claim** button. Optional (see the checklist). | "If a market is cancelled, Portfolio shows what each position gets back before you claim it." (16) | README "Refunds on a cancelled market" |
| 10 | 2:26–2:36 | `/agents`: **For agents** → **Start in one command** (the `curl` line) → **Give your agent the skill**. | "Agents get their own page: one command to read the open pots, and a skill file to send evidence and claim." (21) | README facts table, "For AI agents" |
| 11 | 2:36–2:46 | `/trust`: the trust table, **Not audited.**, and the "Devnet only" limit. | "And we say what isn't done: devnet only, no audit, a one-party setup, and our own keys on the committee and the AI judge." (24) | `app/src/pages/Trust.tsx`; README "Known limits" |
| 12 | 2:46–2:50 | End card: "Veiled. Private positions. Resolution you can check." Below: the demo URL, the GitHub URL, "Devnet · unaudited · one-party ceremony". | "Veiled: private positions, resolution you can check." (7) | — |

**Total narration:** 385 words, about 2:34 of speech, which fits 2:50 with short pauses and the cuts in shot 5. Without
shot 9: 369 words. Count again after any edit.

pm-AMM in one line, if a judge needs it: the app traded pm-AMM markets until 3 Dec and then put the entry on its own
venue (README "Why the pm-AMM, and why the app sunset it"). The pitch does not mention it.

## Numbers spoken and where they come from

| Spoken | Source |
|---|---|
| "real events that settle within days" | DEVNET.md "Real-event markets, opened at the AI forecast" (closes 4–9 Dec) |
| "the hash stored on the market's account" | README "Before a trade: the rules locked on chain"; `app/src/lib/solana/rules-lock.ts` |
| "ninety-seven percent confidence", "one of three voters" | DEVNET.md "Evidence pots and the AI resolver" (No at 0.97; 3 voters, all No) |
| "five lines, including manipulation and insider risk" | README "AI review before a market opens" row |
| "refused a chess market and a Swiss election market" | DEVNET.md "Real-event markets" (the review refused both; the Swiss one twice) |
| "a one-party setup" | `circuits/ceremony/RESULT.md` |
| "our own keys on the committee and the AI judge" | DEVNET.md (committee: 3 operator-held keys, quorum 2); README "Known limits" (the judge is one key we run) |

## If something breaks while recording

| If this breaks | Symptom | Fallback |
|---|---|---|
| Relayer or API down | The trade panel shows an error with a next step | Re-take later. Never switch to `?source=mock` or `?engine=mock` for shot 5 |
| A proof goes stale on a busy tree | Progress shows "Refreshing proof…" | Keep rolling: the app rebuilds the proof, and nothing is spent in between |
| The AI is unavailable | `/create` shows "The AI review is unavailable: …" | Record shot 8 later. Never fake the scores |
| Devnet RPC rate limit (429) | Balances or the deposit fail to load | The services read Helius since 3 Dec; the browser still reads the public endpoint for balances and the deposit (README "Known limits"). Wait and reload |
| The market closed | The buy side is disabled with a reason | Use the backup market from the checklist |
| The settled market shows no **Resolve** tab | Shot 7 has no vote panel | Use the **Settlement report**'s "AI resolver votes" step and its receipt link instead |
| The wallet popup opens on a second screen | Dead air | Record on one screen and cut the wait in editing |

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 180 s)
- [ ] The final cut is ≤ 3:00, checked from the export's duration metadata.
- [ ] Uploaded; the URL is in `FORM.md`. TODO(video)
