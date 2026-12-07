# @veiled/resolver

AI drafting, review and source check for the create page (workstream W6, NEAR-PORT N-13, N-14, N-15).

A standalone Node 22 TypeScript service. It serves the same three endpoints with the same request and response
shapes as the pre-hackathon NEAR AI resolver (`backend/src/`), so the app's `market-ai-client.ts` works unchanged:

- `GET /check-source?url=…` — can the resolver read this source?
- `POST /draft` — turn an idea into a Yes/No market (`{ idea, category? }`); an idea that breaks a market standard
  answers 422 `{ error: "breaks_market_standards", message, violated }`
- `POST /review` — score a draft market (`{ question, rules, source, closes_at, decides_at?, resolution_deadline_at }`); the answer
  carries `standards_violated` and is never `ready` when it is not empty. A draft carries `decides_at`: the earliest
  moment the result can be final under the rules and shown by the source (never before `closes_at`, at least 3 hours
  before `resolution_deadline_at`), which the app stores as the market metadata's `decidesAt`. The review is shown it
  ("Result can be final from") and scores `time_bounds` 1 to 3 when it is earlier than the rules or the source's
  publication time allow
- `POST /forecast` — the forecast a new market opens at (`src/evidence-ai.ts`)
- `GET /health` — `{ ok: true, ai, drafting }` (`ai` is whether a model key is configured)

Internal routes (header `x-internal-token`, one shared limiter; 503 without a token file or a key):

- `POST /internal/judge`, `POST /internal/vote-decision` — the keeper's AI judge and voter (`src/evidence-ai.ts`). A
  judged item is its note (at most 6,000 characters), its links (at most 2) and its attached files (at most 2 of
  1 MiB, `item.files: [{ name, type, sha256, data }]`, data in base64): the keeper sends neither its handle nor the
  model it declared. The route checks each file again (name, type from the extension, size, the bytes' signature or
  UTF-8 and JSON, sha256; the SDK's rules, repeated in `src/evidence-ai.ts` because the resolver bundles no SDK). A
  CSV, text or JSON file goes into the item's prompt fenced as data (at most 20,000 characters; the prompt says when
  it is cut); a PDF goes to the model as a base64 `document` block and a PNG or JPEG as an `image` block, before the
  text. The task tells the model the files are the sender's own material: check them against the links and what is
  public, and judge "unverifiable" when the claim rests only on a file. Earlier items (`earlier[].files`) and a
  vote's evidence (`evidence[].files`) name their files as `{ name, type, sha256 }`, without data. The decision lists
  the files read (`files: [{ name, type, sha256 }]`, empty without any), and the item call's prompt hash then covers
  each file: sha256 of the system prompt, `\n\n`, the user text, and `\n\nfile <sha256>` per file in the item's
  order (without files the form is unchanged). Body limits: 4 MiB for `/internal/judge`, 2 MiB for the vote routes.
  The request may carry `forecast` (the pot's forecast on chain, n bps summing to 10,000; from a pot's second
  judgement on), `forecastAt`, `sourceThen`, `earlierOmitted` and `lastTry`. With `forecast`, call 1 starts from it
  and must say what the source shows now and what changed (`source_now`, `what_changed`, `changed`); when nothing
  did, `pRefresh` is that forecast exactly. `sourceThen` is the `house.sourceNow` of the judgement before (at most
  400 characters): with it the house compares the source now with the source then, without it it goes by the dates.
  Call 2 writes `adds` (what the claim tells beyond the market's source and the earlier items) before its verdict:
  a "new" whose `adds` is "nothing" (`addsNothing`), or whose support stands in the market's source as read before
  the item (`ofSource`), is a duplicate. After the source and each linked page the prompt lists the calendar time
  of the numbers that read as Unix times (`src/source-dates.ts`). Both calls are shown
  the market's resolution source as read just now (20,000 characters; `marketSource` in the decision). A linked page
  is shown whole up to 20,000 characters, a longer one by its start, its end and the stretches that mention the
  note's figures (`src/page-excerpt.ts`; `sources[].chars` and `.shown`). The item call writes `claim` and `support`
  before its verdict: a "new" verdict stands only when `support` is found in a linked page's whole text (spacing
  aside); otherwise it is asked once more, then made "unverifiable" (`unsupported: true`), and with no page read the
  schema offers no "new". `duplicate_of` is an earlier item's index, or -1 for a duplicate of the market's own rules
  or source (`duplicateOf: null`). When a linked page failed for a reason that may pass (a timeout, HTTP 408, 425,
  429, a 5xx, a DNS lookup that failed for now) and the request has no `lastTry`, the answer is
  `{ model, unread: true, held, sources }` and no model is asked. An item call the model declines (`ModelRefusal`) is
  answered as "unverifiable" with `declined: true`; an API error on it stays an error. Every prompt is sent with
  lone surrogate halves replaced by U+FFFD (`wellFormed`), and a page of more than 1 MB is marked
  `sources[].truncated` and introduced as its first part.
  When the model API refuses the item call with a 4xx other than 408 and 429 (a PDF it cannot read, too many pages, an
  image too large), the call is asked once more without the PDFs and images; its prompt names them as unopened (a claim
  resting only on one is unverifiable unless the links or the public record support it), the decision lists them with
  `read: false` (the others `read: true`), and the prompt hash adds ` unread` after their sha256. A 408, 429, 5xx or
  network failure is not retried this way
- `POST /internal/team-vote-decision` — the keeper's team voters: `{ market, now }` (evidence, if sent, is dropped),
  read with a prompt of its own that answers 0 while the result can still change before the times the rules name.
  Both vote routes answer `{ outcome, confidence, reasoning, sourceShows, quote, finalAt, held? }`. The model states
  its facts before its outcome: what the source shows (`sourceShows`), the exact characters of the source text that
  hold it (`quote`), and the time from which the result is final under the rules (`finalAt`, ISO 8601 UTC or
  "none"). The route, not the model, checks both: it compares that time with `now`, and it looks for the quote in
  the source text it gave the model (`quoteInSource`: compared without white space, Unicode forms and quote marks
  normalised, at least 8 characters). An outcome whose time has not passed, whose quote is not in the text, or that
  quotes nothing comes back as `outcome: 0` with the reason in `held`, so the keeper casts nothing and asks again
  (in the last call an answer may quote nothing; a quote it does give must still be in the text). On the 9 markets
  resolved by 7 Dec 2026, read again with the live reader and model, every outcome given (14 readings on 7 markets)
  matched the result and every quote was found; the other 2 were held as they should be.
  `market.decidesAt` (Unix seconds: the metadata's `decidesAt`, which the market's hash binds) is the market's own
  floor: a reading before it answers `outcome: 0` with `held`, without reading the source or asking the model, in the
  last call too. So that check does not rest on the model reading the rules' times right. A source that could not
  be fetched (a timeout, HTTP 429) is no reading: outside the last call the answer is `outcome: 0` with `held` and
  `unread: true`, and the model is not asked, since without the source text no quote could be found (asked about a
  source it was told could not be read, the model answers "not settled" at a confidence anywhere from 0.5 to 0.97,
  which the keeper could not tell from a reading; on 7 Dec 2026 such an answer cost the team voters a whole cooldown). Until
  7 Dec 2026 the answer was written outcome first and nothing checked it against the clock: on the Rhine market the
  AI voted half an hour before the measurement its rules name (a replay of that reading voted early 12 times in 12
  with the old answer shape, 0 times in 12 with this one).
  With `lastCall: true` (the keeper's last 3 hours before the resolution deadline) both vote routes add a note: no later
  reading, decide on the source as it stands
- `POST /internal/standards` — the API's market standards check, `{ question, rules, source, outcomes }` →
  `{ ok, violated: [{ id, title, why }], model, checked_at }` (`src/standards-ai.ts`, docs/solana/MARKET-STANDARDS.md)

Without `MARKET_AI_API_KEY`, `/draft` and `/review` answer 503, as on NEAR.

## Run it

```sh
cd services/resolver
npm install
npm run build
PORT=18791 HOST=127.0.0.1 \
MARKET_AI_ORIGINS=https://app.example \
MARKET_AI_API_KEY=... MARKET_AI_MODEL=claude-sonnet-5-5 \
node dist/server.js
```

Health check (no key needed):

```sh
curl -s http://127.0.0.1:18791/health
curl -s "http://127.0.0.1:18791/check-source?url=https://api.coinbase.com/v2/prices/SOL-USD/spot"
```

## Env

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `18791` | Port to listen on |
| `HOST` | `127.0.0.1` | Bind address (loopback: only the site's proxy reaches it) |
| `MARKET_AI_ORIGINS` | (none) | Comma-separated origins allowed CORS (`access-control-allow-origin`) |
| `MARKET_AI_CLIENT_PER_HOUR` | `10` | AI calls allowed per client per hour (NEAR value) |
| `MARKET_AI_DAILY_CAP` | `150` | AI calls allowed across all clients per UTC day (NEAR value) |
| `MARKET_AI_API_KEY` | (none) | Owner's model key. Unset → `/draft` and `/review` answer 503 |
| `MARKET_AI_MODEL` | `claude-sonnet-5-5` | Model name sent to the API (`claude-opus-5-5` until 4 Dec 2026) |
| `MARKET_AI_BASE_URL` | SDK default (`https://api.anthropic.com`) | Point at an Anthropic-compatible endpoint (e.g. `https://api.meta.ai` with a `muse-*` model) |
| `AI_INTERNAL_TOKEN_FILE` | (none) | File holding the `x-internal-token` of `POST /internal/judge`, `POST /internal/vote-decision`, `POST /internal/team-vote-decision` (the keeper's AI judge, AI voter and team voters, `src/evidence-ai.ts`) and `POST /internal/standards` (the API's market standards check). Unset → they answer 503 |
| `AI_INTERNAL_PER_HOUR` | `60` | `/internal/*` requests per hour, all callers together |
| `AI_INTERNAL_DAILY_CAP` | `400` | `/internal/*` requests per UTC day, all callers together |

Source checks stay at the NEAR limits: 30 per client per minute, at most 4 in flight (2 per client), 60 s cache
for passes and 5 s for failures.

## Base URL behaviour

`MARKET_AI_BASE_URL` selects the request shape in `src/anthropic-model.ts`:

- **Anthropic's own API** (unset, or `https://api.anthropic.com`): full request — `betas:
  [server-side-fallback-2026-07-01]`, `fallbacks: 'default'`, and `output_config: { effort: 'medium', format:
  { type: 'json_schema', schema } }`.
- **Any other host**: those three Anthropic-only options are left out. The `json_schema` format stays, because the
  callers parse the answer against `DRAFT_SCHEMA`/`REVIEW_SCHEMA` and compatible `muse-*` endpoints serve it.

On either host the user message is the plain text, except for a judge call on an item with a PDF or an image: its
content is then those `document` and `image` blocks (base64), in the item's order, followed by the text block. A
compatible host that cannot read them answers an error (a 502 to the keeper, which tries the item again later).

## Behind the proxy

The client address for rate limits comes from `X-Forwarded-For`. The site's proxy is Cloudflare Tunnel into the
local Node proxy (`scripts/deploy/serve-web.mjs`), which overwrites that header with the visitor's address from
`CF-Connecting-IP`, so the header holds exactly one hop and the last entry is the client.

## Notes on the port

- Prompts say "on Solana" (were "on NEAR"). Drafts stay Yes/No.
- Times were already ISO 8601 UTC instants; no block/tick validation existed, so nothing changed there.
- The 2,048-byte stored-text cap (`question` + `rules` + `source` as `{v,q,d,s,o}`) is kept as a readability budget,
  even though on Solana only the sha256 of that text goes on chain (N-16).
- The `net-utils.ts` helpers (`sourceUrl`, `isPrivateAddress`, `htmlToText`, `sha256Hex`) are extracted verbatim
  from `backend/src/ai-resolver-core.ts`; the voting loop in that module is not ported.
- Relative imports gained `.js` extensions (NodeNext resolution, matching `services/api`).

## Scripts

- `npm test` — vitest (127 tests in 12 files, no network: the model and the source reader are stubbed)
- `npm run typecheck` — `tsc --noEmit`
- `npm run build` — esbuild bundle to `dist/server.js`
- `npm start` — run the built server
