//! Minimal SPL Token helpers for the venue: the vault is an ordinary token account owned by the venue PDA, so
//! every movement out of it is a `Transfer` signed by that PDA. Reads are validated (owner program, length,
//! initialized state) before any field is used.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::solana_program::instruction::AccountMeta;
use anchor_lang::solana_program::instruction::Instruction;

use crate::constants::{TOKEN_PROGRAM_ID, VENUE_SIGNER};
use crate::errors::VenueError;

pub const TOKEN_ACCOUNT_LEN: usize = 165;

/// The fields of an SPL token account the venue reads.
pub struct TokenView {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

/// Parses an initialized SPL token account.
pub fn read_token_account(acc: &AccountInfo) -> Result<TokenView> {
    require_keys_eq!(*acc.owner, TOKEN_PROGRAM_ID, VenueError::BadTokenAccount);
    let d = acc.try_borrow_data()?;
    require!(d.len() == TOKEN_ACCOUNT_LEN && d[108] == 1, VenueError::BadTokenAccount);
    Ok(TokenView {
        mint: Pubkey::new_from_array(d[..32].try_into().map_err(|_| error!(VenueError::BadTokenAccount))?),
        owner: Pubkey::new_from_array(d[32..64].try_into().map_err(|_| error!(VenueError::BadTokenAccount))?),
        amount: u64::from_le_bytes(d[64..72].try_into().map_err(|_| error!(VenueError::BadTokenAccount))?),
    })
}

/// SPL Token `Transfer` signed by the venue PDA.
pub fn transfer_from_vault<'info>(
    token_program: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    venue: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let mut data = [0u8; 9];
    data[0] = 3; // Transfer
    data[1..].copy_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(vault.key(), false),
            AccountMeta::new(to.key(), false),
            AccountMeta::new_readonly(venue.key(), true),
        ],
        data: data.to_vec(),
    };
    invoke_signed(&ix, &[vault.clone(), to.clone(), venue.clone(), token_program.clone()], &[VENUE_SIGNER])
        .map_err(|_| error!(VenueError::Transfer))
}

/// SPL Token `Transfer` signed by an external authority (the caller's token account into the vault).
pub fn transfer_from<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let mut data = [0u8; 9];
    data[0] = 3; // Transfer
    data[1..].copy_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(from.key(), false),
            AccountMeta::new(to.key(), false),
            AccountMeta::new_readonly(authority.key(), true),
        ],
        data: data.to_vec(),
    };
    invoke_signed(&ix, &[from.clone(), to.clone(), authority.clone(), token_program.clone()], &[])
        .map_err(|_| error!(VenueError::Transfer))
}
