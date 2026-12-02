//! Closing trading (N-18), the admin's resolution (the one admin path to a winner) and cancellation, plus the
//! helpers every resolution instruction shares: `settle` (run `advance`, emit what it did) and the USDC moves of
//! bonds. The vote, dispute and claim instructions are in `votes.rs`, the committee's in `committee.rs`.
use anchor_lang::prelude::*;

use crate::advance::{self, Settled};
use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{Cancelled, EarlyCloseSet, Escalated, Resolved, TradingClosed, VotesCounted};
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from, transfer_from_vault};

/// Emits the events of one `advance` pass on `market` (key `key`), triggered by `actor`.
pub fn emit_settled(key: Pubkey, m: &Market, fx: &Settled, cfg: &VenueConfig, actor: Pubkey) {
    if let Some(outcome) = fx.counted {
        emit!(VotesCounted {
            market: key,
            outcome,
            total_voters: m.total_voters,
            total_bonded: m.total_bonded,
            dispute_deadline: m.dispute_deadline,
        });
    }
    if let Some(reason) = fx.escalated {
        emit!(Escalated {
            market: key,
            actor,
            reason,
            escalated_at: m.escalated_at,
            committee_deadline: m.escalated_at.saturating_add(cfg.disputed_timeout),
        });
    }
    if let Some(winner) = fx.resolved {
        emit!(Resolved {
            market: key,
            winner,
            by: fx.by,
            actor,
            resolved_at: m.resolved_at,
            slashed: fx.slashed,
            slashed_to_fees: fx.slashed_to_fees,
            resolver_reward: fx.resolver_reward,
        });
    }
    if let Some(reason) = fx.cancelled {
        emit!(Cancelled { market: key, actor, reason });
    }
}

/// Settle on use (N-22): writes every stage the clock has reached into `m` and emits it.
pub fn settle(m: &mut Market, cfg: &VenueConfig, now: i64, actor: Pubkey, key: Pubkey) -> Result<Settled> {
    let fx = advance::advance(m, cfg, now)?;
    emit_settled(key, m, &fx, cfg, actor);
    Ok(fx)
}

/// The vault's balance, after checking it is the venue's USDC vault.
pub fn vault_balance(vault: &AccountInfo, cfg: &VenueConfig) -> Result<u64> {
    let t = read_token_account(vault)?;
    require!(t.owner == VENUE_ADDRESS && t.mint == cfg.usdc_mint, VenueError::BadVault);
    Ok(t.amount)
}

/// `acc` must be a USDC token account of `owner` (the bond's source, or where a claim pays).
pub fn require_usdc_of(acc: &AccountInfo, owner: &Pubkey, cfg: &VenueConfig) -> Result<()> {
    let t = read_token_account(acc)?;
    require!(t.owner == *owner && t.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

/// Moves a bond of `amount` from `from` (signed by `owner`) into the vault, and checks the vault rose by exactly it.
pub fn pull_bond<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    cfg: &VenueConfig,
    amount: u64,
) -> Result<()> {
    require_usdc_of(from, owner.key, cfg)?;
    let before = vault_balance(vault, cfg)?;
    transfer_from(token_program, from, vault, owner, amount)?;
    let after = vault_balance(vault, cfg)?;
    require!(after == before.checked_add(amount).ok_or(error!(VenueError::Overflow))?, VenueError::Transfer);
    Ok(())
}

/// Pays `amount` from the vault (signed by the venue PDA, `venue`) to `to`, a USDC account of `owner`, and checks
/// the vault fell by exactly it.
pub fn pay_from_vault<'info>(
    token_program: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    venue: &AccountInfo<'info>,
    owner: &Pubkey,
    cfg: &VenueConfig,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    require_keys_eq!(venue.key(), VENUE_ADDRESS, VenueError::BadConfig);
    require_usdc_of(to, owner, cfg)?;
    let before = vault_balance(vault, cfg)?;
    transfer_from_vault(token_program, vault, to, venue, amount)?;
    let after = vault_balance(vault, cfg)?;
    require!(after == before.checked_sub(amount).ok_or(error!(VenueError::Overflow))?, VenueError::Transfer);
    Ok(())
}

// ------------------------------------------------------------------------------------------ closing (N-18)

#[derive(Accounts)]
pub struct CloseMarket<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Who may end trading before the close time: the admin on any open market (NEAR's owner), the trading closer on a
/// market the admin has not withdrawn from early close (`set_early_close`).
fn may_close_early(cfg: &VenueConfig, m: &Market, signer: &Pubkey) -> bool {
    *signer == cfg.admin
        || (cfg.trading_closer != Pubkey::default()
            && *signer == cfg.trading_closer
            && m.resolution_flags & FLAG_EARLY_CLOSE_OFF == 0)
}

/// Ends trading now (before `close_ts`): the close time moves to now, so resolution can start at once.
fn close_early(m: &mut Market, key: Pubkey, now: i64, by: Pubkey, evidence: String) {
    let previous = m.close_ts;
    m.close_ts = now;
    m.status = STATUS_CLOSED;
    m.resolution_flags |= FLAG_EARLY_CLOSE;
    emit!(TradingClosed { market: key, by, previous_close_ts: previous, close_ts: now, evidence });
}

/// Anyone once the close time has passed; before it, the admin or the trading closer (the same rule as
/// `close_trading`, without evidence).
pub fn handle_close_market(ctx: Context<CloseMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let signer = ctx.accounts.signer.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    settle(m, cfg, now, signer, key)?;
    require!(m.status == STATUS_ACTIVE, VenueError::AlreadyClosed);
    if now < m.close_ts {
        require!(may_close_early(cfg, m, &signer), VenueError::NotTradingCloser);
        close_early(m, key, now, signer, String::new());
    }
    m.status = STATUS_CLOSED;
    Ok(())
}

/// NEAR `close_trading`: ends trading on an open market now, for a market decided before its close time, so nobody
/// bets on a known result. The admin may close any open market; the trading closer one the admin has not withdrawn
/// from early close. It works paused or not. `evidence` (≤ 300 bytes) links the reasoning and is only logged.
pub fn handle_close_trading(ctx: Context<CloseMarket>, evidence: String) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(evidence.len() <= MAX_EVIDENCE, VenueError::EvidenceTooLong);
    let signer = ctx.accounts.signer.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    settle(m, cfg, now, signer, key)?;
    require!(may_close_early(cfg, m, &signer), VenueError::NotTradingCloser);
    // Only an open market, and the close time only moves earlier: trading that already ended stays as it is.
    require!(m.status == STATUS_ACTIVE && now < m.close_ts, VenueError::AlreadyClosed);
    close_early(m, key, now, signer, evidence);
    Ok(())
}

#[derive(Accounts)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// NEAR `set_early_close`, admin only: opens a market to (or withdraws it from) an early close by the trading
/// closer. Markets start open to it (the Stage 1 rule every deployed market already has); the admin withdraws a
/// market whose source it has not vetted. The admin itself may close any open market.
pub fn handle_set_early_close(ctx: Context<AdminMarket>, allowed: bool) -> Result<()> {
    let key = ctx.accounts.market.key();
    let m = &mut ctx.accounts.market;
    if allowed {
        m.resolution_flags &= !FLAG_EARLY_CLOSE_OFF;
    } else {
        m.resolution_flags |= FLAG_EARLY_CLOSE_OFF;
    }
    emit!(EarlyCloseSet { market: key, allowed });
    Ok(())
}

// ------------------------------------------------------------------------------------------ the admin's resolution

#[derive(Accounts)]
pub struct ResolveAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// `admin_resolve` (and its Stage 1 name `resolve_admin`: one handler, so one admin path to a winner). Two cases:
/// - NEAR `governance_resolve`: the committee decided a dispute; the admin writes exactly that decision.
/// - A market nobody bonded a vote on, once trading is over (Stage 1's curated resolution: the AI proposes, the
///   admin resolves). Once a bonded vote has started, only the vote, a dispute or the committee decide.
///
/// Both set the winner through `advance::resolve`, the path the vote and the committee use.
pub fn handle_admin_resolve(ctx: Context<ResolveAdmin>, winner: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let admin = ctx.accounts.admin.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    if m.status == STATUS_DISPUTED && m.resolution_flags & FLAG_COMMITTEE_FINALIZED != 0 {
        require!(winner == m.committee_outcome, VenueError::BadOutcome);
        let fx = settle(m, cfg, now, admin, key)?;
        require!(fx.resolved == Some(winner), VenueError::WrongStage);
        return Ok(());
    }
    settle(m, cfg, now, admin, key)?;
    require!(!m.is_final(), VenueError::AlreadyWon);
    require!(m.trading_over(now), VenueError::TradingOpen);
    require!(m.total_voters == 0, VenueError::VoteInProgress);
    require!(winner >= 1 && winner <= m.n, VenueError::BadOutcome);
    let mut fx = Settled::default();
    advance::resolve(m, cfg, winner, BY_ADMIN, now, &mut fx)?;
    m.voted_outcome = winner;
    m.resolution_flags |= FLAG_RESOLVED_BY_ADMIN;
    emit_settled(key, m, &fx, cfg, admin);
    Ok(())
}

// ------------------------------------------------------------------------------------------ cancellation

#[derive(Accounts)]
pub struct CancelMarket<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Opens refunds. Anyone gets what the clock already decided (a market past its resolution deadline without a
/// counted vote, or a dispute the committee left undecided: `advance` cancels it). Otherwise only the admin, and only
/// before a bonded vote has started: a vote in progress, a voted outcome and a dispute are never cancelled by hand
/// (T-2).
pub fn handle_cancel_market(ctx: Context<CancelMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let signer = ctx.accounts.signer.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let is_admin = signer == cfg.admin;
    let m = &mut ctx.accounts.market;
    if settle(m, cfg, now, signer, key)?.cancelled.is_some() {
        return Ok(());
    }
    require!(!m.is_final(), VenueError::CannotCancel);
    require!(is_admin, VenueError::NotAdmin);
    require!(m.total_voters == 0, VenueError::VoteInProgress);
    m.status = STATUS_CANCELLED;
    emit!(Cancelled { market: key, actor: signer, reason: CANCEL_BY_ADMIN });
    Ok(())
}
