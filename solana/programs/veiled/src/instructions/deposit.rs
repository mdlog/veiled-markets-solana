//! Public, screened, capped deposit of USDC into a private balance note (ARCHITECTURE §5.2, §7 A1/A2/A4).
use anchor_lang::prelude::*;

use crate::attestation::require_screened;
use crate::constants::*;
use crate::crypto::{commitment, h2, is_field, origin};
use crate::errors::VeiledError;
use crate::events::Deposited;
use crate::state::{Config, Depositor, Tree};
use crate::token::{read_token_account, transfer};

#[event_cpi]
#[derive(Accounts)]
pub struct Deposit<'info> {
    /// Signs the transfer, pays the Depositor PDA rent, and is the origin the note is bound to.
    #[account(mut)]
    pub depositor: Signer<'info>,
    #[account(address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
    /// The active tree (`id == config.active_tree`).
    #[account(mut)]
    pub tree: AccountLoader<'info, Tree>,
    #[account(
        init_if_needed, payer = depositor, space = 8 + Depositor::INIT_SPACE,
        seeds = [DEPOSITOR_SEED, depositor.key().as_ref()], bump
    )]
    pub depositor_state: Box<Account<'info, Depositor>>,
    /// CHECK: must be a USDC token account owned by `depositor` (checked in the handler).
    #[account(mut)]
    pub depositor_usdc: UncheckedAccount<'info>,
    /// CHECK: fixed PDA.
    #[account(mut, address = POOL_USDC_ADDRESS)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar (screening attestation lookup).
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// `inner = P(pk, blinding)` from the depositor's client; the program binds the note to `origin(depositor)`:
/// `commitment = P(1, 1, 0, amount, P(inner, origin))`, inserted as `(commitment, 0)`.
pub fn handle_deposit(ctx: Context<Deposit>, amount: u64, inner: [u8; 32], memo: Vec<u8>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let depositor = ctx.accounts.depositor.key();
    {
        let cfg = &ctx.accounts.config;
        require!(!cfg.deposits_paused, VeiledError::DepositsPaused);
        require!(amount >= cfg.min_deposit, VeiledError::AmountTooSmall);
        require!(amount <= cfg.max_deposit, VeiledError::BadDepositAmount);
        require!(memo.len() <= MAX_MEMO, VeiledError::MemoTooLong);
        require!(is_field(&inner), VeiledError::NotAFieldElement);
        require_screened(&ctx.accounts.instructions.to_account_info(), cfg, &depositor, now)?;
        let src = read_token_account(&ctx.accounts.depositor_usdc.to_account_info())?;
        require!(src.owner == depositor && src.mint == cfg.usdc_mint, VeiledError::BadTokenAccount);
    }

    // A2: per-wallet window, and the TVL cap on the live Pool USDC balance (F-06: trading P&L and withdrawals are
    // reflected, so the cap means what it says).
    let st = &mut ctx.accounts.depositor_state;
    st.bump = ctx.bumps.depositor_state;
    if now.saturating_sub(st.window_start) >= WINDOW_SECS {
        st.window_start = now;
        st.amount_in_window = 0;
    }
    let in_window = st.amount_in_window.checked_add(amount).ok_or(error!(VeiledError::Overflow))?;
    let cfg = &ctx.accounts.config;
    require!(in_window <= cfg.wallet_cap_24h, VeiledError::WalletCapExceeded);
    let pool = read_token_account(&ctx.accounts.pool_usdc.to_account_info())?.amount;
    let tvl = pool.checked_add(amount).ok_or(error!(VeiledError::Overflow))?;
    require!(tvl <= cfg.tvl_cap, VeiledError::TvlCapExceeded);
    st.amount_in_window = in_window;

    transfer(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.depositor_usdc.to_account_info(),
        &ctx.accounts.pool_usdc.to_account_info(),
        &ctx.accounts.depositor.to_account_info(),
        amount,
        &[],
    )?;

    let owner_blind = h2(&inner, &origin(&depositor)?)?;
    let c = commitment(KIND_BALANCE, USDC_ASSET, 0, amount, &owner_blind)?;
    let mut tree = ctx.accounts.tree.load_mut()?;
    require!(tree.id == ctx.accounts.config.active_tree, VeiledError::TreeMismatch);
    let tree_id = tree.id;
    let (index, root) = tree.insert_pair(&c, &[0u8; 32])?;
    drop(tree);
    emit_cpi!(Deposited { tree: tree_id, index, commitment: c, amount, depositor, memo, root });
    Ok(())
}
