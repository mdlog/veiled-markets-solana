//! The private launch actions, run by `execute` (I-1) for `veiled` through turbo's codes (design §4 "Alias").
//! `veiled` derives a note's class from the action and the venue account's id at byte offset 8 only, and a Launch and
//! a Market carry the market id there, so a launch note is `(4, market_id, side)` with no `veiled` change:
//!
//! - **TURBO_BET (12) against a Launch: LAUNCH_PLEDGE.** USDC in (already in the vault), a launch note of the same
//!   amount out. Pausable (`PAUSE_CREATE`); while funding and before the deadline; at least 1 USDC.
//! - **TURBO_CLAIM (13) against a Launch: LAUNCH_WITHDRAW.** Launch units in, as many micro-USDC out, while funding
//!   (before or after the deadline) or cancelled; refused once graduated. Never pausable.
//! - **TURBO_CLAIM (13) against a launched Market: LAUNCH_EXIT** (design §2.4), once the market is final (settled on
//!   use): the note's shares at the result (or the refund ledger, if cancelled) plus its founder LP slice. Never
//!   pausable.
//!
//! Every other account (a TurboRound above all) goes to `execute_turbo` exactly as before, which refuses anything
//! that is not a round.
use anchor_lang::prelude::*;

use super::constants::*;
use super::events::{LaunchExited, LaunchPledged, LaunchWithdrawn};
use super::math;
use super::state::{side_index, Launch};
use crate::constants::{market_address, LP_FOUNDER, PAUSE_CREATE};
use crate::errors::VenueError;
use crate::instructions::execute::{Execute, VenueCall, VenueResult};
use crate::instructions::resolution::settle;
use crate::market_ops;
use crate::parlay::execute::store;
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};
use crate::turbo::ACTION_TURBO_BET;

/// What a turbo-coded call against a launch's accounts does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchAction {
    Pledge,
    Withdraw,
    Exit,
}

/// The launch action a TURBO_BET / TURBO_CLAIM on `acc` stands for: a venue-owned Launch (12 pledges, 13 withdraws),
/// or for 13 a venue-owned Market with a non-zero `launch_lp_rate` (an exit). `None` for any other account: turbo
/// runs as it always has.
pub fn alias_of(acc: &AccountInfo, action: u8) -> Option<LaunchAction> {
    if *acc.owner != crate::ID {
        return None;
    }
    let data = acc.try_borrow_data().ok()?;
    if data.len() < 8 {
        return None;
    }
    if &data[..8] == Launch::DISCRIMINATOR {
        return Some(if action == ACTION_TURBO_BET { LaunchAction::Pledge } else { LaunchAction::Withdraw });
    }
    if action != ACTION_TURBO_BET && &data[..8] == Market::DISCRIMINATOR {
        let m = Market::try_deserialize(&mut &data[..]).ok()?;
        if m.is_launched() {
            return Some(LaunchAction::Exit);
        }
    }
    None
}

/// A launch through owner, discriminator and the PDA of its stored market id and bump (never a raw cast).
pub fn load_launch(acc: &AccountInfo) -> Result<Launch> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::LaunchMismatch);
    let l = Launch::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::LaunchMismatch))?;
    let key = Pubkey::create_program_address(&[LAUNCH_SEED, &l.market_id.to_le_bytes(), &[l.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::LaunchMismatch))?;
    require_keys_eq!(acc.key(), key, VenueError::LaunchMismatch);
    Ok(l)
}

/// A market through owner, discriminator and the PDA of its id.
fn load_market(acc: &AccountInfo) -> Result<Market> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::MarketMismatch);
    let m = Market::try_deserialize(&mut &acc.try_borrow_data()?[..])?;
    require_keys_eq!(acc.key(), market_address(m.id), VenueError::MarketMismatch);
    Ok(m)
}

/// `caller_usdc` must be a USDC token account of `caller` (the source of a pledge, and where a payout goes).
fn require_caller_usdc(ctx: &Context<Execute>, cfg: &VenueConfig) -> Result<()> {
    let t = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(t.owner == ctx.accounts.caller.key() && t.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

fn pay(ctx: &Context<Execute>, cfg: &VenueConfig, amount: u64) -> Result<()> {
    require_caller_usdc(ctx, cfg)?;
    transfer_from_vault(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.caller_usdc.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        amount,
    )
}

/// The launch arm of `execute`'s turbo codes. Returns the I-1 result; the caller checks the vault moved by exactly
/// `usdc_out`.
pub fn execute_launch(ctx: &Context<Execute>, cfg: &VenueConfig, call: &VenueCall, what: LaunchAction, now: i64) -> Result<VenueResult> {
    // As turbo: the proof binds min_output (0) and there are no extra bytes; the side is a market outcome, Yes or No.
    require!(call.min_output == 0 && call.extra.is_empty(), VenueError::BadExtra);
    require!(call.side == LAUNCH_YES || call.side == LAUNCH_NO, VenueError::BadOutcome);
    let acc = ctx.accounts.market.to_account_info();
    if what == LaunchAction::Exit {
        return exit(ctx, cfg, &acc, call, now);
    }
    let mut l = load_launch(&acc)?;
    let result = if what == LaunchAction::Pledge {
        pledge(ctx, cfg, &acc, &mut l, call, now)?
    } else {
        withdraw(ctx, cfg, &acc, &mut l, call)?
    };
    store(&acc, &l)?;
    Ok(result)
}

fn pledge(ctx: &Context<Execute>, cfg: &VenueConfig, acc: &AccountInfo, l: &mut Launch, call: &VenueCall, now: i64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_CREATE), VenueError::Paused);
    require!(l.is_funding(), VenueError::LaunchNotFunding);
    require!(now < l.funding_deadline, VenueError::LaunchExpired);
    let amount = call.amount_in;
    require!(amount >= LAUNCH_MIN_PLEDGE, VenueError::LaunchMinPledge);
    let k = side_index(call.side)?;
    l.pledged[k] = l.pledged[k].checked_add(amount).ok_or(error!(VenueError::Overflow))?;
    // Both sides together must still fit a u64: graduation books them into one market.
    l.total()?;
    l.pledge_count = l.pledge_count.checked_add(1).ok_or(error!(VenueError::Overflow))?;
    require_caller_usdc(ctx, cfg)?;
    emit!(LaunchPledged { launch: acc.key(), side: call.side, amount, pledged: l.pledged });
    Ok(VenueResult { minted: amount, usdc_out: 0 })
}

fn withdraw(ctx: &Context<Execute>, cfg: &VenueConfig, acc: &AccountInfo, l: &mut Launch, call: &VenueCall) -> Result<VenueResult> {
    // Once graduated the note's value is in the market: it exits there when the market is final.
    require!(l.status != LAUNCH_GRADUATED, VenueError::LaunchAlreadyGraduated);
    require!(l.status == LAUNCH_FUNDING || l.status == LAUNCH_CANCELLED, VenueError::LaunchNotFunding);
    let amount = call.amount_in;
    require!(amount > 0, VenueError::BelowMinTrade);
    let k = side_index(call.side)?;
    l.pledged[k] = l.pledged[k].checked_sub(amount).ok_or(error!(VenueError::LaunchOverWithdraw))?;
    pay(ctx, cfg, amount)?;
    emit!(LaunchWithdrawn { launch: acc.key(), side: call.side, amount, pledged: l.pledged });
    Ok(VenueResult { minted: amount, usdc_out: amount })
}

/// Design §2.4: `units` of a side's note hold `pledge_shares(units)` shares of that outcome and `pledge_lp(units,
/// rate)` founder LP units. Each part is paid through the market's own exit (redeem or refund, then the founder LP
/// withdrawal), skipped when it would pay 0 (those refuse a zero payout): the floors leave the dust in the market.
fn exit(ctx: &Context<Execute>, cfg: &VenueConfig, acc: &AccountInfo, call: &VenueCall, now: i64) -> Result<VenueResult> {
    let mut m = load_market(acc)?;
    require!(m.is_launched(), VenueError::MarketMismatch);
    let units = call.amount_in;
    require!(units > 0, VenueError::BelowMinTrade);
    // Settle on use (N-22): an exit pays only on a final market, without a crank first.
    settle(&mut m, cfg, now, ctx.accounts.caller.key(), acc.key())?;
    require!(m.is_final(), VenueError::NotFinal);
    if m.is_resolved() {
        // Winners claim first (`winner_claim_priority`): the LP part waits for the window, so the whole exit does.
        require!(now >= m.resolved_at.saturating_add(cfg.winner_claim_priority), VenueError::LaunchExitTooEarly);
    }
    let side = call.side;
    let k = side_index(side)?;
    let shares = math::pledge_shares(units);
    let lp = math::pledge_lp(units, m.launch_lp_rate[k]);
    let shares_paid = if shares == 0 {
        0
    } else if m.is_resolved() {
        if side == m.winner {
            market_ops::redeem(&mut m, side, shares)?
        } else {
            0
        }
    } else {
        let refund = veiled_fpmm::refund_pro_rata(shares as u128, m.outcome_collateral[k] as u128, m.outcome_shares[k] as u128)
            .map_err(market_ops::fpmm_err)?;
        if refund == 0 {
            0
        } else {
            market_ops::refund(&mut m, side, shares)?
        }
    };
    let lp_paid = if lp == 0 {
        0
    } else {
        let pool = if m.is_resolved() { m.lp_pool_resolved()? } else { m.lp_pool_cancelled() };
        let (regular, extra) = market_ops::lp_withdraw_split(&m, LP_FOUNDER, lp, pool)?;
        if regular == 0 && extra == 0 {
            0
        } else {
            let resolved_at = m.resolved_at;
            market_ops::lp_withdraw(&mut m, LP_FOUNDER, lp, 0, now, resolved_at, cfg.winner_claim_priority)?
        }
    };
    let total = shares_paid.checked_add(lp_paid).ok_or(error!(VenueError::Overflow))?;
    require!(total > 0, VenueError::BelowMinTrade);
    store(acc, &m)?;
    pay(ctx, cfg, total)?;
    emit!(LaunchExited { market: acc.key(), side, units, shares_paid, lp_paid });
    Ok(VenueResult { minted: total, usdc_out: total })
}
