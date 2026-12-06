//! Turbo constants (NEAR `turbo.rs` / `turbo_oracle.rs`, ported to unix seconds) and the round id rule.
use anchor_lang::prelude::*;

/// Seeds (NEAR-PORT §2.3): `["feed", symbol utf8]` and `["round", round_id (32 bytes)]`.
pub const FEED_SEED: &[u8] = b"feed";
pub const ROUND_SEED: &[u8] = b"round";

/// Private actions (I-2, NEAR-PORT §2.2): USDC → kind-4 stake note, and kind-4 → USDC.
pub const ACTION_TURBO_BET: u8 = 12;
pub const ACTION_TURBO_CLAIM: u8 = 13;

/// Sides (the `sub` of a kind-4 note).
pub const UP: u8 = 1;
pub const DOWN: u8 = 2;

/// Round status, as the SDK's `TURBO_ACTIVE` / `TURBO_RESOLVED` / `TURBO_CANCELLED`.
pub const ROUND_ACTIVE: u8 = 1;
pub const ROUND_RESOLVED: u8 = 2;
pub const ROUND_CANCELLED: u8 = 3;

/// Round duration bounds (NEAR 15–900 ticks of 4 s) and the default (5 minutes).
pub const MIN_DURATION: i64 = 60;
pub const MAX_DURATION: i64 = 3_600;
pub const DEFAULT_DURATION: i64 = 300;
/// Bets close for the last fifth of a round (NEAR `BET_CUTOFF_DIVISOR`).
pub const BET_CUTOFF_DIVISOR: i64 = 5;
/// The 0.5 % bet fee (NEAR `TURBO_FEE_BPS`), into the round's fee pot.
pub const FEE_BPS: u64 = 50;
/// Smallest bet, micro-USDC (NEAR `TURBO_MIN_TRADE`, the SDK's `TURBO_MIN_TRADE`).
pub const MIN_TRADE: u64 = 1_000;

/// `open_round`: `|now − open_ts|` at most this (seconds).
pub const OPEN_TOLERANCE: i64 = 60;
/// `open_round`: the baseline's `publish_time` (Pyth) or `timestamp` (Chainlink) is at most this old (NEAR
/// `BASELINE_MAX_AGE_SECS`).
pub const BASELINE_MAX_AGE: i64 = 60;
/// Close window bounds (seconds) for a Pyth feed. The floor is 60 s, not NEAR's 10 s: devnet's sponsored accounts
/// update about every 32 s (SOL) and 62–89 s (BTC), see `docs/solana/research/pyth-devnet.md` §2.
pub const MIN_CLOSE_WINDOW: i64 = 60;
pub const MAX_CLOSE_WINDOW: i64 = 300;
/// Pyth BTC/USD's worst measured gap is 89 s, so its window is at least 150 s (research §2, §4).
pub const BTC_MIN_CLOSE_WINDOW: i64 = 150;
/// The floor for a Chainlink feed (one whose `feed_id` is its `price_account`'s bytes): devnet's Data Feeds update
/// about every 3 s (SOL, BTC, ETH, LINK), see `docs/solana/research/chainlink-devnet.md`. Configured at 30 s.
pub const CHAINLINK_MIN_CLOSE_WINDOW: i64 = 20;
/// The largest Chainlink `decimals` a round accepts (the price's exponent is `−decimals`).
pub const CHAINLINK_MAX_DECIMALS: u8 = 18;
/// The Pyth BTC/USD feed id.
pub const BTC_USD_FEED_ID: [u8; 32] = [
    0xe6, 0x2d, 0xf6, 0xc8, 0xb4, 0xa8, 0x5f, 0xe1, 0xa6, 0x7d, 0xb4, 0x4d, 0xc1, 0x2d, 0xe5, 0xdb, 0x33, 0x0f, 0x7a,
    0xc6, 0x6b, 0x72, 0xdc, 0x65, 0x8a, 0xfe, 0xdf, 0x0f, 0x4a, 0x41, 0x5b, 0x43,
];
/// Price rails (NEAR `CONF_DENOMINATOR_FRAC`, `MAX_MOVE_FRAC`): conf ≤ price/200, |close − baseline| ≤ baseline/2,
/// on either oracle's price (a Chainlink price has conf 0).
pub const CONF_DIVISOR: u64 = 200;
pub const MAX_MOVE_DIVISOR: u64 = 2;
/// After this long past settlement (or cancellation) anyone may close a round even with stakes unclaimed; the
/// unclaimed USDC goes to `veiled`'s Treasury with the fee pot.
pub const CLAIM_TIMEOUT: i64 = 30 * 86_400;
/// Longest symbol (bytes).
pub const MAX_SYMBOL_LEN: usize = 16;

/// The Pyth push-oracle receiver: owner of every `PriceUpdateV2` account (`veiled_pyth::RECEIVER_PROGRAM_ID`).
pub const PYTH_RECEIVER: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/// The Chainlink Data Feeds store: owner of every `Transmissions` feed account (`veiled_chainlink::STORE_PROGRAM_ID`).
pub const CHAINLINK_STORE: Pubkey = pubkey!("HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny");

/// A symbol is 1–16 printable ASCII bytes (no spaces).
pub fn valid_symbol(symbol: &[u8]) -> bool {
    !symbol.is_empty() && symbol.len() <= MAX_SYMBOL_LEN && symbol.iter().all(|b| b.is_ascii_graphic())
}

/// The round id: `sha256(symbol_utf8 ‖ open_ts i64 LE)`, the SDK's `roundId`.
pub fn round_id(symbol: &[u8], open_ts: i64) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[symbol, &open_ts.to_le_bytes()]).to_bytes()
}

/// A kind-4 note's `asset`: the low 63 bits of the big-endian round id (the SDK's `assetIdFromHash`).
pub fn asset_id(round_id: &[u8; 32]) -> u64 {
    let mut low = [0u8; 8];
    low.copy_from_slice(&round_id[24..32]);
    u64::from_be_bytes(low) & ((1u64 << 63) - 1)
}

/// The round PDA (`["round", round_id]`) and its bump.
pub fn round_address(round_id: &[u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[ROUND_SEED, round_id], &crate::ID)
}

/// The feed PDA of a symbol (`["feed", symbol]`).
pub fn feed_address(symbol: &[u8]) -> Pubkey {
    Pubkey::find_program_address(&[FEED_SEED, symbol], &crate::ID).0
}

/// `deadline − duration / 5`: the first second at which bets are refused (NEAR `betting_deadline`, the SDK's
/// `bettingDeadline`).
pub fn betting_deadline(open_ts: i64, close_ts: i64) -> Option<i64> {
    close_ts.checked_sub(close_ts.checked_sub(open_ts)? / BET_CUTOFF_DIVISOR)
}

/// The bet fee, floored (NEAR `amount_in * 50 / 10_000`, the SDK's `turboFee`).
pub fn bet_fee(amount_in: u64) -> u64 {
    ((amount_in as u128) * (FEE_BPS as u128) / (crate::constants::BPS as u128)) as u64
}

/// `stake × payout_pool / winning_stake`, floored (the vault keeps the dust; the SDK's `turboPayout`).
pub fn payout(stake: u64, payout_pool: u64, winning_stake: u64) -> Option<u64> {
    if winning_stake == 0 {
        return None;
    }
    u64::try_from((stake as u128).checked_mul(payout_pool as u128)? / (winning_stake as u128)).ok()
}
