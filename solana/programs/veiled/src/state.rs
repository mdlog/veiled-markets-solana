//! Accounts (ARCHITECTURE §5.1).
use anchor_lang::prelude::*;

use crate::constants::{DEPTH, ROOTS};
use crate::crypto::h2;
use crate::errors::VeiledError;

/// Global configuration, PDA `["config"]`.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub version: u8,
    /// 1 devnet, 2 mainnet, 3 localnet. Immutable after `initialize`.
    pub cluster: u8,
    pub bump: u8,
    pub authority_bump: u8,
    pub admin: Pubkey,
    /// Two-step admin transfer: set by `propose_admin`, cleared by `accept_admin`. Default = none.
    pub pending_admin: Pubkey,
    pub guardian: Pubkey,
    /// Ed25519 public key whose signature makes a screening attestation (§7 A1/A3).
    pub screening_signer: Pubkey,
    pub usdc_mint: Pubkey,
    pub pmamm_program: Pubkey,
    /// pm-AMM DAO fee account for `usdc_mint` (for clients and the relayer's ALT; pm-AMM validates the one passed).
    pub dao_usdc: Pubkey,
    pub tree: Pubkey,
    pub authority: Pubkey,
    pub pool_usdc: Pubkey,
    pub treasury_usdc: Pubkey,
    /// Smallest relayer fee a private action may carry (micro-USDC). Also the anti-spam floor.
    pub min_fee: u64,
    /// Largest single deposit (micro-USDC).
    pub max_deposit: u64,
    /// Largest total a wallet may deposit per 24 h window (micro-USDC).
    pub wallet_cap_24h: u64,
    /// Largest `tvl` (micro-USDC).
    pub tvl_cap: u64,
    /// Net deposits: + deposit amount, − withdrawn `out_amount`, saturating at 0 (trading profits can exit).
    pub tvl: u64,
    /// Longest validity a screening attestation may claim (`expires_at − now`), seconds.
    pub attestation_max_ttl: i64,
    pub deposits_paused: bool,
}

/// Incremental Poseidon Merkle tree, PDA `["tree"]` (zero-copy). Leaves are only emitted in events.
#[account(zero_copy)]
#[repr(C)]
pub struct Tree {
    /// Index of the next leaf (always even: leaves are inserted in pairs).
    pub next_index: u64,
    /// Slot of the newest root in `roots`.
    pub root_index: u64,
    /// Left siblings on the frontier, per level.
    pub filled: [[u8; 32]; DEPTH],
    /// `zeros[0] = 0`, `zeros[i+1] = P(zeros[i], zeros[i])`.
    pub zeros: [[u8; 32]; DEPTH + 1],
    /// Ring of the last `ROOTS` roots.
    pub roots: [[u8; 32]; ROOTS],
}

impl Tree {
    pub fn init(&mut self) -> Result<()> {
        self.zeros[0] = [0u8; 32];
        for i in 0..DEPTH {
            let z = self.zeros[i];
            self.zeros[i + 1] = h2(&z, &z)?;
        }
        self.roots[0] = self.zeros[DEPTH];
        self.root_index = 0;
        self.next_index = 0;
        Ok(())
    }

    /// True if `r` is one of the last `ROOTS` roots (never the all-zero value of an unused slot).
    pub fn knows_root(&self, r: &[u8; 32]) -> bool {
        if *r == [0u8; 32] {
            return false;
        }
        let newest = self.root_index as usize % ROOTS;
        (0..ROOTS).any(|k| self.roots[(newest + ROOTS - k) % ROOTS] == *r)
    }

    /// Appends `(a, b)` at the next even index (20 Poseidon(2) hashes); returns (index of `a`, new root).
    pub fn insert_pair(&mut self, a: &[u8; 32], b: &[u8; 32]) -> Result<(u64, [u8; 32])> {
        let index = self.next_index;
        require!(index + 2 <= 1u64 << DEPTH, VeiledError::TreeFull);
        let mut idx = index >> 1;
        let mut cur = h2(a, b)?;
        for level in 1..DEPTH {
            if idx & 1 == 0 {
                self.filled[level] = cur;
                cur = h2(&cur, &self.zeros[level])?;
            } else {
                cur = h2(&self.filled[level], &cur)?;
            }
            idx >>= 1;
        }
        self.root_index = (self.root_index + 1) % ROOTS as u64;
        self.roots[self.root_index as usize] = cur;
        self.next_index = index + 2;
        Ok((index, cur))
    }
}

/// One pm-AMM market the pool can trade, PDA `["mkt", market]`.
#[account]
#[derive(InitSpace)]
pub struct MarketRecord {
    pub market: Pubkey,
    pub market_id: u64,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    /// Pool outcome token accounts `["pos", market, [side]]`, owner = Authority (closed by pm-AMM at settlement).
    pub pool_yes: Pubkey,
    pub pool_no: Pubkey,
    /// Created by Veiled (`market.authority` = Authority PDA): its creator fees go to Treasury.
    pub curated: bool,
    /// New BUYs allowed. SELL / REDEEM / WITHDRAW are never blocked.
    pub listed: bool,
    /// The pool's whole position was claimed (`claim_winnings`); per-note REDEEM is internal accounting after this.
    pub settled: bool,
    /// 1 = YES, 2 = NO, 0 = not settled.
    pub winning_side: u8,
    pub bump: u8,
}

/// Per-wallet deposit window, PDA `["dep", wallet]`.
#[account]
#[derive(InitSpace)]
pub struct Depositor {
    pub window_start: i64,
    pub amount_in_window: u64,
    pub bump: u8,
}

/// Spent marker, PDA `["nf", nullifier]` with the canonical bump. Existence = spent.
#[account]
#[derive(InitSpace)]
pub struct Nullifier {}
