//! Closing trading, interim resolution and cancellation (Stage 1). The bonded vote, dispute and committee
//! instructions of NEAR-PORT §2.5 (N-19…N-23) write the same `Market` fields this module already keeps
//! (`bonds`, `total_bonded`, `total_voters`, `voting_deadline`, `dispute_deadline`, `voted_outcome`) and move
//! `status` through STATUS_PENDING_RESOLUTION → STATUS_PENDING_FINALIZATION → (STATUS_DISPUTED) → STATUS_RESOLVED.
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{Cancelled, Resolved};
use crate::state::{Market, VenueConfig};

#[derive(Accounts)]
pub struct CloseMarket<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Anyone once the close time has passed; before it, only the trading closer (the key `VenueConfig` names),
/// which is NEAR's `close_trading`.
pub fn handle_close_market(ctx: Context<CloseMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.market;
    require!(m.status == STATUS_ACTIVE, VenueError::AlreadyClosed);
    if now < m.close_ts {
        require_keys_eq!(ctx.accounts.signer.key(), ctx.accounts.config.trading_closer, VenueError::NotTradingCloser);
        m.close_ts = now;
        m.resolution_flags |= FLAG_EARLY_CLOSE;
    }
    m.status = STATUS_CLOSED;
    Ok(())
}

#[derive(Accounts)]
pub struct ResolveAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Admin: the interim resolution of Stage 1 (the bonded vote replaces it). Trading must be over: closed, or past
/// the close time.
pub fn handle_resolve_admin(ctx: Context<ResolveAdmin>, winner: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.market;
    require!(!m.is_resolved() && !m.is_cancelled(), VenueError::AlreadyWon);
    require!(m.status == STATUS_CLOSED || now >= m.close_ts, VenueError::TradingOpen);
    require!(winner >= 1 && winner <= m.n, VenueError::BadOutcome);
    m.status = STATUS_RESOLVED;
    m.winner = winner;
    m.resolved_at = now;
    m.tally_finalized = true;
    m.voted_outcome = winner;
    m.resolution_flags |= FLAG_RESOLVED_BY_ADMIN;
    emit!(Resolved { market: crate::constants::market_address(m.id), winner, by: 1 });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelMarket<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Opens refunds. The admin may do it any time before a winner is set; anyone may once the resolution deadline
/// has passed (a market nobody resolved has no other way out, NEAR's clock rule).
pub fn handle_cancel_market(ctx: Context<CancelMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let signer = ctx.accounts.signer.key();
    let is_admin = signer == ctx.accounts.config.admin;
    let m = &mut ctx.accounts.market;
    require!(!m.is_resolved(), VenueError::CannotCancel);
    require!(!m.is_cancelled(), VenueError::CannotCancel);
    let allowed = is_admin || now > m.resolution_deadline;
    require!(allowed, VenueError::NotAdmin);
    m.status = STATUS_CANCELLED;
    emit!(Cancelled { market: crate::constants::market_address(m.id) });
    Ok(())
}
