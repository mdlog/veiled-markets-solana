//! The public parlay instructions: `init_parlay`, `set_parlay_config`, `set_parlay_risk`, `fund_parlay_pool`,
//! `withdraw_parlay_pool`, `withdraw_parlay_fees` and `set_parlay_leg` (admin), `settle_ticket` and `close_ticket`
//! (anyone). The private actions are in `execute.rs`.
use anchor_lang::prelude::*;

use super::constants::*;
use super::events::{ParlayConfigSet, ParlayLegSet, ParlayPoolChanged, ParlayRiskSet, TicketClosed};
use super::execute::{apply_settlement, settle_legs, settled_event};
use super::math;
use super::state::{ParlayGlobals, Ticket};
use crate::constants::{CONFIG_SEED, MARKET_SEED, TOKEN_PROGRAM_ID, TREASURY_USDC};
use crate::errors::VenueError;
use crate::instructions::resolution::{pull_bond, vault_balance};
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

/// The pool's settings (`init_parlay`, `set_parlay_config`). `Default` is NEAR's `ParlayGlobals::default()` with the
/// pool enabled.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct ParlayParams {
    pub enabled: bool,
    /// Smallest stake (> 0).
    pub min_stake: u64,
    /// Largest payout of one ticket (> 0).
    pub max_payout: u64,
    /// Fee on a won ticket's payout, at most `MAX_FEE_BPS` (10 %). Applies to tickets bought after the change.
    pub fee_bps: u16,
    /// Largest combined odds: above 1× and at most `MAX_COMBINED_ODDS_BPS` (1,000×).
    pub max_combined_odds_bps: u64,
    /// Per-leg payout cap for markets without their own, 1–10,000 bps of the leg's depth.
    pub default_leg_cap_bps: u16,
}

impl Default for ParlayParams {
    fn default() -> Self {
        ParlayParams {
            enabled: true,
            min_stake: DEFAULT_MIN_STAKE,
            max_payout: DEFAULT_MAX_PAYOUT,
            fee_bps: DEFAULT_FEE_BPS,
            max_combined_odds_bps: MAX_COMBINED_ODDS_BPS,
            default_leg_cap_bps: DEFAULT_LEG_CAP_BPS,
        }
    }
}

fn apply_params(g: &mut ParlayGlobals, p: &ParlayParams) -> Result<()> {
    require!(p.min_stake > 0 && p.max_payout > 0, VenueError::BadConfig);
    require!(p.fee_bps <= MAX_FEE_BPS, VenueError::BadConfig);
    require!(
        p.max_combined_odds_bps as u128 > ODDS_PRECISION && p.max_combined_odds_bps <= MAX_COMBINED_ODDS_BPS,
        VenueError::BadConfig
    );
    require!(p.default_leg_cap_bps >= 1 && p.default_leg_cap_bps as u128 <= ODDS_PRECISION, VenueError::BadConfig);
    g.enabled = p.enabled;
    g.min_stake = p.min_stake;
    g.max_payout = p.max_payout;
    g.fee_bps = p.fee_bps;
    g.max_combined_odds_bps = p.max_combined_odds_bps;
    g.default_leg_cap_bps = p.default_leg_cap_bps;
    emit!(ParlayConfigSet {
        enabled: p.enabled,
        min_stake: p.min_stake,
        max_payout: p.max_payout,
        fee_bps: p.fee_bps,
        max_combined_odds_bps: p.max_combined_odds_bps,
        default_leg_cap_bps: p.default_leg_cap_bps,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct InitParlay<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(init, payer = admin, space = 8 + ParlayGlobals::INIT_SPACE, seeds = [PARLAY_SEED], bump)]
    pub globals: Box<Account<'info, ParlayGlobals>>,
    pub system_program: Program<'info, System>,
}

/// Admin, once: creates the parlay globals (empty pool) with `params`.
pub fn handle_init_parlay(ctx: Context<InitParlay>, params: ParlayParams) -> Result<()> {
    let g = &mut ctx.accounts.globals;
    g.bump = ctx.bumps.globals;
    apply_params(g, &params)
}

#[derive(Accounts)]
pub struct SetParlayConfig<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [PARLAY_SEED], bump = globals.bump)]
    pub globals: Box<Account<'info, ParlayGlobals>>,
}

/// Admin: replaces the pool's settings. Open tickets keep their payout and the fee they were bought under.
pub fn handle_set_parlay_config(ctx: Context<SetParlayConfig>, params: ParlayParams) -> Result<()> {
    apply_params(&mut ctx.accounts.globals, &params)
}

/// Admin (`set_parlay_config`'s accounts): the house margin per leg, at most `MAX_LEG_MARGIN_BPS` (20 %), and the
/// aggregate cap per leg market, at most 10,000 bps of its depth (0 = none). Both apply to tickets bought afterwards;
/// a lower cap only stops new buys on a market already above it. A separate instruction, so `set_parlay_config`'s
/// arguments stay as old clients send them.
pub fn handle_set_parlay_risk(ctx: Context<SetParlayConfig>, leg_margin_bps: u16, leg_exposure_cap_bps: u16) -> Result<()> {
    require!(leg_margin_bps <= MAX_LEG_MARGIN_BPS, VenueError::BadConfig);
    require!(leg_exposure_cap_bps as u128 <= ODDS_PRECISION, VenueError::BadConfig);
    let g = &mut ctx.accounts.globals;
    g.leg_margin_bps = leg_margin_bps;
    g.leg_exposure_cap_bps = leg_exposure_cap_bps;
    emit!(ParlayRiskSet { leg_margin_bps, leg_exposure_cap_bps });
    Ok(())
}

#[derive(Accounts)]
pub struct FundParlayPool<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [PARLAY_SEED], bump = globals.bump)]
    pub globals: Box<Account<'info, ParlayGlobals>>,
    /// CHECK: the admin's USDC token account (owner = admin, the venue's mint), checked by `pull_bond`.
    #[account(mut)]
    pub admin_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Admin: moves `amount` USDC from the admin's token account into the vault and books it to the pool (the vault
/// must rise by exactly `amount`).
pub fn handle_fund_parlay_pool(ctx: Context<FundParlayPool>, amount: u64) -> Result<()> {
    require!(amount > 0, VenueError::BelowMinTrade);
    let a = &ctx.accounts;
    pull_bond(
        &a.token_program.to_account_info(),
        &a.admin_usdc.to_account_info(),
        &a.vault.to_account_info(),
        &a.admin.to_account_info(),
        &a.config,
        amount,
    )?;
    let g = &mut ctx.accounts.globals;
    g.pool = g.pool.checked_add(amount).ok_or(error!(VenueError::Overflow))?;
    emit!(ParlayPoolChanged { kind: POOL_FUNDED, amount, pool: g.pool, exposure: g.exposure, fees: g.fees });
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawParlayPool<'info> {
    pub admin: Signer<'info>,
    /// The venue PDA: signs the vault transfer.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [PARLAY_SEED], bump = globals.bump)]
    pub globals: Box<Account<'info, ParlayGlobals>>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: `veiled`'s Treasury USDC and nothing else (F-01, N-10); the mint is checked in the handler.
    #[account(mut, address = TREASURY_USDC @ VenueError::BadTokenAccount)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Pays `amount` from the vault to Treasury USDC and checks the vault fell by exactly it.
fn pay_treasury<'info>(
    a_vault: &AccountInfo<'info>,
    treasury: &AccountInfo<'info>,
    venue: &AccountInfo<'info>,
    tp: &AccountInfo<'info>,
    cfg: &VenueConfig,
    amount: u64,
) -> Result<()> {
    let t = read_token_account(treasury)?;
    require!(t.mint == cfg.usdc_mint, VenueError::BadMint);
    let before = vault_balance(a_vault, cfg)?;
    transfer_from_vault(tp, a_vault, treasury, venue, amount)?;
    let after = vault_balance(a_vault, cfg)?;
    require!(before.checked_sub(after) == Some(amount), VenueError::Transfer);
    Ok(())
}

/// Admin: withdraws `amount` of the pool to `veiled`'s Treasury USDC, only from what is above 110 % of the open
/// exposure (NEAR `ERR_POOL_RESERVED`).
pub fn handle_withdraw_parlay_pool(ctx: Context<WithdrawParlayPool>, amount: u64) -> Result<()> {
    let a = &ctx.accounts;
    let g = &a.globals;
    require!(amount > 0 && amount <= g.pool, VenueError::NothingToWithdraw);
    let left = g.pool - amount;
    require!(
        (left as u128) * ODDS_PRECISION >= (g.exposure as u128) * SAFETY_BPS,
        VenueError::ParlayPoolReserved
    );
    pay_treasury(
        &a.vault.to_account_info(),
        &a.treasury.to_account_info(),
        &a.config.to_account_info(),
        &a.token_program.to_account_info(),
        &a.config,
        amount,
    )?;
    let g = &mut ctx.accounts.globals;
    g.pool = left;
    emit!(ParlayPoolChanged { kind: POOL_WITHDRAWN, amount, pool: g.pool, exposure: g.exposure, fees: g.fees });
    Ok(())
}

/// Admin: sweeps the parlay win fees to `veiled`'s Treasury USDC (the only destination).
pub fn handle_withdraw_parlay_fees(ctx: Context<WithdrawParlayPool>) -> Result<()> {
    let a = &ctx.accounts;
    let amount = a.globals.fees;
    require!(amount > 0, VenueError::NothingToWithdraw);
    pay_treasury(
        &a.vault.to_account_info(),
        &a.treasury.to_account_info(),
        &a.config.to_account_info(),
        &a.token_program.to_account_info(),
        &a.config,
        amount,
    )?;
    let g = &mut ctx.accounts.globals;
    g.fees = 0;
    emit!(ParlayPoolChanged { kind: FEES_WITHDRAWN, amount, pool: g.pool, exposure: g.exposure, fees: 0 });
    Ok(())
}

#[derive(Accounts)]
pub struct SetParlayLeg<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Admin: approves (or withdraws) `market` as a parlay leg, with its own payout cap in bps of its depth (0 = the
/// pool's default). Applies to tickets bought afterwards; open tickets are never affected.
pub fn handle_set_parlay_leg(ctx: Context<SetParlayLeg>, approved: bool, cap_bps: u16) -> Result<()> {
    require!(cap_bps as u128 <= ODDS_PRECISION, VenueError::BadConfig);
    let m = &mut ctx.accounts.market;
    m.parlay_leg = approved;
    m.parlay_leg_cap_bps = cap_bps;
    emit!(ParlayLegSet { market: m.key(), market_id: m.id, approved, cap_bps });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleTicket<'info> {
    /// Anyone (recorded as the actor of the legs' settle events).
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [PARLAY_SEED], bump = globals.bump)]
    pub globals: Box<Account<'info, ParlayGlobals>>,
    #[account(mut, seeds = [TICKET_SEED, ticket.ticket_id.as_ref()], bump = ticket.bump)]
    pub ticket: Box<Account<'info, Ticket>>,
    // remaining_accounts: the ticket's leg markets, in slip order, writable.
}

/// Anyone: settles an ACTIVE ticket from its legs (each advanced on use) and releases what the pool no longer owes
/// it (NEAR `settle_parlay`), and its payout from its legs' aggregate exposure. A lost leg settles it at once;
/// otherwise every leg must be final. Returns nothing to the holder: a won or cancelled ticket is still paid by
/// PARLAY_CLAIM.
pub fn handle_settle_ticket(mut ctx: Context<SettleTicket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let actor = ctx.accounts.signer.key();
    let legs = ctx.remaining_accounts;
    let a = &mut ctx.accounts;
    require!(a.ticket.status == PARLAY_ACTIVE, VenueError::ParlayAlreadySettled);
    let states = settle_legs(&a.config, &a.ticket, legs, now, actor)?;
    let n = a.ticket.n as usize;
    let status = math::settle_status(&states[..n]);
    require!(status != PARLAY_ACTIVE, VenueError::ParlayNotFinal);
    let key = a.ticket.key();
    let (g, t) = (&mut a.globals, &mut a.ticket);
    apply_settlement(g, t, status, now, legs)?;
    emit!(settled_event(key, t, g, &states[..n], 0, 0));
    Ok(())
}

#[derive(Accounts)]
pub struct CloseTicket<'info> {
    #[account(mut, close = payer, seeds = [TICKET_SEED, ticket.ticket_id.as_ref()], bump = ticket.bump)]
    pub ticket: Box<Account<'info, Ticket>>,
    /// CHECK: the ticket's rent payer (the relayer of the buy), who gets the rent back.
    #[account(mut, address = ticket.payer @ VenueError::ParlayBadTicket)]
    pub payer: UncheckedAccount<'info>,
}

/// Anyone, once a ticket owes nothing (claimed, or settled as lost): closes it, the rent back to its payer (T-3).
/// Its id can never come back: it binds the buy's nullifier, which `veiled` has recorded as spent.
pub fn handle_close_ticket(ctx: Context<CloseTicket>) -> Result<()> {
    let t = &ctx.accounts.ticket;
    require!(t.claimed || t.status == PARLAY_LOST, VenueError::ParlayTicketOpen);
    emit!(TicketClosed { ticket: t.key(), asset_id: t.asset_id, status: t.status, rent_to: t.payer });
    Ok(())
}
