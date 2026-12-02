//! Poseidon note scheme (ARCHITECTURE §3), extDataHash v2 (§6) and Groth16 verification (§4, §5).
use anchor_lang::prelude::*;
use groth16_solana::decompression::{decompress_g1, decompress_g2};
use groth16_solana::groth16::Groth16Verifier;
use solana_bn254::compression::prelude::{alt_bn128_g1_compress_be, alt_bn128_g2_compress_be};
use solana_poseidon::{hashv as poseidon, Endianness, Parameters};

use crate::constants::{EXT_DOMAIN, EXT_VERSION, FIELD_MODULUS_BE};
use crate::errors::VeiledError;
use crate::vk;

/// Number of public signals of spend_v2 (§4).
pub const N_PUBLIC: usize = 12;

/// `x` as a 32-byte big-endian field element.
pub fn fe(x: u64) -> [u8; 32] {
    let mut o = [0u8; 32];
    o[24..].copy_from_slice(&x.to_be_bytes());
    o
}

/// True if the 32-byte big-endian value is < r (a canonical field element).
pub fn is_field(x: &[u8; 32]) -> bool {
    // Lexicographic comparison of equal-length big-endian byte strings is numeric comparison.
    x.as_slice() < FIELD_MODULUS_BE.as_slice()
}

pub fn h2(a: &[u8; 32], b: &[u8; 32]) -> Result<[u8; 32]> {
    poseidon(Parameters::Bn254X5, Endianness::BigEndian, &[a, b])
        .map(|x| x.to_bytes())
        .map_err(|_| error!(VeiledError::Hash))
}

/// `P(kind, asset, sub, amount, ownerBlind)`.
pub fn commitment(kind: u64, asset: u64, sub: u64, amount: u64, owner_blind: &[u8; 32]) -> Result<[u8; 32]> {
    poseidon(Parameters::Bn254X5, Endianness::BigEndian, &[&fe(kind), &fe(asset), &fe(sub), &fe(amount), owner_blind])
        .map(|x| x.to_bytes())
        .map_err(|_| error!(VeiledError::Hash))
}

/// `origin = P(hi128(pubkey), lo128(pubkey))`, both halves big-endian (§3).
pub fn origin(pubkey: &Pubkey) -> Result<[u8; 32]> {
    let k = pubkey.to_bytes();
    let mut hi = [0u8; 32];
    hi[16..].copy_from_slice(&k[..16]);
    let mut lo = [0u8; 32];
    lo[16..].copy_from_slice(&k[16..]);
    h2(&hi, &lo)
}

/// Fields of the extDataHash v2 preimage (§6).
pub struct Ext<'a> {
    pub cluster: u8,
    pub action: u8,
    pub side: u8,
    /// Zero for WITHDRAW.
    pub market: &'a Pubkey,
    pub min_output: u64,
    pub fee: u64,
    pub fee_recipient: &'a Pubkey,
    /// Zero unless WITHDRAW.
    pub recipient: &'a Pubkey,
    pub valid_until: i64,
    pub new_memo: &'a [u8],
    pub change_memo: &'a [u8],
}

/// `sha256("veiled-v2" || program_id || cluster || version(2) || action || side || market || min_output LE ||
/// fee LE || fee_recipient || recipient || valid_until LE || u16 LE len || new_memo || u16 LE len || change_memo)`
/// with the top 3 bits of byte 0 cleared, so it is < r.
pub fn ext_data_hash(e: &Ext) -> [u8; 32] {
    let head = [e.cluster, EXT_VERSION, e.action, e.side];
    let min_out = e.min_output.to_le_bytes();
    let fee = e.fee.to_le_bytes();
    let valid = e.valid_until.to_le_bytes();
    let nm = (e.new_memo.len() as u16).to_le_bytes();
    let cm = (e.change_memo.len() as u16).to_le_bytes();
    let mut h = solana_sha256_hasher::hashv(&[
        EXT_DOMAIN,
        crate::ID.as_ref(),
        &head,
        e.market.as_ref(),
        &min_out,
        &fee,
        e.fee_recipient.as_ref(),
        e.recipient.as_ref(),
        &valid,
        &nm,
        e.new_memo,
        &cm,
        e.change_memo,
    ])
    .to_bytes();
    h[0] &= 0x1f;
    h
}

/// Groth16 verification of spend_v2 with the linked verifying key. Inputs must already be canonical (< r).
/// Size of a compressed proof: A (negated) 32 || B 64 || C 32 (ARCHITECTURE §5).
pub const PROOF_BYTES: usize = 128;

/// Decompresses a compressed G1 point (big-endian x, flags in the top two bits of byte 0) and requires the encoding to
/// be the canonical one of a non-identity point: recompressing must give back the same bytes. This rejects x ≥ p,
/// x not on the curve, both flags set, the infinity flag with any x, and the all-zero identity encoding.
pub fn decompress_g1_canonical(c: &[u8; 32]) -> Result<[u8; 64]> {
    let p = decompress_g1(c).map_err(|_| error!(VeiledError::BadProofEncoding))?;
    require!(p != [0u8; 64], VeiledError::BadProofEncoding);
    let again = alt_bn128_g1_compress_be(&p).map_err(|_| error!(VeiledError::BadProofEncoding))?;
    require!(again == *c, VeiledError::BadProofEncoding);
    Ok(p)
}

/// As `decompress_g1_canonical`, for G2 (big-endian x.c1 || x.c0, flags in the top two bits of byte 0). Subgroup
/// membership is checked by the pairing syscall, which rejects G2 points outside the prime-order subgroup.
pub fn decompress_g2_canonical(c: &[u8; 64]) -> Result<[u8; 128]> {
    let p = decompress_g2(c).map_err(|_| error!(VeiledError::BadProofEncoding))?;
    require!(p != [0u8; 128], VeiledError::BadProofEncoding);
    let again = alt_bn128_g2_compress_be(&p).map_err(|_| error!(VeiledError::BadProofEncoding))?;
    require!(again == *c, VeiledError::BadProofEncoding);
    Ok(p)
}

/// Verifies a compressed Groth16 proof against `inputs` (big-endian field elements).
pub fn verify_proof(proof: &[u8; PROOF_BYTES], inputs: &[[u8; 32]; N_PUBLIC]) -> Result<()> {
    let pa = decompress_g1_canonical(proof[..32].try_into().unwrap())?;
    let pb = decompress_g2_canonical(proof[32..96].try_into().unwrap())?;
    let pc = decompress_g1_canonical(proof[96..].try_into().unwrap())?;
    let mut v = Groth16Verifier::<N_PUBLIC>::new(&pa, &pb, &pc, inputs, &vk::VERIFYINGKEY)
        .map_err(|_| error!(VeiledError::InvalidProof))?;
    v.verify().map_err(|_| error!(VeiledError::InvalidProof))
}

/// Which clusters a verifying key may be initialized on (ARCHITECTURE §12).
pub fn setup_allows_cluster(level: &str, insecure: bool, cluster: u8) -> bool {
    use crate::constants::{CLUSTER_DEVNET, CLUSTER_LOCALNET, CLUSTER_MAINNET};
    if insecure {
        return cluster == CLUSTER_LOCALNET;
    }
    match level {
        "ceremony" => matches!(cluster, CLUSTER_DEVNET | CLUSTER_MAINNET | CLUSTER_LOCALNET),
        "single-contributor" => matches!(cluster, CLUSTER_DEVNET | CLUSTER_LOCALNET),
        "local-insecure" => cluster == CLUSTER_LOCALNET,
        _ => false,
    }
}
