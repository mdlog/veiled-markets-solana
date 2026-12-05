//! The private parlay actions, run by `execute` (I-1) for `veiled`:
//!
//! - **PARLAY_BUY (14)**: USDC in (already in the vault), a kind-5 note `(5, ticket.asset_id, 0)` out whose amount is
//!   the potential payout. `side` is the leg count; `extra` is `nf1 (32) ‖ outcome_1 … outcome_n`; the remaining
//!   accounts are `[ParlayGlobals, leg market 1 … n]` in slip order, all writable (the payout is booked to each leg's
//!   `parlay_exposure`). The venue re-derives the ticket id from the leg accounts' ids, the outcomes and `nf1`, and
//!   creates the Ticket at that PDA (`market` in the fixed ABI). Pausable (`PAUSE_PARLAY`).
//! - **PARLAY_CLAIM (15)**: the whole kind-5 note in (`amount_in` = payout), USDC out. Settles every leg market on
//!   use (`advance`), then pays the payout less the ticket's win fee (won) or the stake back (a cancelled leg, no lost
//!   one). A lost leg refuses the claim (`TicketLost`). Never pausable (D-8).
use anchor_lang::prelude::*;
use anchor_lang::system_program;

use super::constants::*;
use super::events::{ParlayPlaced, ParlaySettled};
use super::math::{self, LegInput, PricedLeg};
use super::state::{ParlayGlobals, Ticket, TicketLeg};
use crate::constants::{MARKET_SEED, PAUSE_PARLAY};
use crate::errors::VenueError;
use crate::instructions::execute::{Execute, VenueCall, VenueResult};
use crate::instructions::resolution::settle;
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

/// The parlay globals through owner, discriminator and PDA (never a raw cast). Any other account is
/// `ParlayBadGlobals` (likewise `ParlayBadTicket` and `MarketMismatch` below), so a refusal names the account.
pub fn load_globals(acc: &AccountInfo) -> Result<ParlayGlobals> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::ParlayBadGlobals);
    let g = ParlayGlobals::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::ParlayBadGlobals))?;
    let key = Pubkey::create_program_address(&[PARLAY_SEED, &[g.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::ParlayBadGlobals))?;
    require_keys_eq!(acc.key(), key, VenueError::ParlayBadGlobals);
    Ok(g)
}

/// A ticket through owner, discriminator and PDA of its stored id and bump; its asset id must be the id's.
pub fn load_ticket(acc: &AccountInfo) -> Result<Ticket> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::ParlayBadTicket);
    let t = Ticket::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::ParlayBadTicket))?;
    let key = Pubkey::create_program_address(&[TICKET_SEED, &t.ticket_id, &[t.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::ParlayBadTicket))?;
    require_keys_eq!(acc.key(), key, VenueError::ParlayBadTicket);
    require!(t.asset_id == asset_id(&t.ticket_id), VenueError::ParlayBadTicket);
    Ok(t)
}

/// A leg market through owner, discriminator and PDA of its stored id and bump.
pub fn load_leg(acc: &AccountInfo) -> Result<Market> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::MarketMismatch);
    let m = Market::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::MarketMismatch))?;
    let key = Pubkey::create_program_address(&[MARKET_SEED, &m.id.to_le_bytes(), &[m.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::MarketMismatch))?;
    require_keys_eq!(acc.key(), key, VenueError::MarketMismatch);
    Ok(m)
}

/// Serializes `v` (discriminator first) back into `acc`.
pub fn store<T: AccountSerialize>(acc: &AccountInfo, v: &T) -> Result<()> {
    let mut data = acc.try_borrow_mut_data()?;
    let mut w = &mut data[..];
    v.try_serialize(&mut w)
}

/// The reserves a leg is priced on (K-1): the snapshot taken at the slot's first trade when the market traded in
/// this slot, else the live reserves (no trade yet this slot, so they are the slot's opening reserves).
pub fn pricing_reserves(m: &Market, slot: u64) -> [u64; 4] {
    if m.snap_slot == slot {
        m.snap_reserves
    } else {
        m.reserves
    }
}

/// The cap (bps of depth) that applies to a leg: its own, else the pool's default.
pub fn leg_cap(m: &Market, g: &ParlayGlobals) -> u16 {
    if m.parlay_leg_cap_bps == 0 {
        g.default_leg_cap_bps
    } else {
        m.parlay_leg_cap_bps
    }
}

/// Settles every leg market of `t` on use (`advance`, written back with its events), in slip order, and returns
/// each leg's state. `legs` must be exactly the ticket's leg markets, in order, writable.
pub fn settle_legs(cfg: &VenueConfig, t: &Ticket, legs: &[AccountInfo], now: i64, actor: Pubkey) -> Result<[u8; MAX_LEGS]> {
    require!(legs.len() == t.n as usize, VenueError::ParlayLegAccounts);
    let mut states = [LEG_PENDING; MAX_LEGS];
    for (i, acc) in legs.iter().enumerate() {
        let mut m = load_leg(acc)?;
        require!(m.id == t.legs[i].market_id, VenueError::ParlayLegAccounts);
        settle(&mut m, cfg, now, actor, acc.key())?;
        store(acc, &m)?;
        states[i] = math::leg_state(&m, t.legs[i].outcome);
    }
    Ok(states)
}

/// Moves an ACTIVE ticket to `status` and re-books what the pool owes it (NEAR `apply_settlement`): a lost ticket
/// owes nothing, a cancelled one owes its stake instead of its payout, a won one still owes its payout. This is the
/// one place a ticket leaves ACTIVE, so it also releases the ticket's payout from its legs' aggregate exposure, once.
/// `legs` are the ticket's leg markets in order, writable (`settle_legs` has checked them).
pub fn apply_settlement(g: &mut ParlayGlobals, t: &mut Ticket, status: u8, now: i64, legs: &[AccountInfo]) -> Result<()> {
    require!(t.status == PARLAY_ACTIVE, VenueError::ParlayAlreadySettled);
    let ovf = || error!(VenueError::Overflow);
    match status {
        PARLAY_LOST => g.exposure = g.exposure.checked_sub(t.payout).ok_or_else(ovf)?,
        PARLAY_CANCELLED => {
            g.exposure = g.exposure.checked_sub(t.payout).and_then(|e| e.checked_add(t.stake)).ok_or_else(ovf)?
        }
        PARLAY_WON => {}
        _ => return err!(VenueError::ParlayNotFinal),
    }
    g.active_tickets = g.active_tickets.checked_sub(1).ok_or_else(ovf)?;
    t.status = status;
    t.settled_ts = now;
    if t.exposure_booked {
        release_exposure(t, legs)?;
    }
    Ok(())
}

/// Takes a settled ticket's payout off each leg market's `parlay_exposure` (what PARLAY_BUY added). Saturating: the
/// running total only gates new buys, so it may never block a settlement. A ticket bought before the aggregate cap
/// (`exposure_booked` false) booked nothing and releases nothing.
fn release_exposure(t: &Ticket, legs: &[AccountInfo]) -> Result<()> {
    require!(legs.len() == t.n as usize, VenueError::ParlayLegAccounts);
    for (acc, l) in legs.iter().zip(t.legs()) {
        let mut m = load_leg(acc)?;
        require!(m.id == l.market_id, VenueError::ParlayLegAccounts);
        m.parlay_exposure = m.parlay_exposure.saturating_sub(t.payout);
        store(acc, &m)?;
    }
    Ok(())
}

pub fn settled_event(key: Pubkey, t: &Ticket, g: &ParlayGlobals, states: &[u8], paid: u64, fee: u64) -> ParlaySettled {
    ParlaySettled {
        ticket: key,
        asset_id: t.asset_id,
        legs: t.legs().to_vec(),
        leg_states: states.to_vec(),
        stake: t.stake,
        payout: t.payout,
        status: t.status,
        claimed: t.claimed,
        paid,
        fee,
        pool: g.pool,
        exposure: g.exposure,
    }
}

/// `caller_usdc` must be a USDC token account of `caller` (the source of the stake, and where a claim pays).
fn require_caller_usdc(ctx: &Context<Execute>, cfg: &VenueConfig) -> Result<()> {
    let t = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(t.owner == ctx.accounts.caller.key() && t.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

/// Parlay's arm of `execute`. Returns the I-1 result; the caller checks the vault moved by exactly `usdc_out`.
pub fn execute_parlay(ctx: &Context<Execute>, cfg: &VenueConfig, call: &VenueCall, now: i64, slot: u64) -> Result<VenueResult> {
    let rem = ctx.remaining_accounts;
    let gacc = rem.first().ok_or(error!(VenueError::ParlayBadGlobals))?;
    let mut g = load_globals(gacc)?;
    let legs = &rem[1..];
    let result = if call.action == ACTION_PARLAY_BUY {
        buy(ctx, cfg, &mut g, legs, call, now, slot)?
    } else {
        claim(ctx, cfg, &mut g, legs, call, now)?
    };
    store(gacc, &g)?;
    Ok(result)
}

fn buy(
    ctx: &Context<Execute>,
    cfg: &VenueConfig,
    g: &mut ParlayGlobals,
    legs: &[AccountInfo],
    call: &VenueCall,
    now: i64,
    slot: u64,
) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_PARLAY), VenueError::Paused);
    require!(g.enabled, VenueError::ParlayDisabled);
    let stake = call.amount_in;
    // NEAR's (and the SDK twin's) order: the stake first, then the legs.
    require!(stake >= g.min_stake, VenueError::ParlayMinStake);
    let n = call.side as usize;
    require!((MIN_LEGS..=MAX_LEGS).contains(&n), VenueError::ParlayLegCount);
    require!(call.extra.len() == 32 + n, VenueError::BadExtra);
    require!(legs.len() == n, VenueError::ParlayLegAccounts);
    let mut nf1 = [0u8; 32];
    nf1.copy_from_slice(&call.extra[..32]);
    let outcomes = &call.extra[32..];

    // The legs as they stand (NEAR `price_legs`): approved, open for trading, priced on the K-1 reserves with the
    // house margin. A leg must still be ACTIVE before its close time, which is exactly when `advance` has nothing to
    // move; the buy writes only `parlay_exposure` back (so the legs must be writable).
    let mut inputs = [LegInput::default(); MAX_LEGS];
    for (i, acc) in legs.iter().enumerate() {
        let m = load_leg(acc)?;
        require!(acc.is_writable, VenueError::ParlayLegAccounts);
        require!(!inputs[..i].iter().any(|l| l.market_id == m.id), VenueError::ParlayDuplicateLeg);
        require!(m.parlay_leg, VenueError::ParlayLegNotApproved);
        require!(m.is_active() && now < m.close_ts, VenueError::ParlayLegClosed);
        inputs[i] = LegInput {
            market_id: m.id,
            outcome: outcomes[i],
            reserves: pricing_reserves(&m, slot),
            n: m.n,
            cap_bps: leg_cap(&m, g),
            exposure: m.parlay_exposure,
        };
    }
    let mut priced = [PricedLeg::default(); MAX_LEGS];
    math::price_legs(&inputs[..n], g.leg_margin_bps, &mut priced)?;
    let q = math::check_buy(stake, &priced[..n], &g.limits(), g.pool, g.exposure, call.min_output)?;
    let combined = u64::try_from(q.combined_odds_bps).map_err(|_| error!(VenueError::Overflow))?;

    // The ticket: its id binds the legs (ids from the accounts above, outcomes, order) to the spend's nullifier.
    let mut pairs = [(0u64, 0u8); MAX_LEGS];
    for (p, l) in pairs.iter_mut().zip(inputs.iter()) {
        *p = (l.market_id, l.outcome);
    }
    let tid = ticket_id(&pairs[..n], &nf1);
    let (key, bump) = ticket_address(&tid);
    let tacc = ctx.accounts.market.to_account_info();
    require_keys_eq!(tacc.key(), key, VenueError::ParlayBadTicket);
    require!(*tacc.owner == system_program::ID && tacc.data_is_empty(), VenueError::ParlayTicketExists);
    // A ticket's address is predictable once nf1 is public: create it even if someone pre-funded it.
    crate::pda::create_pda(
        &ctx.accounts.payer.to_account_info(),
        &tacc,
        &ctx.accounts.system_program,
        &[TICKET_SEED, &tid, &[bump]],
        8 + Ticket::INIT_SPACE,
    )?;
    let mut tlegs = [TicketLeg::default(); MAX_LEGS];
    for (t, p) in tlegs.iter_mut().zip(priced.iter()).take(n) {
        let odds_bps = u64::try_from(p.odds_bps).map_err(|_| error!(VenueError::Overflow))?;
        *t = TicketLeg { market_id: p.market_id, outcome: p.outcome, odds_bps };
    }
    let t = Ticket {
        asset_id: asset_id(&tid),
        ticket_id: tid,
        bump,
        n: n as u8,
        legs: tlegs,
        stake,
        payout: q.payout,
        combined_odds_bps: combined,
        fee_bps: g.fee_bps,
        status: PARLAY_ACTIVE,
        claimed: false,
        created_ts: now,
        created_slot: slot,
        settled_ts: 0,
        payer: ctx.accounts.payer.key(),
        exposure_booked: true,
        reserved: [0; 15],
    };
    store(&tacc, &t)?;

    // The stake joins the pool; the payout is now owed, by the pool and against each leg's aggregate cap (released
    // by `apply_settlement`).
    let ovf = || error!(VenueError::Overflow);
    for acc in legs {
        let mut m = load_leg(acc)?;
        m.parlay_exposure = m.parlay_exposure.checked_add(q.payout).ok_or_else(ovf)?;
        store(acc, &m)?;
    }
    g.pool = g.pool.checked_add(stake).ok_or_else(ovf)?;
    g.exposure = g.exposure.checked_add(q.payout).ok_or_else(ovf)?;
    g.tickets = g.tickets.checked_add(1).ok_or_else(ovf)?;
    g.active_tickets = g.active_tickets.checked_add(1).ok_or_else(ovf)?;
    require_caller_usdc(ctx, cfg)?;
    emit!(ParlayPlaced {
        ticket: key,
        ticket_id: tid,
        asset_id: t.asset_id,
        legs: t.legs().to_vec(),
        stake,
        payout: q.payout,
        combined_odds_bps: combined,
        fee_bps: t.fee_bps,
        pool: g.pool,
        exposure: g.exposure,
    });
    Ok(VenueResult { minted: q.payout, usdc_out: 0 })
}

fn claim(
    ctx: &Context<Execute>,
    cfg: &VenueConfig,
    g: &mut ParlayGlobals,
    legs: &[AccountInfo],
    call: &VenueCall,
    now: i64,
) -> Result<VenueResult> {
    // The proof binds side 0, min_output 0 and recipient 0 for a claim (NEAR-PORT §2.2); no extra bytes.
    require!(call.side == 0 && call.min_output == 0 && call.extra.is_empty(), VenueError::BadExtra);
    let tacc = ctx.accounts.market.to_account_info();
    let mut t = load_ticket(&tacc)?;
    require!(!t.claimed, VenueError::ParlayAlreadyClaimed);
    // The whole ticket note is spent (NEAR `ERR_AMOUNT`): a split note claims nothing until it is merged back.
    require!(call.amount_in == t.payout, VenueError::ParlayWrongAmount);
    let mut states = [LEG_PENDING; MAX_LEGS];
    // How many leg states this claim read (0 when the ticket was already settled).
    let mut read = 0usize;
    if t.status == PARLAY_ACTIVE {
        // Settle on use: each leg market moves to the stage the clock has reached, as `execute` does before a
        // market action, and is written back. A lost leg refuses the claim (the ticket can only be settled).
        states = settle_legs(cfg, &t, legs, now, ctx.accounts.caller.key())?;
        let status = math::settle_status(&states[..t.n as usize]);
        require!(status != PARLAY_LOST, VenueError::TicketLost);
        require!(status != PARLAY_ACTIVE, VenueError::ParlayNotFinal);
        apply_settlement(g, &mut t, status, now, legs)?;
        read = t.n as usize;
    } else {
        // Already settled by `settle_ticket`: the legs are not needed; if passed, they must be the ticket's.
        require!(t.status != PARLAY_LOST, VenueError::TicketLost);
        require!(legs.is_empty() || legs.len() == t.n as usize, VenueError::ParlayLegAccounts);
        for (acc, l) in legs.iter().zip(t.legs()) {
            let key = Pubkey::find_program_address(&[MARKET_SEED, &l.market_id.to_le_bytes()], &crate::ID).0;
            require_keys_eq!(acc.key(), key, VenueError::ParlayLegAccounts);
        }
    }
    let (paid, fee) = math::claim_amount(t.status, t.payout, t.stake, t.fee_bps).ok_or(error!(VenueError::TicketLost))?;
    let ovf = || error!(VenueError::Overflow);
    // What leaves the pool: the payout (the fee part stays in the vault, in the fee pot) or the stake.
    let owed = if t.status == PARLAY_WON { t.payout } else { t.stake };
    g.pool = g.pool.checked_sub(owed).ok_or_else(ovf)?;
    g.exposure = g.exposure.checked_sub(owed).ok_or_else(ovf)?;
    g.fees = g.fees.checked_add(fee).ok_or_else(ovf)?;
    t.claimed = true;
    store(&tacc, &t)?;
    require!(paid > 0, VenueError::BelowMinTrade);
    require_caller_usdc(ctx, cfg)?;
    transfer_from_vault(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.caller_usdc.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        paid,
    )?;
    emit!(settled_event(tacc.key(), &t, g, &states[..read], paid, fee));
    Ok(VenueResult { minted: paid, usdc_out: paid })
}
