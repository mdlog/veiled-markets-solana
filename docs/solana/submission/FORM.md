# Submission form: text for every field

- **Form.** hackathons.solana.com → Perps and Prediction Markets → Submit Project. Five steps: Project Info → Links →
  Team & Contact → Bounty Tracks → Review & Submit (`docs/solana/RULES_2026-12-02.md`, "Formulir submit").
- **Limits.** Short Description ≤ 280 characters, Full Description ≤ 5,000, contact ≤ 300, at most 3 bounty tracks.
  These were read from the form's code on 2 Dec and carried over from the previous version of this file.
- **Deadline.** **2026-12-08 21:00 UTC** (Tue 8 Dec 4:00 pm ET). Edits are allowed until then (RULES).
- **Before pasting.** Replace every `TODO(...)`. Feature status lives in one place, the README's
  [What works today](../../../README.md#what-works-today) table. If a `TODO(ui)` there has changed, update the
  "What works today" lines below to match.

---

## Step 1: Project Info

### Project Name

```
Veiled Markets
```

### Short Description (274 / 280)

```
Private positions on Solana prediction markets. Deposit once; your browser proves, a relayer submits, and the chain shows the Veiled pool, not you. Private pm-AMM trading is in the app; venue markets, turbo and parlays run on chain. Money only returns to its wallet. Devnet.
```

### Full Description (Markdown; 4,374 / 5,000 as drafted)

```markdown
**Every prediction-market position on Solana is public.** Look up a wallet and you see its side, size and value in every market. Veiled is a private account for those markets: you deposit once, your browser builds a Groth16 proof for each action, a relayer submits it, and the chain shows the Veiled pool, not your wallet. Money only ever returns to the wallet it came from.

Status: **devnet only, unaudited, trusted setup from a one-party ceremony** (3 contributions by the project owner on 2 machines, then a Solana mainnet beacon). Live demo: https://veiled.mdloglabs.org

### Who it is for
Traders whose wallet is already known, so each position gets copied or traded against, and people whose bet could become news only because their wallet is public. The app's Radar page shows the problem on live devnet data: every pm-AMM holder by wallet.

### What works today (devnet)
- In the app: screened deposit, private BUY, SELL and REDEEM on pm-AMM markets, WITHDRAW to the origin wallet, Radar, and disclosure checks.
- On chain, not yet in the app (being wired now): private market creation with 2–4 outcomes, venue trading and LP, bonded resolution with disputes and a committee, 5-minute turbo rounds on SOL and BTC settled from Pyth by a keeper, and parlays against a house pool. The first private parlay ticket is on chain.
- The README table has an explorer link for each.

### How it works
One instruction per private action: `veiled` verifies the proof, records two nullifiers, CPIs pm-AMM (actions 1–4) or our venue program `veiled_venue` (actions 5–15) from its PDA, and inserts the new notes. The relayer is the only signer. The circuit binds every note to the wallet that deposited it, so value cannot change owner inside the pool, and a withdrawal pays only that wallet, with a screening attestation.

### Why Solana
- pm-AMM runs the same program on devnet and mainnet, so the liquidity is already here.
- Groth16 verification costs ~100k CU; a 128-byte compressed proof keeps every private action in one v0 packet.
- Turbo reads Pyth price accounts inside the program, so no operator supplies a price.

### Why the pm-AMM (Spark bounty)
The pool must trade atomically from a PDA inside the instruction that checks the proof. pm-AMM quotes from public state, so the proof binds `min_output` and the relayer simulates first. There is no resting order to expose, positions can be sold before expiry, and one `claim_winnings` settles every private holder. Veiled CPIs five pm-AMM instructions and caps each private buy at 10% of the market vault. pm-AMM is the venue the app runs on today; our own FPMM covers 3–4 outcomes, parlays and turbo.

### Trust and compliance
Private from the public, not from the law: deposits and exits are public, screened and capped; the guardian can pause deposits, never withdrawals; users can disclose one note or their whole history. Honest limits: the devnet admin is one key, the venue committee's three keys are operator-held, and the setup ceremony had one party. The Trust page lists who sees what.

### Security
A review of `veiled` with a PoC per finding found 1 critical, 1 high, 3 medium and 1 low issue; all six are fixed with regression tests. The venue's first stage was reviewed too (7 fixes). No external audit yet.

### What we built during the hackathon
Veiled existed on NEAR before this event; the tag `pre-solana-hackathon` marks it. Built new on Solana: both Anchor programs (the note pool and the venue), the spend_v2 circuit port with origin binding and its ceremony, the SDK, the relayer/indexer/Radar API, the turbo keeper, the devnet scripts and the tests. Reused and disclosed: the app's UI is the pre-hackathon NEAR frontend, copied verbatim in one commit and then ported to Solana; the venue re-implements the NEAR contract's market, resolution, turbo and parlay rules; the AI market-drafting helper is copied from the NEAR backend. The README lists the commits.

### Traction
Devnet only, all our own testing: 10 screened deposits and 29 relayed private actions (15 on pm-AMM), 5 venue markets, 1 parlay ticket. TODO(traction): final numbers.

### Next
Wire the venue into the app, a multi-party ceremony, distinct committee signers and a multisig admin, an external audit and a legal review before mainnet, then perps on the same private account.

Open-source components are listed in the README.
```

### Tech stack (for a "built with" field, or as the last line of the description)

```
Solana devnet · Anchor 1.2.2 (Rust): veiled + veiled_venue · Circom 2.2.3 + Groth16 (snarkjs 0.7.5, groth16-solana, alt_bn128 and Poseidon syscalls) · pm-AMM by PREDICT/Spark via CPI (@pm-amm/sdk 0.2.0) · Pyth PriceUpdateV2 · TypeScript SDK · Fastify 5 + Postgres relayer/indexer · Node 22 turbo keeper · React 18 + Vite 5 + Tailwind · LiteSVM, Vitest, Playwright
```

Sources: the README's "Open-source components" and "How to run"; `app/`, `services/*` and `packages/sdk/`
`package.json`.

Sources for each line: the README (What works today, How it works, Why Solana, Why the pm-AMM, Traction, Security
status, Known limits), `docs/solana/DEVNET.md`, `circuits/ceremony/RESULT.md`,
`docs/solana/reviews/program-review-2026-12-02.md`, `solana/programs/veiled_venue/REPORT.md`, `app/PORT-REPORT.md`,
and `git diff --name-status pre-solana-hackathon..solana`. "29 relayed private actions (15 on pm-AMM)" counts BUY 9,
SELL 5 and REDEEM 1 on pm-AMM, from `/v1/tree` on 2 Dec about 22:30 UTC. Recount on the day.

**Traction, stated honestly.** Spark's biggest weight is "real, on-chain results". Every action so far is ours. Before
submitting, replace the TODO with one line, and never round up:
- wallets = distinct `depositor` in `Deposited` events on `DUq696…`, **minus the team's wallets**;
- private trades = `/v1/tree` leaves by action, one per signature (actions 1–3 on pm-AMM, 5–8 venue, 12 turbo, 14
  parlay);
- volume and fees on pm-AMM = the pool's swaps on pm-AMM markets.

---

## Step 2: Links (at least one required)

| Field | Value |
|---|---|
| GitHub Repository | `https://github.com/mdlog/veiled-markets-solana` (default branch `solana`) |
| Demo URL | `https://veiled.mdloglabs.org` (devnet) |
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
| Linked Solana wallet ("Link a Solana wallet to submit projects and receive prizes") | TODO(user) |

---

## Step 4: Bounty Tracks (at most 3)

### Main track (Solana Foundation)

Judged on one question: "could this be a real product that people will actually use?" The Full Description above
says what is new, as the rules ask of projects that extend an existing one.

### Bounty: "Best use of the pm-AMM" (Spark): a $1,000 investment, plus support to raise up to $25,000 on Backable

- **Eligibility.** "The pm-AMM must be a core part of the product, not a side feature or a mock."
  - Every private trade on public liquidity is a CPI into pm-AMM from the pool's PDA: BUY, SELL and REDEEM.
  - Veiled's curated markets are created, funded and resolved through pm-AMM CPIs.
  - The app runs on pm-AMM today (`FEATURES.pmamm` is its only flag that is on).
  - The second condition, "Working code with a public repo and a short demo", is met by the GitHub link, the live
    demo and the videos once they are up (TODO(video)).
- **How we score on its criteria.** See `RUBRIC.md`.

### Optional: the free RPC bounties (Helius, OrbitFlare)

They judge nothing; each upgrades an account. Helius finds the account by the email in the contact field. Select one
only if the user signs up and the devnet services then run on it: set `HELIUS_RPC_URL` and restart with
`scripts/devnet/run-service.sh`. Mention it in the description only once that is true. TODO(user): decide.

---

## Step 5: Review & Submit (only the user can do these)

- [ ] Confirm the profile shows **Registered** for this hackathon.
- [ ] **Link a Solana wallet** to the profile. TODO(user)
- [ ] Fill **How can judges reach you?** TODO(user)
- [ ] **Invite teammates** and set the team lead.
- [ ] Upload the **pitch video** (≤ 3:00) and the **technical video** (≤ 5:00), and paste both URLs. TODO(video)
- [ ] Open the GitHub link and the demo in a logged-out browser and check that both load.
- [ ] Replace every placeholder: `grep -rn 'TODO(' README.md docs/solana/submission/`.
- [ ] Select the bounty track(s).
- [ ] Submit early. Edits stay open until **8 Dec 21:00 UTC**; re-check the deadline on the event page on the day.

### Formal requirements, checked against `docs/solana/RULES_2026-12-02.md`

| Requirement | Status |
|---|---|
| Register, then Submit Project before the deadline | ☐ user |
| At least one link (GitHub, demo or video) | ☑ GitHub and demo; videos TODO(video) |
| Contact for judges | ☐ TODO(user) |
| Linked Solana wallet | ☐ TODO(user) |
| One submission per team | ☑ |
| "Building on an existing project? Say in your description what you added" | ☑ "What we built during the hackathon" (Full Description) and the README section, measured against `pre-solana-hackathon` |
| "The work you submit was built during the hackathon" | ☑ the first commit after the tag is `98e1e48` (2 Dec 01:34 UTC), after the 1 Dec 13:30 UTC launch. The one pre-hackathon part, the UI, is disclosed as copied (`08192e9`) |
| "Open-source components are fine if you say so" | ☑ README, "Open-source components" |
| Spark: pm-AMM core, not a mock | ☑ relayer-signed BUY, SELL and REDEEM on pm-AMM markets on devnet (README, What works today) |
| Spark: public repo and short demo | ☑ links above; ☐ videos |
