//! Accounts. `VenueConfig` (`["venue"]`), `Market` (`["market", id]`), and for resolution `Vote`
//! (`["vote", market, voter]`), `CommitteeVote` (`["cvote", market, member]`) and `Committee` (`["committee"]`); the
//! vault is an SPL token account at `["vault"]` owned by the venue PDA (so it has no account type of its own).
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
    /// The creator share. It accrues to the market's founder LP (the creator's own LP note), never to a public
    /// wallet (D-4); on a market created before `Market.founder_lp`, to the whole LP pot.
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
    // --- resolution stage: carved from `reserved` (5 bytes: `pending.bond_floor_bps` and this) ---
    /// K-2: a vote's bond is at least this share of the market's collateral (`market_credits`), basis points.
    /// 0 on a Stage 1 account until a timelocked update sets it; `initialize` writes `DEFAULT_BOND_FLOOR_BPS`.
    pub bond_floor_bps: u16,
    // --- economics stage: carved from `reserved` (8 bytes); 0 on an older account until `set_creation_fee` ---
    /// Taken from every MKT_CREATE on top of the liquidity, into the new market's protocol fee pot: half of it (the
    /// `resolver_reward_bps` share) pays the voters who resolve the market, the rest goes to Treasury (micro-USDC).
    pub creation_fee: u64,
    /// Reserved for future fields: new fields are carved from this space, so the account size never changes.
    /// Must stay zero until a future field is carved out of it.
    pub reserved: [u8; 115],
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
    /// Refused by `propose_config` since the resolution stage: the quorum changes only together with its committee
    /// (`set_committee`), which checks it against the member count. Kept so the layout and the ABI stay put.
    pub committee_quorum: Option<u8>,
    pub resolver_reward_bps: Option<u16>,
    pub winner_claim_priority: Option<i64>,
    /// Resolution stage. Last, so a Stage 1 account (15 options, then zero `reserved` bytes) reads it as `None`;
    /// its 3 bytes of space come out of `VenueConfig.reserved`.
    pub bond_floor_bps: Option<u16>,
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
    /// Creator fees taken so far. They stay in `market_credits` and belong to the founder LP units (`founder_lp`;
    /// D-4), or to the whole LP pot on a market created before that field.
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
    // --- resolution stage: carved from `reserved` (93 of its 128 bytes); all zero on a Stage 1 account ---
    /// The disputer (default: no dispute).
    pub disputer: Pubkey,
    /// The dispute bond (micro-USDC, in the vault).
    pub dispute_bond: u64,
    pub disputed_at: i64,
    /// The outcome the disputer proposed.
    pub dispute_outcome: u8,
    /// The disputer's bond was claimed (or slashed).
    pub dispute_claimed: bool,
    /// 0, or `TIER_COMMITTEE` once the dispute (or a tied vote) is with the committee.
    pub escalation_tier: u8,
    /// When the committee's clock started: it must decide by `escalated_at + disputed_timeout` (T-2).
    pub escalated_at: i64,
    /// The committee's decision (valid with `FLAG_COMMITTEE_FINALIZED`).
    pub committee_outcome: u8,
    /// When the committee decided.
    pub committee_at: i64,
    /// `BY_*`: who set the winner (0 until resolved).
    pub resolved_by: u8,
    /// Bonds this market holds in the vault: the votes' and the dispute's, less what claims paid out. After a
    /// resolution it also holds the losing bonds until the winners claim their share (K-2).
    pub bond_pool: u64,
    /// The resolver reward still owed: set aside from `protocol_fees` at resolution and paid out pro rata by stake
    /// with the winning bonds' claims (`advance::voter_reward`; N-23: pulled, not pushed). It is part of the vault's
    /// books, never of `withdraw_fees`.
    pub resolver_reward: u64,
    /// Winning stake (bonds on the winning side) already claimed: when it reaches the whole winning stake, the
    /// rounding dust left in `bond_pool` goes to the fee pot.
    pub win_claimed: u64,
    // --- parlay stage: carved from `reserved` (3 of its 35 bytes); zero on an older account (not a leg) ---
    /// The admin approved this market as a parlay leg (`set_parlay_leg`, NEAR `set_parlay_leg`). Open tickets are
    /// not affected when it is withdrawn.
    pub parlay_leg: bool,
    /// The share (basis points) of this market's depth that one ticket may pay (K-1); 0 = the default in
    /// `ParlayGlobals.default_leg_cap_bps`.
    pub parlay_leg_cap_bps: u16,
    // --- economics stage: carved from `reserved` (24 of its 32 bytes); zero on an older account ---
    /// Founder LP units outstanding: the LP minted to the creator by MKT_CREATE (kind-3 note, sub 1). The creator fee
    /// pot belongs to these units alone. 0 on a market created before this field (its creator fees stay in the
    /// shared LP pot, as before).
    pub founder_lp: u64,
    /// Creator fees already paid out to founder LP withdrawals.
    pub creator_paid: u64,
    /// Σ payout of the parlay tickets that use this market as a leg and are still ACTIVE (booked at PARLAY_BUY,
    /// released when `settle_ticket` settles the ticket): the aggregate leg cap's running total.
    pub parlay_exposure: u64,
    // --- launch stage: carved from the last 8 reserved bytes; `[0, 0]` on every market that did not come from a
    // launch (MKT_CREATE and every older account) ---
    /// Founder LP units per pledged micro-USDC of each side (Yes, No), × `launch::LP_RATE_ONE`: set by
    /// `graduate_launch`, read by a launch note's exit, so the exit needs only this account. Nothing is reserved
    /// after it: a later field needs a side account.
    pub launch_lp_rate: [u32; 2],
}

const _: () = assert!(core::mem::size_of::<u64>() == 8);

/// Account sizes are fixed: fields are carved from `reserved`, never appended (the program may be deployed).
pub const VENUE_CONFIG_ACCOUNT_LEN: usize = 526;
pub const MARKET_ACCOUNT_LEN: usize = 472;
const _: () = assert!(8 + <VenueConfig as anchor_lang::Space>::INIT_SPACE == VENUE_CONFIG_ACCOUNT_LEN);
const _: () = assert!(8 + <Market as anchor_lang::Space>::INIT_SPACE == MARKET_ACCOUNT_LEN);

/// A bonded vote, PDA `["vote", market, voter]` (N-19). One per voter per market; the voter pays its rent and gets
/// it back when the claim closes it.
#[account]
#[derive(InitSpace)]
pub struct Vote {
    pub version: u8,
    pub bump: u8,
    pub market: Pubkey,
    pub voter: Pubkey,
    /// 1-based outcome.
    pub outcome: u8,
    /// The first bond on this outcome (NEAR's first voter). Kept for the layout and the record: since the economics
    /// stage every winning bond shares the resolver reward pro rata, so it no longer decides who is paid.
    pub first: bool,
    /// Micro-USDC bonded.
    pub bond: u64,
    /// The resolver reward credited to this vote (its pro-rata share, at claim time; N-23).
    pub reward: u64,
    pub voted_at: i64,
    /// A link to the reasoning behind the vote (e.g. the AI resolver's signed receipt), ≤ 300 bytes.
    #[max_len(300)]
    pub evidence: String,
}

/// A committee member's vote, PDA `["cvote", market, member]` (N-21). `finalize_committee_vote` recounts these,
/// so a member replaced by `set_committee` stops counting (NEAR).
#[account]
#[derive(InitSpace)]
pub struct CommitteeVote {
    pub version: u8,
    pub bump: u8,
    pub market: Pubkey,
    pub member: Pubkey,
    pub outcome: u8,
    pub voted_at: i64,
}

/// The resolution committee, PDA `["committee"]`: 1..=15 distinct members and a quorum above half of them, so two
/// outcomes can never both reach it (NEAR `check_committee`).
#[account]
#[derive(InitSpace)]
pub struct Committee {
    pub version: u8,
    pub bump: u8,
    pub quorum: u8,
    #[max_len(15)]
    pub members: Vec<Pubkey>,
    pub updated_at: i64,
    pub reserved: [u8; 32],
}

impl Committee {
    pub fn contains(&self, key: &Pubkey) -> bool {
        self.members.iter().any(|m| m == key)
    }
}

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
            disputer: Pubkey::default(),
            dispute_bond: 0,
            disputed_at: 0,
            dispute_outcome: 0,
            dispute_claimed: false,
            escalation_tier: 0,
            escalated_at: 0,
            committee_outcome: 0,
            committee_at: 0,
            resolved_by: 0,
            bond_pool: 0,
            resolver_reward: 0,
            win_claimed: 0,
            parlay_leg: false,
            parlay_leg_cap_bps: 0,
            founder_lp: 0,
            creator_paid: 0,
            parlay_exposure: 0,
            launch_lp_rate: [0; 2],
        }
    }

    /// Came from a launch: a TURBO_CLAIM against it is a launch note's exit.
    pub fn is_launched(&self) -> bool {
        self.launch_lp_rate != [0, 0]
    }

    pub fn has_dispute(&self) -> bool {
        self.disputer != Pubkey::default()
    }

    /// Final: resolved or cancelled. Only then are bonds claimable and shares redeemable or refundable.
    pub fn is_final(&self) -> bool {
        self.is_resolved() || self.is_cancelled()
    }

    /// Trading has ended: closed, or still ACTIVE but past the close time (nobody wrote CLOSED yet).
    pub fn trading_over(&self, now: i64) -> bool {
        self.status != crate::constants::STATUS_ACTIVE || now >= self.close_ts
    }

    /// Everything the bonds put at stake: the votes' total and the dispute bond.
    pub fn total_stake(&self) -> Result<u64> {
        self.total_bonded.checked_add(self.dispute_bond).ok_or(error!(crate::errors::VenueError::Overflow))
    }

    /// The stake on outcome `w`'s side: its voters' bonds, plus the dispute bond if the disputer proposed `w`.
    pub fn stake_on(&self, w: u8) -> Result<u64> {
        let k = (w as usize).checked_sub(1).filter(|&k| k < 4).ok_or(error!(crate::errors::VenueError::BadOutcome))?;
        let dispute = if self.has_dispute() && self.dispute_outcome == w { self.dispute_bond } else { 0 };
        self.bonds[k].checked_add(dispute).ok_or(error!(crate::errors::VenueError::Overflow))
    }

    /// On a resolved market: (the winning stake W, the losing stake L that W shares pro rata).
    pub fn win_lose(&self) -> Result<(u64, u64)> {
        let win = self.stake_on(self.winner)?;
        let lose = self.total_stake()?.checked_sub(win).ok_or(error!(crate::errors::VenueError::Overflow))?;
        Ok((win, lose))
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
    /// shares (NEAR `markets.rs:1333`). The creator fee stays in it (D-4): `market_ops::lp_withdraw_split` gives
    /// the unpaid part to the founder LP; the protocol fee was never part of `market_credits` (it is held for the
    /// treasury and tracked separately).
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
