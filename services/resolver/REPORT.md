# Resolver service report (W6, N-13/N-14/N-15)

> Record of the resolver workstream (2–4 Dec 2026), kept as written. The service as it is now is described in
> [README.md](README.md).

New package `services/resolver/`: the NEAR AI-resolver create-page endpoints rebuilt on Solana with the same
request/response shapes, so `app/src/lib/create/market-ai-client.ts` works unchanged.

## Files copied and what changed in each

Every copied file carries a first-line `// Copied from backend/src/<file> (pre-hackathon NEAR code)` comment.

| File | Origin | Changes |
|---|---|---|
| `src/market-ai.ts` | `backend/src/market-ai.ts` | Prompts say "on Solana" (were "on NEAR"). Draft system prompt notes the 2,048-byte cap stays as a readability budget while only its sha256 goes on chain (N-16). Relative imports gained `.js` extensions (NodeNext). Drafts stay Yes/No. |
| `src/market-ai-http.ts` | `backend/src/market-ai-http.ts` | Only the `clientOf` comment: the proxy is Cloudflare Tunnel → local Node proxy (`scripts/deploy/serve-web.mjs`), not Railway. serve-web overwrites `X-Forwarded-For` with the visitor's address from `CF-Connecting-IP`, so the single hop it holds is the client and the last entry stays the right one. Logic unchanged. |
| `src/anthropic-model.ts` | `backend/src/anthropic-model.ts` | `MARKET_AI_BASE_URL` support: `isAnthropicBaseUrl()` + `buildMessageParams()`, which leave the Anthropic-only options out for other hosts (see below). Types use the SDK's `MessageCreateParamsNonStreaming`; `stop_reason`/block types read as strings so the SDK union can't lag the wire. `.js` imports. |
| `src/rate-limit.ts` | `backend/src/rate-limit.ts` | Verbatim apart from the header comment and the `.js`-style (no relative imports). |
| `src/source-check.ts` | `backend/src/source-check.ts` | Import of `sourceUrl` now from `./net-utils.js`. Otherwise verbatim. |
| `src/source-reader.ts` | `backend/src/source-reader.ts` | Imports of `htmlToText`, `isPrivateAddress`, `sha256Hex`, `sourceUrl` now from `./net-utils.js`. Otherwise verbatim. |
| `src/source-catalog.ts` | `backend/src/source-catalog.ts` | Verbatim apart from the header; one internal `any` became `unknown` with narrowing (repo rule: no `any`). |
| `test/*.test.ts` (7 files) | `backend/src/*.test.ts` | Converted `node:test` → `vitest` (timeout option moved to the third arg) and imports to `../src/*.js`; assertions unchanged. |
| `src/net-utils.ts` | Extracted from `backend/src/ai-resolver-core.ts` | `sourceUrl`, `isPrivateAddress` (+ helpers), `htmlToText`, `sha256Hex` copied verbatim. The voting loop, TEE and chain logic in that module are not ported. |
| `src/server.ts` | New | Plain `node:http` server on the copied routes; `loadConfig`/`buildDeps`/`createHandler` exported for tests; listens only when run directly. |
| `test/anthropic-base-url.test.ts` | New | Base-URL switch tests (fake client, no network). |
| `test/server.test.ts` | New | Env parsing, `/health`, server-level CORS, 503 without a key (stubbed check). |

Solana-specific validation review: no block/tick-time validation existed in the copied modules — times were
already ISO 8601 UTC instants, so nothing changed there. The 2,048-byte stored-text cap is **kept** (value chosen:
2,048, as on NEAR); on Solana only the sha256 of `{v,q,d,s,o}` goes on chain, but the cap stays so drafts fit the
API body and the review prompt budget.

## Env

`PORT` (18791), `HOST` (127.0.0.1), `MARKET_AI_ORIGINS` (none), `MARKET_AI_CLIENT_PER_HOUR` (10),
`MARKET_AI_DAILY_CAP` (150), `MARKET_AI_API_KEY` (none → `/draft` and `/review` answer 503),
`MARKET_AI_MODEL` (`claude-sonnet-5-5`; `claude-opus-5-5` until 4 Dec 2026), `MARKET_AI_BASE_URL` (SDK default). Source-check limits stay at the NEAR
values (30/client/min, 4 in flight, 2 per client, 60 s / 5 s cache). `GET /health` answers
`{ ok: true, ai: <key set>, drafting: <model | 'off'> }` — the extra `drafting` field keeps the app client's
`draftingAvailable()` working unchanged.

## Anthropic-only options

Sent only when the base URL is Anthropic's (`MARKET_AI_BASE_URL` unset or `https://api.anthropic.com`):

- `betas: ['server-side-fallback-2026-07-01']` and `fallbacks: 'default'` (server-side fallback);
- `output_config.effort: 'medium'`.

Left out for other hosts (e.g. `https://api.meta.ai`). Kept for all hosts: `model`, `max_tokens`, `system`,
`messages`, and `output_config.format: { type: 'json_schema', schema }`, because the callers parse the answer
against `DRAFT_SCHEMA`/`REVIEW_SCHEMA` and compatible `muse-*` endpoints serve that contract.

## Test counts (`npx vitest run`: 9 files, 70 tests, all pass)

| File | Tests |
|---|---|
| `market-ai.test.ts` | 17 |
| `market-ai-http.test.ts` | 14 |
| `source-reader.test.ts` | 11 |
| `source-check.test.ts` | 7 |
| `rate-limit.test.ts` | 2 |
| `source-catalog.test.ts` | 5 |
| `anthropic-model.test.ts` | 5 |
| `anthropic-base-url.test.ts` (new) | 4 |
| `server.test.ts` (new) | 5 |

Acceptance also run: `npm install`, `npx tsc --noEmit`, `npx vitest run`, `npm run build` all pass;
`node dist/server.js` starts on 127.0.0.1:18791.

## Check-source sample output (live, no key)

`GET /health` → `{"ok":true,"ai":false,"drafting":"off"}`

`GET /check-source?url=https://api.coinbase.com/v2/prices/SOL-USD/spot` → HTTP 200:

```json
{"url":"https://api.coinbase.com/v2/prices/SOL-USD/spot","final_url":"https://api.coinbase.com/v2/prices/SOL-USD/spot","status":200,"bytes":57,"chars":57,"excerpt":"{\"data\":{\"amount\":\"71.87\",\"base\":\"SOL\",\"currency\":\"USD\"}}","ok":false,"problem":"too_little_text","message":"The page gives only 57 characters of text. It is probably filled in by JavaScript, which the resolver does not run. Use a page or API that shows the data in its HTML or JSON."}
```

The 57-character spot quote is truthfully too small for the resolver (200-character minimum), so the endpoint
refuses it with `too_little_text` — the check itself works end to end over the network.
