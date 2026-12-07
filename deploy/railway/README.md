# The devnet deployment on Railway

The live devnet deployment (https://veiledmarkets.xyz, and the older https://veiled.mdloglabs.org) runs as one Railway
project, `veiled-markets`, with four services in the `production` environment:

| Service | What | Network | State |
|---|---|---|---|
| `web` | the built app and `scripts/deploy/serve-web.mjs`, which proxies `/v1` to `api` and `/ai` to `resolver`, and sets the link card of market, launch and turbo pages from `api` | public: the custom domains | none |
| `api` | `services/api`: indexer, relayer, venue and evidence reads, the agent leaderboard (`/v1/evidence/board`) | private (`api.railway.internal:8080`) | volume `/data` (SQLite `api.db`) |
| `resolver` | `services/resolver`: AI drafting, review, source check, the market standards check, and the model calls of the AI judge, the AI voter and the team voters | private (`resolver.railway.internal:8081`) | none |
| `keeper` | `services/keeper`: turbo rounds (a round's settle rides in the next round's open), launch graduation (`KEEPER_GRADUATE`, on by default), the AI judge and the AI voter (`AI_AGENT=1`), the team voters (`TEAM_VOTER_{1,2,3}_KEYPAIR_JSON`), the evidence pot opener (`POT_OPENER_KEYPAIR_JSON`: the venue admin's key, devnet only, set by `secrets.sh <project> pot-opener`). Its voters cover every market the api lists, so it reads the api over the private network (`VEILED_API_URL`) | none | none (rereads the chain) |

Each service is built from a small folder that `stage.mjs` writes, not from the repository, so an image holds only the
bundle, its lockfile, `start.sh` and a Dockerfile:

```
(cd app && npm run build)                           # the web bundle, in app/dist
node deploy/railway/stage.mjs                       # all four, from this checkout, into .railway-stage/
railway up .railway-stage/api --path-as-root -p <project> -e production -s api -d
```

**Secrets.** Keys and tokens reach the containers as Railway variables, never through an image or the repository.
The operator sets them with `bash deploy/railway/secrets.sh <project id>` (`… <project id> team-voters` sets only the
team voters' three keys on the keeper), which pipes each value from this machine's
files into `railway variables --set-from-stdin` and prints only names. `start.sh` writes the keypairs and the AI token
to a private temporary directory (mode 600) at start and removes the variables from the environment before the
service runs.

**The relay fee price.** `start.sh` starts the api with `RELAYER_SOL_USD=pyth` (fees priced at Pyth's SOL/USD, as
mainnet will) unless the service has a `RELAYER_SOL_USD` variable: a variable wins, and `0` charges only the fee
floors. To switch a service that sets it, change the variable to `pyth` or delete it, and redeploy. Raise the pool's
`max_fee` to 1 first (services/api/README.md, "Relayer fees and reimbursement"), or market creation, parlays and
evidence are refused at today's SOL price. `GET /v1/relayer/fees` shows the price in use and its source.

**The database.** The API keeps what the chain does not: market texts, evidence content and AI receipts until their
cutoff, the indexer position. The cutover moves it once: stop the API on the old host, then
`node deploy/railway/stage.mjs --only api --seed <path to api.db>` and deploy. `start.sh` copies the snapshot onto the
volume once per snapshot id and keeps the database it replaces beside it (`api.db.before-<id>`). An api image staged
without `--seed` never replaces the database; the api applies any new schema migration to it at start (the agent
leaderboard added migration 11, the column that keeps what an evidence item declared).

**One of each.** Run one API and one keeper at a time: two APIs would split evidence content between two databases,
and two AI judges would race for the same items.

**Market standards.** `start.sh` starts the api with `MARKET_STANDARDS=enforce` and
`AI_RESOLVER_URL=http://resolver.railway.internal:8081` unless the service sets them: a new market's text is checked
by the resolver before the api stores it, and the relayer creates only markets whose text passed
([MARKET-STANDARDS.md](../../docs/solana/MARKET-STANDARDS.md)). The check uses `AI_INTERNAL_TOKEN`; without it every
new text is refused with 503. Each check is one model call from the resolver's internal budget, which the AI judge
and the voters also spend, so the api caps checks at 10 per client IP per hour and 100 per UTC day
(`MARKET_STANDARDS_PER_IP_HOUR`, `MARKET_STANDARDS_DAILY_CAP`). Texts stored before enforcement show as unchecked,
and the relayer creates no new market from one until it passes. The backfill route is internal, and `web` does not
proxy it, so run it inside the api service, where the shell still has `AI_INTERNAL_TOKEN` (10 texts per call; send
`{"after":"<next>"}` with the returned `next` until `remaining` is 0):

```
railway ssh -s api -- node -e "fetch('http://127.0.0.1:8080/internal/venue/standards/backfill',{method:'POST',headers:{'content-type':'application/json','x-evidence-token':process.env.AI_INTERNAL_TOKEN},body:'{}'}).then(r=>r.text()).then(console.log)"
```

The answer lists the texts that break a standard; they stay stored. Hide those markets (`VENUE_HIDDEN_MARKETS`) and
have the admin cancel each before any bonded vote. Locally, `node scripts/devnet/run.mjs venue-standards backfill`
does the same.
