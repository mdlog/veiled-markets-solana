# veiled-pyth

A `no_std`, zero-dependency parser for Pyth `PriceUpdateV2` account data, for Veiled's
turbo rounds. It is the parsing half of the W4 oracle work: the Solana program checks
account ownership (the Pyth receiver program) and account identity (the configured feed),
then calls [`parse`](src/parse.rs) here and enforces the round guards with
[`PriceUpdate::price_no_older_than`](src/parse.rs).

## Layout (checked against published Pyth source)

- Crate `pyth-solana-receiver-sdk` **v2.0.0**,
  `target_chains/solana/pyth_solana_receiver_sdk/src/price_update.rs`:
  `PriceUpdateV2 { write_authority: Pubkey, verification_level, price_message, posted_slot }`,
  `pub const LEN: usize = 8 + 32 + 2 + 32 + 8 + 8 + 4 + 8 + 8 + 8 + 8 + 8`.
- `VerificationLevel::{ Partial { num_signatures: u8 }, Full }`: Borsh tag byte (`0` /
  `1`) plus the count for Partial only. On-chain accounts are always 134 bytes (the
  SDK's `LEN`); a Full update leaves the last byte unused, so the parser accepts both
  133 and 134 bytes under a Full tag and requires 134 under Partial.
- `PriceFeedMessage` (from `pythnet-sdk`): `feed_id [u8; 32], price i64, conf u64,
  exponent i32, publish_time i64, prev_publish_time i64, ema_price i64, ema_conf u64`,
  little-endian.
- Anchor discriminator `sha256("account:PriceUpdateV2")[..8]` =
  `22 f1 23 63 9d 7e f4 cd` (recomputed locally; `fixtures_parse` confirms it against
  every captured account).

## API

| item | purpose |
|---|---|
| `parse(&[u8]) -> Result<PriceUpdate, PythError>` | discriminator, tag and length checks; all integers LE |
| `PriceUpdate::price_no_older_than(now_unix, max_age_secs, expected_feed_id, require_full)` | feed match → verification strength → freshness; returns the `PriceFeedMessage` |
| `PythError` | `Truncated`, `BadDiscriminator`, `UnknownVerificationLevel(u8)`, `WrongFeedId`, `Stale{..}`, `PartialVerification{..}` |
| `DISCRIMINATOR`, `FULL_LEN` (133), `PARTIAL_LEN` (134), `RECEIVER_PROGRAM_ID` | constants the program and keeper share |

## Tests

```sh
cargo test -p veiled-pyth
```

- `tests/parse.rs`: synthetic vectors for every field and every error, plus
  `fixtures_parse`, which replays the real devnet accounts in `fixtures/`.

`no_std` check (needs the target installed):

```sh
cargo build -p veiled-pyth --target thumbv7em-none-eabi
```

## Scripts

- `scripts/sample.py`: the W4 cadence measurement — polls a devnet account about every
  15 s and reports min/median/max update intervals and staleness. Results live in
  `samples/` and are summarised in `docs/solana/research/pyth-devnet.md`.
- `fixtures/fetch.sh`: captures a fixture plus its metadata JSON.
