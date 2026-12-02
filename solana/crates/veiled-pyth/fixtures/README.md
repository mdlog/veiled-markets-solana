# Fixtures: real `PriceUpdateV2` account bytes from Solana devnet

`tests/parse.rs` (`fixtures_parse`) replays one file per feed here. Each `<stem>.base64`
holds the raw account data exactly as `getAccountInfo` returned it; `<stem>.json` records
the address, owner, decoded data length and the RPC slot, for the account table in
`docs/solana/research/pyth-devnet.md`.

## Capturing

Run from this directory (needs devnet RPC access):

```sh
sh fetch.sh 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE sol-usd
sh fetch.sh <btc-usd-address> btc-usd   # address goes here once known (see below)
sh fetch.sh <eth-usd-address> eth-usd   # address goes here once known (see below)
```

`tests/parse.rs` maps each stem to its expected feed id (`sol-usd` → SOL/USD
`ef0d8b6f…`, `btc-usd` → BTC/USD `e62df6c8…`, `eth-usd` → ETH/USD `ff61491a…`)
and asserts the parse: discriminator, feed match, positive price, plausible
`publish_time`, non-zero `posted_slot`. A fresh capture must also satisfy the round's
own guard at its `publish_time` (`price_no_older_than(..., 60, ...)` with `require_full = false`).

## BTC/USD and ETH/USD (captured 2026-12-02)

Both live at their mainnet addresses on devnet — the sponsored feeds are the same
PDAs on both networks:

- The PDAs come from seeds `[shard as u16 LE, feed_id]` under the **push-oracle**
  program `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT` (shard 0; bumps 252/254/255
  for SOL/BTC/ETH) — verified with a throwaway std-only harness, since removed.
  (An earlier spike derived under the receiver `rec5EKMG…` that owns the accounts
  and matched nothing; the recipe was right, the program was wrong.)
- RPC trawl via `getProgramAccounts` on the receiver program with `memcmp` on the
  feed id (offset 41 for Full-tagged, 42 for Partial-tagged 134-byte accounts) shows
  the devnet background: tens of thousands of rent-minimum ephemeral keypair-posted
  accounts per feed in *both* tag flavors (~11 MB of pubkeys Partial plus ~9 MB Full
  for BTC alone). Tag and size do not identify the sponsored accounts — their
  published addresses (plus balance and update activity) do.

State at capture: BTC/USD Full, $59,933.29, about a minute old — live. ETH/USD
Full, $1,820.36, `publish_time` ~15 days old — stale on devnet, so
`tests/parse.rs` asserts the `Stale` path for the `eth-usd` fixture instead of
the fresh guard.
