<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
<div align="center">

<img src="./logo-veiled-markets.png" alt="Veiled Markets" width="96"/>

# Veiled Markets on Solana

**Trade Solana's public prediction markets without showing your hand.**

The markets, prices, pools, volume and resolution all stay public on pm-AMM. What stays private is which wallet holds which position.
Money only ever returns to the wallet it came from.

**Devnet only · unaudited · trusted setup from a one-party ceremony (3 contributions on 2 machines + a Solana mainnet beacon; [details](circuits/ceremony/RESULT.md)).** See [Known limits](#known-limits-and-roadmap).

</div>

| | |
|---|---|
| **Event** | Solana Foundation "Perps and Prediction Markets", 1–8 Dec 2026. Bounty tracks: Spark "Best use of the pm-AMM" and Helius (free RPC) |
| **Cluster** | **Devnet**, with pm-AMM's devnet collateral (mUSDC, 6 decimals). No real money is used anywhere. |
| **Program** | `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i` ([devnet explorer](https://explorer.solana.com/address/DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i?cluster=devnet)) |
| **Devnet deployment** | Initialized on 2 Dec 2026 (09:49–09:58 UTC). A private round trip ran at 09:59 UTC: a deposit, a BUY, a SELL and a WITHDRAW to the origin wallet. The relayer was the only signer of the trades. Addresses and signatures: [`docs/solana/DEVNET.md`](docs/solana/DEVNET.md) and [below](#devnet). |
| **Live demo** | TODO(devnet): public demo URL. Today the devnet service runs on the team's machine; `scripts/deploy/serve-web.mjs` serves the app and the API on one origin behind a Cloudflare Tunnel. |
| **Videos** | Pitch (≤ 3 min): TODO(video): pitch video URL · Technical (≤ 5 min): TODO(video): technical video URL |
| **Built during the hackathon** | Everything in `solana/`, `circuits/`, `packages/sdk/`, `services/api/`, `web/`, `scripts/e2e/`, `spikes/` and `docs/solana/`. See [What's new during the hackathon](#whats-new-during-the-hackathon). |

## The problem, as a picture

Open **Radar** (`/radar` in the app) and pick any pm-AMM market on devnet. You get a ledger like this one
(from [screenshot 09](web/docs/screenshots/09-radar-veil-find-the-wallet.png)):

```
Sutli demo: SOL above $74 at 12-20 21:00 UTC?            YES 66.0¢   NO 34.0¢      ANYONE CAN SEE
OWNER                            YES        NO      VALUE
DY3USf…aRkb94  MARKET CREATOR    310.13     0       204.69
▨▨ VEILED POOL ▨▨  owners: not on chain    36.11      0       23.83     [ Find the wallet ]
```

Each holder appears with their wallet address, their side, their size and the value at the current price. Click
a wallet and you get its dossier: every open pm-AMM position it holds in every market, with sizes and value. Nobody
needs a login or an API key for this, because it is all read straight from the chain. That is what anyone can see
about any prediction-market trader on Solana today. A known wallet can have its edge copied and its size traded
against, and a bet on a sensitive question becomes public information about a person.

Now look at the last row: a hatched gold bar labelled **Veiled pool**, with `owners: not on chain`.
Press **Find the wallet**. The trail shows token accounts owned by the Veiled program's authority PDA (a program
address with no private key), the trades that moved shares into it, and the signer of each one: **the relayer, every
time**. The chain has no answer to "whose position is this?"

Screenshots: [Radar by market](web/docs/screenshots/03-radar-market.png),
[a wallet's dossier](web/docs/screenshots/04-radar-wallet.png),
[the Veiled pool row and "Find the wallet"](web/docs/screenshots/09-radar-veil-find-the-wallet.png).
The markets, prices and holders in these screenshots are live devnet pm-AMM data. The Veiled pool row in them comes
from the in-browser demo pool and is labelled DEMO. TODO(devnet): replace them with screenshots of the live devnet
pool.

## How it works

```
 your wallet ──(1) deposit USDC: public, screened, capped──────────────▶ Veiled pool (program PDAs)
                                                                          a note = Poseidon commitment bound to your wallet ("origin")
 your browser ─(2) Groth16 proof─▶ relayer ─tx─▶ veiled.transact:
                                                  verify ▸ nullify ▸ CPI pm-AMM swap ▸ insert notes   (one instruction)
                                                  outcome tokens stay in pool accounts; your position is an encrypted note
               (3) after resolution: REDEEM (the pool claims once via pm-AMM claim_winnings; notes redeem 1:1)
 your wallet ◀─(4) WITHDRAW: screened, and only to the wallet that deposited────────────────────────────
```

0. **Unlock.** You sign one message, and no transaction is involved. The browser derives your spending key and memo key
   from that signature, and keeps them in memory only. Phantom, Solflare and Backpack produce deterministic ed25519 signatures, so the
   same keys come back on any device. On first unlock the app asks for the signature twice and refuses any wallet whose
   two signatures differ (`circuits/NOTES.md` #5).
1. **Deposit.** This is the only transaction your wallet signs on the private side. It carries an Ed25519 screening
   attestation: an 89-byte message bound to the program ID, the wallet, an expiry and the cluster. The program checks
   it in the same transaction. The program also enforces a minimum and maximum per deposit, a 24-hour cap per wallet and
   a pool cap. It computes your note's `origin = Poseidon(wallet pubkey)` from the signer itself, so a depositor cannot
   claim someone else's origin.
2. **Trade privately.** Your browser builds the witness and a Groth16 proof in a Web Worker, measured at 823 ms for the
   first proof and 484 ms after that in headless Chrome (`packages/sdk/README.md`). The relayer then checks the request,
   verifies the proof off chain and simulates the transaction. It sends a v0 transaction with two lookup tables.
   Inside **one instruction** the program:
   - rebuilds all 12 public inputs (the note class comes from the action and the market record, never from the caller);
   - checks the root against the last 2,048 roots of the input tree;
   - decompresses and verifies the 128-byte proof;
   - creates the two nullifier PDAs;
   - CPIs pm-AMM `swap` signed by its Authority PDA;
   - measures exactly what the pool received;
   - inserts your change note and your new position note, and emits `Leaves` as a self-CPI event.

   The explorer shows the relayer as the only signer. Your wallet does not appear anywhere in the transaction.
3. **Redeem.** The first REDEEM in a resolved market settles the pool's whole position through pm-AMM
   `claim_winnings`. Winning notes then become private USDC notes 1:1, minus the relayer fee.
4. **Withdraw.** The proof reveals the notes' origin. The program pays out only when `origin_out == Poseidon(recipient)`
   and a fresh screening attestation for that recipient sits right before the instruction. The money goes to the
   recipient's canonical USDC token account.

Your notes are never stored by anyone in readable form. Each leaf carries a 79-byte AES-256-GCM memo, and your
browser finds your notes by trial-decrypting the memos the indexer serves (`packages/sdk/README.md`).

## Why Solana

<!-- Numbers: solana/README.md "Measured compute units and transaction sizes" (LiteSVM 0.18.3 with the devnet
     pm-AMM / p-token / Metaplex binaries), solana/NOTES.md (feature gates), spikes/pmamm-cpi/README.md (pm-AMM ELF). -->

- **The liquidity is already here.** pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) runs the same binary on
  devnet and mainnet. Veiled is a private account on top of that public liquidity. It is not another venue that would
  have to find its own.
- **Zero-knowledge verification is cheap.** Groth16 verification with 12 public inputs costs about 100k CU through
  the `alt_bn128` syscalls. Solana's Poseidon syscall gives the same output as circomlib, so the browser, the circuit and the
  program all compute the same hashes.
- **One transaction per private action.** Verify, nullify, swap on pm-AMM and insert all run in a single instruction,
  so a trade either happens completely or not at all.

| Instruction (measured, LiteSVM, real pm-AMM binary) | Compute units |
|---|---|
| `deposit` (with the attestation check) | 45,749 |
| `transact` BUY, typical | 404,616 – 415,490 |
| `transact` BUY, worst case found (40-swap sweep up to the whole vault, last minute before expiry) | 858,447 (budget 1,200,000) |
| `transact` SELL | 312,257 |
| `transact` REDEEM (first one settles inline / already settled) | 231,175 / 210,300 |
| `transact` WITHDRAW (with the Ed25519 attestation) | 200,555 |

pm-AMM's own swap math accounts for most of the BUY cost and most of its variation. It costs about 100k CU when the market was
already touched in the same second, and 450k–750k CU otherwise (`services/api/NOTES.md`).

**On devnet** (the 2 Dec smoke test, `docs/solana/DEVNET.md`):

| Transaction | CU | Size |
|---|--:|--:|
| Deposit | 47,399 | 877 B |
| BUY | 679,988 | 931 B |
| SELL | 633,091 | 931 B |
| WITHDRAW | 200,864 | 1,112 B |

The devnet trades fall in pm-AMM's slower accrual band, and the relayer requests 1.2M CU for every BUY and SELL. They
are smaller than the LiteSVM figures because the relayer's per-market lookup table holds every market key. WITHDRAW is
1,100 B plus the 12-byte priority-fee instruction (`services/api/NOTES.md`).

- **It fits in one packet.** Each proof goes on chain as **128 bytes** (compressed G1/G2 points), and the program
  decompresses them with the `alt_bn128` compression syscalls. That feature is active on devnet since epoch 716 and on
  mainnet since epoch 641 (`solana/NOTES.md`).

| Action | v0 transaction + 2 lookup tables | Headroom to 1,232 B |
|---|---|---|
| BUY / SELL / REDEEM | 954 B | 278 B |
| WITHDRAW (with the attestation instruction) | 1,100 B | 132 B |

With the uncompressed 256-byte proof, WITHDRAW from a closed tree measured 1,229 B, 3 bytes under the limit. The
compressed form costs about 16.3k CU more per action. The same BUY sent as a legacy transaction does not fit, and a test asserts that.
- **The relayer pays.** It covers transaction fees and nullifier rent in SOL and charges a USDC fee that is bound
  into the proof and capped on chain. Your wallet needs SOL only for the deposit.

## Why the pm-AMM

<!-- Curve: web/src/data/pmamm-math.ts and packages/sdk/src/pmamm/math.ts (numerics from @pm-amm/sdk 0.2.0). -->

pm-AMM prices outcome tokens on a Gaussian curve: `x = L(uΦ(u)+φ(u)−u)`, `y = L(uΦ(u)+φ(u))` with
`L = L₀·√(T−t)`, and the price is `P = Φ((y−x)/L)`. Veiled builds on it for four reasons:

- **The pool can trade from a PDA, atomically, inside the instruction that checks the proof.** pm-AMM always quotes
  from public on-chain state, which lets the proof bind `min_output` and lets the relayer simulate before sending. An order book
  would need resting orders, and those would sit in public and need a live key to cancel.
- **Positions can be sold before resolution.** That gives SELL, and not only REDEEM. A parimutuel pool would lock every stake until the end.
- **Outcome tokens are standard SPL tokens.** One Authority PDA owns the pool's YES, NO and USDC accounts, and a single
  `claim_winnings` per market settles every private holder at once.
- **Market creation is open.** Veiled can create its own curated markets with its Authority PDA as the market
  authority. The creator half of pm-AMM's fee then flows into the Veiled Treasury, which pays for relaying.

**How deep the integration goes.** Veiled CPIs five pm-AMM instructions: `swap`, `claim_winnings`,
`initialize_market`, `deposit_liquidity` and `resolve_market`. It pins pm-AMM's program ID and the market account
layout, and caps each private BUY at `max_buy_bps` (default 10 %) of the USDC in the market's vault. Quotes, Radar and
the market index all use pm-AMM's own math package (`@pm-amm/sdk` 0.2.0).

## Trust model and compliance

The pool hides your positions from the public. It does not hide them from the law.

<!-- docs/solana/PRD.md §6; also shown on the app's /trust page (web/src/pages/Trust.tsx). -->

| Party | Sees | Can | Cannot |
|---|---|---|---|
| Public / explorers | Deposits and withdrawals (wallet, amount); every pool trade (market, side, amount, time) | Correlate by timing if a user trades right after depositing | Link a trade or a position to a wallet |
| Relayer | Same as public, plus request metadata (IP) | Delay or refuse to relay | Change the action, amount, fee or recipient (bound by the proof); steal funds |
| Admin multisig | Same as public | Pause deposits, list or delist markets for new buys, change caps; change fees or the screening key only after a public timelock (10 min on devnet, 72 h on mainnet); upgrade the program; resolve curated markets | Freeze withdrawals instantly; take more than the capped fee; send fees anywhere but Treasury; spend user notes |
| Screening service | Depositing and withdrawing wallets | Refuse an attestation for a specific wallet, which can block that wallet's exit (the compliance trade-off) | See positions |
| Market creator (external markets) | Same as public | Resolve its market; trade against the pool like any counterparty | Touch notes. External markets are vetted before they are listed for private buys |
| User | Own notes | Disclose any note or the full history | Send value to another person inside the pool |

| Control | Rule | Enforced by |
|---|---|---|
| A1 Screened deposits | Signed attestation for the depositing wallet (Range risk API when a key is set, otherwise a deny list on devnet) | program + services |
| A2 Caps | Minimum and maximum per deposit, 24-hour cap per wallet, pool cap measured on the USDC the pool actually holds | program |
| A3 Screened exits | Every WITHDRAW needs an attestation for the recipient | program |
| A4 Pause deposits only | The guardian can pause deposits; trades, redemptions and withdrawals can never be paused | program |
| A5 Selective disclosure | A receipt for one note, or a viewing key for the full history, checkable against the chain at `/verify` | SDK + web |
| B1 Origin-bound notes | Value never changes owner inside the pool; a withdrawal can pay only the wallet that deposited | circuit + program |

## Security review status

- **Review.** On 2 Dec 2026 we ran a separate review of the program and circuit at commit `20535bf`, with a proof of concept
  for each finding: [`docs/solana/reviews/program-review-2026-12-02.md`](docs/solana/reviews/program-review-2026-12-02.md).
  It found **1 critical, 1 high, 3 medium, 1 low and 7 informational** issues. It found no way to steal another user's notes,
  double-spend or make the pool insolvent. The serious findings broke the compliance guarantee and availability:
  - **F-01 (critical).** An uncapped relayer fee sent to any token account could move value to an unscreened wallet.
  - **F-02, F-03, F-04.** A full tree, a flushed root history or admin settings could block withdrawals.
  - **F-05.** A thin market controlled by its creator could absorb a private buy.
  - **F-06.** The TVL cap drifted away from the real pool balance.
- **Fixes.** All six findings are fixed: fees go only to Treasury and are capped at 1 USDC; trees roll over and keep
  2,048 roots each; settings that affect exits are bounded and timelocked; external markets start unlisted and BUY is
  capped; the TVL cap reads the live pool balance. Informational items I-01 (program ID in the attestation) and I-07
  (proof validity ≤ 1 h) are fixed as well. Each fix has a regression test in `solana/tests/tests/review_poc.rs` (11 tests).
  The fixes are recorded in `docs/solana/ARCHITECTURE.md` §12.
- **Not yet done.** No external audit. The fixed code has not been reviewed again by anyone outside the team. The proving key
  has a **single contributor**, so whoever ran that setup could forge proofs. The program accepts that key only on localnet
  and devnet: `initialize` checks the key's setup level against the cluster. The upgrade authority can replace the program.
  The residual risks are listed on the Trust page and in [Known limits](#known-limits-and-roadmap).

## What's new during the hackathon

Veiled Markets existed before this hackathon as a NEAR app; its README is now
[`docs/near/README-near.md`](docs/near/README-near.md). The git tag **`pre-solana-hackathon`** marks that baseline
(15 Nov 2026). The first Solana commit is dated 2 Dec 2026 01:34 UTC, after the event opened on 1 Dec 13:30 UTC.

<!-- git diff --stat / --name-status / --numstat pre-solana-hackathon..HEAD, at commit 0c16fa4.
     Line counts exclude lockfiles, generated IDLs, circuit build artifacts, fixtures, JSON and screenshots. -->

`git diff --name-status pre-solana-hackathon..HEAD` lists **only added files: 360, and no baseline file modified**.
The NEAR and Aleo directories are untouched. The table counts the hand-written part: 292 of those files. It leaves out
lockfiles, generated IDLs, circuit build artifacts, fixtures, JSON and screenshots.

| Added | What | Files | Lines |
|---|---|---:|---:|
| `solana/` | Anchor program `veiled`, LiteSVM test suite, SDK client tests, build/test/deploy scripts | 41 | 8,570 |
| `circuits/` | `spend_v2.circom` (origin binding, minted-note binding, origin reveal), tests, Rust cross-checks, ceremony tooling and contributor kit | 20 | 2,883 |
| `packages/sdk/` | `@veiled/sdk`: notes, memos, ext hash, trees, prover, wallet planning, program client, pm-AMM, API client | 41 | 8,707 |
| `services/api/` | Relayer, indexer, screening, market index, Radar | 49 | 8,221 |
| `web/` | Production web app, unit and Playwright tests | 97 | 12,394 |
| `scripts/e2e/` | Localnet harness: real pm-AMM, p-token and Metaplex binaries, full private flow and refusals | 9 | 822 |
| `spikes/` | 2 Dec spikes: NEAR circuit verified on Solana; verify + nullify + pm-AMM CPI + insert in one instruction | 27 | 2,714 |
| `docs/solana/` | Rules snapshot, research, positioning, PRD, architecture, security review | 8 | 2,409 |

**What we reused, and say so.** The new circuit `spend_v2` is derived from the NEAR circuit
(`near/circuits/spend.circom`): it adds origin binding and needs a new setup. The services reuse the relayer's guard
pattern (client IP behind trusted proxies, a sliding-window limiter, an off-chain proof check before spending gas,
per-nullifier rate limits) from `backend/`. The web app reuses the brand (palette, hatched veil, Instrument Sans) and
the prover-in-a-Web-Worker pattern from `frontend/`. The NEAR version's own AMM, turbo rounds, parlays, governance and
AI resolver are **not** part of this build.

## Repository map

| Path | What |
|---|---|
| [`solana/`](solana/README.md) | Anchor 1.2.2 program `veiled`, IDL, LiteSVM tests, SDK client tests, scripts. Details: [`solana/NOTES.md`](solana/NOTES.md) |
| [`circuits/`](circuits/NOTES.md) | `spend_v2.circom`, build artifacts (wasm, DEV zkey, vk), fixtures, `vkgen/` (Rust cross-checks), [`ceremony/`](circuits/ceremony/README.md) |
| [`packages/sdk/`](packages/sdk/README.md) | `@veiled/sdk`, the TypeScript SDK shared by the web app, services and e2e |
| [`services/api/`](services/api/README.md) | Node 22 service: relayer, indexer, screening, markets, Radar. Integration notes: [`NOTES.md`](services/api/NOTES.md) |
| [`web/`](web/README.md) | React app: Landing, Markets, Market, Portfolio, Radar, Trust, Verify, Docs. Design: [`DESIGN.md`](web/DESIGN.md) |
| `scripts/e2e/` | Localnet end-to-end harness |
| `spikes/` | Evidence from 2 Dec: [`solana-zk`](spikes/solana-zk/README.md), [`pmamm-cpi`](spikes/pmamm-cpi/README.md) |
| [`docs/solana/`](docs/solana/) | Rules, research, positioning, PRD, architecture, review, submission texts |
| `frontend/`, `backend/`, `near/`, `sdk/`, `docs/near/` | **Pre-hackathon baseline** (NEAR, with the Aleo app layer). Not used by the Solana build. |

## How to run

Toolchain: Rust with the Solana CLI (`cargo-build-sbf` 3.1.14), Anchor 1.2.2, Node 22, circom 2.2.3. The scripts
default their caches to the authors' build drive, so set your own before you start:

```bash
export VEILED_B=$HOME/.cache/veiled/b            # program build, cargo and the Rust toolchain for LiteSVM
export CIRCUITS_CACHE=$HOME/.cache/veiled/circuits
export E2E_DIR=$HOME/.cache/veiled/e2e
```

### Tests

<!-- Counts: circuits/NOTES.md, packages/sdk/README.md, solana/README.md, web/README.md. Re-run 2 Dec 2026 ~09:51–10:10 UTC
     at commit 0c16fa4: circuit 32/32, SDK 59/59, program (LiteSVM) 86/86, services 206 passed + 10 Postgres-only
     skipped, web unit 54/54. vkgen, sdk-tests and Playwright counts are from the READMEs, not re-run. -->

| Suite | Command | Tests |
|---|---|---:|
| Circuit: valid spends, every negative case, R1CS tampering of all 12 public signals | `cd circuits && npm ci && npm test` | 32 |
| Circuit fixtures through groth16-solana and solana-bn254 (Rust) | `cd circuits/vkgen && cargo test --release` | 8 |
| SDK against the circuit fixtures; wallet, re-proving, blinding (I-02) | `cd packages/sdk && npm ci && npm test` | 59 |
| Program, LiteSVM with the real pm-AMM, p-token and Metaplex binaries | `cd solana && ./scripts/build.sh && ./scripts/test.sh` | 86 |
| Program client, byte-for-byte against Anchor, plus one localnet test | `cd solana && ./scripts/test-sdk.sh` | 14 + 1 |
| Services (10 need `PG_TEST_URL`) | `cd services/api && npm ci && npm test` | 216 |
| Web unit (real spend_v2 proofs in the demo engine) | `cd web && npm install && npm test` | 54 |
| Web Playwright, desktop and mobile | `cd web && npm run e2e` | 30 |

That makes 500 tests across 8 suites. The program suite breaks down as `admin` 15, `deposit` 10, `market` 8, `transact` 28,
`fixtures` 5, `trees` 5, `review_poc` 11, `invariants` 1 (a randomized run that checks pool solvency after every step) and `perf` 3
(CU and size assertions).

### End to end on localnet

```bash
scripts/e2e/run.sh     # validator with real pm-AMM / p-token / Metaplex + the built veiled.so, a pm-AMM market,
                       # the services API, smoke checks, then the private flow (about 8 minutes)
scripts/e2e/stop.sh
```

The private flow takes these steps:
1. It initializes Veiled and builds tree 0.
2. It creates a pm-AMM market and registers it through the relayer, where it starts unlisted.
3. It makes a screened deposit.
4. It shows a BUY refused on the unlisted market, lists the market, and shows a BUY over the cap refused.
5. It proves with the real circuit and relays BUY, SELL, REDEEM (after resolve and settle) and a WITHDRAW to the origin wallet.

For each relayed transaction it checks the size, that only the relayer signed, that the events agree with the indexer
and that the wallet's root equals the chain's. It also checks that Treasury received exactly the four relay fees. It ends
with refusals that move nothing: a withdrawal re-addressed after proving, a valid proof paying a non-origin wallet, a
spent note in a new pair, an expired `valid_until`, and a `valid_until` more than an hour ahead.

### Web app

```bash
cd services/api && npm ci && npm run build
RPC_URL=https://api.devnet.solana.com MAINNET_RPC_URL=https://api.mainnet-beta.solana.com npm start   # :8787
cd web && npm install && npm run dev    # http://localhost:5173
```

Without the API, add `?source=mock` to any page for demo data. With `VITE_PRIVATE_ENGINE=auto` (the default), the app
uses the real private engine as soon as `/v1/config` reports the program deployed and the relayer enabled. Until then
it runs a demo pool in the browser: the keys, notes and Groth16 proofs are real, the chain side is simulated, and a banner
says so.

### Devnet

Full record: [`docs/solana/DEVNET.md`](docs/solana/DEVNET.md). It covers the addresses, the Config values, the bootstrap
signatures, the curated and external markets (and how the external ones were vetted) and SOL spent. Deployment steps are in
[`solana/README.md`](solana/README.md#deploy-devnet), and the service runbook is in
[`services/api/README.md`](services/api/README.md).

| What | Devnet |
|---|---|
| Admin and upgrade authority | `DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R`: **a single key for now, not yet a multisig** |
| Guardian (can only pause deposits) | `HdpqoXu6VoV9V4uBCgyMJdY36BGF7VaB59kNWt4Jom2M` |
| Treasury USDC (every relay fee) | `CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85` |
| Config | min/max fee 0.01 / 0.2 mUSDC; deposit 1–1,000 mUSDC; 5,000 mUSDC per wallet per 24 h; pool cap 100,000 mUSDC; BUY ≤ 10 % of the market vault |
| Markets | 2 Veiled-curated markets with written resolution sources (Coinbase SOL-USD candle, Pyth cross-check). 5 external markets, vetted from the 315 live mUSDC pm-AMM markets (50 passed; at most one per creator), registered by the relayer and listed by the admin |

Smoke test, 2 Dec 09:59 UTC, run by a team wallet (`7dyU4s…Z5M4`):

| Step | Signer | User's key in the transaction? | Explorer |
|---|---|---|---|
| Deposit 50 mUSDC (screened) | user | yes, public by design | [25D91S…rVXvZ](https://explorer.solana.com/tx/25D91SLiNAJbooKzfCv6nKe2oJa3DBmyffD8ZVwruwG8Y9TmqAVhcw1GfabLps5VnDtfjCZDi9cofPSHF1KrVXvZ?cluster=devnet) |
| BUY 5 mUSDC → YES (curated market) | **relayer** | **no** | [5Bf3SW…VMVFnB3](https://explorer.solana.com/tx/5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3?cluster=devnet) |
| SELL half the YES | **relayer** | **no** | [67fT8j…wxsbhh](https://explorer.solana.com/tx/67fT8jWvtvpbFPFkHH9TzFMqbNddTat2P8str8iHUgREffNV7FGGysy3QQxYwqhNR1SrNHQSmqHk8v5EZmwxsbhh?cluster=devnet) |
| WITHDRAW 40 mUSDC to the origin wallet (39.8 received) | relayer | yes, as the recipient | [4Fp7UA…gLR39](https://explorer.solana.com/tx/4Fp7UA2y9xkLiFD1G2tKAmU83SZuLTxqqzP7kjm66zER2iSzu6vvbu3ys1HB6pk2NQD3t8jvups26EcbiSZgLR39?cluster=devnet) |

The check searched the account keys (including those loaded from lookup tables) and every byte of each message for the
user's public key and USDC account. It found them only in the deposit and the withdrawal. These four transactions
are a team test, not user traction.

## Known limits and roadmap

**Limits today**
- **The devnet admin is one key.** The admin and upgrade authority on devnet is a single key (`DcrXyn…`). The planned
  Squads multisig is not in place yet, so read "Admin multisig" in the trust table as the target.
- **Devnet only.** No real money. Mainnet waits on the ceremony, an external audit and a legal review. In v1 the relayer
  refuses to start on mainnet.
- **The anonymity set is small at launch.** A position hides among the pool's other users, and there are few of them at
  first. Timing gives things away: depositing and trading a minute later while nobody else is active lets an observer guess. Deposits and
  withdrawals are public, so the net result of each deposit-to-exit is visible. The positions in between are not.
- **The trusted setup has a single contributor** until the multi-party ceremony runs. The tooling and contributor kit
  are in `circuits/ceremony/`.
- **Pooled settlement is all-or-nothing per market.** If pm-AMM's claim fails for a market, no private winner of that
  market can redeem until it succeeds. An expired market that is never resolved locks its shares.
- **Screening can block an exit.** The screening service can refuse a specific wallet. That is the price of screened exits.
- **Counterparties can win your stake.** Trading moves value to the other side of the market, as it would without
  Veiled. B1 holds per note, not economically. This is why external markets are vetted and buys are capped.
- **Each action's nullifier rent (2 × 946,560 lamports) is not recovered.**
- **Not built:** an AI resolver for curated markets (the admin resolves them through `resolve_curated_market`), the
  Privacy Rings exit rail, and on-chain relayer registration (the operator is reimbursed from Treasury by the admin).

**Roadmap**
1. Run the multi-party phase-2 ceremony: at least 3 contributors, then a Solana slot-hash beacon announced at least
   9,000 slots ahead.
2. External audit of the program, circuit and relayer, followed by a legal review, before any mainnet deployment.
3. A compressed nullifier set (an indexed Merkle tree or Light compressed accounts) to remove the per-action rent.
4. An exit to Helius Privacy Rings, so proceeds land in the balance Solflare Private Mode shows.
5. **Perps (v2):** the same private account trading Phoenix perps through an adapter. This is not started. The open
   design question is that a keeper needs liquidation data.

## Docs

| Document | What |
|---|---|
| [`docs/solana/PRD.md`](docs/solana/PRD.md) | Product requirements, flows F1–F11, trust model, demo script |
| [`docs/solana/ARCHITECTURE.md`](docs/solana/ARCHITECTURE.md) | Interfaces: note scheme, circuit, accounts, instructions, events, ext hash, compliance, HTTP API; §12 change log |
| [`docs/solana/reviews/program-review-2026-12-02.md`](docs/solana/reviews/program-review-2026-12-02.md) | Security review with PoCs |
| [`docs/solana/POSITIONING.md`](docs/solana/POSITIONING.md) | Positioning and judge fit (Indonesian) |
| [`docs/solana/research/`](docs/solana/research/) | Judges and organizer, problem and competition, feasibility and compliance |
| [`docs/solana/RULES_2026-12-02.md`](docs/solana/RULES_2026-12-02.md) | Event rules snapshot |
| [`docs/solana/submission/`](docs/solana/submission/) | Submission form text, video scripts, judge Q&A, rubric self-score |
| [`solana/README.md`](solana/README.md), [`solana/NOTES.md`](solana/NOTES.md) | Program: build, test, deploy, CU and sizes, security notes, deviations |
| [`circuits/NOTES.md`](circuits/NOTES.md), [`circuits/ceremony/README.md`](circuits/ceremony/README.md) | Circuit choices and checks; ceremony |
| [`packages/sdk/README.md`](packages/sdk/README.md) | SDK usage |
| [`services/api/README.md`](services/api/README.md) | Service: run, configure, deploy, endpoints, ops runbook |
| [`web/README.md`](web/README.md), [`web/DESIGN.md`](web/DESIGN.md) | Web app and design system |

## Open-source components

The project uses these open-source components:

| Part | Components |
|---|---|
| Program | `anchor-lang` 1.2.2, `groth16-solana` 0.3.1, `solana-bn254` 3.2.1, `solana-poseidon` 5.0.1; tests with LiteSVM 0.18.3 |
| Circuit | circom 2.2.3, circomlib 2.0.5, circomlibjs 0.1.7, snarkjs 0.7.5, PSE Perpetual Powers of Tau (`ppot_0080_15.ptau`) |
| SDK and services | `@anchor-lang/core` 1.2.2, `@solana/web3.js`, `@pm-amm/sdk` 0.2.0, `poseidon-lite`, `@noble/*`, Fastify 5, zod, `pg` |
| Web | React 18, Vite 6, TypeScript, Tailwind CSS 3, TanStack Query, Radix UI, Solana wallet adapter, Playwright, Lighthouse |
| On chain | The pm-AMM program by PREDICT / Spark (`GV1F…N16y`). Veiled calls it and does not modify it. |

## License

MIT, see [LICENSE](LICENSE).
