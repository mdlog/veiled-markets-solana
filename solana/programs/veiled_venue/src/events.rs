//! Events (I-5). Every one is a log event (`emit!`), so an indexer reads them from `Program data:` lines; the
//! private actions' events carry no note value that is not already public in the instruction (shares, USDC and LP
//! amounts are the pool's public numbers, never a note's owner).
use anchor_lang::prelude::*;

/// A market was created (by private MKT_CREATE or by the public fallback).
#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub market_id: u64,
    pub n: u8,
    pub metadata_hash: [u8; 32],
    pub close_ts: i64,
    pub resolution_deadline: i64,
    /// Initial liquidity, in micro-USDC.
    pub liquidity: u64,
    /// LP units minted to the creator.
    pub lp: u64,
}

/// One trade (buy or sell) moved the reserves.
#[event]
pub struct MarketTraded {
    pub market: Pubkey,
    pub outcome: u8,
    /// 1 = buy, 2 = sell.
    pub direction: u8,
    /// USDC that entered the market (buy) or left it (sell).
    pub usdc: u64,
    /// Shares minted (buy) or burned (sell).
    pub shares: u64,
    pub reserves: [u64; 4],
    /// The protocol, creator (LP pot) and LP fees of this trade.
    pub fee_protocol: u64,
    pub fee_creator: u64,
    pub fee_lp: u64,
}

#[event]
pub struct LiquidityChanged {
    pub market: Pubkey,
    /// Added (LP_ADD, CREATE) or removed (LP_WITHDRAW).
    pub added: bool,
    pub usdc: u64,
    pub lp: u64,
    pub total_lp: u64,
    pub reserves: [u64; 4],
}

/// A market got a winner: by admin, vote or committee.
#[event]
pub struct Resolved {
    pub market: Pubkey,
    pub winner: u8,
    /// 1 = admin, 2 = vote, 3 = committee.
    pub by: u8,
}

#[event]
pub struct Cancelled {
    pub market: Pubkey,
}

/// A configuration field changed (or a pending change was proposed, applied or cancelled).
#[event]
pub struct ConfigChanged {
    pub field: String,
}
