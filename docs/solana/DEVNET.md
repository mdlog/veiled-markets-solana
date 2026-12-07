# Veiled on devnet

Bootstrapped on 2 December 2026, 09:49–09:58 UTC. A smoke test ran at 09:59 UTC, and its private round trip
passed. The service ran on `127.0.0.1:18790` until 4 Dec; since then the API, the AI resolver and the keeper run on
Railway ([Hosting](#hosting-railway-since-4-dec-2026)). The API reads the chain through a Helius devnet RPC (since
3 Dec) and is served publicly at https://veiledmarkets.xyz/v1.

The bootstrap figures come from the run's state files, which live outside the repo (`$DEVNET_DIR`, default
`~/.cache/veiled-solana/c/devnet`, set by `scripts/devnet/env.sh`):
- `$DEVNET_DIR/bootstrap.json`
- `$DEVNET_DIR/smoke.json`

Later entries name their own record (a `$DEVNET_DIR` file, or the chain and the public API, read at the time given).

Explorer links use `https://explorer.solana.com/tx/<signature>?cluster=devnet`.

## How to run it again

The scripts are in `scripts/devnet/`. Everything they write goes to `$DEVNET_DIR`, outside the repo: the service DB,
logs, state and the admin token. Keys are read by path from `$DEVNET_KEYS` and never printed.

```sh
source scripts/devnet/env.sh
node scripts/devnet/run.mjs bootstrap   # idempotent: every step checks chain / service state first
node scripts/devnet/run.mjs smoke       # demo user: deposit → BUY → SELL → WITHDRAW, with the privacy check
node scripts/devnet/run.mjs venue-init      # veiled_venue initialize once (--check: read-only)
node scripts/devnet/run.mjs venue-smoke     # metadata → private MKT_CREATE → MKT_BUY → MKT_SELL → LP_ADD, privacy-checked
node scripts/devnet/run.mjs venue-admin status   # venue config, pending timelocked change, committee (read-only)
node scripts/devnet/run.mjs venue-admin parlay-status   # ParlayGlobals (read-only); parlay-init / parlay-fund / parlay-leg / parlay-risk change it
node scripts/devnet/run.mjs venue-demo-markets --dry   # the demo markets (Pyth-resolved, open past judging); without --dry: create them privately
node scripts/devnet/run.mjs venue-demo-markets --events --review   # the real-world event markets: the create page's AI review only
node scripts/devnet/run.mjs venue-demo-markets --events --open     # create the ready ones, then open each at the AI forecast
node scripts/devnet/run.mjs venue-resolution   # a Pyth question resolved end to end: votes, a dispute, the committee, bond claims, private REDEEM + LP_WITHDRAW
node scripts/devnet/run.mjs venue-standards status     # each market's market standards check: passed or unchecked (read-only)
node scripts/devnet/run.mjs venue-standards backfill   # check the stored texts never checked; lists the ones to hide (one model call each)
node scripts/devnet/run.mjs upgrade-program venue <so>  # buffer → write → Upgrade through the loader, for SBPFv3 ELFs (see below)
node scripts/devnet/run.mjs turbo-feeds --check  # Chainlink price accounts (since 6 Dec) and feed PDAs (read-only); without --check: set_turbo_feed
bash scripts/devnet/run-keeper.sh                # the turbo keeper, detached (KEEPER_DRY_RUN=1 to simulate only)
node scripts/devnet/run.mjs venue-launch demo --question "…" --source <url>   # a crowd launch: propose, four private pledges, graduate
node scripts/devnet/run.mjs venue-launch status [<market id>]   # read-only; propose / pledge / withdraw / graduate / exit one step at a time
node scripts/devnet/run.mjs venue-vote status <market id>       # bonded votes by hand with the devnet voter keys; vote / finalize / settle / claim-bond
node scripts/devnet/run.mjs resolve short   # evidence → resolve_curated_market → settle → private REDEEM (--check: read-only)
node scripts/devnet/run.mjs veiled-admin status   # the pool's fee bounds and pending change; propose-fees <min> <max> | apply | cancel
bash scripts/devnet/run-service.sh      # (re)start the service, detached; bash scripts/devnet/stop.sh stops it
                                        # relay fees at Pyth's SOL/USD (RELAYER_SOL_USD=pyth); DEVNET_SOL_USD=<price> fixes it
                                        # $DEVNET_DIR/venue-hidden-markets: ids kept off /v1/venue/markets (VENUE_HIDDEN_MARKETS)
                                        # MARKET_STANDARDS=enforce: new market texts checked by the local resolver first
```

`bootstrap.mts` carries out these steps in order. A rerun prints `·` for each step that is already done.
1. **Preflight.** Each key file must match its expected public key. The program's upgrade authority must be the
   admin. The pm-AMM DAO's mUSDC account must be its ATA, with owner and mint checked on chain.
2. **initialize.** The admin signs it. If Config already exists, it is compared with the parameters below, and any
   difference stops the run.
3. **Tree 0.** 7 × `advance_tree(0)` in one transaction, paid by the relayer.
4. **Treasury seed.** 300 mUSDC moves from the admin to Treasury, once.
5. **Two curated markets.** They are planned (saved to state) before they are sent, so a rerun reuses their ids.
6. **Service start.** `run-service.sh` runs if `/v1/health` does not answer.
7. **Global lookup table.** `POST /v1/admin/alts/global` makes the relayer create the table and pay for it.
8. **External markets.** They are vetted, registered through `POST /v1/markets/:market/register` (paid by the
   relayer) and listed through `POST /v1/admin/markets/:market/list`. That endpoint returns the transaction
   unsigned, and the script signs it locally with the admin key.

## Addresses

| What | Address |
|---|---|
| Veiled program | `DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i` (ProgramData `EHWBKXqWwEboTuXSFovjS8W5DmeQbD6P3h1FaAWHUqTR`, 633,005 B on 5 Dec after the extend). Upgraded on 2 Dec (UTC) to e04dc17 (venue actions 5–13), then later that day to the parlay build (actions 14–15): SBPFv3 ELF sha256 `0fc333bb…` = commit e12c8db, 628,464 B, upgrade `4AUqCeFx…`. The pm-AMM smoke (deposit → BUY → SELL → WITHDRAW, privacy-checked) passed on it at 22:19 UTC (`smoke.json`). Upgraded on 3 Dec to `d08a320` (below), and on 5 Dec 07:57 UTC (slot 529,675,800) to the economics-stage build of `d33b8e3`, after extending the ProgramData by 16,384 B (`2AoUqaYC…`): upgrade [`2uPKT882…`](https://explorer.solana.com/tx/2uPKT882khw2SYAN51QcYP6Z6zHdLYa4LdFJ4gsHNZaKM9R192YrAEz1yKVmsV2Zz3VTEEC6Skf3AnA1DMtMNC1L?cluster=devnet). |
| Admin + upgrade authority | `DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R` |
| Guardian | `HdpqoXu6VoV9V4uBCgyMJdY36BGF7VaB59kNWt4Jom2M` |
| Screening signer (`/v1/screen`) | `FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6` |
| Relayer fee payer | `WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd` |
| Demo user | `7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4` |
| Config `["config"]` | `2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm` |
| Authority PDA | `Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW` |
| Pool USDC | `6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU` |
| Treasury USDC `["treasury"]` (every relay fee) | `CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85` |
| Tree 0 `["tree", 0]` (66,880 B, active) | `FfgSh7EobtPYyAGY4tCvdry4cjwWMQut6E9hvdgoRb1c` |
| Global lookup table (relayer is its authority) | `3YgJQeVc3muzmV2uSAo7ZBdKxASuEkQxNkGo2Z1qxkVW` |
| mUSDC mint (pm-AMM devnet collateral) | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| pm-AMM program | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| pm-AMM DAO mUSDC (`dao_usdc`, ATA of `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph`) | `8b3zL2mXyVC33xuobCRcDhSGxzFHm61HJvZWDEyYm7Dp` |
| Venue program `veiled_venue` (deployed 2 Dec; upgraded on 2 Dec (UTC) to e04dc17, then later that day to the parlay build: SBPFv3 ELF sha256 `40ae8bd1…` = commit e12c8db, 876,120 B, upgrade `4XQzi7KN…`; to `d08a320` on 3 Dec and `648e707` on 4 Dec (below); on 5 Dec 08:11 UTC (slot 529,679,430) to the economics-stage build of `d33b8e3`, after extending the ProgramData by 65,536 B (`H5Er96EQ…`): upgrade [`4Fx3MTbb…`](https://explorer.solana.com/tx/4Fx3MTbb89jFSCv9u9UUSLNPh3ao9Tcyq8V7NsZC63n4hoax2FnKavTSwq6wCFwc5paGuMpvTMKC5H2Gop2oUEfT?cluster=devnet); on 6 Dec for crowd launches at 00:19 UTC ([`kLyMuG…VePd`](https://explorer.solana.com/tx/kLyMuGZpNsZXdDYKgZo8brFKbzdqH5DQhPTLn89DMa5adfEEmtzYKQwhbz22JjN3F7gYVYBkzHoFP7cKEkLVePd?cluster=devnet), below) and for Chainlink Data Feeds at 07:47 UTC (slot 530,032,839, [`646Frt…TB9o`](https://explorer.solana.com/tx/646FrtpQWSPgUp9kWApeqG6fN43nKva1tyyM82LyA47gneD4TeFWpTcRAU5vUGCh5RYD3f1eeQvqAR7HAdVSTB9o?cluster=devnet), below); upgrade authority = admin) | `8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos` (ProgramData `7a8qLumXMCZCfaDmWRbDF2XDu9vEg9wTDVnr6XqY7dWM`, 1,095,933 B on 7 Dec) |
| Venue committee (2 Dec UTC; operator-held devnet keys `devnet-committee-{1,2,3}`, quorum 2, disclosed: NEAR-PORT R-9) | `BCNiToqHjkSTsf3JxzPQcav7dbny7LczLNaVyyDW7u5m` (members `Ef4ZeQPd…`, `CK8dvsDW…`, `CfWssfih…`) |
| Venue bond floor (2 Dec UTC, timelocked `propose_config` → `apply_config`) | `bond_floor_bps` = 100: a vote's bond is max(1 mUSDC, 1 % of the market's collateral) |
| Parlay pool `["parlay"]` (2 Dec 22:17 UTC, `venue-admin parlay-init` then `parlay-fund 300`) | `Hi5VpSi9LmLuHNMRumVjr4BKJY8KW7pQomQYbCTQbZes`: enabled; 300 mUSDC from the admin (init `3iR8m8Vg…`, fund `2a5qhHNr…`). NEAR's limits (min stake 0.1, win fee 2 %, combined odds ≤ 1,000×, default leg cap 1 % of depth) except max payout 250 mUSDC. Demo legs get a 25 % cap. House margin and aggregate leg cap 0 (fair odds, no aggregate cap) until `venue-admin parlay-risk <margin_bps> <exposure_cap_bps>` sets them. |
| Turbo feeds (`set_turbo_feed`; Chainlink Data Feeds since 6 Dec 07:48 UTC, 300 s rounds, close window 30 s) | SOL `DtTYpS6W36s41TR2icN1wbAiVM3grT7WFtJrGV3ZQCAA` (Chainlink `99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR`); BTC `HWnPwGYmWRexw4w51EpmVKDaq7DkLHXbDw53YetJU6Vk` (`6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe`); ETH `68z2zgspZr14gML9XBkZcM9JyyAi6uUz3AKuG2iZTNfv` (`669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P`); LINK `Gohp7nBbpmhwURMJES7PZt4sjn3Gw8gSev8uhrgfi5ik` (`HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv`). From 2 Dec to 6 Dec: SOL on Pyth `7UVimffx…` (close window 60 s) and BTC on Pyth `4cSM2e6r…` (150 s) |
| Turbo keeper (`services/keeper`; on Railway since 4 Dec, before that `scripts/devnet/run-keeper.sh`, health 127.0.0.1:18792) | `DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r`; first rounds opened, settled and closed 2 Dec 16:00–16:06 UTC (SOL settle `3JemTMzu…`, BTC open `66ENxzzZ…`). Since 6 Dec the same key graduates launches and is the devnet script's launch proposer |
| AI judge and voter (the keeper with `AI_AGENT=1`) | `2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ` |
| Team voters (`devnet-voter-{1,2,3}`, made for the 3 Dec resolution run; cast by the keeper since 6 Dec) | `BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr`, `4fGMoNadt6989cyTB4gFx4buj4DbSdNGL54KKCjukwBL`, `Fm6gGjfk4WvGkQKDkHgZFEg2pWWEV1gC4WdZfbXQ9432` |
| VenueConfig `["venue"]` (526 B; `caller_authority` = the Authority PDA above) | `fS5RpBUikiyLWo1ZCQ252aFmN3ix1bU4zJyVYNiejgB` |
| Venue vault `["vault"]` (mUSDC token account owned by the VenueConfig PDA) | `C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz` |

## Demo venue markets and the first parlay (2 Dec, UTC)

`venue-demo-markets` created four markets privately as the demo user: a public 250 mUSDC deposit
`DNeMXzmJ…`, then four relayed MKT_CREATEs of 50 mUSDC each. Every question resolves from a Pyth price, and every
market is open past the judging. All four are approved parlay legs with a 25 % cap.

| Key | Market id / address | Question | Outcomes | Closes (UTC) |
|---|---|---|---|---|
| sol-70-dec15 | 3103259059688688541 / `9fjasR5g58uDE9MW7DqKcbTkxLwvqhZGH19EybR2i7bR` | Will SOL/USD be above $70 at 00:00 UTC on 15 Dec 2026? | Yes, No | 14 Dec 23:00 |
| sol-80-dec31 | 3542846405604944757 / `GcMvcQDCBTZjSBmi7HStFudyhdF8Ndj5Wop8Z5436r1p` | Will SOL/USD be above $80 at 00:00 UTC on 31 Dec 2026? | Yes, No | 30 Dec 23:00 |
| btc-buckets-jan1 | 6827298406178734425 / `5Jo3iNvC46xdz2AT6SzxDghJpkzeBpbyN5nZsMKmfTqL` | Where will BTC/USD be at 00:00 UTC on 1 Jan 2027? | Below $55,000; $55,000 to $65,000; Above $65,000 | 31 Dec 23:00 |
| best-december | 6971941852176166373 / `F1FZPkdJbYH7rWZsmRKvkeZZfV73rg4HbSuTRmeEVQyT` | Which of SOL, BTC and ETH gains the most in December 2026? | SOL, BTC, ETH, None: all three fall | 30 Dec 23:00 |

**The first parlay (`parlay-smoke`).**
- **The slip.** Yes on sol-70-dec15 and "$55,000 to $65,000" on btc-buckets-jan1. Stake 2 mUSDC at 6×, so the payout
  is 12 mUSDC.
- **The transaction.** A private PARLAY_BUY relayed by `WryP7s…`, signature
  `4TsygrGiqw4Zg85RRMjAu8mAE4qkaMA4yfyC137KdCohMCQXMCSFU8PqEGJGVqvPqe4EhNy5b1V6xWe64PJT6fav`: 228,957 CU, 1,059 B.
  The user's key and mUSDC account appear nowhere in it.
- **The ticket.** Ticket `5xK7STeHzSjyA9p4mrUd3Lm8UZXTFQpGryA8NtHHYf79`, asset 2227736036139686921. The wallet holds
  its kind-5 note of 12 mUSDC. `/v1/venue/parlay/tickets/5xK7…` serves it ACTIVE, both legs pending, and a claim
  would be refused now with `ParlayNotFinal`.
- **A bug the run found.** The indexer did not record the minted amount of actions 14 and 15, so wallets could not
  see a ticket note. Fixed in `services/api/src/indexer/parse.ts`. The one leaf indexed before the fix (tree 0, index
  77) was set to the chain's `Leaves.minted_amount`, 12,000,000, with the service stopped and the DB backed up
  first.

## Venue resolution, end to end (3 Dec 2026, UTC)

`node scripts/devnet/run.mjs venue-resolution` (`scripts/devnet/venue-resolution.mts`; steps and signatures in
`$DEVNET_DIR/venue-resolution.json`). Market `EP7JcXa4Em4h8fdSFDkJEwPW6VUDVpC5gDUaAySVAWL` (id 3130699985079955038):
"Will the Pyth SOL/USD price published closest to 00:05 UTC on 3 Dec 2026 be above $71.50?"

1. **Created privately** by the demo user with 20 mUSDC of liquidity, then a private MKT_BUY of 2 mUSDC on each
   outcome: [MKT_CREATE](https://explorer.solana.com/tx/3KMChmnWcr39mfyCz4FAcS2gyg1DCb5dUtw2cFGHxgJ9zFv7cHNURWbtru6vmxJrGcx4DJmooaurYYUufCQgaUC4?cluster=devnet) · [buy Yes](https://explorer.solana.com/tx/5mT6ZpWNPpkZTrVHw1QHg1ssSz9LJbHc84sAM4g5AvPbiEqywcvFNHMNEmPmW9o4ycKnq2Hk6X1EXMjybmFrNXjz?cluster=devnet) · [buy No](https://explorer.solana.com/tx/31zNvgmYipAAUygyQrmU254aTYAsoC13otbPt4jrfFTV42kgc5q8M185PXRi2HBpGgJvcoXycRPH2p4BzYU4z5At?cluster=devnet). All three are relayer-signed; the user's key and
   mUSDC account appear in none of them.
2. **The answer, read on chain.** Pyth SOL/USD (`7UVimffx…`) published at 00:05:15 UTC, 15 s after the close,
   $70.5466 ± 0.0212: below $71.50, so **No** (7 updates sampled around the close).
3. **Three bonded votes** (public, 1 mUSDC each): two for No, one deliberately for Yes. [vote 1](https://explorer.solana.com/tx/3mKBx37VzcqDqnE9rRb7LHvLpZBkXsW35vyuFnVEEaM9PzZQterRcii9UmQRiASQ5KTUdoVQJCFyDFAyv7HPvxH5?cluster=devnet) · [vote 2](https://explorer.solana.com/tx/5s1cf152ydXTDPT46pJqtPv28DBWaCgLZDvSSTMzfJAXbYubeSRqMyBAxSUGHGksUHdo6gfDeBMfTkNj95Z6idKp?cluster=devnet) · [vote 3](https://explorer.solana.com/tx/539UkAJD6uGEEeRFiCGL81ur17nymvNSDDCBsDHvo4msTsb4TENCrfNAMBiy8trWMg7ABkhmHNWPZwQXHbyJ5j5F?cluster=devnet).
4. **A dispute for Yes** after the 30-minute vote window, bonded 9 mUSDC (3 × the bonded total), which counts the
   vote first: [VotesCounted + Disputed](https://explorer.solana.com/tx/v7qwhyMxBKUwBnuq6DvNnGEQDNSxWPxL7E9Ff7wNePZrctamvB9pToeSkLaUXGMJHuD8kW7vt8xMQH9W37FkvnD?cluster=devnet). Then anyone escalates: [Escalated](https://explorer.solana.com/tx/4TM8NHqqXVhKmbtavcp4L61bi5i75qbS7UQq3M5e78CSWepyJgsnXNsNfDhJUuvNnXaTzmh7cCtwWaGEY3QH77kc?cluster=devnet).
5. **The committee** (2 of the 3 operator-held devnet keys) votes No: [member 1](https://explorer.solana.com/tx/4y4cLDUvZtNvHqyE12JHLekT9hBcwB2sS74V6FHccjA1G2N2SoQpLSpxK7atQh11WzopdEZeUaL8DpmETG4BT2xY?cluster=devnet) · [member 2](https://explorer.solana.com/tx/28v5nSzm4JehoJWh1EutoAX5pWY2akTwg6cC2GC2r9o2jFHTygudcMwZYdUcJ2ArdKQU4yPqK7Mup9AZop7TxsFZ?cluster=devnet) ·
   [CommitteeDecided](https://explorer.solana.com/tx/617VnQjorzBJWbh9KUeGKz7D8tyrznJsXSDagELqrCjEcYc4m6YyZMkTBYpSGrjbajUstPau2tbEVjtvgaLCzqvK?cluster=devnet) · [Resolved](https://explorer.solana.com/tx/5cEhwuE8KqEA87AWiQ2Sa7GnGg6wD7xQTBVnUELN1KvtwQd8JWCJ6DhfuEpdPrJLpkThRjsczUo94DgFiNYLkFzX?cluster=devnet) (winner No, by the committee).
6. **Bonds.** The two right voters claimed 6.00995 and 6 mUSDC: their own bond plus half each of the slashed 10
   (the wrong vote and the dispute). The first right voter also earned the resolver reward of 0.00995 mUSDC (the
   rule then; since the economics stage every winning bond shares it by bond, so each would get 0.004975).
   [claim 1](https://explorer.solana.com/tx/LgxLG38vArknnD76jpek6fhAAAtL8ks8kZxGbqz453Ymy735FNCLkUxsm7mFFAHRPgzxXCyiRgCSgLJ99vdhXYb?cluster=devnet) · [claim 2](https://explorer.solana.com/tx/5LuZFxi4AcFTEya4zCeQWtPmSbEhKDuJWkcysS6yYaheFMrq955Tvweu8VBQ18xCzE79X8tS5AkbKWri1C6Ep9yu?cluster=devnet). The wrong voter claimed 0: [claim 3](https://explorer.solana.com/tx/4ix65r8zp8bgfmEmZh9U8yJwmapbwz7LR85YjsM3bFNjkYXcRuFJheYrmt1ZztxjtmC48nSCE5kyJqBeS2iE1feZ?cluster=devnet). The disputer's claim is
   refused with `LosingDispute` (simulated, not sent). The committee members closed their votes and took back
   the rent: [close 1](https://explorer.solana.com/tx/4eabC8XieN8QXy87G46NxWpJXkoCEnLKVz7uijb2JUn5UfRpHWCgE2G23nKrm7vU9n3nbKV6CA4vmY9NzpvvuQgm?cluster=devnet) · [close 2](https://explorer.solana.com/tx/V84EKdNY7piydamfpvRCnS9XugNGnY9kyFwgrVXAaWLBxa4rCGyQoF89MNHRpNEcpfvA7i19LLFZ4vpf3LjHgPB?cluster=devnet).
7. **Private exits.** [MKT_REDEEM](https://explorer.solana.com/tx/2Atbffr92GyzVXjMkzob7nz66FcBrn2pz7NDuXTRfbHm7vLsNKrGTwGs7cQ86Scz2BAqnVMc42huCGCbsseXKGtC?cluster=devnet) of the 4.254388 winning No shares, and [LP_WITHDRAW](https://explorer.solana.com/tx/PQbKeqMD428cHQrHTekPvHaSmVfGWg4tzPyFx1A5TuFue65CybpVdbhPUKMSwJY1yY2yA57YR998TaFw3X3RCdr?cluster=devnet) of the creator's
   19.99 LP units. Both are relayer-signed, and the user's key and mUSDC account are absent from both.

The voters and the disputer are devnet keys made for this run (`devnet-voter-{1,2,3}`, `devnet-disputer`, mode
0600), funded by the deployer.

## Evidence pots and the AI resolver, end to end (3 Dec 2026, UTC)

Both programs were upgraded to `d08a320` first: [`veiled_venue`](https://explorer.solana.com/tx/2QQnJWB6bMzkqFaxGcHKXJADX6o9uT1ntF1LFu3qcwXgwGzAjPKf4MPyPFJL6FtVe3dSM68CvcusNZNHbuF9oo1U?cluster=devnet)
(extended by 110,000 B) and [`veiled`](https://explorer.solana.com/tx/466Bkrz6Lv1NkwcCDcv622bVAfLDU4u7iU3xnzKvTbpr1p2zRVBQyudaRuUoHYzpQzoWshc1ycu2XKAHUk62Fvkx?cluster=devnet)
(extended by 10,240 B, the loader's minimum), each buffer checked against the build's sha256 before the switch.

Market 3046565608907295194 (`FNeypy…5QqB`): "Will SOL be above $67 at 07:40 UTC on 3 December 2026?", read from the
open of Coinbase's 1-minute candle. Created privately by the demo user
([MKT_CREATE](https://explorer.solana.com/tx/5Mc6Qf5nLMGBer2x49C5XbJTMLLY4pEXKhc4thsEAtmwK16jahc4EuUvY3J6uJqhsvWSnzjH9dxqXyFkC14vrcjz?cluster=devnet),
`venue-demo-markets --short`), then a pot opened by the admin with the AI judge `2W4b5V…` (stake 5, subsidy 50 mUSDC,
cutoff = the close, 07:30): [open](https://explorer.solana.com/tx/5at4jQ7m3HCJ14NSrtRp6y7SNj169jo78NXisC2V2XLUt6sq4FbPBhKuW5wCQ8VTjuQbrVsSAvsnd2bepA7dChzD?cluster=devnet).

| # | Sent by | What it said | Verdict | Forecast for Yes (refresh → after) | Commit · judge |
|---|---|---|---|---|---|
| 0 | agent (`evidence-agent send`) | SOL $67.41 at 06:12, $0.41 above the line | new information | 50 % → 66 % | [commit](https://explorer.solana.com/tx/iDqSYok4u7riAcHrwzfVZSAG4rNbkHjpb4tqRbBQ79ZEnMCYDwAGKBzo8tidqiNqCxxKovZxLqRCYhKhfyTKcd9?cluster=devnet) · [judge](https://explorer.solana.com/tx/4GoXWVmJ5Yey4ru9C2Wth93j8BxqcTPJBLChT18k3w8dw7ME7DW7q8uHB6bPurFjLLnwXvP297dYRzr2vJpVuDwN?cluster=devnet) |
| 1 | agent | "about $67.4 this morning": a restatement | duplicate of #0 | 73 % → 73 % | [commit](https://explorer.solana.com/tx/4qe7cpVVcAfDeZ5ChXuu4NWhzr5qPJaoYvz5ApkmWRj58WdiobvxNTGVjCMKoLUrzisLbyejkJkZBYUBzkaRg27B?cluster=devnet) · [judge](https://explorer.solana.com/tx/4KAwqBeRzVKNM2D6pwzSxyUA2iyTxkvMQMEpdGh983gGHMqNh95wHmb37Tqpi9RFDwCBiY2txSD5U8cqvGiiU9Au?cluster=devnet) |
| 2 | the web app (`evidence-devnet.spec.ts`, the tester's browser) | SOL rose to $68.27 at 06:32 | new information | 70 % → 91 % | [commit](https://explorer.solana.com/tx/5gkMx8CEyepggU897LYt2Y2CLQDi9y9uHj2ZQ6U2eWDm1T2MWNve8ErVtJ2omEuZoEqp3eVC1haQ5dSkZPm8Vxx1?cluster=devnet) · [judge](https://explorer.solana.com/tx/4T585qmW3BdjFMBwju93kWdgLVvxfQ6H568nafeZ9LPrMUQRPZLgRX6iSnu7rCMHrwWz8H968p4VqQTGLVCjPdLt?cluster=devnet) |
| 3 | agent | SOL fell to $66.62 at 07:18, below the line | new information | 90 % → 27 % | [commit](https://explorer.solana.com/tx/3zugZ3Vn3HyaoaWumwYMSBk5ZBPp35ADxNaFcoxX6or3zjgrUQ9vS3nKQXgQJuB9DhLf65cXkFqCYqrZ8hzk4gZ1?cluster=devnet) · [judge](https://explorer.solana.com/tx/5MhTJyhrT8mwURPB49euCkbmxHVLwom7sXpKbbWWKMpGUhMCy4RMaEPaYq9PtdL1TjHHNeRfX5uS4qRDQoh6vkZd?cluster=devnet) |

Every commit is relayer-signed and names neither the sender's wallet nor its mUSDC account (the script and the spec
check it). Until the cutoff the API served each item's verdict and numbers but not its text, and each receipt
redacted (`duplicateOf: 0` on #1). At 07:30 the texts and the whole receipts became public; the receipt for #3 shows
the judge fetched the linked Coinbase ticker and saw $66.65 at 07:19:06, and the sha256 of the served receipt JSON
equals the hash the judge committed.

**The answer.** The 07:40 candle opened at $66.65: **No**.

**The AI resolver.** At the close (07:30:29) it declined: "the AI does not vote yet" (the reading was 10 minutes
away). At its next look (08:00:29) it read the candle and cast a bonded vote for **No** at confidence 0.97: [vote](https://explorer.solana.com/tx/67MoocQDrie1RgGjmyitNGfNtN96Hs9JjvjTpw8gXNhvXn71CM7QYcMbo7mQQPRj3bAZPTvcvuCQ6m77yn4iFFKX?cluster=devnet), its evidence string the [receipt](https://veiled.mdloglabs.org/v1/ai/receipts/c5e0db497a9c495cd40212e2ba6bad40d0ef2ff383d9168c59fb632c73bb5fdc) (the candle URL it fetched, and its reasoning: "its open is $66.65. This is not above $67.00, so the market resolves No").

**Votes.** Two bonded human votes for No, 1 mUSDC each, with the candle as evidence:
[voter 1](https://explorer.solana.com/tx/4XD9QJSNPCYLmq7GQ82WYztfvnyNme7hf96wCEzSWbJ93AdyPEBnWGHjtgpE8wDjJNps3WfjaHCYgjN7ssuFKmF3?cluster=devnet) ·
[voter 2](https://explorer.solana.com/tx/4agPWTByhkE8WDaMqXLGcSPt5GdKavKx6w5zms21CvEbXmvnixqX2fmMmAmYdN43MwpKmokTKtgDEYXFGGZCu2yb?cluster=devnet).
After the 30-minute vote window the votes were counted ([finalize](https://explorer.solana.com/tx/vRSqrZzaCg5nxhqtS8otnJMNyrmbUR5Hjk6BAXw3Z482XeNfmzRwtv23mMMw1k3iqLthsmKfkAhJEHD8peVRQqC?cluster=devnet): 3 voters, all No); after the 30-minute dispute window, [settle](https://explorer.solana.com/tx/3oa5j3Ra2n28WoVL1eN6Y41uuB3Zv5Vbpm2BFbHGvGJXv11pvm97R3jTFAF12BTpxb6n2sVnQR7xUsJAmjjmJCnc?cluster=devnet) resolved the market **No**. The bonds came back: [voter 1](https://explorer.solana.com/tx/cwnwzoxSdFsgetwXe7gmAzxStLSA7dXooJ9aRMSia7DmsAJot2gwzX9WHSYbAwk4zBYXeXYdSWzpz7HX1kkyXVg?cluster=devnet) · [voter 2](https://explorer.solana.com/tx/4EbWkAZfE7eHGNNfJTJLgXPahosZeMTpRUrb4wA9n2kNgSV3xAcaKi1218K6im3enQLTp3GAaFobRuTEu54Ne7hc?cluster=devnet) · [the AI](https://explorer.solana.com/tx/67EVvZteJemJKKQutf6QBGvZVcYU5AwDoCPNVKF5BmtcDKnh6Y2HiQnqvdQRPNbfa5HqvrjQjD1dVhy85Pu9oUGn?cluster=devnet) (the keeper claims it once the market is final).

**Claims** (EVIDENCE_CLAIM, private and relayed; the payout lands as a USDC note, less the 0.01 relayer fee). The
program computed each from the forecasts on chain, with No the winner:

| # | Δ score (×1e8) | Paid | Claim |
|---|--:|--:|---|
| 0 | −18,560,000 (moved toward Yes) | 4.06 of the 5 staked | [agent](https://explorer.solana.com/tx/rv1SNMJxogjjMPfrF6nnswLHyGWxiCXVjnceFGgodCJzCTB2s3SpKqQh8UdyMLDgnuNGjaJWbE3LS1Z53PgTgHd?cluster=devnet) |
| 1 | 0 (duplicate) | 4.99: the stake back | [agent](https://explorer.solana.com/tx/4cZGZ6o8saHHs43hbzAgTyjVyUYYEinsqk4G5rjvqkP2gRc6GYM5Eq5PeNbG2WoNBMCHzwCu4DDnYFETHQriaMcr?cluster=devnet) |
| 2 | −33,810,000 (moved toward Yes) | 3.30 | [from Portfolio in the web app](https://explorer.solana.com/tx/3LxexdvtP6zV6h8644BDtsqTpDzNdA18HE8tYHMoGxXWaXomWU4EmG7XYdp6Zc8Zu82znW4yzqSCpu17MkdiJu6Z?cluster=devnet) (relayer-signed; the tester's wallet is not in it) |
| 3 | +73,710,000 (moved toward No) | 8.68: the stake plus 3.69 from the subsidy | [agent](https://explorer.solana.com/tx/5H2tPunnLFWHdazWdzMGToKDGYz84Asriui8oCJJMw7hbZhoMx4KtCjT3mNLsFzQqtvzEV97ei7gxWNJN7BfxdWq?cluster=devnet) |

The pot kept 48.933 mUSDC: the 50 subsidy, plus the 2.62 lost by #0 and #2 (held in the pot; since the economics
stage `sweep_evidence_pot` sends what a closed pot holds to the Treasury), less the 3.69 paid to #3. Its funder can take back only the part no item earned (`close_evidence_pot`).

A second pot, on "Will SOL/USD be above $70 at 00:00 UTC on 15 Dec 2026?" (3103259059688688541, cutoff 7 Dec
12:00 UTC), took one agent item the same morning: SOL at $68.31 and needing +2.5 %, judged new information
(the judge's refresh 60 % → 44 % for Yes). A third pot is open on "Which of SOL, BTC and ETH gains the most in
December 2026?" (6971941852176166373).

## Real-event markets, opened at the AI forecast (3 Dec 2026, UTC)

The market list now shows real events that settle within days, each with a source the resolver can read and an
evidence pot. `venue-demo-markets --events --review --open` ran each spec through the create page's AI review (five
scores, all 7 or more, and no open market already asking it), created it privately from the demo user's notes, asked the
resolver for a forecast (`claude-opus-5-5`, reasoning kept in `$DEVNET_DIR/venue-event-forecasts.json`) and bought it to
that price. Then `evidence-pots open <id> --p0 <forecast>` gave each a pot: stake 5 mUSDC, subsidy 50 mUSDC, cutoff at
the close, judge `2W4b5V…`.

| Market | Question | Trading closes (UTC) | AI forecast | Price now | Create · pot |
|---|---|---|---|---|---|
| 7871014118094089206 ([`FHMx1V…fEZL`](https://explorer.solana.com/address/FHMx1VMeYQSuMZKpjgmdLxKr8nzV3ig2mmPGzzcFfEZL?cluster=devnet)) | Will US nonfarm payrolls for November 2026 show a gain of 75,000 or more in the first estimate? | 04 Dec 12:00 | 35 % / 65 % | 35.0 % / 65.0 % | [create](https://explorer.solana.com/tx/tGhzK2ELCZ3oMcmEAk8ZHq8QJDWiQuCJRnvMokRS5FBd4QQdWN73ydR4K5SU3pw9MNdbjgdqSd1ACaaJhC1kwBK?cluster=devnet) · pot [`Gfrgdn…GhLu`](https://explorer.solana.com/address/GfrgdnZHsUPpPwHm2mPM4k1tqKF9473gdh16xHL4GhLu?cluster=devnet) |
| 1468606862298852765 ([`JBaTXD…QnPm`](https://explorer.solana.com/address/JBaTXDcdUTLgSejFT9vYxFAPohwxB4xvkwRPF4MFQnPm?cluster=devnet)) | Will Nvidia (NVDA) close at or above $150.00 on Friday 4 December 2026? | 04 Dec 14:00 | 60 % / 40 % | 60.0 % / 40.0 % | [create](https://explorer.solana.com/tx/66KusE3etWWcY8zkunv5jwxsz92Uxk8Amw8rZGAWDjULkeW1YhHy9B4yw7jxiqSdS5bRsBZzVcv2X818bEEY8cy7?cluster=devnet) · pot [`33u7VV…mhrw`](https://explorer.solana.com/address/33u7VVassUMqbQZwAu2fsNSepEpXEGehgUPxiERHmhrw?cluster=devnet) |
| 857595418991377614 ([`8GkpW2…GABR`](https://explorer.solana.com/address/8GkpW2f8zWXGPB1zrR26ooUEtxTGt9qNkSMiBeUpGABR?cluster=devnet)) | Will a geomagnetic storm (planetary Kp 5.00 or more, G1 or higher) occur between 5 and 10 December 2026? | 04 Dec 23:00 | 35 % / 65 % | 35.0 % / 65.0 % | [create](https://explorer.solana.com/tx/4TEYdxuVHHkaa1zvtzjqk2yAw7ZoGrjHjKmBmX6f97zZXZ8akFc8bN26FD6pV1JUoFWDEuPSp7eq6bkCyMqUArgz?cluster=devnet) · pot [`8hoJLM…jzdV`](https://explorer.solana.com/address/8hoJLMQAayaZmqzCzxvxCtdW5GLXtyRHSp13Y3BFjzdV?cluster=devnet) |
| 3862375223701941078 ([`AJF7dD…4nDc`](https://explorer.solana.com/address/AJF7dDR76hJLEJgK3mLKvR8ziewm6xjvApjY9x7X4nDc?cluster=devnet)) | Will turnout reach 50% in Slovenia's referendum on the ZIURS law on 6 December 2026? | 06 Dec 06:00 | 4 % / 96 % | 5.4 % / 94.6 % | [create](https://explorer.solana.com/tx/3TknjfTLMXu64Z8P9HuGKftTV8WmTRcURe5ZFrb8T4kkKPXbKQpDdQt9FDX8DqM6aFzCNPMuqS7iLmBEvALX9XES?cluster=devnet) · pot [`4YAGDU…xsJi`](https://explorer.solana.com/address/4YAGDUydq99nLG1Na2dGZ7nBSwKnFJNUmz4bEjRXxsJi?cluster=devnet) |
| 6496814324861347077 ([`H17k9m…XJfL`](https://explorer.solana.com/address/H17k9mWTqAPosXBnVH5r4K7WLUQFXuDLsYpB6mH2XJfL?cluster=devnet)) | Will George Russell finish third in the 2026 Formula 1 Drivers' Championship? | 06 Dec 12:00 | 58 % / 42 % | 58.0 % / 42.0 % | [create](https://explorer.solana.com/tx/5brzGZuBrvsr2tjLqQm1TJ4prjHE9iAVFtBPuCz72JnDaFsXoJFTtPM2j1X87n9KoVEGV6FgAU9GsS4uc4oY5cxG?cluster=devnet) · pot [`Gd3Lca…2eYF`](https://explorer.solana.com/address/Gd3LcaNkS1iQvsPByHXopURCHD96rUUASCdDz6AR2eYF?cluster=devnet) |
| 8937046106035693382 ([`8ve31X…wRM3`](https://explorer.solana.com/address/8ve31XDKA9BVNTEwx7RKWQPcUSZF3CBcHkZ4X6vhwRM3?cluster=devnet)) | Will SOL-USD close at or above $65.00 on Coinbase on Sunday 6 December 2026 (UTC)? | 06 Dec 23:00 | 56 % / 44 % | 56.0 % / 44.0 % | [create](https://explorer.solana.com/tx/33fdYWJeRwDWFXicwKdw5yqqwcQnpaf5Mxdsp6ftBovA9WY9CFcA23K1DGRM4p3G9vCBnRnmA7Gvu2ok9VifJqxr?cluster=devnet) · pot [`BY4ueF…z1N9`](https://explorer.solana.com/address/BY4ueF26XkE7ZVPT4aftgUvFwFEsthW8Qv9Brq4Gz1N9?cluster=devnet) |
| 5701732483348338111 ([`ADaKWi…KXgM`](https://explorer.solana.com/address/ADaKWi8nUhXLxBDMpCTr5zwfGDDhHsLpUprwqEAiKXgM?cluster=devnet)) | Will the Rhine at Kaub read below 85 cm at 12:00 UTC on 7 December 2026? | 07 Dec 06:00 | 43.75 % / 56.25 % | 43.8 % / 56.2 % | [create](https://explorer.solana.com/tx/38g5meFt6vAa4YrH45qBRWG5ZXBkxCLALzq96zgPkGSADHfEn6qTGGEmZncKDZ38dBVj7AoN9gupUKu4G8wSGDsa?cluster=devnet) · pot [`BbyRF1…j9hb`](https://explorer.solana.com/address/BbyRF1pUCGcFUjMstj9F1fC895c4i5NwgHseDURDj9hb?cluster=devnet) |
| 5283897128477833718 ([`7fkiCL…n6uK`](https://explorer.solana.com/address/7fkiCL2iChGAG4V7zkGGjvQ8YeD3nX6bNm6Etv99n6uK?cluster=devnet)) | Will the ECB's euro reference rate for 7 December 2026 be at or above 1.0850 US dollars? | 07 Dec 12:00 | 52 % / 48 % | 52.0 % / 48.0 % | [create](https://explorer.solana.com/tx/51Kr4zQ22TTeGaY7SuGW2SfN5vjg7w8PogybAAyd554e9GK7CrKtwSnNtWPibPfECV8kthXTXD9xShbZZFXiZ53w?cluster=devnet) · pot [`GWRbBX…AaQh`](https://explorer.solana.com/address/GWRbBX5vdBwSrq4Ymt6j14tJ48Wmkega6sTVjvcAAaQh?cluster=devnet) |
| 5556459122724637314 ([`AtHap5…NeZn`](https://explorer.solana.com/address/AtHap5rhVy4chw9U2nxFRY3YpKp8i9k9qP5AtaPZNeZn?cluster=devnet)) | Will the Bank of Canada's overnight rate target be 2.50% for 10 December 2026, after its 9 December decision? | 09 Dec 13:45 | 80 % / 20 % | 80.0 % / 20.0 % | [create](https://explorer.solana.com/tx/5eqdCvBeETGnFE69hnUMFKJUAYu5hzPytqQzcbm5V4DFZee45ceJxWEdkv1iHRVGdWCf1JKygexiQegpoviUNRfq?cluster=devnet) · pot [`DMfjp6…gndS`](https://explorer.solana.com/address/DMfjp6zhx6BcnNQtALSdLYcBfPYUyU3j9YxaDeeLgndS?cluster=devnet) |
| 8877569551314935789 ([`9E51vj…tVsA`](https://explorer.solana.com/address/9E51vjJsCkbDafoiXNrkQ19oqjWqVHfQDxt3nDVdtVsA?cluster=devnet)) | Will the upper limit of the Fed funds target range (FRED DFEDTARU) be 4.00% for 10 December 2026? | 09 Dec 18:00 | 60 % / 40 % | 60.0 % / 40.0 % | [create](https://explorer.solana.com/tx/2SZiFGuuLV5SSUMbaM7x1Dio8XyAdA1iSgB1ZpatvrTSoBifCHwWukv9bvng5334G4aPz6TWKHTAmUGYh2KCjysP?cluster=devnet) · pot [`3nddBZ…qKSK`](https://explorer.solana.com/address/3nddBZFYQbMXWnCyrdfdVNBhxxikTzy4LsuhdCDTqKSK?cluster=devnet) |
| 4330544207146105144 ([`4eRy6y…yvPH`](https://explorer.solana.com/address/4eRy6yCuN7fKM9nu3rYTbbfT5XTuAUNxh5JsxCB7yvPH?cluster=devnet)) | Will SOL-USD close at or above $70.00 on Coinbase on Sunday 20 December 2026 (UTC)? | 20 Dec 00:00 | 43 % / 57 % | 43.0 % / 57.0 % | [create](https://explorer.solana.com/tx/j9CCtEetF8iRFRtxtjGEa83m4gVL7BjxMdkMCYSGkeoJowcMC9rYtq3vKinoxdJ9YMZCLr9RarN638enQFAp1rB?cluster=devnet) · pot [`Frg6Aj…Dr3u`](https://explorer.solana.com/address/Frg6AjXrpg7U6EZdHNVE84nm3RfkAgCQCcijaNLxDr3u?cluster=devnet) |
| 1077962700139440643 ([`72Ecwh…c2T1`](https://explorer.solana.com/address/72EcwhZWyhdfZrgX33N5Au2s8mVNvwPBTY1qgbpHc2T1?cluster=devnet)) | Will ETH-USD close at or above $1,600 on Coinbase on Friday 25 December 2026 (UTC)? | 25 Dec 00:00 | 50 % / 50 % | 50.0 % / 50.0 % | [create](https://explorer.solana.com/tx/55DYLHpfKyhcfBf5DrxV6RoQt7ZrJ4NzAcZgtGwf457eLGQF1vtM7eKnW7bp1pWjq359g9x1UE5143EMDmLs2FqD?cluster=devnet) · pot [`HGtLZn…5uUC`](https://explorer.solana.com/address/HGtLZnWpZuag32EGyD6tqkPyQQFEfuM6F8YnowDu5uUC?cluster=devnet) |
| 5392820611297590755 ([`212SEw…r6DS`](https://explorer.solana.com/address/212SEwAiCPCq3zNkk6k9Gmn4AP7LGuJHmbXxT84pr6DS?cluster=devnet)) | Will BTC-USD close at or above $55,000 on Coinbase on Thursday 31 December 2026 (UTC)? | 31 Dec 00:00 | 47 % / 53 % | 47.0 % / 53.0 % | [create](https://explorer.solana.com/tx/4sEXRd6uP687uSAQu4dKQn9qNRWda2eCFpmghDZoNMxwBtGCLwmqHSyCxngJW2XayCM756aFxP8rfn71mA3ddi4o?cluster=devnet) · pot [`EiEuuE…4LyY`](https://explorer.solana.com/address/EiEuuEAZX5Bzi4efP8WhSPuZh38PMVbrV9rddMu34LyY?cluster=devnet) |
| 5585620736154680337 ([`AS3VmR…kxwh`](https://explorer.solana.com/address/AS3VmRDEEtWMJVrdpkcLG4AsfBwUG76oHJ1nfvi5kxwh?cluster=devnet)) | Will a geomagnetic storm (planetary Kp 5.00 or more, G1 or higher) occur between 20 and 25 December 2026? | 19 Dec 23:00 | 36 % / 64 % | 36.0 % / 64.0 % | [create](https://explorer.solana.com/tx/hadais2Ag1sL1tj4WzcL5qYg4nH5TNtAKiPY1SMhbh3tzpkKdd6EkAdupizqi7ySjSdDZaX6Yqwd3ci4Hq4k27R?cluster=devnet) · pot [`oCSY3r…s1oQ`](https://explorer.solana.com/address/oCSY3rQviJV9BkaMoL4M155qHNmJxtuqZ34x4dms1oQ?cluster=devnet) |

The last four were added later on 3 Dec (`--only=<keys>`) so that some markets stay open while the judges look: they
close between 19 and 31 December. Their first review asked for fixes (a wrong reference close, a source window that
started in the future, trading that closed an hour before the decisive candle, and when the Kp feed may be read), which
went into the specs before they were created.

Slovenia's turnout market opened at 5.4 % rather than the 4 % forecast: the opening planner clamps every target to at least
5 % (an extreme price costs without bound) and stops within its tolerance of that target.

Four specs were not created. A GitHub release-tag market for Agave and one for Kubernetes
were dropped when the tag API answered 404 to the source check, and the SOL market above took their place. The review
refused a chess market (the 2026 World Championship) and a Swiss Federal Council election market twice. The first time,
the sources were news index pages the resolver could not read for the result. The second time, the source was a
Wikipedia article, which anyone can edit and which the resolver could not check against the official result. Both
specs stay in the script, and the script skips them while they are not ready.

The older demo markets that opened at uniform prices without a pot (`4910466661851116658`, `6827298406178734425`,
`3542846405604944757`) are hidden from the list (`$DEVNET_DIR/venue-hidden-markets`), as are the smoke and test markets.
They stay readable by id and claimable. The list shows 12 trading markets, every one with a pot, plus the 2 settled ones
of 3 Dec.

Since 4 Dec the app creates and lists Yes/No markets only. The one 4-outcome market, `best-december`
(`6971941852176166373`), is hidden the same way (`venue-hidden-markets`): readable by id, its pot and positions
claimable, off the list.

## The evidence advance, live (4 Dec 2026, UTC)

`veiled_venue` was upgraded to `648e707` (design §3.5): [upgrade `38XQP4…r2S9`](https://explorer.solana.com/tx/38XQP4tHkmwm3yuZYLhBS8s6nQre7YHHCvDKc4yGtQJQ1YpvvG5bLsCpgCGkYLGVr3NMGDNJ8R4VraJxrueYr2S9?cluster=devnet)
after extending its ProgramData by 10,240 B (the ELF grew from 984,016 to 987,808 B; sha256 `82219ae7…`). The pool
program did not change. The API and the AI keeper were restarted on the same commit.

The advance was taken on the Slovenia item, `#0` of market `3862375223701941078`, judged new information (Yes 7 % to
35 %), with the SDK's `veiled-agent` installed from the npm tarball (`npm pack` of `@veiled-markets/solana` 0.1.0), not
from the repository:
- `veiled-agent show` listed `advance open now: 0.50`. The command fetched `spend_v2.wasm` and `spend_v2_final.zkey`
  from the site and checked their sha256 against the ceremony's.
- `veiled-agent advance 3862375223701941078`: [`47uYzn…XWPC`](https://explorer.solana.com/tx/47uYznhkmGgtpnhXWbAUHWWixEcgdMeKkdF1FjhoAoDnZLMi1SDy25Bah64kKpgSZqn5fnDAixAB584CXZxWCWPC?cluster=devnet),
  signed and paid by the relayer (`WryP7s…`), not the agent. 0.49 mUSDC (the 0.50 advance less the 0.01 fee) arrived
  in a private note; the change note keeps 4.50 of the stake.
- The item was committed before `prepaid` existed (168 B). The advance grew it to 176 B, the relayer paying the rent
  top-up inside the venue call, and wrote `prepaid` = 500,000. The pot's balance went from 55.00 to 54.50.
- Refused afterwards: a second advance (the relayer's quote answers `evidence_advance_taken`, with the rest, 4.50),
  and a claim of the rest before the market is final.
- The market page shows "0.50 USDC of it paid early as an advance" under the item. When Slovenia's result is known,
  the claim spends the 4.50 note and pays the payout less 0.50.

## Crowd-seeded launches, live (6 Dec 2026, UTC)

`veiled_venue` was upgraded with the launch minimal cut ([LAUNCH-DESIGN §7](LAUNCH-DESIGN.md#7-effort-minimal-cut-upgrade-risks)):
[upgrade `kLyMuG…VePd`](https://explorer.solana.com/tx/kLyMuGZpNsZXdDYKgZo8brFKbzdqH5DQhPTLn89DMa5adfEEmtzYKQwhbz22JjN3F7gYVYBkzHoFP7cKEkLVePd?cluster=devnet)
at 00:19 UTC, after extending its ProgramData by 81,920 B (the ELF grew from 1,016,608 to 1,091,776 B; sha256
`4c926391…`). The pool program did not change. Create was paused from 00:03 to 00:19 UTC; turbo, trading and exits were
not. Before the upgrade every live `Market` was read: the 8 bytes that became `launch_lp_rate` were zero on all 28.
Afterwards the live turbo e2e (`turbo-devnet.spec.ts` against https://veiledmarkets.xyz) bet, settled and claimed a
round privately, so the alias leaves turbo as it was.

The first launch, `node scripts/devnet/run.mjs venue-launch demo` (record: `$DEVNET_DIR/venue-launch.json`), for market
`5434802403434267666` ("Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?"):
- The text passed the market standards when posted, then the team key `DVss8N…` proposed it:
  [`propose_launch`](https://explorer.solana.com/tx/upG9Fj7rq4rpUEp5L3KpBFdS5AHkFsTYhdxkRJjPSjnfMVTsv7sLQiXkugmz2wpYzVC5jt1kUa9fXHu3bp4M52D?cluster=devnet).
- Three team wallets deposited (public by design) and pledged privately, four times, each relayed and signed by the
  relayer (`WryP7s…`); no pledger's key or mUSDC account appears in any of them:
  [40 Yes](https://explorer.solana.com/tx/3t2HL66aZghg24GEBvJZJ2ddnYV7aRVjVaEY3Kw3mdXvJeBVqaoyYzoHJuFGnGSK69MyHAxqoMdisu9GabFamLWN?cluster=devnet),
  [25 No](https://explorer.solana.com/tx/4DF4FpCXGpS6kLFpXXgmZZLFuoFugAcuqJp8DUf9peJnq1GuK22tB7eQcXCXCU4qkjH5eQgnCkxF6AuSvnUi6oW8?cluster=devnet),
  and a 10 Yes + 30 No split from one wallet:
  [10 Yes](https://explorer.solana.com/tx/5cQUpX8p3Aq8PuE4WuQ5MUrbieEM75BsmdxREGHZzSqjcdDrVJTAz8DXMvkEcwtq336Hc9x2YU27THDeLNiziSmz?cluster=devnet),
  [30 No](https://explorer.solana.com/tx/4Kt8t5DNJVNdFxyS6pyKpnQzRm48sAXvzPp6AMfV1MztpQtm2p1TRN371AgcrFHLyJBx7wxnLaKzUiRtrRd9qrU7?cluster=devnet).
  About 210k CU and 960 B each, the same as a turbo bet.
- [`graduate_launch`](https://explorer.solana.com/tx/4JxwV96468ovJCHzj6vQnVpGL4vh7HHMtxf5eUvsgPZ82TfGAbqwDNBRcaU7SbJKzbtCF1Kp1E3PbjFGRVbnbuQf?cluster=devnet):
  Yes 50, No 55 of a 100 mUSDC threshold; launch fee 5.25; reserves [52.25, 47.5]; the market opened at 47.62 % Yes,
  equal to Y/A to the basis point and to the SDK twin; `launch_lp_rate` [99,750,000, 90,681,818].
- With no trading after the launch the twin values the positions at: 40 Yes → 58.9 if Yes, 19.0 if No; 25 No → 11.87
  / 34.55; the split → 28.97 / 46.20. The exits run after the market resolves (its candle is final at 00:00 UTC on
  8 December).

Later the same day (read from the chain and `GET /v1/venue/launches` on 7 Dec):
- **Graduation by the keeper.** The keeper's crank (`8f05b02`, committed at 01:02 UTC) sends `graduate_launch` for
  each funded launch every 15 s, signed and paid by the keeper key `DVss8N…`, which the devnet script also uses.
  Launch `1808403917719493186`, proposed by the script at 01:39 UTC, graduated with that key at 02:34 UTC, 5 s after
  the pledge that funded it:
  [`graduate_launch` `5H3Mn3…pTgq`](https://explorer.solana.com/tx/5H3Mn3XRrHyCwT7KYZGVBNo1cJ8AH6g6AjwPshboS9KuUvnHHTvB2xexv7DzLQStEzjxpQHB1zMr3pz7X7LjpTgq?cluster=devnet).
- **Proposal through the API.** `POST /v1/venue/launches` (`bc4c95d`, committed at 04:53 UTC) has the relayer sign
  and pay `propose_launch`. Launch `143106278283593726` was proposed that way at 05:02 UTC, signed by `WryP7s…`, so
  no proposer's wallet appears:
  [`propose_launch` `3dFhJe…TtX3`](https://explorer.solana.com/tx/3dFhJeUWQx2pUmmtLRwW6pnNtZTVdHs1zvvcVy1H6impajNT8RZQ9Zj7acJhe8PxV3MJRkLPTUXrBgsVEXqqTtX3?cluster=devnet).
  It graduated at 06:19 UTC with the keeper key, 1 s after its last pledge:
  [`4XD9po…cRC`](https://explorer.solana.com/tx/4XD9poSi4vJMh5yk1RdqeeYSwL5HT9dwdjXLjHqnavLLFJzQ9jTNFqrKai8cq4seUQhnuJ86tNbiQ7snebtzUcRC?cluster=devnet).

## Turbo on Chainlink Data Feeds (6 Dec 2026, UTC)

`veiled_venue` was upgraded to read Chainlink Data Feeds as well as Pyth (`f856003`). The owner of a feed's price
account picks the parser: Chainlink's store `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny` (a `Transmissions`
account) or the Pyth receiver. A Chainlink feed's close window may be as short as 20 s. The ProgramData was extended
by 16,384 B at 07:30 UTC ([`2qCFbj…pUi9`](https://explorer.solana.com/tx/2qCFbjZDV16q9o78wkcfyGS2j8zA4J4MwykH8DuhtGoxewdGgyQXWY23pnv1svnDrhewvswfpLNsJrESgrsSpUi9?cluster=devnet)),
and the upgrade landed at 07:47 UTC, slot 530,032,839 ([`646Frt…TB9o`](https://explorer.solana.com/tx/646FrtpQWSPgUp9kWApeqG6fN43nKva1tyyM82LyA47gneD4TeFWpTcRAU5vUGCh5RYD3f1eeQvqAR7HAdVSTB9o?cluster=devnet)).
The pool program did not change. Both 6 Dec upgrades left the ProgramData exactly the size of the new ELF plus its
45-byte header and returned the rest of its rent to the admin with the buffer's (17,386,400 lamports at the launch
upgrade, 31,600,400 at this one), so it is 1,095,933 B now, not the sum of the extensions.

At 07:48 UTC `turbo-feeds` pointed the four feeds at Chainlink, each with 300 s rounds and a 30 s close window
(`set_turbo_feed`, signed by the admin): [SOL](https://explorer.solana.com/tx/4jhxKwh5KZwd5CmkNc8xG55zymXqVh34Z9QUUFeW9x9Qy2TcW3eeUPSz9vxpjcRSMNBYATqgUNUCJvMZ3yqJvikk?cluster=devnet) ·
[BTC](https://explorer.solana.com/tx/2rfZCMEaRcfopPtWbrBQ2DF9ZA7aXnXu7hzXrP1SNyKhT8eQLNSbA1Mk6TJub8JvQfaLoVQ2g9VmYWgoaMamrLg2?cluster=devnet) ·
[ETH](https://explorer.solana.com/tx/bWu3baTJDwzJYfPQ11rK8BiFwEhX6wXFe7oWrqvgAikRnZQdMEnvbCPGWcwVQEHyMCNK67mKPZJTX5YAQuCFNoG?cluster=devnet) ·
[LINK](https://explorer.solana.com/tx/4FmKuuVsStpMbw6C8ajBR3Mws3vFHpXMrcCt2TxFJ96C5eH8sMurL1zG2ajcyHDSVSQ6wdD5PTcf6bX5GVbDB19k?cluster=devnet)
(the ETH and LINK feed accounts are new; addresses in the table above). The last Pyth rounds opened at 07:45 UTC (SOL
and BTC), and the first Chainlink rounds at 07:50 UTC on all four (`GET /v1/venue/rounds`, `oracle`). The API's Pyth
Hermes stream now carries Pyth feeds only, so `live` is null on every feed, and the Turbo chart polls the feed's
on-chain answer each second.

**One price ends a round and starts the next** (`7cc00d7`). Since 12:20 UTC the keeper settles the round that ends at
a boundary in the transaction that opens the next one, on the first update published at or after the boundary, so a
round's price to beat is the previous round's close. The first such SOL transaction,
[`wi45sJ…F1Nd`](https://explorer.solana.com/tx/wi45sJTtQ1a8GMcVirum8ZmT3yBse3AkF1hL2ZpSeEKJicHs4qLaPUvHapyq5EZhMxMNjcuWdHaCAcpsX1gF1Nd?cluster=devnet),
settled the 12:15 round and opened the 12:20 round at the same $60.414744. At 12:15 the two were still separate
transactions. A round settles on its own only when no open can carry it.

## More event markets (5 and 6 Dec 2026, UTC)

`venue-demo-markets --events --review --open` created seven more markets privately from the demo user's notes,
each relayed by `WryP7s…`, and moved each to the resolver's house forecast with private buys (`claude-sonnet-5-5`,
kept in `$DEVNET_DIR/venue-event-forecasts.json`). The three of 5 Dec each got an evidence pot (stake 5, subsidy
50 mUSDC, judge `2W4b5V…`). The four of 6 Dec (`adc3e6b`, Culture and Politics) have no pot; the AI and team voters
cover them as listed markets without one. All seven passed the market standards check.

| Market | Question | Trading closes (UTC) | AI forecast | Create |
|---|---|---|---|---|
| 5015384663213071497 | Will Nvidia (NVDA) close at or above $140.00 on Monday 7 December 2026? | 07 Dec 14:00 | 42 % / 58 % | [`izvdLa…eAyuG`](https://explorer.solana.com/tx/izvdLaWQA549ECBpVvjbwt3eWQPrsAqMVjsXqrx1HULPc7VWDxd4b1FESctyBBVUkBk5By7pRgu6zq2dcUeAyuG?cluster=devnet) |
| 1112349465146661420 | Will Advanced Micro Devices (AMD) close at or above $460.00 on Tuesday 8 December 2026? | 08 Dec 14:00 | 38 % / 62 % | [`pMb6W9…k54E`](https://explorer.solana.com/tx/pMb6W9eisDBneKyv2RYEcyti51vmuiyp4se8gNpRV214ApU5gb9vCCXYo5DwXNs5FwWYMk1akaML9xqL6F9k54E?cluster=devnet) |
| 1363010329361028415 | Will Broadcom (AVGO) close at or above $320.00 on Wednesday 9 December 2026? | 09 Dec 14:00 | 47 % / 53 % | [`3jx1Md…FgNN`](https://explorer.solana.com/tx/3jx1MdzFH2nBxiQ7yEMPJCZ6pA5mawCEG8sRS8f69C7U4VU2WEFZyLRaU58oSxZmX56GrUCBzYuMxxFMT6sqFgNN?cluster=devnet) |
| 7060226434927277586 | Will Avengers: Doomsday beat Spider-Man: Brand New Day's $360.1 million record for the biggest domestic opening weekend? | 14 Dec 07:00 | 50 % / 50 % | [`2Xb1QE…MCgo`](https://explorer.solana.com/tx/2Xb1QEVZaZepHVuQfCGgu5oVS53m9W7CMFJQMYSW58m8hx66N8f94TMS6QkwFF3ZRMNJchZ1jG8c34iLSB6tMCgo?cluster=devnet) |
| 4261845406805031778 | Which film will be No. 1 at the domestic box office on the weekend of 11-13 December 2026? (Sunrise on the Reaping, Zero A.D., Hexed, Another film) | 10 Dec 07:00 | 62 / 8 / 22 / 8 % | [`eNBwjc…xaFNK`](https://explorer.solana.com/tx/eNBwjcPTPJ23iQarJZz8UxvAdvaSTTdobYpmXSgjBWiz2chUWZhAbJv7z3pvuxUjJeHeNd6EEwUKCmvSdexaFNK?cluster=devnet) |
| 7060815467330854122 | Will the Senate pass full-year fiscal 2027 funding for the whole federal government in a roll call vote between 14 and 23 December 2026? | 14 Dec 05:00 | 10 % / 90 % | [`4Rwf9H…RAHX`](https://explorer.solana.com/tx/4Rwf9Huu5nmxyVZogvpgAkCja92RP7WYkuK2W2YUVURPPFozcx4yk5q63DLvF2WnjY4tUHXrPDZqunS39PmRHAHX?cluster=devnet) |
| 8690171585663956700 | Who will the MPR elect Vice President of Indonesia at the plenary set for 11 December 2026: Sugiono or Amran Sulaiman? | 10 Dec 17:00 | 50 % / 50 % | [`ex8uu2…9b3y3`](https://explorer.solana.com/tx/ex8uu2shS7Ms3vc4h4dbFCwv8k9vchC2ShrfrKAeTiCn1FJ1VXoF9eTLFvekosSBWQnH3jgYM6pt2r6yS19b3y3?cluster=devnet) |

The box office market has four outcomes. The script creates it directly (the program takes 2–4 outcomes; the create
page makes Yes/No only), and it is listed.

## Team voters on the keeper (6–7 Dec 2026, UTC)

Devnet keeps `min_voters = 3`, and a market still short of three voters at its resolution deadline is cancelled. The
team's three voter keys (the ones made for the 3 Dec resolution run; addresses above) add the missing votes. From
3 to 6 Dec a person cast them by hand (`venue-vote`), for example
[`3P87Vi…xJd2`](https://explorer.solana.com/tx/3P87Visrv5j3QJBaXUY1Wd3K3rpvZxWjjWHkiVfwmUWqDbhwmH2q115fZTiZRUmk1brC78tN6CTbG77yHVF3xJd2?cluster=devnet)
on the Formula 1 market at 16:48 UTC on 6 Dec. Since late on 6 Dec the keeper casts them (`8f74b66` and `1de0da7`,
committed at 21:19 and 21:30 UTC; the first votes it cast are below). The keys are the keeper's Railway variables
`TEAM_VOTER_{1,2,3}_KEYPAIR_JSON`, set by `deploy/railway/secrets.sh <project> team-voters`. Every 2 minutes:
- On each closed market the AI voter covers (its pots' markets and, since `1de0da7`, the listed markets without a
  pot) that has the AI's vote and fewer than three voters, it asks the resolver for a separate reading
  (`POST /internal/team-vote-decision`: the rules and the source only, not the evidence and not the AI's vote).
- It votes only when that reading names the AI's outcome at confidence ≥ 0.9, with only as many keys as the quorum
  needs. A disagreement casts nothing. An unsure reading is asked again after 30 minutes, and every 5 minutes in the
  last 3 hours before the resolution deadline, when the reading is told it is the last call.
- Once the vote window closes it sends `finalize_votes`, and once the market is final it claims the team's bonds.

The reading runs on the same model as the AI voter, so it is a check, not an independent judge, and the keys are the
operator's (README, Known limits).

The first market the keeper completed, 8937046106035693382 ("Will SOL-USD close at or above $65.00 on Coinbase on
Sunday 6 December 2026 (UTC)?", trading closed 23:00 UTC on 6 Dec), read from the chain and
`GET /v1/venue/markets/8937046106035693382/votes`:

| Step (7 Dec, UTC) | Signed by | Signature |
|---|---|---|
| 00:00:46 the AI votes No ([receipt](https://veiledmarkets.xyz/v1/ai/receipts/e833fe65162bae85ba96d500e9e2b88a213f2fc66c2011a3f977793be89d9696)) | `2W4b5V…` | [`48po2h…Jc4KM`](https://explorer.solana.com/tx/48po2hMvfH7ZqH9U1jBqi1ErNVVPJ7pvY1PNunC5AFjK7koMMeFUbU5J52sb6HBuo3v5xjcfyM47sjaMQBJPc4KM?cluster=devnet) |
| 00:01:41 team vote No | `BREBMp…` | [`4xDwMb…Ciuc`](https://explorer.solana.com/tx/4xDwMbiiFp7VgEfhyCHkgAdYqerXUZWxzBWq3UBCyGEyypoci9uHEdbCRQZudJARAEVaxhZMxav7PghjRmYCiQnc?cluster=devnet) |
| 00:01:42 team vote No | `4fGMoN…` | [`4TpZUg…ZD9u`](https://explorer.solana.com/tx/4TpZUgh1y4jLhVke8Vk6v11URTo1zD7DfMBMHGfPpDBfs96sdaR7g5mPC3rnWVpHgzBrCntTwfNrtcz61f9nZD9u?cluster=devnet) |
| 00:31:38 `finalize_votes`: 3 voters, all No | `BREBMp…` | [`31X39D…rxHXx`](https://explorer.solana.com/tx/31X39DRT7aiC3VrxSQfNzMZisMaWEvHPjS1euyotu2VizRifj4PG3nK1fafAyQGfa3cLs7unDFBt5M3RD4YrxHXx?cluster=devnet) |
| 01:01:38–40 bond claims, 1.002687 or 1.002688 mUSDC each | each voter | [`43SMRr…AWPcn`](https://explorer.solana.com/tx/43SMRrqU4WVhd6UDcDrxNNVx19o9MaXY5UR33GnKpDPsGLfa87VMBk6VvX6Lz3hn1A6nPjRbTxbJaTZV5Q9AWPcn?cluster=devnet) · [`xveo41…5U1Fi`](https://explorer.solana.com/tx/xveo418KaZD9mctkUzXytKJZfTX16BHfPTVr4nUj78r4SWvAAY5spT97KpmiFmEWkqCzNVWRTtENqx83Gm5U1Fi?cluster=devnet) · [`XtKh4V…G3Kk`](https://explorer.solana.com/tx/XtKh4VqXhqRFu5GzSR7AmDJrdWmKjzorBukRBjcS7RSshqstMGCeTvNWZKbjnKVC5UShxZUWscVcGVEWDBQG3Kk?cluster=devnet) |

Both team votes link one team reading as their evidence:
[receipt `23ac13…3179`](https://veiledmarkets.xyz/v1/ai/receipts/23ac13b0649e6a81d5449a05a64874a55c4055a540d6660d76855c070c383179)
(`claude-sonnet-5-5`, confidence 0.93: Coinbase's daily candle for 6 Dec closed at $61.15, below $65.00). The market
resolved No by the votes (`resolved_by: votes`) after the 30-minute dispute window. Each claim is the 1 mUSDC bond
plus a third of the 0.008063 mUSDC resolver reward (the market predates the creation fee).

The same pot also holds the first evidence item that declares its model (`9f8ae2a`): item #3,
[commit `3hHoMB…eu5J`](https://explorer.solana.com/tx/3hHoMB1X67cX1Jfh4gcD5WpakyfSMFuPhSdTJQmd9Dj9zLfB6JWHZCdspwSvHvK7aMPmFSZyANVv8xNHfyidu5eJ?cluster=devnet),
relayed at 22:38 UTC on 6 Dec, declared `claude-opus-5-5` and `veiled-agent/0.4.0`. The judge found it new
information (Yes 3 % → 2 %), its receipt names only the judge's own model, and the declaration became public at the
23:00 cutoff (`GET /v1/evidence/8937046106035693382`, `GET /v1/evidence/board`). `@veiled-markets/solana` 0.4.0,
whose `veiled-agent send --model` makes such a declaration, was published to npm at 23:59 UTC (`b7c6d03`).

## SBPFv3: devnet refuses v0/v1/v2 deploys since 2 Dec

Devnet activated `disable_sbpf_v0_v1_v2_deployment` (feature `B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g`, slot
528,768,000) on 2 Dec; `enable_sbpf_v3_deployment_and_execution` (`5cC3foj77CWun58pC51ebHFUWavHWKarWyR5UUik7dnC`) is
active since slot 461,808,000. Read both feature accounts with `getAccountInfo`: the 3.1.14 CLI does not know these ids.
- **The symptom.** A deploy or upgrade of a v0 ELF fails at the loader with "Detected sbpf_version required by the
  executable which are not enabled", then "invalid account data for instruction". A v2 ELF fails the same way.
  Programs already deployed as v0 keep running; only new deploys and upgrades are refused.
- **The build.** `solana/scripts/build.sh` builds SBPFv3 by default (`SBF_ARCH=v3`) with platform-tools v1.58, the
  first release with the `sbpfv3` sysroot (v1.52 has none). It is installed once with
  `cargo-build-sbf --install-only --tools-version v1.58`, here into build-cache through a `~/.cache/solana/v1.58`
  symlink. The v3 ELFs are smaller: veiled 628,464 B (v0: 724,352), the venue 876,120 B (v0: 1,016,616). The whole
  LiteSVM suite (202 tests) passes on them.
- **The deploy.** The installed `solana` CLI (3.1.14) cannot parse a v3 ELF ("invalid file header", also with
  `--skip-feature-verify`). `scripts/devnet/upgrade-program.mts` does the upgrade through the loader instead:
  create and initialize a buffer, write it in 900-byte chunks (one awaited send at a time, 3 per second: the public
  RPC drops parallel sends), re-read the buffer until every chunk matches, then `Upgrade`. It checks the ELF is v3,
  the authority is the admin, and the ProgramData is large enough; afterwards it compares the ProgramData bytes with
  the ELF. `--buffer <address>` resumes an interrupted run. Devnet validates the ELF at the `Upgrade` instruction.
- **Rollback.** The e04dc17 binaries are v0 and can no longer be deployed; a rollback is a v3 build of that commit.
- **The cost of a failed attempt.** A failed deploy still extends the ProgramData (paid) and leaves the buffer: close
  it (`solana program close <buffer>`) to get its rent back. Devnet rent is about 2,575 lamports per byte here.

## Config

| Field | Value |
|---|---|
| cluster | 1 (devnet). Since 2 Dec 11:0x UTC the vk is the ceremony key (`SETUP_LEVEL = "ceremony"`, [result](../../circuits/ceremony/RESULT.md)); upgrade signature `5WBdttDwKcbNYYLM3xjHEt7D1qwJ2EbaJ1J7x8GDzzveHpSQ8k2X2XU3x1Sp81WSpy2ExSLn3XieTgQ5DYVGESrv`. |
| min_fee / max_fee | 0.01 / 1 mUSDC. `max_fee` was 0.2 until 5 Dec 2026, when relay fees began to be priced at Pyth's SOL/USD; it was raised to 1, the program's ceiling, with `veiled-admin propose-fees 0.01 1`, then `veiled-admin apply` after 600 s; `bootstrap.mts` expects 1. With rent at the cluster's rate, a venue trade's fee was 0.0488 mUSDC at SOL $57.21 (5 Dec, 10:10 UTC, `/v1/relayer/fees`). |
| min_deposit / max_deposit | 1 / 1,000 mUSDC |
| wallet_cap_24h | 5,000 mUSDC |
| tvl_cap | 100,000 mUSDC |
| max_buy_bps | 1,000: a BUY may spend up to 10 % of the market vault |
| attestation_max_ttl | 3,600 s |
| active_tree | 0 |

## Curated markets (Treasury liquidity, listed at creation)

Both questions set their threshold at the SOL spot price when the market was created ($72.25), so each opened near
50/50.

**Short market: "Will SOL be >= $72.30 on Coinbase at 10:35 UTC, 2 Dec 2026?"**
- Market: `8mpnm6czUXK5onmAoV2tuzTqETc8QFcUqZyUoHBuq3dJ` (id 3972697516781).
- Ends: 2026-12-02 10:35 UTC.
- Liquidity: 100 mUSDC.
- Created by `2rgDQ9fFgoiACnWpzppQKuyjdEdy5DxowPvkgbnq5tpaECDSyXvBvG5b7bNsSTq4ZxWVhqeaCzJSTHFZU5drTA3i`
  (602,419 CU).

**Long market: "Will SOL be >= $72 on Coinbase at 10:00 UTC, 8 Dec 2026?"**
- Market: `Fzkx1tzThrZHjUN6AHm98Nmks3QHCy6qzAjz2z7We6em` (id 224259087631970).
- Ends: 2026-12-08 10:00 UTC.
- Liquidity: 100 mUSDC.
- Created by `2MtUe2vjQSfCXQmx9qZ4T1tzpVMm6nJeenWKbreBTCvHZnNXZ6bkcMk3X2Tsn9KaN6Zcfm8Dhz6JPWXNQKRQSMDZ`
  (632,721 CU).

**Resolution source (both markets).**
- **Rule.** YES if the close of the Coinbase Exchange SOL-USD 1-minute candle that ends at the market's end time is
  at or above the threshold; otherwise NO.
- **Where to read it.** `GET https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=<end−60>&end=<end>`:
  - short market: `start=1796207640&end=1796207700`
  - long market: `start=1796723940&end=1796724000`
- **Cross-check.** Pyth SOL/USD at the same second. Coinbase decides if the two differ. Pyth's HTTP APIs (Hermes
  and Benchmarks) now answer 401 without an API key, so `resolve.mts` reads Pyth on chain instead: the sponsored
  SOL/USD `PriceUpdateV2` account `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (owner `rec5EKMG…`, feed
  `ef0d8b6f…`), sampled every 2 s from 45 s before the end to 20 s after it.
- **Who resolves.** The admin, with `resolve_curated_market(side)` after the end time (side 1 = YES, 2 = NO).
- **After resolution.** Anyone can call `settle`. The demo user can then REDEEM the YES shares it still holds
  privately in the short market (4,627,804 shares after the smoke test's SELL). Those shares only pay out if the
  market resolves YES. **It resolved NO** (see "Resolution" below).

## External markets (registered unlisted, then listed by the admin)

**How markets are vetted** (`bootstrap.mts`, `VET`). Of the 315 live mUSDC pm-AMM markets, 50 met every condition
below:
- vault liquidity of at least 100 mUSDC;
- at least 24 h before the end;
- unresolved;
- tradable;
- YES price between 0.03 and 0.97, so the outcome is still open;
- a question a person can read: machine-coded names such as `RAIN:USW…:GE250:T…` are excluded.

From those 50, the deepest vault was taken first, with at most one market per creator. The creator controls
resolution, so this spreads that trust across creators.

**Top-up (10:22 UTC rerun).** Three of the first five end within two days, so the rule now has a horizon: new
markets are added until five listings stay live for at least `LIST_HORIZON_DAYS` (default 7, so past
2026-12-09 10:22 UTC). Markets that outlast the horizon are taken first, then the deepest vault, still one per
creator. Listings already made stay listed. On the rerun, 52 of 318 live mUSDC markets passed vetting, and three
were added (the last three rows). That makes eight listings, five of which run past 9 December.

| Market | Question | Why it was listed | Register (relayer) | List (admin) |
|---|---|---|---|---|
| `8e1grmPxeLrpZ9SYQzfR2VqxJ7K5Ercb3ZoEUCECdExR` | SOL>=87.50 by 2026-12-04 08:00Z | vault 849.0 mUSDC; 1.9 d left; YES 0.489; creator `HD85YC…` | `2azjJraBMiJgcBQkQ2tHEkpgBBAfxC2LRaUXeyAQrJGoAEB4h1kpAYTjwkVJu44xrwUkXodBui75ytbPqFGuxAcT` | `2ZqB1L2T4Xp4uKxFNj1Gehe3SFb9Jmge41ygPh4tDgwbk8fc1vEsDtTur7gnL5E16gL7RRa6ML4nfnjqFAbFuZTj` |
| `DKnQ1azWxD8s5DvE628VmgYuf3vfDVfp1htKC8NQMcnq` | SOL > $73 on Dec 3 20:00 UTC | vault 584.1 mUSDC; 1.4 d left; YES 0.455; creator `DenDv9…` | `wBuQR1aUGGhURrswXnEBoVXpvKpqNt6B2QAW8sWwQUXkeHKKdxGpbhFTw8YV8AsH5NXGpipL31WCsEBZbUmR9ER` | `3sGwhVYMrVGXCR9hynyuky8DPa355MdkeS2JmH7Htf88DsLsoEAkjDVhxoRxPtAuxgiQWRQDLNGtirThuGSpdHXF` |
| `aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C` | Sutli demo: SOL above $74 at 12-20 21:00 UTC? | vault 480.2 mUSDC; 18.5 d left; YES 0.660; creator `DY3USf…` | `5xCChGtDdgCtbBzU1hGu6BTzpa33RFs7dEebTNoMtoh6ZRnBxmBTKsMQN2cyEzUvvTYWqzFxJ76K1Lv5pK2ztuM4` | `4U6NrLidEnuiyKPeSw9kMehzS6M6khygX8XPtMWKcMGVXApLTFwnsPJijzVxQn5xhwwRFQUctPAXB2A63zuosuZ2` |
| `Dk626NyxAHitMMHDojBeLqyguhkAErf4oXbR5QgeGPAs` | Will Bitcoin dip to $55,000 by December 31, 2026? | vault 455.6 mUSDC; 29.8 d left; YES 0.585; creator `CFu4d2…` | `5VNW13pfGvzmfGeMRTX8NEYkW9rqWWQfKyx7bmcEwMKF3DektosCcm25qGvCTeHCHw3CnrnEAxm7Vs6FiV91dxAT` | `37dn4Crg4BKHkcKnXN8UcQtXHrYa1B3yjvVNBXM8QsR26x9Hw6xk9VGbxJAPKXYQH9hWfhZrDPK67pw68p8v1HN` |
| `2zeVJPBKvHWKM588KzzNvAoWwPxSdmjDii99UKCuGa4W` | Crowd Vault: SOL Holds Above $69.00 (48h Perp Liq Shield) | vault 279.4 mUSDC; 1.2 d left; YES 0.761; creator `4VQCi9…` | `4i77GfKxfgAdP4rBrchsDte42hFJwjP1zpo4RrRLceGGGgkPMBTeP2pJRfnvaBNE5r9HUx4RsnMMtaP3iAh4BWa1` | `3aDjsrUvtkgYEzxvK7GdVEeWAGLiqrzVnzm6R5cnFCWQcHKC5wb3yasTBbPjskttmaFuGLUJFpPGiabqEengKo7T` |
| `AjNF6Ta7M2gVBJSST5RFpR3LPrZepzgFLwQ7fdkQ75oa` | Will the Fed cut rates in December 2026? | vault 275.5 mUSDC; 18.6 d left; YES 0.481; creator `6NG87y…` | `5r4LDBEVPwhPHfc952zzfZBQUQMENQt2Ys4Tr75DwPxFvYzpM97vMiG17reyF3DCmzZKEkfyt1XkrbFvJuF1yXSZ` | `fQwbQ4tyXMCmWuPNGoRp4UdUChhW2ti6eBxjn59s5Jn3acDUtMfsQLa77yKad7fKLVr1ZxNC1AY12FnYfGbQmHY` |
| `4CRMG7k2KGLTT6mLBi8iNzqqixwFvmLgkCVucJigJm27` | SOL above $72.39 on Dec 31 4PM ET | vault 250.0 mUSDC; 29.4 d left; YES 0.500; creator `24Hi2i…` | `3EybGiDFV3xjkR5ggQCGRUNzfhKCmCMNdK8fg67GLXN4XtFS8D6Dt2KJ2HeJFfxePsgeRoD9hRhjrqss4uKjT5A4` | `3avxtupQyD8t47KFZZt2ibEbquu6SsT9J6P6Z6YD5y37QDkKYEhLXWTDxquHof8qDfwV6pHhiUm71JbMkkDjgtFs` |
| `BkCSWP4CJnDBbTet4VKLZp3fG8WP6cTvmxXwZfKxzK1A` | Claim #8: is @demo_alice right? | vault 173.5 mUSDC; 29.6 d left; YES 0.396; creator `AGTFWQ…` | `5wzMtkcpLvmFeV2nuP6AYmJoryyi2EhJAEfh5jCYVAAdooPzbyTLTwZNq3BGJHNSoagNAznj2NmgPz9uSNssxKyU` | `5TTB44fAaHJsZVhizJyxicnKSxDUoxRdDqje8T9j4WjVxrMCHMq1ThjkjmFJzbqfehrGM4M8PajkfEuHvancGKvS` |

**Not listed.** The Radar hero market `EYuVxtd7rrMbx1yhWhMtnn8NaAdT5zbK7MfDash4EuZN` ("HRG NBA NYK@CHI 1201 W") is
already resolved: it ended on 2026-12-02 at 04:00 UTC. The web app's `DEVNET_EXAMPLES.heroMarket` needs a live
market. The deepest listed one is `8e1grmPx…`, but it ends on 4 December. The deepest listing that runs past the
submission deadline is `aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C` (480 mUSDC, ends 20 December).

Three listings end within two days: `DKnQ1azW…` (3 Dec 20:00), `2zeVJPBK…` (3 Dec 13:30) and `8e1grmPx…`
(4 Dec 08:00). The other five run to 20–31 December. To keep five live listings past a later date, rerun
`bootstrap` with a larger `LIST_HORIZON_DAYS`.

## Bootstrap transactions

All of these landed on devnet.

| Step | Signed and paid by | CU | Signature |
|---|---|---|---|
| initialize | admin | 25,480 | `4tW8n9sue7cL32LvkWYNeAEADkyYi8M7MsDV1w7tyQaW8MXUovAQDURVX1ijCtUSi8HmVfNA3gjkaehprKoCeDEu` |
| advance_tree(0) × 7: tree 0 | relayer | 154,468 | `3VXwmRXEhH5zN9tbr5TS7u86CcnL73MyQhYgniFUoYq77s2DBRFejJrfn81GZUdVSmx4pVPmYZvUS6Xbs7HixitJ` |
| Treasury seed: 300 mUSDC | admin | 255 | `53iQbRnidf1RqsFwM4BHHaJzpt2VbUaEXesK8DUFNbiZx7wDHw4p5em9bJxBm99jz1Vff3NCJweizpCZq1eJMwmp` |
| create_curated_market: short | admin | 602,419 | `2rgDQ9fFgoiACnWpzppQKuyjdEdy5DxowPvkgbnq5tpaECDSyXvBvG5b7bNsSTq4ZxWVhqeaCzJSTHFZU5drTA3i` |
| create_curated_market: long | admin | 632,721 | `2MtUe2vjQSfCXQmx9qZ4T1tzpVMm6nJeenWKbreBTCvHZnNXZ6bkcMk3X2Tsn9KaN6Zcfm8Dhz6JPWXNQKRQSMDZ` |
| 8 × register_market + 8 × set_market_listed (five at 09:55, three at 10:24) | relayer / admin | 25k–39k / 5,870 | see the external markets table |

## Smoke test (demo user, short curated market)

The demo user got 1,000 mUSDC from the pm-AMM faucet, then ran the round trip below. Each of the three private
actions was proven with the real circuit as a 128-byte proof and relayed through the local service.

| Step | Signer | User's key / mUSDC account in the tx | CU | Bytes | Signature |
|---|---|---|---|---|---|
| Deposit 50 mUSDC (screened, 89-byte attestation) | user | yes / yes (public by design) | 47,399 | 877 | `25D91SLiNAJbooKzfCv6nKe2oJa3DBmyffD8ZVwruwG8Y9TmqAVhcw1GfabLps5VnDtfjCZDi9cofPSHF1KrVXvZ` |
| BUY 5 mUSDC → YES: 9,255,607 shares | relayer | **no / no** | 679,988 | 931 | `5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3` |
| SELL half the YES | relayer | **no / no** | 633,091 | 931 | `67fT8jWvtvpbFPFkHH9TzFMqbNddTat2P8str8iHUgREffNV7FGGysy3QQxYwqhNR1SrNHQSmqHk8v5EZmwxsbhh` |
| WITHDRAW 40 mUSDC to origin: 39.8 received | relayer | yes / yes (recipient, public by design) | 200,864 | 1,112 | `4Fp7UA2y9xkLiFD1G2tKAmU83SZuLTxqqzP7kjm66zER2iSzu6vvbu3ys1HB6pk2NQD3t8jvups26EcbiSZgLR39` |

**How the privacy check works.** For each transaction it searches the account keys, including the addresses loaded
from lookup tables, and every byte of the serialized message, for two values: the user's public key and its mUSDC
account. Both appear only in the deposit and the withdrawal. The BUY and SELL are signed and paid by the relayer and
carry neither.

**Fees.**
- Each relay paid the 0.2 mUSDC fee, the `max_fee` cap, into Treasury.
- The curated markets' creator fee is half of pm-AMM's 2 %, and it also goes to Treasury: 0.07 mUSDC.
- Treasury now holds 100.67 mUSDC: 300 seeded, − 200 curated liquidity, + 0.6 relay fees, + 0.07 creator fees.
- Pool USDC holds 7.12 mUSDC: the demo user's remaining private balance.

## Resolution: the short market resolved NO; a winning REDEEM on a demo market

`node scripts/devnet/run.mjs resolve short` did the following:
1. Sampled Pyth on chain from 10:34:15 to 10:35:20.
2. Waited for the Coinbase candle and read it twice, 10 s apart, getting the same values both times.
3. Applied the rule, then sent `resolve_curated_market` and `settle`.
4. Looked for winning notes to REDEEM.

The evidence is in `$DEVNET_DIR/resolve-short.json`.

**Coinbase (decides).** `GET https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=1796207640&end=1796207700`,
read at 10:35:41 UTC. Rows are `[time, low, high, open, close, volume]`, and `time` is the start of the bucket:

```json
[[1796207700,72.26,72.3,72.29,72.26,164.90218059],[1796207640,72.27,72.3,72.29,72.29,321.65233126]]
```

The candle that ends at 10:35:00 is the one starting at `1796207640` (10:34). Its close is **$72.29**, under the
$72.30 threshold, so **NO** wins. Its high touched $72.30. The first row is the next candle, 10:35–10:36, which the
query also returns; the rule ignores it.

**Pyth (cross-check, agrees).**
- Account `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`.
- Last update at or before the end: **$72.2873 ± 0.0365**, published 10:34:32, read at slot 528636159.
- First update after the end: $72.2936 ± 0.0402, published 10:35:03.
- Both are under $72.30.

| Step | Signed and paid by | CU | Signature |
|---|---|---|---|
| resolve_curated_market(NO) | admin | 16,447 | `67QqAKGEuEpdvSEky2zgbDm6kokoPsHyCEdL9W8fWQ37B3eHBSujoxR9um2nh7a2ntd9fU6BhcS26HDjiQU3F6Di` |
| settle (anyone may; the admin paid) | admin | 36,113 | `4Yn6EFWf96AJtxeaS2d7PwAS6GGHLTeCbLePJ2XubVjnnAmbvxrPmfg848tGVTa31B163DR8TDFSNJWQwQzhTmbo` |

**What settled.** `Settled` reports a claim of 0 mUSDC: the pool held only YES. The demo user's 4,627,804 YES
shares lost, so there was nothing to REDEEM. A REDEEM of them would be refused twice: by the relayer (400 `losing_side`) and by
the program (`LosingSide`).

**A winning REDEEM, on a demo market.** To show the NO side paying out, `node scripts/devnet/run.mjs demo-market 9 100`
created a curated market whose NO outcome was all but certain, then bought NO privately. It used the demo user's
existing private mUSDC, so there was no new deposit and nothing public about the user. `resolve demo` then ran the
same steps as for the short market.
- **Market.** "Will SOL be >= $100 on Coinbase at 10:47 UTC, 2 Dec 2026?",
  `EhWN1Q3RqHmMG2sWtJYFUTPckbs8Xx6nMQpQEcfVWyTw` (id 261868175642133).
- **Liquidity.** 20 mUSDC from Treasury, opened at 50/50.
- **Evidence.** The 10:46 Coinbase candle (`start=1796208360&end=1796208420`): `[1796208360,72.22,72.25,72.22,72.23,166.97948191]`.
  Close $72.23 < $100, so NO wins. Pyth's last update at or before the end was $72.2283 ± 0.0455, published 10:46:57;
  it agrees.

| Step | Signer | User's key / mUSDC account in the tx | CU | Bytes | Signature |
|---|---|---|---|---|---|
| create_curated_market (20 mUSDC from Treasury) | admin | — | 590,548 | — | `3jHndLr7mJSxZPr3ncshDsE3YbTM6idPE9c9XKpLPZsSW3szuK77DFrDUL4WrBhpdrmc3HfPskx3gKaAyVM4Lxxj` |
| BUY 1.5 mUSDC → NO: 2,497,689 shares | relayer | **no / no** | 667,355 | 931 | `64qjMMBdejpgzNRrULTEoJqhq6K4RynGmdoomhBVdYMJNfh8rGKJe3GsRmrrXE5F6QC39e51u6YLb3gt3bRQCfmJ` |
| resolve_curated_market(NO) | admin | — | 16,465 | — | `CeQ5hr2QH5DYaBHnt8MhBEpdNdLfs1sBDhtkUz3K3eKvmB8hQgMmnwLmdVHNiqCLQTk4Ke5U9EttejCspyCWepu` |
| settle: the pool claimed 2.497689 mUSDC | admin | — | 37,824 | — | `m8Y2rdNwG5XkGvA8MDcsGYXANgKQZNPWNJQqMSskuMCSZw6Pwr6Qjm2FHZATHYGRrLZguWu19ywd3WUuWQ6Hnro` |
| **REDEEM 2,497,689 NO shares → 2.297689 mUSDC private note** | relayer | **no / no** | 210,370 | 931 | `2kgXwCNCX3oyR4Nst64mXLbR61viznuQPg2PMqT5NeYEJLfuwnGtVKwH3jF9PqjcWiKpW4HxBTgUwcWtGoP2zdZ5` |

**Results.**
- **Fees.** Both private actions paid the 0.2 mUSDC fee into Treasury. The fee comes out of the amount: the BUY
  put 1.3 mUSDC into the AMM, and the REDEEM paid out shares − 0.2.
- **Privacy check.** It is the same one as in the smoke test, and it found neither the user's key nor its mUSDC
  account in the BUY or the REDEEM.
- **Balance.** Afterwards the demo user holds 7.92126 private mUSDC: 7.123571 − 1.5 + 2.297689.
- **Timing.** Every proof was made with the pre-ceremony zkey and landed by 10:47:51 UTC, before the 11:00 cut-off.

**Limitation.** On the demo market, the curated LP (Treasury) paid the winner: liquidity opened at 50/50 for a
question that was already settled. It shows the payout path, not a fair price.

## SOL spent

| Account | Before | After | Spent | Where it went |
|---|---|---|---|---|
| Admin | 2.0057 | 1.8902 | 0.1155 | initialize (Config, Pool, Treasury accounts); 0.08 SOL to the Authority PDA for pm-AMM rent (0.0522 SOL left there); market records and pool positions; fees |
| Relayer | 1.2000 | 1.0077 | 0.1923 | tree 0 (0.1725); the lookup table; 5 registrations (record + 2 pool token accounts each); 3 relays (nullifier rent, fees, priority fee) |
| Demo user | 0.0500 | 0.0496 | 0.0004 | depositor state and the deposit fee |

**Balances at 10:48 UTC.** These come after the top-up, the resolutions and the demo market.
- **Admin: 1.8316 SOL.** That includes a 0.03 SOL transfer to the web tester `Gve7BUq…` at 10:13
  (`2BBCRihMntupcu7QYK3JefWBv8QXpwXaxS6vBCCdi4A4iiSU9uQFrqxt9gjGAe1Xn2MhpRPdwM65euBVvN8qPew1`), which these scripts
  did not make.
- **Relayer: 0.9931 SOL.** The three new registrations, plus relays, including the web tester's.
- **Authority PDA: 0.0537 SOL.**
- **Treasury: 82.08 mUSDC**, after 20 mUSDC went to the demo market.

**Rent on devnet is lower than the usual estimate.** The rent-exempt minimum for the 66,880-byte tree is
0.1725 SOL (`solana rent 66880`), not the ~0.466 SOL estimated earlier. The relayer still keeps
`ROLLOVER_RESERVE_SOL = 0.6`, which is conservative here.

## Service

At the bootstrap (2 Dec) the service listened on `http://127.0.0.1:18790`, detached (since 4 Dec it runs on Railway,
below):
- **Process.** `setsid nohup`, with the pid in `$DEVNET_DIR/api.pid` and logs in `$DEVNET_DIR/api.log`.
- **Mode.** `CLUSTER=devnet`. The indexer and the relayer are both on.
- **Keys and token.** The relayer and screening keys are passed by path. `ADMIN_TOKEN` is read from
  `$DEVNET_DIR/admin-token` (mode 600).
- **Health.** `ok`. The indexer had indexed 8 leaves with no lag, and the relayer balance was 1.0077 SOL.

**RPC.** At the bootstrap the public endpoint was used, and it rate-limits hard: "429 Connection rate limits
exceeded" appeared while the market index scanned the 315 live markets. Since 3 Dec the service reads Helius's devnet
RPC (free plan) when `$DEVNET_KEYS/helius.env` (mode 600) holds `HELIUS_API_KEY`: `env.sh` builds
`DEVNET_SERVICE_RPC` from it, and the service logs only the host. The keeper and the scripts keep the public
endpoint, which saves the plan's credits for the service. The pm-AMM market index now refreshes every 180 s.

**Rate-limit fixes made during the bootstrap.**
- `TxSender` now retries `getLatestBlockhash` and `simulateTransaction` (4 attempts, 0.5/1/2 s apart).
- Its confirm loop keeps polling through RPC errors.
- A request that is still rate-limited before anything is sent returns 503 `rpc_unavailable`.
- On devnet the market index refreshes every 60 s.
- The scripts use `scripts/devnet/rpc.mts`, a connection that retries 429s and 5xx with capped backoff for about a
  minute. web3.js on its own gives up after about 7.5 s. The 10:20 UTC top-up rerun failed three times on that
  limit before this change, and passed once it was in place.

**Indexer bug found at 10:35 UTC; fixed in the code, not yet in the running service.**
- **Cause.** `logsSubscribe` also reports simulated transactions, under the default signature `111…1` (64 zero
  bytes). The indexer took that signature as a hint, could never fetch it, and failed every pass. The scan cursor
  froze, so `/v1/health` reported `degraded` with a growing `lag_slots`.
- **Impact.** Real transactions are still indexed, because the pass handles them before the hint. The REDEEM above
  was indexed at once, and relays are unaffected.
- **Fix.** `services/api/src/indexer/indexer.ts` now ignores that signature. Any hint the RPC cannot serve is
  retried for 12 passes and then dropped, and it never blocks the scan. There is a test for this in
  `indexer.test.ts`.
- **Still to do** (on 2 Dec). The running service gets the fix on its next `run-service.sh` restart. Done: the
  service on Railway runs it, and on 7 Dec `/v1/health` reported the indexer `ok` with `lag_slots: 0`.

Setting `HELIUS_RPC_URL` before `run-service.sh` switches the service to Helius. The scripts never echo that URL.

## Hosting: Railway (since 4 Dec 2026)

Until 4 Dec 2026 the API, the AI resolver and the keeper ran on the operator's desktop, behind a Cloudflare Tunnel.
They now run as one Railway project with four services, so the deployment does not depend on one machine being on
(`deploy/railway/README.md`):

- `web`, the only public service: the built app and `serve-web.mjs`, at https://veiledmarkets.xyz;
- `api`, with its SQLite database on a volume: moved at 09:52 UTC by stopping the desktop API and copying its
  database (snapshot `20261204T095250-61d8327a`), so no evidence text or AI receipt was lost;
- `resolver`, and `keeper` with the AI judge and voter (`AI_AGENT=1`), started after the desktop ones were stopped, so
  there is one of each. As before, the API reads Helius's devnet RPC and the keeper the public endpoint. Since 6 Dec
  the keeper also graduates funded launches (`KEEPER_GRADUATE`, on by default) and casts the team voters' votes.

Keys and tokens are Railway variables, set from the operator's machine through stdin (`deploy/railway/secrets.sh`).
https://veiled.mdloglabs.org still answers: its pages move to https://veiledmarkets.xyz with a 308, and `/v1` and `/ai`
pass to Railway, so links in votes cast before the move keep working. Both names of the new domain (`veiledmarkets.xyz`,
`www.`) went live with Let's Encrypt certificates at about 10:20 UTC.

**Live turbo price.** From 4 Dec 2026 the API also streams Pyth Hermes (`PYTH_API_KEY` on the api service) and serves
each turbo feed's price from it as `live` in `GET /v1/venue/turbo/feeds`; the Turbo chart polls it each second. Before,
the chart showed the on-chain Pyth account, which devnet's sponsored feed updates about every 30 s for SOL and 60 s for
BTC (measured: 2 and 1 changes in a minute), so the line barely moved. Rounds still open and settle on that account.
Hermes refuses requests without a key (HTTP 401). Since 6 Dec at 07:48 UTC every turbo feed reads Chainlink
([above](#turbo-on-chainlink-data-feeds-6-dec-2026-utc)): Hermes streams Pyth feeds only, so `live` is null, and the
chart polls the feed's on-chain answer each second instead.

**Model.** From 4 Dec 2026 the resolver's AI steps (drafting, review, opening forecasts, the AI judge's verdicts and
the AI voter's decisions) run on Claude Sonnet 5.5 (`claude-sonnet-5-5`, the `MARKET_AI_MODEL` default) instead of
Claude Opus 5.5. Every receipt names the model that wrote it, so verdicts and votes made before the switch still say
`claude-opus-5-5`. The request is unchanged: structured JSON output at medium effort, with server-side refusal fallback.
