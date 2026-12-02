# NEAR → Solana port of `app/`: report

Branch `port/app`, worktree `wt/app`. Only `app/**` was edited. Nothing is committed. This report follows
`briefs/app-port.md` § Report and `briefs/app-port-cont.md` step 6.

The NEAR app (the product UI) now runs on Solana devnet. Its pages, components, layout, landing page and styles are
kept. The seams in `src/lib/near/**` became `src/lib/solana/**`, which exports the same names, so most pages changed
only their import path. The pm-AMM market page, Radar, Trust and Verify are ported from `web/` and re-skinned in the
app's Tailwind theme.

## 1. What works end to end

All of this is checked by `npx playwright test flow smoke` on the demo pool (`?source=mock`). The demo pool runs the
real Groth16 prover in the browser worker. The market list, the market pages, Radar, Trust and the unlock also run
against the live services API (the screenshots in `docs/port-screens/`).

- **Wallets.** Wallet Standard wallets (Phantom, Solflare, Backpack, MetaMask) go through the app's own wallet
  modal. `useWallet` and `useWalletModal` keep their NEAR-era shape (`lib/solana/wallet-react*.tsx`, lazy
  `wallet-bridge.tsx`).
- **Unlock.** One `signMessage`, asked twice the first time to prove the wallet is deterministic. The keys stay in
  the tab's memory only (`lib/solana/vault.tsx`). A declined signature unlocks nothing. A nondeterministic wallet is
  refused and never given random keys.
- **Market list.** Dashboard cards, the dashboard hero and the landing page's live markets read `/v1/markets`. Each
  card shows:
  - the venue badge "pm-AMM · Spark";
  - "Open for private trading", or the unlisted tag with its reason;
  - "Max private buy" (the 10 % cap);
  - "Relayer fee ≤ 1.00 USDC".
- **Routing.**
  - `/market/<base58>` opens `PmAmmMarket`: web's MarketDetail inside the app's header and footer, with the chart,
    depth, public activity, TradePanel and YourPosition.
  - `/market/<decimal>` is a venue market and shows the NEAR MarketDetail's own not-found state.
  - `/my-bets` redirects to `/portfolio`.
- **Private account (Portfolio).** Uses web's FundsDialogs, ProofProgress, Receipt and UnlockGate in the app's style.
  - Deposit: screened, with the mUSDC and SOL checks, a simulation first, and "Get test mUSDC" from the devnet
    faucet. A paused pool says "Deposits are paused." before anything is signed.
  - Private BUY, SELL and REDEEM on pm-AMM, with:
    - the fee breakdown: pm-AMM 2 %, the relayer fee, and the rent of two nullifier accounts;
    - the 10 % buy cap;
    - an unlisted market where buying is off but selling still works;
    - first-trade registration by the relayer;
    - orders split across trees ("Private action 1 of 2");
    - a stale-root re-proof ("Refreshing proof…", nothing spent).
  - Withdraw, only to the origin wallet.
  - Receipts and history download.
  - Readable errors (`lib/solana/errors.ts`).
- **Radar.** By market (the Veiled pool as one holder), by wallet, and "Find the wallet" ending at the relayer.
- **Trust & Safety.** PRD §6 table, review fixes, residual risks, live status, and the scheduled (timelocked) config
  change, both on chain and through the demo admin controls.
- **Verify a disclosure.** Checks a receipt against the chain; a tampered receipt does not verify.
- **Copy.** Landing, legal pages, FAQ, How It Works, Brand Kit and Bug Bounty use Solana wording (devnet, mUSDC,
  pm-AMM, relayer, Veiled pool, Solana Explorer `?cluster=devnet`). The landing keeps every section and changes only
  claims and chain names.

**Not run:** the live devnet private flow (`tests/e2e/devnet.spec.ts`). It needs a funded devnet key, and this port
never signs or sends transactions. The reviewer runs it.

## 2. Behind flags (`FEATURES` in `src/lib/solana/config.ts`)

`pmamm: true`. These are all `false`: `venueMarkets`, `create`, `liquidity`, `resolution`, `committee`, `turbo`,
`parlays`, `proposals`, `aiResolver`.

With a flag off, its routes redirect (`/turbo`, `/governance`, `/create`, `/my-parlays`, checked in smoke) and its
nav entries do not render. Every file is kept, and each one imports from `lib/solana`. Flag-dependent parts by area:

- **Navigation.** DashboardHeader and MobileNav (Govern → `committee`); Footer and LandingNav / LandingFooter
  (Turbo, Governance, the audit log).
- **Dashboard.**
  - The hero's Turbo grid and symbol tabs (`turbo`); with turbo off it slides through the pm-AMM markets.
  - The New Market button (`create`).
  - The turbo oracle effect (`turbo`, and `TURBO_ORACLE_URL` is empty).
- **Landing.**
  - Hero proof points, Features cards (`VENUE_CARDS`), FAQ answers, PrivacyModel and FinalCta.
  - Verify: the Turbo oracle item becomes the pm-AMM program.
  - HeroOrrery plaque, and LiveMarkets' TurboBoard (replaced by the pool board).
- **Other pages.**
  - FAQ page: the venue categories (Liquidity, Governance, Turbo) and the parlay, early-end, dispute and cancel
    questions are hidden.
  - How It Works: the venue mechanism cards become their pm-AMM counterparts.
- **Venue functions in `lib/solana`.** These are the typed functions for votes, disputes, committee, LP, create,
  turbo and parlays (`venue-unavailable.ts`, `venue-inputs.ts`, `governance*.ts`, `parlay.ts`, `lp-*.ts`). They throw
  `VenueUnavailableError` until workstream W7 wires `veiled_venue`. None returns fake or NEAR data.

## 3. Seam map (NEAR export → Solana implementation)

Every file under `src/lib/solana/` has a header naming its origin (`NEAR-origin:`).

| NEAR seam (`src/lib/near/…` or `src/lib/…`) | Solana implementation (`src/lib/solana/…`) |
|---|---|
| `config.ts` (ids, URLs, token decimals) | `config.ts`: same names, plus program ids, the mint, the PDAs, the API URL and `FEATURES` |
| `chain.ts` (types, metadata), `rpc.ts` (view/cachedView) | `chain.ts` (`getNearMarket` by address or pm-AMM `market_id`, `apiMarketOf`), `rpc.ts` (devnet RPC and pm-AMM reads) |
| `aleo-rest.ts` (Aleo REST shim over NEAR views) | `aleo-rest.ts` over `/v1/*` and the pm-AMM accounts |
| `boot.ts` | `boot.ts` (Buffer global, as web's `buffer-global.ts`) |
| `compat/wallet-react*.tsx`, `near-wallet.ts`, `lib/wallet.ts` | `wallet-react.tsx`, `wallet-react-ui.tsx`, `wallet-bridge.tsx`, `wallet-store.ts` (Wallet Standard, from `web/src/wallet`), `wallet.ts` (`fetchPublicBalance`: SOL in micro-SOL plus mUSDC) |
| `executor.ts` | `executor.ts` (same names, private steps through the engine) |
| `private.ts`, `notes/*` | `private.ts`, `notes-store.ts`, `vault.tsx`, `engine.ts` (web's `sdk-engine`), `mock-engine.ts`, `selection.ts`, `sdk-compat.ts`, `prover.ts`, `tree.ts`, `tree-root.ts` |
| `records.ts`, `wallet-records.ts` | `records.ts`, `wallet-records.ts`, `share-records.ts`, `lp-records.ts` (SDK note kinds 1 and 2) |
| `relayer.ts` | `relayer.ts` (the services relayer: `/v1/relay`, fee bounds) |
| `ids.ts`, `market-time.ts`, `positions.ts` | the same files (base58 addresses, unix seconds, share notes as positions) |
| `market-tx.ts` | `market-tx.ts` (same names; buy and sell through the engine) |
| `programs.ts` | `programs.ts`, `program.ts` (one Veiled program plus pm-AMM) |
| `governance.ts`, `parlay.ts`, `lp-math.ts`, `resolve-steps.ts` | the same names; venue paths throw `VenueUnavailableError` |
| `lib/aleo-client.ts` (markets, inputs, constants) | `market-source.ts`, `market-client*.ts`, `market-constants.ts`, `market-extras.ts`, `market-registry*.ts`, `share-inputs.ts`, `claim-inputs.ts`, `lp-inputs.ts`, `venue-inputs.ts`, `pending-markets.ts`, `network.ts`, plus `lib/aleo-client-types.ts` (the kept interfaces) |
| `lib/credits-record.ts` | `share-records.ts`, `lp-records.ts` |
| (new, from web) | `index.ts` (`dataSource()`: services API or demo pool), `api.ts`, `market-hooks.ts`, `use-query.ts`, `types.ts`, `mode.ts`, `deposit-tx.ts`, `errors.ts`, `explorer.ts`, `format.ts`, `listing.ts`, `fees.ts`, `scheduled.ts`, `pmamm-math.ts`, `mock/*` |
| `@sdk` alias (NEAR SDK) | removed; `@veiled/sdk` is bundled from `packages/sdk/src`, and its types come from `node_modules/.veiled-sdk-types` (`scripts/sdk-types.mjs`) |

Pages and components added from `web/`, re-skinned:
- `pages/PmAmmMarket.tsx`, `pages/MarketRoute.tsx`, `pages/Radar.tsx`, `pages/Trust.tsx`, `pages/Verify.tsx`;
- `components/solana/*`: TradePanel, YourPosition, FundsDialogs, ProofProgress, Receipt, UnlockGate, PrivateAccount,
  VenueTags and primitives;
- `workers/prover.worker.ts`.

## 4. Files deleted, with their reason

| File | Reason |
|---|---|
| `src/lib/near/**` (55 files, with their tests) | §4.2 Replace: the NEAR seams, now `src/lib/solana/**` |
| `src/lib/record-scanner.ts`, `src/lib/question-mapping.ts` | §1.9 Aleo record and scanner code |
| `src/lib/wallet.ts` | §1.9 / §4.2: the Aleo adapters were dead; `fetchPublicBalance` lives on in `lib/solana/wallet.ts` |
| `src/hooks/useAleoProver.ts`, `src/hooks/useSDKTransaction.ts`, `src/workers/aleo-sdk.worker.ts`, `src/workers/aleo-prover.ts`, `src/pages/APIDocs.tsx`, `src/lib/empty-module.js` | §1.9 Aleo-only |
| `src/components/{AdminPanel, BettingModal, BuySharesModal, SellSharesModal, CreateMarketModal, DisputePanel, Header, Hero, HowItWorks, MarketsSection, PrivacyNotice}.tsx` | §1.9 barrel-only components |
| `src/components/{CryptoTickerStrip, NearPortNotice, TradingPanel, TrendingMarkets, WalletCompatibilityLab}.tsx` | §1.9 components with no importer |
| `src/components/governance/DelegateModal.tsx` | §1.9 hidden governance |
| `src/components/CrossChainUsdc.tsx` | §4.2 Delete (N-50, NEAR's cross-chain USDC) |
| `src/lib/aleo-client.ts` (+ test) | Split into the `lib/solana/market-*` and `*-inputs` seams above; the interfaces it declared are in `lib/aleo-client-types.ts` |
| `src/lib/credits-record.ts` | §1.9 / §4.2: Aleo credit records; the share and LP readers are in `lib/solana/{share,lp}-records.ts` |
| `src/lib/parlay-helpers.test.ts` | It tested NEAR contract pricing; the kept helpers are covered by `lib/solana` tests |
| `vite.config.js` | Replaced by `vite.config.ts` (§4.2) |
| `public/zk/spend.wasm`, `public/zk/spend_final.zkey` | §4.2: NEAR `spend.*` → `spend_v2.*`, copied from `circuits/build` by `scripts/copy-zk.mjs` |

## 5. Parity check

```
$ node wt/checks/app-parity.mjs wt/app
app-parity: 96 baseline files compared, 0 violation(s)
(exit 0)
```

## 6. Tests

- **Unit (`npm test` = `vitest run`):** **142 passed in 27 files**. The tests for the areas the brief names:
  - shim mappings and positions (`positions.test.ts`, `aleo-rest.test.ts`);
  - config (`config.test.ts`: API URL same-origin, relayer, turbo and AI resolver URLs empty while off);
  - API mapping and data source (`api.test.ts`, `data-source.test.ts`: API → domain, the quote side as pm-AMM
    numbers it, the demo pool never calling the API, `getNearMarket` by `market_id`, the demo admin's scheduled
    change);
  - engine wiring (`engine.test.ts`, `ProofProgress.test.ts`: step events, the stale-root refresh notice);
  - wallet balances (`wallet.test.ts`);
  - flags (`DashboardHero.test.tsx`, `HeroOrrery.test.tsx`: each flag state renders its own content; `VenueTags.test.tsx`).
- **E2E (`npx playwright test flow smoke`, channel chrome):** **38 passed, 0 failed** (exit 0).
  - `flow.spec.ts` (4, desktop): the full private flow, a declined signature, a nondeterministic wallet, and notes in
    two trees with a stale proof.
  - `smoke.spec.ts` (17 each on desktop and mobile).
- **E2E failures fixed at their cause** (no test was weakened):
  - The demo pool's progress labels ("Relayer registers this market (simulated)") were missing from the app's
    ProofProgress. They are ported from web's.
  - The demo admin's scheduled fee change never reached Trust. `mockConfig` had dropped web's `scheduledChange`.
  - "Refreshing proof…" vanished at the next step event. As in web, it now stays until the action is sent
    (`applyStep`, unit-tested).
  - The landing's odds bars occasionally threw "Cannot read properties of null (reading '0')" on a phone when a tile
    was clicked while they started animating. In framer-motion 11, a string width animation cut off before its
    keyframes resolve has no start value. `GrowBar` now animates a numeric motion value, and a 6× CPU-throttled
    repro went from 5 errors in 26 runs to 0 in 16.
- **Ported, not run:** `tests/e2e/devnet.spec.ts`. It connects through the landing page's "Launch app", uses the
  top-bar nav, and opens markets in-app because the keys do not survive a reload. It needs `VEILED_DEVNET_KEY`.

## 7. Needed SDK or API changes

- **Look up a market by pm-AMM `market_id`.** Share notes carry the pm-AMM `market_id`, but `/v1/markets/:address`
  is keyed by address. The app resolves the id through the cached full list (`chain.ts getNearMarket`). Something
  like `/v1/markets?market_id=` would avoid fetching the list.
- **Filter `/v1/markets` server-side.** It returns all 3,380 live devnet markets, of which 11 are listed. A
  `listed=true` / `curated=true` filter or paging would make the dashboard much lighter.
- **Wallet balances.** SOL and mUSDC balances come from the public devnet RPC, which answers 429 under load. A
  `/v1/wallet/:address/balances` endpoint, or a configured RPC, would avoid that.
- **Per-market volume and trade count in `/v1/markets`.** The NEAR cards show the volume and the number of trades.
  The pm-AMM summary carries neither, so the app shows zeros (see §8).
- **Venue (W7).** Create, LP, resolution, committee, turbo and parlays need `veiled_venue` and the SDK actions 5–15
  (NEAR-PORT §2). The UI is wired to throw `VenueUnavailableError` until then.

## 8. Known issues

- **Scratch files from earlier workers are still in `app/`.** Removing them was refused by this session's permission
  check, so delete them by hand:
  - `explore.mjs`, `extract.mjs`, `extract.py`, `fetch.mjs`, `fixengine.mjs`, `fixmock.mjs`, `fixrefs.mjs`,
    `restore.mjs`;
  - `.baseline_tmp/`, `test-results/`, `scripts/port-inventory.mjs`.
- **`packages/sdk/package.json` and its lockfile** were modified by an earlier worker, outside `app/`. The owner
  should review or revert them.
- **`@ts-nocheck`** is on the governance proposal workspace (17 files, `FEATURES.proposals = false`): NEAR-PORT §1.9
  dead code that is kept but not typed against Solana.
- **`/docs`** is still the NEAR deployment's developer reference: contract methods, relayer and oracle APIs, and
  recipes. A notice at the top says so and points to the Solana program, pm-AMM, `/v1/*` and Trust. Rewriting it
  is its own task (§4.2 keeps Docs "structure only").
- **`PrivateStepText`** still says "Confirmed on NEAR." when done. Only the venue MarketDetail renders it, which
  shows not-found on this deployment. Changing that line would push the 25-line file below the 90 % parity floor
  (its two import lines already changed).
- **NEAR-specific copy for flagged-off features.** The Turbo, Governance and LP FAQ entries and the Docs sections
  mention NEAR accounts. They show only when their flag is turned on, so update them with the venue release.
- **The GitHub link** on the landing page (`GITHUB_URL` in `landing/data.ts`, and one Docs link) still points to
  `hevDev7/veiled-markets-near`. The repository URL for the Solana code was not confirmed, and this session does not
  touch git remotes.
- **Build output.** `npm run build` exits 0 with a clean typecheck. Vite warns that some modules are imported both
  statically and dynamically, and that the main chunk is 2.1 MB (635 kB gzip), over the 900 kB warning limit. Code
  splitting the venue pages (behind flags) would cut it.
- **Market volume and trade count show 0.** `/v1/markets` has no per-market volume or trade count, so the NEAR cards'
  volume ("0 USDC") and bettor count ("0") are zeros, not real values (`chain.ts apiMarketOf`). This needs the API
  fields listed in §7. Until then those two numbers on the cards and the dashboard's "Market pulse" are not real.
- **The dashboard lists every live devnet market (514 when the screenshots were taken), soonest-ending first.**
  Most are public test markets not yet open for private trading (tagged as such). Listed markets are among them, but
  not first. A listed-first sort or a server-side filter (§7) would bring them forward.
- **Public RPC limits in demo mode.** In demo mode the wallet's public balance is still read from the devnet RPC,
  which can answer 429 in a busy session. The page shows "SOL balance unavailable" and carries on.

## 9. Screenshots (`docs/port-screens/`)

Taken against `vite preview --port 8810`, with `/v1` proxied to http://127.0.0.1:18790, in Chrome with a fresh
profile and the injected test wallet.

Market: `Fzkx1tzThrZHjUN6AHm98Nmks3QHCy6qzAjz2z7We6em`, the curated, listed market "Will SOL be >= $72 on Coinbase
at 10:00 UTC, 8 Dec 2026?" from `/v1/markets`. The run logged no page errors and no console errors.

| File | Page | What it shows |
|---|---|---|
| `landing.png` | `/` | The full landing page with live devnet facts (markets open, relayer fee cap, notes in the pool, pm-AMM fee), live markets with the pool board, the Solana privacy model, and Verify with the program, relayer and pm-AMM program |
| `dashboard.png` | `/dashboard` | After connecting the test wallet: the NEAR dashboard with the hero slider and market cards from `/v1/markets`, each with the "pm-AMM · Spark" badge, the listing tag and the relayer fee cap |
| `market.png` | `/market/Fzkx…e6em` | `PmAmmMarket` in the app's header and footer: CURATED BY VEILED and LIVE tags, the price chart, depth, public activity, market facts, Trade privately with the 10 % buy cap, and Your position here |
| `my-bets.png` | `/my-bets` → `/portfolio` | Portfolio after a real unlock (one signed message, 36 leaves scanned, 0 notes): private balance, faucet link, private positions, history, disclosure, and what the chain shows about the wallet |
| `radar.png` | `/radar` | By market for the same market: the Veiled pool as the only holder, with "Find the wallet" |
| `trust.png` | `/trust` | The trust model table, compliance controls, review fixes, the trusted setup (4-contributor ceremony), the audit status, residual risks, and live system status with "No change scheduled" |
| `verify.png` | `/verify` | The disclosure checker with what a receipt proves and does not prove |

Fixed after looking at the screenshots:
- the landing's full-page capture now scrolls the page first, so its scroll-reveal sections render;
- Radar says "1 holder";
- the Aleo "Import bet" button is gone from Portfolio (§1.9);
- the landing's privacy note no longer claims an automatic top-up, which this app does not do.
