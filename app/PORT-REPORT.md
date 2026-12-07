# NEAR → Solana port of `app/`: report

> Record of the app's port from NEAR (2–3 Dec 2026), kept as written. For the app as it is now, see the
> [README](../README.md).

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

## Stage 3: turbo and parlays (W8, branch `port/w8`, worktree `wt/w8`)

Brief `briefs/w8-turbo-parlay-ui.md`, plus the coordinator's additions (copy, deposit UX, the deposit dialog, API
wave 4, the done state). Built on `solana` 689de91, which includes the vault fix 902a5fc (background rescans, "Locked"
instead of 0); that behaviour is kept. Nothing is committed. No key was read, no devnet transaction was sent, and the
SDK is untouched.

Turn it on with `VITE_FEATURES=turbo,parlays` (parlay legs are venue markets, so add `venueMarkets`; resolution and
committee as in stage 2). Both flags are in `BUILDABLE_FEATURES`. With the flags off (the default build), smoke still
checks that `/turbo` and `/my-parlays` redirect.

### S3.1 What works

**Turbo** (`lib/solana/turbo.ts`, the NEAR pages unchanged in layout):

- `/turbo` (Turbo.tsx), `/turbo/:symbol` (TurboDetail + TurboRollingView + TurboMarketPanel) and the landing and
  dashboard boards read `/v1/venue/rounds`, `/v1/venue/rounds/:id` and `/v1/venue/turbo/feeds`. The NEAR "chained
  market" shape (`chainedOf`) keeps the pages' own logic: baseline, deadline, resolving after the close, closing price.
- **TURBO_BET (12)** from the private balance, proved here and relayed (`betTurbo`). The stake note holds the net stake
  (the relayer fee, then the 0.5 % venue fee, `turboNetStake`). The program's refusals have words
  (`TurboRoundNotActive`, `TurboBettingClosed`, `TurboRoundMismatch`, `TurboNotSettled`, `TurboNotWinner`,
  `TurboOverclaim`, in `relayer.ts VENUE_REFUSAL_TEXT`).
- **TURBO_CLAIM (13)**: a win or a refund (cancelled round), from the panel or from Portfolio (ClaimWinningsModal's
  turbo path). It spends every stake note of that side at once.
- **Kind-4 notes** are recovered as "<Asset> Up or Down" bets in Portfolio and My Bets (`positions.ts`), keyed by the
  round account.
- **VerifyTurbo** shows each round's baseline and close as read on chain from the Pyth receiver account, with the
  round and Pyth account links; the Hermes check needs the verifier's own Pyth key (no CoinGecko, no operator feed).
- The demo (`?source=mock`, `mock/turbo.ts`) runs the same rules on 90-second SOL and BTC rounds.

**Parlays** (`lib/solana/parlay.ts`):

- The slip takes legs only from `/v1/venue/parlay/legs` (`parlayLeg` on a market); a market that is not a leg says why
  (closed, not approved). The live quote is `/v1/venue/parlay/quote`, and a refusal is shown in words
  (`parlayRefusalText`). A leg whose market has closed or lost its approval since it was added is marked on the slip.
- **PARLAY_BUY (14)** as `scripts/devnet/parlay-smoke.mts` does it: the ticket PDA and its asset id derived from the
  ticket id, min payout from the quote's slippage. The ticket address is stored at buy time (`rememberTicket`) for
  notes whose leaf does not name it.
- **My Parlays** lists kind-5 notes plus `/v1/venue/parlay/tickets/:address` (legs, settle state, claim state).
  **PARLAY_CLAIM (15)** pays a win or refunds a cancelled ticket privately. The Parlays nav entry now shows when the
  flag is on (it was `adminOnly` on NEAR).
- **ParlayPoolAdmin** is read only: the pool, what open tickets could pay, the 110 % kept back, the room for new
  payouts, the rules (legs, minimum stake, largest payout, fee on a won ticket) and the paused flag, from
  `/v1/venue/parlay`. No admin action is sent from the app.

**Deposit first, never silently** (coordinator 2, `lib/solana/funding.ts`, `FundingNotice`, `deposit-prompt.ts`):

- The venue buy (MarketDetail), the turbo bet (TurboMarketPanel) and the parlay buy (ParlaySlip, ParlayConfirmModal)
  spend private notes only. Short of them:
  - if the wallet's public mUSDC covers the shortfall, the ticket says so and offers **"Deposit X USDC privately
    first"** (the shortfall rounded up to whole USDC, at least the minimum deposit). It opens the one Deposit dialog,
    prefilled, over the ticket; the trade waits, and "Back to your trade" returns to it;
  - if not, it says how much of each the user holds: "Not enough USDC for this trade: it needs 2,000.00 USDC. You
    hold 0.00 USDC private and 1,000.00 mUSDC in your wallet (public)." No button.
- The wallet's balance is read from `/v1/wallet/:address/balances` (the only place the address is sent, with the
  screening flow).

**The Deposit and Withdraw dialogs** (coordinators 3 and 6, `FundsDialogs.tsx`, `ProofProgress.tsx`):

- `wallet-usdc`: "Your wallet holds 1,234.56 mUSDC (public)." with SOL and the private balance on the next line
  (the old "From your wallet: 0.00 USDC private" line read as "my wallet has 0"). Deposit is disabled, with the reason
  in words, when the wallet's mUSDC or SOL is short; the devnet faucet button stays.
- **Done state.** When a run ends well every step is green, the last one included ("Confirming" stayed grey under a
  full bar: `finish` dropped the running step). This fixes the trade and withdraw progress too. The Deposit or Withdraw
  button becomes a primary **Done** ("Back to your trade" when a ticket opened it), above a status line: "Updating
  your private balance…" until the vault's background rescan sees the new note, then "Private balance: X USDC". There
  is no auto-close: the e2e and a user reading the receipt both close it themselves.

**API wave 4** (coordinator 4): venue trades from `/trades` (`VenueTrades` in MarketDetail's Activity tab, paged,
"Private trader bought…", no wallet); fees, bond floor and committee from the `/v1/config` `venue` block
(`venueParamsOf`); "Your votes and bonds" in Governance from `/v1/venue/votes?voter=` (`MyVenueVotes`: votes,
disputes, committee votes, each bond locked / claimable / claimed / slashed); status badges and "Awaiting a vote" from
`phase` (`PHASE_STATUS`, `AWAITING_VOTE_PHASES`); the odds chart from `/v1/venue/markets/:id/history` and pm-AMM
`/v1/markets/:address` history. The devnet run's market `EP7JcXa4…` (id 3130699985079955038) is the unit fixture: it
reads `phase: resolved`, resolved by the committee (No), with the resolver reward recovered as 9,950 micro-USDC.

### S3.2 Still read from the RPC, and why

| Read | Where | Why it stays |
|---|---|---|
| Blockhash, simulate, send, confirm of the deposit | `engine.ts deposit`, `deposit-tx.ts` | The deposit is the wallet's own transaction; only the RPC takes it. |
| The wallet's mUSDC and SOL right before the deposit is signed | `engine.ts` → `walletFunds` | A last, `confirmed`-commitment check before a signature; the dialog itself reads the API. |
| Simulate and confirm of public venue instructions (vote, dispute, committee, claims of bonds) | `venue-public.ts` | Wallet-signed public transactions. |
| Faucet confirmation | `FundsDialogs` → `confirmSignature` | Waits for the faucet's transfer before re-reading the balance. |
| A signature's status (`getSignatureStatuses`) | `store.ts`, `market-extras.ts diagnoseTransaction` | "Did my transaction land?" for a signature this browser sent. |

Nothing reads venue accounts any more (`venue-accounts.ts` keeps only the decoder and its test). `rpc.ts`'s
`fetchMarketAccounts`, `fetchMintHolders` and `fetchWalletTokenBalances` have no callers left.

### S3.3 Needed API changes (all met since)

Written at the W8 merge; since then the API serves each of them and the app reads it:
1. **Market `resolution`** carries `bond_pool`, `resolver_reward`, `win_claimed` and `dispute_claimed`
   (`venue-resolution.ts` reads them as the account stores them; `resolverRewardOf` is gone from the read path).
2. **The committee** is in `/v1/config` `venue` (the committee desk no longer needs a market).
3. **The veiled program's pending config change** is `/v1/config` `pending_change` (`scheduled.ts`; Trust no longer
   reads the config account, and an API without the field is an error, not "none").
4. Optional, still not built: a turbo stake lookup by round that does not need the notes.

### S3.4 Copy (coordinator 1)

- **RiskDisclosure** (18 of its 18 allowed deleted lines used):
  - both programs named, `veiled` and `veiled_venue`, neither audited; one devnet key upgrades both;
  - turbo: the keeper and Pyth on chain, any settler may pick a real price inside the window (60 s SOL, 150 s BTC),
    only SOL and BTC on devnet; no operator feed, no CoinGecko; the keeper's runway;
  - resolution: 3 voters minimum, 30-minute vote and dispute windows, a dispute bonds 3× the votes, a committee of 3
    operator-held keys with quorum 2 and 24 hours, then cancel and refund;
  - bonds: losing bonds go to the winning voters and the disputer, the treasury only when nobody bonded the winner;
    the resolver reward is half the protocol fees;
  - fees: venue fees change only through the timelock (`propose_config` → `apply_config`; 10 minutes on devnet, 72 h
    on mainnet); the parlay fee is set directly but fixed per ticket; the turbo fee is fixed;
  - "Account Registration" and "Two-Step Trades" became "Withdrawals Go to Your Wallet", "Deposit First" and "Key in
    Memory Only".
  - **Still stale, blocked by the 90 % line budget:** line 62 ("BTC, ETH and SOL"), 67 ("Once the operator
    resolves"), 69 ("Late Resolution", 20 min / 5.5 h) and 70 ("streamed by the operator service"). Suggest adding
    `src/pages/RiskDisclosure.tsx` to the check's `STRUCTURE` list (a copy page, like Docs and FAQ); I did not edit the
    check.
- **Trust:** a committee row (3 operator-held keys on devnet, quorum 2, what it can and cannot do), a turbo keeper row,
  and the admin row names both programs. Demo controls gained "Cancel round (venue admin)" for turbo rounds this
  browser bet on.
- ParlayClaimModal: "Your private payout record is on its way back to the wallet" → "The payout is a private USDC note
  in your balance: the wallet signed nothing." (and the ticket lookup no longer says "in your wallet").

### S3.5 Files changed, by area

- **Turbo:** `lib/solana/turbo.ts` (new), `lib/solana/mock/turbo.ts` (new), `lib/turbo-client.ts`,
  `hooks/useTurboPriceSource.ts`, `pages/Turbo.tsx`, `pages/TurboDetail.tsx`, `pages/VerifyTurbo.tsx`,
  `components/TurboMarketPanel.tsx`, `components/TurboRollingView.tsx`, `components/landing/data.ts`,
  `pages/Dashboard.tsx`.
- **Parlays:** `lib/solana/parlay.ts`, `lib/solana/mock/parlay.ts` (new), `lib/parlay-store.ts`,
  `lib/parlay-helpers.ts`, `components/ParlaySlip.tsx`, `ParlayConfirmModal.tsx`, `ParlayClaimModal.tsx`,
  `ParlayPoolAdmin.tsx` (read only), `pages/MyParlays.tsx` (the nav, USDC labels), `TransactionLink.tsx` (Solana
  Explorer), `DashboardHeader.tsx` and `MobileNav.tsx` (the Parlays entry).
- **Engine and notes:** `engine.ts`, `mock-engine.ts`, `relayer.ts`, `positions.ts`, `wallet-records.ts`,
  `components/solana/PrivateAccount.tsx` (kinds 4 and 5), `ClaimWinningsModal.tsx` (turbo claim).
- **Funding and dialogs:** `lib/solana/funding.ts`, `deposit-prompt.ts`, `mock/wallet.ts`, `wallet.ts`
  (`readPublicBalances`) (new or changed); `components/solana/FundingNotice.tsx` (new), `FundsDialogs.tsx`,
  `Dialog.tsx` (`raised`), `ProofProgress.tsx`; `pages/MarketDetail.tsx`; `App.tsx` (DepositPromptHost).
- **API wave 4:** `lib/solana/venue.ts`, `venue-resolution.ts` (new), `history.ts` (new), `chain.ts`,
  `market-source.ts`, `venue-accounts.ts` (RPC reads removed), `mock/venue.ts`, `lib/price-history.ts`,
  `components/solana/VenueTrades.tsx` (new), `components/governance/MyVenueVotes.tsx` (new), `NearGovernance.tsx`.
- **Copy:** `pages/RiskDisclosure.tsx`, `pages/Trust.tsx`.
- **Tests:** see S3.6; `tests/e2e/flag-preview.ts` and `devnet-wallet.ts` (new helpers), `smoke.spec.ts`, `flow.spec.ts`
  and `devnet.spec.ts` (the done state).

### S3.6 Parity and tests

`node wt/checks/app-parity.mjs wt/w8`: **96 baseline files compared, 0 violations.** The files this stage touched
most, as kept lines of the NEAR baseline:

| File | Kept | Note |
|---|---|---|
| `pages/Turbo.tsx` | 75 % (46 of 46 allowed deletions) | at the ADAPT limit; the nav was added as pure insertions |
| `lib/turbo-client.ts` | 75 % (129 of 131) | ADAPT |
| `pages/TurboDetail.tsx` | 87 % | |
| `components/TurboMarketPanel.tsx` | 88 % | |
| `pages/VerifyTurbo.tsx`, `components/TurboRollingView.tsx` | 93 % | |
| `components/ParlaySlip.tsx`, `ParlayConfirmModal.tsx`, `ParlayClaimModal.tsx` | 98 % | |
| `pages/MyParlays.tsx`, `lib/parlay-store.ts` | 99 % | |
| `components/ParlayPoolAdmin.tsx` | 32 % | REPLACE: read only now |
| `pages/RiskDisclosure.tsx` | 90 % (18 of 18) | at the limit; see S3.4 |
| `components/MobileNav.tsx` | 82 % (8 of 11) | |
| `lib/store.ts` | 88 % | |

**Unit tests** (`npx vitest run`): **222 passed in 36 files** (163 at the start of the stage). New:

- `lib/solana/turbo.test.ts`: the chained-market shape, Pyth prices, side names, odds, claimable sides,
  `turboNetStake` (1 USDC with a 0.01 fee → 0.985050), the demo rounds and their bet / cancel / refund.
- `lib/solana/parlay.test.ts`: refusals in words, the demo pool, a two-leg quote, the one-leg refusal, buy, ticket
  and claim, `ticketOfNote` / `rememberTicket`, status names.
- `lib/solana/funding.test.ts`: deposit first (1.01 needed, 0.20 private, 996.80 public → deposit 1.00), both short,
  an unknown wallet, the minimum deposit, `FundingShortError`, `checkFunding` reading the balances route.
- `lib/solana/venue-resolution.test.ts`: the `/v1/config` venue block, resolution state and the resolver reward on
  the devnet market EP7JcXa4 (committee, No), `PHASE_STATUS`, the committee and a vote from the API.
- `lib/solana/history.test.ts`: price history, trades paging, `phase` of the seeded markets, a wallet's votes and
  bonds.
- `lib/solana/positions.test.ts`: a kind-4 stake is recovered as an Up or Down bet; a kind-5 ticket is not a bet.
- `components/solana/ProofProgress.test.tsx`: after a good run every deposit, withdraw and trade step is reached,
  the last one included; a failed run stops at the failed step ("Nothing was spent").
- `components/solana/FundsDone.test.tsx`: the Done button, "Updating your private balance…", "Private balance:
  10.00 USDC", "Back to your trade", and the locked case.
- `components/ParlaySlip.test.tsx` mocks the vault (the slip now reads it for the funding notice).

**Gates:** `npx tsc --noEmit -p .` clean; `npm run build` ok; `npx playwright test flow smoke venue-flow turbo-flow parlay-flow`: **42 tests, all passed**. In the full run 38
passed; smoke's Trust test (desktop and mobile) then expected 7 table rows (fixed to 9 below) and venue-flow met another
worktree's preview on its port 4175 (no Create entry, 0 SOL); the rerun of `smoke venue-flow` passed all 36.

**Mock e2e** (each builds its own preview with the flags on; `TURBO_E2E_URL` / `PARLAY_E2E_URL` reuse one):

- `turbo-flow.spec.ts` (port 4176, `turbo,parlays`): the board (2 active); a 2,000 USDC bet with both balances short
  says so and has no button; a 2 USDC bet offers "Deposit 2.00 USDC privately first", which opens the Deposit dialog
  prefilled with the reason and the wallet's mUSDC; after the deposit (every step green, "Private balance:", Back to
  your trade) a fresh round takes the bet, relayed, with no new wallet signature; Portfolio lists "Solana Up or Down";
  Trust's demo controls cancel the round and Portfolio refunds it (TURBO_CLAIM); VerifyTurbo shows the baseline and
  close with the Pyth account (7UVimffx…) and round links.
- `parlay-flow.spec.ts` (port 4177, `venueMarkets,resolution,committee,parlays`): a venue buy short of private USDC
  offers the deposit and does not take it; two approved legs go on the slip; the slip offers a deposit first; the
  prefilled dialog deposits; PARLAY_BUY places a 2-leg ticket with no wallet signature; My Parlays shows it and the
  pool; Trust cancels both leg markets; the ticket refunds its stake (PARLAY_CLAIM).
- `smoke.spec.ts`: Trust's table has the committee and turbo keeper rows (9 rows).
- `flow.spec.ts` F3 and F7 and `devnet.spec.ts` check the done state: the confirm step is reached, the balance line
  updates, Done closes the dialog.

**Devnet specs, opt-in and not run here** (they send relayed transactions; the reviewer runs them):
`turbo-devnet.spec.ts` (`TURBO_DEVNET_URL`, `TURBO_DEVNET_KEY`; optional `_SYMBOL`, `_AMOUNT`, `_MARGIN`, `_SETTLE`)
and `parlay-devnet.spec.ts` (`PARLAY_DEVNET_URL`, `PARLAY_DEVNET_KEY`; optional `_STAKE`, `_LEGS`, `_CLAIM`). The key
file is read by path inside the Node process and never printed. Neither deposits: the tester needs the stake in its
private balance first (devnet.spec.ts deposits). Both check that the relayed transaction does not name the wallet
and that the wallet signed nothing. `npx playwright test --list` loads both.

### S3.7 Screenshots (`app/docs/port-screens/`)

| File | Shows |
|---|---|
| `turbo-board.png` | `/turbo`: SOL and BTC rounds, each offering the deposit first |
| `turbo-deposit-first.png` | The Deposit dialog opened from the ticket: prefilled, the reason, the wallet's mUSDC |
| `turbo-bet.png` | A bet relayed ("Submitted:"), the round's Pyth source |
| `turbo-verify.png` | VerifyTurbo: baseline and close read on chain, Pyth and round links |
| `parlay-slip.png` | The slip: live quote, two legs, the deposit offered first |
| `parlay-ticket.png` | My Parlays: the 2-leg ticket and the house pool (read only) |
| `parlay-claim.png` | The refund of a ticket whose legs were cancelled |

### S3.8 Known issues and notes for the reviewer

- **Seeded demo trades were silently skipped** (a W7 bug): `mock/venue.ts`'s `reservesOf` was a `const` arrow used
  while the module loaded, so every seeded trade threw and was swallowed. It is a function declaration now; the demo
  markets have their trade history and moved prices. Re-run `venue-flow` with this in mind (I did; see the gates).
- **Pages without the nav:** `/turbo` and `/my-parlays` had no header on NEAR (they were reached from other pages).
  Both now render `DashboardHeader` and its spacer, as My Bets does.
- **The parlay receipt vanished**: placing a ticket empties the slip, and the confirm modal lived inside the slip's
  tree, so "Parlay confirmed!" disappeared within a second. The modal now sits outside it. Its labels name USDC (not
  "USDCX") and the ticket's leg count; `TransactionLink` says "View on Solana Explorer" (was "View on NearBlocks").
- **Turbo bets were left "pending"**: `betTurbo` returns once the relayed transaction is confirmed, so the panel now
  confirms the bet record at once; before, Portfolio's Open Positions skipped it.
- A refundable (cancelled) ticket is listed under All, not Active, as on NEAR; the Claimable tile counts it.
- The slip's token defaults to USDC (`USDCX` slot); an older slip in localStorage is migrated (store version 1).
- The round title still says "5 Minutes" (devnet rounds are 300 s); the demo's rounds are 90 s.
- No auto-close after Done: the receipt stays until the user closes it (and the e2e closes it).
- `node scripts/sdk-types.mjs` must run before `tsc` in a fresh checkout (it writes `node_modules/.veiled-sdk-types`).

### S3.9 Devnet findings after the merge (a924166), and their fixes

**parlay-devnet stopped at its second leg (spec line 75).** Adding a leg opened the slip drawer (`aside`, fixed,
right, z-50), and it stayed open on the next market, over that page's trade panel and its outcome buttons. Now:

- `addLeg` no longer opens the drawer: the slip shows as its badge ("Parlay Slip · 1 leg"), and the market's button
  turns into `Remove "…" from Parlay`. A drawer the user opened stays open when a leg is added from the dashboard.
- Any page change closes the drawer to its badge (`ParlaySlip`, on `pathname`).
- `parlay-flow.spec.ts` checks both: the drawer stays hidden after each add, and opens from the badge and closes on a
  page change. `parlay-store.test.ts` covers the two `addLeg` cases.
- The devnet spec's outcome click matched the moving "Other Markets" list on a market whose outcome is SOL ("SOL $69-$77
  Yes 56.2%"). It now matches the trade panel's whole button name ("SOL 31% $0.31", "Yes $0.46"), and checks the
  drawer stays hidden after each add. Read-only check against the live API (preview of this tree, no transaction):
  both live legs (3103259059688688541 Yes, 6971941852176166373 SOL) go on the slip and the slip lists 2 legs.

**turbo-devnet found no settled round in History (spec line 113).** Why devnet rounds end `cancelled`, from the
program, the keeper's code, its `/health` and its log (`c/devnet/keeper.log`), read only:

- `settle_round` (veiled_venue `turbo/instructions.rs`) sets `status = RESOLVED` only when the winning side has
  stake; with none it sets `CANCELLED` (every stake refunds) but still records the close price. Nearly every devnet
  round has no bets, so it settles at a real Pyth price and ends `cancelled`. By design.
- The keeper only cancels a round still unsettled after `close_ts + close_window`. Its log has 218 `settled` and 3
  `cancelled`: SOL and BTC at close 1796246400 (the first Pyth update came 109 s and 172 s after the close, past the
  60 s and 150 s windows) and SOL `HaSQQ5jN…` at 1796254500. Of the 98 rounds the API lists, 93 are cancelled with a
  close price (settled, empty), 1 cancelled without one, 1 resolved, 3 active.
- **The tester's round settled.** SOL `2uNiJaNu…` (open 1796265600, close 1796265900), UP 0.985050 USDC: the keeper
  settled it 8 s after the close (close 71.0241 > baseline 70.9508), status `resolved`, winner UP, nothing claimed
  yet. A lone bettor wins or is refunded; it cannot lose.

Fix in the app: **History lists every settled round**, resolved or refunded; a refunded one is labelled "No winning
stake · refunded" (direction from the two prices, as the program decides it). A round cancelled before any settle
has no close price and is left out. **VerifyTurbo says how such a round ended**: "Settled DOWN at the price below,
with no stake on the winning side: the program cancelled the round, and every stake refunds", or "Cancelled before a
settle …". On the live API (read only): 15 settled SOL rounds listed, 14 refunded and the tester's resolved one
(`turbo-live-history.png`, `turbo-live-verify-refunded.png`). `turbo-devnet.spec.ts` explains this in its header;
with `TURBO_DEVNET_SETTLE=1` it now also opens the tester's own round on VerifyTurbo after the settle, then claims.

To re-run on devnet (the reviewer; it sends relayed transactions): rebuild the all-flags preview from this tree, then
`TURBO_DEVNET_URL=… TURBO_DEVNET_KEY=… TURBO_DEVNET_SETTLE=1 npx playwright test turbo-devnet --project=desktop
--workers=1` and `PARLAY_DEVNET_URL=… PARLAY_DEVNET_KEY=… npx playwright test parlay-devnet --project=desktop
--workers=1`. The tester's winning stake on `2uNiJaNu…` can be claimed from Portfolio → Unredeemed (TURBO_CLAIM).

### S3.10 Turbo claims in Portfolio (devnet finding on 762108d)

turbo-devnet with `TURBO_DEVNET_SETTLE=1` bet, waited for the settle, then found no Claim or Refund button. Two
causes:

- **The private positions row only pointed elsewhere.** A turbo stake read "Claim or refund it from My Bets once the
  round settles." on Portfolio, which is the My Bets page (`/my-bets` redirects to it). The row now reads its round
  (`/v1/venue/rounds/:id`, every 20 s until it settles) and says what is due, with `turboDue` (turbo.ts, unit
  tested with the two devnet cases): "Won: claim 0.99 USDC.", "Refunded: claim the stake back (0.99 USDC).", "Lost:
  this side pays nothing." or "Open: the round settles after its close at 10:50." A won or refunded stake has its
  claim button right there: TURBO_CLAIM (13), proved in this browser and relayed, with its steps on the button;
  then "Claimed", the relayed transaction's link, the bet records of that side marked paid, and a vault rescan.
- **The spec's poll read the tab before it rendered.** My Bets switches tabs through `AnimatePresence mode="wait"`,
  and the spec checked for the button right after the click, every 15 s, so it never saw it. The spec now claims from
  the stake's row (`[data-testid="turbo-position"][data-round=<its round>]`), waits for `data-state` won, refund or
  lost, checks the words, claims, and checks the relayed claim does not name the wallet and the wallet signed
  nothing.

On devnet (GETs only): the tester's `2uNiJaNu…` is `resolved`, UP, pools 0.985050 / 0 → "Won: claim 0.99 USDC";
`6SvuVRw9…` closed lower with only UP stake, so the program cancelled it → "Refunded: claim the stake back". Neither
has been claimed. `turbo-flow.spec.ts` now refunds the cancelled demo round from the row (`turbo-refund-due.png`) and
checks that My Bets' Unredeemed tab is then empty.

Gates on this tree (after `git merge solana` 7d56c76, merge commit 0ec868b): tsc clean, vitest 233 passed in 38 files,
build ok, parity 96 files and 0 violations, `flow smoke venue-flow turbo-flow parlay-flow` 42 passed (run once the
api3 worktree's own e2e had released ports 4174–4177).

## Stage 4: evidence pots and the AI resolver's vote (3 Dec, branch `ev/app`)

Design and plan: `docs/solana/EVIDENCE-DESIGN.md`, `docs/solana/EVIDENCE-PLAN.md` (Task 7). Flag `evidence`, on in
`.env.production` with `VITE_AI_VOTER` (the AI resolver's public key).
- **Market page:** "AI forecast and evidence": the AI forecast next to the market price over time, each item's
  verdict and move with its transaction and the judge's receipt, a duplicate naming the earlier item ("#0 was
  first", from its receipt), the text once the pot's cutoff has passed (the sender sees their own text before), and
  "Send evidence" (stake, relayer fee from the `evidence_commit` quote, the deposit-first notice). The client hashes
  the content, commits it (EVIDENCE_COMMIT 16, relayed, no wallet signature), and posts the text only after the
  relayer returned the commit (retried while the index catches up).
- **Portfolio:** evidence rows with the payout per outcome, then "Claim X" (the `evidence_claim` quote) or "Lost:
  nothing to claim"; EVIDENCE_CLAIM (17) relayed, no wallet signature. History and Disclose know kind 7.
- **Resolve panel:** the AI resolver's bonded vote with its confidence, reasoning and receipt link.
- **Markets:** venue markets first; the pm-AMM markets follow in their own section, "Solana pm-AMM markets: trade
  privately".
- **Relay body:** `{nf1, nf2, args, market: the EvidenceItem, evidence_market_id}` with no `legs` (the relayer
  refuses legs on 16–17); the demo relayer checks bodies the same way.
- **Fix on the way:** `MarketDetail` keys `CryptoPriceChart` by market (a hooks-order crash when moving between
  markets through "Other markets").

Gates (solana 410bf30): SDK 217, app unit 281 in 43 files, tsc clean, parity 96 files / 0 violations, mock e2e
`evidence-flow smoke venue-flow` 37 passed. Devnet through the UI (`evidence-devnet.spec.ts`, 3 Dec 06:33 UTC): a
send from the market page on market 3046565608907295194, no wallet signature, the relayed commit
`5gkMx8…Vxx1` not naming the wallet, judged new information (70 % → 91 %)
(`docs/port-screens/evidence-devnet-*.png`).
