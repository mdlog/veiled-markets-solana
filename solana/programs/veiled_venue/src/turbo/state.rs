//! Turbo accounts: `TurboFeed` (`["feed", symbol]`, admin) and `TurboRound` (`["round", round_id]`, opener).
use anchor_lang::prelude::*;

use super::constants::*;
use crate::errors::VenueError;

/// One symbol's oracle source (Pyth or Chainlink) and round settings. A round copies the price account, feed id and
/// close window when it opens, so a later `set_turbo_feed` never changes how an open round settles (nor which oracle
/// it settles on).
#[account]
#[derive(InitSpace)]
pub struct TurboFeed {
    pub bump: u8,
    pub symbol_len: u8,
    /// The symbol's bytes, zero-padded.
    pub symbol: [u8; MAX_SYMBOL_LEN],
    /// The oracle account: a Pyth `PriceUpdateV2` (owned by the Pyth receiver), e.g. the sponsored SOL/USD account, or
    /// a Chainlink `Transmissions` feed account (owned by the Chainlink store), e.g. devnet SOL/USD.
    pub price_account: Pubkey,
    /// The Pyth feed id the account must carry; for a Chainlink feed, the 32 bytes of `price_account` itself.
    pub feed_id: [u8; 32],
    /// Seconds a round runs (60–3,600). `open_ts` is a multiple of it.
    pub duration: i64,
    /// Seconds after `close_ts` in which the close price must be published and the settle must land.
    pub close_window: i64,
    /// `open_round` refuses a disabled feed (open rounds still settle).
    pub enabled: bool,
    /// Room for future fields (zero).
    pub reserved: [u8; 32],
}

/// One pari-mutuel UP/DOWN round. `asset_id` comes first after the discriminator, laid out like `Market.id`, so
/// `veiled`'s `market_id_of` reads a round's id unchanged.
#[account]
#[derive(InitSpace)]
pub struct TurboRound {
    /// The `asset` of this round's kind-4 notes: the low 63 bits of the big-endian `round_id`.
    pub asset_id: u64,
    /// `sha256(symbol ‖ open_ts i64 LE)`: the PDA seed.
    pub round_id: [u8; 32],
    pub bump: u8,
    /// ROUND_ACTIVE, ROUND_RESOLVED or ROUND_CANCELLED.
    pub status: u8,
    /// UP or DOWN once settled (also kept when no one backed it and the round cancelled); 0 otherwise.
    pub winner: u8,
    pub symbol_len: u8,
    pub symbol: [u8; MAX_SYMBOL_LEN],
    /// Paid the rent; gets it back on `close_round`.
    pub opener: Pubkey,
    /// Copied from the feed at open: the only account and feed the round settles from.
    pub price_account: Pubkey,
    pub feed_id: [u8; 32],
    pub close_window: i64,
    // --- baseline, read on chain from the oracle at open ---
    pub baseline_price: i64,
    pub baseline_conf: u64,
    pub baseline_expo: i32,
    pub baseline_publish_time: i64,
    // --- times (unix seconds) ---
    pub open_ts: i64,
    pub close_ts: i64,
    /// The first second at which bets are refused: `close_ts − duration / 5`.
    pub betting_deadline: i64,
    // --- pools (micro-USDC) ---
    /// Net stakes on UP and DOWN.
    pub pool_up: u64,
    pub pool_down: u64,
    /// The 0.5 % bet fees; swept to `veiled`'s Treasury by `close_round`.
    pub fee_pot: u64,
    pub bets_up: u32,
    pub bets_down: u32,
    // --- close, read on chain from the oracle at settle ---
    pub close_price: i64,
    pub close_conf: u64,
    pub close_publish_time: i64,
    /// `pool_up + pool_down` at settle (or cancel): what the winners split.
    pub payout_pool: u64,
    /// The winning side's pool at settle (0 when cancelled).
    pub winning_stake: u64,
    /// Stake units already claimed (won or refunded), per side.
    pub claimed_up: u64,
    pub claimed_down: u64,
    /// USDC paid out by TURBO_CLAIM.
    pub paid_out: u64,
    /// When the round was settled or cancelled (the claim timeout runs from it).
    pub settled_at: i64,
    pub reserved: [u8; 16],
}

impl TurboFeed {
    pub fn symbol_bytes(&self) -> &[u8] {
        &self.symbol[..(self.symbol_len as usize).min(MAX_SYMBOL_LEN)]
    }
}

impl TurboRound {
    pub fn symbol_bytes(&self) -> &[u8] {
        &self.symbol[..(self.symbol_len as usize).min(MAX_SYMBOL_LEN)]
    }

    pub fn is_active(&self) -> bool {
        self.status == ROUND_ACTIVE
    }

    /// The pool of a side (UP or DOWN).
    pub fn pool(&self, side: u8) -> u64 {
        if side == UP {
            self.pool_up
        } else {
            self.pool_down
        }
    }

    pub fn claimed(&self, side: u8) -> u64 {
        if side == UP {
            self.claimed_up
        } else {
            self.claimed_down
        }
    }

    /// USDC this round holds in the vault: stakes plus fees, less what claims paid. The venue's solvency rule is
    /// `vault = Σ market books + Σ round.held()`.
    pub fn held(&self) -> Result<u64> {
        self.pool_up
            .checked_add(self.pool_down)
            .and_then(|v| v.checked_add(self.fee_pot))
            .and_then(|v| v.checked_sub(self.paid_out))
            .ok_or(error!(VenueError::Overflow))
    }

    /// Stake units still owed a claim: the winners' unclaimed stake (RESOLVED), every unclaimed stake (CANCELLED).
    pub fn outstanding(&self) -> Result<u64> {
        let left = |side: u8| self.pool(side).checked_sub(self.claimed(side)).ok_or(error!(VenueError::Overflow));
        match self.status {
            ROUND_RESOLVED => left(self.winner),
            ROUND_CANCELLED => left(UP)?.checked_add(left(DOWN)?).ok_or(error!(VenueError::Overflow)),
            _ => err!(VenueError::TurboNotSettled),
        }
    }
}
