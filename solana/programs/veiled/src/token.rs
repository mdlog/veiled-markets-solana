//! Minimal SPL Token helpers (classic Token program = p-token on clusters). Hand-built instructions keep the CU
//! cost of the hot path low; every account read is validated (owner program, length, initialized state).
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
};

use crate::constants::TOKEN_PROGRAM_ID;
use crate::errors::VeiledError;

pub const TOKEN_ACCOUNT_LEN: usize = 165;
pub const MINT_LEN: usize = 82;

/// The fields of an SPL token account the program reads.
pub struct TokenView {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

/// Parses an initialized (not frozen) SPL token account.
pub fn read_token_account(acc: &AccountInfo) -> Result<TokenView> {
    require_keys_eq!(*acc.owner, TOKEN_PROGRAM_ID, VeiledError::BadTokenAccount);
    let d = acc.try_borrow_data()?;
    require!(d.len() == TOKEN_ACCOUNT_LEN && d[108] == 1, VeiledError::BadTokenAccount);
    Ok(TokenView {
        mint: Pubkey::new_from_array(d[..32].try_into().unwrap()),
        owner: Pubkey::new_from_array(d[32..64].try_into().unwrap()),
        amount: u64::from_le_bytes(d[64..72].try_into().unwrap()),
    })
}

/// Balance of a token account; 0 for an account that was closed (pm-AMM closes the pool's outcome accounts).
pub fn amount_or_zero(acc: &AccountInfo) -> Result<u64> {
    if acc.lamports() == 0 && acc.data_is_empty() {
        return Ok(0);
    }
    Ok(read_token_account(acc)?.amount)
}

/// Checks that `acc` is an SPL mint (owned by the Token program, mint layout, initialized).
pub fn require_mint(acc: &AccountInfo) -> Result<()> {
    require_keys_eq!(*acc.owner, TOKEN_PROGRAM_ID, VeiledError::BadTokenAccount);
    let d = acc.try_borrow_data()?;
    require!(d.len() == MINT_LEN && d[45] == 1, VeiledError::BadTokenAccount);
    Ok(())
}

/// SPL Token `Transfer` signed by `authority` (a PDA when `signer` is non-empty).
pub fn transfer<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    signer: &[&[&[u8]]],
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
    invoke_signed(&ix, &[from.clone(), to.clone(), authority.clone(), token_program.clone()], signer)?;
    Ok(())
}

/// Creates a system-owned, empty PDA `acc` (`acc_seeds` incl. bump) as an account of `space` bytes owned by `owner`,
/// paid by `payer`. Works when the address was pre-funded by someone else (create_account would fail there): tops it
/// up, then allocate + assign. Fails if the address already has data or another owner.
pub fn create_pda_account<'info>(
    payer: &AccountInfo<'info>,
    acc: &AccountInfo<'info>,
    acc_seeds: &[&[u8]],
    space: usize,
    owner: &Pubkey,
    system_program: &AccountInfo<'info>,
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space);
    let have = acc.lamports();
    if have == 0 {
        invoke_signed(
            &system_instruction::create_account(&payer.key(), &acc.key(), rent, space as u64, owner),
            &[payer.clone(), acc.clone(), system_program.clone()],
            &[acc_seeds],
        )?;
        return Ok(());
    }
    require!(acc.data_is_empty() && *acc.owner == system_program.key(), VeiledError::AccountInUse);
    if have < rent {
        invoke_signed(
            &system_instruction::transfer(&payer.key(), &acc.key(), rent - have),
            &[payer.clone(), acc.clone(), system_program.clone()],
            &[],
        )?;
    }
    invoke_signed(
        &system_instruction::allocate(&acc.key(), space as u64),
        &[acc.clone(), system_program.clone()],
        &[acc_seeds],
    )?;
    invoke_signed(&system_instruction::assign(&acc.key(), owner), &[acc.clone(), system_program.clone()], &[acc_seeds])?;
    Ok(())
}

/// Creates the token account `acc` at a PDA of this program (`acc_seeds` incl. bump) for `mint`, owned by `owner`.
#[allow(clippy::too_many_arguments)]
pub fn create_pda_token_account<'info>(
    payer: &AccountInfo<'info>,
    acc: &AccountInfo<'info>,
    acc_seeds: &[&[u8]],
    mint: &AccountInfo<'info>,
    owner: &Pubkey,
    system_program: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
) -> Result<()> {
    require_mint(mint)?;
    create_pda_account(payer, acc, acc_seeds, TOKEN_ACCOUNT_LEN, &TOKEN_PROGRAM_ID, system_program)?;
    let mut data = [0u8; 33];
    data[0] = 18; // InitializeAccount3
    data[1..].copy_from_slice(owner.as_ref());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![AccountMeta::new(acc.key(), false), AccountMeta::new_readonly(mint.key(), false)],
        data: data.to_vec(),
    };
    invoke_signed(&ix, &[acc.clone(), mint.clone(), token_program.clone()], &[])?;
    Ok(())
}
