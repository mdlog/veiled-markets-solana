# Veiled Markets: web app (`web/`)

Trade any Solana prediction market without showing your hand. Markets are public (pm-AMM). Positions are private:
the browser proves, a relayer submits, and the wallet never signs a trade. Money only returns to the wallet it came
from.

This is the production web app: React 18, Vite 6, TypeScript (strict), Tailwind, TanStack Query, Radix primitives,
Wallet Standard via `@solana/wallet-adapter-react`, and `@veiled/sdk` (`packages/sdk`) for everything private.
The design system is in [DESIGN.md](DESIGN.md).

| Page | Route | What it does |
| --- | --- | --- |
| Landing | `/` | The pitch, with a live Radar teaser of real holders |
| Markets | `/markets` | Every pm-AMM market from the index: search, filters, sort, paging |
| Market | `/markets/:address` | Price history, depth, public activity, facts, and the private trade panel (quote, slippage, fee breakdown, proof progress, receipt) |
| Portfolio | `/portfolio` | One-signature unlock, private balance, positions at live value, history, deposit, withdraw to origin, disclosure |
| Radar | `/radar` | Who holds what, by market and by wallet. The Veiled pool shows as one labelled row, and "Find the wallet" ends at the relayer |
| Trust & Safety | `/trust` | What is and is not hidden, compliance controls, trusted setup (single contributor), audit status, known limits, live system status |
| Verify | `/verify` | Checks a note receipt or a viewing-key history against the tree |
| Docs | `/docs` | How it works, for users and integrators |

## Run

```bash
cd web
npm install                # node_modules is a symlink to /media/mdlog/mdlog/build-cache/veiled-solana/d/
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
  - `engine.ts`: SDK `scanNotes` (with `mintedAmount` from the leaves; zero-amount change notes are hidden),
    `selectNotes`, and planner errors in words.
  - `sdk-engine.ts`: the real engine.
    1. If the market is not registered, it calls `POST /v1/markets/:m/register`. The relayer pays; this shows as its
       own progress step; no wallet signs.
    2. It asks `/v1/quote` for the fee.
    3. It reads `/v1/config` fresh, and the proof binds `relayer.fee_account` as the fee recipient. It refuses a quote
       naming another account.
    4. It runs `planTransact`, then `proveSpend` in a Web Worker, then `POST /v1/relay`.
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

## Tests and results (2 Dec 2026)

- `npm run typecheck`: clean.
- `npm test`: 33 unit tests pass. They include deposit, buy, sell and withdraw with real spend_v2 proofs, the F2
  determinism refusal, receipts and viewing keys, the §12 adapters (fee account, fee split, rent) and error mapping.
- `npm run e2e`: 23 pass.
  - Smoke: 8 pages × desktop and mobile, plus market detail and pause.
  - Full private flow: unlock with 2 signatures, deposit, the relayer registers the market (no wallet signature), the
    fee breakdown, a buy with a browser proof, the Radar veil and "Find the wallet", withdraw to origin, a receipt
    verified and a tampered one rejected.
  - Wallet edge cases: a declined signature, and a non-deterministic wallet refused.
- `npm run e2e:live` against the local services API on devnet: 4 pass (hero holders, 300+ markets and a quote with
  fees, the Radar dossier of `7Da24…`, Trust status).
- Lighthouse (mobile preset; `docs/lighthouse/summary-*.json`):

  | Page | Data | Performance | Accessibility | Best practices | CLS |
  | --- | --- | --- | --- | --- | --- |
  | Landing | live API | 100 | 96 | 100 | 0 |
  | Markets | live API | 100 | 97 | 100 | 0.003 |
  | Landing | demo data | 100 | 96 | 100 | 0 |
  | Markets | demo data | 92 | 97 | 100 | 0.002 |

- Build: the main chunk is about 106 KB gzip. Wallet adapters, the private runtime, the prover worker and every page
  except Landing load on demand.

Screenshots (real devnet data, demo pool) are in `docs/screenshots/`.

## What was reused from `frontend/`

`frontend/` (the NEAR/Aleo app) was not modified. Nothing from Aleo or NEAR is imported. Three things were reused:

- **Brand.** The palette (ink black, ivory, veil gold) and the hatched "veil" motif. The hatching is rewritten as CSS
  tokens in `src/styles/` (`repeating-linear-gradient` at -45°, as in `frontend/src/styles/landing.css`).
- **Fonts.** Instrument Sans is kept from the brand. DESIGN.md §2 records the changes.
- **The prover-in-a-worker pattern** from `frontend/src/lib/near/notes/prover.worker.ts`, reimplemented on
  `@veiled/sdk/prover`. Byte-progress download, Cache Storage and local verification were added.

Everything else is new.

## Depends on other workstreams

- **B (program).** Deployment of `DUq696n6…Ss4i` on devnet, and its deposit instruction builder.
  - `SdkEngine.deposit` says "Deposits are not open on this cluster yet" until then.
  - `auto` mode switches over when `/v1/config.deployed` turns true.
- **C (services).**
  - A deployed API URL (`VITE_API_URL`).
  - The relayer enabled, with a `fee_account`.
  - Screening keys.
