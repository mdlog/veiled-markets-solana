# Venue services report (W6): relayer actions 5–11, indexer, `/v1/venue/*`, metadata, IDL sync

Branch `port/services`. Nothing is committed and nothing is deployed. The brief is
`briefs/services-venue.md` and the design reference is `docs/solana/NEAR-PORT.md` §2.1–2.4.

## 1. What changed

| Area | Files |
| --- | --- |
| IDL sync | `solana/scripts/sync-sdk-idl.sh` now writes `idl.ts` and `venue-idl.ts`. Regenerated: `solana/idl/veiled.{json,ts}` and `veiled_errors.ts`. New: `solana/idl/veiled_venue.{json,ts}` and `veiled_venue_errors.ts`. |
| SDK `program/` | New `venue-idl.ts`. New `venue-events.ts` with `decodeVenueEvent` and `parseVenueEvents`; unknown events come back raw, never thrown. `instructions.ts`: `TransactParams.venue` fills accounts 24–27 for actions 5–11. `transaction.ts`: `venueLookupTableAddresses()`. `index.ts` exports all of these. |
| SDK `api/` | `types.ts`: the venue wire types, new `QuoteResponse` fields (`venue_fee`, `creates_market_account`, `cu_limit`) and new `ConfigResponse` fields (`venue_*`). `client.ts`: `venueMarkets`, `venueMarket`, `venueQuote`, `postVenueMetadata`, `venueMetadata` and `adminVenueAlt`; `quote()` now takes any `side`. |
| API: venue | New `src/venue/program.ts` (IDL coder, PDAs, decoders, constants), `state.ts` (VenueConfig, Market reads, Market rent), `quote.ts` (venue math rules, which mirror `market_ops.rs`), `metadata.ts` (validation, canonical bytes, hash) and `view.ts` (wire views). |
| API: relayer | New `src/relayer/venue.ts`: shape and chain checks, `checkVenueMarket`, `VENUE_ERRORS`. Changed: `relayer.ts` (venue branch, accounts, `__venue__` lookup table, quotes, `prepareVenue`), `fees.ts` (`cuLimit`, `marketRentLamports`), `sender.ts` (`VENUE_CU_LIMITS`, `cuLimitFor`) and `request.ts` (action 1..11, side 0..4). |
| API: indexer and DB | `indexer/parse.ts` (venue rows, `MINTING` covers 5–11), `indexer/indexer.ts` (`address`, `cursorPrefix` and `venueProgramId` options), `db/migrations.ts` (migration 5), `db/repository.ts` (venue rows, rollback, metadata, trades, stats). |
| API: app and config | `app.ts` (`/v1/venue/*`, `/v1/config` venue fields, `/v1/quote` venue actions, `POST /v1/admin/alts/venue`, metadata rate limit), `config.ts` (`VENUE_PROGRAM_ID`, `VENUE_REFRESH_SEC`, `RATE_METADATA_PER_MIN`), `wiring.ts` (venue state, a second indexer on the venue address), `sdk.ts` (re-exports). |
| Tests | New: `test/relayer-venue.test.ts`, `test/indexer-venue.test.ts`, `test/venue-api.test.ts`, `test/helpers/venue-env.ts`. Changed: `test/program.test.ts` (a new pin of the transact account order) and `test/relayer.test.ts` (see §9). |
| Dependencies | `@types/bn.js@5.2.0` added as an exact devDependency (see §9). |

## 2. Endpoints

Wire fields are snake_case, like every other endpoint in this service. Where the brief says `marketId`,
`marketPda` or `venueProgram`, the wire uses `market_id`, `market_pda` and `venue_program`. The metadata
document keeps its camelCase keys, because the hash is computed over those exact keys.

Amounts are decimal strings and times are unix seconds. The errors follow the shape
`{"error":{"code","message","details?"}}`. The examples below are real output: the app was run over
the test fakes on 2 outcomes with 100 USDC per outcome.

### POST /v1/venue/metadata

- Rate limit: per IP, `RATE_METADATA_PER_MIN` (default 10). Refused requests count against it.
- Body limit: 8 KB.
- Response: `201` when the document is stored, `200` when the same document was already stored.

Request:

```json
{"question":"Will SOL close 2027 above $300?","outcomeLabels":["Yes","No"],"description":"Coinbase SOL-USD daily close on 2027-12-31.","category":3,"resolutionSource":"https://www.coinbase.com/price/solana"}
```

Response (`201`):

```json
{"hash":"ffae09d18f5810e80ee85ae216369c56092f9af9248b59ce54096e80c6c123c8","market_id":"6055492673345758152","market_pda":"8VyovkTE6xkZyAhq1JyS1j7RZE1saBazCBCgzvYftznM","created":true,"bytes":207}
```

**Schema.** The schema is strict. Unknown keys are refused, and every refusal is `400 bad_metadata` with
`details.field`.

| Key | Rule |
| --- | --- |
| `question` | 1–300 characters. |
| `outcomeLabels` | 2–4 labels, distinct ignoring case, 1–64 characters each. |
| `description` | 0–2000 characters. It may contain `\n`. |
| `category` | An integer, 1–8. These are the create page's categories. |
| `resolutionSource` | 1–500 characters. |
| `imageUrl` | Optional. `https://` or `ipfs://`, at most 512 characters. |

Strings must already be trimmed, in Unicode NFC, and free of control characters and bidi overrides.

**Canonical form and hash.** The server never rewrites a document. It validates the document, then
canonicalises it exactly as the SDK's `metadataBytes` does (keys sorted, no whitespace, UTF-8). The hash
is the SDK's `metadataHash` over those bytes. A client can therefore compute the hash before it posts,
and the client's proof and the server's store agree by construction.

**Size.** If the canonical bytes exceed 4096, the response is `413 metadata_too_large`.

**Images.** `imageUrl` is stored, but clients should not fetch it on a viewer's behalf. NEAR-PORT R-13
keeps keyword thumbnails only.

### GET /v1/venue/metadata/:hash

The hash is 64 hex characters, with or without `0x`. It returns:

```json
{"hash":"ffae…c8","market_id":"6055492673345758152","market_pda":"8Vyo…znM","metadata":{…},"created_at":1796225528634}
```

`created_at` is in milliseconds. Errors: `404 metadata_not_found`, `400 bad_input`.

### GET /v1/venue/markets

Query parameters: `status`, `category`, `listed`, `limit` and `offset`.

- `status`: `active`, `closed`, `resolved`, `cancelled`, `pending_resolution`, `pending_finalization` or `disputed`.
- `category`: 1–8.
- `listed`: `true` or `false`.
- `limit`: 1–200, default 50.

**Where the data comes from.** The markets are the live Market accounts. They are read with
`getProgramAccounts` and a memcmp filter on the Market discriminator, cached for `VENUE_REFRESH_SEC`.
Metadata is joined by hash from the store. A market without metadata has `listed:false` and
`metadata:null`: it is "unlisted" and shows on-chain data only. `volume` comes from the indexed trades.

**Ordering.** Newest first.

Response:

```json
{"updated_at":1796225528,"count":1,"offset":0,"limit":1,"markets":[{"market":"7cRP…qWiU","market_id":"424242","n":2,"status":"active","winner":null,"listed":true,"metadata_hash":"ffae…c8","metadata":{…},"prices":[0.5,0.5],"reserves":["100000000","100000000"],"total_lp":"100000000","collateral":"100000000","close_ts":4000000000,"resolution_deadline":2000775800,"created_at":1800000000,"resolved_at":null,"trades":"1","volume":"0"}]}
```

### GET /v1/venue/markets/:id

`:id` is a decimal market id or the Market PDA. The account is read fresh. The response is the summary
above plus these fields:

- `outcome_collateral`, `outcome_shares`, `trader_collateral`;
- `fees` (the accrued pots), `refunds_owed`;
- `voting_deadline`, `dispute_deadline`;
- `trading_open`: status ACTIVE and before `close_ts` minus the margin;
- `max_buy`: `max_buy_bps` of the reserves;
- `venue`: fee bps, `min_trade`, `min_liquidity`, `max_buy_bps`, the pause bits, `winner_claim_priority`;
- `recent_trades`: the last 20, from the indexer.

Errors: `404 market_not_found`, `404 not_a_venue_market`, `400 bad_input`.

### GET /v1/venue/quote

Query parameters: `market`, `action`, `amount`, `outcome?` and `slippage_bps?`.

- `market` is an id or a PDA.
- `action` is `buy`, `sell`, `redeem`, `refund`, `lp_add` or `lp_withdraw`.

**What it computes.** The quote reads the live Market account, never the indexer, and computes with
`packages/sdk/src/venue/math.ts` under the rules of `market_ops.rs`.

**What `amount` means.** It is what enters the venue: USDC, shares or LP units.

**Relayer fee.** It is not included here. `/v1/quote` with `mkt_*` or `lp_*` gives the relayed figures.

**Refusals.** A pause, or a trade at close time, is refused with the same codes the relayer uses.

Response for `action=sell&outcome=1&amount=4000000`:

```json
{"market":"7cRP…qWiU","action":"sell","outcome":1,"amount_in":"4000000","out":"1920602","gross":"1980002","min_output":"1960201","slippage_bps":100,"fees":{"protocol":"19800","creator":"19800","lp":"19800"},"prices_before":[0.5,0.5],"prices_after":[0.49,0.5099],"avg_price":0.48015}
```

For a sale, `min_output` binds `gross`, the USDC released before the venue's fees. For a buy it binds the
shares, and for LP add the LP units. For redeem and refund it is `0`.

Example error:

```json
{"error":{"code":"bad_side","message":"outcome must be 1..2 for this market","details":{"n":2}}}
```

### GET /v1/quote with a venue action

`action` may now be `mkt_buy`, `mkt_sell`, `mkt_redeem`, `mkt_refund`, `lp_add`, `lp_withdraw` or
`mkt_create`.

- `amount` is the proof's `out_amount`.
- `side` is the outcome. It is ignored for the LP actions.
- `mkt_create` takes no market.

New fields: `venue_fee`, `creates_market_account` and `cu_limit`. `pmamm_fee` is `"0"`.

Example for `mkt_buy`, `side=1`, `amount=5000000`, at `sol_usd` 0:

```json
{"action":"mkt_buy","expected_output":"9552409","min_output":"9456884","relayer_fee":"10000","venue_fee":"99800","network_rent_lamports":"1893120","network_fee_lamports":"11000","creates_market_account":false,"buy_cap":"20000000","cu_limit":300000,…}
```

### /v1/config

New fields:

```json
{"venue_program":"8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos","venue_config":"fS5RpBUikiyLWo1ZCQ252aFmN3ix1bU4zJyVYNiejgB","venue_vault":"C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz","venue_alt":null,"venue_deployed":true}
```

They are optional in the SDK type, so a client can still read an older server.
`web/tests/unit/data-layer.test.ts` builds a `ConfigResponse` literal without them; optional fields
keep it valid. The `web` type check was not run here, because the worktree's `web` has no node_modules.

### POST /v1/admin/alts/venue

Requires the Bearer `ADMIN_TOKEN`. It puts the venue program, VenueConfig and vault in the relayer's
lookup table, creating or extending the table as needed. It returns `{address, entries, tables}`.

### When the venue is off

Set `VENUE_PROGRAM_ID=none` to turn the venue off. Every `/v1/venue/*` route then answers
`503 venue_disabled`, and so do relays and quotes of actions 5–11.

## 3. Relayer rules per action

**Order of checks.** Everything below is checked before proof verification and before any SOL is spent:

1. Shape checks (`checkVenueShape`).
2. VenueConfig (`503 venue_not_initialized` if it does not exist).
3. The market read fresh, then `checkVenueMarket` and the venue math (`checkVenueChain`).
4. The fee.
5. Root and nullifiers.
6. The ext hash and public signals.
7. The Groth16 check.

**What the venue relay binds.**

- The ext market is the venue PDA. For action 11 it is the new market's PDA.
- The ext recipient is the metadata hash on action 11, and empty otherwise.
- The proof's kind, asset and sub follow V1: 5/9/11 → (1, 1, 0); 6/7/8 → (6, market id, side); 10 → (3, market id, 0).

**Instruction accounts.** The instruction takes accounts 24–27: the venue market (writable), the venue
program, VenueConfig (writable) and the vault (writable). The pm-AMM accounts, `recipient_usdc` and the
instructions sysvar are set to the program-id sentinel.

| Action | Shape checks (400) | Chain checks (400 unless noted) |
| --- | --- | --- |
| all 5–11 | `reveal_origin=0` and `origin_out=0` (`bad_reveal`); `mint_owner_blind≠0` (`zero_mint_blind`) | VenueConfig exists (`503 venue_not_initialized`) |
| 5–10 | recipient is zero (`unexpected_recipient`); `market` is given (`market_required`) | The account exists (`market_not_found`). It is owned by the venue, decodes as a Market, and sits at the PDA of its id (`not_a_venue_market`). `side ≤ n` (`bad_side`). |
| 5 MKT_BUY | side 1..4; `out > fee` (`bad_amount`) | Not paused for trading (`venue_paused`). ACTIVE and `now < close_ts − margin` (`market_closed`). `amount_in = out − fee`. `amount_in ≥ min_trade` (`below_min_trade`). `amount_in·10⁴ ≤ max_buy_bps·Σreserves` (`buy_too_large`, with `max_amount_in`). shares ≥ `min_output` (`slippage_exceeded`). |
| 6 MKT_SELL | side 1..4; `out > 0` | Not paused, ACTIVE, before close (as for buy). Released USDC ≥ `min_trade`. Credits ≥ released (`insufficient_collateral`). gross ≥ `min_output` (`slippage_exceeded`). The worst-case net, `max(min_output − fees, quote less sellGuardBps)`, must be > fee (`proceeds_below_fee`). |
| 7 MKT_REDEEM | side 1..4; `min_output = 0` (`bad_min_output`) | RESOLVED (`market_not_resolved`). side = winner (`losing_side`). shares and credits ≥ q (`insufficient_collateral`). payout > fee (`proceeds_below_fee`). |
| 8 MKT_REFUND | side 1..4; `min_output = 0` (`bad_min_output`) | CANCELLED (`market_not_cancelled`). Pro-rata refund > 0, credits ≥ refund, refund > fee. |
| 9 LP_ADD | side 0 (`bad_side`); `out > fee` | Not LP-paused, ACTIVE, before close. `amount_in ≥ min_liquidity` (`below_min_liquidity`). LP units ≥ `min_output`. |
| 10 LP_WITHDRAW | side 0; `out > 0` | RESOLVED: only after `resolved_at + winner_claim_priority` (`lp_withdraw_locked`, with `opens_at`), and the pool is `lpPoolResolved`. CANCELLED: the pool is `lpPoolCancelled(credits, refunds_owed)`. Otherwise `market_not_settled`. Then out ≥ `min_output` and out > fee. |
| 11 MKT_CREATE | side n = 2..4 (`bad_outcome_count`); recipient = the non-zero metadata hash (`metadata_hash_required`); `out > fee` | `market`, if given, = `marketPda(assetIdFromHash(recipient))` (`bad_market_pda`). Not create-paused. The metadata was posted (`metadata_unknown`; NEAR-PORT §2.2) and its label count = n (`metadata_outcome_mismatch`). Times come from `unpackCreateTimes(min_output)`: `close ≥ now + 3600 + margin`, `close ≤ now + 366 d`, and `deadline − close` in [2·vote_window + dispute_window, 90 d] (`bad_create_times`, with details). `out − fee ≥ min_liquidity`. No account at the PDA (`market_exists`). The fee covers the rent (§4). |

**Pauses.** Exits are never paused (D-8): redeem, refund and LP withdraw pass a fully paused venue.
This is tested.

**Simulation failures.** These map through `VENUE_ERRORS`: the venue's Anchor names plus `veiled`'s
venue errors, for example `Slippage` → `slippage_exceeded` and `TradingOpen` → `lp_withdraw_locked`.

**Quotes match relays.** `/v1/quote` applies the same market, pause and close-time rules, so a quote
never promises what the relay refuses.

## 4. Fees

Policy defaults:

- `RELAYER_FEE_MARGIN_BPS` 2000;
- priority 20,000 µlamports/CU;
- `RELAYER_MIN_FEE` 10,000;
- on-chain `min_fee` 10,000;
- the venue CU limit is 300k; the pm-AMM default is 1.2M.

Rent figures:

- Nullifier rent is 2 × 946,560 lamports.
- Market rent is 4,176,000 lamports: 472 B, read from the cluster with `getMinimumBalanceForRentExemption(472)` and cached for 1 h.

| Action | Lamports (sig + priority + rent) | Fee at `sol_usd` 0 (devnet) | Network cost at `sol_usd` 150 | Fee at `sol_usd` 150 |
| --- | --- | --- | --- | --- |
| 5–10 | 5,000 + 6,000 + 1,893,120 = 1,904,120 | 10,000 (floors) | 285,618 | 342,742 |
| 11 MKT_CREATE | 5,000 + 6,000 + 1,893,120 + 4,176,000 = 6,080,120 | 10,000 (floors) | 912,018 | 1,094,422 → capped at `max_fee` 1,000,000 |
| 1–4 (for comparison) | 5,000 + 24,000 + 1,893,120 = 1,922,120 | 10,000 | 288,318 | 345,982 |

**Caps.** Every fee is capped at `max_fee`, so exits are never priced out. On MKT_CREATE the cap may cut
the margin, but never the network cost. If the network cost alone, rent included, is above `max_fee`,
the relayer refuses to create (`503 create_fee_above_max`, from both the quote and the relay).

**Where that limit falls.** With the 1 USDC ceiling, the relayer stops creating markets above about
**SOL = $164.47**, where 6,080,120 lamports cost 1 USDC. Section 8 lists the options.

**Devnet.** On devnet (`sol_usd` 0) the relayer charges only its floors, as for every other action.
There the Market rent is SOL the operator does not recover.

## 5. Compute units

The limits are set in `sender.ts` (`VENUE_CU_LIMITS`). Venue actions are simulated, then sent at the
simulated cost plus 15% (`tune: true`), so the limit mostly sizes the priority fee.

| Action | Limit | Measured (LiteSVM, solana/tests perf, program report) |
| --- | --- | --- |
| 5 MKT_BUY | 300,000 | 224,582 |
| 6 MKT_SELL | 300,000 | 237,761 |
| 7 MKT_REDEEM | 300,000 | not measured: no FPMM math, no account creation |
| 8 MKT_REFUND | 300,000 | not measured: one multiply and divide |
| 9 LP_ADD | 300,000 | 222,844 |
| 10 LP_WITHDRAW | 300,000 | not measured: one multiply and divide |
| 11 MKT_CREATE | 300,000 | 223,887 |

## 6. Transaction sizes

Each size was measured on the real v0 transaction that `TxSender.build` produces from the relayer's
instructions: compute budget plus `transact`, signed by the payer.

The lookup table is the one the relayer asks for. It holds the global entries, the venue program,
VenueConfig, the vault and the active tree. The nullifier PDAs and the venue Market stay static: there is
one Market per market, and MKT_CREATE's does not exist yet.

| Action | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Bytes | 960 | 960 | 960 | 960 | 960 | 960 | 960 |

The limit is 1232 B, which leaves 272 B of headroom. The program report measured 951 B with two tables;
this design uses one combined table.

## 7. New tables (migration 5, `venue`)

| Table | Key | Content |
| --- | --- | --- |
| `venue_markets` | `market` | From MarketCreated: id, n, `metadata_hash` (indexed: the metadata join), `close_ts`, `resolution_deadline`, liquidity, lp, slot, `block_time`, signature. |
| `venue_trades` | `(signature, ord)` | From MarketTraded: market, outcome, direction (1 buy, 2 sell), usdc, shares, reserves after (JSON), fee protocol/creator/lp, slot, `block_time`. |
| `venue_liquidity` | `(signature, ord)` | From LiquidityChanged: added, usdc, lp, `total_lp`, reserves. |
| `venue_outcomes` | `(signature, ord)` | From Resolved (winner, `resolved_by`) and Cancelled. |
| `venue_events` | `(signature, ord)` | Every venue event in order, known or not. Name, known flag, market, data as JSON. Unknown events keep their raw hex and are named `Unknown`, or `Unknown:<IdlName>` when a known discriminator fails to decode. This is where Voted, Disputed, TurboBet and the other later events land until the SDK decodes them. |
| `venue_metadata` | `hash` | The posted canonical JSON, `market_id`, market PDA, category, `created_at`. |

**Rollback.** `rollbackTx` covers the five transaction tables. `venue_metadata` is not transaction data,
so a rollback leaves it.

**How events are decoded.** Venue events are decoded only from `Program data:` lines printed while the
venue is the innermost program. A forged line, printed while another program is running, is ignored;
this is tested.

**Where events come from.** A second indexer instance walks the venue address with cursors
`venue:confirmed` and `venue:finalized`, for the venue's own transactions: admin, close, resolve and
cancel. `veiled` transactions that CPI into the venue are seen by both indexers and stored once, because
the `txs` table is keyed by signature.

**Leaves decoding.** `veiled` Leaves decoding records the minted amount for actions 5–11.

## 8. Deploy

Run these steps in order.

1. **IDL sync.** Run `solana/scripts/sync-sdk-idl.sh` after the final `anchor build` of both programs.
   The committed `veiled.json` already includes the venue accounts; `program.test.ts` pins their order and
   checks the SDK copy against `solana/idl`.
2. **API rebuild.** In `services/api`, run `npm ci` (it now includes `@types/bn.js`), then
   `npm run build`. Migration 5 runs on start.
3. **Program upgrade.** Extend the `veiled` program account by at least 38,912 B, then upgrade `veiled`
   (the program report's figures). Deploy `veiled_venue` (about 1.22 SOL) and initialize it.
4. **Restart.** Restart the API with `VENUE_PROGRAM_ID` (the default is
   `8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos`; `none` turns the venue off). The venue indexer then
   backfills the venue's history from its first signature.
5. **Lookup table.** Run `POST /v1/admin/alts/venue` with `Authorization: Bearer $ADMIN_TOKEN` to put the
   venue program, VenueConfig and vault in the relayer's table. Otherwise the first venue relay does it,
   and that relay waits for the extension. `/v1/config` then shows `venue_alt`.

Optional settings: `VENUE_REFRESH_SEC` (default 10), `RATE_METADATA_PER_MIN` (default 10).

**Decisions for the program owner or operator:**

- **Fee ceiling and MKT_CREATE.** With `MAX_FEE_CEILING` = 1 USDC, MKT_CREATE becomes unrelayable
  (`create_fee_above_max`) once SOL is above about $164. The options are:
  - raise the ceiling or `max_fee`;
  - recover the Market rent elsewhere, for example by closing the Market account after it settles;
  - accept a subsidy, which needs a code change: today the relayer refuses rather than pay out of pocket.
- **Pre-funded Market PDA (program finding).** `veiled_venue::create_market` uses
  `system_program::create_account`, which fails if the PDA already holds lamports. Metadata is posted,
  and therefore public, before the create. Anyone can send 1 lamport to the future Market PDA and block
  that market for good. The relayer refuses early with `market_exists`. A fix in the program would be to
  transfer the missing rent, then `allocate` and `assign`.

## 9. Notes and deviations

- **`@types/bn.js`.** `npm run typecheck` failed before any change, with TS7016 (`bn.js` has no types;
  the main checkout fails the same way). `@types/bn.js@5.2.0` was added as an exact devDependency, using
  the build cache npm cache. npm replaced the worktree's `services/api/node_modules` symlink (to
  `c/services-api/node_modules`) with a real directory.
- **`test/relayer.test.ts`.** The malformed-body test used `action: 5` as an invalid action. Action 5 is
  now MKT_BUY, so the test now uses 12 and 0 for `/action/`, and side 5 for `/side/`. No assertion was
  removed.
- **snake_case.** The wire uses snake_case (see §2).
- **Venue fields are optional in the SDK types.** The `ConfigResponse` venue fields are optional in the
  type; the server always sends them.
- **Metadata is required before a create.** The relayer refuses MKT_CREATE for a hash nobody posted, as
  NEAR-PORT §2.2 requires. A client calls `postVenueMetadata(doc)` first. It then plans with
  `create: {metadataHash, closeTs, resolutionDeadline}` and `minOutput: 0n`, and passes the returned
  `market_pda` as `market` to `toRelayRequest`.
- **Postgres not run.** Migration 5 uses portable SQL. The Postgres repository suite is skipped here
  because no `TEST_DATABASE_URL` is set.
- **SDK owner.** No change to SDK code outside `api/` and `program/` was needed. `packages/sdk/test` is
  untouched.

## 10. Test counts (observed)

| Suite | Result |
| --- | --- |
| `services/api`: `npm run typecheck` | pass |
| `services/api`: `npm test` | 13 files, **259 passed**, 10 skipped |
| `services/api`: `npm run build` | pass |
| `packages/sdk`: `npx tsc --noEmit` | pass |
| `packages/sdk`: `npx vitest run` | 8 files, **93 passed** |

The 10 skipped tests are the Postgres repository suite, which needs `TEST_DATABASE_URL`.

Before this work, `npm test` ran 207 passed and 10 skipped. That makes 52 new tests:

| File | Tests | What they cover |
| --- | --- | --- |
| `relayer-venue.test.ts` | 27 | Each action with a real proof; transact compared with the SDK's builder; CU, ALT and size; create rent; every refusal code |
| `venue-api.test.ts` | 15 | Metadata parity, size and idempotency; markets; detail; quote parity with SDK math; config; client methods |
| `indexer-venue.test.ts` | 9 | Every Stage 1 event; actions 5–11 minted amounts; unknown and forged events; tables and rollback; the venue indexer |
| `program.test.ts` | 1 | The transact account order pin |
