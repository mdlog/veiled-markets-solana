//! Events (ARCHITECTURE §5.4, §12). `Deposited`, `Leaves`, `Withdrawn` and `Settled` are emitted with `emit_cpi!`
//! (a self-CPI signed by the `__event_authority` PDA, carried in inner instructions) so log truncation can never hide
//! a leaf; the admin events (`MarketRegistered`, `ConfigChanged`) stay log events.
use anchor_lang::prelude::*;

/// A public deposit inserted `(commitment, 0)` at `index` of tree `tree`.
#[event]
pub struct Deposited {
    pub tree: u32,
    pub index: u64,
    pub commitment: [u8; 32],
    pub amount: u64,
    pub depositor: Pubkey,
    pub memo: Vec<u8>,
    pub root: [u8; 32],
}

/// A private action inserted `(left, right)` at `index` of tree `tree` (left = change, right = minted note; 0 for
/// WITHDRAW). `memo_a` belongs to `left`, `memo_b` to `right`. The spent notes may be in another (older) tree.
#[event]
pub struct Leaves {
    pub tree: u32,
    pub index: u64,
    pub nf1: [u8; 32],
    pub nf2: [u8; 32],
    pub left: [u8; 32],
    pub right: [u8; 32],
    pub action: u8,
    pub market: Pubkey,
    pub side: u8,
    pub minted_amount: u64,
    pub root: [u8; 32],
    pub memo_a: Vec<u8>,
    pub memo_b: Vec<u8>,
}

#[event]
pub struct Withdrawn {
    pub nf1: [u8; 32],
    pub nf2: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
    pub fee: u64,
}

/// The pool's whole position in `market` was claimed; `amount` = USDC received.
#[event]
pub struct Settled {
    pub market: Pubkey,
    pub winning_side: u8,
    pub amount: u64,
}

#[event]
pub struct MarketRegistered {
    pub market: Pubkey,
    pub market_id: u64,
    pub curated: bool,
}

#[event]
pub struct ConfigChanged {
    pub field: String,
}

/// `propose_config`: `update` takes effect at `eta` unless cancelled (§12 F-04).
#[event]
pub struct ConfigProposed {
    pub update: crate::state::TimelockedUpdate,
    pub eta: i64,
}

/// Tree `tree` is now the active tree (the previous one is closed: read-only, its roots stay valid).
#[event]
pub struct TreeAdvanced {
    pub tree: u32,
}
