# veiled-chainlink

A `no_std`, zero-dependency parser for Chainlink Data Feeds account data on Solana (the
store program's `Transmissions` accounts), for Veiled's turbo rounds. It is the parsing
half of the Chainlink oracle path: the Solana program checks account ownership (the
Chainlink store program) and account identity (the configured feed, whose `feed_id` is
the account's own address), then calls [`parse`](src/parse.rs) here and enforces the
freshness guard with [`Feed::latest_no_older_than`](src/parse.rs).

The account is read directly, as Chainlink's own consumer helper
`chainlink_solana::v2::read_feed_v2` does; no CPI into the store.

## Layout (checked against published Chainlink source and live devnet accounts)

`smartcontractkit/chainlink-solana`, `contracts/programs/store/src/state.rs`. Anchor
account, Borsh-packed, little-endian:

| offset | field |
|---|---|
| 0 | discriminator `[u8; 8]` = `60 b3 45 42 80 81 49 75` (`sha256("account:Transmissions")[..8]`) |
| 8 | `version u8` (the store's `FEED_VERSION` = 2; anything else is refused) |
| 9 | `state u8` (0 normal, 1 flagged; not checked: devnet feeds are always flagged) |
| 10 / 42 / 74 | `owner`, `proposed_owner`, `writer` (`[u8; 32]` each) |
| 106 | `description [u8; 32]` (UTF-8, zero padded, e.g. `"ETH / USD"`) |
| 138 | `decimals u8` |
| 139 | `flagging_threshold u32` |
| 143 | `latest_round_id u32` |
| 147 | `granularity u8` |
| 148 / 152 / 156 | `live_length`, `live_cursor`, `historical_cursor` (`u32` each) |
| 200 | live ring: `live_length` × `Transmission`, then the historical ring |

`Transmission` (48 bytes): `slot u64` (+0), `timestamp u32` (+8), `_padding0 u32` (+12),
`answer i128` (+16), `_padding1 u64`, `_padding2 u64`.

The latest round is the store's `Feed::latest`: none while `latest_round_id == 0`, else
`live[(live_cursor + live_length - 1) % live_length]`. The parser refuses
`live_length == 0`, `live_cursor >= live_length`, and data too short for that entry. The
devnet feed accounts are 248 bytes with `live_length` 1.

## API

| item | purpose |
|---|---|
| `parse(&[u8]) -> Result<Feed, ChainlinkError>` | discriminator, version, round, ring and length checks; all integers LE |
| `Feed { version, state, owner, proposed_owner, writer, description, decimals, flagging_threshold, latest_round_id, granularity, live_length, live_cursor, historical_cursor, latest: Round }` | the header and its latest round |
| `Round { round_id, slot, timestamp, answer }` | the latest live entry (`round_id` is the header's `latest_round_id`) |
| `Feed::latest_no_older_than(now_unix, max_age_secs)` | freshness, Pyth's rule: a future `timestamp` counts as fresh |
| `Feed::description_str()`, `Feed::is_flagged()` | conveniences |
| `ChainlinkError` | `Truncated{..}`, `BadDiscriminator`, `UnsupportedVersion(u8)`, `NoRound`, `BadLiveRing{..}`, `Stale{..}` |
| `DISCRIMINATOR`, `FEED_VERSION`, `HEADER_LEN` (200), `TRANSMISSION_LEN` (48), `STATE_NORMAL`, `STATE_FLAGGED`, `STORE_PROGRAM_ID` | constants the program and keeper share |

How the program maps a round onto a turbo price (`programs/veiled_venue/src/turbo/chainlink.rs`):
`price = answer` (must be > 0 and ≤ `i64::MAX`), `conf = 0`, `exponent = −decimals`
(decimals ≤ 18), `publish_time = timestamp`.

## Tests

```sh
cargo test -p veiled-chainlink
```

- `tests/parse.rs`: synthetic vectors for every field and every error (truncated, bad
  discriminator, bad version, no round, empty ring, cursor out of range, the wraparound
  of a 3-entry ring), plus `fixtures_parse`, which replays the four real devnet accounts
  in `fixtures/` and checks description, decimals, round id, slot, timestamp and answer
  against each capture's JSON.
