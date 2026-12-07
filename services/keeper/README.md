# @veiled/keeper

The turbo keeper: a Node 22 TypeScript service that opens, settles, cancels and closes `veiled_venue`'s turbo
rounds (5-minute UP/DOWN rounds settled from Pyth push-oracle or Chainlink Data Feeds accounts,
`solana/programs/veiled_venue/src/turbo/`),
and graduates crowd-seeded launches once their pledges reach the threshold (`docs/solana/LAUNCH-DESIGN.md`).
With `AI_AGENT=1` it also runs the evidence pots' AI judge and the AI voter, and with `TEAM_VOTER_KEYPAIRS` the team
voters (`src/main.ts`; see Env).

Every rule is enforced on chain (`REPORT.md`, "Turbo"). The keeper only has to be timely: open on every boundary,
settle on the **first** qualifying update, cancel missed rounds, close finished ones. Anyone may do each of these; the
keeper reads the account state before every send, so two keepers (or a keeper and a person) never conflict.

## What it does

**Discovery** (on start and every 60 s):
- every `TurboFeed` (`getProgramAccounts`, filtered by the account discriminator and size), keeping the enabled ones
  (and only `KEEPER_SYMBOLS`, when set);
- every `TurboRound` that still exists, whatever its status (a closed round is gone);
- `VenueConfig` (the `PAUSE_TURBO` bit and the vault) and the keeper's balance.

A failed discovery keeps the previous view and is reported in `/health`.

**Tick** (every 2 s):
1. Reads every price account in use (the enabled feeds', and those of rounds inside their settle window) in one
   `getMultipleAccounts`. The owner picks the oracle, as on chain: the Pyth receiver `rec5EKMG…` (decoded as
   `PriceUpdateV2`, `src/pyth.ts`, the TS twin of `solana/crates/veiled-pyth`) or the Chainlink store `HEvSKofv…`
   (decoded as `Transmissions`, `src/chainlink.ts`, the twin of `solana/crates/veiled-chainlink`: the latest
   transmission reads as a Full update with `price = answer`, `conf = 0`, `exponent = −decimals`,
   `publish_time = timestamp`); any other owner is an error. The update must carry the feed id the feed is configured
   for: a Chainlink feed's `feed_id` is its price account's own 32 bytes, which is also how the keeper (and the API)
   tells the two kinds of feed apart. Chainlink feeds transmit every ~3 s and run a 30 s close window (floor 20 s;
   Pyth's is 60 s).
2. **Open.** For each enabled feed, at each `duration` boundary `B` (`B % duration == 0`): on the first **Full**
   update published at or after `B` (and with `publish_time ≥ now − 55`), it sends `open_round(symbol, B)`. A Partial
   update, or one published before `B` or too old, means wait. It retries (a fresh transaction every 5 s) until
   `now > B + 50`, then skips the boundary and logs `open skipped`. A feed whose latest update is older than 120 s
   is **stale**: never opened on, and reported in `/health`. Nothing opens while the venue has `PAUSE_TURBO` set.
3. **Settle.** For each active round with `close_ts ≤ now ≤ close_ts + close_window`, it watches the round's price
   account (an `onAccountChange` subscription plus the 2 s poll) and sends `settle_round` on the first **Full** update
   with `close_ts ≤ publish_time ≤ close_ts + close_window` that also passes the program's rails (conf ≤ price/200,
   the baseline's exponent, a move of at most 50 %). An update published before `close_ts` is ignored; a Partial
   one is logged and waited out, never settled. A failed settle is retried with a fresh blockhash every 2 s until
   the window ends.

   **One price ends a round and starts the next** (since 6 Dec 2026). The round ending at `B` is settled in the
   transaction that opens the round starting at `B` (`settle_round`, then `open_round`), so both read one update and
   the new round's price to beat is the old round's close. A round settles alone only when no open can carry it: no
   enabled feed of its symbol on its price account, turbo paused, that boundary already opened or given up, a joint
   send that failed, or fewer than 10 s (`JOIN_MARGIN`) left in its window.
4. **Cancel.** A round still active after `close_ts + close_window` gets `cancel_round` (permissionless then), which
   refunds every stake.
5. **Close.** A settled or cancelled round whose `outstanding()` is 0 (`RESOLVED`: the winning side fully claimed;
   `CANCELLED`: both sides fully refunded), or that is 30 days past `settled_at`, gets `close_round`: the rent goes to
   the round's opener (the keeper, for its rounds), the fee pot and rounding (and, at 30 days, unclaimed stake) to
   `veiled`'s Treasury USDC. The keeper also closes rounds others opened (their rent goes to them).

**Launch graduation** (`src/launches.ts`, every `KEEPER_GRADUATE_EVERY_S`, default 15 s; `KEEPER_GRADUATE=0` turns
it off):
1. Reads every `Launch` from the chain (`getProgramAccounts` on its account discriminator and its 190 bytes), not
   from the API, so an API outage never holds a graduation back. Graduated and cancelled launches are skipped, and so
   are launches past their funding deadline (pledgers withdraw).
2. Reads the config and each funding launch with its Market PDA in one `getMultipleAccounts`.
3. Sends `graduate_launch` (signed and paid by the keeper key, which pays the Market's rent, ~0.0042 SOL) for each
   launch that passes the program's gate (`canGraduate` from the SDK: funding, before its deadline, `PAUSE_CREATE`
   off, the threshold met, each side at least 5 % of the total), whose Market PDA holds no account, and whose funding
   deadline is more than 10 s away (a later send could land after it: refused, with the fee spent). The launch, its
   Market PDA and the config are read again just before each send.
4. Graduation is permissionless, so the app's relayer route, the devnet script or another keeper may get there
   first. A launch found graduated before the send, or after a refused one (`LaunchNotFunding`, or a transaction that
   failed on chain), is a lost race: logged once, counted in `/health`, never retried. A Market of the same text
   created directly (`MarketExists`) is logged once and left to the pledgers' withdrawals and the admin's
   `cancel_launch`. Any other failure is retried after 15 s, then twice as long each time, capped at 5 min, while
   the deadline allows.
5. Nothing is sent while the venue has `PAUSE_CREATE` set, or while the keeper holds less than 0.01 SOL (the
   Market's rent and the fee, with room to spare); both show in `/health`. Why a launch waits is logged once per
   change (still below its threshold at `debug`).

**Sending** (`src/sender.ts`): every send fetches a fresh blockhash, simulates with a 1.4M CU limit, then sends with
`setComputeUnitLimit(1.2 × consumed + 1,000)` and `setComputeUnitPrice(KEEPER_PRIORITY_FEE)`, waits for `confirmed`
(never past the action's deadline + 15 s, at most 60 s), and logs the signature. A joint settle-and-open is one
transaction (`prefix`: the settle runs first and is simulated with the open), so both land or neither. A failed
simulation sends nothing and logs the Anchor error name. Cancels and closes that fail back off exponentially (2 s,
4 s, … capped at 30 min) and give up after 20 attempts; the round is then listed under `rounds.stuck` in `/health`.

**RPC manners** (`src/rpc.ts`): every HTTP request takes a slot from a sliding-window budget (`KEEPER_RPC_PER_10S`,
default 40 of the public endpoint's 100 per 10 s, which the API service shares); 429 and 502/503/504 responses and
network errors are retried up to 6 times with exponential backoff (0.5 s → 8 s, honouring `Retry-After`).

**Dry run** (`KEEPER_DRY_RUN=1`): everything above, except that each action is simulated and logged
(`dry run: would send`, with accounts, data, compute limit and the simulation result) instead of sent, once per
boundary, round or launch. No keypair is needed: a throwaway key is used, so simulations report an unfunded payer.

The keeper keeps no state on disk: a restart rebuilds everything from the chain.

## Run

```sh
cd services/keeper
npm ci
npm run typecheck && npm test && npm run build
KEEPER_KEYPAIR_PATH=/path/to/keeper.json RPC_URL=https://api.devnet.solana.com node dist/main.js
curl -s http://127.0.0.1:18792/health
```

On devnet, from the repo root (keys by path from `$DEVNET_KEYS`, logs and pid in `$DEVNET_DIR`):

```sh
source scripts/devnet/env.sh
node scripts/devnet/run.mjs turbo-feeds --check   # read-only: price accounts, feed PDAs, a simulated set_turbo_feed
node scripts/devnet/run.mjs turbo-feeds           # the venue admin (devnet-deployer) sets SOL, BTC, ETH and LINK
                                                  # on Chainlink (300 s rounds, 30 s close window)
KEEPER_DRY_RUN=1 bash scripts/devnet/run-keeper.sh   # log only
bash scripts/devnet/run-keeper.sh                     # $DEVNET_KEYS/devnet-keeper.json must exist and hold SOL
tail -f "$DEVNET_DIR/keeper.log"
kill "$(cat "$DEVNET_DIR/keeper.pid")"
```

Cost: each transaction is 5,000 lamports in fees plus the priority fee (~250 lamports for an open, a settle or a
close). With the settle riding in the next open, a round takes two transactions (the joint open and the close), so
four symbols every 5 minutes (2,304 transactions a day) spend about 0.012 SOL a day; each open also locks the round's
rent (~0.0012 SOL) until its close, normally a few minutes later. Each graduation pays the new Market's rent
(~0.0042 SOL, kept by the Market) and a fee; the scan costs one `getProgramAccounts` every 15 s.

## Env

| Var | Default | Meaning |
|---|---|---|
| `RPC_URL` | `https://api.devnet.solana.com` | JSON-RPC endpoint (may carry an API key: only its host is logged) |
| `RPC_WS_URL` | derived from `RPC_URL` | WebSocket endpoint for `onAccountChange` |
| `KEEPER_KEYPAIR_PATH` | (required unless dry run) | Solana CLI keypair file (64-byte JSON array), read by path and never printed; a warning if group/others can read it |
| `VENUE_PROGRAM_ID` | `8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos` | The venue program |
| `KEEPER_SYMBOLS` | (all enabled feeds) | Comma-separated allowlist, e.g. `SOL,BTC`; applies to opens, settles, cancels and closes |
| `KEEPER_DRY_RUN` | `0` | `1`: simulate and log, send nothing |
| `KEEPER_PORT` | `18792` | `/health` port, bound to 127.0.0.1 only |
| `KEEPER_PRIORITY_FEE` | `10000` | Micro-lamports per compute unit (0–1,000,000) |
| `KEEPER_RPC_PER_10S` | `40` | RPC requests the keeper allows itself per 10 s (5–100) |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `KEEPER_GRADUATE` | `1` | `0` turns the launch graduation crank off |
| `KEEPER_GRADUATE_EVERY_S` | `15` | Seconds between launch scans (5–600) |
| `AI_AGENT` | `0` | `1` runs the AI judge (`src/evidence-judge.ts`, every 20 s) and the AI voter (`src/ai-voter.ts`, every minute) of the evidence pots. The judge checks each item's content against its committed hash (plain; signed, through the item's blind; declared, through the declaration's sha256), attached files included: each file's base64 must decode to exactly its manifest's `bytes` with its `sha256` and pass the SDK's `checkEvidenceFileBytes`, the manifest must pass `checkEvidenceFiles`, and the manifest is part of the hashed JSON. It sends the model only the note (up to 6,000 characters), the links and the files (`item.files` with their bytes; an earlier item's or a vote's evidence's files by name, type and sha256 only, and at most the last 40 of either): never the handle key or what the item declared. Content that does not match counts as missing. The judge receipt adds `files` (the manifest: name, type, bytes, sha256, and `read`; no bytes of the files) after `sources` for an item with files. The resolver must list every file in order with `read` true or false (false: a PDF or an image the model API refused, so it judged without it), or the item is tried again later. From a pot's second judgement on the request carries the forecast on chain (`forecast`, and `forecastAt` when the API's forecast path ends at it): the house keeps it exactly unless it names what changed. With it goes `sourceThen`, what the house said the market's source showed at the judgement before (kept in memory; after a restart it is read back from that judgement's receipt, `GET /internal/receipts/:hash` on the API). When a page the item links to could not be fetched for a reason that may pass, the resolver answers `unread` (no model call, not counted, no cooldown): the item is tried again after 120 s, three times, then judged as it stands (`lastTry`; at once within 8 minutes of the close). The receipt also carries `marketSource` and, in `answer`, `house`, `claim`, `support` (a "new" verdict's page and the characters in it that hold the claim) and `unsupported` when the resolver gives them |
| `AI_JUDGE_KEYPAIR` | (required with `AI_AGENT=1`) | Path to the AI key: the judge the pots name and the voter (bonds in mUSDC). Read by path, never printed |
| `AI_INTERNAL_TOKEN_FILE` | (required with `AI_AGENT=1`) | File holding the token sent as `x-evidence-token` to the API and `x-internal-token` to the resolver |
| `VEILED_API_URL` | `http://127.0.0.1:8787` | The API: item content, receipts (stored before each judge or vote transaction), market metadata, and the listed markets the voters cover (`GET /v1/venue/markets`) |
| `AI_RESOLVER_URL` | `http://127.0.0.1:18791` | The resolver: `POST /internal/judge`, `POST /internal/vote-decision`, `POST /internal/team-vote-decision` |
| `TEAM_VOTER_KEYPAIRS` | (none: off) | With `AI_AGENT=1`: up to three comma-separated key files of the team voters (`src/team-voter.ts`, every 2 minutes). Read by path, never printed; each must differ from the AI and keeper keys |

### Team voters (devnet)

Devnet keeps `min_voters = 3`, so a market the AI alone voted on is cancelled at its resolution deadline. The team
voters bring the AI voter's markets to the quorum: those of its pots and, since 7 Dec 2026, every market the API lists
without a pot (launch, politics, culture; no evidence to read). A market whose metadata names `decidesAt` (the earliest
moment its result can be final) is not read before that moment: the AI voter asks nothing until then and reads it at
once when it comes. A reading that settles the market is not yet a vote: the AI votes when a second reading,
`CONFIRM_SEC` (10 minutes) or more later, gives the same outcome, and its receipt names both. A try that read nothing
(the resolver could not fetch the source and says `unread`, or did not answer) is no reading: it keeps a first reading
and is made again after `UNREAD_RETRY_SEC` (2 minutes), `UNREAD_RETRIES` (3) times in a row at most, then at the
usual wait; the log line carries the reason (`held`, or `why` for an answer of 0). Both follow `vote_outcome`'s own window: below the
quorum the program takes votes until the resolution deadline, reopening a closed window. In the last 3 hours before the
deadline (the last call) both readings are retried every 5 minutes instead of 30 and are told there is no later chance,
so they decide on the source as it stands; a market still short of the quorum then is logged as a warning. On each market past close with the AI's vote present and fewer
than three voters, they ask the resolver for a separate reading (`POST /internal/team-vote-decision`: the rules and the
resolution source only; not the evidence, not the AI's vote) and vote only when it settles the market at confidence
≥ 0.9 **and** names the outcome the AI voted. A disagreement casts nothing; it is logged and listed under `team` in
`/health`. Only as many team keys vote as the quorum still needs; the evidence is the link to the reading's receipt
(`"voter": "team"`). They also send `finalize_votes` once the window has closed with the quorum, and claim their bonds
once the market is final. The reading uses the resolver's model (the AI's): it is a second reading, not an independent
judge. Until 6 Dec 2026 a person cast these votes by hand (`scripts/devnet/run.mjs venue-vote`).

Every value is validated at start; a bad one exits with code 2 and a message naming the variable.

### Evidence pot opener (devnet)

Since 7 Dec 2026 every new market gets an evidence pot without anyone opening it by hand. `src/pot-opener.ts`, built
as `dist/pot-opener.js`, opens a pot every `POT_EVERY_S` (600 s) on each venue market that the API lists, that passed
the market standards (`standards.status` "passed"), that still trades on chain with at least `POT_MIN_WINDOW_H` (6)
hours before its close, that has 2 to 4 outcomes and that has no pot yet. The terms are the devnet ones: a 5 mUSDC
stake per item, a 50 mUSDC subsidy, the cutoff at the market's close, the AI judge (`POT_JUDGE`) and an equal opening
forecast. Markets are taken oldest first. The market and its pot PDA are read on chain just before the send, so a pot
someone else opened is skipped.

`open_evidence_pot` is the venue admin's, and on devnet the admin key is also the programs' upgrade authority. The
keeper runs the opener (every `POT_EVERY_S`, its section `pots` in `/health`) when `POT_OPENER_KEYPAIR` names that
key: on Railway since 7 Dec 2026, by the operator's choice for devnet (`deploy/railway/secrets.sh <project>
pot-opener` sets it), so pots open while the operator's machine is off. Mainnet gives pot opening its own role. The
same opener also runs as its own process (`dist/pot-opener.js`, `scripts/devnet/run-pot-opener.sh`, or the systemd
user unit `scripts/devnet/veiled-pot-opener.service`); run one or the other, not both. It refuses to send with a key
that is not `VenueConfig.admin`. The admin pays each subsidy from its mUSDC and the pot's rent from its SOL, so spending is
bounded: at most `POT_PER_ROUND` (3) pots a round and `POT_PER_DAY` (10) in any 24 hours, and none that would take
the admin below `POT_RESERVE_USDC` (0) mUSDC or `POT_MIN_SOL` (0.02) SOL. Why it waits (daily cap, low mUSDC, low
SOL, not the admin) is logged once per change; a failed open is tried again after an hour.

| Var | Default | Meaning |
|---|---|---|
| `POT_OPENER_KEYPAIR` | (its own process: required unless dry run; the keeper: none, off) | The venue admin's key file, read by path, never printed |
| `VEILED_API_URL` | `https://veiledmarkets.xyz` | The API the listed markets are read from (`GET /v1/venue/markets?limit=200`); in the keeper, the same variable as the AI agent's |
| `POT_EVERY_S` | `600` | Seconds between rounds (60–86,400) |
| `POT_STAKE_USDC`, `POT_SUBSIDY_USDC` | `5`, `50` | The pot's terms, in mUSDC |
| `POT_JUDGE` | `2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ` | The key allowed to post forecasts (the devnet AI judge) |
| `POT_MIN_WINDOW_H` | `6` | Hours a market must still trade for a pot to open on it |
| `POT_PER_ROUND`, `POT_PER_DAY` | `3`, `10` | Pots at most per round and per 24 hours |
| `POT_RESERVE_USDC`, `POT_MIN_SOL` | `0`, `0.02` | What the admin keeps |

`RPC_URL`, `VENUE_PROGRAM_ID`, `KEEPER_DRY_RUN` (simulate each open once, send nothing), `KEEPER_PRIORITY_FEE`,
`KEEPER_RPC_PER_10S` (default 10 here) and `LOG_LEVEL` are read as above. Logs are JSON lines on stdout.

## Health

`GET /health` (127.0.0.1 only) always answers 200 while the process runs; `ok` and `warnings` carry the verdict.

| Field | Meaning |
|---|---|
| `ok`, `warnings` | `ok` is false when any warning is present: a stale feed, balance below 0.2 SOL, a failed discovery, a stuck round, turbo paused, or no enabled feed; and from the graduation crank, launches held for a balance below 0.01 SOL, a failed launch scan, or `PAUSE_CREATE` set while launches are funding |
| `feeds[]` | Per enabled feed: `symbol`, `oracle` (`pyth` or `chainlink`), `status` (`ok` or `stale`: no usable update, or older than 120 s), `lastUpdateAge` (s), `lastPublishTime`, `verification` (`full`/`partial`), `price`, `error` (wrong owner, wrong feed id, undecodable, missing), `lastOpenError` (the last failed open, by Anchor error name), `lastOpenedRound` (`openTs`, `round`, `signature`, `by`: `keeper` or `other`), `boundary` (the current boundary: `pending`, `opened`, `skipped` or `dry-run`, attempts, what it waits for), `priceAccount`, `duration`, `closeWindow` |
| `counts` | `opened`, `settled`, `cancelled`, `closed` (transactions this process confirmed), `failed` (send attempts that did not land: simulation, send or confirmation errors), `skipped` (boundaries given up at B + 50) |
| `balance` | `lamports`, `sol`, `low` (below 0.2 SOL) and a `warning` |
| `rounds` | `tracked`, `active`, `awaitingSettle` (inside their window), `awaitingClaims` (settled or cancelled, still owed), `stuck` (cancel or close gave up) |
| `paused` | The venue's `PAUSE_TURBO` bit (null before the first discovery) |
| `lastDiscovery`, `lastTick`, `startedAt`, `now` | Unix seconds; `lastDiscovery.error` when it failed |
| `dryRun`, `keeper`, `program`, `symbols`, `subscriptions` | Mode, the keeper's public key, the venue, the allowlist, open `onAccountChange` subscriptions |
| `rpc` | `host`, `requestsLast10s`, `budgetPer10s`, `rateLimited` (429s seen) |
| `ai` | With `AI_AGENT=1`: `key` (the AI key), `judge` (`judged`, `failed`) and `voter` (`voted`, `declined`, `failed`, `bondsClaimed`); else `{ "enabled": false }` |
| `team` | With team voters: `voters` (their keys), `counts` (`voted`, `declined`, `disagreed`, `waitingForAi`, `failed`, `finalized`, `bondsClaimed`) and the newest `disagreements`; else `{ "enabled": false }` |
| `launches` | The graduation crank (`{ "enabled": false }` with `KEEPER_GRADUATE=0`): `everySec`, `lastRound` (`at`, `ok`, `error`), `funding` (launches funding before their deadline) and `eligible` (passing every check) at the last scan, `paused` (`PAUSE_CREATE`), `balance` (`lamports`, `low`: read when a launch is due), `lastGraduation` (`marketId`, `launch`, `market`, `at`, `signature`, `by`: `keeper`, `other` when someone else was first, `unknown` when an unconfirmed send found it graduated), `lastError` (the last send that did not land: `stage`, `error`, Anchor `code`), `counts` (`graduated`, `lostRace`, `failed`, `missed`: launches this process had due that expired ungraduated), `warnings` |

## Failure modes, and what happens to bettors

| Failure | What the keeper does | Bettors |
|---|---|---|
| Keeper or RPC down at a boundary; no fresh Full update published at or after B by B + 50 (common on Pyth's BTC feed, 62–89 s apart; Chainlink's feeds transmit about every 3 s) | The boundary is skipped and logged | No round, so no bets: nothing at risk |
| The joint settle-and-open fails | The ending round settles alone, inside its window; the open is retried every 5 s until B + 50 | None |
| Feed stale (> 120 s), unparseable, wrong owner or wrong feed id | Never opens on it; `/health` shows it stale with the reason | No new rounds on that symbol; open rounds settle or cancel as below |
| Turbo paused (`PAUSE_TURBO`) | No opens; settles, cancels and closes go on (the program never pauses them) | Open rounds finish normally |
| Only Partial updates, or none, inside the close window; the first update after `close_ts` lands past the window; exponent change, conf or move rails fail | No settle; `cancel_round` after the window | The round is cancelled: every stake refunds through TURBO_CLAIM (the 0.5 % bet fee is not refunded; it goes to Treasury at close) |
| Keeper or RPC down through a round's whole settle window | Cancels it when back (anyone else may cancel earlier) | Refund as above; until someone cancels, stakes wait (never lost) |
| Settle sent but not landed before the window ends | The program refuses a late settle (`TurboWindowClosed`); the keeper cancels | Refund |
| RPC rate limiting (429) | Bounded backoff and a request budget; actions are delayed, not dropped, while their deadline lasts | As above if a delay outlasts a window |
| Another keeper (or anyone) acted first, or wins a race | Reads the account back; sends nothing more | None |
| Keeper out of SOL | Every send fails at simulation (counted in `failed`, `/health` warns below 0.2 SOL) | No new rounds; open rounds can be settled or cancelled by anyone; otherwise they wait for a cancel and refund |
| Close not done (keeper down, close stuck) | Retries with backoff; listed as stuck after 20 attempts | None: claims never depend on the close. The keeper's rent and the fee pot stay put until someone closes |
| Claims never made | Closes 30 days after `settled_at` (program rule) | Unclaimed stake goes to Treasury with the fee pot at that close |
| WebSocket subscription down | The 2 s poll still sees each update | Settles at most ~2 s later |
| Wall clock vs chain `Clock` skew | A simulation refused for timing (`TurboRoundNotEnded`, `TurboWindowOpen`) is retried: a settle after 2 s, a cancel with the backoff | None |
| Process restart | Rebuilds everything from the chain on start | None |
| Launch graduated first by someone else (relayer route, script, another keeper) | Nothing sent, or a refused send: logged once, `lostRace` counted | None |
| Keeper down, out of SOL (< 0.01 SOL) or failing through a launch's funding window | No graduation; `/health` warns about the balance, `missed` counts the launches that expire | Pledgers withdraw in full (§2.6); anyone else may still graduate it before the deadline |
| Creation paused (`PAUSE_CREATE`) | No graduation; `/health` warns while launches are funding | Pledges wait; withdrawals are never paused |

The residual risk in `REPORT.md` ("Choice of update inside the window") is the reason the keeper settles on the first
qualifying update as soon as it is seen, from the subscription as well as the poll.

## Layout

- `src/main.ts`: entry; config, keypair, connection, loops, `/health`, shutdown (waits up to 15 s for sends in flight)
- `src/keeper.ts`: the scheduler (discovery, tick, open/settle/cancel/close, `/health` snapshot)
- `src/launches.ts`: the launch graduation crank (scan, checks, `graduate_launch`, its `/health` section)
- `src/pot-opener.ts`, `src/pot-opener-main.ts`: the evidence pot opener and its own entry (`dist/pot-opener.js`)
- `src/venue.ts`: the venue IDL (`solana/idl/veiled_venue.json`, bundled), `@anchor-lang/core`'s `BorshCoder`, the four
  instructions built in IDL order, `TurboFeed`/`TurboRound`/`VenueConfig` decoders, `outstanding()` and the close rule
- `src/pyth.ts`: `PriceUpdateV2` decoder and the price rails
- `src/chainlink.ts`: Chainlink `Transmissions` decoder (latest transmission → the keeper's update shape)
- `src/sender.ts`: simulate, size compute, priority fee, sign, send, confirm; a `prefix` of instructions in the same
  transaction (the joint settle-and-open); dry run
- `src/evidence-judge.ts`, `src/ai-voter.ts`, `src/team-voter.ts`, `src/evidence-agent.ts`: the AI judge, the AI
  voter, the team voters, and their API and resolver clients
- `src/chain.ts`: the read interface and its web3.js implementation
- `src/rpc.ts`: request budget and 429 backoff
- `src/config.ts`, `src/log.ts`, `src/health.ts`, `src/sdk.ts` (the SDK's `roundId`, PDAs, turbo constants, the
  launch decoder, gate and `graduateLaunchIx`, and the evidence decoders, content hashes and `judgeEvidenceIx`, by
  relative path)

Regenerate the IDL after a program change (from `solana/`, with `scripts/env.sh` sourced):
`anchor idl build -p veiled_venue -o idl/veiled_venue.json -t idl/veiled_venue.ts`; `test/venue.test.ts` pins every
account list and discriminator, so a drift fails the tests.

## Tests

`npm test`: **228 tests in 14 files**, no network (vitest):

- `test/keeper.test.ts` (33): the scheduler on a fake clock and a fake chain that applies the program's turbo rules:
  opens at the boundary (once); waits for a Full update ≤ 55 s old, and opens only on one published at or after the
  boundary; one price ends a round and starts the next (the joint transaction, from the subscription and the poll; a
  failed joint send settles alone; settles alone when turbo is paused); skips a boundary after B + 50 and opens the
  next; retries a failed open every 5 s until B + 50; refuses a stale feed (and reports it); wrong owner or feed id;
  paused; `KEEPER_SYMBOLS`; disabled feeds; settles on the first Full update ≥ `close_ts` and ignores Partial and
  earlier updates (subscription path), from the poll, with bounded retries inside the window, never on an update past
  the window; cancels after the window and not before; cancel backoff and give-up; closes only when nothing is owed, a
  cancelled round with refunds outstanding only at 30 days, and a whole no-bet round (open, settle, close); idempotency
  when another keeper opened, won a race, settled, cancelled or closed first; dry run; health; a failing discovery;
  Chainlink: a Chainlink feed opening beside a Pyth one and settling (subscription and poll), a first transmission
  past the 30 s window (no settle, the program refuses it too, cancelled), a misconfigured feed id, no round yet and
  a foreign owner.
- `test/venue.test.ts` (20): the four discriminators and account lists (PDAs derived independently), `open_round`'s
  Borsh data, missing/extra/fixed accounts, account discriminators, a `TurboRound` and a `TurboFeed` built with the
  coder and decoded, refusals, the close-window floors (20 s Chainlink, 60 s Pyth), and the close rule.
- `test/pyth.test.ts` (11): the three devnet captures in `solana/crates/veiled-pyth/fixtures/` (exact SOL, BTC and ETH
  fields), the Partial layout, lengths, bad discriminator and tag, extremes, rails.
- `test/chainlink.test.ts` (11): the four devnet captures in `solana/crates/veiled-chainlink/fixtures/` (SOL, BTC, ETH,
  LINK: every field against its JSON), the feed-id rule, the discriminator, the ring index, decimals, no round yet,
  i128 answers (negative, i64 bounds), truncated, bad discriminator, version and ring.
- `test/launches.test.ts` (28): the graduation crank on the fake chain (which applies `graduate_launch`'s rules): the
  SDK builder's discriminator and accounts against the IDL, the IDL coder's Launch decoded by the SDK; an eligible
  launch gets one send, signed and paid by the keeper key, and nothing after; several launches in one pass; the 10 s
  deadline margin; nothing sent below the threshold, with a side under 5 %, near or past the deadline, paused,
  cancelled, already graduated, or with its Market existing (each reason logged once); races (graduated after the
  scan or just before the send; refused at simulation; failed on chain; unconfirmed) logged once, never retried; a direct
  `MarketExists`; backoff of other failures; the pause, a low balance and an RPC outage in `/health`; missed
  launches; dry run; `KEEPER_GRADUATE=0`; the turbo keeper unchanged alongside.
- `test/pot-opener.test.ts` (17): which listed markets want a pot (listed, standards passed, trading, 2 to 4
  outcomes, the window), oldest first; the equal split; the admin's USDC account as on devnet; against the fake chain
  (which applies `open_evidence_pot`): each due market gets a pot with the devnet terms and nothing after; a pot
  already there, a market the chain says closed or closing; per-round and per-day caps; the mUSDC reserve and the SOL
  floor; a key that is not the admin; a failed open retried after an hour; dry run; the API read; the config, on its
  own and inside the keeper (`POT_OPENER_KEYPAIR`).
- `test/team-voter.test.ts` (15, with listed markets without a pot, the last call, and the soon retry of a source that could not be read): the reading gets no evidence and no AI vote; votes only after the AI's and on its
  outcome at ≥ 0.9, just the votes the quorum needs (other voters counted, a team key that voted passed over), also
  after the window closed below the quorum; a disagreement or an unsure reading casts nothing and waits out the
  cool-down; finalize once the window closed with the quorum; bond claims once final, once; a failed send retried.
- `test/evidence-judge.test.ts` (33): judges the item at `pot.judged`, receipt first; missing or mismatched content
  waits 3 minutes, then verdict 3; signed and declared items check through the blind and the declaration's hash, a
  wrong or malformed one is a mismatch, and the model gets only the text; duplicates; 6 items per pot per hour;
  restarts, pot moves, cool-downs and dry run; attached files: sent with their bytes and named in the receipt by
  manifest, named only as earlier evidence, checked inside a signed and declared item; bytes that do not match their
  sha256 or size, a renamed, dropped, added or unserved file, bad base64 and a .pdf that is not a PDF are mismatches;
  a resolver that does not list the files read (or leaves out `read`) gets nothing sent, a file listed `read: false`
  goes into the receipt as unread; the last 40 earlier items.
- `test/config.test.ts` (23), `test/ai-voter.test.ts` (28, with a revealed item's files named without bytes, the second reading a vote waits for, the wait for a market's `decidesAt`, and the soon retry of a source that could not be read), `test/evidence-agent.test.ts` (4), `test/sender.test.ts`
  (9, with a prefix in the one transaction), `test/rpc.test.ts` (7), `test/health.test.ts` (2).
