//! Screening attestations (ARCHITECTURE §7 A1/A3): an Ed25519 program instruction placed immediately before the
//! Veiled instruction, carrying one signature by `Config.screening_signer` over
//! `"veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8`.
//!
//! The Ed25519 precompile verifies the signature before any program runs (an invalid signature fails the whole
//! transaction). This module checks *what* was verified: the program ID, exactly one signature, that every offset
//! points into the Ed25519 instruction itself (index `u16::MAX`), the signer key, the subject address, the cluster,
//! and the expiry window.
use anchor_lang::compat::solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use anchor_lang::prelude::*;

use crate::constants::{ED25519_PROGRAM_ID, SCREEN_DOMAIN, SCREEN_MSG_LEN};
use crate::errors::VeiledError;

/// Layout of the Ed25519 instruction header (solana-ed25519-program): count u8, padding u8, then per signature
/// signature_offset, signature_ix, pubkey_offset, pubkey_ix, message_offset, message_size, message_ix (u16 LE each).
const HEADER: usize = 2;
const OFFSETS_LEN: usize = 14;
/// "This instruction" marker for the *_ix fields.
const CURRENT_IX: u16 = u16::MAX;

fn u16_at(d: &[u8], off: usize) -> Result<u16> {
    let b = d.get(off..off + 2).ok_or(error!(VeiledError::BadAttestation))?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}

fn slice_at(d: &[u8], off: u16, len: usize) -> Result<&[u8]> {
    let start = off as usize;
    d.get(start..start.checked_add(len).ok_or(error!(VeiledError::BadAttestation))?)
        .ok_or(error!(VeiledError::BadAttestation))
}

/// Requires a valid, unexpired attestation for `subject` signed by `signer` immediately before this instruction.
pub fn require_screened(
    instructions_sysvar: &AccountInfo,
    signer: &Pubkey,
    subject: &Pubkey,
    cluster: u8,
    now: i64,
    max_ttl: i64,
) -> Result<()> {
    let current = load_current_index_checked(instructions_sysvar)? as usize;
    require!(current > 0, VeiledError::MissingAttestation);
    let ix = load_instruction_at_checked(current - 1, instructions_sysvar)
        .map_err(|_| error!(VeiledError::MissingAttestation))?;
    require_keys_eq!(ix.program_id, ED25519_PROGRAM_ID, VeiledError::MissingAttestation);
    let d = ix.data.as_slice();
    require!(d.len() >= HEADER + OFFSETS_LEN && d[0] == 1, VeiledError::BadAttestation);
    let o = HEADER;
    let (sig_off, sig_ix) = (u16_at(d, o)?, u16_at(d, o + 2)?);
    let (pk_off, pk_ix) = (u16_at(d, o + 4)?, u16_at(d, o + 6)?);
    let (msg_off, msg_len, msg_ix) = (u16_at(d, o + 8)?, u16_at(d, o + 10)?, u16_at(d, o + 12)?);
    // Every field the precompile verified must come from this same instruction, so what we read below is exactly
    // what was signed.
    require!(sig_ix == CURRENT_IX && pk_ix == CURRENT_IX && msg_ix == CURRENT_IX, VeiledError::BadAttestation);
    slice_at(d, sig_off, 64)?;
    let pk = slice_at(d, pk_off, 32)?;
    require!(pk == signer.as_ref(), VeiledError::BadAttestation);
    require!(msg_len as usize == SCREEN_MSG_LEN, VeiledError::BadAttestation);
    let msg = slice_at(d, msg_off, SCREEN_MSG_LEN)?;
    require!(&msg[..16] == SCREEN_DOMAIN.as_slice(), VeiledError::BadAttestation);
    require!(&msg[16..48] == subject.as_ref() && msg[56] == cluster, VeiledError::AttestationSubjectMismatch);
    let expires_at = i64::from_le_bytes(msg[48..56].try_into().unwrap());
    require!(now <= expires_at, VeiledError::AttestationExpired);
    require!(expires_at - now <= max_ttl, VeiledError::AttestationTooLong);
    Ok(())
}
