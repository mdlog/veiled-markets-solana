# The devnet deployment on Railway

The live devnet deployment (https://veiledmarkets.xyz, and the older https://veiled.mdloglabs.org) runs as one Railway
project, `veiled-markets`, with four services in the `production` environment:

| Service | What | Network | State |
|---|---|---|---|
| `web` | the built app and `scripts/deploy/serve-web.mjs`, which proxies `/v1` to `api` and `/ai` to `resolver` | public: the custom domains | none |
| `api` | `services/api`: indexer, relayer, venue and evidence reads | private (`api.railway.internal:8080`) | volume `/data` (SQLite `api.db`) |
| `resolver` | `services/resolver`: AI drafting, review, source check, and the AI judge's model calls | private (`resolver.railway.internal:8081`) | none |
| `keeper` | `services/keeper`: turbo rounds, the AI judge and the AI voter (`AI_AGENT=1`) | none | none (rereads the chain) |

Each service is built from a small folder that `stage.mjs` writes, not from the repository, so an image holds only the
bundle, its lockfile, `start.sh` and a Dockerfile:

```
node deploy/railway/stage.mjs                       # all four, from this checkout; the web from web-releases/current
railway up <stage>/api --path-as-root -p <project> -e production -s api -d
```

**Secrets.** Keys and tokens reach the containers as Railway variables, never through an image or the repository.
The operator sets them with `bash deploy/railway/secrets.sh <project id>`, which pipes each value from this machine's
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
without `--seed` never touches the volume.

**One of each.** Run one API and one keeper at a time: two APIs would split evidence content between two databases,
and two AI judges would race for the same items.
