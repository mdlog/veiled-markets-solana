# Venue services report (W6): relayer actions 5–11, indexer, `/v1/venue/*`, metadata, IDL sync

> Record of the venue services workstream (2–6 Dec 2026), kept as written. The API as it is now is described
> in [README.md](README.md).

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
| `decidesAt` | Optional. The earliest moment the result can be final under the rules and shown by the source, as ISO 8601 UTC to the second (`2026-12-07T12:00:00Z`; any other form is refused). The hosted AI resolver and the team voters cast no vote before it. It is part of the hashed document, so the market's `metadata_hash` binds it. `MKT_CREATE` and a launch proposal are refused (`bad_create_times`, reason `decides_before_close` or `decides_too_late`) when it is before `close_ts` or less than 3 hours before the resolution deadline. |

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

# Wave 2: resolution stage, turbo rounds, wallet balances

Branch `port/services2`. Nothing is committed and nothing is deployed, and the live API on port 18790 was not
touched. The brief is `briefs/services-wave2.md`.

## W2.1 What changed

| Area | Files |
| --- | --- |
| SDK `program/` | `venue-events.ts` decodes all 23 events of the venue IDL. That covers the markets, the resolution stage (TradingClosed, EarlyCloseSet, Voted, VotesCounted, Disputed, Escalated, CommitteeVoted, CommitteeDecided, CommitteeSet, BondClaimed) and turbo (TurboFeedSet, RoundOpened, RoundSettled, RoundCancelled, RoundClosed, TurboBet, TurboClaimed). Resolved and Cancelled also read their Stage 1 prefix, with the later fields null. Unknown events (ParlayPlaced, ParlaySettled) come back as `Unknown`. A committee vector longer than 15 is refused. New: `VENUE_EVENT_NAMES`, `venueEventSubject`. |
| SDK `api/` | `types.ts`: `VenueResolution`, `VenueVotesResponse`, `VenueHistoryResponse`, `TurboRound(s)Response`, `TurboFeedsResponse`, `WalletBalancesResponse`, plus optional `offset`/`limit` on `MarketsResponse`. `client.ts`: `venueVotes`, `venueHistory`, `venueRounds`, `venueRound`, `turboFeeds`, `walletBalances`, `markets({listed, marketId})`, `venueMarkets({q})`. |
| API: venue | `venue/program.ts`: the action table (`VENUE_ACTION_SPECS`: code, name, whether it spends USDC, which account is the venue account), turbo constants, the TurboRound/TurboFeed/Committee decoders and PDAs, and `requiredVoteBond`/`requiredDisputeBond`. `venue/state.ts`: rounds, feeds, the committee and Pyth prices (each cached). New `venue/pyth.ts`: a `PriceUpdateV2` parser. `venue/view.ts`: the resolution, round, feed, price-point and timeline views. |
| API: indexer and DB | `indexer/parse.ts`: rows for every new event; TurboBet and TurboClaimed reduced to `{round}` in the generic log; `MINTING` now covers 12 and 13. `db/migrations.ts`: migration 6. `db/repository.ts`: inserts, replay-based state for markets and rounds, price points, rollback of every new table, queries. |
| API: relayer | `relayer/venue.ts`: turbo shape and chain checks, `checkTurboRound`, Turbo* errors in `VENUE_ERRORS`. `relayer/relayer.ts`: `quoteTurboAction`; action codes come from the table. `relayer/sender.ts`: CU limits for 12 and 13. `relayer/request.ts`: action range 1..13. |
| API: routes | `app.ts`: the routes in W2.2, `turbo_bet`/`turbo_claim` in `/v1/quote`, the `/v1/markets` filters. `markets/market-index.ts`: the `listed` and `marketId` filters and listed-first order. New `chain/balances.ts`. `wiring.ts` wires the balances reader. |
| Docs | `README.md` route table. |
| Tests | New: `test/relayer-turbo.test.ts`, `test/venue-wave2.test.ts`, `test/fixtures/pyth-sol-usd.base64` (copy of the `veiled-pyth` devnet fixture) and `packages/sdk/test/venue-events.test.ts`. Changed: `test/helpers/venue-env.ts` (TurboRound, TurboFeed and Committee encoders; the fake RPC honours the discriminator filter; raw Market fields), `test/api.test.ts` (two tests), `test/relayer.test.ts` and `test/venue-api.test.ts` (see W2.7). |

## W2.2 Routes

All routes use the read rate limit per IP (`RATE_READ_PER_MIN`), CORS, and the error shape
`{"error":{"code","message","details?"}}`. Every list has a limit. The examples are real output from the
app running over the test fakes; long keys and hashes are shortened with `…`.

### GET /v1/venue/markets (extended) and /v1/venue/markets/:id (extended)

New query parameter: `q`. It searches the question, the description and the outcome labels, ignoring case,
and is cut to 64 characters. `status`, `category`, `listed`, `offset` and `limit` are unchanged.

Every market now has a `resolution` block, and `volume` is counted from the indexed trades of the markets on
the page. The block is built from the live Market account plus VenueConfig. The index supplies only what the
account does not keep (`cancel_reason`). The program moves a market forward only when someone touches it, so
`status` is the stored status; `trading_ended` and the deadlines say what the clock already allows. The
detail route carries the same block.

```json
{"updated_at":1796245652,"count":1,"offset":0,"limit":1,"markets":[{"market":"7cRP…qWiU","market_id":"424242","n":3,"status":"pending_finalization","winner":null,"listed":true,"metadata_hash":"81e5…49e7","metadata":{…},"prices":[0.3333,0.3333,0.3333],"reserves":["100000000","100000000","100000000"],"total_lp":"300000000","collateral":"300000000","close_ts":1796238452,"resolution_deadline":2000775800,"created_at":1999994600,"resolved_at":null,"trades":"1","volume":"9990000","resolution":{"status":"pending_finalization","trading_ended":true,"closed_early":true,"early_close_allowed":false,"close_ts":1796238452,"resolution_deadline":2000775800,"voting_deadline":1796242652,"dispute_deadline":1796249252,"tallies":["3000000","6000000","0"],"total_voters":3,"total_bonded":"9000000","voted_outcome":2,"tie":false,"dispute":null,"escalated_at":null,"committee_deadline":null,"committee_outcome":null,"resolved_by":null,"cancel_reason":null}}]}
```

### GET /v1/venue/markets/:id/votes

`:id` is a PDA or a decimal id.

- `required_vote_bond` is `max(vote_bond, ceil(market_credits × bond_floor_bps / 10 000))`, the program's rule.
- `required_dispute_bond` is `dispute_bond_multiplier × total_bonded`.
- `vote_open` and `dispute_open` apply the stage rules of `votes.rs` to the account as it was last written.
- The committee comes from the Committee account. If that account cannot be read, it comes from the last
  indexed CommitteeSet.
- Votes, the dispute, committee votes, bond claims and the `timeline` of state changes come from the index.
  Votes are public: each one is signed by the voter's wallet.

Errors: `404 market_not_found`, `404 not_a_venue_market`, `400 bad_input`.

```json
{"market":"7cRP…qWiU","market_id":"424242","n":3,"resolution":{…as above…},"required_vote_bond":"3000000","required_dispute_bond":"18000000","vote_open":false,"dispute_open":true,"min_voters":3,"votes":[{"voter":"2RJD…gzmr","outcome":1,"bond":"3000000","first":true,"evidence":"https://example.org/vote-1","signature":"6pc4…Hu6","slot":320,"block_time":1796235972},…],"dispute":{"disputer":"36VA…AKzv","original_outcome":2,"proposed_outcome":1,"bond":"18000000","disputed_at":1796249152,"signature":"BUgu…SRA"},"committee":{"members":["3mg7…dfDz","3qbR…NzYh","3uWi…8KsQ"],"quorum":2,"votes":[{"member":"3mg7…dfDz","outcome":1,"signature":"Dojk…eBC","slot":350,"block_time":1796236002},…],"outcome":null,"deadline":null},"bond_claims":[{"signature":"HJHx…pKF","claimant":"2RJD…gzmr","kind":1,"outcome":1,"bond":"3000000","paid":"9050000","slot":370}],"timeline":[{"event":"TradingClosed","outcome":null,"code":null,"actor":"k7Fa…DfYn","at_ts":1796238452,"deadline":null,"signature":"5f5r…EX5","slot":310,"block_time":1796235962},…]}
```

In this example the index is ahead of the fake account: it already holds the dispute.

### GET /v1/venue/markets/:id/history?limit=&from_slot=

Returns the outcome prices (0..1) after each event that sets them: the creation, then each indexed trade
and each liquidity change, oldest first.

- The creation point is derived from the program's rule (`liquidity / n` reserves per outcome), not
  invented.
- If a trade is indexed before its market's creation, its price point is added when the creation arrives.
- `limit` defaults to 500 and is at most 2000. The newest `limit` points are returned.
- A market that exists on chain but is not indexed returns an empty `points`.

```json
{"market":"7cRP…qWiU","n":3,"points":[{"ts":1800000300,"slot":300,"prices":[0.3333,0.3333,0.3333],"source":"create"},{"ts":1800000301,"slot":301,"prices":[0.2988,0.4022,0.2988],"source":"trade"},{"ts":1800000302,"slot":302,"prices":[0.2988,0.4022,0.2988],"source":"liquidity"}]}
```

### GET /v1/venue/rounds?symbol=&status=&offset=&limit=

- `status` is one of `active`, `resolved` or `cancelled`.
- `limit` is 1–200 (default 50). `offset` is at most 10 000.
- Live rounds come from their TurboRound accounts, read with `getProgramAccounts` on the discriminator and
  cached 5 s. Each account is checked as `load_round` checks it: owner, layout, the PDA of its round id,
  and the asset id of that id.
- Closed rounds, whose accounts are gone, come from the index.
- Newest first.
- `betting_open` applies the relayer's margin. A round read only from the index is never shown as open.

```json
{"updated_at":1796245652,"count":2,"offset":0,"limit":2,"rounds":[{"round":"5FZt…TsKP","round_id":"e4ed…aef","asset_id":"146736155802770159","symbol":"SOL","price_account":"7UVi…jLiE","feed_id":"ef0d…b56d","status":"active","winner":null,"open_ts":1796245592,"close_ts":1796245892,"betting_deadline":1796245832,"close_window":120,"betting_open":true,"open_price":{"price":"15000000000","conf":"7000000","expo":-8,"value":"150","publish_time":1796245591},"close_price":null,"pools":{"up":"5000000","down":"2000000"},"bets":{"up":4,"down":1},"fee_pot":"35175","payout_ratio":null,"claimed":{"up":"0","down":"0"},"paid_out":"0","closed":false,"live":true},{"round":"E6XR…QSeF","status":"resolved","winner":"down",…,"close_price":{"price":"14900000000","conf":"6500000","expo":-8,"value":"149","publish_time":1796245052},"pools":{"up":"3562345","down":"3439506"},"bets":{"up":2,"down":1},"fee_pot":"35183","payout_ratio":2.035714,"claimed":null,"paid_out":null,"closed":true,"live":false}]}
```

Errors: `400 bad_input` (for example `{"error":{"code":"bad_input","message":"status must be one of active, resolved, cancelled"}}`).

### GET /v1/venue/rounds/:id

`:id` is the round PDA or the 64-hex round id. The response is one round, in the same shape as a list
entry. Errors: `404 round_not_found` (not on chain and not indexed), `404 not_a_turbo_round` (another
account, for example `{"error":{"code":"not_a_turbo_round","message":"this account is not a turbo round (not a turbo round account)"}}`),
`400 bad_input`.

### GET /v1/venue/turbo/feeds

Returns the TurboFeed accounts, cached 30 s and sorted by symbol, each with its oracle and the latest price from
its price account, decoded by the account's owner as the program does: a Pyth `PriceUpdateV2` (owner the Pyth
receiver) or a Chainlink Data Feeds `Transmissions` account (owner the chainlink-solana store
`HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`). The price is read through the server's RPC and cached per account:
5 s for Pyth, 1 s for Chainlink (devnet transmits about every 3 s and the app polls each second).

- `oracle` is `chainlink` iff `feed_id` is the 32 bytes of `price_account` (how a Chainlink TurboFeed is configured;
  rounds copy both at open, so round views carry the same `oracle`), else `pyth`.
- Pyth: the parser checks the discriminator and accepts Full and Partial verification (`verification` `full` or
  `partial`). Chainlink: the latest transmission (discriminator, version 2, the live ring), with `price` = the answer,
  `conf` "0", `expo` −decimals, `publish_time` the transmission's timestamp, and `verification` null.
- If the price cannot be read, `price` is null and `price_error` is `missing`, `unknown_oracle` (an owner that is
  neither oracle) or `unparsable` (including a Chainlink account with no round yet).
- `live` (Pyth Hermes) is for Pyth feeds only: Hermes is never asked for a Chainlink feed id, and `live` is null for
  a Chainlink feed.
- `value` is `price × 10^expo` as an exact decimal string.

```json
{"updated_at":1796245652,"feeds":[{"feed":"HWnP…U6Vk","symbol":"BTC","price_account":"8284…mLx5","feed_id":"e62d…5b43","duration":300,"close_window":120,"enabled":true,"price":null,"price_error":"missing"},{"feed":"DtTY…CAA","symbol":"SOL","price_account":"7UVi…jLiE","feed_id":"ef0d…b56d","duration":300,"close_window":120,"enabled":true,"price":{"price":"7220847169","conf":"4538331","expo":-8,"value":"72.20847169","publish_time":1796211180,"age_sec":34472,"verification":"full"},"price_error":null}]}
```

The SOL price above is the real devnet account in `test/fixtures/pyth-sol-usd.base64`.

### GET /v1/wallet/:address/balances

Returns the wallet's SOL in lamports, and its USDC: the cluster's USDC mint (mUSDC on devnet), in raw
units summed over every token account the wallet holds for that mint. Both come from the server's RPC
(`getBalance` plus `getTokenAccountsByOwner`).

- Answers are cached 10 s per address, with at most 10 000 entries. Concurrent reads of the same address
  share one RPC read.
- The route uses the read rate limit, and the address is not logged.
- Errors: `400 bad_input` for an address that is not a key; `503 balances_disabled` when the server has no
  reader.

```json
{"address":"EsH5…HqKS","sol":"2500000000","usdc":"13000000","usdc_mint":"Fj43…JLsWk","usdc_account":true,"read_at":1796245652}
```

### GET /v1/markets (pm-AMM, extended)

New query parameters:

- `listed=true|false` and `registered=true|false` (also `1` and `0`).
- `market_id=<decimal pm-AMM id>`.

Listed markets now come first by default, then live before ended, as before. Paging works on the
filtered list. With no `limit`, every match is returned, as before. The response keeps `count` (the
number of matches) and `markets`, and adds `offset` and `limit`. `bad_input` is returned for a bad
`listed`, `registered` or `market_id`.

```json
{"cluster":"localnet","updated_at":1780647248,"count":3,"offset":0,"limit":1,"markets":[{"address":"8zHW…SQr6","market_id":"130746962042995","name":"Will Predict be hacked by the end of June",…,"status":"live",…,"registered":false,"curated":false,"listed":false,"buy_cap":null}]}
```

### GET /v1/quote with `turbo_bet` or `turbo_claim`

`market` is the TurboRound and `side` is 1 (UP) or 2 (DOWN). `amount` is the note amount the proof
releases: USDC for a bet, the stake for a claim.

```json
{"action":"turbo_bet","market":"F6TE…jaC","side":1,"amount":"10000000","expected_output":"9940050","min_output":"0","slippage_bps":100,"relayer_fee":"10000","pmamm_fee":"0","venue_fee":"49950","network_rent_lamports":"1893120","network_fee_lamports":"11000","network_cost_usdc":"0","relayer_margin_usdc":"10000","creates_token_account":false,"creates_market_account":false,"price_before":null,"price_after":null,"avg_price":null,"max_fee":"1000000","listed":null,"buy_cap":null,"cu_limit":300000,…}
{"action":"turbo_claim","market":"Bz5j…hAo5","side":1,"amount":"1000000","expected_output":"1323333","min_output":"0","relayer_fee":"10000","venue_fee":"0","cu_limit":300000,…}
```

For a bet, `expected_output` is the stake minted: (amount − relayer fee) less the venue's 0.5 %, which is
`venue_fee`. For a claim, it is the payout less the relayer fee. In the claim above, 1 USDC of winning stake
gets 4/3 of the pool. A refusal looks like this:
`{"code":"betting_closed","message":"betting on this round has closed (bets close a fifth of the round before its end)","details":{"betting_deadline":1999998380}}`.

## W2.3 Tables (migration 6, `venue_resolution_turbo`)

Migration 6 is new; no existing migration was changed. It uses portable SQL: `$n` parameters, TEXT for
u64 values, and no comments containing semicolons.

| Table | Key | Content |
| --- | --- | --- |
| `venue_markets` (new columns) | `market` | `status`, `winner`, `resolved_by`, `resolved_at`, `cancel_reason`, `trading_closed`, `closed_ts`, `early_close`, `voting_deadline`, `dispute_deadline`, `voted_outcome`, `total_voters`, `total_bonded`, `disputed`, `escalated_at`, `escalate_reason`, `committee_deadline`, `committee_outcome`, `volume`, `trade_count`; index on `status`. |
| `venue_votes` | `(signature, ord)` | Voted: market, voter, outcome, bond, first, evidence, deadlines, running totals. |
| `venue_disputes` | `(signature, ord)` | Disputed: disputer, original and proposed outcome, bond, `disputed_at`. |
| `venue_committee_sets` | `(signature, ord)` | CommitteeSet: members (JSON), quorum. |
| `venue_committee_votes` | `(signature, ord)` | CommitteeVoted: market, member, outcome. |
| `venue_market_changes` | `(signature, ord)` | TradingClosed, EarlyCloseSet, VotesCounted, Escalated, CommitteeDecided, Resolved, Cancelled: `event`, `outcome`, `code` (by / reason / allowed), `actor`, `at_ts`, `deadline`, the event as JSON. |
| `venue_bond_claims` | `(signature, ord)` | BondClaimed: claimant, kind, outcome, bond, slash share, reward, paid. |
| `venue_prices` | `(signature, ord)` | One price point: market, `source` (create, trade or liquidity), prices in bps (JSON). |
| `venue_rounds` | `round` | RoundOpened (id, asset id, symbol, opener, Pyth account, feed id, open price, times), then status, winner, close price, `cancelled_by_admin`, `pool_up`, `pool_down` (with `pools_slot`), `bets_up`, `bets_down`, `closed`, `swept`, `fee_pot`, `unclaimed`. |
| `venue_round_events` | `(signature, ord)` | RoundSettled, RoundCancelled, RoundClosed for a round. |
| `venue_round_bets` | `(signature, ord)` | One row per bet: `round`, `side`, `slot`. Nothing else. |

TurboFeedSet, TurboClaimed and ConfigChanged stay in the generic `venue_events` log. TurboBet and
TurboClaimed are stored there as `{round}` only.

**State by replay.** A market's or a round's state columns are never patched in place. After every apply
and every rollback, they are recomputed from that subject's indexed events, in (slot, signature, ord)
order. The two indexers (the `veiled` address and the venue address) can therefore store transactions in
any order, and a rollback leaves the state that the remaining events give. Both properties are tested.

The status machine:

- TradingClosed: ACTIVE → CLOSED.
- Voted → PENDING_RESOLUTION.
- VotesCounted → PENDING_FINALIZATION, or DISPUTED on a tie.
- Disputed or Escalated → DISPUTED.
- Resolved → RESOLVED, and Cancelled → CANCELLED. Both are final.

**Rollback.** `rollbackTx` first collects the markets and rounds the transaction touched. It then deletes
the signature from every venue table, old and new, and recomputes those subjects.

## W2.4 Relayer actions 12 TURBO_BET and 13 TURBO_CLAIM

The action table is `VENUE_ACTION_SPECS` in `src/venue/program.ts`. Each row gives the code, the wire
name, whether the action spends USDC, and which account is the venue account. The relayer derives its name
and code maps, the amount rule and the turbo branch from that table. Adding 14–15 means adding a row plus
their chain checks.

**Order of checks.** The order is the same as for 5–11: shape, VenueConfig, the round read fresh, the fee,
root and nullifiers, the ext hash, then Groth16. Everything is checked before any SOL is spent.

**Accounts.** The account list is the same as for 5–11. Account 24 (`venue_market`, writable) is the
TurboRound PDA, followed by the venue program, VenueConfig and the vault. The ext market is the round PDA,
and the market id is the round's asset id.

| Action | Shape checks (400) | Chain checks (400) |
| --- | --- | --- |
| both | side 1 or 2 (`bad_side`); zero recipient (`unexpected_recipient`); `min_output = 0` (`bad_min_output`); `market` given (`market_required`) | Round on chain (`round_not_found`). It is owned by the venue, decodes as a TurboRound, sits at the PDA of its round id, and its asset id is the one of that id (`not_a_turbo_round`). |
| 12 TURBO_BET | `out > fee` (`bad_amount`) | `PAUSE_TURBO` (bit 8) not set (`venue_paused`). Status ACTIVE (`round_not_active`). `now < betting_deadline − margin` (`betting_closed`, with `betting_deadline`; the margin is `RELAYER_MARKET_END_MARGIN_SEC`, default 30). `out − fee ≥ 1000` (`below_min_trade`). The note spent is (1, 1, 0). |
| 13 TURBO_CLAIM | `out > 0` (`bad_amount`) | Never paused. Status RESOLVED or CANCELLED (`round_not_settled`). If RESOLVED, side = winner (`losing_side`). `claimed(side) + stake ≤ pool(side)` (`turbo_overclaim`, with `owed`). The payout (`stake × payout_pool / winning_stake`, or the stake when cancelled) must exceed the fee (`proceeds_below_fee`). The note spent is (4, round asset id, side). |

**Fees.** The fee comes from the min-fee floor (`quoteRelayFee` with the action's CU limit), capped at
`max_fee`. There is no account rent: a bet and a claim create no account besides the two nullifier PDAs.

**Simulation errors.** Program errors from the simulation map by Anchor name:

| Program error | Code |
| --- | --- |
| TurboRoundMismatch | `not_a_turbo_round` |
| TurboRoundNotActive | `round_not_active` |
| TurboBettingClosed | `betting_closed` |
| TurboNotSettled | `round_not_settled` |
| TurboNotWinner | `losing_side` |
| TurboOverclaim | `turbo_overclaim` |
| BadExtra | `bad_min_output` |

| Action | CU limit | Measured (LiteSVM perf, program report) | Transaction size (this test, v0 + one combined table) |
| --- | --- | --- | --- |
| 12 TURBO_BET | 300,000 | 212,160 | 960 B |
| 13 TURBO_CLAIM | 300,000 | 214,001 | 960 B |

The packet limit is 1232 B. The program report measured 951 B with its own table layout.

**Live devnet check.** Four read-only RPC calls, made with the service's own decoders, found:

- the SOL and BTC TurboFeed accounts (`DtTY…CAA` and `HWnP…U6Vk`);
- the keeper's two active rounds, each passing the PDA and asset-id checks, with betting deadline =
  open + 240;
- a Full-verified BTC price.

## W2.5 Privacy

Bets carry no identity, and the server does not make it easier to link two bets or two claims.

- **What the index keeps about a bet:** its round, its side and its slot (`venue_round_bets`). The
  signature is kept only to roll the bet back.
- **What it does not keep:** the bet's amount, fee and stake, and nothing at all about a claim. The generic
  log stores TurboBet and TurboClaimed as `{round}`.
- **Round pools:** only the latest round-wide snapshot is kept, and a settlement or cancel fixes it for
  good.
- **Round routes:** they serve per-side aggregates only (pools, bet counts, fee pot, payout ratio). They
  never serve a signature, a per-bet or per-claim amount, or a list of bets.
- **Tests:** `venue-wave2.test.ts` scans every `venue_*` table, and the JSON of every round route, for the
  bets' amounts, fees and stakes, the claim payout and the bet signatures. It also checks that no key in a
  round view names a signature, nullifier, note, commitment or owner.
- **One known exposure:** `/v1/tree` still shows `minted_amount` for 12 and 13. This copies the public
  Leaves event that wallets read, one note at a time.

## W2.6 Test counts (observed)

| Suite | Result |
| --- | --- |
| `services/api`: `npx tsc --noEmit` | pass |
| `services/api`: `npx vitest run` | 15 files, **297 passed**, 10 skipped (baseline 13 files, 259 passed, 10 skipped) |
| `services/api`: `npm run build` | pass |
| `packages/sdk`: `npx tsc --noEmit` | pass |
| `packages/sdk`: `npx vitest run` | 10 files, **130 passed** (baseline 9 files, 100 passed) |

The 10 skipped tests are the Postgres repository suite, which needs `TEST_DATABASE_URL`.

| File | Tests | What they cover |
| --- | --- | --- |
| `test/relayer-turbo.test.ts` | 12 | Bet and claim relayed with real proofs. The instruction checked against the SDK builder (see W2.7). The round as venue account, CU, the lookup table, size, idempotency. A claim on a fully paused venue. Quotes against the turbo math. Every refusal code. The simulation error mapping. |
| `test/venue-wave2.test.ts` | 24 | Migration 6. Every event through `parseVeiledTx` into its rows. The status machine, price history, rounds. Replay in another order gives the same state. Rollback step by step. Tie and cancel. Privacy of the index and of the routes. Every new route and its errors. The committee fallback. WalletBalances caching, dedupe and bound. SDK client methods over HTTP. The Pyth parser on the devnet fixture. |
| `test/api.test.ts` | +2 | `/v1/markets` filters, paging and errors; listed-first order. |
| `packages/sdk/test/venue-events.test.ts` | 30 | All 23 events encoded by Anchor's BorshCoder at the edges of their types (u64 above 2^53, negative i64 and i32, UTF-8), decoded field for field. Trailing bytes. Stage 1 prefixes. Truncated and later-stage events. A committee of more than 15. The innermost-program rule. Subjects. |

## W2.7 Left out, deviations, and why

- **Actions 14–15 (multi)** are left out, as the brief says. ParlayPlaced and ParlaySettled are not in
  the IDL, so they stay in the generic log as `Unknown`.
- **The SDK instruction builder.** `packages/sdk/src/program/instructions.ts` still refuses actions above
  11. That file is not on this wave's edit list. The relayer builds its own `transact` instruction, and
  wallets only plan, prove and post, so relaying works. The test builds the SDK instruction as action 11
  (the account list is the same for 5–13) and checks that the relayer's data differs from it only in the
  action byte. The guard should be lifted in the SDK when that file is next edited.
- **`packages/sdk/src/program/index.ts`** is not on the edit list either. The new event types,
  `VENUE_EVENT_NAMES` and `venueEventSubject` are exported from `program/venue-events.ts`, but not
  re-exported from the `program` index.
- **Round pools after a rolled-back bet.** No per-bet amount is stored (W2.5), so pools cannot be
  recomputed bet by bet. After a bet's rollback, an active round's indexed pools stay as they were until
  the next bet or the settlement, which fixes them. Bet counts are recomputed exactly. Live rounds are
  served from chain anyway.
- **Indexed status vs. the clock.** The indexed and the live status are the stored ones. The program
  moves a market forward with the clock only when someone touches it. `vote_open` and `dispute_open`
  follow the stage rules on that stored state.
- **Postgres was not run.** Migration 6 uses portable SQL, but no `TEST_DATABASE_URL` is set here.
- **Changed existing tests.**
  - `test/relayer.test.ts` used action 12 as an invalid action; it now uses 14.
  - `test/venue-api.test.ts` used `turbo_bet` as an invalid quote action; it now uses `parlay_buy`, and
    the message check names `turbo_claim`.
  - `test/helpers/venue-env.ts`: the fake RPC now honours the memcmp discriminator filter. A call without
    a filter still returns Markets.
- **What was not done.** Nothing was committed or deployed. The live API on port 18790 was not restarted.
  No devnet writes were made.

# Wave 3: multis (actions 14 PARLAY_BUY and 15 PARLAY_CLAIM)

Branch `port/services2`. Nothing is committed and nothing is deployed, and the live API on port 18790 was not
touched. No devnet transaction was sent. No devnet read was made either: `ParlayGlobals` has not been reported as
initialized yet, so every check runs on fixtures encoded with the venue IDL coder. The brief is
`briefs/services-parlay.md`. The sources were `solana/programs/veiled_venue/REPORT.md` "Multis", `src/parlay/*`
and `veiled`'s multi binding.

## W3.1 What changed

| Where | What |
| --- | --- |
| `packages/sdk/src/program/pda.ts` | `parlayGlobalsPda` (`["parlay"]`), `parlayTicketId(legs, nf1)` (`sha256(id_1 u64 LE ‖ outcome_1 ‖ … ‖ nf1)`, 2–4 legs, outcomes 1–4), `parlayTicketPda` (`["ticket", id]`), `parlayAssetId` (the low 63 bits of big-endian bytes 24..32) |
| `packages/sdk/src/program/instructions.ts` | `transact` accepts actions 5–15. 12–13 take the round as the venue account. 14 takes the Ticket plus remaining accounts `[ParlayGlobals (w), legs (w)]`, with `side` = n. 15 takes the Ticket plus `[ParlayGlobals (w), legs (w)]`, with the legs empty or all n. Every earlier layout is unchanged. `transactRemainingAccounts` builds the remaining accounts. |
| `packages/sdk/src/api/*` | `RelayRequest.legs`; `quote({legs})`; `parlayPool`, `parlayLegs`, `parlayQuote`, `parlayTicket` and their response types; `toRelayRequest(…, legs)` |
| `src/venue/program.ts` | Actions 14 and 15 as rows of `VENUE_ACTION_SPECS`; `PAUSE_PARLAY` (16); the `Market` fields `snap_reserves`, `snap_slot`, `parlay_leg`, `parlay_leg_cap_bps`; ParlayGlobals and Ticket decoders; the ticket PDA |
| `src/venue/advance.ts` | A port of `advance.rs`: the status a leg market moves to when a claim settles it on use |
| `src/venue/parlay.ts` | `checkSlip` (PARLAY_BUY's checks in `execute.rs` order, priced through the twin's `quoteParlay`) and `checkClaim` (`claim` with settle on use). The error table maps program name → API code. |
| `src/venue/state.ts` | `getParlayGlobals`, `getParlayLegs` (getProgramAccounts on `parlay_leg = 1`, `withContext`), `readSlip` (globals, legs and the ticket in one `getMultipleAccountsInfoAndContext`, so at one slot), `readTicket`, the ticket rent |
| `src/relayer/*` | Relay and quote for 14 and 15; `legs` in the relay body; the CU limit, 300k for 14 and 15 |
| `src/app.ts`, `src/venue/view.ts` | The four routes; `parlay_buy`, `parlay_claim` and `legs` in `/v1/quote` |

## W3.2 SDK PDAs and ids: how the vectors were made

`test/program-parlay.test.ts` pins three cases: 2 legs; 4 legs with a `u64::MAX` id; and 3 legs with an id of
`2^63 − 1` and nf1 = 0xff…. For each it pins the ticket id, the asset id and the PDA. They were computed outside
this codebase by an independent Python re-implementation of `constants.rs` (`ticket_id`, `asset_id`,
`ticket_address`, `globals_address`). That script uses `hashlib` sha256, and its own `find_program_address`
with an ed25519 off-curve check. ParlayGlobals came out at `Hi5VpSi9LmLuHNMRumVjr4BKJY8KW7pQomQYbCTQbZes`
(bump 252). The test also checks the new functions against the twin `venue/ids.ts`.

## W3.3 Relayer actions 14 and 15

The order of checks is the same as for 5–13: shape, VenueConfig, the chain reads, the fee, root and nullifiers,
the ext hash, then Groth16. All of it runs before any SOL is spent. Each refusal below has its own test in
`test/relayer-parlay.test.ts`.

| Action | Shape (400) | Chain, in the program's order |
| --- | --- | --- |
| 14 PARLAY_BUY | `side` 2–4 (`parlay_leg_count`). `recipient` bytes 0..n are the outcomes 1–4 and the rest are 0 (`parlay_bad_outcomes`). `legs` has n entries (`parlay_legs_required`). `market` = the Ticket (`market_required`). `out > fee` (`bad_amount`). | `PAUSE_PARLAY` (`venue_paused`). One read of globals, legs and ticket at one slot. Globals exist (503 `parlay_not_initialized`). Each leg is a venue Market (`market_not_found` / `not_a_venue_market`, with `leg`). The ticket is the PDA of the leg ids in slip order, the outcomes and nf1 (`parlay_ticket_mismatch`, with `expected`). Then `checkSlip` with stake = `out − fee` and min payout = `min_output`: `parlay_disabled`, `parlay_min_stake`, `parlay_duplicate_leg`, `parlay_leg_not_approved`, `parlay_leg_closed` (ACTIVE and more than the margin before close), `bad_outcome`, `parlay_leg_odds`, `parlay_leg_odds_too_low`, `parlay_combined_odds`, `parlay_overflow`, `slippage_exceeded`, `parlay_max_payout`, `parlay_pool_capacity`, `parlay_leg_liquidity`, `parlay_leg_exposure` (each with `leg`, and `payout` / `max_stake` when priced). The ticket address is empty: system-owned with no data, though lamports are allowed (`parlay_ticket_exists`). |
| 15 PARLAY_CLAIM | `side` 0 (`bad_side`), `min_output` 0 (`bad_min_output`), zero recipient (`unexpected_recipient`), `market` given (`market_required`), no `legs` (`unexpected_legs`) | Never paused. The Ticket exists (`ticket_not_found`). It is owned by the venue, decodes as a Ticket, and sits at the PDA of its id with that id's asset id (`not_a_parlay_ticket`). Not claimed (`parlay_already_claimed`). `out_amount` = payout (`parlay_wrong_amount`). An ACTIVE ticket has every leg settled with `advance` (`parlay_leg_accounts`, `parlay_not_final`, `ticket_lost`); a settled one is used as stored. Globals exist (503). What it pays must exceed the fee (`proceeds_below_fee`). |

**Accounts.** `venue_market` (writable) is the Ticket. The remaining accounts are ParlayGlobals (writable) plus the
legs. For 14 the legs are writable (the buy books its payout to each leg's `parlay_exposure`). For 15 the legs are
writable when the ticket is ACTIVE, and absent once it is settled. The test checks this account list and the data against the SDK builder, key by key.

**Fee (USDC only).**
- For 14 the fee comes out of `out_amount`. It includes the 218-byte Ticket's rent, as MKT_CREATE's fee includes
  the Market rent. The rent comes back to the relayer only through `close_ticket` after a claim or a loss, so an
  unclaimed winning ticket keeps it.
- Above `max_fee`, 14 is refused with 503 `create_fee_above_max`.
- For 15 the fee comes out of the measured proceeds:
  - won: the payout less the ticket's win fee;
  - cancelled: the stake.

**Simulation errors.** The 29 multi error names map by Anchor name, `veiled`'s ParlayTicketMismatch included.

| Action | CU limit | Measured (program report, LiteSVM) | Size here (v0, one combined table) |
| --- | --- | --- | --- |
| 14 PARLAY_BUY, 4 legs | 300,000 | 256,187 | 1,125 B |
| 15 PARLAY_CLAIM, 4 legs settled on use | 300,000 | 259,126 | 1,125 B |
| 15 PARLAY_CLAIM, ticket already settled | 300,000 | not measured | 993 B |

**ALT.** No new entries. The relayer's venue table is unchanged (program, config, vault, trees). ParlayGlobals and
the legs are static keys, and a 4-leg transaction is still 107 B under the 1,232 B limit. The program report's
992 B puts globals and legs in a table. If 5+ legs ever exist, ParlayGlobals is the first entry to add.

CU was not measured here: no on-chain run is allowed in this wave. The figures are the program report's, and
300k leaves 24 % headroom. The sender still sets the limit at the simulation's figure +15 %.

## W3.4 Routes (read from chain, never from the index)

| Route | Notes |
| --- | --- |
| `GET /v1/venue/parlay` | ParlayGlobals plus `reserved` = `ceil(exposure × 1.1)` and `headroom`; `paused` from VenueConfig. 503 `parlay_not_initialized` |
| `GET /v1/venue/parlay/legs` | Approved, ACTIVE, open markets, soonest close first. Per leg: the cap (own or default), depth, `max_payout`, odds and eligibility per outcome, all on the K-1 reserves of the read slot. Paged, `limit` ≤ 200 |
| `GET /v1/venue/parlay/quote` | Globals and legs in one read, then `checkSlip`. Returns combined odds, payout, win fee, `max_stake`, `min_payout`, and `relayer_fee` / `out_amount`. When refused: the program's error name, the API code and the leg. Input: at most 8 pairs (u64 ids, outcomes 1–4); 1 or 5–8 legs get `ParlayLegCount` |
| `GET /v1/venue/parlay/tickets/:address` | By PDA or 64-hex id. Shows the legs after `advance` (status, winner, leg state), `status` stored, `settled_status` on read, and `claim` (`claimable`, `paid`, `fee` or `refusal`). 404 `ticket_not_found` / `not_a_parlay_ticket` |

**Same results as `math.rs`.** `test/venue-parlay-routes.test.ts` replays every vector in
`packages/sdk/test/vectors/parlay.json` through `checkSlip`, in the program's order with the program's names:
- 32 buys: 16 priced and 16 refused, all equal;
- 5 claims;
- 11 settles, through `checkClaim` on encoded markets.

The test also covers:
- K-1: a leg traded in the read slot is priced on its snapshot, and in the next slot on its live reserves;
- the u64 overflow;
- the `advance` port: count, tie, finalize, deadline cancel.

## W3.5 Privacy

- A Ticket has no owner identity, and no route serves the stored rent `payer` (the relayer).
- This wave adds no table. The generic venue event log from the merge keys ParlayPlaced and ParlaySettled to the
  ticket address, with the public event fields. It has no payer or wallet column. Nothing reads that log for these
  routes.
- The tickets route answers only for an address or id the caller already has.
- A test checks that no key in the ticket answer names a payer, wallet, origin, owner or signer.

## W3.6 Test counts (observed)

| Suite | Result |
| --- | --- |
| `services/api`: `npx tsc --noEmit` | pass |
| `services/api`: `npx vitest run` | 18 files, **338 passed**, 10 skipped (baseline 299 passed, 10 skipped) |
| `services/api`: `npm run build` | pass |
| `packages/sdk`: `npx tsc --noEmit` | pass |
| `packages/sdk`: `npx vitest run` | 12 files, **154 passed** (baseline 144) |

| File | Tests | What they cover |
| --- | --- | --- |
| `test/relayer-parlay.test.ts` | 22 | A 4-leg buy and a 4-leg claim relayed with real proofs. Builder parity with the SDK `transact`. The flags of the remaining accounts. CU, ALT and size. A claim of a settled ticket. Claims never paused. A prefunded ticket address. Quotes, including the Ticket rent and `create_fee_above_max`. Every refusal code. Simulation error mapping. |
| `test/venue-parlay-routes.test.ts` | 17 | The four routes. Vector replay. K-1. Overflow. The `advance` port. Ticket states on read. `/v1/quote` with legs. SDK client methods over HTTP. |
| `packages/sdk/test/program-parlay.test.ts` | 10 | PDA and id vectors, twin parity, the builder for 12–15, refusals, unchanged layouts |

Changed existing tests:
- `relayer.test.ts` now uses action 16 as invalid (14 is valid now);
- `venue-api.test.ts` uses an unknown name instead of `parlay_buy`;
- `relayer-turbo.test.ts` now checks the 12–13 CU limits instead of "14 has none";
- `helpers/venue-env.ts` gains globals and ticket encoders, a slot, every memcmp filter, `withContext`, and multi
  proofs.

## W3.7 Twin disagreement, left out

- **The twin disagrees with the program.** The case is a payout above u64, which needs
  stake × combined / 10,000 ≥ 2^64.
  - `math.rs` `payout_of` returns `Overflow`, before Slippage.
  - The twin `venue/parlay.ts` (`checkParlayBuy`) returns `MaxPayout` instead.
  - The API follows the program (`parlay_overflow`). The twin is not on this wave's edit list, so it is unchanged.
  - No vector covers the case.
- **CU** is cited from the program report, not measured on chain.
- **No devnet reads.** They wait for the reviewer to say ParlayGlobals exists.
- **No multi index.** There are no ticket tables. The multi events stay in the generic log, keyed to the ticket,
  as merged before this wave.

# Wave 4: trades, the venue settings, votes by wallet, the market phase, fewer RPC calls

Branch `port/services2`. Nothing is committed and nothing is deployed, and the live API on port 18790 was not
touched. No devnet transaction was sent and no devnet read was made: every figure below comes from the fake
cluster in `test/helpers/venue-env.ts`. The brief is `briefs/services-wave4.md`. No route mints, so the indexer's
`MINTING` set (fixed in 33a7052) is not involved.

## W4.1 What changed

| Where | What |
| --- | --- |
| `src/chain/account-cache.ts` (new) | `AccountCache`: one short-lived cache of accounts read with `getMultipleAccountsInfoAndContext`. It batches reads, at most 100 keys per call. It coalesces concurrent identical reads, keeps entries bounded, and keeps stats. Details in W4.2. |
| `src/venue/state.ts` | Every single-account read goes through one `AccountCache`. That covers VenueConfig, the committee, markets, rounds, tickets, ParlayGlobals, slips, Pyth prices and Vote PDAs. Each read is `'fresh'` (the default) or `'view'`. The getProgramAccounts lists (markets, rounds, feeds, multi legs) now ask `withContext` and put each account into the cache. New: `viewMarkets`, `viewAccounts`, `accountStats`. `invalidateMarkets` clears every cached account; `invalidateConfig` clears VenueConfig and the committee. |
| `src/config.ts`, `src/wiring.ts`, `.env.example` | `VENUE_ACCOUNT_CACHE_MS`: default 3000, range 0–10000. |
| `src/relayer/venue.ts`, `src/relayer/relayer.ts`, `src/app.ts` | Relays and quotes read VenueConfig fresh, in the same batch as their market (or slip). Display routes read with `'view'`, and they ask for VenueConfig and the committee together with the market. |
| `src/venue/advance.ts` | `Advanced.tier`: the escalation tier after the pass |
| `src/venue/view.ts` | `venueNow`/`venuePhase`, `venueActivityView`, `parseActivityCursor`, `venueSettingsView`, `voterView` |
| `src/db/migrations.ts` | Migration 7 `venue_wallet_indexes`: indexes on `venue_votes.voter`, `venue_disputes.disputer`, `venue_committee_votes.member` and `venue_bond_claims.claimant`. It adds no data. |
| `src/db/repository.ts` | `venueActivity` (trades ∪ LP, cursor, bounded), `venueVotesBy`, `venueDisputesBy`, `venueCommitteeVotesBy`, `venueBondClaimsBy` (claimant and ≤ 400 markets). All are parameterised and each has a `LIMIT`. |
| `packages/sdk/src/api/*` | Types `VenueSettings` (`ConfigResponse.venue`), `VenuePhase` (`phase` on the summary and on the votes response), `VenueActivity`/`VenueTradesResponse`, `VenueBondState` and `VenueVoter*`. Client: `venueTrades`, `venueVoter`, and `venueMarkets({phase})`. |

## W4.2 The account cache: which reads may be cached

**Batching.**
- The reads asked for within 2 ms go out together, at most 100 keys per call.
- A request of at most 100 keys stays in one call, so it answers at one slot. K-1 multi pricing depends on that.
- A larger request is split, and its slot is the lowest of its calls.

**Coalescing and storage.**
- A `view` joins a read of the same key that is in flight or still waiting to go out.
- Results are stored either way, as of the time their call was sent.
- An older read never replaces a newer one.
- A read sent before an `invalidate` of its key is neither stored nor joined after it.
- A failed call rejects every request in it and stores nothing.
- At most 5,000 accounts are kept.

| Read | How | May be |
| --- | --- | --- |
| VenueConfig, in relays (`checkVenueChain`), `/v1/quote` (venue actions), `/v1/venue/quote`, `/v1/venue/parlay/quote` | fresh | read now |
| The market, round, slip (ParlayGlobals + legs + ticket) or ticket that a relay or a quote acts on | fresh | read now |
| VenueConfig and the committee, for display (`/v1/config`, the market list, detail, votes, multi pool, votes by wallet) | view | ≤ 15 s old (as before) |
| A market for display (detail, votes, history and trades when not indexed, votes by wallet), a round (`/v1/venue/rounds/:id`), a ticket and its legs (`/v1/venue/parlay/tickets/:id`), Vote PDAs | view | ≤ `VENUE_ACCOUNT_CACHE_MS` (3 s) |
| ParlayGlobals for `/v1/venue/parlay` and `/legs` | view | ≤ 5 s (as before) |
| Turbo prices (`/v1/venue/turbo/feeds`) | view | Pyth ≤ 5 s (as before), Chainlink ≤ 1 s |
| The lists (markets, rounds, feeds, multi legs) | getProgramAccounts, cached as before | 10 s (`VENUE_REFRESH_SEC`), 5 s, 30 s, 5 s |

`fresh` never uses the cache or a read already in flight. It may share a call that has not gone out yet, because that
call starts after it was asked. A relay never acts on a cached account. After a venue relay, and on every indexed
venue event, `invalidateMarkets` drops every cached account.

## W4.3 RPC calls per page (measured)

`test/rpc-calls.test.ts` counts the calls on the fake RPC, with 20 markets and 3 live rounds and the production cache
settings. Each page is loaded cold (a new VenueState), then again at once (warm). The market page is detail, votes,
history and a buy quote, loaded together as the app does.

| Page | Before (wave 3 code) | After |
| --- | --- | --- |
| `/v1/venue/markets` | cold: gPA 1 + getAccountInfo 1; warm: 0 | cold: gPA 1 + getMultipleAccounts 1; warm: 0 |
| market page (detail, votes, history, quote) | cold: getAccountInfo **6**; warm: getAccountInfo **4** | cold: getMultipleAccounts **1**; warm: getMultipleAccounts **1** (the quote, read now) |
| `/v1/venue/rounds` | cold: gPA 1; warm: 0 | cold: gPA 1; warm: 0 |

The list cannot drop below 2 cold calls: the Market gPA cannot carry VenueConfig. The test asserts the "after"
numbers. It also asserts that a quote makes exactly one getMultipleAccounts call and no getAccountInfo.

**pm-AMM market index.** It is already batched.
- One refresh of 315 markets is measured in the same test: 1 getProgramAccounts for every market, then the vault
  balances of the live markets in getMultipleAccounts calls of 100. That is 4 calls when all 315 are live, and none
  once they have ended.
- The primary cluster adds the Veiled MarketRecord list (1 gPA).

Ways it could read less, and why none was made:
- **A USDC `collateralMint` filter on the gPA.** It sends fewer bytes in the same single call. But `/v1/markets`
  lists every collateral and has a `collateral=` filter, so the list would change.
- **Re-reading only the vaults of markets whose account bytes changed.** The answers match only if nothing else
  moves a vault. A direct token transfer to a vault does, without touching the market, so it cannot be proven
  unchanged.
- **`dataSlice`.** Prices need the whole account.

So the index is unchanged, as the brief asks when no test can prove the behaviour the same.

## W4.4 Routes

| Route | Notes |
| --- | --- |
| `GET /v1/venue/markets/:id/trades?limit=&before=` | MarketTraded ∪ LiquidityChanged, newest first by (slot, signature, ord). `kind` is buy / sell / lp_add / lp_withdraw. Each row has outcome, usdc, shares, LP units and total, fees, `reserves_after`, signature, slot and time. The limit is 1–200 (default 50). `before` is a slot or `next` (`slot:signature:ord`, so two events of one transaction page correctly). An unindexed market must exist on chain (404 otherwise). |
| `/v1/config` `venue` | From VenueConfig (cached). Fees; `min_trade`, `min_liquidity`, `max_buy_bps`; the MKT_CREATE close bounds (1 h, 366 d, 2 × vote window + dispute window, 90 d); the vote bond, bond floor, dispute multiplier, vote and dispute windows, `committee_window_sec` = `disputed_timeout` (the escalation delay and the committee's time), `min_voters`, resolver reward and claim priority; the committee size and quorum; the pause bits; `parlay` (or null); and `turbo_feeds` (a count). Null before VenueConfig exists. |
| `GET /v1/venue/votes?voter=&limit=` | Votes, disputes and committee votes, newest first, up to `limit` each (≤ 200). Each has the market's id, `phase` and `winner` now. Each bond has a `claim.state`, decided in this order: `slashed` when the market resolved to another outcome; `claimed` when a claim is indexed, or the Vote PDA is gone, or `dispute_claimed` is set; `claimable` when final (resolved or cancelled, after `advance`); otherwise `locked`. `unknown` means the market cannot be read. `paid` and `signature` come from the indexed BondClaimed. One batched view read covers the markets and Vote PDAs. |
| `phase` (list, detail, votes) | `advanceMarket` runs on the live account with VenueConfig and the clock, then the result is named: ACTIVE before close is trading; ACTIVE after close or CLOSED is closed; PENDING_RESOLUTION is voting (a window short of quorum stays open); PENDING_FINALIZATION is dispute_window; DISPUTED is committee when tier ≠ 0, otherwise disputed; then resolved and cancelled. A count the program would refuse (BadOutcome) leaves the stored state. `phase=` filters the list (400 for an unknown value). `vote_open` and `dispute_open` on the votes route now follow the phase. So a market whose dispute window is over shows `resolved` with no dispute open, as the program's `settle` would make it. |

## W4.5 Privacy

- **Trades route.** It reads only `venue_trades` and `venue_liquidity`. Their rows come from relayed actions and have
  no wallet column, and the route joins nothing else. A test checks the exact key set of a row, and that no
  voter, disputer or committee key appears in the body.
- **Votes by wallet.** It serves only actions the wallet signed itself, which `/v1/venue/markets/:id/votes` already
  lists per market: votes, disputes, committee votes and bond claims. Trades, LP, turbo bets and multis are never
  looked up. Migration 7 adds only indexes.

## W4.6 Test counts (observed)

| Suite | Result |
| --- | --- |
| `services/api`: `npx tsc --noEmit` | pass |
| `services/api`: `npx vitest run` | 21 files, **368 passed**, 10 skipped (baseline 338 passed, 10 skipped) |
| `services/api`: `npm run build` | pass |
| `packages/sdk`: `npx tsc --noEmit` | pass |
| `packages/sdk`: `npx vitest run` | 13 files, **179 passed** (baseline 179) |
| `services/keeper` | not run: it imports only `packages/sdk/src/venue/**` and constants, which this wave did not touch |

| File | Tests | What they cover |
| --- | --- | --- |
| `test/account-cache.test.ts` | 12 | Batching: one call for concurrent reads; 250 keys split 100/100/50 in order; whole requests packed into calls of ≤ 100; a repeated key asked once. TTL hits and a shorter `maxAge`. Missing accounts are cached too. Views join reads in flight. Fresh reads never join or hit. An older read never wins. Invalidation, including a read in flight across it. A failed call rejects all its requests and caches nothing. Eviction. |
| `test/venue-wave4.test.ts` | 14 | Every phase (13 markets, including three moved by the clock), list and detail. The `phase=` filter, including SDK `venueMarkets({phase})`. Vote and dispute rules by phase. Trades: order, fields, paging through `next` and through a slot, an empty market, 404, bad cursors, the clamp, no wallet. Votes by wallet: every bond state, disputes, committee votes, limits, 400s. `/v1/config` `venue` in full, plus pause bits and the null cases. The cache under the routes: a display read stays cached while a quote sees the moved market, and `invalidateConfig`. |
| `test/rpc-calls.test.ts` | 4 | W4.3: the three pages before and after (asserted), and the pm-AMM index refresh of 315 markets |

Changed existing tests:
- `venue-parlay-routes.test.ts`: the `advance` result now includes `tier`.
- `helpers/venue-env.ts`: `accountMs: 0`, and it exposes `venueRpc` (the fake RPC) so a test can count calls.

## W4.7 Left out, deviations

- **More VenueConfig reads in some relays.** A relay of MKT_CREATE, turbo or multi now reads VenueConfig at relay
  time; it was cached for up to 15 s before. That is one more call each. Market actions 5–10 add it to their market
  read at no extra call.
- **Veiled (pm-AMM) program state is not in this cache.** That covers `VeiledState` config, records and nullifiers.
  The brief scopes the cache to venue reads. `/v1/quote` still reads the Veiled config as before.
- **pm-AMM index unchanged.** See W4.3.
- **An extra bond state.** `unknown` (market unreadable) is added to locked, claimable, claimed and slashed.
- **`paid` only when indexed.** A vote's `paid` comes only from the indexed BondClaimed. The Vote PDA is closed on
  claim, so with no indexed claim it is `claimed` with `paid: null`.
- **Votes by wallet has no cursor.** Each list is the newest ≤ 200.
- **Display reads may be up to 3 s old.** That is `VENUE_ACCOUNT_CACHE_MS`; set it to 0 to read every time
  (reads still batch and coalesce).
