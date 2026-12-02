//! Curated markets: Veiled creates pm-AMM markets with the Authority PDA as `market.authority`, seeds them with
//! Treasury liquidity, and resolves them under admin (multisig) control (ARCHITECTURE §5.2, PRD F10).
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VeiledError;
use crate::instructions::admin::fund_authority;
use crate::instructions::market::{register, Registration};
use crate::pm_amm;
use crate::pm_amm::program::PmAmm;
use crate::pmamm::resolve_market;
use crate::state::{Config, MarketRecord};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CuratedMarketParams {
    /// pm-AMM market id (the market PDA is `["market", id LE]` in pm-AMM); must be unused.
    pub market_id: u64,
    pub end_ts: i64,
    /// Market title (pm-AMM limit: 64 bytes).
    pub name: String,
    pub initial_price_bps: u16,
    /// Treasury USDC moved into the market as liquidity (pm-AMM `deposit_liquidity`).
    pub liquidity: u64,
    /// Lamports sent from the admin to the Authority PDA, which pays pm-AMM's rent for the new accounts.
    pub authority_funding: u64,
}

#[derive(Accounts)]
pub struct CreateCuratedMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: Authority PDA: pm-AMM market authority, rent payer and LP.
    #[account(mut, address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: fixed PDA; source of the liquidity.
    #[account(mut, address = TREASURY_ADDRESS)]
    pub treasury_usdc: UncheckedAccount<'info>,
    /// CHECK: created by pm-AMM at `["market", market_id]`; validated after the CPI.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    #[account(
        init, payer = admin, space = 8 + MarketRecord::INIT_SPACE,
        seeds = [MARKET_RECORD_SEED, market.key().as_ref()], bump
    )]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: created here after the market exists.
    #[account(mut, seeds = [POSITION_SEED, market.key().as_ref(), &[YES]], bump)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: created here after the market exists.
    #[account(mut, seeds = [POSITION_SEED, market.key().as_ref(), &[NO]], bump)]
    pub pool_no: UncheckedAccount<'info>,
    /// CHECK: the configured collateral.
    #[account(address = config.usdc_mint @ VeiledError::BadMarket)]
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: created by pm-AMM (seeds checked by pm-AMM).
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: created by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: created by pm-AMM.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Metaplex metadata of the YES mint (created by pm-AMM via Metaplex).
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: Metaplex metadata of the NO mint.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: pm-AMM LP position of the Authority (`["lp", market, authority]`, created by pm-AMM).
    #[account(mut)]
    pub lp_position: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: Metaplex Token Metadata.
    #[account(address = METADATA_PROGRAM_ID)]
    pub token_metadata_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: rent sysvar (pm-AMM `initialize_market` takes it).
    #[account(address = RENT_SYSVAR_ID)]
    pub rent: UncheckedAccount<'info>,
}

/// Admin: CPI pm-AMM `initialize_market` (authority = Authority PDA) + `deposit_liquidity` from Treasury, then
/// register the market with `curated = true`.
pub fn handle_create_curated_market(mut ctx: Context<CreateCuratedMarket>, p: CuratedMarketParams) -> Result<()> {
    require!(p.liquidity > 0, VeiledError::BadConfig);
    let a = &mut ctx.accounts;
    let authority = a.authority.to_account_info();
    let system = a.system_program.to_account_info();
    let token = a.token_program.to_account_info();
    fund_authority(&a.admin.to_account_info(), &authority, &system, p.authority_funding)?;

    pm_amm::cpi::initialize_market(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::InitializeMarket {
                authority: authority.clone(),
                market: a.market.to_account_info(),
                collateral_mint: a.collateral_mint.to_account_info(),
                yes_mint: a.yes_mint.to_account_info(),
                no_mint: a.no_mint.to_account_info(),
                vault: a.vault.to_account_info(),
                yes_metadata: a.yes_metadata.to_account_info(),
                no_metadata: a.no_metadata.to_account_info(),
                token_metadata_program: a.token_metadata_program.to_account_info(),
                system_program: system.clone(),
                token_program: token.clone(),
                rent: a.rent.to_account_info(),
            },
            &[AUTHORITY_SIGNER],
        ),
        p.market_id,
        p.end_ts,
        p.name,
        p.initial_price_bps,
    )?;
    pm_amm::cpi::deposit_liquidity(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::DepositLiquidity {
                signer: authority.clone(),
                market: a.market.to_account_info(),
                collateral_mint: a.collateral_mint.to_account_info(),
                vault: a.vault.to_account_info(),
                user_collateral: a.treasury_usdc.to_account_info(),
                lp_position: a.lp_position.to_account_info(),
                system_program: system.clone(),
                token_program: token.clone(),
            },
            &[AUTHORITY_SIGNER],
        ),
        p.liquidity,
    )?;

    let (payer, market) = (a.admin.to_account_info(), a.market.to_account_info());
    let (pool_yes, pool_no) = (a.pool_yes.to_account_info(), a.pool_no.to_account_info());
    let (yes_mint, no_mint) = (a.yes_mint.to_account_info(), a.no_mint.to_account_info());
    let reg = Registration {
        payer: &payer,
        config: &a.config,
        market: &market,
        pool_yes: &pool_yes,
        pool_no: &pool_no,
        pool_yes_bump: ctx.bumps.pool_yes,
        pool_no_bump: ctx.bumps.pool_no,
        yes_mint: &yes_mint,
        no_mint: &no_mint,
        system_program: &system,
        token_program: &token,
    };
    register(reg, &mut a.record, ctx.bumps.record)?;
    require!(a.record.curated, VeiledError::NotCurated);
    Ok(())
}

#[derive(Accounts)]
pub struct ResolveCuratedMarket<'info> {
    pub admin: Signer<'info>,
    #[account(address = CONFIG_ADDRESS, has_one = admin @ VeiledError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [MARKET_RECORD_SEED, market.key().as_ref()], bump = record.bump)]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: Authority PDA = the market's pm-AMM authority.
    #[account(address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: pinned by the record seeds; pm-AMM checks authority and expiry.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
}

/// Admin: CPI pm-AMM `resolve_market(side)` for a curated market after its end time (side 1 = YES, 2 = NO).
pub fn handle_resolve_curated_market(ctx: Context<ResolveCuratedMarket>, side: u8) -> Result<()> {
    require!(ctx.accounts.record.curated, VeiledError::NotCurated);
    require!(side == YES || side == NO, VeiledError::BadSide);
    resolve_market(&ctx.accounts.authority.to_account_info(), &ctx.accounts.market.to_account_info(), side)
}
