//! Market registration (ARCHITECTURE §5.2) and settlement of the pool's position.
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VeiledError;
use crate::events::{MarketRegistered, Settled};
use crate::pm_amm;
use crate::pm_amm::program::PmAmm;
use crate::pmamm::{claim_winnings, read_market, MarketCpi, PMAMM_MARKET_SEED};
use crate::state::{Config, MarketRecord};
use crate::token::{amount_or_zero, create_pda_token_account, read_token_account};

#[derive(Accounts)]
pub struct RegisterMarket<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: validated in the handler as a live pm-AMM market of the configured collateral.
    pub market: UncheckedAccount<'info>,
    #[account(
        init, payer = payer, space = 8 + MarketRecord::INIT_SPACE,
        seeds = [MARKET_RECORD_SEED, market.key().as_ref()], bump
    )]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: created here (pm-AMM `swap` needs both outcome accounts to exist).
    #[account(mut, seeds = [POSITION_SEED, market.key().as_ref(), &[YES]], bump)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: created here.
    #[account(mut, seeds = [POSITION_SEED, market.key().as_ref(), &[NO]], bump)]
    pub pool_no: UncheckedAccount<'info>,
    /// CHECK: compared with the market data.
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: compared with the market data.
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub struct Registration<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub config: &'a Config,
    pub market: &'a AccountInfo<'info>,
    pub pool_yes: &'a AccountInfo<'info>,
    pub pool_no: &'a AccountInfo<'info>,
    pub pool_yes_bump: u8,
    pub pool_no_bump: u8,
    pub yes_mint: &'a AccountInfo<'info>,
    pub no_mint: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
}

/// Checks a pm-AMM market and creates the pool's YES/NO accounts; fills `record`. Shared by `register_market`
/// and `create_curated_market`.
pub fn register(r: Registration, record: &mut MarketRecord, record_bump: u8) -> Result<()> {
    let m = read_market(r.market)?;
    // pm-AMM keeps every market at the canonical PDA of its id, so market <-> market_id is one-to-one; notes bind
    // the id (asset), so this check is what stops two records sharing one id.
    let (canonical, _) =
        Pubkey::find_program_address(&[PMAMM_MARKET_SEED, &m.market_id.to_le_bytes()], &pm_amm::ID);
    require_keys_eq!(canonical, r.market.key(), VeiledError::BadMarket);
    require_keys_eq!(m.collateral_mint, r.config.usdc_mint, VeiledError::BadMarket);
    require!(!m.resolved, VeiledError::MarketResolved);
    require!(m.end_ts > Clock::get()?.unix_timestamp, VeiledError::MarketEnded);
    require_keys_eq!(m.yes_mint, r.yes_mint.key(), VeiledError::BadMarket);
    require_keys_eq!(m.no_mint, r.no_mint.key(), VeiledError::BadMarket);
    let mk = r.market.key();
    for (acc, mint, side, bump) in [(r.pool_yes, r.yes_mint, YES, r.pool_yes_bump), (r.pool_no, r.no_mint, NO, r.pool_no_bump)] {
        create_pda_token_account(
            r.payer,
            acc,
            &[POSITION_SEED, mk.as_ref(), &[side], &[bump]],
            mint,
            &AUTHORITY_ADDRESS,
            r.system_program,
            r.token_program,
        )?;
    }
    record.market = mk;
    record.market_id = m.market_id;
    record.yes_mint = m.yes_mint;
    record.no_mint = m.no_mint;
    record.pool_yes = r.pool_yes.key();
    record.pool_no = r.pool_no.key();
    record.curated = m.authority == AUTHORITY_ADDRESS;
    // F-05: an external market's creator controls its liquidity and resolution, so it is unlisted (no BUYs) until
    // the admin reviews and lists it. Curated markets (Authority-owned) are listed at creation.
    record.listed = record.curated;
    record.settled = false;
    record.winning_side = 0;
    record.bump = record_bump;
    emit!(MarketRegistered { market: mk, market_id: m.market_id, curated: record.curated });
    Ok(())
}

/// Anyone (payer): registers a pm-AMM binary market for private trading.
pub fn handle_register_market(mut ctx: Context<RegisterMarket>) -> Result<()> {
    let a = &mut ctx.accounts;
    let (payer, market) = (a.payer.to_account_info(), a.market.to_account_info());
    let (pool_yes, pool_no) = (a.pool_yes.to_account_info(), a.pool_no.to_account_info());
    let (yes_mint, no_mint) = (a.yes_mint.to_account_info(), a.no_mint.to_account_info());
    let (system_program, token_program) = (a.system_program.to_account_info(), a.token_program.to_account_info());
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
        system_program: &system_program,
        token_program: &token_program,
    };
    register(reg, &mut a.record, ctx.bumps.record)
}

/// Claims the pool's whole position in a resolved market (pm-AMM `claim_winnings`) and marks the record settled.
/// Returns the `Settled` event for the caller to emit (`emit_cpi!`). Used by `settle` and lazily by the first REDEEM.
pub fn settle_pool(record: &mut MarketRecord, m: &MarketCpi) -> Result<Settled> {
    require!(!record.settled, VeiledError::AlreadySettled);
    require_keys_eq!(record.market, m.market.key(), VeiledError::MarketMismatch);
    let view = read_market(m.market)?;
    require!(view.resolved, VeiledError::NotResolved);
    let winner = view.winning_side;
    require!(winner == YES || winner == NO, VeiledError::NotResolved);
    let yes = amount_or_zero(m.pool_yes)?;
    let no = amount_or_zero(m.pool_no)?;
    let usdc0 = read_token_account(m.pool_usdc)?.amount;
    if yes > 0 || no > 0 {
        claim_winnings(m)?;
    }
    let got = read_token_account(m.pool_usdc)?.amount.checked_sub(usdc0).ok_or(error!(VeiledError::AccountingMismatch))?;
    require!(got == if winner == YES { yes } else { no }, VeiledError::AccountingMismatch);
    record.settled = true;
    record.winning_side = winner;
    Ok(Settled { market: record.market, winning_side: winner, amount: got })
}

#[event_cpi]
#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_RECORD_SEED, market.key().as_ref()], bump = record.bump)]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: Authority PDA; writable because pm-AMM marks its signer `mut` (receives the closed accounts' rent).
    #[account(mut, address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: fixed PDA.
    #[account(mut, address = POOL_USDC_ADDRESS)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: pinned by the record.
    #[account(mut, address = record.pool_yes @ VeiledError::MarketMismatch)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: pinned by the record.
    #[account(mut, address = record.pool_no @ VeiledError::MarketMismatch)]
    pub pool_no: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: pinned by the record seeds; pm-AMM validates it.
    pub market: UncheckedAccount<'info>,
    /// CHECK: must be the configured collateral; pm-AMM validates it against the market.
    #[account(address = config.usdc_mint @ VeiledError::MarketMismatch)]
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: pinned by the record.
    #[account(mut, address = record.yes_mint @ VeiledError::MarketMismatch)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: pinned by the record.
    #[account(mut, address = record.no_mint @ VeiledError::MarketMismatch)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it (`has_one = vault`).
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Anyone: after pm-AMM resolution, claims the pool's whole position once.
pub fn handle_settle(ctx: Context<Settle>) -> Result<()> {
    let a = &ctx.accounts;
    let auth = a.authority.to_account_info();
    let market = a.market.to_account_info();
    let mint = a.collateral_mint.to_account_info();
    let ym = a.yes_mint.to_account_info();
    let nm = a.no_mint.to_account_info();
    let vault = a.market_vault.to_account_info();
    let pu = a.pool_usdc.to_account_info();
    let py = a.pool_yes.to_account_info();
    let pn = a.pool_no.to_account_info();
    let tp = a.token_program.to_account_info();
    let m = MarketCpi {
        authority: &auth,
        market: &market,
        collateral_mint: &mint,
        yes_mint: &ym,
        no_mint: &nm,
        vault: &vault,
        pool_usdc: &pu,
        pool_yes: &py,
        pool_no: &pn,
        token_program: &tp,
    };
    let ev = settle_pool(&mut ctx.accounts.record, &m)?;
    emit_cpi!(ev);
    Ok(())
}
