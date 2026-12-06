# Chainlink Data Feeds on Solana devnet (turbo oracle, 2026-12-06)

Why turbo rounds move to Chainlink, what devnet has, how the program reads it, and the
close-window choice. Companion to `pyth-devnet.md`; the parser crate is
`solana/crates/veiled-chainlink`, the program glue `programs/veiled_venue/src/turbo/`
(`oracle.rs` dispatches, `chainlink.rs` reads).

## 1. Why

Pyth's sponsored devnet accounts update only about every 30 s (SOL/USD) and 60–90 s
(BTC/USD), and ETH/USD is stale for hours to days (`pyth-devnet.md` §2, §4), so turbo
cannot offer ETH and needs wide close windows (60 s, 150 s for BTC). Chainlink's devnet
Data Feeds update every ~3 s for SOL, BTC, ETH and LINK. Every turbo feed moves to
Chainlink; Pyth keeps working, and a round opened on Pyth still settles on Pyth.

## 2. Feeds

Store program (owner of every feed account): `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`.

| symbol | devnet feed account (`Transmissions`) | decimals | data len |
|---|---|---|---|
| SOL/USD | `99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR` | 8 | 248 |
| BTC/USD | `6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe` | 8 | 248 |
| ETH/USD | `669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P` | 8 | 248 |
| LINK/USD | `HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv` | 8 | 248 |

All four were captured in one batch (slot 530,023,700, 2026-12-06 07:10:37 UTC) into
`solana/crates/veiled-chainlink/fixtures/`; see its README for the decoded values. Each
latest round was 1–4 s old at the read.

**Turbo feed convention:** a Chainlink account carries no separate feed id, so a
Chainlink `TurboFeed` sets `feed_id` to the 32 bytes of `price_account` (the feed
account's address is the feed's identity). The program checks `feed_id ==
price_account` on every Chainlink read (`TurboWrongFeedId` otherwise).

## 3. Cadence (measured 2026-12-06)

In a 40 s sample each of the four feeds had 14 distinct updates: about one every ~3 s,
for all four symbols alike (BTC included). Compare Pyth devnet: SOL every ~32 s, BTC
62–89 s, ETH stale.

## 4. Account layout

From `smartcontractkit/chainlink-solana`, `contracts/programs/store/src/state.rs`,
verified against the live devnet accounts (Anchor `#[account]`, Borsh-packed,
little-endian):

```
0   discriminator [8] = 60 b3 45 42 80 81 49 75   sha256("account:Transmissions")[..8]
8   version u8          FEED_VERSION = 2 (anything else is refused)
9   state u8            0 NORMAL, 1 FLAGGED (not checked, see below)
10  owner [32] · 42 proposed_owner [32] · 74 writer [32]
106 description [32]    UTF-8, zero padded ("ETH / USD")
138 decimals u8
139 flagging_threshold u32
143 latest_round_id u32
147 granularity u8
148 live_length u32 · 152 live_cursor u32 · 156 historical_cursor u32
200 live ring: live_length × Transmission (48 B), then the historical ring
Transmission: slot u64 (+0), timestamp u32 (+8), _padding0 u32 (+12), answer i128 (+16),
              _padding1 u64, _padding2 u64
```

The header region is 8 + 192 = 200 bytes. The latest round is the store's `Feed::latest`:
none while `latest_round_id == 0`, else `live[(live_cursor + live_length − 1) %
live_length]`. The parser refuses an empty ring, a cursor out of range, and data too
short for that entry. The devnet accounts hold one live entry (`live_length` 1).

**Flagged state.** The devnet feeds run with `flagging_threshold` 0, so every
transmission flags the feed and `state` is always 1 (FLAGGED). The flag is a deviation
marker for off-chain monitoring, not a validity or freshness signal, so neither the
parser nor the program checks it; freshness comes from `timestamp`.

## 5. How the program reads it

The account is read directly, exactly as Chainlink's own consumer helper
`chainlink_solana::v2::read_feed_v2` does: no CPI into the store program (no extra
account, no CPI depth). In the LiteSVM tests a Chainlink `open_round` costs 16,496 CU and
`settle_round` 6,681 CU, against 16,484 / 6,669 on Pyth. Trust comes from the account's
owner (the store program) and its address (the configured feed), the same model as the
Pyth path.

`oracle::read_price` picks the oracle by the price account's owner at read time:

- the Pyth receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` → the existing Pyth
  path, unchanged (fully verified `PriceUpdateV2` for the configured feed id);
- the Chainlink store `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny` → the Chainlink path;
- anything else → `TurboBadPriceAccount`.

The account key is checked against the feed (open) or the round (settle) first, as
before. The Chainlink round maps onto the turbo price as: `price = answer` (must be > 0
and ≤ `i64::MAX`, else `TurboBadPrice`), `conf = 0`, `exponent = −decimals` (decimals
> 18 → `TurboBadPriceUpdate`), `publish_time = timestamp`. Freshness uses Pyth's rule:
`now − publish_time ≤ max_age` (60 s for the baseline), a future timestamp counts as
fresh; stale → `TurboStalePrice`. Parse failures → `TurboBadPriceUpdate`. The rest of
the round rails (conf ≤ price/200, the exponent match at settle, the ±50 % move rail, the
`[close_ts, close_ts + close_window]` publish window) are shared with Pyth.

No account layout, instruction or error changed: a round copies `price_account`,
`feed_id` and `close_window` when it opens, so a round opened on Pyth settles on its own
Pyth account even after `set_turbo_feed` moves the symbol to Chainlink.

## 6. Close window

`set_turbo_feed` applies a 20 s floor (`CHAINLINK_MIN_CLOSE_WINDOW`) to a Chainlink feed
(one whose `feed_id` equals its `price_account`); Pyth feeds keep 60 s (150 s for Pyth
BTC/USD). The maximum stays 300 s. The window is configured at **30 s**: at a ~3 s
cadence the first update at or after `close_ts` lands within a few seconds, so 30 s
leaves about ten update intervals of slack for a slow update or a delayed settle
transaction, while a round nobody settles becomes cancellable by anyone (and refundable)
30 s after its close instead of one to two and a half minutes. The 20 s floor still
leaves several intervals of margin and refuses a window too short to settle in reliably.
