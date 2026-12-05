//! Protocol constants and the program's fixed PDAs (derived at compile time from `crate::ID`).
use anchor_lang::derive_program_address;
use anchor_lang::prelude::*;

/// Merkle tree depth (ARCHITECTURE §2).
pub const DEPTH: usize = 20;
/// Number of recent roots of each tree a proof may reference (ARCHITECTURE §2, §12 F-03).
pub const ROOTS: usize = 2048;
#[constant]
pub const ROOT_HISTORY: u32 = ROOTS as u32;
/// Leaves per tree.
pub const TREE_CAPACITY: u64 = 1 << DEPTH;
/// `advance_tree` is allowed once the active tree has at most this many free leaves (§12 F-02). Leaves are inserted
/// in pairs and the capacity is even, so a pair insert never fails part-way; the margin is sized so that a keeper
/// rolls over long before the tree fills: the tree's write lock limits it to ~545 leaves per block (12M CU per writable
/// account per block / ~44k CU per insert, two leaves each), so 2^17 leaves take at least ~240 slots to consume. If
/// the tree does fill, every insert fails with `TreeFull` until anyone calls `advance_tree`; proofs stay valid
/// (they reference their input tree), so exits are delayed by one transaction, never blocked.
#[constant]
pub const ROLLOVER_MARGIN: u64 = 1 << 17;
/// Size of a Tree account: 8-byte discriminator + `Tree` (zero-copy).
pub const TREE_ACCOUNT_SIZE: usize = 8 + 8 + 8 + 4 + 4 + 32 * DEPTH + 32 * (DEPTH + 1) + 32 * ROOTS;
#[constant]
pub const TREE_ACCOUNT_BYTES: u32 = TREE_ACCOUNT_SIZE as u32;
/// A Tree account grows by at most this many bytes per `advance_tree` instruction (the runtime's per-instruction
/// account growth limit, MAX_PERMITTED_DATA_INCREASE), so a tree takes ceil(TREE_ACCOUNT_SIZE / TREE_GROWTH_STEP) = 7 instructions.
pub const TREE_GROWTH_STEP: usize = 10_240;
#[constant]
pub const TREE_GROWTH_BYTES: u32 = TREE_GROWTH_STEP as u32;
/// Largest encrypted memo per leaf (ARCHITECTURE §3).
pub const MAX_MEMO: usize = 96;

/// Note kinds and assets (ARCHITECTURE §3; venue kinds NEAR-PORT §2.2).
pub const KIND_BALANCE: u64 = 1;
pub const KIND_SHARES: u64 = 2;
pub const KIND_VENUE_LP: u64 = 3;
/// The LP note's sub is its class: LP_ADD mints regular units (0), MKT_CREATE the creator's founder units (1), which
/// alone earn the venue's creator fee. LP_WITHDRAW's side names the class it spends.
pub const LP_REGULAR: u8 = 0;
pub const LP_FOUNDER: u8 = 1;
pub const KIND_TURBO: u64 = 4;
pub const KIND_PARLAY: u64 = 5;
pub const KIND_VENUE_SHARES: u64 = 6;
/// An evidence item's stake: `(7, item_id, 0)` (docs/solana/EVIDENCE-DESIGN.md §3.4).
pub const KIND_EVIDENCE: u64 = 7;
pub const USDC_ASSET: u64 = 1;
pub const YES: u8 = 1;
pub const NO: u8 = 2;

/// `transact` actions (ARCHITECTURE §5.3; venue actions NEAR-PORT §2.2).
pub const ACTION_BUY: u8 = 1;
pub const ACTION_SELL: u8 = 2;
pub const ACTION_REDEEM: u8 = 3;
pub const ACTION_WITHDRAW: u8 = 4;
pub const ACTION_MKT_BUY: u8 = 5;
pub const ACTION_MKT_SELL: u8 = 6;
pub const ACTION_MKT_REDEEM: u8 = 7;
pub const ACTION_MKT_REFUND: u8 = 8;
pub const ACTION_LP_ADD: u8 = 9;
pub const ACTION_LP_WITHDRAW: u8 = 10;
pub const ACTION_MKT_CREATE: u8 = 11;
/// Turbo: USDC → a kind-4 stake note `(4, round asset_id, side)`, and back (NEAR-PORT §2.2).
pub const ACTION_TURBO_BET: u8 = 12;
pub const ACTION_TURBO_CLAIM: u8 = 13;
/// Turbo sides (the `sub` of a kind-4 note).
pub const TURBO_UP: u8 = 1;
pub const TURBO_DOWN: u8 = 2;
/// Parlays: USDC → a kind-5 ticket note `(5, ticket asset_id, 0)` whose amount is the potential payout, and back
/// (NEAR-PORT §2.2). PARLAY_BUY's `side` is the leg count and `recipient` byte i the outcome of leg i.
pub const ACTION_PARLAY_BUY: u8 = 14;
pub const ACTION_PARLAY_CLAIM: u8 = 15;
/// Legs per parlay ticket.
pub const PARLAY_MIN_LEGS: usize = 2;
pub const PARLAY_MAX_LEGS: usize = 4;
/// Evidence pots: USDC → a kind-7 note `(7, item_id, 0)` of the pot's stake, and back (EVIDENCE-DESIGN §4.1).
/// EVIDENCE_COMMIT's `recipient` is the content hash; the item id is derived from the market id and `nf1`.
pub const ACTION_EVIDENCE_COMMIT: u8 = 16;
pub const ACTION_EVIDENCE_CLAIM: u8 = 17;

/// The venue program (V5: the CPI target is this constant, never an account).
pub const VENUE_PROGRAM_ID: Pubkey = pubkey!("8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos");

/// True for the private actions `veiled_venue` executes (markets 5–11, turbo 12–13, parlays 14–15, evidence
/// 16–17).
pub fn is_venue_action(action: u8) -> bool {
    (ACTION_MKT_BUY..=ACTION_EVIDENCE_CLAIM).contains(&action)
}

/// True for a venue action that spends USDC from the pool (V4).
pub fn venue_spends_usdc(action: u8) -> bool {
    matches!(
        action,
        ACTION_MKT_BUY | ACTION_LP_ADD | ACTION_MKT_CREATE | ACTION_TURBO_BET | ACTION_PARLAY_BUY | ACTION_EVIDENCE_COMMIT
    )
}

/// Cluster tags bound into extDataHash and screening attestations (ARCHITECTURE §6, §7).
pub const CLUSTER_DEVNET: u8 = 1;
pub const CLUSTER_MAINNET: u8 = 2;
pub const CLUSTER_LOCALNET: u8 = 3;

/// extDataHash v2 encoding (ARCHITECTURE §6).
pub const EXT_DOMAIN: &[u8] = b"veiled-v2";
pub const EXT_VERSION: u8 = 2;
/// Config layout / protocol version.
pub const CONFIG_VERSION: u8 = 2;

/// Screening attestation message prefix (ARCHITECTURE §7 A1).
pub const SCREEN_DOMAIN: &[u8; 16] = b"veiled-screen-v1";
/// `"veiled-screen-v1" || program_id(32) || subject(32) || expires_at i64 LE || cluster u8` (§12 I-01).
pub const SCREEN_MSG_LEN: usize = 16 + 32 + 32 + 8 + 1;
/// Bounds for `Config.attestation_max_ttl` (seconds; §12 F-04).
#[constant]
pub const MIN_ATTESTATION_TTL: i64 = 300;
#[constant]
pub const MAX_ATTESTATION_TTL: i64 = 86_400;

/// Hard ceiling for `Config.max_fee` (1 USDC; §12 F-01). The fee is always paid to Treasury USDC.
#[constant]
pub const MAX_FEE_CEILING: u64 = 1_000_000;
/// A proof can be submitted until at most this many seconds after now (`valid_until ≤ now + MAX_VALID_FOR`; I-07).
#[constant]
pub const MAX_VALID_FOR: i64 = 3_600;
/// Basis-point denominator for `Config.max_buy_bps`.
pub const BPS: u64 = 10_000;

/// Delay between `propose_config` and `apply_config` for exit-affecting settings (§12 F-04), by cluster.
#[constant]
pub const CONFIG_TIMELOCK_LOCALNET: i64 = 0;
#[constant]
pub const CONFIG_TIMELOCK_DEVNET: i64 = 600;
#[constant]
pub const CONFIG_TIMELOCK_MAINNET: i64 = 72 * 3_600;

pub fn config_timelock(cluster: u8) -> i64 {
    match cluster {
        CLUSTER_LOCALNET => CONFIG_TIMELOCK_LOCALNET,
        CLUSTER_DEVNET => CONFIG_TIMELOCK_DEVNET,
        _ => CONFIG_TIMELOCK_MAINNET,
    }
}

/// Length of the per-wallet deposit window (ARCHITECTURE §7 A2).
pub const WINDOW_SECS: i64 = 86_400;

pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const INSTRUCTIONS_SYSVAR_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");
pub const RENT_SYSVAR_ID: Pubkey = pubkey!("SysvarRent111111111111111111111111111111111");
pub const METADATA_PROGRAM_ID: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
pub const ATA_PROGRAM_ID: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/// pm-AMM's protocol DAO: owner of the token account that receives the DAO half of every swap fee.
pub const PMAMM_DAO: Pubkey = pubkey!("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");

/// Seeds (ARCHITECTURE §5.1).
pub const CONFIG_SEED: &[u8] = b"config";
/// Trees: `["tree", id u32 LE]`.
pub const TREE_SEED: &[u8] = b"tree";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const POOL_USDC_SEED: &[u8] = b"usdc";
pub const TREASURY_SEED: &[u8] = b"treasury";
pub const MARKET_RECORD_SEED: &[u8] = b"mkt";
pub const POSITION_SEED: &[u8] = b"pos";
pub const NULLIFIER_SEED: &[u8] = b"nf";
pub const DEPOSITOR_SEED: &[u8] = b"dep";

const PROGRAM_BYTES: [u8; 32] = crate::ID.to_bytes();
const CONFIG_PDA: ([u8; 32], u8) = derive_program_address(&[CONFIG_SEED], &PROGRAM_BYTES);
const AUTHORITY_PDA: ([u8; 32], u8) = derive_program_address(&[AUTHORITY_SEED], &PROGRAM_BYTES);
const POOL_USDC_PDA: ([u8; 32], u8) = derive_program_address(&[POOL_USDC_SEED], &PROGRAM_BYTES);
const TREASURY_PDA: ([u8; 32], u8) = derive_program_address(&[TREASURY_SEED], &PROGRAM_BYTES);

pub const CONFIG_ADDRESS: Pubkey = Pubkey::new_from_array(CONFIG_PDA.0);
pub const AUTHORITY_ADDRESS: Pubkey = Pubkey::new_from_array(AUTHORITY_PDA.0);
pub const POOL_USDC_ADDRESS: Pubkey = Pubkey::new_from_array(POOL_USDC_PDA.0);
pub const TREASURY_ADDRESS: Pubkey = Pubkey::new_from_array(TREASURY_PDA.0);
pub const CONFIG_BUMP: u8 = CONFIG_PDA.1;
pub const AUTHORITY_BUMP: u8 = AUTHORITY_PDA.1;
pub const POOL_USDC_BUMP: u8 = POOL_USDC_PDA.1;
pub const TREASURY_BUMP: u8 = TREASURY_PDA.1;

/// Signer seeds of the Authority PDA, which owns every pool token account and signs every pm-AMM CPI.
pub const AUTHORITY_SIGNER: &[&[u8]] = &[AUTHORITY_SEED, &[AUTHORITY_BUMP]];

/// BN254 scalar field modulus r, big-endian (ARCHITECTURE §2).
pub const FIELD_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d, 0x28, 0x33, 0xe8,
    0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];
