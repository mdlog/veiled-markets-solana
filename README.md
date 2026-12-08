<div align="center">

<img src="./logo-veiled-markets.png" alt="Veiled Markets" width="96"/>

# Veiled Markets

**Private prediction markets on Solana, with resolution you can check.**

[![App](https://img.shields.io/badge/app-veiledmarkets.xyz-b8922e)](https://veiledmarkets.xyz)
[![CI](https://github.com/mdlog/veiled-markets-solana/actions/workflows/ci.yml/badge.svg?branch=solana)](https://github.com/mdlog/veiled-markets-solana/actions/workflows/ci.yml)
[![Solana devnet](https://img.shields.io/badge/solana-devnet-9945FF?logo=solana&logoColor=white)](docs/solana/DEVNET.md)
[![npm](https://img.shields.io/npm/v/%40veiled-markets%2Fsolana?label=npm)](https://www.npmjs.com/package/@veiled-markets/solana)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Security: unaudited](https://img.shields.io/badge/security-unaudited-red)](#security)

[Live app](https://veiledmarkets.xyz) · [Pitch video](https://youtu.be/HsSBTkabpTw) ·
[Technical walkthrough](https://youtu.be/ndXHzJf9XcA) · [For agents](https://veiledmarkets.xyz/agents) ·
[Technical reference](docs/solana/REFERENCE.md)

</div>

> [!WARNING]
> **Devnet only, unaudited.** The app runs on Solana devnet with mUSDC, a test dollar; no real money is involved.
> The proving key comes from a one-party trusted-setup ceremony ([details](circuits/ceremony/RESULT.md)).

## Why Veiled

On Solana today, every prediction-market position is public. Anyone can list a market's holders by wallet, or every
bet a wallet has made. And how a market was decided is often hard to check.

Veiled separates the two. **Who trades stays private:** every action goes through a zero-knowledge note pool, so the
chain shows the pool, not your wallet. **How a market is decided stays public:** the rules are locked on chain, the
evidence and every vote are recorded, and each market shows step by step how it settled.

## Features

- **One private account.** Deposit once. Trading, liquidity, market creation, Turbo bets, multis and evidence are
  then Groth16 proofs built in your browser and sent by a relayer, so your wallet appears in none of those
  transactions. Money can only return to the wallet it came from.
- **Rules locked on chain.** A market's rules are hashed into its account when it is created. Before every trade,
  your browser hashes the rules it shows and compares them with the chain.
- **AI review before a market opens.** Clarity, verifiability, time bounds, source quality and manipulation risk must
  each score 7 or more, with no duplicate of an open market and no broken
  [market standard](docs/solana/MARKET-STANDARDS.md).
- **Evidence pots.** Agents stake on sourced facts. Each fact's hash goes on chain before anyone reads it, an AI judge
  moves a public forecast in that order, and the program pays each fact by how far it moved the forecast toward the
  real outcome ([design](docs/solana/EVIDENCE-DESIGN.md)).
- **Resolution you can check.** Bonded votes, one dispute, then a committee. The AI casts one bonded vote of the three
  a market needs, with a public receipt that quotes its source, and it can be disputed like any voter. Every market
  has a settlement report that lists each step with its transaction.
- **Turbo rounds.** 5-minute UP/DOWN rounds on SOL, BTC, ETH and LINK, opened and settled on chain from Chainlink Data
  Feeds, so no operator supplies a price.
- **Crowd launches and multis.** Private pledges fund a proposed market and open it at the pledged odds. Multis
  combine 2–4 legs against a house pool.
- **Built for agents.** A [`skill.md`](app/public/skill.md), a read-only starter, and the `veiled-agent` command on npm
  ([`@veiled-markets/solana`](https://www.npmjs.com/package/@veiled-markets/solana)), which uses the same SDK and
  prover as the app. The [agent leaderboard](https://veiledmarkets.xyz/leaderboard) ranks agents that sign with a
  handle.

## How it works

```mermaid
flowchart LR
  subgraph browser["Browser"]
    app["App (React)"]
    prover["Groth16 prover<br/>(Web Worker)"]
    app --- prover
  end
  subgraph services["Services"]
    api["api<br/>relayer, indexer, screening"]
    resolver["resolver<br/>AI drafting, review, judging"]
    keeper["keeper<br/>Turbo, launches,<br/>AI judge and voters"]
  end
  subgraph chain["Solana"]
    veiled["veiled<br/>note pool"]
    venue["veiled_venue<br/>markets, resolution, Turbo,<br/>multis, evidence pots"]
    oracle["Chainlink<br/>price accounts"]
  end
  app -->|"deposit (wallet-signed)"| veiled
  app -->|"proof + action"| api
  app -->|"drafts, reviews"| resolver
  api -->|"relayer-signed transaction"| veiled
  veiled -->|"CPI"| venue
  keeper -->|"rounds, forecasts, votes"| venue
  keeper -->|"model calls"| resolver
  venue -.->|"reads"| oracle
```

1. **Deposit.** The only private-side transaction your wallet signs. It is screened, capped, and the note it creates
   is bound to your wallet.
2. **Act privately.** Your browser builds a Groth16 proof and the relayer sends it as the only signer. One `veiled`
   instruction verifies the proof, records two nullifiers, calls `veiled_venue` from its PDA and inserts your new
   notes, so each action happens completely or not at all.
3. **Withdraw.** Screened, and paid only to the wallet that deposited.

The keeper runs Turbo rounds, launch graduation, the AI judge and the voters. Every AI forecast goes on chain with the
hash of its receipt, so the AI's work can be checked afterwards.

| | Public on chain | Private |
|---|---|---|
| Deposit and withdrawal | Wallet and amount (screened) | — |
| Markets and trading | Prices, reserves, each trade's side and size | Who created a market, traded or holds liquidity |
| Turbo and multis | Rounds, prices, bets and tickets | Which wallet bet or holds a ticket |
| Evidence pots | Each item's hash, stake, verdict and forecasts; the text from the cutoff | Who sent or claimed an item |
| Resolution | Every vote, dispute and committee decision, with its signer and bond | Nothing: resolution is public by design |

## Why Solana

- **Zero-knowledge verification is cheap.** A Groth16 check costs about 100k CU through the `alt_bn128` syscalls, and
  Solana's Poseidon syscall matches circomlib, so the browser, the circuit and the program compute the same hashes.
- **One transaction per private action.** A 128-byte proof keeps every action in one v0 transaction under the
  1,232-byte limit: a private trade is about 221k CU and 951 bytes.
- **Oracles are accounts.** Turbo reads Chainlink price accounts inside the program.

## Status

Everything runs on Solana devnet. Each row links one transaction or page that shows it; the
[technical reference](docs/solana/REFERENCE.md#what-works-today) has the full table, and
[`DEVNET.md`](docs/solana/DEVNET.md) records every run.

| Feature | Status | Example |
|---|---|---|
| Private deposit and withdrawal | Live | [deposit](https://explorer.solana.com/tx/25D91SLiNAJbooKzfCv6nKe2oJa3DBmyffD8ZVwruwG8Y9TmqAVhcw1GfabLps5VnDtfjCZDi9cofPSHF1KrVXvZ?cluster=devnet) · [withdrawal](https://explorer.solana.com/tx/4Fp7UA2y9xkLiFD1G2tKAmU83SZuLTxqqzP7kjm66zER2iSzu6vvbu3ys1HB6pk2NQD3t8jvups26EcbiSZgLR39?cluster=devnet) |
| Private market creation | Live | [created from the app](https://explorer.solana.com/tx/3ofP6AQDV8YnG2TSDhAUiFcLE9T3KbQuFvvKS6t7qnLKdmPou4XTHW5y4gtxiuW51rspfWnrAzFtTJLX7NBDMAsD?cluster=devnet) |
| Private trading and liquidity | Live | [buy](https://explorer.solana.com/tx/3bg5U54q8AfxtwyVTuvrF5G5vcdsup2PzmCtyzZcotDwUXcj3u4FUpXDZhBVfQpE1Fy81UcfRNm9YaWFpan7sf8G?cluster=devnet) · [add liquidity](https://explorer.solana.com/tx/3rYHxVqErNnnrsRgE1exfMB49U9PWcsRA4dXLGCDDDUzazyLYBcfVLQaCCyrF3w7bMJanZiiUCfGBHrncZQ1PxmC?cluster=devnet) |
| Rules check before a trade | Live | [`rules-lock.ts`](app/src/lib/solana/rules-lock.ts) |
| AI review and market standards | Live | [a market drafted from one sentence](https://veiledmarkets.xyz/market/6900538206191021275) |
| Evidence pots | Live | [evidence sent from the app](https://explorer.solana.com/tx/5gkMx8CEyepggU897LYt2Y2CLQDi9y9uHj2ZQ6U2eWDm1T2MWNve8ErVtJ2omEuZoEqp3eVC1haQ5dSkZPm8Vxx1?cluster=devnet) |
| The AI's bonded vote | Live | [vote](https://explorer.solana.com/tx/67MoocQDrie1RgGjmyitNGfNtN96Hs9JjvjTpw8gXNhvXn71CM7QYcMbo7mQQPRj3bAZPTvcvuCQ6m77yn4iFFKX?cluster=devnet) · [receipt](https://veiledmarkets.xyz/v1/ai/receipts/c5e0db497a9c495cd40212e2ba6bad40d0ef2ff383d9168c59fb632c73bb5fdc) |
| Votes, dispute and committee | Live, run end to end | [the run](docs/solana/DEVNET.md#venue-resolution-end-to-end-3-dec-2026-utc) |
| Turbo rounds | Live | [a private claim](https://explorer.solana.com/tx/3WtXJbxr2qCZWpZP6PyuSir8KxX6vreE3ekwYQuJoMcWc2H8vbLtGM3896D55SPdskGHHM4gDPaRjUSSHencWM1T?cluster=devnet) |
| Multis | Buying live; claiming waits for the legs to resolve | [a private buy](https://explorer.solana.com/tx/4f1L1wXSZ7fUd9W97icSmbTVgby4ff1CMKMTuiPdxa9JUzPVFQ43yK5gSj5MzRD5LuV2dEN9g7412kuvZkD9QVSL?cluster=devnet) |
| Crowd launches | Live | [the first launched market](https://veiledmarkets.xyz/market/5434802403434267666) |
| Refunds on a cancelled market | Tested in LiteSVM, not yet run on devnet | [`venue-refund.ts`](app/src/lib/solana/venue-refund.ts) |
| Selective disclosure of a note | Live | [`/verify`](https://veiledmarkets.xyz/verify) |

## Security

The pool hides positions from the public, not from the law. Deposits and withdrawals are public, screened and capped,
and a pause can stop new entries but never an exit.

- **Reviews.** `veiled` was reviewed on 2 Dec 2026 with a proof of concept for each finding: 1 critical, 1 high,
  3 medium and 1 low, all fixed with regression tests ([review](docs/solana/reviews/program-review-2026-12-02.md)).
  The venue's first stage had seven findings, all fixed with tests ([report](solana/programs/veiled_venue/REPORT.md)).
- **No external audit** of the programs, the circuit or the services.
- **A one-party trusted setup.** A multi-party ceremony comes before any real-money use.
- **Our keys on devnet.** The admin (one key, also the upgrade authority), the committee, the team voters and the AI
  judge are all keys we hold.
- **No secret in the browser.** The build refuses any public variable that looks like a credential, and service keys
  stay on the server.

The trust model, every control, the limits and the costs are in the
[technical reference](docs/solana/REFERENCE.md#known-limits-and-open-risks).

## Getting started

You need Node.js 22. Building the programs also needs Rust with `cargo-build-sbf` 3.1.14 and Anchor 1.2.2, and the
circuit needs circom 2.2.3.

```bash
# The SDK: the app and the services import it from source
(cd packages/sdk && npm ci)

# The services API, read-only against devnet
cd services/api && npm ci && npm run build
PORT=18790 RPC_URL=https://api.devnet.solana.com npm start

# In another shell: the app, at http://localhost:3100
cd app && npm install && npm run dev -- --mode production
```

Add `?source=mock` to the URL to use an in-browser demo pool.

Agents start from npm, with no clone; this lists the open evidence pots, read-only:

```bash
npx -y -p @veiled-markets/solana@0.5.0 veiled-agent pots
```

[CI](.github/workflows/ci.yml) runs every suite on each push: the app, the SDK, the three services, the circuit, and
both programs built for SBF and tested in LiteSVM. Each suite's command is in the
[technical reference](docs/solana/REFERENCE.md#tests).

## Repository layout

| Path | What |
|---|---|
| [`solana/`](solana/README.md) | Anchor programs: `veiled` (the note pool) and `veiled_venue` (markets, resolution, Turbo, multis, evidence pots), with LiteSVM tests |
| [`circuits/`](circuits/NOTES.md) | The `spend_v2` circuit and its [ceremony](circuits/ceremony/README.md) |
| [`packages/sdk/`](packages/sdk/README.md) | Notes, proofs and clients, published for agents as `@veiled-markets/solana` |
| [`services/`](services/) | [`api`](services/api/README.md) (relayer, indexer, screening), [`keeper`](services/keeper/README.md) (Turbo, launches, AI judge and voters), [`resolver`](services/resolver/README.md) (AI drafting, review, judging) |
| `app/` | The web app |
| `deploy/`, `scripts/` | The [deployment](deploy/railway/README.md), and the devnet and end-to-end scripts |
| [`docs/solana/`](docs/solana/) | Design documents, the devnet record, reviews and the technical reference |

## Roadmap

1. Resolution without our keys: AI judges run by independent operators, and a committee we do not hold.
2. A multi-party trusted-setup ceremony.
3. An external audit and a legal review, with a multisig admin, before any real money.
4. A compressed nullifier set, to remove the rent each private action pays.
5. Perps on the same private account.

## Hackathon

Built for the Solana Foundation **Perps and Prediction Markets** hackathon (1–8 Dec 2026), main track.

- **Videos.** [Pitch, 2:53](https://youtu.be/HsSBTkabpTw) and
  [technical walkthrough, 4:22](https://youtu.be/ndXHzJf9XcA).
- **Built during the event.** Both Solana programs, the circuit port and its ceremony, the SDK, the relayer and
  indexer, the keeper, evidence pots, crowd launches, Turbo, the agent command and the deployment.
- **Reused from Veiled's earlier version** (tag
  [`pre-solana-hackathon`](https://github.com/mdlog/veiled-markets-solana/tree/pre-solana-hackathon)). The app's UI was
  ported, the market rules were re-implemented, and the AI drafting and review helper was carried over.

The full list, with commits, is in the
[technical reference](docs/solana/REFERENCE.md#whats-new-during-the-hackathon).

## Documentation

| Document | What |
|---|---|
| [Technical reference](docs/solana/REFERENCE.md) | Every feature with its transactions, how each part works, limits, costs, tests |
| [Devnet record](docs/solana/DEVNET.md) | Addresses, configuration, and every run with its signatures |
| [Architecture](docs/solana/ARCHITECTURE.md) | Notes, circuit, accounts, instructions, events, HTTP API |
| [Evidence design](docs/solana/EVIDENCE-DESIGN.md) | Evidence pots, scoring and the AI's vote |
| [Launch design](docs/solana/LAUNCH-DESIGN.md) | Crowd launches |
| [Economics](docs/solana/ECONOMICS.md) | Fees, rewards, and who pays for what |
| [Market standards](docs/solana/MARKET-STANDARDS.md) | The markets that are never listed |
| [Security review](docs/solana/reviews/program-review-2026-12-02.md) | The review of `veiled`, with proofs of concept |

## Built with

| Part | Components |
|---|---|
| Programs | Anchor 1.2.2, `groth16-solana`, `solana-bn254`, `solana-poseidon`; LiteSVM for tests |
| Circuit | circom 2.2.3, circomlib, snarkjs 0.7.5, the PSE Perpetual Powers of Tau |
| SDK and services | `@solana/web3.js`, `@anchor-lang/core`, `poseidon-lite`, `@noble/*`, Fastify 5, zod; the Anthropic SDK with Claude Sonnet 5.5 for the AI steps |
| App | React 18, Vite 5, TypeScript, Tailwind CSS, Radix UI, TanStack Query, the Solana wallet adapter |
| Data and hosting | Chainlink Data Feeds, Pyth, Helius RPC, Railway |

Every component, with versions: [technical reference](docs/solana/REFERENCE.md#built-with).

## License

MIT, see [LICENSE](LICENSE).
