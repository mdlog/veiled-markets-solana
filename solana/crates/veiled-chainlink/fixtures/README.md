# Fixtures: real Chainlink `Transmissions` account bytes from Solana devnet

`tests/parse.rs` (`fixtures_parse`) replays one file per feed here, and the LiteSVM turbo
tests (`solana/tests/tests/turbo_chainlink.rs`, via `turbo_common`) install them, patched
per test, as store-owned accounts. Each `<stem>.base64` holds the raw account data exactly
as `getAccountInfo` returned it; `<stem>.json` records the capture metadata and the decoded
fields the tests compare against.

## The capture (2026-12-06)

All four accounts were read in one batch at devnet slot 530,023,700
(`read_at` 1796541037 = 2026-12-06 07:10:37 UTC):

| stem | account | description | decimals | latest timestamp | answer |
|---|---|---|---|---|---|
| `sol-usd` | `99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR` | SOL / USD | 8 | 1796541035 | 5831903208 ($58.31903208) |
| `btc-usd` | `6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe` | BTC / USD | 8 | 1796541036 | 4339649988590 ($43,396.49988590) |
| `eth-usd` | `669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P` | ETH / USD | 8 | 1796541033 | 138352183196 ($1,383.52183196) |
| `link-usd` | `HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv` | LINK / USD | 8 | 1796541034 | 732903650 ($7.32903650) |

Every account: owner `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny` (the Chainlink store
program), 248 bytes (200-byte header + one 48-byte live entry), `version` 2, `state` 1
(flagged: devnet feeds run with `flagging_threshold` 0), `live_length` 1, `live_cursor` 0.
Every latest round was 1–4 s old at the read, so each passes the turbo baseline guard
(60 s) at `read_at`.

## JSON fields

`address`, `owner`, `lamports`, `data_len`, `read_slot`, `read_at` (the reader's wall
clock, unix seconds), and the decoded header (`version`, `state`, `description`,
`decimals`, `latest_round_id`, `live_length`, `live_cursor`) with `latest { slot,
timestamp, answer }` (`answer` as a decimal string: it is an `i128`).
