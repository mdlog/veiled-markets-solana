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

## Stage 2: venue (W7, branch `port/w7`, worktree `wt/w7`)

Brief `briefs/w7-venue-ui.md`. The NEAR pages now drive `veiled_venue` (program
`8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos`) behind the flags. Nothing is committed. No key was read, and no
devnet transaction was sent. The live API (`127.0.0.1:18790`) got GETs only.

Turn it on with `VITE_FEATURES=venueMarkets,create,liquidity,resolution,committee` at build time
(`parseFeatures` in `lib/solana/config.ts`). With the flags off (the default build), the app is the stage 1 app and
smoke still checks that.

### S2.1 What works

All of it is checked end to end by `tests/e2e/venue-flow.spec.ts` on the demo venue (`?source=mock`), which proves
every private action in the browser with the real Groth16 prover. The read paths also run against the live API
(screenshots `venue-live-*.png`).

- **Lists, search and categories.** `/v1/venue/markets` rows are merged into the dashboard, the lists, search and
  the categories (`market-source.ts venueRows`). Outcome labels, descriptions and sources come from the metadata.
- **Routing.**
  - `/market/<decimal id>` is the NEAR MarketDetail, fed from `/v1/venue/markets/:id`.
  - `/market/<venue PDA>` redirects to the decimal id. `MarketRoute` checks the PDA through the API.
  - A pm-AMM address still opens `PmAmmMarket`.
  - An id that is in neither shows the NEAR "Market Not Found".
  - A market the loaded list does not have yet (one just created, or a deep link) is read on its own, once, before
    "Market Not Found".
- **Chart.** ProbabilityDonut, the pool breakdown and OddsChart use the API's prices and reserves. There is no price
  history route, so the odds chart starts from the current prices (§S2.4).
- **Private actions (through the engine, relayed, with the NEAR step UI; the wallet signs nothing).**
  - MKT_BUY with the relayer's quote and slippage.
  - MKT_SELL. The form's USDC amount is turned into the shares to spend by the quote; the minimum proceeds bound
    the price.
  - MKT_REDEEM and MKT_REFUND, through ClaimWinningsModal.
  - LP_ADD and LP_WITHDRAW. The LiquidityPanel shows the protocol, creator and LP fees
    (`data-testid="venue-pool-fees"`). It says plainly that the creator is private, so the creator fee stays in the
    pool and is paid to the LPs when they withdraw.
  - MKT_CREATE. The metadata is posted first (`/v1/venue/metadata`), then the market is created privately. The form
    takes 2 to 4 outcomes (outcome editor), a category, the close time, the resolution deadline and a written
    source. It checks the venue's minimums and windows before anything is proven: close 1 h to 366 d ahead;
    2 × vote window + dispute window ≤ deadline − close ≤ 90 d; liquidity at least `min_liquidity` after the
    relayer fee.
  - Kinds 3 (LP) and 6 (venue shares) show in Portfolio and History with the market's question and outcome label
    (`positions.ts`, `records.ts`, `share-records.ts`, `PrivateAccount.tsx`).
- **Public, wallet-signed instructions** (`lib/solana/venue-public.ts`). Each one is built by the SDK's builders
  (`packages/sdk/src/venue/instructions.ts`) and simulated first; a refusal is explained from the IDL's errors and
  nothing is signed. Then it is signed by the wallet and confirmed.
  - ResolvePanel: vote_outcome (with evidence), finalize_votes, dispute_resolution, confirm_resolution,
    settle_market, claim_voter_bond and claim_dispute_bond.
  - Governance's committee desk (`NearGovernance.tsx CommitteeDesk`): initiate_escalation, committee_vote_resolve,
    finalize_committee_vote and close_committee_vote. Member buttons show only to members.
  - Trust's demo controls play the venue admin (cancel_market), in demo mode only.
  - ResolvePanel tells users plainly that voting and disputing are public and bonded
    (`data-testid="venue-public-notice"`). The bond comes from the wallet's public USDC. A losing bond is lost.
- **Live bond rule.** The panel shows the vote bond as max(`vote_bond`, ceil(collateral × `bond_floor_bps` /
  10 000)). That is the devnet 100 bps floor; Governance shows "1 USDC, at least 1% of collateral". The dispute bond
  is `dispute_bond_multiplier` × the bonds posted. The committee (3 members, quorum 2) is read from the Committee
  account.
- **Resolution reads.** These are not in the API, so the app decodes the venue accounts with the IDL
  (`venue-accounts.ts`): Market (status, tallies, dispute, committee), Vote, Committee, CommitteeVote and
  VenueConfig. `venue-advance.ts` applies the clock as the program does on use: vote → dispute → resolved, the
  disputed timeout, and so on. Both have unit tests.
- **NEAR wording** was replaced where these files were edited: ResolvePanel (NEAR amounts and gas → USDC bonds and
  SOL fees), NearGovernance, LiquidityPanel and CreateMarket.

### S2.2 Files changed, by area

- **SDK.**
  - `packages/sdk/src/venue/instructions.ts` (new): builders for the 13 public instructions.
  - `packages/sdk/src/venue/index.ts`: the export line.
  - `packages/sdk/test/venue-instructions.test.ts` (new).
- **Flags.** `lib/solana/config.ts` and its test.
  - `VITE_FEATURES` parsing.
  - `KIND.VENUE_SHARE`.
  - `parseFeatures` no longer freezes its result, so tests can override flags.
- **Venue data.** All in `lib/solana/`:
  - `venue.ts` (API reads, cached);
  - `venue-accounts.ts` (+test) (IDL account decoding);
  - `venue-advance.ts` (+test) (the clock);
  - `venue-sdk.ts`;
  - `mock/venue.ts` (the demo venue: six seeded markets in every state, and the program's rules).
- **Engine.** In `lib/solana/`:
  - `engine.ts` (`SdkEngine.venue`: quote, plan, prove, relay, for actions 5 to 11);
  - `mock-engine.ts`;
  - `executor.ts` (the NEAR function names → venue actions and public calls);
  - `wallet-store.ts` (`sendWalletTransaction`);
  - `wallet-records.ts` (USDC notes by asset 1; see §S2.5).
- **Market seams.** In `lib/solana/`: `chain.ts`, `market-source.ts`, `market-client.ts`, `market-client-types.ts`,
  `market-extras.ts`, `governance-client.ts`, `near-config.ts`, `positions.ts`, `records.ts`, `share-records.ts`
  and `lp-records.ts`. Also `lib/store.ts` and `lib/market-store.ts` (the `venue` flag on a market).
- **Public instructions.** `lib/solana/venue-public.ts` (new).
- **Pages and components.**
  - `pages/MarketRoute.tsx`, `pages/MarketDetail.tsx`, `pages/CreateMarket.tsx` and `lib/create/form.ts`.
  - `components/ResolvePanel.tsx`, `components/LiquidityPanel.tsx` and
    `components/governance/NearGovernance.tsx`.
  - `components/solana/PrivateAccount.tsx` and `pages/Trust.tsx`.
- **Tests.** `tests/e2e/venue-flow.spec.ts` (new) and `tests/e2e/venue-devnet.spec.ts` (new, opt-in, not run).

### S2.3 Parity and tests

```
$ node wt/checks/app-parity.mjs wt/w7
app-parity: 96 baseline files compared, 0 violation(s)
```

Kept lines in the NEAR files this stage edited:

| File | Kept |
|---|---|
| MarketDetail | 97.1 % |
| CreateMarket | 96.1 % |
| LiquidityPanel | 98.2 % |
| ResolvePanel | 95.4 % |
| `lib/store.ts` | 88.1 % (ADAPT) |
| `lib/market-store.ts` | 99.5 % |
| `lib/create/form.ts` | 99.1 % |

VotePanel and EscalationPanel are MAY_DELETE and untouched. NearGovernance is REPLACE.

Tests (logs in `wt/logs/w7-*.log`):

- **`npx tsc --noEmit -p .`:** clean. The two new specs also typecheck on their own.
- **`npx vitest run`:** **163 passed in 29 files**. New this stage:
  - `venue-accounts.test.ts` (IDL decoding of the devnet smoke market and VenueConfig);
  - `venue-advance.test.ts` (bonds with the 1 % floor; vote → count → resolve; dispute; committee; deadline);
  - `config.test.ts` (`VITE_FEATURES` parsing).
- **SDK (`packages/sdk`, `npx vitest run`):** **125 passed in 10 files**, including `venue-instructions.test.ts`.
  It checks the seeds and every builder against the IDL (program, discriminator, accounts in order, args), and the
  refusals.
- **`npm run build`:** exit 0.
- **`npx playwright test flow smoke`** (default config, channel chrome): **40 passed, 0 failed (3.2 min)**. The run includes:
  - `flow.spec.ts` (4);
  - `smoke.spec.ts` (17 on desktop, 17 on mobile; the flags are off in that build, so this is stage 1's check);
  - `venue-flow.spec.ts` (2), which the `flow` filter also matches.
- **`venue-flow.spec.ts`** builds its own preview with the venue flags on (`scripts/copy-zk.mjs`, then `vite build`
  to `node_modules/.venue-e2e-dist`, served on port 4175). It stops the preview afterwards. Set `VENUE_E2E_URL` to
  reuse a running preview.
  1. **Create, trade, LP, cancel, refund.** MKT_CREATE (3 outcomes) → View market → MKT_BUY 5 USDC → MKT_SELL 2 USDC
     → LP_ADD 15 USDC with the fee box → the venue admin cancels → the LP refund (LP_WITHDRAW) → Portfolio names
     the market. The test checks that the wallet signed nothing after the deposit.
  2. **Vote, claim, dispute, committee.** Close Market → a public bonded vote with evidence → the windows pass →
     "Market Resolved" → claim the 1 USDC bond → dispute a counted vote (6 USDC) → Governance: send it to the
     committee → a member votes (`?committee=1`).
- **`venue-devnet.spec.ts`:** opt-in, skipped without `VENUE_DEVNET_URL` and `VENUE_DEVNET_KEY`. Not run (§S2.5).

### S2.4 Needed API or SDK changes

1. **Price history:** `/v1/venue/markets/:id/history` (prices over time). The odds chart has only the current
   prices.
2. **Venue trades:** `/v1/venue/markets/:id/trades` (public pool trades and volume over time). The Activity tab
   lists only this browser's own bets, as on NEAR. The volume and trade count come from the list's totals.
3. **Resolution state in the API:** status advanced by the clock, tallies, votes per voter, the dispute, the
   escalation and committee votes. The app reads them from the devnet RPC (one `getAccountInfo` per account),
   which answers 429 under load.
4. **Venue settings in `/v1/config`:**
   - the vote and dispute windows, bond, bond floor and multiplier;
   - committee quorum, minimum voters and resolver reward;
   - the winner claim window, the minimums, `max_buy_bps` and the fees.

   The app reads the VenueConfig account now.
5. **A vote and bond lookup by wallet,** e.g. `/v1/venue/votes?voter=`. With it, Portfolio could list the bonds a
   wallet can claim without opening each market.
6. **Market status after the close:** a market past `close_ts` stays `active` in `/v1/venue/markets` until someone
   sends `close_market`. The cards say "Ended" from the time, not from the status.
7. **`app/scripts/sdk-types.mjs`** (outside this brief's paths) should emit the declarations for
   `@veiled/sdk/venue/*`. Until then `lib/solana/venue-sdk.ts` imports the SDK's venue modules by relative path.

### S2.5 Known issues

- **Bugs the venue e2e found, fixed.**
  - `wallet-records.ts spendableRecord` matched USDC notes by the NEAR token slot (3) instead of asset 1. Every
    MarketDetail buy then said "Not enough USDC". This was stage 1 code, exercised only now.
  - MarketDetail said "Market Not Found" for a market created after the list loaded. It kept the list's copy of a
    market (stale status and odds after a trade or a cancellation). It now reads a venue market again when the page
    opens and after a buy or sell.
  - NEAR text on MarketDetail: "appear on NearBlocks", "Add testnet NEAR" and "pays the NEAR gas".
  - `chain.ts listNearMarkets` threw "marketList is not a function" in the production build, so Governance's
    "Markets in resolution" never loaded against the API. Rollup took `const { markets } = await
    import('./api').then(…)` to use only a `markets` export. This was stage 1 code; mock mode skipped it.
  - Governance swallowed failed reads. It showed "The venue has no resolution committee yet", "0 % of protocol
    fees" and endless placeholders when devnet's RPC answered 429. A failed venue list read as "no venue markets".
    It now says devnet could not be read, with the reason (`role="alert"`), keeps what it has, and retries every
    20 s. `listNearMarkets` no longer turns a failed `/v1/venue/markets` into an empty list.
  - Once that list loaded, Governance also listed the 41 expired pm-AMM markets as "Awaiting a vote … Nobody has
    voted yet". A pm-AMM market is settled by its authority, not by votes. Governance (a venue-only route) now lists
    venue markets only.
  - The turbo probe asked the Aleo explorer about every decimal market id. It now runs only with `turbo` on.
  - The venue spec's own build lacked the proving artifacts. It now runs `scripts/copy-zk.mjs` as `npm run build`
    does.
- **Buy cap.** A buy can take at most `max_buy_bps` (20 %) of a market's liquidity at once. The error now gives the
  cap in USDC, but the form does not check it before submitting.
- **The sell form takes USDC.** The venue sells shares, so the app spends the shares the quote says that amount
  needs, and shows them.
- **The AI source check is skipped for venue create.** `FEATURES.aiResolver` is off and the resolver URL is empty.
  The form asks for a written source, and the market is resolved by bonded votes.
- **CreatorFeesPanel is hidden for venue markets.** The creator is private and the creator fee goes to the LPs.
- **The share refund on a cancelled market** (MKT_REFUND through ClaimWinningsModal) is wired but not in the e2e.
  The e2e covers the LP refund.
- **`PrivateStepText`** (copy worker's file) still ends with "Confirmed on NEAR."; venue trades now show it.
- **The Governance page's older proposal section** (flag `proposals`, stage 1) still asks the NEAR RPC for
  governance mappings and gets 404s, which it shows as empty. The venue sections above it are read from Solana.
- **`venue-devnet.spec.ts` was not run.** It needs a funded devnet key (`VENUE_DEVNET_KEY`) and sends real
  transactions.
  - It does a private buy and sell on `VENUE_DEVNET_MARKET` / `VENUE_DEVNET_OUTCOME`. The default is the smoke
    market, whose trading has closed, so point it at an open market.
  - It checks that the wallet signed nothing and that the wallet's address is in neither transaction.
  - One public bonded vote is opt-in (`VENUE_DEVNET_VOTE_MARKET`).
- **A venue PDA link while the API is failing.** When `/v1/venue/markets/:pda` errors, for example the 503
  `rpc_rate_limited` it answered during this session, MarketRoute cannot tell a venue PDA from a pm-AMM address. It
  then opens the pm-AMM page, which shows its own error. Decimal-id links are not affected.
- **The only live venue market** (`4009151831334233383`, the devnet smoke market) is past its close, so the live
  screenshots show it read-only with "Close Market" as the next step.

### S2.6 Screenshots (`docs/port-screens/venue-*.png`)

| File | What it shows |
|---|---|
| `venue-market.png` | Demo: the market just created privately (3 outcomes) in the NEAR MarketDetail |
| `venue-buy.png` | Demo: "Shares Purchased!" after a private MKT_BUY |
| `venue-liquidity.png` | Demo: "Liquidity Added", with the pool fee box |
| `venue-vote.png` | Demo: a public bonded vote submitted, with the public/bonded notice |
| `venue-dispute.png` | Demo: a dispute with 2 × the bonds |
| `venue-committee.png` | Demo: Governance's committee desk after a member's vote |
| `venue-live-market.png` | Live API: devnet market `4009151831334233383` |
| `venue-live-resolve.png` | Live API: its Resolve tab (Close Market next, the bond notice) |
| `venue-live-governance.png` | Live API: Governance with devnet's venue markets and settings (committee 3/2, 1 % bond floor) |
