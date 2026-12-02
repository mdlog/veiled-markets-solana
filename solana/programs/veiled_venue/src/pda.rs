//! Program-owned PDA creation that survives a pre-funded address.
use anchor_lang::prelude::*;
use anchor_lang::system_program;

/// Creates a program-owned PDA, also when someone has already sent lamports to its address (a plain
/// `create_account` would fail then, and market and round addresses are predictable, so that would block them for good).
pub fn create_pda<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system: &Program<'info, System>,
    seeds: &[&[u8]],
    space: usize,
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space);
    let signer = &[seeds];
    let have = target.lamports();
    if have == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(
                system.key(),
                system_program::CreateAccount { from: payer.clone(), to: target.clone() },
                signer,
            ),
            rent,
            space as u64,
            &crate::ID,
        );
    }
    let top_up = rent.saturating_sub(have);
    if top_up > 0 {
        system_program::transfer(
            CpiContext::new(system.key(), system_program::Transfer { from: payer.clone(), to: target.clone() }),
            top_up,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(system.key(), system_program::Allocate { account_to_allocate: target.clone() }, signer),
        space as u64,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(system.key(), system_program::Assign { account_to_assign: target.clone() }, signer),
        &crate::ID,
    )
}
