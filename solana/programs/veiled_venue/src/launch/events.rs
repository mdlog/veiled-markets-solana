//! Launch events (log events, `emit!`). A pledge's and a withdrawal's side, amount and time are public by design
//! (design §1); the wallet behind them never is: the private actions' caller is `veiled`'s Authority PDA.
use anchor_lang::prelude::*;

/// `propose_launch` created a launch.
#[event]
pub struct LaunchProposed {
    pub launch: Pubkey,
    pub market_id: u64,
    pub metadata_hash: [u8; 32],
    pub close_ts: i64,
    pub resolution_deadline: i64,
    pub funding_deadline: i64,
    pub threshold: u64,
    pub proposer: Pubkey,
}

/// A pledge (TURBO_BET against the launch): `amount` micro-USDC on `side`; `pledged` the totals after it (Yes, No).
#[event]
pub struct LaunchPledged {
    pub launch: Pubkey,
    pub side: u8,
    pub amount: u64,
    pub pledged: [u64; 2],
}

/// A withdrawal (TURBO_CLAIM against the launch): `amount` back 1:1; `pledged` the totals after it.
#[event]
pub struct LaunchWithdrawn {
    pub launch: Pubkey,
    pub side: u8,
    pub amount: u64,
    pub pledged: [u64; 2],
}

/// `graduate_launch` opened the market (with `MarketCreated` beside it). `gross` and `net` are per side (Yes, No):
/// the pledges and what is left of them after the 5 % launch fee; `reserves` the market's opening reserves.
#[event]
pub struct LaunchGraduated {
    pub launch: Pubkey,
    pub market: Pubkey,
    pub gross: [u64; 2],
    pub net: [u64; 2],
    pub launch_fee: u64,
    pub reserves: [u64; 4],
}

/// `cancel_launch` (admin): every pledge withdraws in full; `pledged` the totals still to withdraw.
#[event]
pub struct LaunchCancelled {
    pub launch: Pubkey,
    pub admin: Pubkey,
    pub pledged: [u64; 2],
}

/// An exit (TURBO_CLAIM against the final market): `units` of a side's launch note paid `shares_paid` (the winning
/// shares, or the refund on a cancelled market) plus `lp_paid` (its founder LP slice).
#[event]
pub struct LaunchExited {
    pub market: Pubkey,
    pub side: u8,
    pub units: u64,
    pub shares_paid: u64,
    pub lp_paid: u64,
}
