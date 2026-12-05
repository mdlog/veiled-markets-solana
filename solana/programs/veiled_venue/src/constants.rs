//! Protocol constants: seeds, the fixed PDAs, note kinds and action codes (I-2), fee bounds and the timelock.
use anchor_lang::derive_program_address;
use anchor_lang::prelude::*;

/// Basis-point denominator.
pub const BPS: u64 = 10_000;
/// Protocol + creator + LP fee may not exceed 10 % of a trade (NEAR `MAX_TOTAL_FEE_BPS`, enforced here).
pub const MAX_TOTAL_FEE_BPS: u16 = 1_000;
/// Largest `max_buy_bps`.
pub const MAX_BUY_BPS_CEILING: u16 = 10_000;

/// Note kinds (I-2, NEAR-PORT §2.2). Kinds 1 and 2 belong to `veiled`; 3–6 are the venue's.
pub const KIND_USDC: u64 = 1;
pub const KIND_PMAMM_SHARES: u64 = 2;
pub const KIND_VENUE_LP: u64 = 3;
/// The kind-3 note's sub is its LP class: LP_ADD mints regular units, MKT_CREATE the creator's founder units, which
/// alone earn the creator fee (`Market.founder_lp`). LP_WITHDRAW's side names the class it spends.
pub const LP_REGULAR: u8 = 0;
pub const LP_FOUNDER: u8 = 1;
pub const KIND_TURBO: u64 = 4;
pub const KIND_PARLAY: u64 = 5;
pub const KIND_VENUE_SHARES: u64 = 6;
/// An evidence item's stake (design §3.4): `(7, item_id, 0)`, amount = the pot's stake.
pub const KIND_EVIDENCE: u64 = 7;
/// USDC is asset 1, sub 0.
pub const USDC_ASSET: u64 = 1;

/// Action codes (I-2, NEAR-PORT §2.2). 1–4 belong to `veiled`'s pm-AMM path.
pub const ACTION_MKT_BUY: u8 = 5;
pub const ACTION_MKT_SELL: u8 = 6;
pub const ACTION_MKT_REDEEM: u8 = 7;
pub const ACTION_MKT_REFUND: u8 = 8;
pub const ACTION_LP_ADD: u8 = 9;
pub const ACTION_LP_WITHDRAW: u8 = 10;
pub const ACTION_MKT_CREATE: u8 = 11;
/// The last venue action this program implements (Stage 1).
pub const ACTION_LAST: u8 = ACTION_MKT_CREATE;

/// Market status (NEAR's statuses, kept whole so the resolution brief can fill in 5–7).
pub const STATUS_ACTIVE: u8 = 1;
pub const STATUS_CLOSED: u8 = 2;
pub const STATUS_RESOLVED: u8 = 3;
pub const STATUS_CANCELLED: u8 = 4;
/// A bonded vote is running.
pub const STATUS_PENDING_RESOLUTION: u8 = 5;
/// The vote was counted; the dispute window is running.
pub const STATUS_PENDING_FINALIZATION: u8 = 6;
pub const STATUS_DISPUTED: u8 = 7;

/// `Market.resolution_flags` bits.
pub const FLAG_RESOLVED_BY_ADMIN: u8 = 1;
/// Trading was closed before `close_ts` (by the admin or the trading closer).
pub const FLAG_EARLY_CLOSE: u8 = 2;
/// The committee decided (`committee_outcome`, at `committee_at`); `advance` applies it.
pub const FLAG_COMMITTEE_FINALIZED: u8 = 4;
/// The admin withdrew this market from early close by the trading closer (`set_early_close(false)`). Zero, the
/// value every Stage 1 market reads, keeps Stage 1's rule: the trading closer may close it early.
pub const FLAG_EARLY_CLOSE_OFF: u8 = 8;
/// The vote was counted with a tie at the top: it went to the committee without a dispute (R-5).
pub const FLAG_VOTE_TIE: u8 = 16;

/// `Market.escalation_tier` once a dispute (or a tied vote) is with the committee (NEAR's tier 2).
pub const TIER_COMMITTEE: u8 = 2;

/// `Resolved.by` / `Market.resolved_by`: who set the winner.
pub const BY_ADMIN: u8 = 1;
/// The counted vote, undisputed through the dispute window.
pub const BY_VOTES: u8 = 2;
/// The committee, on an outcome other than the one the disputer proposed (or on a tied vote).
pub const BY_COMMITTEE: u8 = 3;
/// The committee, siding with the disputer's proposed outcome (the dispute won).
pub const BY_DISPUTE: u8 = 4;

/// `Cancelled.reason`.
pub const CANCEL_BY_ADMIN: u8 = 1;
/// Past the resolution deadline without a counted vote (NEAR's clock rule).
pub const CANCEL_DEADLINE: u8 = 2;
/// The committee did not decide within `disputed_timeout` of the escalation (T-2).
pub const CANCEL_COMMITTEE_TIMEOUT: u8 = 3;

/// `Escalated.reason`.
pub const ESCALATE_MANUAL: u8 = 1;
/// The dispute sat `disputed_timeout` without an escalation: it goes to the committee, not to a cancel (T-2).
pub const ESCALATE_TIMEOUT: u8 = 2;
/// The vote ended in a tie (R-5).
pub const ESCALATE_TIE: u8 = 3;

/// `BondClaimed.kind`.
pub const CLAIM_VOTE: u8 = 1;
pub const CLAIM_DISPUTE: u8 = 2;

/// A vote's (or an early close's) evidence: a link to the reasoning, with a hash (NEAR `MAX_EVIDENCE`).
pub const MAX_EVIDENCE: usize = 300;
/// Committee size bound (NEAR `MAX_COMMITTEE`).
pub const MAX_COMMITTEE: usize = 15;
/// K-2 vote bond floor, basis points of the market's collateral, for new deployments (1 %).
pub const DEFAULT_BOND_FLOOR_BPS: u16 = 100;
/// `VenueConfig.creation_fee` for new deployments (5 USDC): it funds the market's resolution (half pays its voters).
pub const DEFAULT_CREATION_FEE: u64 = 5_000_000;
/// Largest `creation_fee` (100 USDC). It changes without the timelock (it taxes only market creation, never an exit),
/// so the bound is what a creator can be surprised by.
pub const MAX_CREATION_FEE: u64 = 100_000_000;

/// Pause bits (`VenueConfig.paused`). Exits (REDEEM, REFUND, LP withdraw) have none: they are never pausable (D-8).
pub const PAUSE_TRADING: u8 = 1;
pub const PAUSE_CREATE: u8 = 2;
pub const PAUSE_LP_ADD: u8 = 4;
/// Turbo: stops `open_round` and TURBO_BET. TURBO_CLAIM, settle, cancel and close have no pause (D-8).
pub const PAUSE_TURBO: u8 = 8;
/// Parlays: stops PARLAY_BUY. PARLAY_CLAIM and `settle_ticket` have no pause (D-8).
pub const PAUSE_PARLAY: u8 = 16;
pub const PAUSE_ALL: u8 = PAUSE_TRADING | PAUSE_CREATE | PAUSE_LP_ADD | PAUSE_TURBO | PAUSE_PARLAY;

/// Cluster tags, as `veiled`'s (they select the config timelock).
pub const CLUSTER_DEVNET: u8 = 1;
pub const CLUSTER_MAINNET: u8 = 2;
pub const CLUSTER_LOCALNET: u8 = 3;

/// Delay between `propose_config` and `apply_config`.
pub const CONFIG_TIMELOCK_LOCALNET: i64 = 0;
pub const CONFIG_TIMELOCK_DEVNET: i64 = 600;
pub const CONFIG_TIMELOCK_MAINNET: i64 = 72 * 3_600;

pub fn config_timelock(cluster: u8) -> i64 {
    match cluster {
        CLUSTER_LOCALNET => CONFIG_TIMELOCK_LOCALNET,
        CLUSTER_DEVNET => CONFIG_TIMELOCK_DEVNET,
        _ => CONFIG_TIMELOCK_MAINNET,
    }
}

/// `extra` length of MKT_CREATE: `n u8 || close_ts i64 LE || resolution_deadline i64 LE || metadata_hash [32]`.
pub const CREATE_EXTRA_LEN: usize = 1 + 8 + 8 + 32;

pub const CONFIG_VERSION: u8 = 1;

pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/// Seeds (NEAR-PORT §2.3).
pub const CONFIG_SEED: &[u8] = b"venue";
pub const VAULT_SEED: &[u8] = b"vault";
pub const MARKET_SEED: &[u8] = b"market";
/// `["vote", market, voter]` (the SDK's `votePda`).
pub const VOTE_SEED: &[u8] = b"vote";
/// `["cvote", market, member]` (the SDK's `committeeVotePda`).
pub const CVOTE_SEED: &[u8] = b"cvote";
/// `["committee"]` (the SDK's `committeePda`).
pub const COMMITTEE_SEED: &[u8] = b"committee";

const PROGRAM_BYTES: [u8; 32] = crate::ID.to_bytes();
const CONFIG_PDA: ([u8; 32], u8) = derive_program_address(&[CONFIG_SEED], &PROGRAM_BYTES);
const VAULT_PDA: ([u8; 32], u8) = derive_program_address(&[VAULT_SEED], &PROGRAM_BYTES);

/// The venue's own PDA: owns the vault and signs every transfer out of it.
pub const VENUE_ADDRESS: Pubkey = Pubkey::new_from_array(CONFIG_PDA.0);
pub const VAULT_ADDRESS: Pubkey = Pubkey::new_from_array(VAULT_PDA.0);
pub const CONFIG_BUMP: u8 = CONFIG_PDA.1;
pub const VAULT_BUMP: u8 = VAULT_PDA.1;
/// Signer seeds of the venue PDA.
pub const VENUE_SIGNER: &[&[u8]] = &[CONFIG_SEED, &[CONFIG_BUMP]];

/// `veiled`, the privacy pool. Its Treasury USDC account (`["treasury"]` of `veiled`) is the only place the venue's
/// protocol fees may go (F-01, NEAR-PORT N-10): no admin can route them to a wallet of their choosing.
pub const VEILED_PROGRAM_ID: Pubkey = pubkey!("DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i");
const VEILED_BYTES: [u8; 32] = VEILED_PROGRAM_ID.to_bytes();
const TREASURY_PDA: ([u8; 32], u8) = derive_program_address(&[b"treasury"], &VEILED_BYTES);
/// `veiled`'s Treasury USDC token account.
pub const TREASURY_USDC: Pubkey = Pubkey::new_from_array(TREASURY_PDA.0);

/// The address of market `id` (`["market", id u64 LE]`).
pub fn market_address(id: u64) -> Pubkey {
    Pubkey::find_program_address(&[MARKET_SEED, &id.to_le_bytes()], &crate::ID).0
}

/// A market's id from its metadata hash: the low 63 bits of the 256-bit big-endian integer `metadata_hash`,
/// i.e. `u64::from_be_bytes(metadata_hash[24..32]) & (2^63 - 1)` — the SDK rule, with no second hash.
pub fn derive_market_id(metadata_hash: &[u8; 32]) -> u64 {
    u64::from_be_bytes(metadata_hash[24..32].try_into().unwrap_or([0; 8])) & ((1u64 << 63) - 1)
}

// ------------------------------------------------------------------ evidence pots (src/evidence, design §4.2)

/// Private actions (design §4.1): USDC → a kind-7 evidence note `(7, item_id, 0)` of the pot's stake, and back.
pub const ACTION_EVIDENCE_COMMIT: u8 = 16;
pub const ACTION_EVIDENCE_CLAIM: u8 = 17;
/// Seeds: `["evidence_pot", market_id u64 LE]` and `["evidence_item", item_id u64 LE]`.
pub const EVIDENCE_POT_SEED: &[u8] = b"evidence_pot";
pub const EVIDENCE_ITEM_SEED: &[u8] = b"evidence_item";
/// Domain of the item id: `sha256("veiled-evidence" ‖ market_id u64 LE ‖ nf1)`, low 63 bits of bytes 24..32.
pub const EVIDENCE_ITEM_DOMAIN: &[u8] = b"veiled-evidence";
/// Scores and deltas are `i64` scaled by this (1e8 = a score of 1).
pub const SCORE_ONE: i64 = 100_000_000;
/// A forecast's first `n` slots (basis points) sum to this.
pub const FORECAST_TOTAL: u16 = 10_000;
/// Verdicts. Any verdict but NEW leaves the forecast where the judge's refresh put it (`p_after == p_refresh`).
pub const VERDICT_NEW: u8 = 1;
pub const VERDICT_DUPLICATE: u8 = 2;
pub const VERDICT_UNVERIFIABLE: u8 = 3;
pub const VERDICT_IRRELEVANT: u8 = 4;
/// An item judged NEW may take an advance before its market is final (design §3.5): this share of its stake (10 %),
/// never more than it is paid in its worst outcome, so the final claim (the payout less the advance) is never negative.
pub const EVIDENCE_ADVANCE_BPS: u64 = 1_000;
/// `sweep_evidence_pot`: a closed pot whose items have not all claimed may be swept this long after its market
/// became final (30 days); the unclaimed items' claims are then refused.
pub const EVIDENCE_SWEEP_DELAY: i64 = 30 * 86_400;

/// MKT_CREATE bounds on `close_ts`, relative to the creation time (seconds).
pub const CREATE_CLOSE_MIN_DELAY: i64 = 3_600;
/// MKT_CREATE bound: `close_ts` may be at most this far ahead (366 days).
pub const CREATE_CLOSE_MAX_DELAY: i64 = 366 * 86_400;
/// MKT_CREATE bound: `resolution_deadline - close_ts` may be at most this long (90 days). Its minimum is
/// `2 * vote_window + dispute_window` of the live config.
pub const CREATE_RESOLUTION_MAX_DELAY: i64 = 90 * 86_400;
