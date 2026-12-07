# Veiled Markets: web app (`web/`)

> **Superseded.** This is the first web app, built on 2 Dec 2026. The app at https://veiledmarkets.xyz is
> built from [`app/`](../app/); this folder is not deployed and is kept for the record. Its pm-AMM pages, Radar,
> Trust and Verify were carried into `app/`.

Trade any Solana prediction market without showing your hand. Markets are public (pm-AMM). Positions are private:
the browser proves, a relayer submits, and the wallet never signs a trade. Money only returns to the wallet it came
from.

This is the production web app: React 18, Vite 6, TypeScript (strict), Tailwind, TanStack Query, Radix primitives,
Wallet Standard via `@solana/wallet-adapter-react`, and `@veiled/sdk` (`packages/sdk`) for everything private.
The design system is in [DESIGN.md](DESIGN.md).

| Page | Route | What it does |
| --- | --- | --- |
| Landing | `/` | The pitch, with a live Radar teaser of real holders |
| Markets | `/markets` | Every pm-AMM market from the index: search, filters, sort, paging, and "Open for private trading" (on by default) |
| Market | `/markets/:address` | Price history, depth, public activity, facts, and the private trade panel (quote, slippage, fee breakdown, proof progress, receipt) |
| Portfolio | `/portfolio` | One-signature unlock, private balance, positions at live value, history, deposit, withdraw to origin, disclosure |
| Radar | `/radar` | Who holds what, by market and by wallet. The Veiled pool shows as one labelled row, and "Find the wallet" ends at the relayer |
| Trust & Safety | `/trust` | PRD §6 trust table, compliance controls, the security review fixes, trusted setup (single contributor), audit status, known limits and residual risks, live system status with any scheduled (timelocked) change |
| Verify | `/verify` | Checks a note receipt or a viewing-key history against the tree |
| Docs | `/docs` | How it works, for users and integrators |

## Run

```bash
cd web
npm install                # node_modules may be a symlink into $VEILED_CACHE/d/ (default ~/.cache/veiled-solana)
cp .env.example .env.local # optional; defaults work against a local API
npm run dev                # http://localhost:5173 (predev copies circuits/build -> public/zk)
```

It needs the services API for live data:

```bash
cd services/api && npm run build
RPC_URL=https://api.devnet.solana.com MAINNET_RPC_URL=https://api.mainnet-beta.solana.com npm start   # :8787
```

Without the API, use the demo data: open any page with `?source=mock`, or set `VITE_DATA_SOURCE=mock`.

| Script | What it does |
| --- | --- |
| `npm run typecheck` | `tsc -b` (strict). It first emits `@veiled/sdk` declarations (`scripts/sdk-types.mjs`) |
| `npm test` | Vitest unit tests (SDK integration, real Groth16 proofs in the demo engine, adapters, pm-AMM math) |
| `npm run build` | Production build to `dist/` (copies the circuit artifacts and checks the SDK types first) |
| `npm run e2e` | Playwright on the build in system Chrome (`channel: 'chrome'`): smoke on desktop and mobile, plus the full private flow |
| `npm run e2e:live` | Opt-in, against a build that points at a running API (see `tests/e2e/live-api.spec.ts`) |
| `npm run lighthouse` | Lighthouse on Landing and Markets (needs `vite preview` on :4173). It fails below 90 for performance or accessibility |
| `npm run screenshots` | Writes `docs/screenshots/*.png`. Set `E2E_LIVE_URL` for real devnet data |

## Environment (`.env.example`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `VITE_DATA_SOURCE` | `api` | `api`: the services API. `chain`: pm-AMM accounts straight from the RPC. `mock`: demo fixtures. Also `?source=` |
| `VITE_API_URL` | `http://localhost:8787` | The services API base URL (no `/v1`) |
| `VITE_PRIVATE_ENGINE` | `auto` | `auto`: use the real engine as soon as `/v1/config` says the program is deployed and the relayer is enabled, otherwise the demo pool. `sdk` or `mock` force one. Also `?engine=` |
| `VITE_CLUSTER`, `VITE_RPC_URL` | devnet | Cluster label and the RPC used by `chain` mode |
| `VITE_ZK_BASE_URL` | `/zk/` | Where the browser fetches `spend_v2.wasm`, `spend_v2_final.zkey`, `verification_key.json` and `MANIFEST.json` |
| `VITE_RADAR_HERO_MARKET`, `VITE_RADAR_SAMPLE_WALLET` | devnet examples | The market Landing and Radar open on (HRG NBA NYK@CHI, `EYuV…`) and the sample dossier (its top holder `7Da24…`). Set empty to use the first live market |
| `VITE_VEILED_AUTHORITY` | derived from the program id | The PDA that Radar labels "Veiled pool" |
| `VITE_CURATED_AUTHORITIES` | empty | Market authorities whose markets get the "Curated" badge |

No secret is configured in the web app, and none leaves the browser.

## Data layer

```
src/data/
  source.ts        PublicDataSource (config, markets, market, quote, radarMarket, radarWallet, health) and
                   PoolGateway (tree, nullifiers, root, screen, relay)
  index.ts         picks one source from VITE_DATA_SOURCE / ?source=
  http.ts          ApiDataSource + HttpPoolGateway on the SDK client VeiledApi (@veiled/sdk/api)
  api-adapter.ts   wire types (packages/sdk/src/api/types.ts) -> domain types (types.ts)
  rpc/             ChainDataSource: pm-AMM accounts decoded from the RPC
  mock/            MockDataSource and the demo chain (localStorage, shared across tabs)
  fees.ts          nullifier rent (2 x 0.00095 SOL) and the demo relayer's fee policy
  pmamm-math.ts    pm-AMM curve math for depth, local quotes and the demo swap
  market-registry  market id -> address, for notes and dossiers
  hooks.ts         TanStack Query hooks: the only thing pages import
```

- **One contract, three sources.** Pages call the hooks. The hooks call `dataSource`, which is one of `ApiDataSource`,
  `ChainDataSource` or `MockDataSource`. Adapters are typed against the SDK's wire types, so if the API contract
  changes, `tsc` fails in `api-adapter.ts` first.
- **Errors.** `ApiClientError` codes from the services (`screening_refused`, `unknown_root`, `market_not_registered`,
  `relayer_disabled`, 429 and so on) become a `DataError`. `src/lib/errors.ts` turns that into plain words plus a next
  step.
- **Private side** (`src/private/`) is loaded only on unlock (`runtime.ts`, a dynamic import), so public pages never
  download Poseidon, AES-GCM or the planner.
  - `keys.ts`: keys from one `signMessage` over `notes.keyMessageBytes()`. The first unlock in a session asks for the
    signature twice and refuses a wallet that signs non-deterministically (PRD F2). It never falls back to a random
    key. Keys live in a ref (memory only) and are wiped on lock, disconnect or account change.
  - `engine.ts`: SDK `scanNotes` over every tree (notes keyed by tree and index; `mintedAmount` from the leaves;
    zero-amount change notes are hidden), selection into parts, and planner errors in words.
  - `sdk-compat.ts`: the seam to A's multi-tree API. `selectInputs` (ready | split | insufficient) plus fee fitting,
    trees built with their id, and `proveAndRelay`, which wraps A's `proveAndSubmit` (rebase onto the newest root and
    prove again on `UnknownRoot`, at most 3 submissions).
  - `sdk-engine.ts`: the real engine.
    1. If the market is not registered, it calls `POST /v1/markets/:m/register`. The relayer pays; this shows as its
       own progress step; no wallet signs.
    2. A BUY must be in a listed market and within the buy cap.
    3. It asks `/v1/quote` for the fee, never below `min_fee`. It refuses a quote above `max_fee`.
    4. It reads `/v1/config` fresh. The proof binds `fee_account` (Treasury USDC) as the fee recipient, and the engine
       refuses a quote naming another account.
    5. For each part (one per tree), it runs `planTransact` (with `maxFee`), then `proveSpend` in a Web Worker, then
       `POST /v1/relay` with `tree_id`. On `UnknownRoot` the progress shows "Refreshing proof…".
    6. **Deposit** is the one transaction the wallet signs: the screening attestation from `/v1/screen` as the Ed25519
       instruction (89-byte message, checked locally against the program and cluster), then `ix.deposit` into
       `active_tree` (from `/v1/tree/root`). Built in `deposit-tx.ts`, sent with the wallet's `sendTransaction`, then
       confirmed over RPC.
  - `mock-engine.ts`: the demo pool. It uses the same keys, notes, memos, tree and planner, and a real Groth16 proof
    verified in the worker. The chain, relayer and screening are simulated, and the UI labels them "Demo".
  - `mode-core.ts` / `mode.ts`: `auto` picks the engine from `/v1/config` (`deployed && relayer.enabled`).
- **Prover** (`src/workers/prover.worker.ts`):
  - It downloads the proving key with byte progress, cached in Cache Storage.
  - It runs SDK `proveSpend` with determinate witness and prove stages.
  - It verifies the proof locally against `verification_key.json` before anything is sent.
- **Fees (ARCHITECTURE §12).** The trade panel shows every fee by who takes it:
  - the pm-AMM 2% fee
  - the Veiled relayer fee, which is bound into the proof and covers:
    - network rent for the 2 nullifier accounts (about 0.0019 SOL, not recovered)
    - transaction fees
    - the relayer margin

  The relayer pays the network in SOL and charges it back in USDC. The figures come from `/v1/quote`. In the demo pool
  they come from the relayer's default fee policy.

### Demo mode, labelled

Until the Veiled program is deployed and the relayer is on, the app runs with `VITE_PRIVATE_ENGINE=auto` like this:

- Markets, prices, swaps and Radar holders are real devnet data from the API.
- Private actions run against a demo pool in this browser. The keys, notes, encryption and proofs are real; the chain
  side is simulated.
- A banner says so. Demo rows on Radar and in activity carry a "Demo" tag. The progress steps say "simulated".

The switch to live needs no rebuild.

### Security review fixes (ARCHITECTURE §12, PRD §4/§6)

| Fix | In the app |
| --- | --- |
| F-05 listing | External markets arrive `listed = false`. Markets and Market show them as "Public market · not yet open for private trading", with the reason: the creator resolves, so Veiled vets the resolver, liquidity and expiry first. The Buy side is disabled there. SELL and REDEEM of held positions always work. The "Open for private trading" filter is on by default (`?private=all` turns it off). |
| F-05 buy cap | The trade panel shows "Largest private buy here: X (10% of the market's liquidity)" (`max_buy_bps`). It stops a larger order with a plain message, before any proof. |
| F-01 fees | Every fee is bounded by `min_fee` and `max_fee` (at most 1 USDC). It is labelled "Relayer fee (capped at …)" and paid to Treasury USDC (`fee_account`). |
| F-02 trees | Notes are keyed by (tree, index), and Portfolio, history, receipts and /verify carry the tree. An order the notes of one tree cannot cover runs as several private actions: "This trade needs 2 private actions", then "Private action 1 of 2". |
| F-03 re-prove | On `UnknownRoot`, A's `proveAndSubmit` rebases the same spend onto the newest root and proves again. The progress shows a quiet "Refreshing proof…" line, not an error. |
| F-04 timelock | Trust shows the delay (10 min on devnet, 72 h on mainnet) and any `Config.pending` change: "Scheduled change: … takes effect at … at the earliest". The real one is read from the Config account with `decodeConfig`. |
| Deposits | The deposit form shows the 1 USDC minimum. |

In the demo pool, the same rules run in the browser. On devnet no market is listed yet, so the demo admin "vets" live
markets with at least 50 USDC in the pool and more than 6 hours to run. Those carry a "Demo" tag, and the resolver
check is not done. Trust → Demo controls can also:

- roll over the note tree
- make the next proof go stale
- schedule a fee-cap change
- list a market by hand

## Tests and results (2 Dec 2026, after the security review round)

- `npm run typecheck`: clean against the current SDK (A at ab90bf8, plus B's `program` module in the working tree).
- `npm test`: 54 unit tests pass in 7 files.
  - Deposit, buy, sell and withdraw with real spend_v2 proofs.
  - Notes in two trees spent as two private actions.
  - A stale root rebased and re-proved by A's `proveAndSubmit`, with the proof verified.
  - An unlisted BUY and an over-cap BUY refused before any proof.
  - Selection parity with the SDK's `selectInputs` over 300 random cases.
  - Fee bounds and `valid_until`.
  - The deposit transaction: the Ed25519 attestation right before `deposit`, into the active tree; the wrong wallet,
    program or cluster refused, and an expiring attestation refused.
  - The SDK engine's deposit end to end with a stubbed wallet and RPC.
  - `Config.pending` read as a scheduled change.
  - The F2 determinism refusal, receipts and viewing keys.
- `npm run e2e`: 30 pass (desktop and mobile). Live and screenshot specs are skipped by default.
  - Smoke: 8 pages × 2 viewports, market detail, and pause.
  - The "Open for private trading" filter and an unlisted market.
  - The buy cap and the capped fee label.
  - Trust: PRD §6 rows, the residual risks and the 6 review fixes. A scheduled change appears and is dropped.
  - Full private flow, plus notes in two trees: "This trade needs 2 private actions", "Private action 1 of 2", and
    "Refreshing proof…".
  - Wallet edge cases: a declined signature, and a non-deterministic wallet refused.
- `npm run e2e:live` against the local services API on devnet: 4 pass. On devnet every market is `listed = false`,
  so the default view shows the demo-vetted markets. The public RPC sometimes answers 429; a second run passes.
- Lighthouse (mobile preset; `docs/lighthouse/summary-*.json`, 2 Dec 09:41 UTC):

  | Page | Data | Performance | Accessibility | Best practices | LCP | CLS |
  | --- | --- | --- | --- | --- | --- | --- |
  | Landing | live API | 100 | 100 | 100 | 0.8 s | 0 |
  | Markets | live API | 100 | 100 | 100 | 0.8 s | 0.002 |
  | Landing | demo data | 100 | 100 | 100 | 0.8 s | 0 |
  | Markets | demo data | 100 | 100 | 100 | 0.8 s | 0.001 |

  Fixes behind these numbers:
  - **Contrast.** The primary buttons lost their ink colour to a tailwind-merge conflict (`text-body` was read as a
    colour). `src/lib/cn.ts` now declares the theme font sizes.
  - **Links.** The banner links are underlined.
  - **Markets in the main chunk.** Markets ships with Landing in the main chunk.
  - **Later fetches.** The market list is fetched after the header's largest paint.
  - **Wallet adapter.** It loads after the first second.

  Lighthouse varies with machine load: under a load average above 40, the same build scored 82 to 86.
- Build: the main chunk is about 118 KB gzip, with Landing and Markets. Several pieces load on demand:
  - wallet adapters
  - the program client (deposit and Config decoding)
  - the private runtime
  - the prover worker
  - the other pages

Screenshots (real devnet data, demo pool) are in `docs/screenshots/`:

- 01–13: the pages and the private flow
- 14: an unlisted market
- 15: a split trade
- 16: "Refreshing proof…"
- 17: the scheduled timelock change on Trust

## What was reused from `frontend/`

`frontend/` (the NEAR/Aleo app) was not modified. Nothing from Aleo or NEAR is imported. Three things were reused:

- **Brand.** The palette (ink black, ivory, veil gold) and the hatched "veil" motif. The hatching is rewritten as CSS
  tokens in `src/styles/` (`repeating-linear-gradient` at -45°, as in `frontend/src/styles/landing.css`).
- **Fonts.** Instrument Sans is kept from the brand. DESIGN.md §2 records the changes.
- **The prover-in-a-worker pattern** from `frontend/src/lib/near/notes/prover.worker.ts`, reimplemented on
  `@veiled/sdk/prover`. Byte-progress download, Cache Storage and local verification were added.

Everything else is new.

## Depends on other workstreams

- **A (SDK).** Nothing is blocking. The app uses these from A:
  - `selectInputs`
  - `planTransact` with `maxFee`
  - `proveAndSubmit`, `rebasePlan` and `isUnknownRootError`
  - `prepareDeposit`
  - tree-aware receipts

  The local selection mirror (`src/private/selection.ts`) keeps the SDK out of the first page load. It is
  parity-tested against A's.
- **B (program).**
  - Deploy `DUq696n6…Ss4i` on devnet with the review-fix interface.
  - Commit the `program` module (`ix.deposit` with `activeTree`, `screeningInstruction`, `decodeConfig`). The web
    reads it from the working tree today.
  - Until deployment, `auto` mode stays on the demo pool. Live deposits and live Config reads switch on when
    `/v1/config.deployed` turns true.
- **C (services).**
  - A deployed API URL (`VITE_API_URL`).
  - The relayer enabled, with `fee_account` = Treasury USDC and `max_fee`.
  - Screening keys. `/v1/screen` should keep returning `signer`, `cluster` and the 89-byte `message`.
  - `pdas.config`, so Trust can read a scheduled change.
  - Listing state per market. Today every devnet market is `listed = false`; the default view needs vetted or
    curated markets.
  - `buy_cap` on quotes.
