//! Tree rollover (§12 F-02, F-03). A Tree account (66,880 bytes) is larger than one instruction may allocate
//! (`TREE_GROWTH_STEP` = 10,240 bytes, the runtime's per-instruction growth limit), so `advance_tree(id)` creates
//! the PDA `["tree", id]` with the first step and grows it by one step per call; the call that reaches full size
//! initializes it and makes it the active tree. A full rollover is `ceil(66,880 / 10,240)` = 7 calls, sent in one
//! transaction.
//!
//! `advance_tree(0)` bootstraps the first tree after `initialize`. `advance_tree(n + 1)` is allowed only once the
//! active tree `n` has at most `ROLLOVER_MARGIN` free leaves. It is permissionless: the caller pays the rent
//! (~0.466 SOL per tree). Calls for a tree that is already active succeed without doing anything, so concurrent
//! keepers, or a transaction that finishes a rollover someone else started, do not fail.
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::Discriminator;

use crate::constants::*;
use crate::errors::VeiledError;
use crate::events::TreeAdvanced;
use crate::state::{Config, Tree};
use crate::token::create_pda_account;

#[derive(Accounts)]
#[instruction(id: u32)]
pub struct AdvanceTree<'info> {
    /// Pays the new tree's rent.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: `["tree", id − 1]`, the tree being closed (read to check it is nearly full). For `id = 0` this is
    /// `["tree", 0]` itself and is not read.
    #[account(seeds = [TREE_SEED, &id.saturating_sub(1).to_le_bytes()], bump)]
    pub tree: UncheckedAccount<'info>,
    /// CHECK: `["tree", id]`, created or grown here.
    #[account(mut, seeds = [TREE_SEED, &id.to_le_bytes()], bump)]
    pub next_tree: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// True once `acc` is a complete, initialized Tree account of this program.
pub fn is_initialized_tree(acc: &AccountInfo) -> Result<bool> {
    if *acc.owner != crate::ID || acc.data_len() != TREE_ACCOUNT_SIZE {
        return Ok(false);
    }
    Ok(acc.try_borrow_data()?[..8] == *Tree::DISCRIMINATOR)
}

pub fn handle_advance_tree(ctx: Context<AdvanceTree>, id: u32) -> Result<()> {
    let active = ctx.accounts.config.active_tree;
    let next = ctx.accounts.next_tree.to_account_info();
    if id == active && is_initialized_tree(&next)? {
        return Ok(()); // already done (by an earlier call in this transaction, or by another keeper)
    }
    if id == active {
        // Only tree 0 is ever active before it is initialized (bootstrap after `initialize`).
        require!(id == 0, VeiledError::TreeMismatch);
    } else {
        require!(Some(id) == active.checked_add(1), VeiledError::TreeMismatch);
        let closing = ctx.accounts.tree.to_account_info();
        require!(is_initialized_tree(&closing)?, VeiledError::TreeMismatch);
        let data = closing.try_borrow_data()?;
        let t: &Tree = bytemuck::from_bytes(&data[8..TREE_ACCOUNT_SIZE]);
        require!(t.id == active, VeiledError::TreeMismatch);
        require!(t.remaining() <= ROLLOVER_MARGIN, VeiledError::TreeNotFull);
    }

    let payer = ctx.accounts.payer.to_account_info();
    let system = ctx.accounts.system_program.to_account_info();
    let id_le = id.to_le_bytes();
    let seeds: &[&[u8]] = &[TREE_SEED, &id_le, &[ctx.bumps.next_tree]];
    if *next.owner != crate::ID {
        // First step: create the PDA (also handles an address someone pre-funded with lamports).
        create_pda_account(&payer, &next, seeds, TREE_GROWTH_STEP.min(TREE_ACCOUNT_SIZE), &crate::ID, &system)?;
    } else {
        let len = next.data_len();
        require!(len < TREE_ACCOUNT_SIZE, VeiledError::TreeMismatch);
        let new_len = (len + TREE_GROWTH_STEP).min(TREE_ACCOUNT_SIZE);
        let rent = Rent::get()?.minimum_balance(new_len);
        let have = next.lamports();
        if have < rent {
            system_program::transfer(
                CpiContext::new(system.key(), system_program::Transfer { from: payer.clone(), to: next.clone() }),
                rent - have,
            )?;
        }
        // New account space is zero-filled by the runtime (this instruction only grows the account).
        next.resize(new_len)?;
    }
    if next.data_len() < TREE_ACCOUNT_SIZE {
        return Ok(());
    }

    {
        let mut data = next.try_borrow_mut_data()?;
        data[..8].copy_from_slice(Tree::DISCRIMINATOR);
        let t: &mut Tree = bytemuck::from_bytes_mut(&mut data[8..TREE_ACCOUNT_SIZE]);
        t.init(id)?;
    }
    ctx.accounts.config.active_tree = id;
    emit!(TreeAdvanced { tree: id });
    Ok(())
}
