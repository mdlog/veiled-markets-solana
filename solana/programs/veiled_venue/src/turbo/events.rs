//! Turbo events (log events, `emit!`). `RoundOpened` and `RoundSettled` carry the oracle account (Pyth or Chainlink),
//! price, conf, expo and publish_time they read: the on-chain audit log of N-32 (anyone can re-read the same
//! `PriceUpdateV2` or `Transmissions` history). For Chainlink, conf is 0, expo is −decimals and publish_time is the
//! round's timestamp.
use anchor_lang::prelude::*;

#[event]
pub struct TurboFeedSet {
    pub feed: Pubkey,
    pub symbol: String,
    pub price_account: Pubkey,
    pub feed_id: [u8; 32],
    pub duration: i64,
    pub close_window: i64,
    pub enabled: bool,
}

#[event]
pub struct RoundOpened {
    pub round: Pubkey,
    pub round_id: [u8; 32],
    pub asset_id: u64,
    pub symbol: String,
    pub opener: Pubkey,
    pub price_account: Pubkey,
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
    pub open_ts: i64,
    pub close_ts: i64,
    pub betting_deadline: i64,
    pub close_window: i64,
}

#[event]
pub struct RoundSettled {
    pub round: Pubkey,
    pub asset_id: u64,
    pub price_account: Pubkey,
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
    pub baseline_price: i64,
    /// UP (1) or DOWN (2); a tie is DOWN.
    pub winner: u8,
    /// ROUND_RESOLVED, or ROUND_CANCELLED when the winning side has no stake.
    pub status: u8,
    pub pool_up: u64,
    pub pool_down: u64,
}

#[event]
pub struct RoundCancelled {
    pub round: Pubkey,
    pub asset_id: u64,
    /// The admin's emergency cancel (else: anyone, after the close window).
    pub by_admin: bool,
    pub pool_up: u64,
    pub pool_down: u64,
}

#[event]
pub struct RoundClosed {
    pub round: Pubkey,
    pub asset_id: u64,
    /// USDC moved to `veiled`'s Treasury: the fee pot, the payout rounding and any stake unclaimed at the timeout.
    pub swept: u64,
    pub fee_pot: u64,
    /// Stake units still unclaimed (forfeited by the timeout).
    pub unclaimed: u64,
    pub rent_to: Pubkey,
}

#[event]
pub struct TurboBet {
    pub round: Pubkey,
    pub asset_id: u64,
    pub side: u8,
    /// USDC in (after the relayer fee), the 0.5 % fee and the net stake minted.
    pub amount: u64,
    pub fee: u64,
    pub stake: u64,
    pub pool_up: u64,
    pub pool_down: u64,
}

#[event]
pub struct TurboClaimed {
    pub round: Pubkey,
    pub asset_id: u64,
    pub side: u8,
    pub stake: u64,
    pub payout: u64,
    /// ROUND_RESOLVED (a win) or ROUND_CANCELLED (a refund).
    pub status: u8,
}
