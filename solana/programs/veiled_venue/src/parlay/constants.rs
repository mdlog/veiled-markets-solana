//! Parlay constants (NEAR `parlay.rs`), the ticket id rule and the PDAs.
use anchor_lang::prelude::*;

/// Seeds (NEAR-PORT §2.3): `["parlay"]` and `["ticket", ticket_id (32 bytes)]`, the SDK's `parlayGlobalsPda` and
/// `ticketPda`.
pub const PARLAY_SEED: &[u8] = b"parlay";
pub const TICKET_SEED: &[u8] = b"ticket";

/// Private actions (I-2, NEAR-PORT §2.2): USDC → a kind-5 ticket note, and kind-5 → USDC.
pub const ACTION_PARLAY_BUY: u8 = 14;
pub const ACTION_PARLAY_CLAIM: u8 = 15;

/// Legs per ticket (NEAR `MIN_LEGS` / `MAX_LEGS`).
pub const MIN_LEGS: usize = 2;
pub const MAX_LEGS: usize = 4;
/// Odds are basis points of the stake: 25,000 = 2.5× (NEAR `ODDS_PRECISION`).
pub const ODDS_PRECISION: u128 = 10_000;
/// 100× per leg (NEAR `MAX_LEG_ODDS`).
pub const MAX_LEG_ODDS: u128 = 1_000_000;
/// 1,000× for the whole ticket: the ceiling `max_combined_odds_bps` may never exceed (NEAR's default).
pub const MAX_COMBINED_ODDS_BPS: u64 = 10_000_000;
/// The pool must hold 110 % of its exposure after a buy, and after a withdrawal (NEAR `SAFETY_BPS`).
pub const SAFETY_BPS: u128 = 11_000;
/// Scale of the inverse-reserve weights `1/r_k` (NEAR `WEIGHT_SCALE`, 1e30); reserves are u64, far below it.
pub const WEIGHT_SCALE: u128 = 1_000_000_000_000_000_000_000_000_000_000;

/// NEAR `ParlayGlobals::default()` (the Aleo constants) and `DEFAULT_LEG_PAYOUT_BPS`.
pub const DEFAULT_MIN_STAKE: u64 = 100_000;
pub const DEFAULT_MAX_PAYOUT: u64 = 100_000_000_000;
pub const DEFAULT_FEE_BPS: u16 = 200;
pub const DEFAULT_LEG_CAP_BPS: u16 = 100;
/// The win fee may never exceed 10 % (S-6: fee caps in code). A ticket keeps the fee it was bought under.
pub const MAX_FEE_BPS: u16 = 1_000;
/// The house margin per leg may never exceed 20 % (`set_parlay_risk`).
pub const MAX_LEG_MARGIN_BPS: u16 = 2_000;

/// Ticket status (the SDK's `PARLAY_*`, NEAR's).
pub const PARLAY_ACTIVE: u8 = 1;
pub const PARLAY_WON: u8 = 2;
pub const PARLAY_LOST: u8 = 3;
pub const PARLAY_CANCELLED: u8 = 4;

/// Leg state (the SDK's `LEG_*`, NEAR's).
pub const LEG_PENDING: u8 = 0;
pub const LEG_WON: u8 = 1;
pub const LEG_LOST: u8 = 2;
pub const LEG_CANCELLED: u8 = 3;

/// `ParlayPoolChanged.kind`.
pub const POOL_FUNDED: u8 = 1;
pub const POOL_WITHDRAWN: u8 = 2;
pub const FEES_WITHDRAWN: u8 = 3;

/// The ticket id: `sha256(legs ‖ nf1)`, each leg `market_id u64 LE ‖ outcome u8` in slip order, then the 32-byte
/// big-endian nullifier of the spend's first input (the SDK's `ticketId`). Two buys can never share it: `nf1` is
/// recorded by `veiled` as spent.
pub fn ticket_id(legs: &[(u64, u8)], nf1: &[u8; 32]) -> [u8; 32] {
    let mut pre = [0u8; MAX_LEGS * 9 + 32];
    let n = legs.len().min(MAX_LEGS);
    for (i, (id, outcome)) in legs.iter().take(n).enumerate() {
        pre[i * 9..i * 9 + 8].copy_from_slice(&id.to_le_bytes());
        pre[i * 9 + 8] = *outcome;
    }
    pre[n * 9..n * 9 + 32].copy_from_slice(nf1);
    solana_sha256_hasher::hashv(&[&pre[..n * 9 + 32]]).to_bytes()
}

/// A kind-5 note's `asset`: the low 63 bits of the big-endian ticket id (the SDK's `assetIdFromHash`).
pub fn asset_id(ticket_id: &[u8; 32]) -> u64 {
    crate::constants::derive_market_id(ticket_id)
}

/// The ticket PDA (`["ticket", ticket_id]`) and its bump.
pub fn ticket_address(ticket_id: &[u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[TICKET_SEED, ticket_id], &crate::ID)
}

/// The globals PDA (`["parlay"]`).
pub fn globals_address() -> (Pubkey, u8) {
    Pubkey::find_program_address(&[PARLAY_SEED], &crate::ID)
}
