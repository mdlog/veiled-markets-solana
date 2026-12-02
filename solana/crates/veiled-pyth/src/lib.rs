//! A `no_std` parser for Pyth `PriceUpdateV2` account data, for Veiled's turbo rounds.
//!
//! The on-chain round logic must read its opening and closing prices from Pyth push-oracle
//! accounts, never from an operator (NEAR finding S-1). This crate is the parsing half: it
//! turns raw account bytes into typed data and enforces the freshness, feed-identity and
//! verification guards. The Solana program owns the other half (the account's owner must be
//! the Pyth receiver program, and the account must be the `["feed", symbol]`-configured one);
//! a byte parser cannot check either.
//!
//! Layout checked against the published Pyth source:
//!
//! - Crate `pyth-solana-receiver-sdk` **v2.0.0**,
//!   `target_chains/solana/pyth_solana_receiver_sdk/src/price_update.rs`:
//!   `PriceUpdateV2 { write_authority: Pubkey, verification_level, price_message, posted_slot }`
//!   with `pub const LEN: usize = 8 + 32 + 2 + 32 + 8 + 8 + 4 + 8 + 8 + 8 + 8 + 8`
//!   (8 discriminator + 32 authority + 2 verification level + 84 price message + 8 slot).
//! - `VerificationLevel::{ Partial { num_signatures: u8 }, Full }` (same file): Borsh serialises
//!   the tag as one byte (`0` = Partial, `1` = Full) followed by `num_signatures` for Partial only.
//!   On-chain accounts always occupy [`PARTIAL_LEN`] bytes (the SDK's `LEN`); a Full update leaves
//!   the last byte unused, so the parser accepts 133 or 134 bytes under a Full tag.
//! - `PriceFeedMessage` is re-exported from `pythnet-sdk` (`pythnet_sdk::messages`):
//!   `feed_id: [u8; 32], price: i64, conf: u64, exponent: i32, publish_time: i64,
//!   prev_publish_time: i64, ema_price: i64, ema_conf: u64`, Borsh-encoded little-endian.
//! - The 8-byte Anchor discriminator is `sha256("account:PriceUpdateV2")[..8]`; the value in
//!   [`DISCRIMINATOR`] was recomputed locally and matches the first 8 bytes of every devnet
//!   account captured under `fixtures/` (see `fixtures/README.md`).
//!
//! ```rust
//! use veiled_pyth::{parse, PriceUpdate};
//!
//! # fn run(data: &[u8], now: i64, feed: &[u8; 32]) -> Result<(), veiled_pyth::PythError> {
//! let update: PriceUpdate = parse(data)?;
//! let msg = update.price_no_older_than(now, 60, feed, true)?;
//! assert!(msg.price > 0);
//! # Ok(())
//! # }
//! ```

#![no_std]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod error;
mod parse;

pub use error::PythError;
pub use parse::{
    PriceFeedMessage, PriceUpdate, VerificationLevel, DISCRIMINATOR, FULL_LEN, PARTIAL_LEN,
    RECEIVER_PROGRAM_ID, parse,
};
