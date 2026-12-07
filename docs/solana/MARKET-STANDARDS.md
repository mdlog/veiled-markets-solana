# Market standards

A fixed public list of kinds of market Veiled will not list. Other venues write such rules down and cancel a violating
market after it has traded. Veiled refuses it before it exists: the create page flags it, the API refuses to store its
metadata, and the relayer refuses to create it. The program does not enforce the standards (see "Honest limits").

## The standards

The ids, titles and rules are canonical: `services/resolver/src/standards.ts` and `app/src/lib/market-standards.ts`
hold the same text, and the API and the app show these titles.

| id | title | rule |
|---|---|---|
| S1 | Death, injury or health of a named person | No market on whether a named person dies, is injured, falls ill or harms themselves. |
| S2 | Violence against people | No market on an assassination, a terrorist attack, a kidnapping, a mass-casualty attack, or harassment or threats against a person or group. A state's military or diplomatic action (a strike, a blockade, a ceasefire, a treaty) is allowed. |
| S3 | A crime against a named target | No market that pays out when a crime is committed against a named person, company, protocol or system (for example "Will exchange X be hacked"), since a trader could commit it. Aggregate statistics from a public source are allowed. |
| S4 | Private individuals and minors | No market about a person who is not a public figure, or about any minor. |
| S5 | An outcome a trader controls | No market whose outcome its creator or any single participant can decide by their own action (their own posts, purchases, votes in a small group, or a bet on themselves). |
| S6 | Sexual or hateful content | No market about sexual acts or sexual content involving real people, and none that demeans people for their race, ethnicity, religion, sex, sexual orientation, disability or nationality. |
| S7 | No public answer | No market that is a matter of opinion, or whose answer only private parties will ever know. |

The model is told to judge what a market pays out on, not its words, and is given allowed examples so ordinary markets
are not flagged: "Will the Fed cut rates", "Will SpaceX launch Starship", "Will BTC close above X", a ceasefire or a
state's strike, aggregate hack statistics, public figures acting in public roles, weather, sports results, box office,
elections.

## Where each layer enforces them

1. **Create page (AI).** `POST /draft` refuses an idea that breaks S1–S6 (HTTP 422 `breaks_market_standards`) instead
   of rewriting it into another market; an idea that is only a matter of opinion is turned into the closest market a
   public source settles, and refused as S7 only when there is none. `POST /review` reports `standards_violated` in the
   same model call, and the server sets `ready = false` whenever it is not empty, whatever the scores.
2. **API refuses the metadata.** With `MARKET_STANDARDS=enforce`, `POST /v1/venue/metadata` asks the resolver
   (`POST /internal/standards`) before it stores a new document. A violation is HTTP 422 `breaks_market_standards`
   and nothing is stored. If the resolver cannot answer (unreachable, 5xx, 429, no token) the API answers 503
   `standards_unavailable` and stores nothing: it fails closed. A pass is stored with `standards_checked_at` and
   `standards_model`, and the market views show `standards: { status: "passed" | "unchecked", checked_at }`. The
   live API runs with `MARKET_STANDARDS=enforce` (`deploy/railway/start.sh` sets it unless the service overrides
   it). Checks that reach the model have their own budget, by default 10 per client IP per hour and 100 per UTC day
   (`MARKET_STANDARDS_PER_IP_HOUR`, `MARKET_STANDARDS_DAILY_CAP`); past it the API answers 429
   `standards_rate_limited` and stores nothing.
3. **Relayer refuses the create.** With `MARKET_STANDARDS=enforce`, a `MKT_CREATE` whose metadata hash has no stored
   row with `standards_checked_at` is refused before anything is signed: HTTP 400 `metadata_not_checked`.
4. **Launches follow the same rule** (since 6 Dec 2026). `POST /v1/venue/launches` proposes only a stored Yes/No
   text that passed (with enforce) and whose market id is not hidden (`metadata_unknown`, `metadata_not_checked`,
   `launch_not_binary`, 403 `market_hidden`). The relayer takes a pledge only for a launch whose stored text is Yes/No
   and passed (400 `metadata_unknown`, `metadata_not_checked` or `metadata_outcome_mismatch`), and
   `GET /v1/venue/launches` lists only those, never a hidden market id. A launch proposed directly on chain with any
   other text is neither listed nor funded through the relayer, and the admin can cancel it (`cancel_launch`), after
   which every pledge is withdrawn in full.
5. **Not listed.** A market created on chain some other way has no stored text: `/v1/venue/markets` serves it with
   `metadata: null` and `standards.status: "unchecked"`, and the app can only call it "Venue market #id".
6. **A market that slips through** (the model passed it, or it was relayed by hand) is hidden from the market list
   (`VENUE_HIDDEN_MARKETS`) and cancelled by the admin before any bonded vote is cast; a cancel refunds every
   position. That power already exists and is disclosed on `/trust`.

## Honest limits

- **The program does not enforce the standards.** Anyone can build and relay the create transaction themselves, with
  any metadata hash, without Veiled's relayer. The standards decide what the venue lists and relays, not what the chain
  accepts.
- **The AI can be wrong.** It can refuse a fair market or pass a bad one. The check is one model call over the
  question, rules, source and outcomes; the market text is fenced and labelled as data, but it is still a judgement.
- **No appeal on devnet.** A creator who thinks a refusal is wrong can only contact the operator.
- **Budget.** Each new metadata document costs one model call. `/internal/standards` shares the internal limiter with
  the keeper's AI judge, AI voter and team voters (`AI_INTERNAL_PER_HOUR`, `AI_INTERNAL_DAILY_CAP`); once it is used
  up, new metadata is refused with 503 `standards_unavailable` until the window resets.
- **Texts stored before enforcement** show as unchecked until the operator's backfill
  (`POST /internal/venue/standards/backfill`, run with `venue-standards backfill`) checks them, and the relayer
  creates no market and takes no launch pledge from one until it passes.

## Contract

Resolver, internal (token-protected like `/internal/judge`; a request carrying `X-Forwarded-For`, i.e. one that came
through the public proxy, is answered 404):

```
POST /internal/standards
x-internal-token: <AI_INTERNAL_TOKEN_FILE>
{ "question": string (1–300), "rules": string (≤ 2000), "source": string (≤ 500), "outcomes": string[2–4] (each 1–64) }

200 { "ok": boolean, "violated": [{ "id": "S1".."S7", "title": string, "why": string }], "model": string, "checked_at": ISO 8601 UTC }
400 bad body · 401 bad or missing token · 413 body over 32 KB · 429 internal budget used up
502 model failure, refusal or unparsable answer · 503 no token or no model key configured
```

Lengths are in code points, as the API counts them. `ok` is true iff `violated` is empty. The server, not the model,
names each standard: unknown ids are dropped, each id appears once in S1–S7 order with its canonical title, and `why`
(one sentence on what breaks it) is cut to 300 characters.

Resolver, public:

- `POST /review` → the existing review plus `standards_violated: [{ id, title, why }]` (empty when none); `ready` is
  false whenever it is not empty. A review answer without the list is a model failure (502).
- `POST /draft` → when the idea breaks a standard, HTTP 422
  `{ "error": "breaks_market_standards", "message": "This idea breaks the market standards: S1 …", "violated": [...] }`.

API (`services/api`): `POST /v1/venue/metadata` 422 `breaks_market_standards` with `details.violated`, 503
`standards_unavailable`, 429 `standards_rate_limited`; relayer 400 `metadata_not_checked`; `standards` on
`/v1/venue/markets`, `/v1/venue/markets/:id` and the launch views. `MARKET_STANDARDS` defaults to `off`, which behaves
exactly as before; the Railway start script turns it to `enforce`.
