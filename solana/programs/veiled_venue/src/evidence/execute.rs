//! The private evidence actions, run by `execute` (I-1) for `veiled` (design §3.4, §4):
//!
//! - **EVIDENCE_COMMIT (16)**: USDC in (the pot's stake, already in the vault), a kind-7 note `(7, item_id, 0)` of
//!   the stake out. `extra` is `nf1 (32) ‖ content_hash (32)` (`recipient` in the proof); the remaining accounts
//!   are `[EvidencePot, Market]`. The venue derives the item id from the pot's market id and `nf1` and creates the
//!   item at that PDA (`market` in the fixed ABI), while `now < cutoff` and the market is open.
//! - **EVIDENCE_CLAIM (17)**: the whole kind-7 note in (`amount_in` = the stake), USDC out. Settles the market on
//!   use (`advance`), then pays per design §3.3 once it is final: the score-scaled amount on a resolved market for a
//!   judged item, the stake back for an unjudged item or a cancelled market. A fully lost item pays 0, which
//!   `veiled` refuses (`AmountTooSmall`), so its note stays unspent.
//!
//! Neither is pausable: there is no pause bit for evidence (the admin simply opens no pot).
use anchor_lang::prelude::*;
use anchor_lang::system_program;

use super::math;
use super::state::{EvidenceItem, EvidencePot};
use crate::constants::{ACTION_EVIDENCE_COMMIT, EVIDENCE_ITEM_SEED, EVIDENCE_POT_SEED, MARKET_SEED};
use crate::errors::VenueError;
use crate::events::{EvidenceClaimed, EvidenceCommitted};
use crate::instructions::execute::{Execute, VenueCall, VenueResult};
use crate::instructions::resolution::settle;
use crate::parlay::execute::store;
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

/// A pot through owner, discriminator and PDA of its stored market id and bump (never a raw cast).
pub fn load_pot(acc: &AccountInfo) -> Result<EvidencePot> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::EvidenceBadPot);
    let p = EvidencePot::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::EvidenceBadPot))?;
    let key = Pubkey::create_program_address(&[EVIDENCE_POT_SEED, &p.market_id.to_le_bytes(), &[p.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::EvidenceBadPot))?;
    require_keys_eq!(acc.key(), key, VenueError::EvidenceBadPot);
    Ok(p)
}

/// The pot's market: owner, discriminator, and the PDA of the pot's market id.
pub fn load_pot_market(acc: &AccountInfo, pot: &EvidencePot) -> Result<Market> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::EvidenceBadPot);
    let m = Market::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::EvidenceBadPot))?;
    require!(m.id == pot.market_id, VenueError::EvidenceBadPot);
    let key = Pubkey::create_program_address(&[MARKET_SEED, &m.id.to_le_bytes(), &[m.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::EvidenceBadPot))?;
    require_keys_eq!(acc.key(), key, VenueError::EvidenceBadPot);
    Ok(m)
}

/// An item through owner, discriminator and PDA of its stored item id and bump.
pub fn load_item(acc: &AccountInfo) -> Result<EvidenceItem> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::EvidenceBadItem);
    let it = EvidenceItem::try_deserialize(&mut &acc.try_borrow_data()?[..]).map_err(|_| error!(VenueError::EvidenceBadItem))?;
    let key = Pubkey::create_program_address(&[EVIDENCE_ITEM_SEED, &it.item_id.to_le_bytes(), &[it.bump]], &crate::ID)
        .map_err(|_| error!(VenueError::EvidenceBadItem))?;
    require_keys_eq!(acc.key(), key, VenueError::EvidenceBadItem);
    Ok(it)
}

/// The winner of a final market (1-based), `None` when it was cancelled. Gains and the funder's refund depend on it.
pub(crate) fn winner_of(m: &Market) -> Option<u8> {
    if m.is_resolved() {
        Some(m.winner)
    } else {
        None
    }
}

/// Slot `w − 1` of a per-outcome array, for a winner `w` in 1..=4.
pub(crate) fn slot_of(w: u8) -> Result<usize> {
    (w as usize).checked_sub(1).filter(|&k| k < 4).ok_or(error!(VenueError::BadOutcome))
}

/// `caller_usdc` must be a USDC token account of `caller` (the source of the stake, and where a claim pays).
fn require_caller_usdc(ctx: &Context<Execute>, cfg: &VenueConfig) -> Result<()> {
    let t = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(t.owner == ctx.accounts.caller.key() && t.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

/// Evidence's arm of `execute`. Returns the I-1 result; the caller checks the vault moved by exactly `usdc_out`.
pub fn execute_evidence(ctx: &Context<Execute>, cfg: &VenueConfig, call: &VenueCall, now: i64, slot: u64) -> Result<VenueResult> {
    let rem = ctx.remaining_accounts;
    require!(rem.len() == 2, VenueError::EvidenceBadPot);
    let (pacc, macc) = (&rem[0], &rem[1]);
    let mut pot = load_pot(pacc)?;
    let result = if call.action == ACTION_EVIDENCE_COMMIT {
        commit(ctx, cfg, &mut pot, pacc.key(), macc, call, now, slot)?
    } else {
        claim(ctx, cfg, &mut pot, pacc.key(), macc, call, now)?
    };
    store(pacc, &pot)?;
    Ok(result)
}

#[allow(clippy::too_many_arguments)]
fn commit(
    ctx: &Context<Execute>,
    cfg: &VenueConfig,
    pot: &mut EvidencePot,
    pot_key: Pubkey,
    macc: &AccountInfo,
    call: &VenueCall,
    now: i64,
    slot: u64,
) -> Result<VenueResult> {
    // The proof binds side 0 and min_output 0; `extra` is nf1 ‖ the content hash (the proven `recipient`).
    require!(call.side == 0 && call.min_output == 0 && call.extra.len() == 64, VenueError::BadExtra);
    // The market is only read (an open market has nothing for `advance` to move), so it may be passed read-only.
    let m = load_pot_market(macc, pot)?;
    require!(!pot.closed && now < pot.cutoff && !m.trading_over(now), VenueError::EvidenceCutoffPassed);
    let stake = call.amount_in;
    require!(stake == pot.stake, VenueError::EvidenceWrongStake);
    let mut nf1 = [0u8; 32];
    nf1.copy_from_slice(&call.extra[..32]);
    let mut content_hash = [0u8; 32];
    content_hash.copy_from_slice(&call.extra[32..]);
    require!(content_hash != [0u8; 32], VenueError::EvidenceBadContentHash);

    // The item: its id binds the pot's market to the spend's nullifier, so one note commits once.
    let item_id = math::item_id(pot.market_id, &nf1);
    let (key, bump) = Pubkey::find_program_address(&[EVIDENCE_ITEM_SEED, &item_id.to_le_bytes()], &crate::ID);
    let iacc = ctx.accounts.market.to_account_info();
    require_keys_eq!(iacc.key(), key, VenueError::EvidenceBadItem);
    require!(*iacc.owner == system_program::ID && iacc.data_is_empty(), VenueError::EvidenceItemExists);
    // An item's address is predictable once nf1 is public: create it even if someone pre-funded it.
    crate::pda::create_pda(
        &ctx.accounts.payer.to_account_info(),
        &iacc,
        &ctx.accounts.system_program,
        &[EVIDENCE_ITEM_SEED, &item_id.to_le_bytes(), &[bump]],
        8 + EvidenceItem::INIT_SPACE,
    )?;
    let index = pot.items;
    let item = EvidenceItem {
        item_id,
        market_id: pot.market_id,
        index,
        content_hash,
        committed_slot: slot,
        committed_at: now,
        stake,
        verdict: 0,
        judged: false,
        delta: [0; 4],
        p_refresh: [0; 4],
        p_after: [0; 4],
        receipt_hash: [0; 32],
        claimed: false,
        bump,
    };
    store(&iacc, &item)?;

    let ovf = || error!(VenueError::Overflow);
    pot.balance = pot.balance.checked_add(stake).ok_or_else(ovf)?;
    pot.items = pot.items.checked_add(1).ok_or_else(ovf)?;
    require_caller_usdc(ctx, cfg)?;
    emit!(EvidenceCommitted {
        pot: pot_key,
        item: key,
        item_id,
        market_id: pot.market_id,
        index,
        content_hash,
        stake,
        committed_at: now,
        committed_slot: slot,
        balance: pot.balance,
    });
    Ok(VenueResult { minted: stake, usdc_out: 0 })
}

fn claim(
    ctx: &Context<Execute>,
    cfg: &VenueConfig,
    pot: &mut EvidencePot,
    pot_key: Pubkey,
    macc: &AccountInfo,
    call: &VenueCall,
    now: i64,
) -> Result<VenueResult> {
    // The proof binds side 0, min_output 0 and recipient 0 for a claim; no extra bytes.
    require!(call.side == 0 && call.min_output == 0 && call.extra.is_empty(), VenueError::BadExtra);
    let iacc = ctx.accounts.market.to_account_info();
    let mut item = load_item(&iacc)?;
    let mut m = load_pot_market(macc, pot)?;
    require!(item.market_id == pot.market_id, VenueError::EvidenceBadItem);
    require!(!item.claimed, VenueError::EvidenceAlreadyClaimed);
    // The whole note is spent: a split note claims nothing until it is merged back.
    require!(call.amount_in == item.stake, VenueError::EvidenceWrongStake);
    // Settle on use (N-22), written back: a claim pays only on a final market, without a crank first.
    settle(&mut m, cfg, now, ctx.accounts.caller.key(), macc.key())?;
    store(macc, &m)?;
    require!(m.is_final(), VenueError::NotFinal);

    // Design §3.3: the score-scaled amount for a judged item on a resolved market (gains from the subsidy only),
    // the stake back otherwise (cancelled, or never judged before the close time).
    let (winner, delta, paid) = match winner_of(&m) {
        Some(w) if item.judged => {
            let k = slot_of(w)?;
            let d = item.delta[k];
            (w, d, math::payout(item.stake, d, pot.subsidy, pot.pos[k], pot.neg[k]))
        }
        Some(w) => (w, 0, item.stake),
        None => (0, 0, item.stake),
    };
    let ovf = || error!(VenueError::Overflow);
    pot.balance = pot.balance.checked_sub(paid).ok_or_else(ovf)?;
    pot.claimed = pot.claimed.checked_add(1).ok_or_else(ovf)?;
    item.claimed = true;
    store(&iacc, &item)?;
    require_caller_usdc(ctx, cfg)?;
    if paid > 0 {
        transfer_from_vault(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.caller_usdc.to_account_info(),
            &ctx.accounts.config.to_account_info(),
            paid,
        )?;
    }
    emit!(EvidenceClaimed {
        pot: pot_key,
        item: iacc.key(),
        item_id: item.item_id,
        market_id: pot.market_id,
        winner,
        judged: item.judged,
        delta,
        paid,
        balance: pot.balance,
    });
    Ok(VenueResult { minted: paid, usdc_out: paid })
}
