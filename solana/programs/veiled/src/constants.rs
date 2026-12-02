//! Protocol constants and the program's fixed PDAs (derived at compile time from `crate::ID`).
use anchor_lang::derive_program_address;
use anchor_lang::prelude::*;

/// Merkle tree depth (ARCHITECTURE §2).
pub const DEPTH: usize = 20;
/// Number of recent roots a proof may reference (ARCHITECTURE §2).
pub const ROOTS: usize = 128;
/// Largest encrypted memo per leaf (ARCHITECTURE §3).
pub const MAX_MEMO: usize = 96;

/// Note kinds and assets (ARCHITECTURE §3).
pub const KIND_BALANCE: u64 = 1;
pub const KIND_SHARES: u64 = 2;
pub const USDC_ASSET: u64 = 1;
pub const YES: u8 = 1;
pub const NO: u8 = 2;

/// `transact` actions (ARCHITECTURE §5.3).
pub const ACTION_BUY: u8 = 1;
pub const ACTION_SELL: u8 = 2;
pub const ACTION_REDEEM: u8 = 3;
pub const ACTION_WITHDRAW: u8 = 4;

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
/// `"veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8`.
pub const SCREEN_MSG_LEN: usize = 16 + 32 + 8 + 1;
/// Upper bound for `Config.attestation_max_ttl` (seconds).
pub const MAX_ATTESTATION_TTL: i64 = 86_400;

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
const TREE_PDA: ([u8; 32], u8) = derive_program_address(&[TREE_SEED], &PROGRAM_BYTES);
const AUTHORITY_PDA: ([u8; 32], u8) = derive_program_address(&[AUTHORITY_SEED], &PROGRAM_BYTES);
const POOL_USDC_PDA: ([u8; 32], u8) = derive_program_address(&[POOL_USDC_SEED], &PROGRAM_BYTES);
const TREASURY_PDA: ([u8; 32], u8) = derive_program_address(&[TREASURY_SEED], &PROGRAM_BYTES);

pub const CONFIG_ADDRESS: Pubkey = Pubkey::new_from_array(CONFIG_PDA.0);
pub const TREE_ADDRESS: Pubkey = Pubkey::new_from_array(TREE_PDA.0);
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
