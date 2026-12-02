//! Accounts. `VenueConfig` (`["venue"]`), `Market` (`["market", id]`); the vault is an SPL token account at
//! `["vault"]` owned by the venue PDA (so it has no account type of its own).
//!
//! Every market total is a `u64` (micro-USDC or shares), matching the notes' amounts; the market maker math runs in
//! `u128` (`veiled-fpmm`) and each result is narrowed with a checked conversion.
use anchor_lang::prelude::*;

/// Global configuration, PDA `["venue"]`.
#[account]
#[derive(InitSpace)]
pub struct VenueConfig {
    pub version: u8,
    /// 1 devnet, 2 mainnet, 3 localnet: selects the config timelock. Immutable.
    pub cluster: u8,
    pub bump: u8,
    pub vault_bump: u8,
    // --- administration (two-step, as `veiled`'s Config) ---
    pub admin: Pubkey,
    /// Set by `propose_admin`, cleared by `accept_admin`. Default = none.
    pub pending_admin: Pubkey,
    /// May pause and unpause.
    pub guardian: Pubkey,
    /// The pubkey whose signature `execute` requires (V7). Set once in `initialize`, never changeable.
    pub caller_authority: Pubkey,
    /// USDC mint of the vault.
    pub usdc_mint: Pubkey,
    pub vault: Pubkey,
    /// The key that may close a market before its close time (NEAR's trading closer, e.g. the AI resolver).
    pub trading_closer: Pubkey,
    // --- fees (basis points; the three together are at most 1,000) ---
    pub protocol_fee_bps: u16,
    /// The creator share. It accrues to the market's LP pot, never to a public wallet (D-4).
    pub creator_fee_bps: u16,
    pub lp_fee_bps: u16,
    // --- limits ---
    pub min_trade: u64,
    pub min_liquidity: u64,
    /// A buy may spend at most this share of the market's reserves (F-05).
    pub max_buy_bps: u16,
    // --- pause bits (PAUSE_*): never blocks an exit (D-8) ---
    pub paused: u8,
    // --- resolution ---
    /// Seconds a vote window runs.
    pub vote_window: i64,
    /// Seconds the dispute window runs after the vote window.
    pub dispute_window: i64,
    /// Seconds a disputed market may sit before it is cancelled.
    pub disputed_timeout: i64,
    /// Bond a vote needs (micro-USDC).
    pub vote_bond: u64,
    /// Votes needed for a quorum.
    pub min_voters: u8,
    /// A dispute bond must be at least this multiple of the total bonded.
    pub dispute_bond_multiplier: u8,
    /// Committee votes needed.
    pub committee_quorum: u8,
    /// The resolver's share of a market's protocol fees (basis points).
    pub resolver_reward_bps: u16,
    /// Seconds that winners have to claim before LP withdrawals and creator fees.
    pub winner_claim_priority: i64,
    // --- timelocked change (as `veiled`'s admin.rs) ---
    /// `pending_eta == 0`: nothing pending.
    pub pending_eta: i64,
    pub pending: TimelockedUpdate,
    /// Reserved for future fields: new fields are carved from this space, so the account size never changes.
    /// Must stay zero until a future field is carved out of it.
    pub reserved: [u8; 128],
}

/// Settings that can block or tax exits, so they change only after the timelock. `None` = unchanged.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct TimelockedUpdate {
    pub protocol_fee_bps: Option<u16>,
    pub creator_fee_bps: Option<u16>,
    pub lp_fee_bps: Option<u16>,
    pub min_trade: Option<u64>,
    pub min_liquidity: Option<u64>,
    pub max_buy_bps: Option<u16>,
    pub vote_window: Option<i64>,
    pub dispute_window: Option<i64>,
    pub disputed_timeout: Option<i64>,
    pub vote_bond: Option<u64>,
    pub min_voters: Option<u8>,
    pub dispute_bond_multiplier: Option<u8>,
    pub committee_quorum: Option<u8>,
    pub resolver_reward_bps: Option<u16>,
    pub winner_claim_priority: Option<i64>,
}

impl VenueConfig {
    /// Total fee on a trade, basis points.
    pub fn total_fee_bps(&self) -> Result<u16> {
        self.protocol_fee_bps
            .checked_add(self.creator_fee_bps)
            .and_then(|v| v.checked_add(self.lp_fee_bps))
            .ok_or(error!(crate::errors::VenueError::Overflow))
    }

    pub fn is_paused(&self, bit: u8) -> bool {
        self.paused & bit != 0
    }
}

/// One FPMM market, PDA `["market", id]`.
#[account]
#[derive(InitSpace)]
pub struct Market {
    /// Market id: the low 63 bits of the 256-bit big-endian integer `metadata_hash`
    /// (`u64::from_be_bytes(metadata_hash[24..32]) & (2^63 - 1)`), matching the SDK with no second hash.
    pub id: u64,
    pub bump: u8,
    pub n: u8,
    /// STATUS_*; designed for the vote / dispute / committee stages (5–7) next.
    pub status: u8,
    /// 1-based winning outcome; 0 until resolved.
    pub winner: u8,
    /// FLAG_* bits.
    pub resolution_flags: u8,
    /// Market maker reserves, one per outcome (slots >= n are 0).
    pub reserves: [u64; 4],
    /// LP units outstanding.
    pub total_lp: u64,
    /// Net collateral behind each outcome's shares: what a cancelled market refunds (T-1).
    pub outcome_collateral: [u64; 4],
    /// Shares outstanding per outcome (redeem and refund pay from these).
    pub outcome_shares: [u64; 4],
    /// Collateral the traders put in, less what sells took out.
    pub trader_collateral: u64,
    /// Everything the market holds: reserves' worth of liquidity plus fees, less payouts.
    pub market_credits: u64,
    /// Protocol fees taken so far.
    pub protocol_fees: u64,
    /// Creator fees taken so far. They belong to the LP pot (D-4).
    pub creator_fees: u64,
    /// LP fees taken so far (they stay in the pool and are part of market_credits).
    pub lp_fees: u64,
    pub created_at: i64,
    /// When the winner was set (0 until then): the winner-claim priority window runs from it.
    pub resolved_at: i64,
    /// Trading ends.
    pub close_ts: i64,
    /// No vote may open after this.
    pub resolution_deadline: i64,
    /// The metadata body's hash; the body lives off chain (NEAR-PORT §2.3).
    pub metadata_hash: [u8; 32],
    /// Reserves at the first trade in the current slot (K-1: parlay odds cannot be moved within a slot).
    pub snap_reserves: [u64; 4],
    pub snap_slot: u64,
    pub trades: u64,
    // --- Stage 2 (votes, disputes, committee): the fields `advance` will write ---
    /// Vote deadline (opened by the first vote).
    pub voting_deadline: i64,
    pub dispute_deadline: i64,
    /// Bonds per outcome.
    pub bonds: [u64; 4],
    pub total_voters: u8,
    pub total_bonded: u64,
    /// The vote was counted.
    pub tally_finalized: bool,
    /// The outcome the vote counted.
    pub voted_outcome: u8,
    /// Sum of the trader refunds still owed (the collateral ledger's total, kept in step with it).
    pub refunds_owed: u64,
    /// Reserved for future fields: new fields are carved from this space, so the account size never changes.
    /// Must stay zero until a future field is carved out of it.
    pub reserved: [u8; 128],
}

const _: () = assert!(core::mem::size_of::<u64>() == 8);

impl Market {
    /// An all-zero market for `create` to fill (Anchor's `init` would need the payer to be a signer of the
    /// instruction; MKT_CREATE is created by the venue PDA itself).
    pub fn default_for_account() -> Market {
        Market {
            id: 0,
            bump: 0,
            n: 0,
            status: 0,
            winner: 0,
            resolution_flags: 0,
            reserves: [0; 4],
            total_lp: 0,
            outcome_collateral: [0; 4],
            outcome_shares: [0; 4],
            trader_collateral: 0,
            market_credits: 0,
            protocol_fees: 0,
            creator_fees: 0,
            lp_fees: 0,
            created_at: 0,
            resolved_at: 0,
            close_ts: 0,
            resolution_deadline: 0,
            metadata_hash: [0; 32],
            snap_reserves: [0; 4],
            snap_slot: 0,
            trades: 0,
            voting_deadline: 0,
            dispute_deadline: 0,
            bonds: [0; 4],
            total_voters: 0,
            total_bonded: 0,
            tally_finalized: false,
            voted_outcome: 0,
            refunds_owed: 0,
            reserved: [0; 128],
        }
    }

    pub fn is_active(&self) -> bool {
        self.status == crate::constants::STATUS_ACTIVE
    }

    pub fn is_resolved(&self) -> bool {
        self.status == crate::constants::STATUS_RESOLVED
    }

    pub fn is_cancelled(&self) -> bool {
        self.status == crate::constants::STATUS_CANCELLED
    }

    /// Spendable collateral: what the vault holds for this market and can be paid out.
    pub fn credits(&self) -> u128 {
        self.market_credits as u128
    }

    /// Reserves as the math crate's `u128` type.
    pub fn reserves_u128(&self) -> [u128; 4] {
        self.reserves.map(|v| v as u128)
    }

    /// Stores the math crate's reserves back, rejecting any that do not fit a `u64` (a pool that large cannot be
    /// paid out of a u64 note anyway).
    pub fn set_reserves(&mut self, r: [u128; 4]) -> Result<()> {
        for k in 0..4 {
            self.reserves[k] = u64::try_from(r[k]).map_err(|_| error!(crate::errors::VenueError::Overflow))?;
        }
        Ok(())
    }

    /// Records the reserves at the start of a new slot (K-1).
    pub fn snapshot(&mut self, slot: u64) {
        if slot != self.snap_slot {
            self.snap_reserves = self.reserves;
            self.snap_slot = slot;
        }
    }

    /// Sum of the outcome collateral ledger (what refunds owe).
    pub fn collateral_total(&self) -> u128 {
        self.outcome_collateral.iter().map(|&v| v as u128).sum()
    }

    /// Sum of outstanding shares per outcome.
    pub fn shares_total(&self) -> u128 {
        self.outcome_shares.iter().map(|&v| v as u128).sum()
    }

    /// The collateral backing the LPs on a resolved market: the market's credits less the winners' unredeemed
    /// shares (NEAR `markets.rs:1333`). The creator fee is the LP pot's (D-4), so it is not set aside; the
    /// protocol fee was never part of `market_credits` (it is held for the treasury and tracked separately).
    pub fn lp_pool_resolved(&self) -> Result<u128> {
        let w = (self.winner as usize)
            .checked_sub(1)
            .filter(|&k| k < self.n as usize)
            .ok_or(error!(crate::errors::VenueError::NotResolved))?;
        Ok(veiled_fpmm::lp_pool_resolved(self.credits(), self.outcome_shares[w] as u128, 0, true))
    }

    /// The collateral backing the LPs on a cancelled market: what is left after the traders' refunds.
    pub fn lp_pool_cancelled(&self) -> u128 {
        veiled_fpmm::lp_pool_cancelled(self.credits(), self.refunds_owed as u128)
    }
}
