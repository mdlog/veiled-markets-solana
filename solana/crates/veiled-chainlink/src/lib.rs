//! A `no_std` parser for Chainlink Data Feeds account data (the store program's
//! `Transmissions`), for Veiled's turbo rounds.
//!
//! Turbo rounds read their opening and closing prices from oracle accounts on chain, never from
//! an operator (NEAR finding S-1). This crate is the parsing half for Chainlink: it turns raw
//! account bytes into typed data and enforces the freshness guard. The Solana program owns the
//! other half (the account's owner must be the store program, and the account must be the
//! `["feed", symbol]`-configured one); a byte parser cannot check either.
//!
//! It reads the account directly, as Chainlink's own consumer helper
//! `chainlink_solana::v2::read_feed_v2` does: no CPI into the store program.
//!
//! Layout checked against the published Chainlink source and live devnet accounts:
//!
//! - `smartcontractkit/chainlink-solana`, `contracts/programs/store/src/state.rs`:
//!   `Transmissions { version: u8, state: u8, owner, proposed_owner, writer: Pubkey,
//!   description: [u8; 32], decimals: u8, flagging_threshold: u32, latest_round_id: u32,
//!   granularity: u8, live_length: u32, live_cursor: u32, historical_cursor: u32 }` in a
//!   192-byte header (the rest reserved), packed little-endian, after the 8-byte Anchor
//!   discriminator. The live ring (`live_length` entries) follows at byte 200, then the
//!   historical ring.
//! - `Transmission { slot: u64, timestamp: u32, _padding0: u32, answer: i128, _padding1: u64,
//!   _padding2: u64 }`: 48 bytes per entry.
//! - `Feed::latest` (same file): none while `latest_round_id == 0`, else
//!   `live[(live_cursor + live_length - 1) % live_length]`.
//! - The discriminator is `sha256("account:Transmissions")[..8]`; the value in
//!   [`DISCRIMINATOR`] was recomputed locally and matches the first 8 bytes of every devnet
//!   account captured under `fixtures/` (see `fixtures/README.md`).
//!
//! ```rust
//! use veiled_chainlink::{parse, Feed};
//!
//! # fn run(data: &[u8], now: i64) -> Result<(), veiled_chainlink::ChainlinkError> {
//! let feed: Feed = parse(data)?;
//! let round = feed.latest_no_older_than(now, 60)?;
//! assert!(round.answer > 0);
//! # Ok(())
//! # }
//! ```

#![no_std]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod error;
mod parse;

pub use error::ChainlinkError;
pub use parse::{
    Feed, Round, DISCRIMINATOR, FEED_VERSION, HEADER_LEN, STATE_FLAGGED, STATE_NORMAL, STORE_PROGRAM_ID,
    TRANSMISSION_LEN, parse,
};
