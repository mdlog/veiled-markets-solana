//! The public evidence instructions (design §4.2): `open_evidence_pot` and `close_evidence_pot` (admin),
//! `refresh_forecast` and `judge_evidence` (the pot's judge), `sweep_evidence_pot` (anyone). The private actions are
//! in `execute.rs`.
use anchor_lang::prelude::*;

use super::execute::{load_item, slot_of, store_item, winner_of};
use super::math;
use super::state::EvidencePot;
use crate::constants::{
    CONFIG_SEED, EVIDENCE_POT_SEED, EVIDENCE_SWEEP_DELAY, MARKET_SEED, TOKEN_PROGRAM_ID, TREASURY_USDC, VERDICT_IRRELEVANT,
    VERDICT_NEW,
};
use crate::errors::VenueError;
use crate::events::{EvidenceJudged, EvidencePotClosed, EvidencePotOpened, EvidencePotSwept, ForecastRefreshed};
use crate::instructions::resolution::{pay_from_vault, pull_bond, require_usdc_of, settle, vault_balance};
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

#[derive(Accounts)]
pub struct OpenEvidencePot<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init,
        payer = admin,
        space = 8 + EvidencePot::INIT_SPACE,
        seeds = [EVIDENCE_POT_SEED, market.id.to_le_bytes().as_ref()],
        bump
    )]
    pub pot: Box<Account<'info, EvidencePot>>,
    /// CHECK: the admin's USDC token account (owner = admin, the venue's mint), checked by `pull_bond`.
    #[account(mut)]
    pub admin_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Admin, once per market: opens its pot with the terms of design §3.1 and moves the subsidy from the admin's USDC
/// into the vault (the vault must rise by exactly it). The market must still be open for trading; the cutoff is
/// after now and no later than its close time; `p0` covers its n outcomes.
pub fn handle_open_evidence_pot(
    ctx: Context<OpenEvidencePot>,
    stake: u64,
    subsidy: u64,
    cutoff: i64,
    judge: Pubkey,
    p0: [u16; 4],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    let (market_id, n) = (a.market.id, a.market.n);
    require!(!a.market.trading_over(now) && now < cutoff && cutoff <= a.market.close_ts, VenueError::EvidenceBadCutoff);
    math::validate_forecast(&p0, n)?;
    require!(stake > 0 && subsidy > 0 && judge != Pubkey::default(), VenueError::EvidenceBadParams);
    pull_bond(
        &a.token_program.to_account_info(),
        &a.admin_usdc.to_account_info(),
        &a.vault.to_account_info(),
        &a.admin.to_account_info(),
        &a.config,
        subsidy,
    )?;
    let funder = a.admin.key();
    let key = a.pot.key();
    ctx.accounts.pot.set_inner(EvidencePot {
        market_id,
        bump: ctx.bumps.pot,
        n,
        judge,
        funder,
        stake,
        subsidy,
        balance: subsidy,
        cutoff,
        items: 0,
        judged: 0,
        forecast: p0,
        pos: [0; 4],
        neg: [0; 4],
        claimed: 0,
        closed: false,
    });
    emit!(EvidencePotOpened { pot: key, market_id, n, judge, funder, stake, subsidy, cutoff, forecast: p0 });
    Ok(())
}

#[derive(Accounts)]
pub struct RefreshForecast<'info> {
    pub judge: Signer<'info>,
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        seeds = [EVIDENCE_POT_SEED, market.id.to_le_bytes().as_ref()],
        bump = pot.bump,
        constraint = pot.judge == judge.key() @ VenueError::EvidenceNotJudge
    )]
    pub pot: Box<Account<'info, EvidencePot>>,
}

/// The judge, between items only (every committed item judged) and before the market's close time: moves the
/// forecast on public information (the "house" move, which no item is credited with).
pub fn handle_refresh_forecast(ctx: Context<RefreshForecast>, p: [u16; 4], receipt_hash: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(!ctx.accounts.market.trading_over(now), VenueError::EvidenceJudgingOver);
    let key = ctx.accounts.pot.key();
    let pot = &mut ctx.accounts.pot;
    require!(pot.items == pot.judged, VenueError::EvidenceItemPending);
    math::validate_forecast(&p, pot.n)?;
    pot.forecast = p;
    emit!(ForecastRefreshed { pot: key, market_id: pot.market_id, forecast: p, receipt_hash, judged: pot.judged });
    Ok(())
}

#[derive(Accounts)]
pub struct JudgeEvidence<'info> {
    pub judge: Signer<'info>,
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        seeds = [EVIDENCE_POT_SEED, market.id.to_le_bytes().as_ref()],
        bump = pot.bump,
        constraint = pot.judge == judge.key() @ VenueError::EvidenceNotJudge
    )]
    pub pot: Box<Account<'info, EvidencePot>>,
    /// CHECK: an EvidenceItem, loaded by `execute::load_item` (owner, discriminator, PDA of its stored id and bump):
    /// it also reads an item committed before `prepaid` existed, which keeps its length when written back.
    #[cfg(not(feature = "idl-build"))]
    #[account(mut)]
    pub item: UncheckedAccount<'info>,
    /// The pot's next item in commit order. The program loads it itself (owner, discriminator, PDA), so an item
    /// committed before `prepaid` existed (168 bytes) is judged too. (This typed field is built only for the IDL, which
    /// then lists the EvidenceItem layout; the program's field is the unchecked one.)
    #[cfg(feature = "idl-build")]
    #[account(mut, seeds = [crate::constants::EVIDENCE_ITEM_SEED, item.item_id.to_le_bytes().as_ref()], bump = item.bump)]
    pub item: Account<'info, super::state::EvidenceItem>,
}

/// The judge, strictly in commit order (`index == pot.judged`) and before the market's close time: posts the
/// forecast from public information as of now (`p_refresh`) and the forecast once the item is read (`p_after`).
/// The item's credit is Δ(o) = Q(p_after, o) − Q(p_refresh, o); any verdict but NEW must leave `p_after ==
/// p_refresh` (Δ = 0). An item the judge never reaches before the close time is refunded at claim.
pub fn handle_judge_evidence(
    mut ctx: Context<JudgeEvidence>,
    index: u32,
    p_refresh: [u16; 4],
    p_after: [u16; 4],
    verdict: u8,
    receipt_hash: [u8; 32],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(!ctx.accounts.market.trading_over(now), VenueError::EvidenceJudgingOver);
    let (pot_key, item_key) = (ctx.accounts.pot.key(), ctx.accounts.item.key());
    let iacc = ctx.accounts.item.to_account_info();
    let mut item = load_item(&iacc)?;
    let a = &mut ctx.accounts;
    let pot = &mut a.pot;
    require!(index == pot.judged && index < pot.items, VenueError::EvidenceOutOfOrder);
    require!(item.market_id == pot.market_id && item.index == index && !item.judged, VenueError::EvidenceBadItem);
    require!((VERDICT_NEW..=VERDICT_IRRELEVANT).contains(&verdict), VenueError::EvidenceBadVerdict);
    math::validate_forecast(&p_refresh, pot.n)?;
    math::validate_forecast(&p_after, pot.n)?;
    require!(verdict == VERDICT_NEW || p_after == p_refresh, VenueError::EvidenceBadVerdict);

    let delta = math::deltas(&p_refresh, &p_after, pot.n);
    let ovf = || error!(VenueError::Overflow);
    for (k, &d) in delta.iter().enumerate().take(pot.n as usize) {
        if d > 0 {
            pot.pos[k] = pot.pos[k].checked_add(d.unsigned_abs()).ok_or_else(ovf)?;
        } else {
            pot.neg[k] = pot.neg[k].checked_add(d.unsigned_abs()).ok_or_else(ovf)?;
        }
    }
    pot.forecast = p_after;
    pot.judged = pot.judged.checked_add(1).ok_or_else(ovf)?;
    item.verdict = verdict;
    item.judged = true;
    item.delta = delta;
    item.p_refresh = p_refresh;
    item.p_after = p_after;
    item.receipt_hash = receipt_hash;
    store_item(&iacc, &item)?;
    emit!(EvidenceJudged {
        pot: pot_key,
        item: item_key,
        item_id: item.item_id,
        index,
        verdict,
        p_refresh,
        p_after,
        delta,
        receipt_hash,
        pos: pot.pos,
        neg: pot.neg,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseEvidencePot<'info> {
    pub admin: Signer<'info>,
    /// The venue PDA: signs the vault transfer.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    /// Settled on use (N-22), so a market past its resolution deadline closes without a crank first.
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, seeds = [EVIDENCE_POT_SEED, market.id.to_le_bytes().as_ref()], bump = pot.bump)]
    pub pot: Box<Account<'info, EvidencePot>>,
    /// CHECK: a USDC token account of the pot's funder (checked in the handler).
    #[account(mut)]
    pub funder_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Admin, once the market is final: pays the funder `subsidy − G`, G = the gains the items can still claim
/// (`math::gains_owed` for the winner; 0 on a cancelled market, where every stake refunds), and marks the pot
/// closed. What stays covers every claim; the forfeited parts of stakes and the rounding dust stay too, until
/// `sweep_evidence_pot` moves them to Treasury. Claims keep working after this.
pub fn handle_close_evidence_pot(mut ctx: Context<CloseEvidencePot>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let actor = ctx.accounts.admin.key();
    let (market_key, pot_key) = (ctx.accounts.market.key(), ctx.accounts.pot.key());
    require!(!ctx.accounts.pot.closed, VenueError::EvidencePotClosed);
    {
        let a = &mut ctx.accounts;
        settle(&mut a.market, &a.config, now, actor, market_key)?;
    }
    let a = &ctx.accounts;
    require!(a.market.is_final(), VenueError::NotFinal);
    let pot = &a.pot;
    let (winner, gains) = match winner_of(&a.market) {
        Some(w) => (w, math::gains_owed(pot.stake, pot.subsidy, pot.pos[slot_of(w)?])),
        None => (0, 0),
    };
    let refund = pot.subsidy.checked_sub(gains).ok_or(error!(VenueError::Overflow))?;
    require_usdc_of(&a.funder_usdc.to_account_info(), &pot.funder, &a.config)?;
    pay_from_vault(
        &a.token_program.to_account_info(),
        &a.vault.to_account_info(),
        &a.funder_usdc.to_account_info(),
        &a.config.to_account_info(),
        &pot.funder,
        &a.config,
        refund,
    )?;
    let pot = &mut ctx.accounts.pot;
    pot.balance = pot.balance.checked_sub(refund).ok_or(error!(VenueError::Overflow))?;
    pot.closed = true;
    emit!(EvidencePotClosed {
        pot: pot_key,
        market_id: pot.market_id,
        winner,
        gains_owed: gains,
        refunded: refund,
        funder: pot.funder,
        balance: pot.balance,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SweepEvidencePot<'info> {
    /// Anyone: the sweep only moves what no claim can take any more, and only to Treasury.
    pub caller: Signer<'info>,
    /// The venue PDA: signs the vault transfer.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    /// Final already: `close_evidence_pot` settled it and wrote the result.
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, seeds = [EVIDENCE_POT_SEED, market.id.to_le_bytes().as_ref()], bump = pot.bump)]
    pub pot: Box<Account<'info, EvidencePot>>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: `veiled`'s Treasury USDC account and nothing else, as for `withdraw_fees` (F-01); mint checked in the
    /// handler.
    #[account(mut, address = TREASURY_USDC @ VenueError::BadTokenAccount)]
    pub to: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// When `m` became final, for the sweep delay. A resolved market records it (`resolved_at`). A cancelled one does
/// not, so this is the latest time the clock cancels it: one second past `resolution_deadline` (`advance` step 4),
/// or, for a market the committee held, past `escalated_at + disputed_timeout` (step 3c) when that is later. An admin
/// cancel comes before the resolution deadline, so this can only lengthen its claim window, never shorten it.
pub fn final_since(m: &Market, cfg: &VenueConfig) -> i64 {
    if m.is_resolved() {
        return m.resolved_at;
    }
    let mut t = m.resolution_deadline;
    if m.escalation_tier != 0 {
        t = t.max(m.escalated_at.saturating_add(cfg.disputed_timeout));
    }
    t.saturating_add(1)
}

/// Anyone, on a closed pot of a final market, once every item has claimed or `EVIDENCE_SWEEP_DELAY` (30 days) has
/// passed since the market became final (`final_since`): moves what the pot still holds (the forfeited parts of
/// stakes, the rounding dust, and what the unclaimed items would have been paid) to `veiled`'s Treasury USDC, the
/// only place protocol money goes. The pot has no spare byte for a flag, so the sweep counts every item as settled
/// (`claimed = items`): an unclaimed item then meets `claimed == items`, which no claim can reach otherwise, and
/// EVIDENCE_CLAIM refuses it with `EvidencePotSwept`.
pub fn handle_sweep_evidence_pot(ctx: Context<SweepEvidencePot>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let pot_key = ctx.accounts.pot.key();
    let a = &ctx.accounts;
    let pot = &a.pot;
    require!(pot.closed, VenueError::EvidencePotOpen);
    require!(a.market.is_final(), VenueError::NotFinal);
    let all_claimed = pot.claimed >= pot.items;
    let after_delay = now >= final_since(&a.market, &a.config).saturating_add(EVIDENCE_SWEEP_DELAY);
    require!(all_claimed || after_delay, VenueError::EvidenceSweepTooEarly);
    let amount = pot.balance;
    require!(amount > 0, VenueError::NothingToWithdraw);
    let to = read_token_account(&a.to.to_account_info())?;
    require!(to.mint == a.config.usdc_mint, VenueError::BadMint);
    let vault = a.vault.to_account_info();
    let before = vault_balance(&vault, &a.config)?;
    transfer_from_vault(
        &a.token_program.to_account_info(),
        &vault,
        &a.to.to_account_info(),
        &a.config.to_account_info(),
        amount,
    )?;
    let after = vault_balance(&vault, &a.config)?;
    require!(after == before.checked_sub(amount).ok_or(error!(VenueError::Overflow))?, VenueError::Transfer);
    let pot = &mut ctx.accounts.pot;
    let unclaimed_items = pot.items.saturating_sub(pot.claimed);
    pot.balance = 0;
    pot.claimed = pot.items;
    emit!(EvidencePotSwept { pot: pot_key, market_id: pot.market_id, amount, unclaimed_items });
    Ok(())
}
