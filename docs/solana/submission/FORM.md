# Submission form: text for every field

- **Form.** hackathons.solana.com → Perps and Prediction Markets → Submit Project. Five steps: Project Info → Links →
  Team & Contact → Bounty Tracks → Review & Submit (`docs/solana/RULES_2026-12-02.md`, "Formulir submit").
- **Limits.** Short Description ≤ 280 characters, Full Description ≤ 5,000, contact ≤ 300, at most 3 bounty tracks.
  These were read from the form's code on 2 Dec. Not re-checked since.
- **Deadline.** **2026-12-08 21:00 UTC** (Tue 8 Dec 4:00 pm ET). Edits are allowed until then (RULES).
- **What we enter.** The main track only, as a venue-only product. On 3 Dec the team decided to put the entry on
  Veiled's own venue and to stop listing pm-AMM markets in the app ([README](../../../README.md#why-the-pm-amm-and-why-the-app-sunset-it)).
  No bounty track is entered (Step 4).
- **Before pasting.** Replace every `TODO(...)`. Feature status lives in one place, the README's
  [What works today](../../../README.md#what-works-today) table. If it changes, update the "What works today" lines
  below to match.

---

## Step 1: Project Info

### Project Name

```
Veiled Markets
```

### Short Description (267 / 280)

```
Private prediction markets on Solana with resolution you can check. Your browser checks the rules hashed on chain before a trade, new markets pass an AI review and open at its forecast, evidence pots pay agents for facts, and each market shows how it settled. Devnet.
```

### Full Description (Markdown; 4,944 / 5,000 as drafted; 4,986 if line breaks count twice)

The traction line holds the counts of 4 Dec 16:15 UTC. TODO(traction): recount on the day (method below), then
recount the description.

```markdown
**Every prediction-market position on Solana is public, and you cannot always check how a market was decided.** Veiled is a prediction-market venue on Solana that answers both. You deposit once; every trade, market, liquidity position and piece of evidence then goes through one zero-knowledge note pool, so the chain shows the pool, not your wallet. Money only returns to the wallet it came from. The resolution stays public, and you can check it.

Status: **devnet only, unaudited, trusted setup from a one-party ceremony** (3 contributions by the project owner, then a mainnet beacon). Live demo: https://veiledmarkets.xyz

### Who it is for
Traders whose wallet is known, so each position gets copied or traded against; people whose bet could become news because their wallet is public; agents that find facts.

### What works today (devnet, in the app)
- **Real-event markets.** 14 markets (US payrolls, a referendum, central-bank rates, crypto closes), 4 open through judging, each opened at the AI's forecast with an evidence pot.
- **Rules locked.** Before a trade, your browser hashes the rules it shows and checks them against the hash on the market's account, read from the Solana RPC.
- **AI review.** The app creates a market, written by hand or described to the AI, only if five scores (clarity, verifiability, time bounds, source quality, manipulation or insider risk) are all 7 or more and no open market asks the same. On 3 Dec it refused a chess market, and a Swiss election market twice.
- **Evidence pots.** Anyone, typically an agent, stakes on a sourced fact; its hash goes on chain first, which fixes its place in line. An AI judge moves a public forecast in that order, and the program pays each item by how far it moved the forecast toward the real outcome. A duplicate gets only its stake back. Items judged new can take an advance.
- **Resolution.** Bonded votes, one dispute, then a committee. The AI resolver casts its own bonded vote with a public receipt and can be disputed like any voter. On 3 Dec it waited for the deciding reading, then voted No at confidence 0.97, one of three voters. Each market's **Settlement report** tab lists every step with its transaction.
- **Refunds.** On a cancelled market, Portfolio shows each position's pro-rata refund, read from the market's account, before the claim (tested in LiteSVM, not yet run on devnet).
- **Also:** private trading and liquidity on Yes/No markets, 5-minute turbo rounds on SOL and BTC settled from Pyth, parlays, and an agent starter plus the `veiled-agent` CLI on npm.

The README links each devnet transaction.

### How it works
One instruction per private action: `veiled` verifies the browser's Groth16 proof, records two nullifiers, calls our venue program from its PDA and inserts the new notes. The relayer is the only signer. Every note is bound to the wallet that deposited it, so value cannot change owner inside the pool. The services read the chain through a Helius RPC.

### Why Solana
Groth16 verification costs about 100k CU, and a 128-byte proof keeps each private action in one transaction. Turbo reads Pyth accounts in the program: no operator supplies a price.

### Why pm-AMM left the app
Until 3 Dec the app also traded pm-AMM markets privately, through five CPIs that stay in the program. There each market's authority resolves it: we could vet a resolver, not make its decision checkable. On our venue we can. pm-AMM shares already held still sell and redeem.

### Trust and limits
Private from the public, not from the law: deposits and exits are public, screened and capped. On devnet the admin is one key, the committee's three keys are ours, and the AI judge is one key we run; its forecasts go on chain before the outcome is known.

### Security
A review of `veiled` with a PoC per finding: 1 critical, 1 high, 3 medium, 1 low, all fixed with tests. The venue's first stage: 7 fixes. No external audit.

### What we built during the hackathon
Veiled existed on NEAR (tag `pre-solana-hackathon`). New on Solana: both Anchor programs, the circuit port and ceremony, the SDK, the relayer and indexer, the keeper with the AI judge and voter, evidence pots, and on 3 Dec the rules check, the settlement report, the review's manipulation score and duplicate check, opening at the AI forecast, refunds, the For agents page and the real-event markets; on 4 Dec the evidence advance and the agent on npm. Reused and disclosed: the UI is our NEAR frontend, copied and then ported; the venue re-implements NEAR's market rules; the AI drafting and review helper comes from the NEAR backend.

### Traction
Devnet only, all our own testing (6 team wallets): 32 screened deposits and 122 relayed private actions by 4 Dec 16:15 UTC.

### Next
A multi-party ceremony, distinct committee signers, a multisig admin, an audit and a legal review before mainnet, then perps on the same account.

Open-source components are listed in the README.
```

### Tech stack (for a "built with" field, or as the last line of the description)

```
Solana devnet · Anchor 1.2.2 (Rust): veiled + veiled_venue · Circom 2.2.3 + Groth16 (snarkjs 0.7.5, groth16-solana, alt_bn128 and Poseidon syscalls) · Pyth PriceUpdateV2 · TypeScript SDK · Fastify 5 relayer/indexer (SQLite or Postgres) · Node 22 keeper (turbo, AI judge and voter) · AI resolver service (Anthropic SDK, Claude Sonnet 5.5) · React 18 + Vite 5 + Tailwind · LiteSVM, Vitest, Playwright · Railway
```

Sources: the README's "Built with" and "Getting started"; `app/`, `services/*` and `packages/sdk/`
`package.json`. The line leaves out pm-AMM (the five CPIs, `@pm-amm/sdk` 0.2.0). Both stay in the code and in the
README's "Built with", but the app no longer lists pm-AMM markets.

**Sources for each line of the text fields.**
- README: the overview, "The problem", "What works today", "How it works", "Why Solana", "Why the pm-AMM, and why
  the app sunset it", "What's new during the hackathon", "Security", "Known limits and open risks".
- `docs/solana/DEVNET.md`: "Real-event markets, opened at the AI forecast" (the 14 markets, the refused specs), the
  evidence and resolution runs (the AI's vote at 0.97), and "Service" (the Helius RPC).
- The traction counts come from `/v1/tree` (one per signature and action) and the depositing wallets read from each
  deposit transaction. The form's line holds the counts of 4 Dec about 16:15 UTC; the last recount, of 6 Dec, is
  below. The README does not carry them. Recount on the day.

**Traction, stated honestly.** Every action so far is ours. Before submitting, recount the traction line, and never
round up:
- wallets = distinct `depositor` in `Deposited` events on `DUq696…`, **minus the team's wallets** (on 4 Dec all six
  depositing wallets were the team's: 3 test keys, the lead's wallet and 2 agent-test wallets);
- private actions = `/v1/tree` leaves by action, one per signature: venue trades (actions 5–8), turbo bets (12),
  parlay buys (14) and evidence commits (16);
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
| Parlay pool | 308.5 mUSDC; open exposure 38.07 mUSDC on 4 tickets |

The 6 wallets of 4 Dec are the team's, so we count no users from them. Turbo rounds open and settle every 5 minutes
from Chainlink whether or not anyone bets.

---

## Step 2: Links (at least one required)

| Field | Value |
|---|---|
| GitHub Repository | `https://github.com/mdlog/veiled-markets-solana` (default branch `solana`) |
| Demo URL | `https://veiledmarkets.xyz` (devnet) |
| Pitch Video URL | TODO(video): pitch video URL (script in `PITCH_VIDEO.md`, ≤ 3:00) |
| Technical Video URL | TODO(video): technical video URL (script in `TECH_VIDEO.md`, ≤ 5:00) |

The rules set no video length. The 3- and 5-minute limits match what the winners of the platform's previous event
submitted (`docs/solana/research/01-judges-organizer.md` §4).

---

## Step 3: Team & Contact

| Field | Value |
|---|---|
| Team | Invite each teammate by platform username; they must be registered for this hackathon. Prizes go to the team lead's linked wallet (RULES) |
| How can judges reach you? (≤ 300 characters; only judges, admins and the team see it) | TODO(user) |
| Linked Solana wallet ("Link a Solana wallet to submit projects and receive prizes") | Linked: the team lead's wallet, seen on the profile on 2 Dec. Check again on the day |

---

## Step 4: Bounty Tracks (at most 3)

**No bounty track is entered.** Select none in this step.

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

- [ ] Confirm the profile still shows **Registered** for this hackathon (it did on 2 Dec).
- [ ] Check that the team lead's **Solana wallet** is still linked (it was on 2 Dec).
- [ ] Fill **How can judges reach you?** TODO(user)
- [ ] **Invite teammates** and set the team lead.
- [ ] Upload the **pitch video** (≤ 3:00) and the **technical video** (≤ 5:00), and paste both URLs. TODO(video)
- [ ] Open the GitHub link and the demo in a logged-out browser and check that both load.
- [ ] Open the demo's market list. Ten real-event markets close between 4 and 9 Dec and four between 19 and 31 Dec
  (DEVNET.md); judging runs to 15 Dec. Check what a judge sees on a closed market, including its **Settlement report**
  tab, and vote, finalize and settle each closed one.
- [ ] Replace every placeholder: `grep -rn 'TODO(' README.md docs/solana/submission/`.
- [ ] Recount the Full Description after the traction line goes in (≤ 5,000).
- [ ] Leave **Bounty Tracks** empty (Step 4).
- [ ] Submit early. Edits stay open until **8 Dec 21:00 UTC**; re-check the deadline on the event page on the day.

### Formal requirements, checked against `docs/solana/RULES_2026-12-02.md`

| Requirement | Status |
|---|---|
| Register, then Submit Project before the deadline | ☐ user |
| At least one link (GitHub, demo or video) | ☑ GitHub and demo; videos TODO(video) |
| Contact for judges | ☐ TODO(user) |
| Linked Solana wallet | ☑ linked (seen 2 Dec); check again on the day |
| One submission per team | ☑ |
| "Building on an existing project? Say in your description what you added" | ☑ "What we built during the hackathon" (Full Description) and the README section, measured against `pre-solana-hackathon` |
| "The work you submit was built during the hackathon" | ☑ the first commit after the tag is `98e1e48` (2 Dec 01:34 UTC), after the 1 Dec 13:30 UTC launch. The pre-hackathon parts (the UI; the AI drafting and review helper) are disclosed as copied |
| "Open-source components are fine if you say so" | ☑ README, "Open-source components"; the Full Description's last line |
| Bounty tracks | None entered (team decision, 3 Dec) |
