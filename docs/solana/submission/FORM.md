<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
# Submission form: text for every field

- **Form.** hackathons.solana.com → Perps and Prediction Markets → Submit Project. It has five steps: Project Info → Links → Team & Contact
  → Bounty Tracks → Review & Submit. Field names and limits come from the platform's submit-form bundle, dumped 2 Dec
  (`~/Project-MDlabs/Solana/perps-prediction-markets/docs/.scout-dumps/2026-12-02/js/`, module `94881`): Short
  Description ≤ 280 characters, Full Description ≤ 5,000, contact ≤ 300, and at most 3 bounty tracks.
- **Deadline.** **2026-12-08 21:00 UTC** (Tue 8 Dec 4:00 pm ET; **Wed 9 Dec 05:00 WITA**). We re-checked it on the live
  page on 2026-12-02 at about 09:45 UTC: the payload has `submission_deadline` `2026-12-08T21:00:00.000Z`, 1,222 registered and 39
  submissions. Edits are allowed until the deadline. Projects stay private until judging ends (15 Dec 21:00 UTC).
- **Before pasting.** Replace every `TODO(...)` and keep the Full Description under 5,000 characters. The draft below is
  4,920 characters.

---

## Step 1: Project Info

### Project Name

```
Veiled Markets
```

### Short Description (270 / 280)

```
Private positions on public Solana prediction markets. Trade listed pm-AMM markets through one ZK pool: your browser proves, a relayer submits, and the chain shows only the pool. Deposits and exits are screened, and money only returns to the wallet it came from. Devnet.
```

### Full Description (Markdown, 4,920 / 5,000 as drafted)

The devnet facts come from `docs/solana/DEVNET.md` (smoke test, 2 Dec 09:59 UTC). There are 80 characters of headroom.
On 2 Dec the devnet service ran on the **public** RPC: `HELIUS_RPC_URL` was unset, and the bootstrap hit 429s. Once it runs
on Helius, add `- Indexer, relayer and Radar read devnet through Helius RPC.` (60 characters) under "What works today".
The Helius bounty asks to be mentioned "if we helped", so add the line only when it is true. That is TODO(devnet): switch the
service to Helius RPC.

```markdown
**Every prediction-market bet on Solana is public.** Look up a wallet and you see its side, size and timing in every market. Veiled lets you trade the same public pm-AMM markets without that link. Your browser builds a Groth16 proof, a relayer submits it, and the chain shows only the Veiled pool. Money only ever returns to the wallet it came from.

Status: **devnet only, unaudited, trusted setup from a one-party ceremony (3 contributions on 2 machines, Solana mainnet beacon).** Program `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i`.

### Who it is for
Veiled is for traders whose wallet is already known: a leaderboard account, a fund, a public figure. Their edge gets copied, their size gets traded against, and a bet on a sensitive question becomes public information about a person. The app's Radar page shows this on live devnet data: who holds what in any pm-AMM market, and every open position of any wallet.

### How it works
1. **Deposit** USDC from your wallet. The deposit is public, screened (a signed attestation checked on chain) and capped.
2. **Trade privately.** One instruction verifies the proof, records two nullifiers, CPIs pm-AMM `swap` from the pool's PDA and inserts your new notes. The relayer is the only signer. Your position is an encrypted note that only your keys open.
3. **Redeem** after resolution. The pool claims once through `claim_winnings`.
4. **Withdraw** only to the wallet that deposited. The circuit binds every note to its origin wallet and the program checks it, together with a screening attestation for the recipient.

### Why Solana
- The liquidity is already here. pm-AMM runs the same program on devnet and mainnet, so Veiled is a private account on that liquidity, not a new venue.
- Each private action is one transaction. Measured in LiteSVM against the real pm-AMM binary: BUY 404,616–415,490 CU typical and 858,447 at the worst case found, SELL 312,257, WITHDRAW 200,555. Groth16 verification costs about 100k CU with the alt_bn128 syscalls.
- A 128-byte compressed proof keeps every action in one packet: BUY is 954 B and WITHDRAW 1,100 B, against a 1,232 B limit.
- The relayer pays the network costs, so your wallet signs only the deposit.

### Why the pm-AMM (Spark track)
The pool must trade atomically from a PDA, inside the same instruction that checks the proof. pm-AMM always quotes from public state, so the proof can bind `min_output` and the relayer can simulate first. There is no resting order to expose or cancel, and a position can be sold before expiry. Veiled CPIs five pm-AMM instructions (`swap`, `claim_winnings`, `initialize_market`, `deposit_liquidity`, `resolve_market`). It caps each private buy at 10% of the market vault's USDC. On Veiled-curated markets it routes the creator half of the fee to its Treasury, which pays for relaying.

### Trust and compliance
Veiled is private from the public, not from the law:
- Deposits and withdrawals are public and screened, and amounts are capped.
- Value cannot move between people inside the pool.
- The guardian can pause deposits but never withdrawals.
- Fee and screening-key changes are timelocked.
- Users can disclose one note or their whole history with a viewing key.

The Trust page lists who sees what and who can do what, along with every known limit.

### Security
On 2 Dec we reviewed the program and circuit and wrote a proof of concept for every finding. The review found 1 critical, 1 high, 3 medium and 1 low issue. All six are fixed, and each has a regression test. It found no way to steal notes, double-spend or make the pool insolvent. There has been no external audit yet.

### What we built during the hackathon
Veiled existed on NEAR before this event; the git tag `pre-solana-hackathon` marks that version. Everything here was added after the tag: 360 files, with no baseline file modified. That covers the Anchor program, the spend_v2 circuit (origin binding is new), the SDK, the relayer/indexer/screening/Radar service, the web app, the e2e harness and the spikes. We reused the NEAR circuit's structure, the relayer's guard pattern and the brand.

### What works today
- On localnet, the full private flow (deposit, BUY, SELL, REDEEM, WITHDRAW) runs through the real program, relayer, circuit and pm-AMM binary, scripted in `scripts/e2e`, along with the refusal cases.
- On devnet (2 Dec), a deposit, BUY, SELL and WITHDRAW ran on the program. The user's key is only in the deposit and the withdrawal ([relayer-signed BUY](https://explorer.solana.com/tx/5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3?cluster=devnet)).
- 500 automated tests cover the circuit, SDK, program, services and web.

### Next
A multi-party trusted-setup ceremony (the tooling is ready), an external audit and a legal review, all before any mainnet launch. After that: Privacy Rings as an exit rail, and private perps on Phoenix with the same account (v2).

Open-source components are listed in the README.
```

Sources for every number: `solana/README.md` (CU, sizes), `docs/solana/reviews/program-review-2026-12-02.md`
(findings), `git diff --name-status pre-solana-hackathon..HEAD` (360 added files at commit `0c16fa4`; re-count before
submitting, since later commits add files), `docs/solana/DEVNET.md` (devnet round trip), and the README test table
(500 tests).

**Traction, stated honestly.** Spark's biggest weight is traction ("real, on-chain results"). As of 2 Dec the only
private activity on devnet is the team's smoke test:
- 1 wallet;
- 1 deposit and 3 relayed actions (BUY, SELL, WITHDRAW);
- 0.6 mUSDC of relay fees and 0.07 mUSDC of pm-AMM creator fees into Treasury.

Do not present that as users. If testers join before the deadline, count them as follows:
- wallets = distinct `depositor` in `Deposited` events, **minus the team's wallets**;
- trades = `Leaves` events with action 1 or 2;
- volume = the sum of their swap amounts.

Read the events from program `DUq696…` on devnet, through the services indexer or `eventsFromTransaction`. Then add one
line: `- Devnet testers: TODO(devnet): N wallets, N private trades, N mUSDC volume.` Never round these numbers up.

---

## Step 2: Links (at least one required)

| Field | Value |
|---|---|
| GitHub Repository | `https://github.com/mdlog/veiled-markets-solana` (the default branch is `solana`). **The repo is PRIVATE today** (checked with `gh repo view` on 2 Dec). Spark requires "a public repo"; see the checklist. |
| Demo URL | TODO(devnet): public demo URL. The devnet service runs only on `127.0.0.1:18790` today (`docs/solana/DEVNET.md`). Serve `web/dist` and the API on one origin with `scripts/deploy/serve-web.mjs` behind the Cloudflare Tunnel. Then check in a fresh browser that the yellow DEMO banner is gone, because `auto` mode switches to the real engine once `/v1/config` reports the program deployed and the relayer on. |
| Pitch Video URL | TODO(video): pitch video URL (YouTube or Loom; script in `PITCH_VIDEO.md`, ≤ 3:00) |
| Technical Video URL | TODO(video): technical video URL (script in `TECH_VIDEO.md`, ≤ 5:00) |

The rules set no video length. The 3- and 5-minute limits match what all five winners of the platform's previous event
(Stocklana) submitted (`docs/solana/research/01-judges-organizer.md` §4).

---

## Step 3: Team & Contact

| Field | Value |
|---|---|
| Team | Invite each teammate by platform username. They must be registered in this hackathon. Prizes go to the **team lead's linked wallet**. |
| How can judges reach you? (≤ 300 characters, seen only by judges, admins and the team) | Use the **same email you signed up to Helius with**, because the Helius bounty finds your account by it. Template: `Email: TODO(user): Helius signup email · Telegram: TODO(user): handle · replies within 12 h (UTC+8)` |

---

## Step 4: Bounty Tracks (at most 3)

### Pick 1: "Best use of the pm-AMM by PREDICT" (Spark): $1,000 investment, plus support to raise up to $25,000 on Backable

- **Eligibility.** The bounty says "The pm-AMM must be a core part of the product, not a side feature or a mock". Veiled has
  no other venue: every private BUY, SELL and REDEEM is a CPI into pm-AMM from the pool's PDA, and curated markets are
  created, funded and resolved through pm-AMM CPIs. On devnet this is shown by the relayer-signed BUY and SELL on a
  Veiled-curated pm-AMM market (`docs/solana/DEVNET.md`). The second condition, "Working code with a public repo and a short
  demo", is **not met yet**: the repo is private, and there is no public demo URL or video.
- **How we score on its criteria.**

| Criterion | Our case | Honest weakness |
|---|---|---|
| Traction (biggest weight) | The team's devnet smoke test only: 1 wallet, 3 relayed actions, 0.07 mUSDC of creator fees. TODO(devnet): tester numbers, if any. | Devnet only (legal limit for the team; see `JUDGE_QA.md` Q10). No users. Expect a low score here. |
| Why the pm-AMM | Atomic PDA trading inside the proof-checking instruction, a quote from public state so `min_output` can be bound, SELL before expiry, SPL outcome tokens, one claim per market | We did not benchmark an LMSR or an order book. The argument is design fit, not a measurement. |
| Narrative | "Public markets, private positions", the Solana Foundation's own Privacy Rings thesis applied to prediction markets | Insider-trading optics: we answer them with compliance controls (Q2) |
| Depth of integration | Five pm-AMM instructions by CPI, the buy cap read from the pm-AMM vault, Radar and quotes on `@pm-amm/sdk` math | — |
| Product today | Localnet e2e of the full flow. A devnet round trip on the deployed program. The web app on live devnet pm-AMM data. | The app is not publicly hosted, so judges can't click through it yet |
| Standalone potential | A private account for any pm-AMM market, with v2 perps on the same account | Mainnet is gated on the ceremony, an audit and a legal review |

### Pick 2: "Free Helius RPC for All Hackathon Participants" (Helius): 1 month of the Helius Developer plan

- **Why.** The bounty judges nothing: it upgrades the account whose email appears in "How can judges reach you?". We need
  it. The devnet bootstrap on 2 Dec ran on the public RPC and hit "429 Connection rate limits exceeded" while indexing the
  315 live markets (`docs/solana/DEVNET.md`). Setting `HELIUS_RPC_URL` before `run-service.sh` switches the service to
  Helius, and the scripts never echo that URL. `docs/solana/ARCHITECTURE.md` §8 already names Helius devnet. Helius also
  builds Privacy Rings, the exit rail on our roadmap; that integration is **not built**, so do not claim it.
- **Requirement.** Sign up at dashboard.helius.dev first, with the email you will put in the contact field.

### Slot 3: leave it empty

The only other bounty listed is "OrbitFlare Free RPC". It also judges nothing, and it asks to be mentioned only "if we helped".
Select it only if you claim it through OrbitFlare's Discord and actually run the services on it. Otherwise leave the
slot empty, because a track we did not use adds nothing.

---

## Step 5: Review & Submit: checklist of steps only the user can do

- [ ] **Make the repository public.** `mdlog/veiled-markets-solana` is private today. Before you flip it:
  - Run a full-history secret scan, for example `gitleaks detect`. Our quick pattern scan of history on 2 Dec found only test
    placeholders (`sk-ant-test`, `api-key=SECRET123`, a test signature). `.env` was never committed, and
    `frontend/.env.production` holds only two public URLs.
  - The NEAR-era `near-upstream` remote is fetch-only and not affected.
- [ ] **Commit** what this packaging left in the working tree. The rename `README.md → docs/near/README-near.md` is **staged**. The
  new `README.md` and `docs/solana/submission/*` are untracked, and nothing was committed. Note that another
  workstream committing in the meantime would include the staged rename.
- [ ] **Link a Solana wallet** to the profile ("Link a Solana wallet to submit projects and receive prizes"). Prizes are
  paid to the team lead's wallet.
- [ ] Confirm the profile shows **Registered** for this hackathon.
- [ ] **Sign up to Helius** with the email you will use in the contact field.
- [ ] Fill **How can judges reach you?** (≤ 300 characters).
- [ ] **Invite teammates** (they must be registered) and set the team lead.
- [ ] Upload the **pitch video** (≤ 3:00) and the **technical video** (≤ 5:00), and paste both URLs.
- [ ] Paste the **Demo URL** once the app is publicly hosted against the devnet service. Open it in a fresh browser to make sure the banner does not say "Demo".
- [ ] Replace every placeholder: `grep -rn 'TODO(' README.md docs/solana/submission/`.
- [ ] Team, not user-only: commit `docs/solana/DEVNET.md`, and **commit `scripts/devnet/`**. That folder is hidden by
  `/scripts/*` in `.git/info/exclude`, so it is not in the repo today, and DEVNET.md's "How to run it again" points at
  files judges cannot see. Use `git add -f scripts/devnet`, but never its `node_modules/` or any key path.
- [ ] Select the bounty tracks (Spark, Helius).
- [ ] **Submit early.** Helius asks for early submission, and edits stay open until **8 Dec 21:00 UTC (9 Dec 05:00 WITA)**.
  Re-check the deadline on the event page on the day.

### Formal requirements, checked against `docs/solana/RULES_2026-12-02.md`

| Requirement | Status |
|---|---|
| Register, then Submit Project before the deadline | ☐ user |
| At least one link (GitHub, demo or video) | ☑ GitHub, once the repo is public; demo and videos TODO |
| Contact for judges | ☐ user |
| Linked Solana wallet | ☐ user |
| One submission per team | ☑ one submission, up to 3 tracks |
| "Building on an existing project? Say in your description what you added" | ☑ "What we built during the hackathon" (Full Description) and the README section, both measured against `pre-solana-hackathon` |
| "Only work built during the hackathon is judged" | ☑ the first commit after the tag is 2 Dec 01:34 UTC, after the 1 Dec 13:30 UTC launch, and all 360 files are additions |
| "Open-source components are fine if you say so" | ☑ README, "Open-source components" |
| Spark: pm-AMM core, not a mock | ☑ in code; ☑ relayer-signed BUY/SELL on a curated pm-AMM market on devnet (`DEVNET.md`) |
| Spark: public repo and short demo | ☐ repo public; ☐ demo |
| Helius: contact email = Helius signup email | ☐ user |
