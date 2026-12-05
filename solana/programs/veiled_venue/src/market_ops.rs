//! The market state transitions, one per private action, each a thin shell around `veiled-fpmm` (the NEAR port):
//! this module only books the result into `Market` and the fee pots. Every total is checked.
//!
//! Bookkeeping follows NEAR (`markets.rs`): `market_credits` is the market's own pot (it never contains the
//! protocol fee, which the vault holds for the treasury), `outcome_collateral` is the per-outcome refund ledger
//! (T-1) and `trader_collateral` its running total.

use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VenueError;
use crate::state::{Market, VenueConfig};

/// Maps the math crate's refusal onto the program's errors (the NEAR panic it replaces).
pub fn fpmm_err(e: veiled_fpmm::FpmmError) -> anchor_lang::error::Error {
    use veiled_fpmm::FpmmError as F;
    let v = match e {
        F::BadOutcome => VenueError::BadOutcome,
        F::PoolDepleted | F::PoolUnderflow | F::EmptyPool => VenueError::InsufficientCollateral,
        F::Slippage => VenueError::Slippage,
        F::Overflow => VenueError::Overflow,
        F::FeeTooHigh => VenueError::BadConfig,
        _ => VenueError::MathError,
    };
    error!(v)
}

pub fn width(v: u128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(VenueError::Overflow))
}

fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or(error!(VenueError::Overflow))
}

fn sub(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or(error!(VenueError::Overflow))
}

/// What a trade did, for the event.
pub struct TradeDone {
    pub usdc: u64,
    pub shares: u64,
    pub protocol: u64,
    pub creator: u64,
    pub lp: u64,
}

/// Creates a market's initial state: `liquidity` split evenly over `n` outcomes, LP units equal to it (NEAR
/// `internal_create_market`). `creation_fee` opens the protocol fee pot, booked as a trade's protocol fee is: held
/// in the vault beside `market_credits`, never part of it.
#[allow(clippy::too_many_arguments)]
pub fn create(
    m: &mut Market,
    id: u64,
    bump: u8,
    n: u8,
    liquidity: u64,
    creation_fee: u64,
    metadata_hash: [u8; 32],
    close_ts: i64,
    resolution_deadline: i64,
    now: i64,
    slot: u64,
) -> Result<u64> {
    require!((2..=4).contains(&n), VenueError::BadOutcomeCount);
    require!(liquidity > 0, VenueError::BelowMinLiquidity);
    let per = liquidity / n as u64;
    require!(per > 0, VenueError::BelowMinLiquidity);
    let mut reserves = [0u64; 4];
    for r in reserves.iter_mut().take(n as usize) {
        *r = per;
    }
    m.id = id;
    m.bump = bump;
    m.n = n;
    m.status = STATUS_ACTIVE;
    m.winner = 0;
    m.resolution_flags = 0;
    m.reserves = reserves;
    m.total_lp = liquidity;
    // The creator's LP is the founder class (note sub 1): the creator fee is its own (D-4: never a public wallet).
    m.founder_lp = liquidity;
    m.creator_paid = 0;
    m.outcome_collateral = [0; 4];
    m.outcome_shares = [0; 4];
    m.trader_collateral = 0;
    // `liquidity` is the market's own liquidity (the pool's, after `veiled`'s fee left for Treasury and the creation
    // fee left for the fee pot): the vault receives exactly `liquidity + creation_fee`.
    m.market_credits = liquidity;
    m.protocol_fees = creation_fee;
    m.creator_fees = 0;
    m.lp_fees = 0;
    m.created_at = now;
    m.resolved_at = 0;
    m.close_ts = close_ts;
    m.resolution_deadline = resolution_deadline;
    m.metadata_hash = metadata_hash;
    m.snap_reserves = reserves;
    m.snap_slot = slot;
    m.trades = 0;
    m.voting_deadline = 0;
    m.dispute_deadline = 0;
    m.bonds = [0; 4];
    m.total_voters = 0;
    m.total_bonded = 0;
    m.tally_finalized = false;
    m.voted_outcome = 0;
    m.refunds_owed = 0;
    m.disputer = Pubkey::default();
    m.dispute_bond = 0;
    m.disputed_at = 0;
    m.dispute_outcome = 0;
    m.dispute_claimed = false;
    m.escalation_tier = 0;
    m.escalated_at = 0;
    m.committee_outcome = 0;
    m.committee_at = 0;
    m.resolved_by = 0;
    m.bond_pool = 0;
    m.resolver_reward = 0;
    m.win_claimed = 0;
    Ok(liquidity)
}

/// Opens a market created by `create` (n = 2, liquidity A′, fee the launch fee) at a launch's pledged odds (design
/// §2.3): the even reserves become `[N′, Y′]`, the pledgers' shares and their refund ledger are booked, and
/// `launch_lp_rate` records each side's founder LP per pledged micro-USDC. Every founder LP unit is a pledger's,
/// held inside the launch notes, so the creator fee goes to the pledgers pro rata.
pub fn seed_launch(m: &mut Market, g: &crate::launch::math::Graduation) -> Result<()> {
    require!(m.n == 2 && m.market_credits == g.liquidity && m.total_lp == g.liquidity, VenueError::BadConfig);
    m.reserves = g.reserves;
    m.snap_reserves = g.reserves;
    m.outcome_shares = g.shares;
    m.outcome_collateral = g.collateral;
    m.trader_collateral = g.refunds_owed;
    m.refunds_owed = g.refunds_owed;
    m.launch_lp_rate = g.lp_rate;
    Ok(())
}

fn require_outcome(m: &Market, outcome: u8) -> Result<()> {
    require!(outcome >= 1 && outcome <= m.n, VenueError::BadOutcome);
    Ok(())
}

/// Trading (BUY, SELL, LP_ADD) ends at `close_ts`, whether or not anyone wrote CLOSED yet (N-18; NEAR's
/// `h <= deadline`). Stage 1 only stopped trading at `close_market`, so a late trade on a known result was possible.
pub fn require_trading_open(m: &Market, now: i64) -> Result<()> {
    require!(!(m.is_active() && now >= m.close_ts), VenueError::MarketEnded);
    Ok(())
}

/// A buy of `outcome` with `amount_in` USDC (NEAR `act_buy`): the fees come off the top (protocol + creator),
/// then `fpmm_buy` prices the rest.
pub fn buy(m: &mut Market, cfg: &VenueConfig, outcome: u8, amount_in: u64, min_shares: u64, slot: u64) -> Result<TradeDone> {
    require!(m.is_active(), VenueError::MarketNotActive);
    require_outcome(m, outcome)?;
    require!(amount_in >= cfg.min_trade, VenueError::BelowMinTrade);
    let liquidity: u128 = m.reserves.iter().map(|&r| r as u128).sum();
    require!((amount_in as u128) * (BPS as u128) <= (cfg.max_buy_bps as u128) * liquidity, VenueError::BuyTooLarge);
    let out = veiled_fpmm::buy(
        m.reserves_u128(),
        m.n,
        outcome,
        amount_in as u128,
        cfg.protocol_fee_bps as u128,
        cfg.creator_fee_bps as u128,
    )
    .map_err(fpmm_err)?;
    let shares = width(out.shares_out)?;
    require!(shares > 0 && shares >= min_shares, VenueError::Slippage);
    let protocol = width(out.fees.protocol)?;
    let creator = width(out.fees.creator)?;
    let net = width(out.fees.net)?;
    m.snapshot(slot);
    m.set_reserves(out.reserves)?;
    let o = (outcome - 1) as usize;
    m.outcome_collateral[o] = add(m.outcome_collateral[o], net)?;
    m.refunds_owed = add(m.refunds_owed, net)?;
    m.outcome_shares[o] = add(m.outcome_shares[o], shares)?;
    m.trader_collateral = add(m.trader_collateral, net)?;
    m.market_credits = add(m.market_credits, sub(amount_in, protocol)?)?;
    m.protocol_fees = add(m.protocol_fees, protocol)?;
    m.creator_fees = add(m.creator_fees, creator)?;
    m.trades = add(m.trades, 1)?;
    Ok(TradeDone { usdc: amount_in, shares, protocol, creator, lp: 0 })
}

/// A sell of `shares` of `outcome` for the most collateral they cover, never less than `min_out` (NEAR
/// `act_sell`): all three fees come off the released collateral.
pub fn sell(m: &mut Market, cfg: &VenueConfig, outcome: u8, shares: u64, min_out: u64, slot: u64) -> Result<TradeDone> {
    require!(m.is_active(), VenueError::MarketNotActive);
    require_outcome(m, outcome)?;
    require!(shares > 0, VenueError::BelowMinTrade);
    let out = veiled_fpmm::sell(
        m.reserves_u128(),
        m.n,
        outcome,
        shares as u128,
        min_out as u128,
        cfg.protocol_fee_bps as u128,
        cfg.creator_fee_bps as u128,
        cfg.lp_fee_bps as u128,
    )
    .map_err(fpmm_err)?;
    let released = width(out.sell.tokens)?;
    require!(released >= cfg.min_trade, VenueError::BelowMinTrade);
    let protocol = width(out.fees.protocol)?;
    let creator = width(out.fees.creator)?;
    let lp = width(out.fees.lp)?;
    let net = width(out.fees.net)?;
    let o = (outcome - 1) as usize;
    // The market must hold what leaves it: the seller's net and the protocol fee.
    require!(m.market_credits >= released, VenueError::InsufficientCollateral);
    m.snapshot(slot);
    m.set_reserves(out.sell.reserves)?;
    m.market_credits = sub(m.market_credits, add(net, protocol)?)?;
    m.protocol_fees = add(m.protocol_fees, protocol)?;
    m.creator_fees = add(m.creator_fees, creator)?;
    m.lp_fees = add(m.lp_fees, lp)?;
    m.outcome_shares[o] = m.outcome_shares[o].saturating_sub(shares);
    let mut oc = veiled_fpmm::collateral_after_sell(
        m.outcome_collateral.map(|v| v as u128),
        m.n,
        outcome,
        released as u128,
    )
    .map_err(fpmm_err)?;
    // The outcome's last shares are gone: collateral it still carried is nobody's refund any more and stays
    // with the LPs (NEAR `markets.rs:1237-1244`).
    if m.outcome_shares[o] == 0 && oc[o] > 0 {
        oc[o] = 0;
    }
    for k in 0..4 {
        m.outcome_collateral[k] = width(oc[k])?;
    }
    // The ledger's total is what refunds still owe (it is what a cancelled market pays out in all).
    m.refunds_owed = m.outcome_collateral.iter().try_fold(0u64, |acc, &v| add(acc, v))?;
    m.trader_collateral = m.refunds_owed;
    m.trades = add(m.trades, 1)?;
    Ok(TradeDone { usdc: released, shares, protocol, creator, lp })
}

/// Adds `amount` USDC of liquidity (NEAR `act_add_liquidity`), minting LP units.
pub fn lp_add(m: &mut Market, cfg: &VenueConfig, amount: u64, min_lp: u64, slot: u64) -> Result<u64> {
    require!(m.is_active(), VenueError::MarketNotActive);
    require!(amount >= cfg.min_liquidity, VenueError::BelowMinLiquidity);
    let added = veiled_fpmm::add_liquidity(m.reserves_u128(), m.n, m.total_lp as u128, amount as u128)
        .map_err(fpmm_err)?;
    let lp = width(added.lp_shares)?;
    require!(lp > 0 && lp >= min_lp, VenueError::Slippage);
    // K-1: the depth a parlay leg is capped on is the slot's opening depth, like its odds.
    m.snapshot(slot);
    m.set_reserves(added.reserves)?;
    m.total_lp = add(m.total_lp, lp)?;
    m.market_credits = add(m.market_credits, amount)?;
    Ok(lp)
}

/// What an LP withdrawal of `lp` units of class `side` pays out of `pool`: `(regular, extra)`.
///
/// Every unit, either class, gets its share of the pool less the creator fees not paid yet (`unpaid`); a founder
/// unit (side 1) also gets its pro-rata part of `unpaid`, so the creator fee goes to the creator's own LP alone and
/// a later LP never dilutes it. The last founder units (`lp == founder_lp`) take all of `unpaid`. On a market
/// created before `founder_lp` existed (0), or once every founder unit is out, `unpaid` is 0: every unit is a
/// regular one and shares the whole pool, as before.
pub fn lp_withdraw_split(m: &Market, side: u8, lp: u64, pool: u128) -> Result<(u64, u64)> {
    let founder = m.founder_lp as u128;
    let unpaid = if founder > 0 { m.creator_fees.saturating_sub(m.creator_paid) as u128 } else { 0 };
    // The fees are part of the pool, so this binds only on a cancelled market whose LPs lost more than the rest.
    let unpaid = unpaid.min(pool);
    let regular = width(veiled_fpmm::lp_tokens_out(lp as u128, m.total_lp as u128, pool - unpaid).map_err(fpmm_err)?)?;
    let extra = if side == LP_FOUNDER && founder > 0 { width(unpaid * lp as u128 / founder)? } else { 0 };
    Ok((regular, extra))
}

/// Withdraws `lp` units of LP class `side` (0 regular, 1 founder; NEAR `act_withdraw_lp`): on a resolved market
/// after the winner-claim priority window, reserving what winners and the fee pots are still owed; on a cancelled
/// one, what the refunds leave. `resolved_at` is when the winner was set (the priority window runs from then).
/// A class withdraws at most its own units: `founder_lp` founder units (none on an older market), `total_lp −
/// founder_lp` regular ones.
#[allow(clippy::too_many_arguments)]
pub fn lp_withdraw(m: &mut Market, side: u8, lp: u64, min_out: u64, now: i64, resolved_at: i64, priority: i64) -> Result<u64> {
    require!(side == LP_REGULAR || side == LP_FOUNDER, VenueError::BadOutcome);
    require!(lp > 0 && m.total_lp > 0, VenueError::NothingToWithdraw);
    let units = if side == LP_FOUNDER { m.founder_lp } else { m.total_lp.saturating_sub(m.founder_lp) };
    require!(lp <= units, VenueError::NothingToWithdraw);
    let pool: u128 = if m.is_resolved() {
        require!(now >= resolved_at.saturating_add(priority), VenueError::TradingOpen);
        m.lp_pool_resolved()?
    } else if m.is_cancelled() {
        m.lp_pool_cancelled()
    } else {
        return err!(VenueError::MarketNotActive);
    };
    let (regular, extra) = lp_withdraw_split(m, side, lp, pool)?;
    let out = add(regular, extra)?;
    require!(out > 0 && out >= min_out, VenueError::Slippage);
    require!(m.market_credits >= out, VenueError::InsufficientCollateral);
    m.market_credits -= out;
    m.total_lp -= lp;
    if side == LP_FOUNDER {
        m.founder_lp -= lp;
        m.creator_paid = add(m.creator_paid, extra)?;
    }
    Ok(out)
}

/// Redeems `q` winning shares 1:1 (NEAR `act_redeem`).
pub fn redeem(m: &mut Market, outcome: u8, q: u64) -> Result<u64> {
    require!(m.is_resolved(), VenueError::NotResolved);
    require!(outcome == m.winner, VenueError::BadOutcome);
    require!(q > 0, VenueError::BelowMinTrade);
    let o = (outcome - 1) as usize;
    require!(m.outcome_shares[o] >= q, VenueError::InsufficientCollateral);
    require!(m.market_credits >= q, VenueError::InsufficientCollateral);
    m.outcome_shares[o] -= q;
    m.market_credits -= q;
    Ok(q)
}

/// Refunds `q` shares of `outcome` on a cancelled market, pro rata within the outcome from its collateral
/// ledger (T-1; NEAR `act_refund`).
pub fn refund(m: &mut Market, outcome: u8, q: u64) -> Result<u64> {
    require!(m.is_cancelled(), VenueError::NotCancelled);
    require_outcome(m, outcome)?;
    require!(q > 0, VenueError::BelowMinTrade);
    let o = (outcome - 1) as usize;
    require!(m.outcome_shares[o] >= q, VenueError::InsufficientCollateral);
    let refund = width(veiled_fpmm::refund_pro_rata(q as u128, m.outcome_collateral[o] as u128, m.outcome_shares[o] as u128).map_err(fpmm_err)?)?;
    require!(refund > 0, VenueError::BelowMinTrade);
    require!(m.market_credits >= refund, VenueError::InsufficientCollateral);
    m.outcome_collateral[o] -= refund;
    m.outcome_shares[o] -= q;
    m.trader_collateral = m.trader_collateral.saturating_sub(refund);
    m.refunds_owed = m.refunds_owed.saturating_sub(refund);
    m.market_credits -= refund;
    Ok(refund)
}
