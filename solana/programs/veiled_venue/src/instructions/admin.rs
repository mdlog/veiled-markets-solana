//! Initialization, the timelocked configuration, the admin transfer, the pause setters and the fee withdrawal.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::solana_program::system_instruction;

use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{ConfigChanged, CreationFeeSet};
use crate::state::{Market, TimelockedUpdate, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializeParams {
    pub cluster: u8,
    pub guardian: Pubkey,
    /// The key that may close a market before its close time (the default key never matches a signer).
    pub trading_closer: Pubkey,
    /// The pubkey whose signature `execute` requires: on devnet, `veiled`'s Authority PDA.
    pub caller_authority: Pubkey,
    pub protocol_fee_bps: u16,
    pub creator_fee_bps: u16,
    pub lp_fee_bps: u16,
    pub min_trade: u64,
    pub min_liquidity: u64,
    pub max_buy_bps: u16,
    pub vote_window: i64,
    pub dispute_window: i64,
    pub disputed_timeout: i64,
    pub vote_bond: u64,
    pub min_voters: u8,
    pub dispute_bond_multiplier: u8,
    pub committee_quorum: u8,
    pub resolver_reward_bps: u16,
    pub winner_claim_priority: i64,
}

/// Every VenueConfig invariant; checked after any change.
pub fn require_valid_config(c: &VenueConfig) -> Result<()> {
    require!(c.guardian != Pubkey::default(), VenueError::BadConfig);
    require!(c.caller_authority != Pubkey::default(), VenueError::BadConfig);
    require!(c.admin != Pubkey::default(), VenueError::BadConfig);
    require!(c.total_fee_bps()? <= MAX_TOTAL_FEE_BPS, VenueError::BadConfig);
    require!(c.min_trade > 0 && c.min_liquidity > 0, VenueError::BadConfig);
    require!(c.max_buy_bps > 0 && c.max_buy_bps <= MAX_BUY_BPS_CEILING, VenueError::BadConfig);
    require!(c.paused & !PAUSE_ALL == 0, VenueError::BadConfig);
    require!(c.vote_window > 0 && c.dispute_window > 0 && c.disputed_timeout > 0, VenueError::BadConfig);
    require!(c.vote_bond > 0 && c.min_voters > 0 && c.dispute_bond_multiplier > 0, VenueError::BadConfig);
    require!(c.committee_quorum > 0, VenueError::BadConfig);
    require!(c.resolver_reward_bps <= 10_000, VenueError::BadConfig);
    require!(c.winner_claim_priority >= 0, VenueError::BadConfig);
    require!(c.bond_floor_bps <= 10_000, VenueError::BadConfig);
    require!(c.creation_fee <= MAX_CREATION_FEE, VenueError::BadConfig);
    Ok(())
}

fn apply_timelocked(c: &mut VenueConfig, u: &TimelockedUpdate) {
    if let Some(v) = u.protocol_fee_bps {
        c.protocol_fee_bps = v;
    }
    if let Some(v) = u.creator_fee_bps {
        c.creator_fee_bps = v;
    }
    if let Some(v) = u.lp_fee_bps {
        c.lp_fee_bps = v;
    }
    if let Some(v) = u.min_trade {
        c.min_trade = v;
    }
    if let Some(v) = u.min_liquidity {
        c.min_liquidity = v;
    }
    if let Some(v) = u.max_buy_bps {
        c.max_buy_bps = v;
    }
    if let Some(v) = u.vote_window {
        c.vote_window = v;
    }
    if let Some(v) = u.dispute_window {
        c.dispute_window = v;
    }
    if let Some(v) = u.disputed_timeout {
        c.disputed_timeout = v;
    }
    if let Some(v) = u.vote_bond {
        c.vote_bond = v;
    }
    if let Some(v) = u.min_voters {
        c.min_voters = v;
    }
    if let Some(v) = u.dispute_bond_multiplier {
        c.dispute_bond_multiplier = v;
    }
    if let Some(v) = u.committee_quorum {
        c.committee_quorum = v;
    }
    if let Some(v) = u.resolver_reward_bps {
        c.resolver_reward_bps = v;
    }
    if let Some(v) = u.winner_claim_priority {
        c.winner_claim_priority = v;
    }
    if let Some(v) = u.bond_floor_bps {
        c.bond_floor_bps = v;
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    /// Must be the program's upgrade authority (prevents a front-run `initialize` after deploy).
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + VenueConfig::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    /// CHECK: created here as the USDC vault token account at PDA ["vault"], owned by the venue PDA.
    #[account(mut, address = VAULT_ADDRESS)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: validated as a classic SPL mint in the handler.
    pub usdc_mint: UncheckedAccount<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ VenueError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::VeiledVenue>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ VenueError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(ctx: Context<Initialize>, p: InitializeParams) -> Result<()> {
    require!(matches!(p.cluster, CLUSTER_DEVNET | CLUSTER_MAINNET | CLUSTER_LOCALNET), VenueError::BadConfig);
    // A classic SPL mint: owned by the token program, mint layout, initialized.
    {
        let mint = ctx.accounts.usdc_mint.to_account_info();
        require_keys_eq!(*mint.owner, TOKEN_PROGRAM_ID, VenueError::BadMint);
        let d = mint.try_borrow_data()?;
        require!(d.len() == 82 && d[45] == 1, VenueError::BadMint);
    }
    // The vault: a token account at ["vault"], owned by the venue PDA, for this mint.
    {
        let a = &ctx.accounts;
        invoke_signed(
            &system_instruction::create_account(
                &a.admin.key(),
                &VAULT_ADDRESS,
                Rent::get()?.minimum_balance(crate::token::TOKEN_ACCOUNT_LEN),
                crate::token::TOKEN_ACCOUNT_LEN as u64,
                &TOKEN_PROGRAM_ID,
            ),
            &[a.admin.to_account_info(), a.vault.to_account_info(), a.system_program.to_account_info()],
            &[&[VAULT_SEED, &[VAULT_BUMP]]],
        )?;
        let mut data = [0u8; 33];
        data[0] = 18; // InitializeAccount3
        data[1..].copy_from_slice(VENUE_ADDRESS.as_ref());
        let ix = anchor_lang::solana_program::instruction::Instruction {
            program_id: TOKEN_PROGRAM_ID,
            accounts: vec![
                anchor_lang::solana_program::instruction::AccountMeta::new(VAULT_ADDRESS, false),
                anchor_lang::solana_program::instruction::AccountMeta::new_readonly(a.usdc_mint.key(), false),
            ],
            data: data.to_vec(),
        };
        invoke_signed(
            &ix,
            &[a.vault.to_account_info(), a.usdc_mint.to_account_info(), a.token_program.to_account_info()],
            &[],
        )?;
    }
    let cfg = &mut ctx.accounts.config;
    cfg.version = CONFIG_VERSION;
    cfg.cluster = p.cluster;
    cfg.bump = ctx.bumps.config;
    cfg.vault_bump = VAULT_BUMP;
    cfg.admin = ctx.accounts.admin.key();
    cfg.pending_admin = Pubkey::default();
    cfg.guardian = p.guardian;
    cfg.caller_authority = p.caller_authority;
    cfg.usdc_mint = ctx.accounts.usdc_mint.key();
    cfg.vault = VAULT_ADDRESS;
    cfg.trading_closer = p.trading_closer;
    cfg.protocol_fee_bps = p.protocol_fee_bps;
    cfg.creator_fee_bps = p.creator_fee_bps;
    cfg.lp_fee_bps = p.lp_fee_bps;
    cfg.min_trade = p.min_trade;
    cfg.min_liquidity = p.min_liquidity;
    cfg.max_buy_bps = p.max_buy_bps;
    cfg.paused = 0;
    cfg.vote_window = p.vote_window;
    cfg.dispute_window = p.dispute_window;
    cfg.disputed_timeout = p.disputed_timeout;
    cfg.vote_bond = p.vote_bond;
    cfg.min_voters = p.min_voters;
    cfg.dispute_bond_multiplier = p.dispute_bond_multiplier;
    cfg.committee_quorum = p.committee_quorum;
    cfg.resolver_reward_bps = p.resolver_reward_bps;
    cfg.winner_claim_priority = p.winner_claim_priority;
    cfg.pending_eta = 0;
    cfg.pending = TimelockedUpdate::default();
    cfg.bond_floor_bps = DEFAULT_BOND_FLOOR_BPS;
    cfg.creation_fee = DEFAULT_CREATION_FEE;
    cfg.reserved = [0; 115];
    require_valid_config(cfg)?;
    emit!(ConfigChanged { field: "initialized".to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
}

/// Admin: schedule a change for `now + timelock`. Replaces any pending proposal.
pub fn handle_propose_config(ctx: Context<AdminOnly>, u: TimelockedUpdate) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(u != TimelockedUpdate::default(), VenueError::BadConfig);
    // The quorum belongs to the committee it counts: `set_committee` sets both together (a quorum above half of
    // the members), so a timelocked quorum could not keep that invariant.
    require!(u.committee_quorum.is_none(), VenueError::BadConfig);
    let cfg = &mut ctx.accounts.config;
    let mut next = cfg.clone();
    apply_timelocked(&mut next, &u);
    require_valid_config(&next)?;
    let eta = now.checked_add(config_timelock(cfg.cluster)).ok_or(error!(VenueError::Overflow))?.max(1);
    cfg.pending_eta = eta;
    cfg.pending = u;
    emit!(ConfigChanged { field: "config_proposed".to_string() });
    Ok(())
}

/// Admin: apply the pending change once its timelock has passed.
pub fn handle_apply_config(ctx: Context<AdminOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let cfg = &mut ctx.accounts.config;
    require!(cfg.pending_eta != 0, VenueError::NoPendingConfig);
    require!(now >= cfg.pending_eta, VenueError::TimelockNotExpired);
    let u = core::mem::replace(&mut cfg.pending, TimelockedUpdate::default());
    cfg.pending_eta = 0;
    apply_timelocked(cfg, &u);
    require_valid_config(cfg)?;
    emit!(ConfigChanged { field: "config_applied".to_string() });
    Ok(())
}

/// Admin: drop the pending change.
pub fn handle_cancel_config(ctx: Context<AdminOnly>) -> Result<()> {
    let cfg = &mut ctx.accounts.config;
    require!(cfg.pending_eta != 0, VenueError::NoPendingConfig);
    cfg.pending_eta = 0;
    cfg.pending = TimelockedUpdate::default();
    emit!(ConfigChanged { field: "config_cancelled".to_string() });
    Ok(())
}

/// Step 1 of the admin transfer. `Pubkey::default()` cancels a pending proposal.
pub fn handle_propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
    ctx.accounts.config.pending_admin = new_admin;
    emit!(ConfigChanged { field: "pending_admin".to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
}

/// Step 2: the proposed key signs to take over.
pub fn handle_accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let cfg = &mut ctx.accounts.config;
    let signer = ctx.accounts.new_admin.key();
    require!(cfg.pending_admin != Pubkey::default() && cfg.pending_admin == signer, VenueError::NotPendingAdmin);
    cfg.admin = signer;
    cfg.pending_admin = Pubkey::default();
    emit!(ConfigChanged { field: "admin".to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
}

/// Guardian or admin: sets or clears pause bits. Only entry actions have a bit: REDEEM, REFUND and LP withdraw
/// have none, so they can never be paused (D-8).
pub fn handle_set_paused(ctx: Context<SetPaused>, paused: bool, actions: u8) -> Result<()> {
    require!(actions & !PAUSE_ALL == 0, VenueError::BadConfig);
    let cfg = &mut ctx.accounts.config;
    let s = ctx.accounts.signer.key();
    require!(s == cfg.guardian || s == cfg.admin, VenueError::NotGuardian);
    cfg.paused = if paused { cfg.paused | actions } else { cfg.paused & !actions };
    emit!(ConfigChanged { field: if paused { "paused".to_string() } else { "unpaused".to_string() } });
    Ok(())
}

/// Admin: replace the guardian (the key that may pause).
pub fn handle_set_guardian(ctx: Context<AdminOnly>, guardian: Pubkey) -> Result<()> {
    require!(guardian != Pubkey::default(), VenueError::BadConfig);
    ctx.accounts.config.guardian = guardian;
    emit!(ConfigChanged { field: "guardian".to_string() });
    Ok(())
}

/// Admin: replace the trading closer (the key that may close a market early).
pub fn handle_set_trading_closer(ctx: Context<AdminOnly>, closer: Pubkey) -> Result<()> {
    ctx.accounts.config.trading_closer = closer;
    emit!(ConfigChanged { field: "trading_closer".to_string() });
    Ok(())
}

/// Admin: set the fee every MKT_CREATE pays on top of its liquidity into the new market's protocol fee pot (half of it
/// pays the market's voters, the rest goes to Treasury). Immediate, not timelocked: it taxes only market creation,
/// never an exit (the timelock is for settings that can block or tax exits); `MAX_CREATION_FEE` bounds it. 0 = no
/// fee (the pre-fee behaviour).
pub fn handle_set_creation_fee(ctx: Context<AdminOnly>, fee: u64) -> Result<()> {
    require!(fee <= MAX_CREATION_FEE, VenueError::BadConfig);
    ctx.accounts.config.creation_fee = fee;
    emit!(CreationFeeSet { fee });
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: the venue PDA, which signs the transfer out of the vault.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub venue: UncheckedAccount<'info>,
    /// CHECK: `veiled`'s Treasury USDC account and nothing else (F-01, N-10); the mint is checked in the handler.
    #[account(mut, address = TREASURY_USDC @ VenueError::BadTokenAccount)]
    pub to: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Admin: moves a market's protocol fees out of the vault to `veiled`'s Treasury USDC, the only destination. Only
/// from a final market: until resolution the fee pot (the creation fee included) is what pays the voters their
/// `resolver_reward_bps` share, so taking it earlier would take their reward. Settles on use first.
pub fn handle_withdraw_fees(ctx: Context<WithdrawFees>, _market: Pubkey, amount: u64) -> Result<()> {
    let cfg_mint = ctx.accounts.config.usdc_mint;
    {
        let now = Clock::get()?.unix_timestamp;
        let (actor, key) = (ctx.accounts.admin.key(), ctx.accounts.market.key());
        let a = &mut *ctx.accounts;
        super::resolution::settle(&mut a.market, &a.config, now, actor, key)?;
        require!(a.market.is_final(), VenueError::NotFinal);
    }
    {
        let a = &ctx.accounts;
        require!(amount > 0 && amount <= a.market.protocol_fees, VenueError::NothingToWithdraw);
        let to = read_token_account(&a.to.to_account_info())?;
        require!(to.mint == cfg_mint, VenueError::BadMint);
    }
    transfer_from_vault(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.to.to_account_info(),
        &ctx.accounts.venue.to_account_info(),
        amount,
    )?;
    ctx.accounts.market.protocol_fees -= amount;
    emit!(ConfigChanged { field: "fees_withdrawn".to_string() });
    Ok(())
}
