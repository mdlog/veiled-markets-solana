# Porting the NEAR feature set to Solana

Status: proposal, 2026-12-02, kept as the record; the end of §6 says where its risks stood on 7 Dec 2026. Deadline:
2026-12-08 21:00 UTC.

**Decision being implemented.** The user decided that every NEAR feature is rebuilt natively on Solana, and that the
NEAR app in `frontend/` becomes the base UI. It is ported, not redesigned. The pm-AMM venue built so far stays as an
additional venue.

**Sources.** Every NEAR reference below was read from the code at branch `solana`, HEAD `9a2f326`:
- Contract: `near/contract/contracts/veiled/src/*.rs` (cited as `lib.rs:N`, `markets.rs:N`, …).
- App: `frontend/src/**`.
- Services: `backend/src/**`.

The Solana references cite `solana/programs/veiled/src/**`, `circuits/spend_v2.circom`, `packages/sdk/src/**`,
`services/api/src/**`, `web/src/**` and `docs/solana/*.md`.

**Labels.** Numbers are **measured** unless marked **EST** (an estimate, to be measured) or **UNVERIFIED** (not
checked). The PRD's flows F1–F11 keep their names; NEAR features are numbered **N-01 … N-54**.

**What this changes.** PRD §4 lists turbo, parlays, multi-outcome markets and LP from the private balance as out of
scope, and `submission/JUDGE_QA.md:187,262` says the NEAR AMM, turbo, parlays, governance and AI resolver were
dropped. Both must be rewritten once this plan is accepted (workstream W0, §5).

---

## 0. Decisions proposed in this document (summary)

| # | Decision | Why | Section |
|---|---|---|---|
| D-1 | The NEAR feature set lives in **one new Anchor program, `veiled_venue`**. The `veiled` note pool calls it by CPI from `transact`. It is not merged into `veiled` | `veiled` was reviewed on 2 Dec (F-01…F-06). A separate crate gives parallel agents disjoint files. A venue bug can only drain the venue vault, never mint USDC notes (invariant V3) | §2.1 |
| D-2 | **No circuit change.** New note kinds 3–6 and action codes 5–15 ride on `spend_v2` and extDataHash v2 as they are | The program, not the caller, derives `kind/asset/sub` (`transact.rs:243-286`). `kind` is only an input to the Poseidon commitment (`spend_v2.circom:74,109,155,178`) | §2.2 |
| D-3 | Venue outcome shares get their **own kind (6)**. Kind 2 stays pm-AMM | pm-AMM `market_id` is a creator-chosen u64, so a shared kind could collide on `asset` | §2.2 |
| D-4 | **Market creation is private**, which is stronger than NEAR. The creator makes a screened deposit (exists), then a private `MKT_CREATE` turns USDC into an LP note. The creator fee accrues to the creator's own LP (the founder class: MKT_CREATE's LP note has sub 1, and LP_WITHDRAW of it pays the creator fees not yet paid), not to a public wallet. Markets created before `Market.founder_lp` keep the old rule (creator fee to the whole LP pot) | A creator fee paid to a public wallet is the F-05 "milder form" channel out of the pool. LP notes are origin-bound, so B1 holds | §2.5 N-11 |
| D-5 | Turbo reads **Pyth `PriceUpdateV2` accounts on chain**. A keeper ported from `near-turbo-oracle.ts` opens and settles rounds | It closes NEAR S-1 (operator prices). The only devnet feed verified is SOL/USD | §2.6 |
| D-6 | **No auto top-up.** The NEAR executor's `topUp` (`executor.ts:72`) becomes a link to the Deposit dialog | NEAR finding S-7 (deposit-then-bet timing) | §3 |
| D-7 | The frontend port **copies `frontend/` into a new `app/`** in one verbatim commit. The NEAR seams (`lib/near/*`) are replaced by `lib/solana/*` with the same exports. pm-AMM pages come in from `web/` | ARCHITECTURE §1 forbids editing `frontend/`. Copying keeps the pages unchanged, so the demo never regresses, and the copy commit makes the pre-hackathon code easy to disclose | §4 |
| D-8 | Exits (REDEEM, REFUND, LP withdraw, turbo/parlay claims, WITHDRAW) are **never pausable** in the venue either | Same rule as review fix F-04 and PRD §6 | §2.5 N-41 |

---

## 1. Feature inventory (NEAR)

NEAR primer, from the code:
- **One contract.** `v1.veiled-markets.testnet` holds the note pool, markets, resolution, turbo, parlays and governance in one state struct (`lib.rs:104-130`).
- **Time.** "Height" is a virtual 4-second tick (`frontend/src/lib/near/config.ts` `SECONDS_PER_TICK 4`).
- **Units and tokens.** Amounts are 6-decimal micro units. Tokens are 1 NEAR, 2 USDCX (retired mock) and 3 Circle testnet USDC (`lib.rs:41-43`).
- **Note kinds** (`lib.rs:35-39`):
  - 1 balance (asset = token)
  - 2 outcome shares (asset = market id, sub = outcome 1..4)
  - 3 LP (asset = market, sub 0)
  - 4 turbo (asset = round, sub 1 UP / 2 DOWN, amount = net stake)
  - 5 parlay ticket (asset = parlay id, amount = potential payout)
- **Private actions** (`types.rs:45-57`): Withdraw, Buy, Sell, AddLiquidity, Redeem, Refund, WithdrawLp, TurboBuy, TurboClaim, ParlayBuy, ParlayClaim.
- **Relayer fee.** It is charged on Withdraw only (`lib.rs:237`).
- **How the UI talks to the chain.** It is the Aleo UI kept unchanged through three seams:
  - `lib/near/aleo-rest.ts` answers Aleo REST mapping reads from NEAR views (`:214`, `:274`).
  - `lib/near/executor.ts` turns `executeAleoCall({program,function,inputs})` into NEAR calls (`:152`, `:260`).
  - `lib/near/records.ts` renders notes as Aleo record plaintexts.
  - Plus `lib/near/compat/*`, aliased over `@provablehq/*` in `vite.config.ts`.

  `useAleoTransaction` is the single write entry point (15 importers).

Columns: **Contract** = methods and state (file:line). **UI** = `frontend/src/…`. **Services** = `backend/src/…`. **Private** = note kinds spent → minted.

### 1.1 Markets and trading

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-01 | Market browse: grid/list, categories, `?token=` filter, pending-market banner, activity feed | `get_markets` markets.rs:897, `get_market_count` :915, `MarketView` :202-244 | `pages/Dashboard.tsx` (:79, :174-180, :215-238); `lib/market-store.ts`; `lib/aleo-client.ts` (via the shim) | `market-index.ts` (FastNEAR) | — |
| N-02 | Market detail: price chart, rules, outcome odds, thumbnails, local activity | `get_market` :892, `prices_bps` math.rs:147 | `pages/MarketDetail.tsx` (2,421 lines); `OddsChart`, `ProbabilityChart`, `lib/market-outcomes.ts`, `lib/market-thumbnails.ts`, `lib/price-history.ts` | — | — |
| N-03 | FPMM markets with 2–4 outcomes; reserves = liquidity/n; collateral NEAR or USDC | `internal_create_market` markets.rs:1055-1125; `Pool` :100-105; math.rs `fpmm_buy` :13, `fpmm_sell` :54 | `lib/amm.ts` (re-exports `sdk/src/contract-math.ts`, 374 lines); `TokenSelect` | — | — |
| N-04 | Private buy (fees: protocol 0.5 % + creator 0.5 %, no LP fee on buy) | `act_buy` markets.rs:1148-1188; defaults types.rs:114-131 | MarketDetail `handleBuyShares` :839; `PrivateStepText` :1649 | relayer `/relay` | 1 → 2 |
| N-05 | Private sell (+1 % LP fee; `sell_max_tokens` bisection) | `act_sell` :1197-1250; math.rs `sell_max_tokens` :61, `collateral_after_sell` :85 | MarketDetail `handleSellShares` :598, :2199 | relayer | 2 → 1 |
| N-06 | Redeem winning shares; the first redeem settles the market | `act_redeem` :1273; `MarketState::advance` :310-355; `settle` :959 | `ClaimWinningsModal` (`handleWalletClaim` :218), from MyBets | relayer | 2 → 1 |
| N-07 | Refund after cancellation, by per-outcome collateral | `act_refund` :1292; `outcome_collateral` raw key :27 | ClaimWinningsModal `getRefundFunction` :372 | relayer | 2 → 1 |
| N-08 | Add liquidity, minting a private LP note | `act_add_liquidity` :1252; math.rs `add_liquidity` :119 | `LiquidityPanel` `handleAddLiquidity` :223 | relayer | 1 → 3 |
| N-09 | Withdraw LP after resolution, or LP refund after cancellation | `act_withdraw_lp` :1325-1351 | LiquidityPanel :274, :300 | relayer; operator script `withdraw-lp` (direct owner `transact`) | 3 → 1 |
| N-10 | Fees: protocol, creator and LP. Creator-fee withdrawal; treasury withdrawal | `withdraw_creator_fees` :703 (after `dispute_deadline + winner_claim_priority`); `withdraw_treasury` :881; `MAX_TOTAL_FEE_BPS` 1000 :20 | `CreatorFeesPanel` `handleWithdraw` :90 | — | — (public) |

### 1.2 Market creation

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-11 | Create a market. The creator's wallet pays the liquidity in public; the LP note is private | `create_market` markets.rs:454 (NEAR); `ft_on_transfer` FtMsg::CreateMarket lib.rs:136-140, :196 (USDC); min liquidity 10,000 | `pages/CreateMarket.tsx` `handleCreate` :422, which calls `stashMarketMetadata` :480 and then `executeTransaction(create_market*)` :481; `near/market-tx.waitForCreatedMarket` | — | public tx; mints 3 |
| N-12 | Templates: crypto price (Coinbase), stock close (Nasdaq), FX rate (Frankfurter) | — | `create/TemplateForm`, `lib/create/templates.ts` | `source-catalog.ts` probes | — |
| N-13 | AI drafting (Claude, `MARKET_AI_MODEL` default `claude-sonnet-5-5`, at most 2 model calls) | — | `create/AiDraftForm` → POST `/draft` | `market-ai.ts`, `market-ai-http.ts`, `anthropic-model.ts`; `validateDraft` rules | — |
| N-14 | AI review gate: ready when all 4 scores are ≥ 7 | — | `create/AiReviewPanel` → POST `/review` | `market-ai.ts`; 10 per client per hour, 150 per day | — |
| N-15 | Source-page check (≥ 200 chars of readable text) | — | `create/SourceCheckPanel` → GET `/check-source` | `source-check.ts`, `source-reader.ts` | — |
| N-16 | Metadata `{v,q,d,s,o}` ≤ 2,048 B stored on chain; keyword thumbnails; optional Pinata/IPFS and Supabase registry | `MAX_METADATA` markets.rs:18 | `create/SizeMeter`, `lib/ipfs.ts`, `lib/supabase.ts` (optional, `VITE_NEAR_SUPABASE_*`) | — | — |
| N-17 | The creator cancels an untraded market | `cancel_market` :633 | ResolvePanel :700, :715 | — | — |

### 1.3 Resolution

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-18 | Close trading at the deadline; early close by the trading closer | `close_market` :459, `close_trading` :474-496, `set_early_close` :501; `set_trading_closer` governance.rs:88 | ResolvePanel `close_market` :491 | AI early closer (N-26) | — |
| N-19 | Bonded vote, open to many voters, with evidence ≤ 300 B. The window reopens while quorum is short | `vote_outcome` :515-561 (bond == `vote_bond`; reopen :538); `finalize_votes` :565; `MAX_EVIDENCE` :22; `Tally` :109-117 | ResolvePanel :515, :604; `VoteOutcomeText` | — | — (public) |
| N-20 | Dispute window; dispute bond ≥ multiplier × total bonded | `dispute_resolution` :599-628; `confirm_resolution` :581; `Dispute` :121-131 | ResolvePanel :621, :683 | — | — |
| N-21 | Committee escalation (≤ 15 members, quorum) and owner `governance_resolve` | `initiate_escalation` :729, `committee_vote_resolve` :741, `finalize_committee_vote` :756 (quorum, no tie), `governance_resolve` :780; `set_committee` governance.rs:103 | **No UI on NEAR**: ResolvePanel :1444-1450 links to `/governance`, which is read-only there. `EscalationPanel` is Aleo-only and hidden | — | — |
| N-22 | Settlement on use (`advance()`); explicit `settle_market` | `MarketState::advance` :310-355; `settle_market` :592; `settle` :959; `settled_view` :990 | ResolvePanel `settle_market` :759 | — | — |
| N-23 | Voter and dispute bond claims; resolver reward (default 5,000 bps) | `claim_voter_bond` :651, `claim_dispute_bond` :677; `pay_resolver` :1004-1043; `set_resolver_reward_bps` :875; `DEFAULT_RESOLVER_REWARD_BPS` :25 | ResolvePanel :760-814 | — | — |
| N-24 | Resolution config: windows, bond, min voters, multiplier, quorum | `set_resolution_config` :826. Defaults types.rs:114-131: vote and dispute windows 2,880 ticks, disputed timeout 100,800, bond 10 NEAR, 3 voters, ×3, quorum 3. Testnet values per `docs/near/README-near.md`: 15 min, 1 h, 24 h, 0.1 NEAR | `hooks/useMarketGovernanceConfig`, `useWinnerClaimPriority` | — | — |
| N-25 | AI resolver: an LLM in a TEE (NEAR AI Cloud, `z-ai/glm-5.3-flash`); the signed receipt backs a bonded vote | — (votes through `vote_outcome`) | receipt links | `near-ai-resolver.ts`, `ai-resolver-core.ts`. EIP-191 secp256k1 signature over `model:sha256(req):sha256(resp)`; the hardware attestation quote is **not** verified locally. Confidence ≥ 0.8; receipts are files; evidence `URL#sha256` ≤ 300 B | — |
| N-26 | AI early closer (confidence ≥ 0.9, every 60 min, ≤ 3 per pass, ≥ 75 ticks left) | `close_trading` | — | `ai-resolver-core.ts` early-close loop; `/receipts/early` | — |

### 1.4 Turbo rounds

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-27 | Pari-mutuel UP/DOWN rounds. 10 symbols defined (`MAX_SYMBOL` turbo.rs:32); BTC, ETH and SOL live by default; rolling 5-minute rounds | turbo.rs constants :8-30 (duration 15–900 ticks, fee 50 bps, cutoff = last fifth); `TurboMarket` :35-59; `betting_deadline` :93; `close_turbo_round` :302 (a tie goes DOWN; no winning stake → CANCELLED) | `pages/Turbo.tsx`, `pages/TurboDetail.tsx`, `TurboRollingView`, `DashboardHero` | `near-turbo-oracle.ts` | — |
| N-28 | Private turbo bet (**NEAR token only**, turbo.rs:327) | `act_turbo_buy` :326 | `TurboMarketPanel` `handleBet` :942 | relayer | 1 → 4 |
| N-29 | Turbo claim (stake × pool / winning) and refund | `act_turbo_claim` :358 | TurboMarketPanel `handleClaim` :838; ClaimWinningsModal | relayer | 4 → 1 |
| N-30 | Oracle and keeper: Pyth baseline ≤ 60 s old; permissionless settle inside the close window; prune; emergency cancel | turbo_oracle.rs `set_turbo_oracle` :134 (window 10–300 s), `set_turbo_feed` :144, `open_turbo_round` :155, `settle_turbo_round` :195, `on_turbo_close` :215; turbo.rs `create_turbo_market` :132, `resolve_turbo_market` :148, `prune_turbo` :170, `emergency_cancel_turbo` :194 | — | `near-turbo-oracle.ts`: tick loop 5 s, rolling chain (the next baseline is the previous close), prune every 5 min, stale sweep every 2 min. **Operator-priced by default**; `TURBO_PRICES=contract` is opt-in | — |
| N-31 | Price stream and round chain | — | SSE `/stream` (TurboMarketPanel :501); `/chain/symbol` (Dashboard :108, TurboDetail :126, TurboRollingView :86); `/chain` (landing/data.ts :116); `/health` (`useTurboPriceSource`) | oracle `:4090` | — |
| N-32 | Turbo verify page and audit log | — | `pages/VerifyTurbo.tsx`: audit `/rest/v1/turbo_oracle_audit` :81; Pyth Hermes `/v2/updates/price/<ts>` :41-51; API key in localStorage :60-74 | `turbo-audit.jsonl` (`chain` hard-coded to `near-testnet`), optional Supabase mirror | — |

### 1.5 Parlays

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-33 | Parlay slip and quote: 2–4 legs, leg odds ≤ 100×, combined odds ≤ 1000× | parlay.rs `MIN_LEGS`/`MAX_LEGS` :32-33; `leg_odds_bps` :190; `combine_odds` :198; `price_legs` :435; `quote_parlay` :329 | `ParlaySlip` (mounted when `FEATURES.parlays`, App.tsx:186); `ParlayConfirmModal` `quoteParlay` :95; `lib/parlay-store.ts`, `lib/parlay-helpers.ts` | — | — |
| N-34 | Private parlay buy. The pool must cover ≥ 110 % of exposure; payout ≤ depth × leg cap | `act_parlay_buy` :516-562; `SAFETY_BPS` 11,000; `leg_depth` :69 | `ParlayConfirmModal` `placeParlay` :141 | relayer | 1 → 5 |
| N-35 | Parlay settle and claim (2 % fee on wins) | `settle_parlay` :228; `settle_legs` :471; `act_parlay_claim` :565-599 | `ParlayClaimModal` `claimParlay` :95 | relayer | 5 → 1 |
| N-36 | House pool: fund, withdraw, config | `fund_parlay_pool` :241; `withdraw_parlay_pool` :249; `set_parlay_config` :264; `ParlayGlobals` :97-107 | `ParlayPoolAdmin` (`near-wallet.callContract` :63-70) | — | — |
| N-37 | Leg approval and per-leg payout cap (default 1 % of depth). This is the K-1 fix | `set_parlay_leg` :358, `set_parlay_leg_cap` :369, `is_parlay_leg` :375 | No UI; `MarketCard` shows approval | operator script `parlay-legs` | — |
| N-38 | MyParlays page (nav entry is `adminOnly`, reachable from MyBets :668) | `get_parlays` :301 | `pages/MyParlays.tsx`; syncs every 30 s | — | — |

### 1.6 Governance and operator

| N | Feature | Contract | UI | Services |
|---|---|---|---|---|
| N-39 | Owner two-step; oracle operator; trading closer; committee membership | governance.rs `propose_owner` :57, `accept_owner` :71, `set_oracle_operator` :80, `set_trading_closer` :88, `set_committee` :103 (`MAX_COMMITTEE` 15) | — | `near/scripts` |
| N-40 | Upgrade with migrate in the same receipt | governance.rs `upgrade` :113, `migrate` :129 | — | `near/scripts` deploy/upgrade |
| N-41 | Governance values (keys: 1 protocol fee, 2 creator fee, 3 LP fee, 4 min trade, 5 min liquidity, 6 pause); token accounts | markets.rs `set_governance_value` :791; parlay.rs `set_token_account` :381 | — | — |
| N-42 | Governance page: read-only resolution stages | `get_governance` governance.rs:135; views markets.rs:906-941 | `pages/Governance.tsx` → `NearGovernance` (:684-693). Proposals, delegation, resolver staking and reward claims are **Aleo-only and hidden** (`FEATURES.proposals=false`). `useGovernance` still polls every 60 s (Governance.tsx:93) | — |
| N-43 | Operator scripts: quick-market (create/open/resolve), seed-markets, parlay-legs, early-close, withdraw-lp, testnet smokes | — | — | `backend/scripts/*` |

The **admin panel** that the brief mentions is dead code. `components/AdminPanel.tsx` (Aleo treasury multisig) is
imported only by the unimported barrel `components/index.ts`. On NEAR, operators use scripts and `ParlayPoolAdmin`.

### 1.7 Private account, relayer and cross-chain

| N | Feature | Contract | UI | Services | Private |
|---|---|---|---|---|---|
| N-44 | Unlock a private balance. Note keys come from a signed message or a localStorage seed; backup, restore and "switch to wallet key" | — | `lib/near/notes/keys.ts` (`KEY_MESSAGE` :23); `PrivateBalancePanel` :107, :119, :154, :178 | — | — |
| N-45 | Deposit (NEAR or USDC); auto top-up rounded up to whole tokens before a trade | `deposit_near` lib.rs:183; `ft_on_transfer` :196; `MIN_DEPOSIT` :50 | `near/private.ts` `deposit` :277; `executor.ts` `topUp` :72; PrivateBalancePanel :192, :204 | — | mints 1 |
| N-46 | Withdraw to **any** recipient; a bounced transfer is re-minted | `act_withdraw` :442-465 (`out_amount 0` = merge); `on_withdraw` :268 | `near/private.ts` `withdraw` :335 | relayer | 1 → out |
| N-47 | Note merge when there are more than 2 notes | (withdraw 0) | `near/private.ts` `mergeAction` :230 | relayer | 1 → 1 |
| N-48 | Relayer: guards, rate limits (30 per minute, 120 global), queue of 20, fee must be 0 | `transact` lib.rs:225 | `near/relayer.ts` | `near-relayer.ts`, `relay-guards.ts` (`:107` fee 0) | — |
| N-49 | Gasless deposits through NEP-366 delegate actions (`RELAYER_META=1`) | — | `near/private.ts` → `relayMeta` | `meta-tx.ts` | — |
| N-50 | Cross-chain USDC through NEAR Intents 1Click (**mainnet only**) | — | `CrossChainUsdc` (`bringIn` :171, `takeOut` :186) | `oneclick.ts` `/oneclick/*` | — |
| N-51 | Portfolio (MyBets): stats, P&L chart, filters, claims. `/history` redirects here | (views) | `pages/MyBets.tsx` (:55-62, :797, :1386, :1397); `lib/store.ts` `useBetsStore` | — | — |
| N-52 | Market and transaction routes via FastNEAR tx-hash lookup | — | `near/market-tx.ts` (`useMarketTx`, `useMarketPath`) | AI resolver `/market-tx` | — |

### 1.8 Site

| N | Feature | Where |
|---|---|---|
| N-53 | Landing: orrery, live markets, turbo board, protocol facts | `pages/Landing.tsx`, `components/landing/*`. Data: `landing/data.ts` (`useProtocolFacts` reads `get_tree_info` and the config) |
| N-54 | Docs, FAQ, How it works, Brand kit, Bug bounty, legal pages | `pages/Docs.tsx` (1,619 lines; NEAR-specific sections :186-232); `FAQ`, `HowItWorks`, `BrandKit`, `BugBounty`; `TermsOfService` (13 sections), `PrivacyPolicy` (11), `RiskDisclosure` (with 2a Turbo, 2b Parlay), `CookiesPolicy` |

**Count: 54 features.** Of these, 33 are on-chain or private and 21 are UI or service only.

### 1.9 Aleo-only or dead code (do not port)

**Frontend**
- Hidden governance: `CreateProposalModal`, `DelegateModal`, `EscalationPanel`, `ResolverPanel`, `RewardClaimPanel`, `ProposalCard/List`, `VotePanel`, `ActorDetailDrawer`, `GovernanceHeader/Stats`; `lib/governance-*.ts`; `hooks/useGovernance.ts`.
- Aleo record and scanner code: `lib/record-scanner.ts`, `lib/question-mapping.ts`.
- `lib/wallet.ts`: the Aleo adapters are dead, except `fetchPublicBalance` and `resolveTransactionCallerAddress`.
- `hooks/useAleoProver.ts`, `useSDKTransaction.ts`, `workers/aleo-sdk.worker.ts`, `workers/aleo-prover.ts`, `pages/APIDocs.tsx`, `lib/empty-module.js`.
- Barrel-only components: `AdminPanel`, `BettingModal`, `BuySharesModal`, `SellSharesModal`, `CreateMarketModal`, `DisputePanel`, `Header`, `Hero`, `HowItWorks` (component), `MarketsSection`, `PrivacyNotice`.
- Components with no importer: `CryptoTickerStrip`, `NearPortNotice`, `TradingPanel`, `TrendingMarkets`, `WalletCompatibilityLab`.
- Aleo-only paths inside live files:
  - MyBets "Import bet" (needs an `at1…` id, :572-579).
  - ClaimWinningsModal "paste a record" (:760-767).
  - MarketDetail created-timestamp fetch (`/find/blockHash`, :418-445, 404 under the shim).
  - Unused exports in `parlay-helpers.ts` and `private-stablecoin.ts`.

**Backend:** `pyth-oracle.ts`, `chainlink-proxy.ts`, `config.ts`, `indexer.ts`, `index-markets.ts`,
`dispute-indexer.ts`, `governance-indexer.ts`, `governance-config.ts`.

---

## 2. Solana mapping

### 2.1 Where the features live

**Recommended: a new program `veiled_venue`, called by `veiled::transact` over CPI.**

```
user ─signMessage─▶ browser (keys, scan, plan, prove)
                         │ proof + args
                         ▼
relayer ──tx──▶ veiled::transact ── verify proof · nullify · derive kinds ─┐
                     │  ACTION 1-4  ─CPI─▶ pm-AMM (existing)              │ insert (change, minted)
                     │  ACTION 5-15 ─CPI─▶ veiled_venue::execute ◀─ Authority PDA signs
                     ▼
               pool_usdc ⇄ venue vault (USDC deltas measured by veiled)
public wallet-signed ixs ─▶ veiled_venue (vote, dispute, close, settle, keeper, admin)
```

**Why a separate program and not modules inside `veiled`**
- **File ownership.** W2 makes one additive change to `veiled`. W3 and W4 work in a separate crate, with no shared files apart from a frozen ABI (§5).
- **Review scope.** The 2 Dec review (`reviews/program-review-2026-12-02.md`) covered `veiled`. Its fixes stay intact, and the new code can be reviewed on its own.
- **Containment.** A venue bug cannot mint USDC notes, because of invariant V3 below. The worst case is the venue vault.
- **Symmetry.** pm-AMM is already an external program behind the same `transact`.

**Costs**
- One more devnet deploy: programdata ≈ (128 + size) × 2,575 lamports. A 350–550 KB build costs about 0.9–1.4 SOL, and a buffer of the same size is needed temporarily (**EST**; rent rate verified in `research/03` §3.6).
- About 1–5k CU of CPI overhead per action (**EST**).
- Venue return data is trusted for non-USDC amounts.

**Fallback.** Compile the same modules into `veiled`, behind `solana program extend`. Rent is similar, nothing is
CPI'd, and one crate is shared by every agent. Use it only if a second deploy is impossible (risk R-3).

**Program layout** (proposal):
- `solana/programs/veiled_venue/src/{lib.rs, state.rs, errors.rs, events.rs, math.rs}`
- `markets/*`: create, trade, LP, cancel/refund
- `resolution/*`: close, vote, dispute, committee, advance, claims
- `parlay/*`
- `turbo/*`, including `pyth.rs`
- `admin/*`

`lib.rs` and `state.rs` are frozen by W0 on day 1.

### 2.2 Note kinds and action codes on `spend_v2` (no circuit change)

**Today**
- Kinds: 1 USDC (asset 1, sub 0) and 2 pm-AMM shares (asset = pm-AMM `market_id`, sub 1 YES / 2 NO) (`constants.rs:34-44`).
- Actions: 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW.
- `precheck` rejects anything else (`transact.rs:208-221`).
- The program derives the spent `(kind, asset, sub)` from the action and the `MarketRecord` (`:243-286`).
- It computes the minted commitment from `(out_kind, out_asset, out_sub, minted, mint_owner_blind)` (`:433`).
- The circuit binds `kind`, `asset` and `sub` of the spent notes and the change. The minted note's owner blind is a public input, and minted notes stay origin-bound (B1) whatever their kind.

**Proposed kinds** (frozen by W0; mirrored in `packages/sdk/src/constants.ts` `KIND`):

| Kind | Meaning | asset | sub | amount |
|---|---|---|---|---|
| 1 | USDC (exists) | 1 | 0 | micro-USDC |
| 2 | pm-AMM shares (exists) | pm-AMM `market_id` | 1 YES / 2 NO | shares |
| 3 | Venue LP | venue market id | 0 | LP units |
| 4 | Turbo stake | round id | 1 UP / 2 DOWN | net stake |
| 5 | Parlay ticket | ticket id | 0 | potential payout (as on NEAR) |
| 6 | Venue outcome shares | venue market id | outcome 1..4 | shares |

**Venue ids are deterministic before proving.** The memo, which carries `asset`, is encrypted and bound into
extDataHash before the proof. The scanner rebuilds commitments from it (`wallet.ts:81`), so a counter-assigned id
would break note discovery:
- market id = low 63 bits of `sha256(metadata)`;
- round id = `sha256(symbol ‖ open_ts)`;
- ticket id = `sha256(legs ‖ nf1)`.

The PDA seeds use these ids, so `init` fails on a collision.

**Proposed actions** (`TransactArgs.action` is a `u8`; ext v2 layout unchanged):

| Code | Name | Spends | Mints | `ext.market` (32 B) | `ext.side` | `ext.min_output` |
|---|---|---|---|---|---|---|
| 5 | MKT_BUY | 1 | 6 | Market PDA | outcome 1..4 | min shares |
| 6 | MKT_SELL | 6 | 1 | Market PDA | outcome | min USDC |
| 7 | MKT_REDEEM | 6 (winner) | 1 | Market PDA | outcome | 0 |
| 8 | MKT_REFUND | 6 | 1 | Market PDA | outcome | 0 |
| 9 | LP_ADD | 1 | 3 | Market PDA | 0 | min LP |
| 10 | LP_WITHDRAW | 3 | 1 | Market PDA | LP class (0 regular, 1 founder) | min USDC |
| 11 | MKT_CREATE | 1 | 3 | new Market PDA (binds the metadata hash) | n outcomes | min LP |
| 12 | TURBO_BET | 1 | 4 | Round PDA | 1 UP / 2 DOWN | 0 |
| 13 | TURBO_CLAIM | 4 | 1 | Round PDA | side | 0 |
| 14 | PARLAY_BUY | 1 | 5 | Ticket PDA = f(legs, nf1), which binds the legs | n legs | min payout |
| 15 | PARLAY_CLAIM | 5 | 1 | Ticket PDA | 0 | 0 |

**Shared rules**
- Like BUY: `reveal_origin = 0`, `recipient = default`, no screening instruction.
- The relayer fee is always USDC to Treasury (F-01 rule unchanged), taken from the spent USDC or from the proceeds, as SELL does today.
- The memo format (79 B plaintext: version, kind, asset u64, sub, amount u64, blinding) carries any kind. The NEAR memo's buy cost field `c` is gone; P&L comes from the client's own history.

**Invariants W2 must enforce in `veiled`** (each with a LiteSVM negative test):
- **V1.** Spent `(kind, asset, sub)` comes from the action plus the venue account passed, whose owner must be the venue program. It never comes from args.
- **V2.** `out_kind` comes from the action; `out_asset` is the id stored in the venue account. Venue return data supplies only `minted`.
- **V3.** A kind-1 note is minted only for the measured increase of `pool_usdc` minus the fee.
- **V4.** Actions that spend USDC decrease `pool_usdc` by exactly `out_amount − fee`, paid to the venue vault. All other actions leave it unchanged before the venue pays.
- **V5.** The CPI target is the constant `VENUE_PROGRAM_ID` (no Config migration).
- **V6.** `get_return_data()` must come from `VENUE_PROGRAM_ID`.
- **V7.** The venue checks that the Authority PDA signed. Venue state-changing instructions that move note value cannot be called directly.

**Changes outside the program**
- **SDK:**
  - `ACTION` and `KIND` constants (`constants.ts:31`).
  - `planTransact` action whitelist and amount rules (`wallet.ts:362-404`).
  - `encodeExt` needs no change: `market` is required for any non-WITHDRAW action (`ext.ts:46-49`).
  - Wire type `ActionName` (`api/types.ts`).
- **API:**
  - `/v1/quote` action set (`app.ts:61`).
  - Relayer shape checks (`relayer.ts:337-349`).
  - Market checks (`:388-413`).
  - Compute-unit table (`sender.ts:149-153`).
  - Indexer `mintedAmount` handling for actions 1–3 (`indexer/parse.ts`).

### 2.3 Venue accounts (proposal; sizes **EST**; devnet rent = (128 + bytes) × 2,575 lamports)

| Account | Seeds | Holds | Size | Rent (devnet) | Paid by |
|---|---|---|---|---|---|
| VenueConfig | `["venue"]` | admin (two-step), fees (≤ 1,000 bps total), min trade/liquidity, resolution params (seconds), `max_buy_bps`, pause flags, oracle operator, trading closer, resolver reward bps, timelocked pending change | ~400 B | 0.0014 SOL | admin |
| Committee | `["committee"]` | ≤ 15 members, quorum | ~520 B | 0.0017 | admin |
| Vault | `["vault"]` (SPL USDC, owner = venue PDA) | all venue USDC. Ledgers live in the accounts; solvency invariant: Σ market collateral + bonds + fee pots + turbo pools + parlay pool = vault balance | 165 B | 0.0008 | admin |
| Market | `["market", id]` | creator-less (D-4), n, reserves[4], LP supply, `outcome_collateral[4]` (T-1), fee pots, status, timestamps, winner, tally summary, dispute, `metadata_hash`, parlay-leg flag and cap, `snap_reserves` plus `snap_slot` (K-1) | ~520 B | 0.0017 | relayer (fee floor) |
| Vote | `["vote", market, voter]` | outcome, bond, evidence ≤ 300 B, reward accrued | ~380 B | 0.0013 | voter |
| CommitteeVote | `["cvote", market, member]` | outcome | ~80 B | 0.0005 | member |
| TurboFeed | `["feed", symbol]` | Pyth `PriceUpdateV2` account and feed id | ~110 B | 0.0006 | admin |
| TurboRound | `["round", id]` | symbol, baseline (price, expo, publish_time), close_ts, betting deadline, pools UP/DOWN, status, close price | ~200 B | 0.0008 | keeper (closed after claims) |
| ParlayGlobals | `["parlay"]` | pool, exposure, min stake, max payout, fee, max combined odds | ~120 B | 0.0006 | admin |
| Ticket | `["ticket", id]` | legs [(market, outcome, odds_bps)] × ≤ 4, stake, payout, status | ~180 B | 0.0008 | relayer (fee floor; closed on claim) |

Metadata stays off chain, unlike NEAR's 2,048 B. Only `metadata_hash` is stored, because a 2 KB body does not fit a
1,232 B transaction. The body goes to `POST /v1/venue/metadata`, and the relayer refuses `MKT_CREATE` with an unknown
hash. With `MARKET_STANDARDS=enforce` the API stores a body only once it passes the market standards, and the relayer
refuses a create whose body did not pass ([MARKET-STANDARDS.md](MARKET-STANDARDS.md)). A `MarketMeta` PDA written in
chunks is an optional later step (~0.006 SOL).

Time is unix seconds on chain. The `lib/solana/aleo-rest.ts` shim exposes `height = floor(unix / 4)`, so the NEAR
pages keep their tick arithmetic unchanged.

### 2.4 Compute and transaction size

**Measured baselines**

| | CU | Size |
|---|---|---|
| Devnet BUY | 679,988 | 931 B |
| Devnet SELL | 633,091 | 931 B |
| Devnet WITHDRAW | 200,864 | 1,112 B |
| Devnet deposit | 47,399 | 877 B |
| LiteSVM BUY, worst case | 858,447 (budget 1.2M) | — |
| LiteSVM BUY/SELL/REDEEM, v0 with protocol and market ALTs | — | 954 B |
| LiteSVM WITHDRAW, input tree ≠ active | — | 1,101 B |
| Groth16 verify | 113–115k | — |
| Proof decompression | ~16.3k | — |
| Insert pair | ~44k | — |
| `veiled`'s share of a pm-AMM BUY (spike) | 157–167k | — |

Sources: `docs/solana/DEVNET.md:164-169`; `solana/README.md:110-153`; `spikes/*`. A legacy transaction does not fit
(asserted in `solana/tests/tests/perf.rs`). The relayer sender is v0-only and refuses anything over 1,232 B
(`sender.ts:100,109`).

**Venue actions (EST, to be asserted in `perf.rs`)**

| Action | Extra accounts | CU | Size (v0 + ALTs) | Notes |
|---|---|---|---|---|
| MKT_BUY | venue program, VenueConfig, Vault, Market (+ event authority) | 190–240k | 930–970 B | closed-form FPMM, n ≤ 4 |
| MKT_SELL | same | 220–400k | 930–970 B | `sell_max_tokens` bisection (math.rs:61) on u128; the largest unknown |
| MKT_REDEEM / REFUND | same | 180–230k | 930–960 B | `advance()` on first use |
| LP_ADD / LP_WITHDRAW | same | 190–260k | 930–970 B | |
| MKT_CREATE | + new Market PDA as a static key (32 B), args +~60 B | 200–260k | 1,000–1,040 B | relayer pays Market rent |
| TURBO_BET / CLAIM | Round PDA | 180–230k | 930–960 B | |
| PARLAY_BUY | + Ticket PDA static (32 B), ≤ 4 leg markets via ALT (1 B each), legs args ~40 B | 220–300k | 1,020–1,060 B | tightest new action, still ≥ 170 B headroom |
| PARLAY_CLAIM | Ticket + ≤ 4 leg markets | 190–250k | 960–1,000 B | |
| Public: vote, dispute, close, settle, open/settle round | wallet or keeper signer | 10–60k | < 700 B | settle_round parses `PriceUpdateV2` by hand (~5–15k) |

**ALTs.** The relayer's combined ALT holds the global keys plus about 30 pm-AMM markets × 8 keys (`relayer/alt.ts`).
Venue markets need one key each, so W6 adds a separate venue ALT: 2 tables cost about 33 B more, already included
above.

**Fallback.** v1 transactions (4,096 B) have been active on devnet since slot 492,480,000 (`research/03` §3.4), but
the sender has no v1 path; adding one is W6 work.

### 2.5 Per-feature mapping

Column **Home**:
- **V**: `veiled` change (W2).
- **VV**: `veiled_venue` (W3/W4).
- **P**: existing pm-AMM path.
- **S**: services (W6).
- **W**: web/app only.
- **CUT**: no Solana equivalent.

Column **Stage** refers to §5.

| N | Home | Solana design | Kinds / action | Stage |
|---|---|---|---|---|
| N-01 | S + W | `/v1/venue/markets` (indexer over venue events plus `getProgramAccounts`) merged with `/v1/markets` (pm-AMM) in `market-store`, with a venue badge. Pending-market banner: relayer status by `relayId` | — | 0 (pm-AMM), 2 (venue) |
| N-02 | S + W | pm-AMM: `/v1/markets/:m` (history, swaps) as in web. Venue: `/v1/venue/markets/:id` with price snapshots from `MarketTraded` events | — | 0 / 2 |
| N-03 | VV | Port math.rs (pure u128; only `near_sdk::require` to replace) to `veiled_venue/src/math.rs`. TS twin = port of `sdk/src/contract-math.ts` into `packages/sdk/src/venue/math.ts`. **Shared JSON test vectors** checked by both. USDC only: the NEAR token is dropped | — | 1 |
| N-04 | V + VV | MKT_BUY. Fees as NEAR defaults (50/50/100 bps), except the creator share, which goes to the creator's founder LP (D-4). Port `max_buy_bps` (F-05) | 1 → 6, action 5 | 1 |
| N-05 | V + VV | MKT_SELL with `min_output`. The "sell burns slippage" fix (S-9) is kept | 6 → 1, action 6 | 1 |
| N-06 | V + VV | MKT_REDEEM; `advance()` runs inside execute (settle on use, as NEAR :310-355); permissionless `settle_market` also | 6 → 1, action 7 | 1 |
| N-07 | V + VV | MKT_REFUND by `outcome_collateral` (T-1 fix from day one) | 6 → 1, action 8 | 1 |
| N-08 | V + VV | LP_ADD | 1 → 3, action 9 | 2 |
| N-09 | V + VV | LP_WITHDRAW after resolution, or refund after cancel. The NEAR `withdraw-lp` operator script (direct owner transact, secrets file R-12) is **dropped**; operators use the app | 3 → 1, action 10 | 2 |
| N-10 | VV | Protocol fee pot → `withdraw_fees` sends to **veiled Treasury USDC only** (F-01 property). Creator fee → the creator's founder LP (D-4). `CreatorFeesPanel` becomes "LP fees earned" (read-only) | — | 2 |
| N-11 | V + VV + S | Two steps: (1) screened deposit (exists, F3); (2) private MKT_CREATE. The relayer pays Market rent (≈ 0.0017 SOL), recovered by the fee floor. Metadata body via `/v1/venue/metadata`. **Fallback** if time is short: public `create_market` signed by the creator wallet, with the creator LP position held by the wallet; drops LP privacy, as NEAR's creator tx was public anyway | 1 → 3, action 11 | 2 |
| N-12 | W + S | `lib/create/templates.ts` kept; `source-catalog.ts` copied into services | — | 2 |
| N-13 | S | Copy `market-ai.ts`, `market-ai-http.ts`, `anthropic-model.ts`, `rate-limit.ts` into `services/resolver/` (new dir) and expose `POST /draft`. Swap NEAR-specific validation: ticks → seconds, NEAR metadata size → hash | — | 3 |
| N-14 | S | `POST /review`, same gate (4 scores ≥ 7) | — | 3 |
| N-15 | S | `GET /check-source`, copy of `source-check.ts` + `source-reader.ts` | — | 3 |
| N-16 | VV + S | `metadata_hash` on chain, body in the API DB. Thumbnails: keyword mapping kept; remote metadata images are dropped (R-13). Supabase and IPFS are off | — | 2 |
| N-17 | VV | `cancel_market`, only while untraded. With private creation, the creator is identified by an LP note: an LP_WITHDRAW before any trade does the same thing, so this public instruction is dropped | — | 2 |
| N-18 | VV | `close_market` (anyone, after `close_ts`); `close_trading` and `set_early_close` (trading closer = a key in VenueConfig) | — | 2 |
| N-19 | VV | `vote_outcome(outcome, evidence)` signed by a wallet, with the bond in USDC from the voter's ATA into the Vault. Vote PDA. Quorum and window reopen as NEAR :538 | — | 2 |
| N-20 | VV | `dispute_resolution(outcome)`, bond ≥ multiplier × total bonded; `confirm_resolution` | — | 2 |
| N-21 | VV | `initiate_escalation`, `committee_vote_resolve` (CommitteeVote PDA), `finalize_committee_vote`, `admin_resolve`. **New UI** is needed: NEAR had none (§1.3). On devnet the members are operator keys, which must be disclosed (K-2) | — | 3 |
| N-22 | VV + S | `advance()` port with a TS twin in the SDK for views (shared vectors). Optional keeper crank `settle_market` | — | 1 |
| N-23 | VV | `claim_voter_bond` / `claim_dispute_bond`. The resolver reward is **set aside on the Market** and pulled at claim time (NEAR pushes it, :1004-1043), which keeps REDEEM's account list small; since the economics stage every winning bond's claim takes its share by bond (NEAR paid one resolver) | — | 2 |
| N-24 | VV | Resolution params in VenueConfig behind a timelock (pattern from `veiled` `propose_config`/`apply_config`, devnet 600 s) | — | 1 |
| N-25 | S | AI resolver ported to `services/resolver/`. LLM via NEAR AI Cloud (plain HTTPS; still usable) or Anthropic. A Solana keypair casts a bonded `vote_outcome` with evidence `URL#sha256`; receipts served at `/v1/venue/receipts/:id`. **The TEE part does not carry over on chain**: Solana does not verify the TEE attestation (NEAR did not verify it locally either). An optional stretch is checking the EIP-191 signature on chain with the secp256k1 precompile; it proves only "this key signed", not TEE hardware. For pm-AMM curated markets it stays as PRD F10: AI proposes, admin resolves | — | 3 |
| N-26 | S | Early closer ported; it calls `close_trading` as the trading-closer key | — | 3 |
| N-27 | VV | `turbo/*`: rounds in USDC (the NEAR token is dropped). Same constants in seconds (60 s–1 h, 5-minute default, fee 50 bps, cutoff = last fifth, a tie goes DOWN) | — | 3 |
| N-28 | V + VV | TURBO_BET, with the `betting_deadline` checked against `Clock` | 1 → 4, action 12 | 3 |
| N-29 | V + VV | TURBO_CLAIM: stake × pool / winning; a refund when cancelled | 4 → 1, action 13 | 3 |
| N-30 | VV + S | `open_round` reads the baseline from the `PriceUpdateV2` account (publish_time ≤ 60 s old). `settle_round` is permissionless, with publish_time in [close_ts, close_ts + window]. Also `prune`/close and `emergency_cancel` (admin, refunds open). Keeper = port of `near-turbo-oracle.ts` rolling chain → `services/keeper/` (§2.6) | — | 3 |
| N-31 | S | Keeper serves `/stream` (SSE) and `/chain/symbol` from the same Pyth source (Hermes needs an API key; CoinGecko as display fallback, labelled) | — | 3 |
| N-32 | VV + W | The audit log moves on chain: `RoundOpened`/`RoundSettled` events carry the Pyth account, price, expo and publish_time. VerifyTurbo reads them from the indexer `/v1/venue/rounds/:id`; the Hermes cross-check stays optional. Closes R-11 | — | 3 |
| N-33 | VV + S + W | `quote_parlay` as an SDK function over the indexed Market accounts. On-chain pricing uses `snap_reserves` (state at the start of the slot), so a same-slot leg trade cannot move the odds (K-1) | — | 3 |
| N-34 | V + VV | PARLAY_BUY: pool ≥ 110 % of exposure, payout ≤ depth × leg cap, approved legs only | 1 → 5, action 14 | 3 |
| N-35 | V + VV | PARLAY_CLAIM settles the legs (reads ≤ 4 Market accounts) and pays from the parlay pool; 2 % fee on wins | 5 → 1, action 15 | 3 |
| N-36 | VV | `fund_parlay_pool` / `withdraw_parlay_pool` signed by the admin wallet; ParlayPoolAdmin re-pointed | — | 3 |
| N-37 | VV | `set_parlay_leg(market, approved, cap_bps)` admin-only; UI toggle added to the admin view | — | 3 |
| N-38 | W | MyParlays from kind-5 notes plus Ticket accounts | — | 3 |
| N-39 | VV | Venue admin two-step (copy of `veiled` `propose_admin`/`accept_admin`); oracle operator; trading closer; `set_committee` | — | 1 |
| N-40 | — | BPF upgradeable loader; Squads on mainnet (ARCHITECTURE §10). Anchor account versioning or `realloc` replaces NEAR's in-place migrate | — | — |
| N-41 | VV | `update_config` with bounds (total fee ≤ 1,000 bps) behind the timelock. Pause stops BUY, CREATE, LP_ADD, TURBO_BET and PARLAY_BUY; **never exits** (D-8). Token accounts → USDC only | — | 1 |
| N-42 | W | `NearGovernance` → `VenueGovernance` (read-only stages and committee actions). Aleo proposals and staking stay out | — | 3 |
| N-43 | S | `scripts/devnet/venue-*.mts` (bootstrap venue, seed markets, approve legs, open turbo feeds, smoke) | — | 1–3 |
| N-44 | W | **Replace** with web's keys: `signMessage` twice and determinism check (`web/src/private/vault.tsx:81-104`), keys never persisted (`keys.ts:68`). Backup/restore of a localStorage seed is dropped (T-5); the viewing-key export (A5) replaces it | — | 0 |
| N-45 | W | web `FundsDialogs` deposit: screened, wallet funds check, simulation, devnet faucet button. Auto top-up dropped (D-6). Tokens: USDC (mUSDC) only | mints 1 | 0 |
| N-46 | (exists) | WITHDRAW to the **origin wallet only**, screened (B1, A3). This is a deliberate change from NEAR's any-recipient withdraw | 1 → out, action 4 | 0 |
| N-47 | SDK | No merge action. SDK `selectInputs` splits an order into up to 4 parts (`wallet.ts:185`, MAX_PARTS 4), and the UI shows "Private action i of n". Optional later: a MERGE action (out = fee) | — | — |
| N-48 | (exists) + S | Solana relayer: off-chain proof verification, simulation, fee ≥ quote on **every** action (T-4). New actions are added to its tables | — | 1 |
| N-49 | CUT (optional) | NEP-366 has no Solana equivalent. Closest: the relayer co-signs a deposit as fee payer, so the user needs no SOL. The user still signs the token transfer. It is a SOL-drain vector, so it needs caps and screening. Not planned | — | — |
| N-50 | CUT (devnet) | mUSDC is a pm-AMM devnet mint, not Circle USDC, so no bridge applies. Mainnet roadmap: 1Click (supports Solana) or CCTP. NEAR's version was mainnet-only too | — | — |
| N-51 | W | MyBets reads the vault snapshot (kinds 1–6). Claims → REDEEM / MKT_REDEEM / TURBO_CLAIM / PARLAY_CLAIM. Per-note receipt and viewing-key export from web Portfolio (A5) | — | 0 (kinds 1–2), 2–3 |
| N-52 | CUT | FastNEAR tx-hash routes → route by market id or address; explorer links → Solana Explorer `?cluster=devnet` | — | 0 |
| N-53 | W | Landing kept. `useProtocolFacts` → `/v1/config` + `/v1/tree/root`; turbo board → keeper `/chain`; copy NEAR → Solana | — | 0 |
| N-54 | W | Pages kept; content rewritten. Docs sections: contract API → program IDLs, relayer API → `/v1/*`, testnet deployment → DEVNET.md. Legal and FAQ: Meteor → Solana wallets; contract accounts → program ids | — | 0 (copy), 4 (Docs) |

### 2.6 Oracle and keeper (Pyth on devnet)

**Facts**
- Hermes and Benchmarks now return **401 without an API key**.
- The devnet sponsored SOL/USD `PriceUpdateV2` account `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` exists (owner `rec5EKMG…`, feed `ef0d8b6f…`). It updated about 30 s apart when sampled (10:34:32 → 10:35:03 UTC on 2 Dec). It is already read on chain by `scripts/devnet/resolve.mts:55-56`.
- Sponsored BTC/USD and ETH/USD accounts on devnet are **UNVERIFIED**.

**Design**
- `turbo/pyth.rs` parses `PriceUpdateV2` by hand: owner check against the receiver program id, `verification_level == Full`, feed id match, price, conf, expo, publish_time. This avoids adding `pyth-solana-receiver-sdk` to an Anchor 1.2.2 workspace (version conflict risk **UNVERIFIED**).
- The NEAR guards are ported: conf ≤ price/200, |move| ≤ price/2, and `ERR_PRICE_TOO_EARLY`/`LATE` as a publish_time window.
- At a ~30 s update cadence, the close window must be **≥ 60 s** (NEAR allowed 10–300 s).

**Keeper** (`services/keeper/`, port of `near-turbo-oracle.ts`):
- Opens rounds every 5 minutes per symbol. The rolling chain is kept: the next baseline is the previous close.
- Settles each round right after `close_ts + one update`, prunes and closes settled rounds (rent back), and sweeps stale rounds.
- Sends wallet-signed transactions from its own keypair, which needs devnet SOL: about 0.0008 SOL of rent per open round, refunded when the round closes.

**Symbols.** Day 1 of W4 checks the BTC and ETH accounts. If they are missing, devnet turbo runs **SOL only**. The
alternative is that the keeper posts its own updates through the Pyth receiver with a Hermes key (`PYTH_API_KEY` was
an env of the NEAR oracle). That costs SOL per update and adds moving parts.

**Curated pm-AMM markets** keep the current rule (Coinbase candle plus an on-chain Pyth cross-check, `resolve.mts`).

### 2.7 What does not translate

| NEAR feature | Honest Solana answer |
|---|---|
| TEE AI resolver with signed receipts (N-25) | The service is kept, and its LLM can still be NEAR AI Cloud over HTTPS. On chain there is only a bonded vote by a Solana key plus the evidence hash. TEE attestation is not verified on chain (and was not verified on NEAR either). Say so in the UI and on the Trust page |
| NEP-366 gasless deposits (N-49) | Cut. The equivalent is relayer fee-payer sponsorship of deposits; not planned. Deposits stay wallet-signed and need ~0.00001 SOL (web already checks lamports < 10,000) |
| 1Click cross-chain USDC (N-50) | Cut on devnet; roadmap for mainnet |
| In-place upgrade plus migrate (N-40) | Upgradeable loader plus account versioning |
| NEAR token as collateral and turbo currency | USDC only |
| Withdraw to any recipient (N-46) | Origin-only withdraw (B1), by design |
| Note-seed backup/restore (N-44) | Deterministic re-derivation from the wallet signature, plus viewing-key export |
| FastNEAR tx-hash routes (N-52) | Indexer events and explorer links |
| Contract-stored 2 KB metadata (N-16) | Hash on chain, body in the API |

### 2.8 Two venues in one UI

- **Market list.** One list. Each card has a venue badge: "Veiled AMM · 2–4 outcomes" (native) or "pm-AMM · Spark". pm-AMM rows keep the curated/listed/buy-cap markers. Filter `?venue=`.
- **Routes.** `/market/:id` resolves by id format. Venue ids are decimal u64; pm-AMM markets are base58 addresses, as in web `/markets/:address`. Native → the NEAR `MarketDetail` (trade, LP, resolve, creator panels) through the shim. pm-AMM → `PmAmmMarket`, which is web's `MarketDetail` with `TradePanel`, `YourPosition` and Radar link, re-skinned.
- **Portfolio.** It merges kinds 2 and 6 as "positions", with kinds 3 (LP), 4 (turbo) and 5 (parlays) in their own tabs. One private USDC balance (kind 1) funds every venue.
- **Radar** stays pm-AMM-only: those positions are public SPL tokens. A Radar view of a venue market shows only the vault, because every venue position is a note. The Landing pitch can use that: "Veiled AMM: there is nothing to radar."
- **Parlays and turbo** are venue-only. pm-AMM markets cannot be parlay legs: their prices live in another program and are not snapshot-protected.
- **Demo order.** pm-AMM stays the hero for the pm-AMM bounty: Radar → private BUY on pm-AMM. The venue (create, resolve, turbo, parlay) is the "everything else in the same private account" segment.

---

## 3. NEAR audit findings that carry over

Source: `docs/SECURITY-AUDIT-NEAR-2026-11.md`. Solana review: `reviews/program-review-2026-12-02.md` (F-01…F-06).
Prior mapping: `research/03` §6.4.

| ID | NEAR finding (status there) | Solana design |
|---|---|---|
| K-1 | Parlay pool drain through cheap or mispriced legs (`parlay.rs:161-166,378-393,467`). Fixed with leg approval and a 1 % depth cap | Keep approval, the cap and pool ≥ 110 % of exposure. **New**: odds priced from `snap_reserves` (reserves at the first trade of the current slot), so a same-slot (Jito-bundled) leg trade cannot skew odds. `transact` is permissionless (`transact.rs:55`, any relayer signer), so bundling is realistic. Payout ≤ min(leg cap × depth, `max_payout`) |
| K-2 | Cheap resolution capture (`markets.rs:275-333`). Partial: no reward for correct voters or disputers beyond the bond; committee = 5 owner subaccounts | Bond in USDC with a per-market minimum scaled to collateral (e.g. ≥ 1 % of collateral, **proposal**). Losing bonds are slashed to the winning side's voters and disputer. Committee is the final word. **Residual on devnet**: committee keys are operator-held; disclose on Trust. Mainnet: distinct signers or Squads |
| T-1 | Refund by shares instead of collateral (fixed for new markets) | `outcome_collateral[4]` from the start. Property test: Σ refunds = collateral |
| T-2 | Easy cancellation (fixed except dispute timeout → cancel) | A dispute timeout escalates to committee first. Cancel only if the committee has not acted after `disputed_timeout` (documented) |
| T-3 | State growth paid by the contract; zero-input spends; tree limit (partial) | Nullifier PDA rent paid by the relayer and charged through the fee floor (`relayer/fees.ts:34`). Tree rollover (`advance_tree`, keeper `startTreeWatch`). Venue PDAs paid by their creator (voter, keeper, relayer via fee). Round and Ticket accounts are closed after settlement |
| T-4 | Relayer drain: fee 0 except on withdraw (`lib.rs:237`) | Fee ≥ quote ≥ `min_fee` on **every** action, to Treasury, ≤ `max_fee` (F-01). Off-chain proof check and simulation before send (`relayer.ts:467-487`, `sender.ts:114`) |
| T-5 | Note key in plain localStorage (partial) | Keys derived from `signMessage`, held in memory, wiped on lock (`web/src/private/keys.ts:68`). The NEAR seed backup UI is dropped |
| S-1 | Turbo: late bets and operator prices (partial) | Betting deadline enforced with `Clock`; prices read from Pyth accounts on chain, never from the operator |
| S-2 | LP economics: no LP fee on buy, 1/n depth, LP priced by reserve sum, LP locked | Ported as on NEAR, plus the creator fee to the creator's founder LP (D-4). Listed as a known limit; LP math reviewed in W8 |
| S-3 | 32-root window | 2,048-root ring (`ROOT_HISTORY` in the SDK constants); re-prove on `UnknownRoot` (`proveAndSubmit`, 3 attempts) |
| S-4 | Client tree drift | Indexer `/v1/tree`, on-chain `knows_root`, `rebasePlan` |
| S-5 | Zero reserves (fixed) | Port the guards: min liquidity, reserves > 0 after every trade. Fuzz in `math.rs` tests |
| S-6 | Owner powers unbounded (partial: fees ≤ 10 %) | Fee caps in code, config changes behind the timelock, exits never pausable (D-8), venue fees only to Treasury |
| S-7 | Deposit-then-bet timing (`executor.ts:72-80`) | Auto top-up removed (D-6); the UI suggests waiting. Known limit, as in PRD §6 |
| S-8 | Per-action cost | Measured and shown: the web TradePanel fee breakdown (`data/fees.ts:40`) |
| S-9 | Sell burns slippage (fixed) | `min_output` bound in ext; port the fixed `sell_max_tokens` behaviour |
| S-10 | CSP (fixed) | `serve-web.mjs` adds security headers; W1 checks the CSP allows the worker, wasm and RPC origins for `app/` |
| R-1 / R-2 | Duplicate commitments; zero owner blind | CSPRNG blindings (`packages/sdk/test/blinding.test.ts`); nullifier PDAs. W2 checks `mint_owner_blind != 0` for venue actions (**verify**: today only `is_field` is checked, `transact.rs:205`) |
| R-3 | `on_withdraw` re-mint failure | No async callbacks on Solana: a failed transfer reverts the whole transaction |
| R-4 | Fees not refunded on cancel | Decision for W3: refund fee pots pro rata on cancel, or document as NEAR did |
| R-5 | Rounding and ties | A turbo tie goes DOWN (as NEAR). A vote tie → escalate. Rounding always in the pool's favour. Property tests |
| R-6 | Deposits open while paused | `set_deposits_paused` exists (F11) |
| R-7 | Pending expiry | `valid_until` in ext (≤ 3,600 s) |
| R-8 | Documentation | Docs page rewritten (W8) |
| R-9 | Single-party trusted setup | Unchanged: `spend_v2` single-contributor setup, disclosed on Trust. Venue kinds need **no new setup** (D-2) |
| R-10 | Turbo `baseline_block` | Pyth publish_time and `Clock::unix_timestamp` |
| R-11 | Audit log in a local file | On-chain round events (N-32) |
| R-12 | LP note secrets file (operator script) | No secrets files: operators use the app or SDK |
| R-13 | Thumbnails from metadata URLs (IP logging) | Keyword thumbnails only |
| R-14 | BuySharesModal shows a 2 % fee | That modal is dead code; fees come from the quote |
| F-05 (Solana review) | Creator-controlled market moves value; creator fee as a channel | Venue: creator fee to the creator's founder LP (D-4); `max_buy_bps` per market. A creator who also votes is bounded by K-2 bonds and the committee. Documented residual: "B1 holds per note, not economically" |

---

## 4. Frontend port map

### 4.1 Approach

**Step 1 (W1, Stage 0). Verbatim copy.**
- Copy `frontend/` to `app/` in **one commit containing nothing else**. Message: "Copy frontend/ from tag pre-solana-hackathon (pre-hackathon NEAR UI, reused; not hackathon work)".
- Copy `sdk/src/contract-math.ts` and `sdk/src/types.ts` (the `@sdk` alias) into `app/src/vendor/near-sdk/` in the same commit. The baseline is never edited.
- Reviewers then see exactly what changed with `git diff pre-solana-hackathon:frontend HEAD:app`.

**Step 2. Swap the seams, not the pages.** `app/src/lib/near/**` is removed, and `app/src/lib/solana/**` exports the same names:

| NEAR seam | Solana replacement | Built from |
|---|---|---|
| `lib/near/boot.ts` | Buffer global plus installing the shim | `web/src/lib/buffer-global.ts` |
| `lib/near/compat/*` (aliased over `@provablehq/*` in `vite.config.ts`) | Compat wallet on Wallet Standard (`@solana/wallet-adapter-react`, `wallets={[]}`) exposing the same `useWallet`/`useWalletModal` shape | `web/src/wallet/{bridge.tsx, store.ts}`, `WalletPanels` |
| `lib/near/aleo-rest.ts` | Same mapping names served from `/v1/venue/*` (`markets`, `amm_pools`, `market_fees`, `vote_tallies`, `market_dispute_state`, `governance_values`, `turbo_*`, …); `/latest/height` = `floor(unix / 4)` | new (W7) |
| `lib/near/executor.ts` | `executeAleoCall`. Private functions → SDK `planTransact` + `proveAndRelay` with venue actions; public ones (vote, dispute, close, settle, claims, admin) → wallet-signed venue instructions | web `SdkEngine.send` (`sdk-engine.ts:204-311`) |
| `lib/near/records.ts`, `wallet-records.ts` | Notes (kinds 1–6) rendered as the same record shapes | SDK `scanNotes` |
| `lib/near/private.ts`, `notes/*`, `prove.ts`, `prover.worker.ts` | `useVault()` and the engine | `web/src/private/*`, `web/src/workers/prover.worker.ts`, `public/zk/spend_v2*` via `scripts/copy-zk.mjs` |
| `lib/near/{config,chain,rpc,relayer,market-tx,ids,market-time,governance,positions,lp-math,resolve-steps,parlay}.ts` | `lib/solana/*` equivalents over SDK and `/v1/*` | — |
| `lib/near/{near-wallet,oneclick}.ts` | deleted | — |

**Step 3. Carry in `web/` for today's features.**
- pm-AMM venue: `PmAmmMarket` page, `TradePanel`, `charts`, `YourPosition`.
- `FundsDialogs`, including the deposit funds checks, faucet and simulation.
- `ProofProgress` (private-step progress), `Receipt`, `UnlockGate`.
- Pages: Radar (`pages/Radar.tsx` + `components/radar.tsx`), Trust, and Verify (receipt and viewing key).
- `data/*` (http, api-adapter, hooks, fees, pmamm-math, rpc, mock).

These keep their logic and are re-skinned with the app's Tailwind theme. The web tokens
(`ink/ivory/day/lamp/veil/yes/no` in `styles/tokens.css`) are merged into `app/tailwind.config.js`; check name clashes
with `brand/bullish/bearish`.

**Adapter.** Everything goes through `@veiled/sdk` via the web engine's `PrivateEngine` (`web/src/private/engine.ts:120-133`).
W5 and W7 add one method, `venue(action, args, onStep)`, which keeps the same `StepEvent` and `ActionResult`
contracts. All UI progress uses web's `ProofProgress` steps. This also fixes NEAR's gap: parlay, claim, LP and turbo
modals had no step text.

### 4.2 File classes in `app/src` (after the copy)

**Replace (NEAR/Aleo glue)**
- `lib/near/**` (all)
- `lib/wallet.ts` (keep `fetchPublicBalance` re-pointed to the SPL balance)
- `lib/config.ts` (program ids, explorer `getTransactionUrl` → Solana Explorer `?cluster=devnet`)
- `hooks/useAleoTransaction.ts` (poll → signature status)
- `components/WalletBridge.tsx` (no Supabase key derivation)
- `components/PrivateBalancePanel.tsx` → vault + FundsDialogs
- `pages/MyBets.tsx` (Portfolio): redesigned on 3 Dec 2026 at the user's request. One summary strip (value, private cash, claimable) and the tabs Positions, Claimable, History and Privacy over one list read from the notes, each claim in its row; the NEAR stat cards, P&L chart and bet-record tabs are gone, so a claim no longer shows up twice. Moved here from "Adapt in place".
- `components/ParlayPoolAdmin.tsx` (direct NEAR calls)
- `components/governance/NearGovernance.tsx` → VenueGovernance
- `components/landing/data.ts`
- `vite.config.ts` (aliases to `lib/solana/compat`, prover worker, Vite 5 → keep 5 unless web's Vite 6 config is needed)
- `main.tsx`; `public/zk/*` (NEAR `spend.*` → `spend_v2.*`)

**Adapt in place (chain-coupled, through the seams)**
- `lib/aleo-client.ts`, `lib/store.ts`, `lib/market-store.ts`, `lib/turbo-client.ts`, `lib/parlay-store.ts`, `lib/parlay-helpers.ts`, `lib/credits-record.ts`, `lib/private-stablecoin.ts`
- `pages/{Dashboard, MarketDetail, MyParlays, CreateMarket, Turbo, TurboDetail, VerifyTurbo}.tsx`
- `components/{LiquidityPanel, ResolvePanel, CreatorFeesPanel, ClaimWinningsModal, TurboMarketPanel, TurboRollingView, ParlaySlip, ParlayConfirmModal, ParlayClaimModal, DashboardHeader, TokenSelect}`

**Keep (chain-agnostic)**
- Components: `create/*`, `MarketCard`, `MarketRow`, `OutcomeSelector`, `OddsChart`, `ProbabilityDonut`/`Chart`, `CryptoPriceChart`, `DashboardHero`, `MobileNav`, `ErrorBoundary`, `Footer`, `EmptyState`, `AccountAvatar`, `ui/*`, `landing/*` (copy edits).
- Libraries: `lib/{amm, create/*, market-outcomes, market-thumbnails, price-history, account-avatar, turbo-chart, logger, utils, crypto}.ts`.
- Pages: legal pages, FAQ, HowItWorks, BrandKit, BugBounty, Docs (structure only).
- `lib/supabase.ts` and `lib/ipfs.ts` stay but are off (no env).

**Delete in `app/`**: everything in §1.9, plus `components/CrossChainUsdc.tsx` (N-50) and `hooks/useRepairParlayExplorerIds.ts`.

**Hard-coded NEAR strings to change**
- nearblocks links: MarketDetail, TurboMarketPanel, MyBets, TurboDetail, DashboardHeader.
- "NEAR" token text in about 20 files.
- `veiled-oracle.testnet` and `v1.veiled-markets.testnet` in the landing, FAQ, RiskDisclosure, BugBounty, BrandKit and Docs.
- "Meteor Wallet".

The frontend inventory lists every line. Grep `near\|NEAR\|nearblocks\|Meteor\|aleo1\|at1` before each release.

### 4.3 Feature flags

`FEATURES` (`lib/near/config.ts:68`) is extended to `{ pmamm, venueMarkets, create, liquidity, resolution, committee,
turbo, parlays, aiResolver }`. All new flags are **false in Stage 0**. Routes and nav entries for `/create`, `/turbo*`,
`/my-parlays` and `/governance`, and the LP, resolve and creator tabs, render only when their flag is on. A flag
is flipped only after its devnet e2e passes (§5.4).

### 4.4 Stage 0 parity gate (W1)

`app/` must pass, on devnet:
- web's `tests/e2e/flow.spec.ts` (unlock → deposit → buy → Radar veil → withdraw → disclose; declined signature; non-deterministic wallet; two-tree split);
- `devnet.spec.ts`;
- `smoke.spec.ts`.

Each is ported to `app/tests/e2e/` with the same injected Wallet Standard fixture. Then `scripts/deploy/serve-web.mjs`
switches with `WEB_DIST=app/dist`. `web/` stays buildable as the rollback until the deadline.

---

## 5. Workstreams

### 5.1 Ownership (disjoint paths)

| WS | Owner of | Does |
|---|---|---|
| **W0** Lead / integrator | `docs/solana/{ARCHITECTURE,PRD,NEAR-PORT}.md`, `docs/solana/submission/**`, root `README.md`, `solana/{Anchor.toml,Cargo.toml}`, `solana/programs/veiled_venue/src/{lib.rs,state.rs}` (skeleton frozen day 1, then handed to W3), `scripts/devnet/venue-*.mts`, deploys, ALTs, devnet SOL | Freezes interfaces I-1…I-3, deploys, flips flags, writes the disclosure |
| **W1** Frontend port | `app/**` except the paths owned by W7 and W8 | Stage 0 port and parity gate; shell, routes, flags, pm-AMM pages, portfolio, private balance |
| **W2** `veiled` extension | `solana/programs/veiled/**`, `solana/tests/tests/veiled_*.rs`, `perf.rs` | Actions 5–15, CPI, invariants V1–V7, LiteSVM tests, CU/size assertions |
| **W3** Venue: markets, resolution, parlays | `solana/programs/veiled_venue/src/{math.rs,markets/**,resolution/**,parlay/**,admin/**,events.rs,errors.rs}`, `solana/tests/tests/venue_*.rs` (not turbo) | FPMM port with shared vectors; `advance()`; votes, disputes, committee; parlays; admin and timelock |
| **W4** Turbo and keeper | `solana/programs/veiled_venue/src/turbo/**`, `services/keeper/**`, `solana/tests/tests/turbo_*.rs` | Pyth parsing, rounds, keeper with rolling chain, SSE and `/chain` |
| **W5** SDK | `packages/sdk/src/**`, `packages/sdk/test/**` | Constants, planner rules, `venue/` (IDL, instruction builders, decoders, math twin, `advance()` twin, parlay quote, turbo payout), API client |
| **W6** Services | `services/api/src/**`, `services/api/test/**`, `services/resolver/**` (copied from `backend/src`, with the copy disclosed in the commit) | Relayer action tables, quotes, venue ALT; indexer venue events; `/v1/venue/*`; metadata store; AI draft, review, source check and resolver |
| **W7** Frontend venue wiring | `app/src/lib/solana/venue/**` (shim mappings, executor dispatch, records for kinds 3–6), venue-only components (`LiquidityPanel`, `ResolvePanel`, `CreatorFeesPanel`, `Turbo*`, `Parlay*`, `VenueGovernance`, `CreateMarket` page) | Stage 2–3 UI on the venue |
| **W8** QA, review, release | `app/tests/e2e/venue-*.spec.ts`, `docs/solana/reviews/venue-review-*.md`, video assets | Independent review of the `veiled` diff and the venue; e2e; pitch and tech videos; the Docs page rewrite (by PR to W1) |

Files that two workstreams would both touch are changed only by their owner. Others send the change as a message
with a patch (`App.tsx` routes/flags → W1; `lib.rs` instruction list after freeze → W3, who merges W4's entries).

### 5.2 Interfaces (frozen before parallel work)

- **I-1. Venue CPI ABI** (W2 ↔ W3/W4), frozen at the end of Stage 0:
  - Call: `veiled_venue::execute(VenueCall { action: u8, amount_in: u64, side: u8, min_output: u64, extra: Vec<u8> /* legs, n outcomes, metadata hash */ })`.
  - Return data: `VenueResult { minted: u64, usdc_out: u64 }`.
  - The account order is fixed per action.
- **I-2. Kinds and action codes.** The tables in §2.2, copied into `constants.rs`, the SDK `constants.ts` and API `types.ts`.
- **I-3. Venue IDL.** Exported from `target/idl/veiled_venue.json` into `packages/sdk/src/venue/idl.ts` by W5 on each tag.
- **I-4. API wire types.** `/v1/venue/{markets, markets/:id, metadata, rounds, rounds/:id, parlays/:id, receipts/:id, quote}`. W6 writes them in `api/types.ts` through W5, who owns the file.
- **I-5. Events.** `MarketCreated`, `MarketTraded`, `LiquidityChanged`, `Voted`, `Disputed`, `Resolved`, `Cancelled`, `RoundOpened`, `RoundSettled`, `ParlayPlaced`, `ParlaySettled`, `ConfigChanged` (W3/W4 → W6 indexer).
- **I-6. Engine.** `PrivateEngine.venue(action, args, onStep)` (W5 + W1 → W7).
- **I-7. Shared math vectors.** `packages/sdk/test/vectors/venue-math.json`, generated from the NEAR `math.rs` behaviour (W3 writes; W5 consumes).

### 5.3 Order (UTC). A submittable product exists at every point.

| When | Stage | Done when | Workstreams |
|---|---|---|---|
| Dec 2 PM → Dec 3 18:00 | **0. Port with today's features** | `app/` passes the parity gate on devnet and is served. In parallel: W0 freezes I-1…I-3; W3 math port plus vectors; W2 action skeleton; W4 Pyth spike (BTC/ETH accounts, parser); W5 constants and math twin; W0 secures ≥ 3 devnet SOL | W1 (critical), W0, W2, W3, W4, W5 |
| Dec 3 → Dec 4 24:00 | **1. Venue core on devnet** | `veiled_venue` deployed; `veiled` upgraded with actions 5–8 (BUY, SELL, REDEEM, REFUND); LiteSVM invariants and perf pass; relayer and quotes accept them; SDK plans them; `settle`, `advance`, config, admin | W2, W3, W5, W6, W0 |
| Dec 5 | **2. Venue markets in the app** | Create (11), trade, LP (9, 10), close, vote, dispute, claims live behind flags; venue list merged; e2e green; flags on | W7, W1, W6, W3 |
| Dec 5 → Dec 6 | **3. Turbo, parlays, AI, committee** | Turbo rounds plus keeper plus verify; parlays plus pool admin; AI draft, review and source check; AI resolver votes; committee UI. Each flag is flipped independently when its e2e passes | W4, W3, W6, W7, W5 |
| Dec 7, freeze 12:00 | **4. Review and release** | Independent review of the `veiled` diff and the venue, with fixes; numbers re-measured into README; Docs page; disclosure; pitch and tech videos | W8, W0, everyone on fixes |
| Dec 8 | Buffer | Submit by **18:00 UTC** (3 h margin) | W0 (the user does the final submit if the form is human-only) |

**Cut order** if a stage slips (keep the earlier stages intact):
1. Committee UI (keep the admin resolve).
2. AI resolver votes (keep AI draft and review).
3. Parlays.
4. Turbo BTC/ETH (keep SOL).
5. LP add/withdraw (keep creator liquidity only).
6. Native multi-outcome (binary only).

pm-AMM and Stage 0 are never cut.

### 5.4 Effort (agent-hours, EST)

| WS | Hours | Notes |
|---|---|---|
| W0 | 12–16 | spread across all days |
| W1 | 18–24 | port plus parity gate is the critical path for Dec 3 |
| W2 | 10–14 | small diff, heavy tests |
| W3 | 26–34 | largest: FPMM, resolution, parlays |
| W4 | 14–18 | Pyth parser, rounds, keeper |
| W5 | 14–18 | |
| W6 | 18–24 | relayer, indexer, endpoints, resolver copy |
| W7 | 18–24 | shim mappings for venue reads, executor dispatch |
| W8 | 12–16 | review, e2e, video |
| **Total** | **142–188** | about 6–8 agents in parallel over 5 days |

---

## 6. Risks

| # | Risk | Evidence | Mitigation |
|---|---|---|---|
| R-1 | **Scope against time.** A new unaudited program, 11 new private actions, a keeper and a port, in 6 days | ~142–188 agent-hours (§5.4) | Stages with flags; cut order (§5.3); Stage 0 alone is a complete submission |
| R-2 | **Security of the new program and the `veiled` CPI change.** B1 bypass through the venue; trust in return data; vault solvency; parlay and resolution economics (K-1, K-2) | The 2 Dec review found 1 Critical and 1 High in `veiled` alone | Invariants V1–V7 with negative tests; vault solvency property test; an independent review on Dec 7 (W8, not the authors); disclose "unaudited" on Trust |
| R-3 | **Devnet SOL** for the venue deploy, upgrades and keeper | Admin 1.8316 SOL, relayer 0.9931 SOL (DEVNET.md :257-260). `veiled.so` is 675,672 B ≈ 1.74 SOL programdata. A 350–550 KB venue ≈ 0.9–1.4 SOL, plus a same-size temporary buffer per deploy or upgrade. A `veiled` upgrade needs a buffer of about 1.74 SOL, plus `extend` if it grows past its programdata length | Get ≥ 3 SOL on Dec 3 (faucets are rate-limited); size-optimised build; close buffers on failure; fallback D-1 (modules inside `veiled`) |
| R-4 | **Pyth on devnet** | Only the SOL/USD sponsored account is verified; ~30 s cadence; Hermes/Benchmarks return 401 without a key; receiver SDK vs Anchor 1.2.2 **UNVERIFIED** | Hand parser; close window ≥ 60 s; SOL-only turbo if BTC/ETH are missing; VerifyTurbo reads on-chain events, not Hermes |
| R-5 | **Judging disclosure and story.** The NEAR UI is pre-hackathon and not scored. The copy inflates the "added files" count. `FORM.md:75` and `JUDGE_QA.md:187,253-264` currently say the NEAR features were dropped. Two AMMs may dilute the pm-AMM bounty, where pm-AMM must be core | `RULES_2026-12-02.md`: "judges score what you build during the hackathon, so make it clear what's new" | One verbatim copy commit; README splits "copied from NEAR (pre-hackathon)" vs "written in the hackathon", with `git diff pre-solana-hackathon:frontend HEAD:app` and per-directory line counts; rewrite FORM/JUDGE_QA/RUBRIC; pm-AMM stays the demo hero (§2.8) |
| R-6 | Compute and size | PARLAY_BUY est. 1,020–1,060 B; MKT_SELL bisection CU unknown; pm-AMM BUY worst 913,714 CU (spike) / 858,447 (LiteSVM) | Assert in `perf.rs` from the first commit; bound the bisection iterations; v1 transaction fallback needs sender work |
| R-7 | The triple shim (Solana → Aleo literals → pages) is fragile | Seams `aleo-rest.ts`, `executor.ts`, `records.ts` | Unit tests per mapping (port `lib/near/*.test.ts`); typed hooks for new pages |
| R-8 | TS and Rust math or `advance()` diverge, so quotes and views lie | Two implementations | Shared JSON vectors (I-7) in both CI suites |
| R-9 | Resolution capture on devnet: the committee is operator-held | K-2 residual | Disclose; mainnet needs distinct signers or Squads |
| R-10 | Ownership drift across 8 agents | `app/` is shared by W1, W7 and W8 | Path ownership (§5.1); changes outside one's paths go to the owner as patches; W0 merges |

**Top 5:** R-1 scope, R-2 security of the new program and CPI, R-3 devnet SOL, R-4 Pyth on devnet, R-5 judging
disclosure.

**Where they stand on 7 Dec 2026.** The table and the top 5 are the 2 Dec record. The current list is the README's
"Known limits and open risks"; these risks have moved since:
- **R-1, scope: closed.** The app is the venue. pm-AMM markets left the list on 3 Dec (`9f0ed74`: the `pmamm` flag is
  off by default).
- **R-4, oracles on devnet: eased.** Turbo moved to Chainlink Data Feeds on 6 Dec 2026 (`f856003`, `510fef1`): SOL,
  BTC, ETH and LINK, 300 s rounds with a 30 s close window (the program's floor for a Chainlink feed is 20 s).
  Devnet's Chainlink feeds transmit about every 3 s. Pyth's devnet accounts were too slow: BTC every 62–89 s, ETH
  about every 300 s on 4 Dec. The keeper settles each round in the transaction that opens the next (`7cc00d7`). The
  relayer still prices SOL at Pyth's SOL/USD.
- **R-6, compute and size: measured.** The tightest relayed action is a 4-leg PARLAY_BUY at 1,125 B as the relayer
  sends it, 107 B under the 1,232 B limit (`services/api/VENUE-REPORT.md`).
- **R-9, resolution capture on devnet: open, and wider.** The committee is still three operator-held keys with a
  quorum of 2 (`Ef4ZeQPd…`, `CK8dvsDW…`, `CfWssfih…`, as `GET /v1/config` lists them). Devnet keeps `min_voters = 3`,
  and the AI's vote is one key we run. Since 6–7 Dec the keeper's team voters, three more keys we hold, add the
  missing votes on every listed market when a second reading by the same model agrees with the AI at confidence
  ≥ 0.9 (`8f74b66`, `1de0da7`). With no outside voter, an undisputed devnet market is decided by our keys, and a
  disputed one by a committee whose keys we hold. Mainnet needs distinct signers or a multisig.
