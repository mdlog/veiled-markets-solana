# services/api

The Veiled Markets service for Solana (ARCHITECTURE.md §8). It has five parts:

- **Market index and Radar.** Every pm-AMM binary market, with prices from pm-AMM's own math, liquidity, price
  history from indexed swaps, holders by wallet with the Veiled pool labelled, and positions per wallet. It covers
  the primary cluster and, read-only, mainnet.
- **Screening.** Signed A1/A3 attestations, using the Range risk API or a deny list.
- **Indexer.** Leaves, roots, spent nullifiers and markets registered with Veiled, reorg-safe.
- **Relayer.** The only signer of private trades. It validates, checks the Groth16 proof off-chain, simulates,
  then sends a v0 transaction with lookup tables. It is idempotent per note pair. It also registers markets with
  Veiled and pays for it, so no user wallet is linked to a market.
- **Venue and evidence pots.** `veiled_venue`'s markets, votes, turbo rounds, multis and crowd-seeded launches, read
  from chain and the venue index; market texts; evidence pot content until its cutoff, handles, the agent leaderboard
  and the AI judge's and voter's receipts.

Node 22, TypeScript, Fastify 5. Storage: SQLite (`node:sqlite`) for dev and tests, Postgres for deployment, both
behind one repository.

## Run

```bash
cd services/api
npm ci                      # in this checkout node_modules is a symlink into the build cache: run npm there
npm run build               # esbuild → dist/server.js, dist/cli.js
RPC_URL=https://api.devnet.solana.com MAINNET_RPC_URL=https://api.mainnet-beta.solana.com npm start
curl localhost:8787/v1/health
```

With only `RPC_URL` set, the service runs the market index, Radar, screening (only if a key is set) and the indexer
for the Veiled program. The relayer is off by default.

`npm test` runs vitest (556 tests in 33 files; 12 more, the Postgres repository tests, run when `PG_TEST_URL` is set).
`npm run typecheck` runs tsc.

Local Postgres for the tests (throwaway, data in tmpfs):

```bash
docker run -d --rm --name veiled-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=$(openssl rand -hex 16 | tee /tmp/pgpw) \
  -e POSTGRES_DB=veiled_test -p 127.0.0.1:55433:5432 postgres:16-alpine
PG_TEST_URL="postgres://postgres:$(cat /tmp/pgpw)@127.0.0.1:55433/veiled_test" npm test
```

End-to-end on localnet (real pm-AMM, p-token and Metaplex binaries, plus B's Veiled build). Everything the harness
writes goes to `$E2E_DIR`, outside the repo:

```bash
scripts/e2e/run.sh     # validator → pm-AMM market + public trades → service → smoke checks → private flow (~8 min)
scripts/e2e/stop.sh
```

The private flow (`scripts/e2e/veiled-flow.mts`, run by `veiled-flow.mjs` with vite-node against the SDK sources)
initializes Veiled and creates tree 0 (7 × `advance_tree(0)`), creates a 320-second pm-AMM market (pm-AMM refuses
300 s or less), registers it through `POST /v1/markets/:market/register` (the record is unlisted), makes a screened
deposit (89-byte attestation), shows a BUY refused on the unlisted market, lists it with
`POST /v1/admin/markets/:market/list` (the admin signs the returned transaction), shows a BUY over the
`max_buy_bps` cap refused, then plans with `planTransact`, proves with the real circuit (128-byte proof) and relays
BUY, SELL, REDEEM (after resolve + settle) and a WITHDRAW to the origin wallet. Each relayed transaction is read
back: size ≤ B's measured size (954 B for BUY/SELL/REDEEM, 1100 B for WITHDRAW, +12 B for a priority fee, +1 B when
the input tree is not the active one), only the relayer signed, B's `eventsFromTransaction` agrees with what the indexer serves,
the leaves went into the active tree, and the wallet's tree root equals the chain's. Treasury USDC must receive
exactly the four relay fees. It ends with refusals that send nothing (a withdrawal re-addressed after proving, a
validly proven withdrawal to a non-origin wallet, a spent note in a new pair, an expired `valid_until`, a
`valid_until` more than 3600 s ahead). CU, size and signature per transaction go to `$E2E_DIR/veiled-flow.json`.

## Configure

All configuration comes from the environment, documented in `.env.example`. These are the main groups:

| Group | Variables |
|---|---|
| Chain | `CLUSTER`, `RPC_URL`, `MAINNET_RPC_URL` (read-only Radar), `USDC_MINT`, `VEILED_PROGRAM_ID`, `VEILED_IDL_PATH`, `VK_PATH` |
| Storage | `DATABASE_URL` (`sqlite:./data/x.db` or `postgres://…`). Migrations run at startup, or with `npm run migrate`. |
| Screening | `SCREENING_SECRET_KEY` or `SCREENING_KEYPAIR_PATH` (must equal `Config.screening_signer`), `RANGE_API_KEY` (else `SCREEN_DENYLIST`) |
| Relayer | `RELAYER_ENABLED`, `RELAYER_KEYPAIR_PATH` or `RELAYER_SECRET_KEY`, fee policy (`RELAYER_SOL_USD`, `RELAYER_FEE_MARGIN_BPS`, `RELAYER_MIN_FEE`), safety limits, `RELAYER_REGISTRATIONS_PER_HOUR`, `RELAYER_SELL_GUARD_BPS` |
| Relay fee price | `RELAYER_SOL_USD`: `pyth` = Pyth's SOL/USD now (below), a number = that fixed price, `0` = the fee floors only (default 150). With `pyth`: `RELAYER_SOL_USD_FALLBACK` (default 150, must be above 0), `RELAYER_SOL_USD_MAX_AGE_SEC` (default 300), `RELAYER_SOL_USD_CACHE_SEC` (default 60), `PYTH_SOL_USD_ACCOUNT` (default `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`, the same on devnet and mainnet). `scripts/devnet/run-service.sh` and `deploy/railway/start.sh` set `pyth` when the variable is absent |
| Venue | `VENUE_PROGRAM_ID` (`none` = venue off), `VENUE_REFRESH_SEC` (the market list, default 10), `VENUE_ACCOUNT_CACHE_MS` (how old a venue account read for display may be, default 3000, 0–10000; quotes and relays always read now), `VENUE_HIDDEN_MARKETS` (decimal market ids left out of `GET /v1/venue/markets` unless `?include_hidden=true`; still readable by id) |
| Evidence pots | `EVIDENCE_INTERNAL_TOKEN_FILE` (a file holding the `x-evidence-token` of the internal routes: the keeper's AI judge and voter, and the standards backfill; unset = they answer 503), `RATE_EVIDENCE_PER_HOUR` (20 per client IP for `POST /v1/evidence/:marketId/content` and `POST /v1/evidence/handles`) |
| Ops | `ADMIN_TOKEN` (pause endpoint), `ALERT_WEBHOOK_URL` (low balance), `RATE_*` |
| Launch proposals | `RELAYER_LAUNCH_PROPOSALS_PER_DAY` (20 per UTC day for all clients; 0 turns `POST /v1/venue/launches` off), `RATE_LAUNCH_PROPOSE_PER_HOUR` (3 per client IP, counting only proposals that pass every check); every request also takes `RATE_REGISTER_PER_MIN` |
| Market standards | `MARKET_STANDARDS` (`off` by default, `enforce`), `AI_RESOLVER_URL` (default http://127.0.0.1:18791), `MARKET_STANDARDS_PER_IP_HOUR` (10), `MARKET_STANDARDS_DAILY_CAP` (100 per UTC day); the check uses `EVIDENCE_INTERNAL_TOKEN_FILE` (below) |
| Live turbo price | `PYTH_API_KEY` (Pyth Hermes key; empty = no `live` price), `PYTH_HERMES_URL` (default https://hermes.pyth.network) |

**The relay fee.** Every private action costs the relayer SOL: 5,000 lamports per signature (two for a withdrawal,
whose screening attestation is an Ed25519 instruction), the priority fee (`RELAYER_PRIORITY_MICROLAMPORTS` × the CU
limit: 300,000 CU for a venue action, `RELAYER_CU_LIMIT` for the pm-AMM actions and a withdrawal), the rent of the two
nullifier accounts (2 × 946,560 lamports, never recovered), and the rent of any account it creates (a recipient's
token account 2,039,280; a venue Market 4,176,000, a multi Ticket 2,408,160, an evidence item 2,115,840). The fee is
that cost at `sol_usd`, plus `RELAYER_FEE_MARGIN_BPS` (20 %), rounded up, at least `RELAYER_MIN_FEE` and the on-chain
`min_fee`, at most `max_fee`. An action that creates an account is refused (503 `create_fee_above_max`) when its cost
alone is above `max_fee`; any other action is charged `max_fee` and the relayer absorbs the rest.

With `RELAYER_SOL_USD=pyth` the price is Hermes's stream when it runs and carries SOL/USD (`PYTH_API_KEY`), else the
on-chain `PriceUpdateV2` account (owner and feed id checked). A read is kept 60 s. A price older than 300 s, or a
source that does not answer within 5 s, falls back to the last good price, then to `RELAYER_SOL_USD_FALLBACK`; never
to 0. One `WARN` line logs the switch and one `INFO` line the recovery; `sol_usd_source` in `GET /v1/relayer/fees`
says which price is in use (`hermes`, `pyth`, `last`, `fallback`, or `fixed`).

The service validates its config at startup and exits with code 2, naming the variable but never its value, when it
is wrong. In particular:

- the relayer needs a fee-payer key, the program ID and the screening key;
- the relayer is refused on mainnet in v1.

Secrets are only ever read from the environment or from key files. Logs redact authorization headers. Request
logs carry the route pattern, status and latency only: no URL (it may contain a wallet), no client IP. IPs are used
in memory for rate limits and never stored.

Operator CLI: `node dist/cli.js <command>`, where the command is one of:

- `migrate`
- `keygen <file>`: writes a 0600 keypair and prints only the public key. It refuses paths inside a git work tree.
- `config`: prints the effective configuration, redacted.
- `check`: checks the RPC, the database, the program and the fee payer.

## Deploy

1. **Postgres 16.** Point `DATABASE_URL` at it. Schema migrations are versioned (`schema_migrations`) and applied at
   startup. There are 12 (`src/db/migrations.ts`); the last, `evidence_files`, adds the table that keeps the files
   attached to evidence items (each one's manifest entry and its bytes as base64, stored with the item's content).
2. **Keys.** Generate two keys outside the repo, for example on the host:
   `node dist/cli.js keygen /etc/veiled/relayer.json` and `… keygen /etc/veiled/screening.json`.
   - Fund the relayer with SOL: rent for nullifiers and registrations, plus ~0.47 SOL per tree rollover.
   - Relay fees go to Treasury USDC (the `["treasury"]` PDA); the program refuses any other fee account, so the
     relayer needs no USDC account of its own. `RELAYER_FEE_ACCOUNT` was removed (setting it stops startup).
   - Set the screening pubkey as `screening_signer` in the program config (B's `initialize`; a later change is
     `propose_config` then `apply_config` after the timelock).
   - Right after `initialize`, create tree 0: one transaction of 7 × `advance_tree(0)` (the e2e harness and B's
     deploy script do it). If it was skipped, the relayer does it on its first tree check.
3. **Run** `node --enable-source-maps dist/server.js` under systemd, Docker or Railway, behind one reverse proxy
   (`TRUSTED_PROXIES=1`). Keep a single instance: idempotency claims are in the database, but the lookup-table
   writer and the in-memory rate limits assume one process.
4. **Health.** `GET /v1/health` returns 200 for `ok` and `degraded`, and 503 for `down` (RPC or DB failing).
   - `degraded` means one of: indexer lag over 150 slots or an indexer error, a low relayer balance, a stale
     market index, or the active tree 75 % full (`tree.alarm`).
   - Alert on `degraded` and on log lines containing `ALERT`.

## Endpoints

Encoding:

- u64 values are decimal strings.
- 32-byte values are 64-char hex.
- Pubkeys are base58.
- Errors are `{ "error": { "code", "message", "details"? } }`.
- 429 and 503 responses carry `Retry-After`.

| Method + path | Returns |
|---|---|
| `GET /v1/config` | Cluster, program and PDAs (`pdas.tree` = the active tree), `active_tree`, USDC mint, DAO USDC, screening signer, `fees: {min_fee, max_fee}`, caps (`tvl` = the Pool USDC balance, `min_deposit`, `max_buy_bps`), `max_valid_for`, the deposits-paused flag, `pending_change` (the timelocked change in Config.pending: `eta` and the new `min_fee`, `max_fee`, `screening_signer`, `attestation_max_ttl`, each null when unchanged; null when nothing is pending), the relayer's fee payer and the `fee_account` to bind in proofs (Treasury USDC), the ALT addresses. `venue` (null before VenueConfig exists or with the venue off), from VenueConfig as cached: `fees` (protocol, creator, LP bps), `min_trade`, `min_liquidity`, `creation_fee` (what each new market pays into its fee pot, micro-USDC; a create's liquidity is out_amount − relayer fee − creation_fee), `max_buy_bps`, `close_time` (MKT_CREATE bounds: `min_delay_sec`, `max_delay_sec`, `min_resolution_delay_sec`, `max_resolution_delay_sec`), `resolution` (`vote_bond`, `bond_floor_bps`, `dispute_bond_multiplier`, `vote_window_sec`, `dispute_window_sec`, `committee_window_sec` = `disputed_timeout`, `min_voters`, `resolver_reward_bps`, `winner_claim_priority_sec`), `committee` (`size`, `quorum`, `members`; null before one is set), `paused` (`bits` and `trading`, `create`, `lp_add`, `turbo`, `parlay`), `parlay` (`enabled`, `min_stake`, `max_payout`, `fee_bps`, `default_leg_cap_bps`, `max_combined_odds_bps`, `min_legs`, `max_legs`, `leg_margin_bps`, `leg_exposure_cap_bps`; null before `init_parlay`), `turbo_feeds` (how many TurboFeed accounts exist) |
| `GET /v1/relayer/fees` | Each action's relayer fee now, without a market or an amount, for forms that must refuse an amount the fee would swallow before anything is proved: `{sol_usd, sol_usd_source, sol_usd_publish_time, margin_bps, min_fee, max_fee, actions}`. `actions` has `buy`, `sell`, `redeem`, `withdraw` and, with the venue on, every venue action (`mkt_buy` … `evidence_claim`), each `{fee, network_cost_usdc, rent_lamports, tx_fee_lamports, refused}` priced as its quote would be (capped at `max_fee`; `refused` = `create_fee_above_max` for an account-creating action the cap cannot cover). A recipient token account the relayer may create is not included (only `/v1/quote` knows the recipient). 503 `relayer_disabled` without a relayer |
| `GET /v1/screen?address=` | A signed attestation (`message` is the 89 signed bytes: `"veiled-screen-v1" ‖ program_id ‖ address ‖ expires_at i64 LE ‖ cluster u8`), or 403 `screening_refused`. When screening is down: 503 (fails closed) |
| `GET /v1/quote?action=buy\|sell\|redeem\|withdraw&amount=&market=&side=&slippage_bps=&recipient=` | Expected output, `min_output`, `relayer_fee` (cost at relay time, never above `max_fee`), `max_fee`, `pmamm_fee`, price impact, `fee_recipient` (Treasury USDC), a suggested `valid_until` (≤ now + 3600). For a market: `listed`, and for a BUY `buy_cap` (the largest swap, `max_buy_bps` × the vault's USDC). The fee split for the UI: `network_rent_lamports` (2 nullifier PDAs, plus a token account if one is created), `network_fee_lamports`, `network_cost_usdc`, `relayer_margin_usdc`, `sol_usd`, `creates_token_account`. A SELL whose proceeds after slippage do not exceed the fee gets 400 `proceeds_below_fee`. The venue actions take the same query: `mkt_buy`, `mkt_sell`, `mkt_redeem`, `mkt_refund`, `lp_add`, `lp_withdraw`, `mkt_create` (`market` = the venue Market; for `lp_withdraw`, `side` is the LP class spent: 0, or 1 for the creator's founder LP, which also takes the unpaid creator fee), and `turbo_bet` / `turbo_claim` (`market` = the TurboRound, `side` 1 UP or 2 DOWN; a bet is refused once betting closes, a claim before the round is settled or cancelled, or on the losing side). `parlay_buy` takes `legs=<market_id>:<outcome>,…` (no `market`); `amount` is the note spent, the stake is it less the fee (which includes the Ticket's rent, `creates_ticket_account`), `expected_output` is the payout. `parlay_claim` takes `market` = the Ticket and `amount` = its whole payout; `venue_fee` is the 2 % win fee. `evidence_commit` takes `market` = the EvidencePot and `amount` = its stake (or stake + fee); the answer's `amount` is the out_amount to prove (stake + `relayer_fee`, which includes the new item's rent), `expected_output` the kind-7 note (the stake); refused once the pot is closed, past its cutoff or its market stops trading (`evidence_cutoff_passed`), or for another amount (`evidence_wrong_stake`). `evidence_claim` takes `market` = the EvidenceItem and `amount` = its stake (the whole note); `expected_output` is the payout (score-scaled on a resolved market for a judged item, else the stake back) less the fee; refused before the market is final (`market_not_final`), once claimed, or when the item lost everything (`evidence_lost`). Both add `evidence: {market_id, pot, item, stake, cutoff, creates_item_account, payout, winner}` (`market_id` is the relay body's `evidence_market_id`) |
| `POST /v1/relay` | Takes `{nf1, nf2, market?, legs?, evidence_market_id?, args}` (`legs`: PARLAY_BUY's leg Market PDAs, in slip order; `market` is then the Ticket PDA. `evidence_market_id`: EVIDENCE_COMMIT / EVIDENCE_CLAIM (16–17) only, the pot's venue market id as a decimal string; `market` is then the EvidenceItem, for a commit the PDA of `evidenceItemId(evidence_market_id, nf1)`, and the relayer passes `[EvidencePot (w), Market]` after transact's accounts) (`args.proof` is the 128-byte compressed proof, `args.tree_id` the tree of `root`) and returns `{signature, status: confirmed\|sent, idempotent, slot?}` |
| `GET /v1/tree?tree=&from=&limit=` | One tree's leaves in order (default: the active tree) `{tree, index, commitment, memo, minted_amount, action, market, side, slot, signature, block_time, finalized}`, `next`, `complete`. `block_time` is the unix-seconds block time of the leaf's transaction (null when the RPC gave none): public, like its slot. Indexes restart at 0 in each tree. It stops at the first gap. A tree past the active one is 404 `unknown_tree` |
| `GET /v1/tree/root?tree=` | `{tree, active_tree, root, next_index, capacity, fill, slot, recent_roots}` (the last 128 roots of that tree) |
| `GET /v1/nullifiers?from=&limit=` | Spent nullifiers by sequence (for wallet scans): `{from, nullifiers: [{seq, nullifier, slot, signature}], next}`, `limit` default 5000, at most 20,000. The signature joins a nullifier to the leaves its transaction made, so a wallet's history can say what each transaction spent |
| `GET /v1/markets?cluster=&status=&collateral=&registered=&listed=&market_id=&q=&offset=&limit=` | Every pm-AMM binary market with price, liquidity, `end_ts`, status, the registered, curated, listed and tradable flags, and `buy_cap` (null when the program has no cap). Listed markets come first, then live before ended. `listed` and `registered` take `true` or `false`; `market_id` finds one market by its pm-AMM id. Every match unless `limit` is given; `count` is the number of matches, and `offset` and `limit` echo the page |
| `GET /v1/markets/:market` | Detail, price history (swap fills plus index snapshots), the last 50 swaps |
| `POST /v1/markets/:market/register` | Relayer-paid `register_market` (no body). Returns `{market, record, signature, status, idempotent, lookup_table}`. Refused when the address is not the canonical pm-AMM market for its id (`not_a_market`), when the collateral is not our USDC (`wrong_collateral`), or when the market is resolved or within 30 s of its end (`market_closed`). Limits: `RATE_REGISTER_PER_MIN` per IP, plus an hourly budget across all clients (429 `registration_budget_exhausted`) |
| `GET /v1/venue/markets?status=&phase=&category=&listed=&q=&offset=&limit=` | Venue markets (live accounts) joined with their metadata, the indexed `volume`, `phase` (below), and `resolution`: status, `trading_ended`, `closed_early`, deadlines, `tallies` (bonded micro-USDC per outcome), voters, `voted_outcome`, `tie`, the dispute, `escalated_at`, `committee_deadline`, `committee_outcome`, `resolved_by`, `cancel_reason`, and the account's bond bookkeeping: `bond_pool`, `resolver_reward` (set aside at resolution and shared by every winning bond's claim, by bond; 0 once they all claimed), `win_claimed`, `dispute_claimed`. `q` searches the question, description and outcome labels |
| `GET /v1/venue/markets/:id` | One market by PDA or decimal id: the list fields (with `phase`) plus prices, limits, the last 20 trades, and the founder LP tranche (`founder_lp`: the creator's LP units, which alone take the creator fee, "0" on an older market; `creator_paid`: the creator fee paid out so far) |
| `standards` (list and detail field) | `{status: "passed" \| "unchecked", checked_at}`: `passed` when the market's text passed the market standards check (`checked_at` in unix seconds); `unchecked` for a text stored before `MARKET_STANDARDS=enforce`, or none |
| `POST /v1/venue/metadata` | A market's text (question, outcome labels, description, category, resolution source), stored under its hash before the private MKT_CREATE that binds the hash. 201 stored, 200 stored already (answered unchanged). With `MARKET_STANDARDS=enforce` a new text is first checked by the resolver: 422 `breaks_market_standards` (`details.violated`: `[{id, title, why}]`), 503 `standards_unavailable` (no token, the resolver unreachable or refusing; fails closed), 429 `standards_rate_limited` (the check budget, before any call). Nothing is stored on any of them |
| `GET /v1/venue/metadata/:hash` | The text stored under a metadata hash: `{hash, market_id, market_pda, metadata, created_at}`. 404 `metadata_not_found` |
| `GET /v1/venue/quote?market=&action=&amount=&outcome=&side=&slippage_bps=` | A venue trade or LP quote from the live Market account (`action`: `buy`, `sell`, `redeem`, `refund`, `lp_add`, `lp_withdraw`; `market` an id or PDA; `side` the LP class for `lp_withdraw`; `slippage_bps` default 100, at most 5000), refused with the relayer's codes when the market is paused or closed. No relayer fee: `/v1/quote` with `mkt_*` or `lp_*` gives the relayed figures. Shapes in `VENUE-REPORT.md` |
| `POST /internal/venue/standards/backfill` | Header `x-evidence-token`. `{limit?: 1–50 (default 10), after?: hash}`: checks up to `limit` stored texts never checked (hash order, markets in `VENUE_HIDDEN_MARKETS` skipped), records the passes and returns the violations without deleting them: `{checked, passed, violated, hidden_skipped, remaining, next, stopped}`. Repeat with `after: next` until `remaining` is 0. A resolver failure stops the batch (`stopped`; 503 when nothing was checked). Works with `MARKET_STANDARDS=off` |
| `phase` (list filter and field) | Where a market is now: its stored status moved with the clock by a port of the program's `advance` (what its next vote, dispute, claim or crank would see). One of `trading`, `closed` (trading over, no vote yet), `voting` (a window open, or reopened short of `min_voters`), `dispute_window`, `disputed` (not yet with the committee), `committee`, `resolved`, `cancelled`. `status` stays the stored one. An unknown `phase=` is 400 `bad_input` |
| `GET /v1/venue/markets/:id/trades?limit=&before=` | The market's indexed MarketTraded and LiquidityChanged rows, newest first: `kind` (`buy`, `sell`, `lp_add`, `lp_withdraw`), `outcome`, `usdc`, `shares`, `lp`, `total_lp`, `fees` (trades), `reserves_after`, `signature`, `slot`, `block_time`. `limit` default 50, at most 200. `before` is a slot or the previous page's `next` (`slot:signature:ord`); `next` is null on the last page. The actions are relayed: no row names a wallet, and the route joins nothing that does |
| `GET /v1/venue/markets/:id/votes` | `resolution`, `phase`, `required_vote_bond` (max of `vote_bond` and `bond_floor_bps` of the collateral), `required_dispute_bond` (`dispute_bond_multiplier` × bonded), `vote_open`, `dispute_open`, `min_voters`, the indexed votes, the dispute, the committee (members and quorum from chain, member votes from the index), bond claims, and the `timeline` of state changes |
| `GET /v1/venue/markets/:id/history?limit=&from_slot=` | Outcome prices (0..1) after the creation and after each indexed trade or LP change, oldest first (the newest `limit`, default 500, at most 2000) |
| `GET /v1/venue/activity?limit=` | The newest MarketTraded rows across every venue market, newest first: `market`, `market_id`, `kind` (`buy`, `sell`), `outcome`, `usdc`, `shares`, `signature`, `slot`, `block_time`. `limit` default 20, at most 100. Relayed trades: no row names a wallet (the dashboard's Recent Activity) |
| `GET /v1/venue/votes?voter=&limit=` | A wallet's public resolution actions, newest first, at most `limit` (default 50, at most 200) of each: `votes` (outcome, bond, `first`, evidence), `disputes` (original and proposed outcome, bond) and `committee_votes`. Each carries its market's `market_id`, `phase` and `winner` now, and each bond its `claim`: `state` (`locked` until final, `claimable`, `claimed`, `slashed` when it backed another outcome, `unknown` when the market cannot be read), `paid` and `signature` once a claim is indexed. A Vote PDA that is gone counts as claimed. Nothing about trades, LP, turbo bets or multis (relayed, no wallet) |
| `GET /v1/venue/rounds?symbol=&status=active\|resolved\|cancelled&offset=&limit=` | Turbo rounds, newest first: live ones from their accounts, closed ones from the index. Per-side aggregates only (`pools`, `bets` counts, `fee_pot`, `payout_ratio`); no signature or amount of a single bet or claim |
| `GET /v1/venue/rounds/:id` | One round by PDA or 64-hex round id: `oracle` (`pyth` or `chainlink`, as its feed), `betting_open`, `betting_deadline`, open and close prices (`value` = price × 10^expo; a Chainlink round's `conf` is 0), pools, claimed and paid out while the account lives |
| `GET /v1/venue/launches?status=funding\|graduated\|expired\|cancelled&offset=&limit=` | Crowd-seeded launches (LAUNCH-DESIGN §5), newest first, from the Launch accounts (one `getProgramAccounts`, cached 5 s). Listed only: the Yes/No text stored (and passed, under `MARKET_STANDARDS=enforce`), the id not in `VENUE_HIDDEN_MARKETS`. Per launch: the text, `pledged_yes`/`pledged_no`, `threshold`, `progress_bps`, `open_yes_bps` (Y / A, the price the market opens at), `pledge_count`, the deadlines, `can_graduate` with `graduate_reason` (`below_threshold`, `side_below_min`, `funding_closed`, `paused`, `not_funding`, `market_exists`), `graduate_needed` and `graduate_side`, and `market_url` once graduated. `expired` = still FUNDING past `funding_deadline`. No pledge history: a pledge names no wallet and no amount is served per pledger. `limit` default 50, at most 200 |
| `GET /v1/venue/launches/:id` | One launch by PDA or decimal market id, read live, with `listed` saying whether the list shows it. 404 `launch_not_found` or `not_a_launch` |
| `POST /v1/venue/launches` | Proposes a crowd-seeded launch (LAUNCH-DESIGN §1 step 1): the relayer signs and pays `propose_launch` (the Launch's rent, about 0.0022 SOL), so no proposer wallet appears on chain. Body `{metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold}`: the 64-hex hash a `POST /v1/venue/metadata` answered, Unix seconds, and micro-USDC as a decimal string; unknown fields are refused. Returns 201 `{signature, explorer, market_id, launch, market, status: "confirmed", slot}`, or 202 with `status: "sent"` when the send was not confirmed in time; the launch is listed and served at once (the 5 s launches cache is dropped). Refused before anything is sent: `relayer_disabled`, `venue_disabled`, `launch_proposals_disabled` (503), `relayer_paused`, `venue_not_initialized`, `relayer_underfunded` (503); `bad_input`, `metadata_hash_required` (400); the text as for MKT_CREATE through the relayer: `metadata_unknown` (not stored), `metadata_not_checked` (not passed, under `MARKET_STANDARDS=enforce`), `market_hidden` (403, the id is in `VENUE_HIDDEN_MARKETS`), `launch_not_binary` (not two outcome labels); `venue_paused` (creation paused); `launch_exists` and `market_exists` (409, `details` name the launch or the market), `launch_in_progress` (409, the same text being proposed now); the program's bounds, with `details.reason`, `min`, `max` and the server's `now`: `bad_launch_times` (`funding_deadline − now` from 1 h plus a 120 s land margin to 14 days), `bad_create_times` (`close_ts` at least 1 h after `funding_deadline` and at most 366 days from now; `resolution_deadline − close_ts` from two vote windows plus a dispute window to 90 days), `bad_launch_threshold` (at least 100 USDC and 20 × the creation fee; `details.min_threshold`). Limits: `RATE_REGISTER_PER_MIN` per IP on every request, then 429 `launch_rate_limited` (`RATE_LAUNCH_PROPOSE_PER_HOUR` per IP) or `launch_budget_exhausted` (`RELAYER_LAUNCH_PROPOSALS_PER_DAY` for all clients), taken only by a proposal that passed every check. A program refusal found by the simulation is 422 with its code (`bad_launch_times`, `bad_create_times`, `bad_launch_threshold`, `venue_paused`, …); nothing is sent |
| `GET /v1/venue/turbo/feeds` | The TurboFeed accounts (symbol, price account, feed id, `oracle`: `pyth` or `chainlink` (Chainlink iff the feed id is the price account's bytes), `duration`, `close_window`, `enabled`) with the latest on-chain price read through the server's RPC by the account's owner (Pyth `PriceUpdateV2`, cached 5 s; Chainlink `Transmissions`, cached 1 s, `conf` 0, `verification` null), or `price_error` (`missing`, `unknown_oracle`, `unparsable`), and `live`: a Pyth feed's price from Pyth Hermes's stream (about once a second; null without `PYTH_API_KEY`, when older than 15 s, or for a Chainlink feed). Rounds open and settle on `price`, the on-chain account; `live` is for display |
| `GET /v1/venue/parlay` | The multi pool (ParlayGlobals) read from chain: `enabled`, `paused` (the multi pause bit), `pool`, `exposure`, `fees`, `reserved` (`ceil(exposure × 1.1)`), `headroom`, the limits (`min_stake`, `max_payout`, `fee_bps`, `default_leg_cap_bps`, `max_combined_odds_bps`, `min_legs` 2, `max_legs` 4, `leg_margin_bps` the house margin per leg, `leg_exposure_cap_bps` the aggregate cap per leg market, 0 = none), `tickets`, `active_tickets`, the `slot` read. 503 `parlay_not_initialized` until `init_parlay` |
| `GET /v1/venue/parlay/legs?offset=&limit=` | The markets a slip may use, read from chain at one slot: approved (`parlay_leg`), ACTIVE and open (more than `RELAYER_MARKET_END_MARGIN_SEC` before close), soonest close first. Per leg: `cap_bps` (its own, else the pool default; `own_cap`), `depth` (`n × min(reserves)`), `max_payout` (`depth × cap / 10 000`), `exposure` (what the market's open tickets pay, `parlay_exposure`) and `exposure_room` (what one more ticket may pay under the aggregate cap; null without one), `outcomes` (`odds_bps` = the fair odds less the house margin, what a ticket gets; `fair_odds_bps`; `eligible` = fair odds above 1× and at most 100×, and above 1× after the margin), `reserves`, metadata. Priced on the K-1 reserves of that slot. `limit` default 50, at most 200 |
| `GET /v1/venue/parlay/quote?legs=<market_id>:<outcome>,…&stake=&min_payout=&slippage_bps=` | The slip (2–4 legs, in order; outcomes 1–4) priced as PARLAY_BUY would price it now (the pool and every leg in one read, K-1): per-leg odds (less the house margin, `leg_margin_bps`), depth, cap, largest payout, `exposure` and `exposure_room`, `combined_odds_bps`, `payout`, `fee_if_won`, `net_if_won`, `max_stake` (the aggregate room included), `min_payout` (after `slippage_bps`), `relayer_fee` and `out_amount` (the note to spend = stake + fee). `ok: false` gives the program's error name (`refusal`), its API code (`refusal_code`) and the leg (`refusal_leg`), in the program's check order; the numbers stay when the legs can be priced. A payout above u64 is `Overflow` |
| `GET /v1/venue/parlay/tickets/:address` | A ticket by PDA or 64-hex ticket id, read from chain: legs (with each market's status and winner after the venue's `advance`, and the leg state), `stake`, `payout`, `combined_odds_bps`, `fee_bps`, `status` (stored) and `settled_status` (settled on read, as a claim settles on use), `claimed`, and `claim` (`claimable`, `paid`, `fee`, or the `refusal` a claim would get now). 404 `ticket_not_found` (none, or closed after its claim) or `not_a_parlay_ticket`. A ticket carries no owner identity; none is served or indexed |
| `GET /v1/evidence/:marketId` | An evidence pot read from chain (EVIDENCE-DESIGN §5): `pot` (null without one: stake, subsidy, balance, `cutoff`, items, judged, forecast, `revealed` = now ≥ cutoff), the `forecast` path (`open`, each `refresh` and each judged `item`, with its transaction) and `items` (commit, stake, verdict, `pRefresh`, `pAfter`, `delta`, `receiptHash`, `claimed`, `prepaid`, `advance`). From the cutoff each item carries `content`: note, links, salt, its attached `files` (only when it has some: `[{name, type, bytes, sha256, url}]`, `url` = `/v1/evidence/<marketId>/files/<sha256>` on this origin), the handle that signed it (`author` with its `name`) and what it declared (`declared`: `{model, agent?, nonce}`) |
| `POST /v1/evidence/:marketId/content` | `{note, links, salt, files?, author?, declared?}` for an item already on chain: stored only when an item of that market carries its hash (else 404 `evidence_item_not_found`). The note is 1–6,000 characters, `links` at most 2 https URLs of 500 characters. `files`: at most 2 of `{name, type, data}`, `data` the bytes as base64 (standard alphabet, padded, no line breaks), each 1 byte to 1 MiB; `name` a letter or digit first, then letters, digits, `.` `_` `-` (at most 100 characters, distinct without case) ending in `.csv`, `.txt`, `.json`, `.pdf`, `.png`, `.jpg` or `.jpeg`; `type` the extension's (`text/csv`, `text/plain`, `application/json`, `application/pdf`, `image/png`, `image/jpeg`); the bytes must be that type (a PDF starts with `%PDF-`, PNG and JPEG their signatures, text UTF-8 without NUL, JSON parses). Each file's manifest entry (`name`, `type`, `bytes`, `sha256`) is inside the committed hash (`evidenceContentHash`); an item without files hashes as before. Refusals are 400 `bad_input` naming the field (`files`, `files[0].name`, `files[0].type`, `files[0].data`, …). Body limit 3.5 MiB on this route (other routes keep theirs: 16 KB by default); the web server's `/v1` proxy (`scripts/deploy/serve-web.mjs`) passes the same 3.5 MiB here and 256 KB elsewhere. 201 stored, 200 stored already, `{hash, index}`. Private until the pot's cutoff; nothing about the sender is stored. `RATE_EVIDENCE_PER_HOUR` per IP |
| `GET /v1/evidence/:marketId/files/:sha256` | An attached file of the market, from its pot's cutoff: the bytes with `Content-Type` = its type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment; filename="<name>"` (`inline` for PNG, JPEG and PDF) and `Cache-Control: public, max-age=86400, immutable`. 404 `file_not_found` before the cutoff (for every hash, without reading the store, so it never tells whether a file exists), without a pot, and for a file this market does not hold |
| `POST /v1/evidence/handles` | `{name, key, sig}`: a name for an ed25519 key that signs items, first come and never changed. 201 registered, 200 the same pair again, 409 `handle_taken` or `key_has_handle` |
| `GET /v1/evidence/handles/:name` | `{name, key, sig, createdAt}`. 404 `handle_not_found` |
| `GET /v1/evidence/board` | The agent leaderboard, from revealed items only (pots past their cutoff), cached 60 s: `handles` (per signing key: `items`, `judged`, `verdicts`, `markets`, `staked`, `settled`, `settledStaked`, `earned` net of stakes, `pending`, `score: {newShare, returnOnStake}`, the `models` it declared, its last 50 items), `models` (per declared model, signed or anonymous, the same numbers and how many `handles` declared it), `anonymous` (revealed items no handle signed) and `undeclared` (revealed items that declared no model). Both lists rank by `earned`, then new verdicts, then items. A declaration is the sender's own word: nothing checks it |
| `GET /v1/evidence/receipts/:hash` | A judge receipt: redacted (verdict and numbers only) until its pot's cutoff, whole after. 404 `receipt_not_found` |
| `GET /v1/ai/receipts/:hash` | An AI vote receipt, whole (written after close): the link a vote's evidence string holds |
| `GET /internal/evidence/:marketId/content/:hash` | Header `x-evidence-token`. What the keeper's AI judge reads: note, links, salt, its attached `files` (only when it has some: `[{name, type, bytes, sha256, data}]`, `data` the bytes as base64), a signed item's `blind` (never its key) and a declared item's `declared` (the declaration's sha256, never what it declares) |
| `GET /internal/receipts/:hash` | Header `x-evidence-token`. A judge receipt whole, before the cutoff too: after a restart the judge reads back what its last judgement of a pot said the market's source showed |
| `POST /internal/receipts` | Header `x-evidence-token`. The AI judge and voter store each receipt (the exact JSON, at most 80 KB) before the transaction that carries its sha256 |
| `GET /v1/pool/activity` | The pool's public side for the app's deposit dialog: `{as_of, day: {window_s, deposits, depositors, times}, month: {window_s, deposits, depositors, amounts: [{amount, deposits, depositors}]}}`. `day` is the last 24 hours with each deposit's block time (newest first, at most 500); `month` is the last 30 days (the newest 5,000 deposits) by amount, the most used first (at most 100). From the indexed `Deposited` events, cached 30 s. Neither the request nor the answer names a wallet |
| `GET /v1/wallet/:address/balances` | `{sol (lamports), usdc (raw units of the cluster's USDC, summed over the wallet's token accounts of that mint), usdc_mint, usdc_account, read_at}` through the server's RPC, cached 10 s per address. Read rate limit per IP |
| `GET /v1/radar/market/:market` | Holders by wallet and side, labelled `veiled_pool`, `market_creator` or `pm_amm_dao`, with totals and the Veiled pool's position |
| `GET /v1/radar/wallet/:wallet` | That wallet's pm-AMM positions with value |
| `GET /v1/health` | RPC, DB, indexer lag and leaves, relayer balance and last relay, market index age, screening, and `tree: {active, next_index, capacity, fill, alarm}` |
| `POST /v1/admin/relayer/pause` | `{paused: bool}` with `Authorization: Bearer $ADMIN_TOKEN` |
| `POST /v1/admin/markets/:market/list` | `{listed?: bool}` (default true) with `Authorization: Bearer $ADMIN_TOKEN`. Returns `{market, record, listed, admin, transaction, recent_blockhash, last_valid_block_height}`: an unsigned legacy `set_market_listed` transaction (base64), fee payer = `Config.admin`. The server never holds the admin key |
| `POST /v1/admin/alts/global` | `Authorization: Bearer $ADMIN_TOKEN`. The relayer creates the global address lookup table (Config's accounts, Treasury, the active tree), pays for it and is its authority; it returns the existing one when there is one. Returns `{address, entries, tables}`. Deployment bootstrap calls it (`scripts/devnet/bootstrap.mts`) |
| `POST /v1/admin/alts/venue` | `Authorization: Bearer $ADMIN_TOKEN`. The same for the venue: its program, VenueConfig and vault in the relayer's lookup table. Returns `{address, entries, tables}` |

`?cluster=mainnet` serves the read-only mainnet index when `MAINNET_RPC_URL` is set.

A relay is checked in this order. Nothing is spent before every check passes.

1. Paused? Is the per-nullifier limit reached? Is `nf1 ≠ nf2`? Is this pair a replay (if so, return the first
   result)?
2. Action, side, reveal and recipient rules. `valid_until` is at least now + 20 s and at most now + 3600 s
   (`valid_until_too_far`). Amounts: `out_amount > fee`
   for BUY, REDEEM and WITHDRAW; `out_amount > 0` for a SELL. The fee payer's balance is above the refuse level.
3. The program is initialized. `fee ≤ max_fee` (`fee_too_high`). The market is a pm-AMM market, registered, with
   USDC collateral. BUY: listed (`market_not_listed`), and `(out_amount − fee) × 10 000 ≤ max_buy_bps × vault USDC`
   (`buy_too_large`). BUY/SELL: not settled, and more than 30 s before the end. SELL: the proceeds exceed the fee. The worst
   case taken is the larger of two values: the quote less `RELAYER_SELL_GUARD_BPS`, and the proof's `min_output`.
   REDEEM: resolved, and the winning side. Venue MKT_CREATE: no account at the market PDA, the PDA of the metadata
   hash, and the hash's text stored with the same outcome count (`metadata_unknown`); with `MARKET_STANDARDS=enforce`
   the text must also have passed the market standards (400 `metadata_not_checked`).
4. Fee ≥ the quote at relay time (capped at `max_fee`), and ≥ the on-chain `min_fee`. With `RELAYER_SOL_USD=pyth`
   the relay is priced at the lowest SOL price quoted in the last 600 s (the quote's `valid_until_suggested`), so a
   price refresh between quote and relay does not turn a proof built on the quote into `fee_too_low`.
5. The root is in the ring of tree `tree_id` (a closed tree's notes stay spendable). Otherwise 400 `unknown_root`
   with a plain message (sync the tree and prove again; nothing was spent): A's SDK re-proves on that code. The
   same code is returned when the simulation fails with the program's `UnknownRoot`. Both nullifiers are unspent
   (index and PDA). If the active tree is full, the relayer rolls it over first.
6. The Groth16 proof verifies for the statement the program will rebuild (`circuits/build/verification_key.json`).
7. WITHDRAW: `origin_out == origin(recipient)`, and the recipient passes screening (attestation instruction).
8. The pair is claimed, then: ATAs if needed (budgeted), lookup table, simulation (a failure is a 422 with the
   program error, and the notes stay unspent), send, rebroadcast, confirm, notify the indexer. BUY and SELL keep
   `RELAYER_CU_LIMIT`: pm-AMM's accrual cost depends on the second the transaction lands in, so a simulation cannot
   size them. Other transactions get the simulated CU +15%.

## Ops runbook

- **Relayer fees and reimbursement** (§12 F-01). Every relay fee is paid into Treasury USDC by the program; the
  relayer receives nothing on chain and pays the SOL (transaction fees, nullifier and token-account rent, lookup
  tables, tree rollovers). The operator is reimbursed off-chain from Treasury:
  1. Each period, total the relayer's spend from its transactions (the fee payer's SOL history, or the relay rows
     plus `network_cost_usdc` from quotes) and the fees Treasury took in (`Withdrawn` / `Leaves` events or the
     Treasury USDC balance change).
  2. The admin (multisig) pays the operator with `withdraw_treasury` to the operator's USDC account, for at most
     the fees collected in that period, and records the transaction signature.
  3. A fee floor (`RELAYER_MIN_FEE`, the on-chain `min_fee`) and the fee ceiling (`max_fee`, timelocked) bound
     what a user pays; when the network cost is above `max_fee`, the relayer charges `max_fee` and absorbs the
     difference rather than refusing an exit.
  4. Fees are priced at Pyth's SOL/USD (`RELAYER_SOL_USD=pyth`), so `max_fee` must cover the account-creating
     actions: at 0.2 USDC the relayer refuses MKT_CREATE above SOL $32.89, PARLAY_BUY above $46.38 and
     EVIDENCE_COMMIT above $49.75; at 1 USDC (the program's ceiling) above $164.47, $231.90 and $248.76. Raise it
     before switching to `pyth`: `node scripts/devnet/run.mjs veiled-admin propose-fees 0.01 1`, wait
     `CONFIG_TIMELOCK` (600 s devnet, 72 h mainnet), then `veiled-admin apply` (`veiled-admin status` shows the
     pending change; `--dry-run` prints the instruction without the key).
- **Tree rollover** (§12 F-02). Each tree holds 2^20 leaves; inserts go to the active tree, and a closed tree's
  notes stay spendable (proofs name their tree in `tree_id`).
  - `GET /v1/health` shows `tree.fill`; at 75 % `tree.alarm` turns true, health is `degraded`, and an `ALERT
    active tree is 75 % full` line is logged once.
  - The relayer checks every `RELAYER_TREE_CHECK_SEC` (and on relays). In the last `ROLLOVER_MARGIN` (131,072)
    leaves it sends one transaction of 7 × `advance_tree(active + 1)` (permissionless, ~0.47 SOL of rent from the
    fee payer); the log line is `tree rolled over` with the signature. Without the SOL it logs `ALERT tree rollover
    needs SOL` and retries on the next check. Anyone can send the same transaction; a duplicate is a no-op.
  - If the active tree fills before a rollover lands, deposits fail and relays wait for the rollover (503
    `tree_full`, retryable).
- **List an external market** (§12 F-05). Registration (`POST /v1/markets/:market/register`) creates the record
  with `listed = false`: SELL and REDEEM work, BUY is refused (`market_not_listed`). After vetting the market:
  1. `curl -XPOST -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d '{"listed":true}' $API/v1/admin/markets/<market>/list`
  2. Sign `transaction` (base64, legacy) with `Config.admin` (the multisig: import it into the multisig UI, or sign
     with the admin keypair offline) and send it. `{"listed": false}` delists the same way.
  3. `GET /v1/markets` shows `listed: true` once it lands (the index refreshes every `MARKETS_REFRESH_SEC`).

- **Refill the fee payer.** Health shows `relayer.balance_sol`, and `low_balance` turns true below
  `RELAYER_ALERT_SOL`. An `ALERT` log line and the webhook fire once per crossing.
  - Below `RELAYER_REFUSE_SOL`, relays get 503 `relayer_underfunded`.
  - To refill: `solana transfer <fee_payer from /v1/config> <SOL>`. No restart is needed.
- **RPC rate limits** (seen on the public devnet endpoint: "429 Connection rate limits exceeded"). The sender
  retries `getLatestBlockhash` and `simulateTransaction` (4 attempts, 0.5/1/2 s apart). Once a transaction is sent,
  it keeps polling its status through RPC errors until the timeout or blockhash expiry. A relay or registration
  still rate-limited before sending gets 503 `rpc_unavailable`; nothing was sent, so the client retries. The fix is
  a dedicated RPC (`RPC_URL`), or a longer `MARKETS_REFRESH_SEC`: the market index scans every pm-AMM market.
- **Pause relaying** (incident, or a bad program upgrade):
  `curl -XPOST -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d '{"paused":true}' $API/v1/admin/relayer/pause`.
  - To make it persist across restarts, set `RELAYER_PAUSED=true`.
  - Pausing deposits is on-chain (`set_deposits_paused`, by the guardian or the admin).
- **Rotate the relayer key.**
  1. `keygen` a new key and fund it.
  2. Point `RELAYER_KEYPAIR_PATH` at it and restart.
  3. Sweep the old key's SOL.

  Proofs stay valid (the fee account is Treasury, not the relayer). Lookup tables are owned by the old key: the new
  key creates new ones (old tables keep working read-only).
- **Rotate the screening key.**
  1. `keygen`.
  2. `propose_config { screening_signer }` on-chain (admin). Until `apply_config` (after `CONFIG_TIMELOCK`: 0 s
     localnet, 600 s devnet, 3 days mainnet) the program accepts both the old and the new signer.
  3. Swap `SCREENING_KEYPAIR_PATH` and restart any time in that window, then `apply_config`.
- **Rotate `RANGE_API_KEY` or `ADMIN_TOKEN`.** Change the environment variable and restart.
- **Indexer stuck or suspicious** (`health.indexer.lag_slots` grows, or an `ALERT` line appears).
  - Events are decoded by the SDK's `eventsFromTransaction` (B's decoder, the one wallets use). Tree events are
    `emit_cpi!` self-CPIs read from inner instructions, so the 10 KB log cap cannot hide a leaf.
  - A truncated log raises `ALERT logs truncated …`, because a `MarketRegistered` or `ConfigChanged` event may be
    missing. Market records and Config are read from chain anyway.
  - `ALERT nullifier cross-check failed` means the events and the `transact` instruction disagree. The events are
    kept; report it to the program team.
- **Registration budget.** Each relayer-paid registration locks about 0.0055 SOL of rent (the record plus 2 pool
  token accounts). The hourly cap is `RELAYER_REGISTRATIONS_PER_HOUR`. Raise it for a launch, or set it to 0 to
  stop paying for registrations.
- **Launch proposal budget.** Each proposal through `POST /v1/venue/launches` locks about 0.0022 SOL of rent (the
  Launch account), and its graduation another 0.0042 (the Market, paid by the keeper). The daily cap is
  `RELAYER_LAUNCH_PROPOSALS_PER_DAY`; set it to 0 to stop proposing. A proposal that breaks a standard after all is
  hidden with `VENUE_HIDDEN_MARKETS` (its pledges are then refused) and cancelled with `cancel_launch`.
- **Reorgs.** Rows are written at `confirmed`. The finalize sweep promotes them, and rolls back a transaction the
  cluster dropped (an `ERROR` line names it). Leaves after a rollback are re-served when the replacement lands.
- **Back up** the Postgres database. Everything in it can be rebuilt from chain, except relay bookkeeping
  (idempotency records and the ALT list), and that can be rebuilt too: the ALTs are on-chain, owned by the fee payer.

## Reused from `backend/` (the NEAR/Aleo version)

- `clientIp` (X-Forwarded-For with a trusted-proxy count) and the sliding-window limiter, from
  `backend/src/relay-guards.ts`. See `src/util/rate-limit.ts`.
- Checking the proof off-chain before spending gas and rate-limiting per nullifier, from
  `backend/src/near-relayer.ts`.
- Everything else (pm-AMM index, Radar, indexer, ALTs, Solana relayer) is new: the NEAR and Aleo backends have no
  equivalent.

Layout: `src/app.ts` (routes), `src/wiring.ts` (components from config), `src/markets/`, `src/indexer/`,
`src/relayer/`, `src/screening/`, `src/veiled/` (IDL-driven program view), `src/venue/` (venue state and views,
quotes, oracles, launches, market standards, evidence pots), `src/db/`. Integration notes for the other workstreams
are in `NOTES.md`; the venue's in `VENUE-REPORT.md`.
