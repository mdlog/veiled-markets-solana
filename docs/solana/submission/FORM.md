# Submission form: text for every field

- **Form.** hackathons.solana.com → Perps and Prediction Markets → Submit Project. Five steps: Project Info → Links →
  Team & Contact → Bounty Tracks → Review & Submit (`docs/solana/RULES_2026-12-02.md`, "Formulir submit").
- **Limits.** Short Description ≤ 280 characters, Full Description ≤ 5,000, contact ≤ 300, at most 3 bounty tracks.
  These were read from the form's code on 2 Dec. Not re-checked since.
- **Deadline.** **2026-12-08 21:00 UTC** (Tue 8 Dec 4:00 pm ET). Edits are allowed until then (RULES).
- **What we enter.** The main track only, as a venue-only product. On 3 Dec the team decided to put the entry on
  Veiled's own venue and to stop listing pm-AMM markets in the app ([README](../REFERENCE.md#why-the-pm-amm-and-why-the-app-sunset-it)).
  No bounty track is entered (Step 4).
- **Before pasting.** Replace every `TODO(...)`. Feature status lives in one place, the technical reference's
  [What works today](../REFERENCE.md#what-works-today) table. If it changes, update the "What works today" lines
  below to match.

---

## Step 1: Project Info

### Project Name

```
Veiled Markets
```

### Short Description (271 / 280)

```
Private prediction markets on Solana with resolution you can check. Your browser checks the rules hashed on chain before a trade, an AI review vets new markets, evidence pots pay agents for facts, and each market shows how it settled. Turbo rounds read Chainlink. Devnet.
```

### Full Description (Markdown; 4,743 / 5,000 as submitted on 8 Dec)

Submitted on 8 Dec 2026 as below. The user removed the "Why pm-AMM left the app" section before submitting; the
traction line kept the counts of 4 Dec 16:15 UTC.

```markdown
**Every prediction-market position on Solana is public, and you cannot always check how a market was decided.** Veiled is a prediction-market venue on Solana that answers both. You deposit once; every trade, market, liquidity position, bet, pledge and piece of evidence then goes through one zero-knowledge note pool, so the chain shows the pool, not your wallet. Money only returns to the wallet it came from. The resolution stays public, and you can check it.

Status: **devnet only, unaudited, trusted setup from a one-party ceremony** (3 contributions by the project owner, then a mainnet beacon). Live demo: https://veiledmarkets.xyz

### Who it is for
Traders whose wallet is known, so each position gets copied or traded against; people whose bet could become news because their wallet is public; agents that find facts.

### What works today (devnet, in the app)
- **Real-event markets.** Rates, stock and crypto closes, payrolls, a referendum, box office, an assembly vote. The first 14 opened at the AI's forecast with an evidence pot; some stay open to 31 Dec.
- **Rules locked.** Before a trade, your browser hashes the rules it shows and checks them against the hash on the market's account, read from the Solana RPC.
- **AI review and standards.** The app creates a market only if five scores (clarity, verifiability, time bounds, source quality, manipulation or insider risk) are all 7 or more, no open market asks the same, and no market standard is broken. It refused a chess market and a Swiss election market.
- **Evidence pots.** An agent stakes on a sourced fact; its hash goes on chain first, fixing its place in line. An AI judge moves a public forecast in that order, and the program pays each item by how far it moved the forecast toward the real outcome. A leaderboard ranks agents that sign with a handle, and the models they declare (not verified).
- **Resolution.** Bonded votes, one dispute, then a committee. The AI casts its own bonded vote with a public receipt and can be disputed like any voter. A market needs three voters; the team's keys add votes only when a second reading by the same model agrees with the AI at 0.9 or more. Each market's **Settlement report** lists every step with its transaction.
- **Crowd launches.** Private pledges on Yes or No fund a proposed market; at its threshold it opens at the pledged odds, each pledger holding shares and LP.
- **Turbo.** 5-minute UP/DOWN rounds on SOL, BTC, ETH and LINK, from Chainlink Data Feeds.
- **Also:** private trading and liquidity on Yes/No markets, multis (parlays), refunds on a cancelled market (tested in LiteSVM, not yet on devnet), and the `veiled-agent` CLI on npm.

The README links each devnet transaction.

### How it works
One instruction per private action: `veiled` verifies the browser's Groth16 proof, records two nullifiers, calls our venue program from its PDA and inserts the new notes. The relayer is the only signer. Every note is bound to the wallet that deposited it, so value cannot change owner inside the pool. The services read the chain through a Helius RPC.

### Why Solana
Groth16 verification costs about 100k CU, and a 128-byte proof keeps each private action in one transaction. Turbo reads Chainlink price accounts in the program: no operator supplies a price.

### Trust and limits
Private from the public, not from the law: deposits and exits are public, screened and capped. On devnet the admin is one key, and the committee's keys, the team's voter keys and the AI judge's key are ours.

### Security
A review of `veiled` with a PoC per finding: 1 critical, 1 high, 3 medium, 1 low, all fixed with tests. The venue's first stage: 7 fixes. CI runs every suite on each push. No external audit.

### What we built during the hackathon
Veiled existed on NEAR (tag `pre-solana-hackathon`). New on Solana: both Anchor programs, the circuit port and ceremony, the SDK, the relayer and indexer, the keeper, evidence pots, the rules check, the settlement report, refunds, the agent on npm; on 5 Dec the economics stage and agent handles; on 6 Dec the market standards, crowd launches, turbo on Chainlink, the team voters and the agent leaderboard. Reused and disclosed: the UI is our NEAR frontend, ported; the venue re-implements NEAR's market rules; the AI drafting and review helper comes from the NEAR backend.

### Traction
Devnet only, all our own testing (6 team wallets): 32 screened deposits and 122 relayed private actions by 4 Dec 16:15 UTC.

### Next
Resolution without our keys (independent AI operators, a committee we do not hold), a multi-party ceremony, a multisig admin, an audit and a legal review before mainnet, then perps on the same account.

Open-source components are listed in the README.
```

The count is of the text between the fences, without the last line break, by Python's `len()`. The dates in the text
are UTC, as in the README: the team voters, the leaderboard and SDK 0.4.0 landed late on 6 Dec UTC.

### Tech stack (for a "built with" field, or as the last line of the description)

```
Solana devnet · Anchor 1.2.2 (Rust): veiled + veiled_venue · Circom 2.2.3 + Groth16 (snarkjs 0.7.5, groth16-solana, alt_bn128 and Poseidon syscalls) · Chainlink Data Feeds (Pyth before 6 Dec) read on chain · TypeScript SDK, on npm as @veiled-markets/solana 0.4.0 · Fastify 5 relayer/indexer (SQLite or Postgres) · Node 22 keeper (turbo, launch graduation, AI judge, AI and team voters) · AI resolver service (Anthropic SDK, Claude Sonnet 5.5) · React 18 + Vite 5 + Tailwind · LiteSVM, Vitest, Playwright, GitHub Actions · Railway
```

Sources: the technical reference's (`docs/solana/REFERENCE.md`) "Built with", "Getting started" and "Tests"; `app/`, `services/*` and `packages/sdk/`
`package.json` (the SDK at 0.5.0, published from CI with npm provenance). The line leaves out pm-AMM (the five CPIs,
`@pm-amm/sdk` 0.2.0) and Pyth Hermes, which prices the relayer's SOL. Both stay in the code and in the technical reference's
"Built with", but the app no longer lists pm-AMM markets.

**Sources for each line of the text fields.**
- README: the overview, "The problem", "What works today", "How it works" (with "Venue markets" for the market
  standards, "Turbo rounds", "Crowd-seeded launches" and "Evidence pots and the AI resolver" for the team voters,
  handles and declared models), "Why Solana", "Why the pm-AMM, and why the app sunset it", "What's new during the
  hackathon", "Security", "Tests", "Known limits and open risks", "Roadmap" (for "Next").
- `docs/solana/DEVNET.md`: "Real-event markets, opened at the AI forecast" (the 14 markets, the refused specs), the
  evidence and resolution runs (the AI's vote at 0.97), "Crowd-seeded launches, live" and "Service" (the Helius RPC).
  `docs/solana/MARKET-STANDARDS.md` (the seven standards), `docs/solana/LAUNCH-DESIGN.md`.
- The live list (`/v1/venue/markets`, read 7 Dec about 01:50 UTC): the market topics in "Real-event markets" (rate
  decisions, stock and crypto closes, a box-office weekend, the MPR's vice-presidential vote) and the last close,
  31 Dec.
- The traction counts come from `/v1/tree` (one per signature and action) and the depositing wallets read from each
  deposit transaction. The form's line holds the counts of 4 Dec about 16:15 UTC; the last recount, of 6 Dec, is
  below. The README does not carry them. Recount on the day.

**Traction, stated honestly.** Every action so far is ours. Before submitting, recount the traction line, and never
round up:
- wallets = distinct `depositor` in `Deposited` events on `DUq696…`, **minus the team's wallets** (on 4 Dec all six
  depositing wallets were the team's: 3 test keys, the lead's wallet and 2 agent-test wallets);
- private actions = `/v1/tree` leaves by action, one per signature: venue trades (actions 5–8), turbo bets (12),
  multi buys (14) and evidence commits (16);
- venue volume = `/v1/venue/markets` `volume`, summed.

**The last recount**, from the live indexer (`/v1/tree`, `/v1/venue/*`) on 6 Dec 2026 at about 23:13 UTC, devnet only
and nearly all of it our own testing:

| What | Count |
|---|--:|
| Wallets that deposited | 11: the 6 of 4 Dec, all the team's (3 test keys, the team lead's wallet and 2 wallets for agent tests), and 5 that first deposited between 5 Dec 10:08 and 6 Dec 09:13 UTC (`ATR5Zk9z…`, `AtwmxLU7…`, `CnMafYog…`, `B653We6X…`, `AJMKs5Gi…`), none of them one of the team's test keys |
| Screened deposits into the pool | 68 |
| Relayed private actions | 234 |
| … venue MKT_CREATE / MKT_BUY / MKT_SELL | 32 / 48 / 7 |
| … venue LP_ADD / LP_WITHDRAW / MKT_REDEEM | 21 / 6 / 3 |
| … EVIDENCE_COMMIT / EVIDENCE_CLAIM (claims include advances) | 33 / 8 |
| … TURBO_BET / TURBO_CLAIM on rounds | 16 / 9 |
| … launch pledges / withdrawals and exits (TURBO_BET / TURBO_CLAIM on a launch) | 13 / 1 |
| … PARLAY_BUY | 4 |
| … pm-AMM BUY / SELL / REDEEM | 13 / 7 / 1 |
| … WITHDRAW to the origin wallet | 12 |
| Venue markets on the public list | 26 Yes/No: 18 trading, 3 closed and awaiting resolution, 5 resolved |
| Venue trades and volume on the public list | 44 trades, 263.15 mUSDC |
| Crowd launches | 3 proposed, all 3 graduated into markets |
| Evidence | 33 items in 19 pots, all judged: 20 new information, 2 duplicate, 10 unverifiable, 1 irrelevant |
| Turbo rounds opened by the keeper (since 2 Dec 22:20 UTC) | 2,561: 1,821 from Pyth (976 SOL, 845 BTC) until 6 Dec 07:50 UTC, then 185 each on SOL, BTC, ETH and LINK from Chainlink. 11 took bets (16 bets): 9 settled, and 2 were cancelled and refunded because the winning side had no stake. Every other round had no bet and was cancelled |
| Multi pool | 308.5 mUSDC; open exposure 38.07 mUSDC on 4 tickets |

The 6 wallets of 4 Dec are the team's, so we count no users from them. Turbo rounds open and settle every 5 minutes
from Chainlink whether or not anyone bets.

---

## Step 2: Links (at least one required)

| Field | Value |
|---|---|
| GitHub Repository | `https://github.com/mdlog/veiled-markets-solana` (default branch `solana`) |
| Demo URL | `https://veiledmarkets.xyz` (devnet) |
| Pitch Video URL | `https://youtu.be/HsSBTkabpTw` (2:53) |
| Technical Video URL | `https://youtu.be/ndXHzJf9XcA` (4:22) |

The rules set no video length. The 3- and 5-minute limits match what the winners of the platform's previous event
submitted (`docs/solana/research/01-judges-organizer.md` §4).

---

## Step 3: Team & Contact

| Field | Value |
|---|---|
| Team | Invite each teammate by platform username; they must be registered for this hackathon. Prizes go to the team lead's linked wallet (RULES) |
| How can judges reach you? (≤ 300 characters; only judges, admins and the team see it) | The account's email, prefilled by the platform |
| Linked Solana wallet ("Link a Solana wallet to submit projects and receive prizes") | Linked: the team lead's wallet, seen on the profile on 2 Dec. Check again on the day |

---

## Step 4: Bounty Tracks (at most 3)

**Submitted with Helius only.** The platform pre-ticks the Helius and OrbitFlare perks; OrbitFlare was unticked (not
used), Helius kept (the services read the chain through a Helius RPC). Spark is not entered.

### Main track (Solana Foundation)

Judged on one question: "could this be a real product that people will actually use?" The Full Description says what
is new, as the rules ask of projects that extend an existing one.

### Not entered: Spark, "Best use of the pm-AMM"

- **Why.** On 3 Dec the team decided to enter as a venue-only product and took pm-AMM markets off the app's list.
  That was our choice, not a ruling from Spark. It also means the bounty's first eligibility line, "The pm-AMM must be
  a core part of the product, not a side feature or a mock", no longer holds.
- **What stays.** The five pm-AMM CPIs, their LiteSVM tests and the devnet record (README).

### Not tracks: Helius and OrbitFlare

The rules snapshot lists free RPC from Helius (1 month) and OrbitFlare (1 week). The event page, re-read on 3 Dec,
marks both as perks, "Nothing to judge here", not judged tracks. The devnet services read the chain through a
Helius RPC on its free plan (README "Known limits"; DEVNET.md "Service"); the Full Description says so once.

---

## Step 5: Review & Submit (only the user can do these)

- [x] Confirm the profile still shows **Registered** for this hackathon (it did on 8 Dec).
- [ ] Check that the team lead's **Solana wallet** is still linked (it was on 2 Dec).
- [x] Fill **How can judges reach you?** (the account's email, prefilled)
- [x] **Invite teammates** and set the team lead (solo; @mdlog is the lead).
- [x] Upload the **pitch video** (≤ 3:00) and the **technical video** (≤ 5:00), and paste both URLs (public on YouTube, 8 Dec).
- [ ] Open the GitHub link and the demo in a logged-out browser and check that both load.
- [ ] Open the demo's market list. Markets close every few days up to 31 Dec (DEVNET.md; the live list); judging runs
  to 15 Dec. Since 6 Dec 21:21 UTC the keeper's AI and team voters take each closed listed market: they vote when the
  readings reach 0.9 and agree, then finalize and claim (README "Evidence pots and the AI resolver"). Check what a judge sees on a closed market, including its
  **Settlement report** tab, and look at any market still short of three voters near its resolution deadline (the
  keeper warns about it).
- [ ] Replace every placeholder: `grep -rn 'TODO(' README.md docs/solana/submission/`.
- [x] Recount the Full Description (4,743 / 5,000 as submitted).
- [x] **Bounty Tracks** (Step 4): Helius only, see Step 4.
- [x] Submitted on 8 Dec 2026 ("Your project is in."). Edits stay open until submissions close (the event page said 9 Dec).

### Formal requirements, checked against `docs/solana/RULES_2026-12-02.md`

| Requirement | Status |
|---|---|
| Register, then Submit Project before the deadline | ☑ submitted 8 Dec |
| At least one link (GitHub, demo or video) | ☑ GitHub, demo, pitch and technical video |
| Contact for judges | ☑ the account's email |
| Linked Solana wallet | ☑ linked (seen 2 Dec); check again on the day |
| One submission per team | ☑ |
| "Building on an existing project? Say in your description what you added" | ☑ "What we built during the hackathon" (Full Description) and the README section, measured against `pre-solana-hackathon` |
| "The work you submit was built during the hackathon" | ☑ the first commit after the tag is `98e1e48` (2 Dec 01:34 UTC), after the 1 Dec 13:30 UTC launch. The pre-hackathon parts (the UI; the AI drafting and review helper) are disclosed as copied |
| "Open-source components are fine if you say so" | ☑ README, "Open-source components"; the Full Description's last line |
| Bounty tracks | None entered (team decision, 3 Dec) |
