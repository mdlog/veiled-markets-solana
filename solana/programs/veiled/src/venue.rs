//! The venue CPI (NEAR-PORT §2.2, I-1): `transact` calls `veiled_venue::execute` for actions 5–13 with the
//! Authority PDA signing. The invariants this file enforces:
//!
//! - **V1** the spent `(kind, asset, sub)` comes from the action and the venue account passed (whose owner must be
//!   the venue program), never from args;
//! - **V2** `out_kind` comes from the action, `out_asset` from the venue account; the venue's return data supplies
//!   only the minted amount;
//! - **V3** a USDC note is minted only for the measured pool increase minus the fee;
//! - **V4** an action that spends USDC decreases Pool USDC by exactly `out_amount − fee`, which goes to the vault;
//! - **V5** the CPI target is the constant `VENUE_PROGRAM_ID`;
//! - **V6** return data is read only if it came from the venue;
//! - **V7** the venue requires the Authority PDA's signature (checked in the venue, tested here).
//!
//! The venue account is identified by its owner alone: the venue program validates every account it is handed
//! (seeds, PDA, state), so `veiled` only needs to know that the CPI target owns it.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{get_return_data, invoke_signed};

use crate::constants::*;
use crate::errors::VeiledError;

/// The I-1 call, as `veiled_venue` deserializes it (`VenueCall`).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct VenueCall {
    pub action: u8,
    /// USDC in (spent by the pool before the CPI, so already in the vault), shares or LP units otherwise.
    pub amount_in: u64,
    pub side: u8,
    pub min_output: u64,
    pub extra: Vec<u8>,
}

/// The I-1 result (`VenueResult`): Borsh, two little-endian u64s.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VenueResult {
    pub minted: u64,
    pub usdc_out: u64,
}

impl VenueResult {
    pub const LEN: usize = 16;

    pub fn decode(bytes: &[u8]) -> Option<VenueResult> {
        if bytes.len() != Self::LEN {
            return None;
        }
        let w = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap_or([0; 8]));
        Some(VenueResult { minted: w(0), usdc_out: w(8) })
    }
}

/// The accounts of one venue CPI, in the fixed order `veiled_venue::execute` expects:
/// `[caller, payer, config (the venue PDA), vault, market, caller_usdc, fee_to, token_program, system_program]`.
pub struct VenueAccs<'a, 'info> {
    pub authority: &'a AccountInfo<'info>,
    /// Pays the rent of a new market (MKT_CREATE): the relayer.
    pub payer: &'a AccountInfo<'info>,
    pub venue_account: &'a AccountInfo<'info>,
    pub venue_program: &'a AccountInfo<'info>,
    pub venue_config: &'a AccountInfo<'info>,
    pub venue_vault: &'a AccountInfo<'info>,
    pub market: &'a AccountInfo<'info>,
    pub pool_usdc: &'a AccountInfo<'info>,
    /// Where the relayer fee goes (Treasury USDC).
    pub fee_to: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
}

/// Runs the venue for `call`, returning its (V6-checked) result. Writes into `pool_usdc`.
pub fn cpi_execute(a: &VenueAccs<'_, '_>, call: &VenueCall) -> Result<VenueResult> {
    // V1 / V5: the account the caller passed is a market of the venue program, and that program is the constant.
    // MKT_CREATE's market does not exist yet (empty and system-owned; the venue creates it and checks the PDA).
    let owner = *a.venue_account.owner;
    let fresh = call.action == ACTION_MKT_CREATE
        && owner == anchor_lang::system_program::ID
        && a.venue_account.data_is_empty();
    require!(owner == VENUE_PROGRAM_ID || fresh, VeiledError::BadVenueAccount);
    require_keys_eq!(a.venue_program.key(), VENUE_PROGRAM_ID, VeiledError::BadVenueProgram);

    let mut data = vec![];
    // The instruction's own name, so a rename of the venue's `execute` fails loudly here instead of silently
    // encoding a wrong tag.
    let tag = &veiled_venue::instruction::Execute::DISCRIMINATOR;
    data.extend_from_slice(tag);
    call.serialize(&mut data).map_err(|_| error!(VeiledError::BadVenueAccount))?;
    let ix = Instruction {
        program_id: VENUE_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(a.authority.key(), true),
            AccountMeta::new(a.payer.key(), true),
            AccountMeta::new(a.venue_config.key(), false),
            AccountMeta::new(a.venue_vault.key(), false),
            AccountMeta::new(a.market.key(), false),
            AccountMeta::new(a.pool_usdc.key(), false),
            AccountMeta::new(a.fee_to.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
        ],
        data,
    };
    let infos = [
        a.authority.clone(),
        a.payer.clone(),
        a.venue_config.clone(),
        a.venue_vault.clone(),
        a.market.clone(),
        a.pool_usdc.clone(),
        a.fee_to.clone(),
        a.token_program.clone(),
        a.system_program.clone(),
        a.venue_program.clone(),
    ];
    invoke_signed(&ix, &infos, &[AUTHORITY_SIGNER])?;
    // V6: only return data that the venue itself set.
    let (program, bytes) = get_return_data().ok_or(error!(VeiledError::BadVenueReturn))?;
    require_keys_eq!(program, VENUE_PROGRAM_ID, VeiledError::BadVenueReturn);
    VenueResult::decode(&bytes).ok_or(error!(VeiledError::BadVenueReturn))
}

/// The venue market id a market account stands for, from its own bytes: `Market` is `[id u64 LE, ...]` after the
/// 8-byte discriminator (the venue re-derives the PDA from it, so this is not a trust boundary, only bookkeeping).
/// A `TurboRound` starts the same way with its `asset_id` (actions 12–13), and the venue checks its discriminator
/// and PDA likewise.
pub fn market_id_of(acc: &AccountInfo) -> Result<u64> {
    let d = acc.try_borrow_data()?;
    if d.len() < 16 {
        return err!(VeiledError::BadVenueAccount);
    }
    Ok(u64::from_le_bytes(d[8..16].try_into().map_err(|_| error!(VeiledError::BadVenueAccount))?))
}

/// The venue program's own PDA (`["venue"]` of `VENUE_PROGRAM_ID`), owner of the vault. Derived here from the
/// constant, so no account can stand in for it.
pub fn venue_address() -> Pubkey {
    Pubkey::find_program_address(&[b"venue"], &VENUE_PROGRAM_ID).0
}

/// A venue market's address: `["market", id u64 LE]` of the venue program.
pub fn venue_market_address(id: u64) -> Pubkey {
    Pubkey::find_program_address(&[b"market", &id.to_le_bytes()], &VENUE_PROGRAM_ID).0
}
