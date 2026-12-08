# Pitch video: shots and narration (target 2:55, hard limit 3:00)

- **Why 3:00.** The rules set no video length. We use the limits that the winners of the platform's previous event
  worked to: 3:00 for the pitch, 5:00 for the technical video (`docs/solana/research/01-judges-organizer.md` §4).
- **The first 15 seconds.** Judges skim, so they must show the wedge on screen, not a title card: a settled market's
  **Settlement report**.
- **Where it is recorded.** Every shot comes from the live site, https://veiledmarkets.xyz, or from the Solana
  Explorer on devnet.
- **What it shows.** The app as it runs on 7 Dec: real-event markets, the rules locked on chain, a private trade, the
  evidence pot, the AI's bonded vote and who cast the other two votes, the AI review with the market standards, a
  crowd launch, turbo on Chainlink, the For agents page and the leaderboard, the settlement report. pm-AMM markets are
  no longer listed, and Radar is hidden; neither appears. The Portfolio refund shot of 3 Dec is cut: MKT_REFUND has
  still not run on devnet (README).
- **Feature status.** It comes from the README's [What works today](../../../README.md#what-works-today) table.
- **Pace.** About 150 words a minute. Each shot shows its word count.

## Hard rules

- **Shot 5 must be real devnet.** That means a relayer-signed `transact` on `DUq696…Ss4i`. If the app shows the
  yellow DEMO banner, or a receipt reads "simulated (demo pool)", the take is unusable. The path is proven: the app's
  venue buy [`3bg5U5…`](https://explorer.solana.com/tx/3bg5U54q8AfxtwyVTuvrF5G5vcdsup2PzmCtyzZcotDwUXcj3u4FUpXDZhBVfQpE1Fy81UcfRNm9YaWFpan7sf8G?cluster=devnet)
  (README "What works today").
- **Words we never say:** "anonymous", "untraceable", "audited", "mainnet", "users" (we count none),
  "trustless", and "the AI decides" or "the AI resolves". The AI casts one bonded vote of the three a market needs.

## Before recording

- [ ] **The live site is on the real engine.** Open https://veiledmarkets.xyz/v1/config. It must show
  `"deployed": true` and the relayer enabled, and the app must show no DEMO banner.
- [ ] **A recording wallet** (Phantom or Solflare) on devnet.
  - It must not be the admin, relayer, keeper, screening or AI judge key (`2W4b5V…`), nor a team voter key
    (`BREBMp…`, `4fGMoN…`, `Fm6gGj…`; DEVNET.md "Addresses").
  - It needs a little devnet SOL for the deposit fee.
  - It needs about 30 mUSDC: after unlocking, **Get test mUSDC** on Portfolio asks the devnet faucet (`/faq`).
- [ ] **The settled market for shots 1, 6 and 7:** `/market/3046565608907295194`, "Will SOL be above $67 at 07:40 UTC
  on 3 December 2026?". Its evidence texts and receipts are public since the cutoff, and the AI voted on it. Backup for
  shot 1: `/market/3130699985079955038`, which went through a dispute and the committee (DEVNET.md).
- [ ] **A trading market for shots 4–5.** Primary: the Fed market `8877569551314935789` (closes 9 Dec 18:00 UTC).
  Backups: the Bank of Canada market `5556459122724637314` (9 Dec 13:45 UTC), the US Senate funding market
  `7060815467330854122` (14 Dec 05:00 UTC). Check the list on the day (`/v1/venue/markets`, read 7 Dec).
- [ ] **Record shot 3 early.** The list on 7 Dec held rate decisions (Fed, Bank of Canada), stock closes (Nvidia,
  AMD, Broadcom), the Avengers box-office record and the MPR's vice-presidential vote, plus crypto closes to 31 Dec.
  It looks best while most of them still trade. Check that most of those on screen have an evidence pot.
- [ ] **"Describe it to AI" for shot 8.** It shows only while the resolver has a model key (`app/.env.production`
  notes `/ai/health`). Check `/create` on the day.
- [ ] **The launch for shot 9.** `/create`'s liquidity step shows **Fund it yourself** and **Launch with the crowd**
  (do not submit). Then `/launch/5434802403434267666`, the first launch: **Market open**, opened at the pledged odds
  (47.62 % Yes, DEVNET.md). If the Dashboard's **Launching** section lists a launch still funding on the day, show
  that one instead.
- [ ] **Turbo for shot 10.** `/turbo` should show SOL, BTC, ETH and LINK in the 2×2 grid, each with an open round.
  `/v1/venue/turbo/feeds` lists the four with `"oracle": "chainlink"` and `enabled: true` (read 7 Dec).
- [ ] **Space the deposit and the trade.** If the pool sees no other activity, explorer timing alone links your
  deposit to your trade, which undercuts the claim on camera. Deposit, then wait several minutes before the buy.
- [ ] **Warm up.** Open every route once and run one proof, so the proving key is cached.
- [ ] **Capture setup.** 1440 × 900, browser zoom 110 %, notifications off, bookmarks bar hidden.
- [ ] **Backup take.** Record the whole flow once as a raw screen capture before the narrated take.

## Shots

| # | Time | Screen (route, exact action) | Narration (spoken) | Source |
|---|---|---|---|---|
| 1 | 0:00–0:16 | `/market/3046565608907295194` → **Settlement report** tab. Scroll the steps slowly: "Market opened, rules locked", "Evidence pot", "Trading closes", "AI resolver votes", "Bonded votes counted", "Dispute window", "Settled", "Bonds returned". Hover one transaction link. | "Who decided this market, and can you check it? Here every step is on the page: the rules it was locked to, the evidence, the AI's vote, the bonded votes and the settlement. Each one links its transaction." (38) | Real devnet; DEVNET.md "Evidence pots and the AI resolver" |
| 2 | 0:16–0:23 | `/` hero: "Predict freely. Bet privately." | "Veiled is a prediction market on Solana. Your positions are private. How each market is decided is public." (18) | — |
| 3 | 0:23–0:35 | **Launch app** → the market list. Slow pan over the real-event markets: the Fed and Bank of Canada rates, Nvidia, AMD and Broadcom closes, the Avengers box-office record, the MPR's vice-presidential vote. | "These are real events that settle within days or weeks: rate decisions, stock closes, a box-office record, Indonesia's vice-presidential vote. Most carry an evidence pot." (25) | The live list (`/v1/venue/markets`, 7 Dec); README "What works today" (19 of 26 with a pot on 6 Dec) |
| 4 | 0:35–0:52 | The trading market → **Rules** tab: the **Rules locked on chain** card, open, with the resolution schedule. | "Before I trade, my browser hashes the rules on this page and checks them against the hash stored on the market's account on Solana. If one word changed, this card would say the rules do not match the chain." (39) | README "Before a trade: the rules locked on chain"; `LockedRules.tsx` |
| 5 | 0:52–1:13 | Connect the wallet → **Unlock private balance** (the sign-message popup, no transaction) → **Deposit** (cut the wait) → back on the market, a private buy → the proof progress → the receipt. Open its explorer link: one signer, the relayer `WryP7s…`; scroll the accounts: no user wallet. | "Connect, and sign one message: no transaction. Deposit once. That part is public on purpose, screened and capped. After that, my browser proves each trade and a relayer submits it. On the explorer the only signer is the relayer. My wallet isn't there." (43) | **Real devnet**. The path was proven by the app's buy `3bg5U5…` |
| 6 | 1:13–1:35 | `/market/3046565608907295194` → **AI forecast and evidence**: the forecast path, then the items: "new information" (50 % → 66 %), "duplicate of #0", and the item that moved the forecast toward No (90 % → 27 %). | "Anyone, usually an AI agent, can send a dated, sourced fact. Only its hash goes on chain first, so its place in line is fixed. An AI judge moves the public forecast item by item, and the program pays each fact by how far it moved the forecast toward the real outcome." (52) | DEVNET.md, the four items and their claims |
| 7 | 1:35–1:54 | The same market → **Settlement report**, "AI resolver votes": the AI's vote, its confidence, its reasoning and **Full receipt** (open it); then "Bonded votes counted": the vote marked **AI resolver** and the two others, `BREBMp…` and `4fGMoN…`. | "When trading closed, the AI waited for the deciding price, then cast a bonded vote for No at ninety-seven percent confidence, with a public receipt of what it read. It is one of three voters; the other two here are team keys, and anyone can dispute." (46) | DEVNET.md: declined at 07:30, voted No at 0.97; README "AI resolver" and "Team voters" rows |
| 8 | 1:54–2:13 | `/create` → **Describe it to AI** → type one sentence → the draft → the AI review: **Clarity**, **Verifiability**, **Timing**, **Source**, **Manipulation resistance**, the duplicate check and the standards check. Do not submit. | "Anyone can create a market, privately. Describe it in a sentence; the AI drafts the rules and source, scores it on five lines, including manipulation risk, and checks our market standards. It refused a chess market and a Swiss election market." (41) | README "AI review" row, "Market standards"; DEVNET.md (the refused specs) |
| 9 | 2:13–2:22 | `/create`, the liquidity step: **Fund it yourself** and **Launch with the crowd** → `/launch/5434802403434267666`: **Market open**, the opening odds. | "Or launch it with the crowd: private pledges on Yes or No fund it, and it opens at the pledged odds." (21) | README "Crowd-seeded launches"; DEVNET.md "Crowd-seeded launches, live" |
| 10 | 2:22–2:30 | `/turbo`: **Veiled Turbo**, SOL, BTC, ETH and LINK in the 2×2 grid, each "Up or Down — 5 Minutes" with its countdown. | "Turbo: five-minute up-or-down rounds on SOL, Bitcoin, Ether and LINK, priced on chain by Chainlink, bet privately." (17) | README "Turbo rounds (actions 12–13)" |
| 11 | 2:30–2:41 | `/agents`: **Start in one command** (the `curl` line) → **Handles, declared models and the leaderboard** → **Open the agent leaderboard**: `/leaderboard`. | "Agents get their own page: one command to read the pots, a package on npm to send evidence, and a leaderboard for signed agents." (24) | README "At a glance" ("For agents"), the leaderboard row |
| 12 | 2:41–2:52 | `/trust`: the trust table, **Not audited.**, and the "Devnet only" limit. | "And we say what isn't done: devnet only, no audit, a one-party setup, and our own keys on the committee, the AI judge and the team voters." (27) | `app/src/pages/Trust.tsx`; README "Known limits" |
| 13 | 2:52–2:55 | End card: "Veiled. Private positions. Resolution you can check." Below: the demo URL, the GitHub URL, "Devnet · unaudited · one-party ceremony". | "Veiled: private positions, resolution you can check." (7) | — |

**Total narration:** 398 words, about 2:39 of speech at 150 words a minute (counted on 7 Dec by splitting each
narration on spaces). The slots give each shot its words plus a few seconds, most of them in shot 5's cuts, and end
at 2:55. Count again after any edit.

pm-AMM in one line, if a judge needs it: the app traded pm-AMM markets until 3 Dec and then put the entry on its own
venue (README "Why the pm-AMM, and why the app sunset it"). The pitch does not mention it.

## Numbers spoken and where they come from

| Spoken | Source |
|---|---|
| "real events that settle within days or weeks" | The live list (`/v1/venue/markets`, read 7 Dec about 01:50 UTC): trading closes from 7 to 31 Dec |
| "rate decisions, stock closes, a box-office record, Indonesia's vice-presidential vote" | The same list: the Fed and Bank of Canada markets, NVDA / AMD / AVGO closes, "Will Avengers: Doomsday beat … record", "Who will the MPR elect Vice President of Indonesia …" |
| "Most carry an evidence pot" | README "What works today" (6 Dec 23:13 UTC: 26 listed, 19 with a pot); check what is on screen |
| "the hash stored on the market's account" | README "Before a trade: the rules locked on chain"; `app/src/lib/solana/rules-lock.ts` |
| "ninety-seven percent confidence", "one of three voters" | DEVNET.md "Evidence pots and the AI resolver" (No at 0.97; 3 voters, all No) |
| "the other two here are team keys" | `/v1/venue/markets/3046565608907295194/votes`: `BREBMp…` and `4fGMoN…`, the keys the keeper's team voters cast with since 6 Dec (the same two voted on `8937046106035693382`); README "Team voters" row (by hand from 3 to 6 Dec) |
| "five lines, including manipulation risk", "our market standards" | README "AI review before a market opens" row; "Venue markets" (the seven standards) |
| "refused a chess market and a Swiss election market" | DEVNET.md "Real-event markets" (the review refused both; the Swiss one twice) |
| "private pledges … opens at the pledged odds" | README "Crowd-seeded launches"; DEVNET.md (the first launch opened at 47.62 % Yes) |
| "five-minute … SOL, Bitcoin, Ether and LINK, priced on chain by Chainlink" | README "Turbo rounds (actions 12–13)" (Chainlink Data Feeds since 6 Dec 07:50 UTC); `/v1/venue/turbo/feeds` |
| "a package on npm", "a leaderboard for signed agents" | README "At a glance" (`@veiled-markets/solana`), the leaderboard row of "What works today" |
| "a one-party setup" | `circuits/ceremony/RESULT.md` |
| "our own keys on the committee, the AI judge and the team voters" | DEVNET.md (committee: 3 operator-held keys, quorum 2); README "Known limits" (the judge is one key we run; the team voters are our keys too) |

## If something breaks while recording

| If this breaks | Symptom | Fallback |
|---|---|---|
| Relayer or API down | The trade panel shows an error with a next step | Re-take later. Never switch to `?source=mock` or `?engine=mock` for shot 5 |
| A proof goes stale on a busy tree | Progress shows "Refreshing proof…" | Keep rolling: the app rebuilds the proof, and nothing is spent in between |
| The AI is unavailable | `/create` shows "The AI review is unavailable: …" | Record shot 8 later. Never fake the scores |
| Devnet RPC rate limit (429) | Balances or the deposit fail to load | The services read Helius since 3 Dec; the browser still reads the public endpoint for balances and the deposit (README "Known limits"). Wait and reload |
| The market closed | The buy side is disabled with a reason | Use the backup market from the checklist |
| The settled market's report shows no AI receipt | Shot 7 has no reasoning to show | Open the receipt URL from the README's "AI resolver" row directly |
| No launch is funding | The Dashboard's **Launching** section is empty | Show the graduated launch `/launch/5434802403434267666` (shot 9 as written) |
| A turbo coin has no open round | Its column shows a note instead of a round | Wait for the next 5-minute boundary, or record the three that are open |
| The wallet popup opens on a second screen | Dead air | Record on one screen and cut the wait in editing |

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 180 s)
- [x] The final cut is ≤ 3:00, checked from the export's duration metadata (2:52.8, 8 Dec).
- [x] Uploaded (public): https://youtu.be/HsSBTkabpTw; the URL is in `FORM.md`.
