//! Configuration and admin instructions (ARCHITECTURE §5.2, §7 A2/A4).
use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::*;
use crate::crypto::setup_allows_cluster;
use crate::errors::VeiledError;
use crate::events::ConfigChanged;
use crate::pm_amm::program::PmAmm;
use crate::state::{Config, MarketRecord, Tree};
use crate::token::{create_pda_token_account, read_token_account, require_mint, transfer};
use crate::vk;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeParams {
    pub cluster: u8,
    pub guardian: Pubkey,
    pub screening_signer: Pubkey,
    pub min_fee: u64,
    pub max_deposit: u64,
    pub wallet_cap_24h: u64,
    pub tvl_cap: u64,
    pub attestation_max_ttl: i64,
}

/// `None` leaves a field unchanged.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct ConfigUpdate {
    pub guardian: Option<Pubkey>,
    pub screening_signer: Option<Pubkey>,
    pub min_fee: Option<u64>,
    pub max_deposit: Option<u64>,
    pub wallet_cap_24h: Option<u64>,
    pub tvl_cap: Option<u64>,
    pub attestation_max_ttl: Option<i64>,
    /// Requires the account `new_dao_usdc` (validated as the pm-AMM DAO's USDC account).
    pub dao_usdc: Option<Pubkey>,
}

fn require_amounts(min_fee: u64, max_deposit: u64, wallet_cap: u64, tvl_cap: u64, ttl: i64) -> Result<()> {
    require!(min_fee > 0, VeiledError::BadConfig);
    require!(max_deposit > 0 && wallet_cap > 0 && tvl_cap > 0, VeiledError::BadConfig);
    require!(ttl > 0 && ttl <= MAX_ATTESTATION_TTL, VeiledError::BadConfig);
    Ok(())
}

fn require_dao_usdc(acc: &AccountInfo, usdc_mint: &Pubkey) -> Result<()> {
    let t = read_token_account(acc)?;
    require!(t.owner == PMAMM_DAO && t.mint == *usdc_mint, VeiledError::BadConfig);
    Ok(())
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    /// Must be the program's upgrade authority (prevents a front-run `initialize` after deploy).
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + core::mem::size_of::<Tree>(), seeds = [TREE_SEED], bump)]
    pub tree: AccountLoader<'info, Tree>,
    /// CHECK: data-less, system-owned PDA; owns the pool token accounts and signs pm-AMM CPIs.
    #[account(address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: created here as a token account at PDA ["usdc"].
    #[account(mut, address = POOL_USDC_ADDRESS)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: created here as a token account at PDA ["treasury"].
    #[account(mut, address = TREASURY_ADDRESS)]
    pub treasury_usdc: UncheckedAccount<'info>,
    /// CHECK: validated as a classic SPL mint in the handler.
    pub usdc_mint: UncheckedAccount<'info>,
    /// CHECK: validated as a token account of the pm-AMM DAO for `usdc_mint`.
    pub dao_usdc: UncheckedAccount<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ VeiledError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::Veiled>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ VeiledError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(ctx: Context<Initialize>, p: InitializeParams) -> Result<()> {
    require!(
        matches!(p.cluster, CLUSTER_DEVNET | CLUSTER_MAINNET | CLUSTER_LOCALNET),
        VeiledError::BadConfig
    );
    require!(
        setup_allows_cluster(vk::SETUP_LEVEL, vk::VERIFYINGKEY_INSECURE_TEST_SETUP, p.cluster),
        VeiledError::SetupLevelNotAllowed
    );
    require!(p.guardian != Pubkey::default() && p.screening_signer != Pubkey::default(), VeiledError::BadConfig);
    require_amounts(p.min_fee, p.max_deposit, p.wallet_cap_24h, p.tvl_cap, p.attestation_max_ttl)?;
    let a = &ctx.accounts;
    require_mint(&a.usdc_mint)?;
    require_dao_usdc(&a.dao_usdc, &a.usdc_mint.key())?;
    for (acc, seed, bump) in
        [(&a.pool_usdc, POOL_USDC_SEED, POOL_USDC_BUMP), (&a.treasury_usdc, TREASURY_SEED, TREASURY_BUMP)]
    {
        create_pda_token_account(
            &a.admin.to_account_info(),
            &acc.to_account_info(),
            &[seed, &[bump]],
            &a.usdc_mint.to_account_info(),
            &AUTHORITY_ADDRESS,
            &a.system_program.to_account_info(),
            &a.token_program.to_account_info(),
        )?;
    }
    let cfg = &mut ctx.accounts.config;
    cfg.version = CONFIG_VERSION;
    cfg.cluster = p.cluster;
    cfg.bump = ctx.bumps.config;
    cfg.authority_bump = AUTHORITY_BUMP;
    cfg.admin = ctx.accounts.admin.key();
    cfg.pending_admin = Pubkey::default();
    cfg.guardian = p.guardian;
    cfg.screening_signer = p.screening_signer;
    cfg.usdc_mint = ctx.accounts.usdc_mint.key();
    cfg.pmamm_program = ctx.accounts.pm_amm_program.key();
    cfg.dao_usdc = ctx.accounts.dao_usdc.key();
    cfg.tree = ctx.accounts.tree.key();
    cfg.authority = AUTHORITY_ADDRESS;
    cfg.pool_usdc = POOL_USDC_ADDRESS;
    cfg.treasury_usdc = TREASURY_ADDRESS;
    cfg.min_fee = p.min_fee;
    cfg.max_deposit = p.max_deposit;
    cfg.wallet_cap_24h = p.wallet_cap_24h;
    cfg.tvl_cap = p.tvl_cap;
    cfg.tvl = 0;
    cfg.attestation_max_ttl = p.attestation_max_ttl;
    cfg.deposits_paused = false;
    ctx.accounts.tree.load_init()?.init()?;
    emit!(ConfigChanged { field: "initialized".to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: only with `dao_usdc`: validated as the pm-AMM DAO's account for the configured mint.
    pub new_dao_usdc: Option<UncheckedAccount<'info>>,
}

pub fn handle_update_config(ctx: Context<UpdateConfig>, u: ConfigUpdate) -> Result<()> {
    let new_dao = ctx.accounts.new_dao_usdc.as_ref().map(|a| a.to_account_info());
    let cfg = &mut ctx.accounts.config;
    let changed = |f: &str| emit!(ConfigChanged { field: f.to_string() });
    if let Some(g) = u.guardian {
        require!(g != Pubkey::default(), VeiledError::BadConfig);
        cfg.guardian = g;
        changed("guardian");
    }
    if let Some(s) = u.screening_signer {
        require!(s != Pubkey::default(), VeiledError::BadConfig);
        cfg.screening_signer = s;
        changed("screening_signer");
    }
    if let Some(d) = u.dao_usdc {
        let acc = new_dao.ok_or(error!(VeiledError::BadConfig))?;
        require_keys_eq!(acc.key(), d, VeiledError::BadConfig);
        require_dao_usdc(&acc, &cfg.usdc_mint)?;
        cfg.dao_usdc = d;
        changed("dao_usdc");
    }
    if let Some(v) = u.min_fee {
        cfg.min_fee = v;
        changed("min_fee");
    }
    if let Some(v) = u.max_deposit {
        cfg.max_deposit = v;
        changed("max_deposit");
    }
    if let Some(v) = u.wallet_cap_24h {
        cfg.wallet_cap_24h = v;
        changed("wallet_cap_24h");
    }
    if let Some(v) = u.tvl_cap {
        cfg.tvl_cap = v;
        changed("tvl_cap");
    }
    if let Some(v) = u.attestation_max_ttl {
        cfg.attestation_max_ttl = v;
        changed("attestation_max_ttl");
    }
    require_amounts(cfg.min_fee, cfg.max_deposit, cfg.wallet_cap_24h, cfg.tvl_cap, cfg.attestation_max_ttl)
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
    #[account(mut, address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
}

/// Step 2: the proposed key signs to take over.
pub fn handle_accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let cfg = &mut ctx.accounts.config;
    let signer = ctx.accounts.new_admin.key();
    require!(cfg.pending_admin != Pubkey::default() && cfg.pending_admin == signer, VeiledError::NotPendingAdmin);
    cfg.admin = signer;
    cfg.pending_admin = Pubkey::default();
    emit!(ConfigChanged { field: "admin".to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct SetDepositsPaused<'info> {
    pub signer: Signer<'info>,
    #[account(mut, address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
}

/// Guardian or admin. Pauses deposits only: trades, redemptions and withdrawals cannot be paused (§7 A4).
pub fn handle_set_deposits_paused(ctx: Context<SetDepositsPaused>, paused: bool) -> Result<()> {
    let cfg = &mut ctx.accounts.config;
    let s = ctx.accounts.signer.key();
    require!(s == cfg.guardian || s == cfg.admin, VeiledError::NotGuardian);
    cfg.deposits_paused = paused;
    emit!(ConfigChanged { field: if paused { "deposits_paused" } else { "deposits_unpaused" }.to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct SetMarketListed<'info> {
    pub admin: Signer<'info>,
    #[account(address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_RECORD_SEED, record.market.as_ref()], bump = record.bump)]
    pub record: Box<Account<'info, MarketRecord>>,
}

/// Admin: allow or stop new BUYs in one market (SELL / REDEEM are never blocked).
pub fn handle_set_market_listed(ctx: Context<SetMarketListed>, listed: bool) -> Result<()> {
    ctx.accounts.record.listed = listed;
    emit!(ConfigChanged { field: if listed { "market_listed" } else { "market_delisted" }.to_string() });
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub admin: Signer<'info>,
    #[account(address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: the Authority PDA signs the transfer.
    #[account(address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: fixed PDA.
    #[account(mut, address = TREASURY_ADDRESS)]
    pub treasury_usdc: UncheckedAccount<'info>,
    /// CHECK: any USDC token account except the pool's; the token program checks the mint.
    #[account(mut)]
    pub to: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Admin: move Treasury USDC (curated liquidity, creator fees). Never touches Pool USDC.
pub fn handle_withdraw_treasury(ctx: Context<WithdrawTreasury>, amount: u64) -> Result<()> {
    let a = &ctx.accounts;
    require!(a.to.key() != POOL_USDC_ADDRESS && a.to.key() != TREASURY_ADDRESS, VeiledError::BadDestination);
    require!(amount > 0, VeiledError::BadConfig);
    transfer(
        &a.token_program.to_account_info(),
        &a.treasury_usdc.to_account_info(),
        &a.to.to_account_info(),
        &a.authority.to_account_info(),
        amount,
        &[AUTHORITY_SIGNER],
    )?;
    emit!(ConfigChanged { field: "treasury_withdrawn".to_string() });
    Ok(())
}

/// Lamports for the Authority PDA, which pays pm-AMM's rent when it creates curated markets.
pub fn fund_authority<'info>(
    payer: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    lamports: u64,
) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    system_program::transfer(
        CpiContext::new(system.key(), system_program::Transfer { from: payer.clone(), to: authority.clone() }),
        lamports,
    )
}
