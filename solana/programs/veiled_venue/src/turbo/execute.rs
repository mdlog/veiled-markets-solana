//! The private turbo actions, run by `execute` (I-1) for `veiled`:
//!
//! - **TURBO_BET (12)**: USDC in (already in the vault), a kind-4 note `(4, round.asset_id, side)` out. Pausable
//!   (`PAUSE_TURBO`); refused from `betting_deadline` on. The 0.5 % fee goes to the round's fee pot; `minted` is the
//!   net stake.
//! - **TURBO_CLAIM (13)**: a kind-4 note in, USDC out: `stake × payout_pool / winning_stake` (floored) to a winner,
//!   the stake back on a cancelled round, nothing to a loser. Never pausable.
use anchor_lang::prelude::*;

use super::constants::*;
use super::events::{TurboBet, TurboClaimed};
use super::state::TurboRound;
use crate::constants::PAUSE_TURBO;
use crate::errors::VenueError;
use crate::instructions::execute::{Execute, VenueCall, VenueResult};
use crate::state::VenueConfig;
use crate::token::{read_token_account, transfer_from_vault};

/// Loads a round through its owner and discriminator (never a raw cast) and checks it is the PDA of its id.
fn load_round(acc: &AccountInfo) -> Result<TurboRound> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::TurboRoundMismatch);
    let r = TurboRound::try_deserialize(&mut &acc.try_borrow_data()?[..])?;
    let key = Pubkey::create_program_address(&[ROUND_SEED, &r.round_id, &[r.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::TurboRoundMismatch))?;
    require_keys_eq!(acc.key(), key, VenueError::TurboRoundMismatch);
    require!(r.asset_id == asset_id(&r.round_id), VenueError::TurboRoundMismatch);
    Ok(r)
}

/// The caller's USDC account: a token account of the venue's mint owned by `caller` (where a payout goes).
fn require_caller_usdc(ctx: &Context<Execute>, cfg: &VenueConfig) -> Result<()> {
    let t = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(t.owner == ctx.accounts.caller.key() && t.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

/// Turbo's arm of `execute`. Returns the I-1 result; the caller checks the vault moved by exactly `usdc_out`.
pub fn execute_turbo(ctx: &Context<Execute>, cfg: &VenueConfig, call: &VenueCall, now: i64) -> Result<VenueResult> {
    // The proof binds `min_output` (0 for both, NEAR-PORT §2.2) and turbo takes no extra bytes.
    require!(call.min_output == 0 && call.extra.is_empty(), VenueError::BadExtra);
    require!(call.side == UP || call.side == DOWN, VenueError::BadOutcome);
    let acc = ctx.accounts.market.to_account_info();
    let mut r = load_round(&acc)?;
    let result = if call.action == ACTION_TURBO_BET {
        bet(ctx, cfg, &mut r, call, now)?
    } else {
        claim(ctx, cfg, &mut r, call)?
    };
    let mut data = acc.try_borrow_mut_data()?;
    let mut w = &mut data[..];
    r.try_serialize(&mut w)?;
    Ok(result)
}

fn bet(ctx: &Context<Execute>, cfg: &VenueConfig, r: &mut TurboRound, call: &VenueCall, now: i64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_TURBO), VenueError::Paused);
    require!(r.is_active(), VenueError::TurboRoundNotActive);
    require!(now < r.betting_deadline, VenueError::TurboBettingClosed);
    let amount = call.amount_in;
    require!(amount >= MIN_TRADE, VenueError::BelowMinTrade);
    let fee = bet_fee(amount);
    let stake = amount.checked_sub(fee).ok_or(error!(VenueError::Overflow))?;
    require!(stake > 0, VenueError::BelowMinTrade);
    if call.side == UP {
        r.pool_up = r.pool_up.checked_add(stake).ok_or(error!(VenueError::Overflow))?;
        r.bets_up = r.bets_up.checked_add(1).ok_or(error!(VenueError::Overflow))?;
    } else {
        r.pool_down = r.pool_down.checked_add(stake).ok_or(error!(VenueError::Overflow))?;
        r.bets_down = r.bets_down.checked_add(1).ok_or(error!(VenueError::Overflow))?;
    }
    r.fee_pot = r.fee_pot.checked_add(fee).ok_or(error!(VenueError::Overflow))?;
    // The round's whole balance must still fit a u64 (it is paid out of u64 notes).
    r.held()?;
    require_caller_usdc(ctx, cfg)?;
    emit!(TurboBet {
        round: ctx.accounts.market.key(),
        asset_id: r.asset_id,
        side: call.side,
        amount,
        fee,
        stake,
        pool_up: r.pool_up,
        pool_down: r.pool_down,
    });
    Ok(VenueResult { minted: stake, usdc_out: 0 })
}

fn claim(ctx: &Context<Execute>, cfg: &VenueConfig, r: &mut TurboRound, call: &VenueCall) -> Result<VenueResult> {
    let stake = call.amount_in;
    let side = call.side;
    require!(stake > 0, VenueError::BelowMinTrade);
    let paid = match r.status {
        ROUND_RESOLVED => {
            require!(side == r.winner, VenueError::TurboNotWinner);
            payout(stake, r.payout_pool, r.winning_stake).ok_or(error!(VenueError::Overflow))?
        }
        ROUND_CANCELLED => stake,
        _ => return err!(VenueError::TurboNotSettled),
    };
    // A side's claims never exceed its stakes: with the nullifiers this bounds every note to one payout, and the
    // winners' payouts to the pool.
    let claimed = r.claimed(side).checked_add(stake).ok_or(error!(VenueError::Overflow))?;
    require!(claimed <= r.pool(side), VenueError::TurboOverclaim);
    require!(paid > 0, VenueError::BelowMinTrade);
    let paid_out = r.paid_out.checked_add(paid).ok_or(error!(VenueError::Overflow))?;
    let staked = r.pool_up.checked_add(r.pool_down).ok_or(error!(VenueError::Overflow))?;
    require!(paid_out <= staked, VenueError::InsufficientCollateral);
    if side == UP {
        r.claimed_up = claimed;
    } else {
        r.claimed_down = claimed;
    }
    r.paid_out = paid_out;
    // Paid to `caller_usdc`, which must be the caller's own USDC account (never a silent zero payout).
    require_caller_usdc(ctx, cfg)?;
    transfer_from_vault(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.caller_usdc.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        paid,
    )?;
    emit!(TurboClaimed {
        round: ctx.accounts.market.key(),
        asset_id: r.asset_id,
        side,
        stake,
        payout: paid,
        status: r.status,
    });
    Ok(VenueResult { minted: paid, usdc_out: paid })
}
