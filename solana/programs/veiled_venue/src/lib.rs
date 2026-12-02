//! Veiled Markets on Solana: the native FPMM venue. `execute` is the CPI entry point `veiled` calls for private
//! actions 5–11 (I-1); the public instructions administer the venue and settle markets. The market maker math is
//! `veiled-fpmm`, a reviewed port of the NEAR contract's `math.rs`: nothing here re-implements it.
#![allow(unexpected_cfgs)]
#![allow(clippy::result_large_err)]

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod market_ops;
pub mod state;
pub mod token;
pub mod turbo;

pub use constants::*;
pub use errors::VenueError;
pub use instructions::*;
pub use turbo::instructions::*;
pub use state::{Market, TimelockedUpdate, VenueConfig};

declare_id!("8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos");

#[program]
pub mod veiled_venue {
    use super::*;

    /// Create VenueConfig and the USDC vault. Only the program's upgrade authority may call it (once).
    pub fn initialize(ctx: Context<Initialize>, params: InitializeParams) -> Result<()> {
        instructions::admin::handle_initialize(ctx, params)
    }

    /// Admin: schedule a change of the fee, limit or resolution settings after the timelock.
    pub fn propose_config(ctx: Context<AdminOnly>, update: TimelockedUpdate) -> Result<()> {
        instructions::admin::handle_propose_config(ctx, update)
    }

    /// Admin: apply the pending change once its timelock has passed.
    pub fn apply_config(ctx: Context<AdminOnly>) -> Result<()> {
        instructions::admin::handle_apply_config(ctx)
    }

    /// Admin: drop the pending change.
    pub fn cancel_config(ctx: Context<AdminOnly>) -> Result<()> {
        instructions::admin::handle_cancel_config(ctx)
    }

    /// Admin transfer, step 1 (default pubkey cancels).
    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        instructions::admin::handle_propose_admin(ctx, new_admin)
    }

    /// Admin transfer, step 2: signed by the proposed admin.
    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::admin::handle_accept_admin(ctx)
    }

    /// Guardian or admin: pause or unpause an entry action (never an exit, D-8).
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool, actions: u8) -> Result<()> {
        instructions::admin::handle_set_paused(ctx, paused, actions)
    }

    /// Guardian or admin: replace the guardian.
    pub fn set_guardian(ctx: Context<AdminOnly>, guardian: Pubkey) -> Result<()> {
        instructions::admin::handle_set_guardian(ctx, guardian)
    }

    /// Admin: replace the trading closer (the key that may close a market early).
    pub fn set_trading_closer(ctx: Context<AdminOnly>, closer: Pubkey) -> Result<()> {
        instructions::admin::handle_set_trading_closer(ctx, closer)
    }

    /// Anyone after the close time, or the trading closer early: stop trading on a market.
    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        instructions::resolution::handle_close_market(ctx)
    }

    /// Admin: interim resolution, so Stage 1 markets settle before the vote/committee instructions exist.
    pub fn resolve_admin(ctx: Context<ResolveAdmin>, winner: u8) -> Result<()> {
        instructions::resolution::handle_resolve_admin(ctx, winner)
    }

    /// Anyone, while the market is not resolved: cancel it, which opens refunds.
    pub fn cancel_market(ctx: Context<CancelMarket>) -> Result<()> {
        instructions::resolution::handle_cancel_market(ctx)
    }

    /// Admin: move the market's protocol fees to `to`. The vault is the only source.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, market: Pubkey, amount: u64) -> Result<()> {
        instructions::admin::handle_withdraw_fees(ctx, market, amount)
    }

    /// The CPI entry point of the private actions (I-1). Requires `caller_authority` to sign (V7).
    pub fn execute<'info>(ctx: Context<'info, Execute<'info>>, call: VenueCall) -> Result<()> {
        instructions::execute::handle_execute(ctx, call)
    }

    // --- turbo rounds (src/turbo) ---

    /// Admin: create or replace a symbol's turbo feed (Pyth account, feed id, duration, close window, enabled).
    pub fn set_turbo_feed(ctx: Context<SetTurboFeed>, symbol: String, params: TurboFeedParams) -> Result<()> {
        turbo::instructions::handle_set_turbo_feed(ctx, symbol, params)
    }

    /// Anyone: open `symbol`'s round at `open_ts`, the baseline read from the feed's Pyth account on chain.
    pub fn open_round(ctx: Context<OpenRound>, symbol: String, open_ts: i64) -> Result<()> {
        turbo::instructions::handle_open_round(ctx, symbol, open_ts)
    }

    /// Anyone, inside the close window: settle a round on its Pyth account's price.
    pub fn settle_round(ctx: Context<SettleRound>) -> Result<()> {
        turbo::instructions::handle_settle_round(ctx)
    }

    /// Anyone after the close window, the admin at any time: cancel an unsettled round (stakes refund).
    pub fn cancel_round(ctx: Context<CancelRound>) -> Result<()> {
        turbo::instructions::handle_cancel_round(ctx)
    }

    /// Anyone, once claims are done or timed out: fee pot to Treasury, rent to the opener.
    pub fn close_round(ctx: Context<CloseRound>) -> Result<()> {
        turbo::instructions::handle_close_round(ctx)
    }
}
