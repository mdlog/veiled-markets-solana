//! `execute`: the CPI entry point of the private actions (I-1 ABI, NEAR-PORT §5.2). `veiled` calls it from
//! `transact` with its Authority PDA as `caller`; the account order is fixed per action in `veiled`'s
//! `instructions/venue.rs`.
//!
//! The return data is `VenueResult { minted, usdc_out }` (Borsh, little-endian fields), from which `veiled` takes
//! only the minted amount of a note: never a USDC figure it has not measured itself (V3/V4).
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::set_return_data;

use super::resolution::settle;
use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{LiquidityChanged, MarketCreated, MarketTraded};
use crate::market_ops;
use crate::state::{Market, VenueConfig};
use crate::token::{read_token_account, transfer_from_vault};

/// The I-1 call: what a private action asks the venue to do.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct VenueCall {
    pub action: u8,
    /// USDC in (BUY, LP_ADD, CREATE: already in the vault when this runs), shares in (SELL, REDEEM, REFUND), LP
    /// units in (LP_WITHDRAW).
    pub amount_in: u64,
    /// Outcome 1..4; LP_WITHDRAW: the LP class it spends (0 regular, 1 founder); LP_ADD 0; CREATE the outcome
    /// count n (also in `extra`, which the venue reads).
    pub side: u8,
    /// Slippage bound: min shares (BUY), min USDC (SELL, LP_WITHDRAW), min LP (LP_ADD, CREATE).
    pub min_output: u64,
    /// MKT_CREATE: `n u8 || close_ts i64 LE || resolution_deadline i64 LE || metadata_hash [32]`; PARLAY_BUY:
    /// `nf1 [32] || outcome_1 … outcome_n`; EVIDENCE_COMMIT: `nf1 [32] || content_hash [32]`. Empty otherwise.
    pub extra: Vec<u8>,
}

/// The I-1 result. Anchors the ABI; `VenueResult::encode` writes exactly these bytes with `set_return_data`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VenueResult {
    /// Value of the note the venue asks `veiled` to mint.
    pub minted: u64,
    /// USDC the venue paid out to the pool (SELL, REDEEM, REFUND, LP_WITHDRAW, and the LP units of CREATE).
    pub usdc_out: u64,
}

impl VenueResult {
    /// Borsh encoding (two little-endian u64s), published as return data.
    pub fn encode(&self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[..8].copy_from_slice(&self.minted.to_le_bytes());
        out[8..].copy_from_slice(&self.usdc_out.to_le_bytes());
        out
    }
}

#[derive(Accounts)]
pub struct Execute<'info> {
    /// The authority `VenueConfig.caller_authority` names (V7): `veiled`'s Authority PDA, signing through the CPI.
    pub caller: Signer<'info>,
    /// Pays the rent of a new market (MKT_CREATE): the relayer, which signed the transaction. Unused otherwise.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: VenueConfig at `["venue"]`, the venue's own PDA: it signs the vault's transfers, so it is writable.
    /// Read as `VenueConfig` in the handler (owner and layout checked there).
    #[account(mut, address = VENUE_ADDRESS)]
    pub config: UncheckedAccount<'info>,
    /// CHECK: the venue's USDC vault, checked against the config and read as a token account.
    #[account(mut, address = VAULT_ADDRESS @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: the market, checked by the handler for every action that needs it.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: the caller's USDC account, the source of the USDC an action spends.
    #[account(mut)]
    pub caller_usdc: UncheckedAccount<'info>,
    /// CHECK: where the relayer fee goes (Treasury USDC). Unused by the venue's moves (`veiled` pays the fee from
    /// the pool itself, F-01); kept in the ABI so the account order is fixed for every action.
    #[account(mut)]
    pub fee_to: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// True for the actions whose `amount_in` is USDC paid into the vault (the others bring shares or LP units).
pub fn spends_usdc(action: u8) -> bool {
    matches!(action, ACTION_MKT_BUY | ACTION_LP_ADD | ACTION_MKT_CREATE)
}

fn require_vault(cfg: &VenueConfig, vault: &UncheckedAccount) -> Result<u64> {
    let t = read_token_account(&vault.to_account_info())?;
    require!(t.owner == VENUE_ADDRESS && t.mint == cfg.usdc_mint, VenueError::BadVault);
    Ok(t.amount)
}

/// Loads the market through its owner + discriminator (never a raw cast) and checks it is the PDA of its id.
fn load_market(acc: &UncheckedAccount) -> Result<Market> {
    require_keys_eq!(*acc.to_account_info().owner, crate::ID, VenueError::MarketMismatch);
    let m = Market::try_deserialize(&mut &acc.try_borrow_data()?[..])?;
    require_keys_eq!(acc.key(), market_address(m.id), VenueError::MarketMismatch);
    Ok(m)
}

pub fn handle_execute(ctx: Context<Execute>, call: VenueCall) -> Result<()> {
    let info = ctx.accounts.config.to_account_info();
    require_keys_eq!(*info.owner, crate::ID, VenueError::BadConfig);
    let cfg = &VenueConfig::try_deserialize(&mut &info.try_borrow_data()?[..])?;
    require_keys_eq!(ctx.accounts.caller.key(), cfg.caller_authority, VenueError::NotCallerAuthority);
    let now = Clock::get()?.unix_timestamp;
    let slot = Clock::get()?.slot;
    let vault_before = require_vault(cfg, &ctx.accounts.vault)?;

    let result = match call.action {
        ACTION_MKT_CREATE => create_market(&ctx, cfg, &call, now, slot)?,
        ACTION_MKT_BUY | ACTION_MKT_SELL | ACTION_MKT_REDEEM | ACTION_MKT_REFUND | ACTION_LP_ADD | ACTION_LP_WITHDRAW => {
            let mut m = load_market(&ctx.accounts.market)?;
            // Settle on use (N-22): the stage the clock has reached is written before the action reads it, so a
            // REDEEM pays only on a final winner and a REFUND only on a cancelled market, without a crank first.
            settle(&mut m, cfg, now, ctx.accounts.caller.key(), ctx.accounts.market.key())?;
            if matches!(call.action, ACTION_MKT_BUY | ACTION_MKT_SELL | ACTION_LP_ADD) {
                market_ops::require_trading_open(&m, now)?;
            }
            let r = match call.action {
                ACTION_MKT_BUY => mkt_buy(&ctx, cfg, &mut m, &call, slot)?,
                ACTION_MKT_SELL => mkt_sell(&ctx, cfg, &mut m, &call, slot)?,
                ACTION_MKT_REDEEM => mkt_redeem(&ctx, cfg, &mut m, &call)?,
                ACTION_MKT_REFUND => mkt_refund(&ctx, cfg, &mut m, &call)?,
                ACTION_LP_ADD => lp_add(&ctx, cfg, &mut m, &call, slot)?,
                _ => lp_withdraw(&ctx, cfg, &mut m, &call, now)?,
            };
            let mut data = ctx.accounts.market.try_borrow_mut_data()?;
            let mut w = &mut data[..];
            m.try_serialize(&mut w)?;
            r
        }
        // The launch minimal cut rides on turbo's codes (LAUNCH-DESIGN §4 "Alias"): `veiled` derives the same note
        // classes for a Launch, and for a claim a launched Market, as for a round. Any other account runs turbo
        // exactly as before, which refuses all but a TurboRound.
        crate::turbo::ACTION_TURBO_BET | crate::turbo::ACTION_TURBO_CLAIM => {
            match crate::launch::execute::alias_of(&ctx.accounts.market.to_account_info(), call.action) {
                Some(what) => crate::launch::execute::execute_launch(&ctx, cfg, &call, what, now)?,
                None => crate::turbo::execute::execute_turbo(&ctx, cfg, &call, now)?,
            }
        }
        crate::parlay::ACTION_PARLAY_BUY | crate::parlay::ACTION_PARLAY_CLAIM => {
            crate::parlay::execute::execute_parlay(&ctx, cfg, &call, now, slot)?
        }
        ACTION_EVIDENCE_COMMIT | ACTION_EVIDENCE_CLAIM => {
            crate::evidence::execute::execute_evidence(&ctx, cfg, &call, now, slot)?
        }
        _ => return err!(VenueError::BadAction),
    };

    // The vault moved by exactly what the action owes the pool, checked, never trusted. The USDC a call spends
    // is already in the vault when `execute` runs (`veiled` transfers it before the CPI); so only the payout to
    // the pool and the fee forwarded to Treasury leave it.
    let vault_after = require_vault(cfg, &ctx.accounts.vault)?;
    let expected = vault_before.checked_sub(result.usdc_out).ok_or(error!(VenueError::Overflow))?;
    require!(vault_after == expected, VenueError::Transfer);

    set_return_data(&result.encode());
    Ok(())
}

/// The USDC a USDC-spending call brings: it is already in the vault (the caller transferred it before the call:
/// `veiled` from the pool, the tests from a token account). Only the caller's account is checked here: it is
/// where a payout would go.
fn check_usdc_in(ctx: &Context<Execute>, cfg: &VenueConfig) -> Result<()> {
    let src = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(src.owner == ctx.accounts.caller.key() && src.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    Ok(())
}

/// Pays the pool: `caller_usdc` (SPL `Transfer` signed by the venue PDA). `caller_usdc` must be a token account
/// owned by `caller`, of the venue's USDC mint (as `check_usdc_in` requires): anything else is an error, never
/// a silent zero payout that would still update the market's books.
fn pay_usdc(ctx: &Context<Execute>, cfg: &VenueConfig, amount: u64) -> Result<u64> {
    let dst = read_token_account(&ctx.accounts.caller_usdc.to_account_info())?;
    require!(dst.owner == ctx.accounts.caller.key() && dst.mint == cfg.usdc_mint, VenueError::BadTokenAccount);
    transfer_from_vault(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.caller_usdc.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        amount,
    )?;
    Ok(amount)
}

fn emit_trade(m: &Market, outcome: u8, direction: u8, d: &market_ops::TradeDone) {
    emit!(MarketTraded {
        market: market_address(m.id),
        outcome,
        direction,
        usdc: d.usdc,
        shares: d.shares,
        reserves: m.reserves,
        fee_protocol: d.protocol,
        fee_creator: d.creator,
        fee_lp: d.lp,
    });
}

fn mkt_buy(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall, slot: u64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_TRADING), VenueError::Paused);
    let d = market_ops::buy(m, cfg, call.side, call.amount_in, call.min_output, slot)?;
    check_usdc_in(ctx, cfg)?;
    emit_trade(m, call.side, 1, &d);
    Ok(VenueResult { minted: d.shares, usdc_out: 0 })
}

fn mkt_sell(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall, slot: u64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_TRADING), VenueError::Paused);
    let d = market_ops::sell(m, cfg, call.side, call.amount_in, call.min_output, slot)?;
    // The seller is paid net of all three fees; the protocol fee stays in the vault (the market's pot is debited
    // by it, so the vault and the books agree).
    let net = d
        .usdc
        .checked_sub(d.protocol)
        .and_then(|v| v.checked_sub(d.creator))
        .and_then(|v| v.checked_sub(d.lp))
        .ok_or(error!(VenueError::Overflow))?;
    let paid = pay_usdc(ctx, cfg, net)?;
    emit_trade(m, call.side, 2, &d);
    Ok(VenueResult { minted: paid, usdc_out: paid })
}

fn mkt_redeem(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall) -> Result<VenueResult> {
    let q = market_ops::redeem(m, call.side, call.amount_in)?;
    let paid = pay_usdc(ctx, cfg, q)?;
    Ok(VenueResult { minted: paid, usdc_out: paid })
}

fn mkt_refund(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall) -> Result<VenueResult> {
    let q = market_ops::refund(m, call.side, call.amount_in)?;
    let paid = pay_usdc(ctx, cfg, q)?;
    Ok(VenueResult { minted: paid, usdc_out: paid })
}

fn lp_add(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall, slot: u64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_LP_ADD), VenueError::Paused);
    let lp = market_ops::lp_add(m, cfg, call.amount_in, call.min_output, slot)?;
    check_usdc_in(ctx, cfg)?;
    emit!(LiquidityChanged {
        market: market_address(m.id),
        added: true,
        usdc: call.amount_in,
        lp,
        total_lp: m.total_lp,
        reserves: m.reserves,
    });
    Ok(VenueResult { minted: lp, usdc_out: 0 })
}

fn lp_withdraw(ctx: &Context<Execute>, cfg: &VenueConfig, m: &mut Market, call: &VenueCall, now: i64) -> Result<VenueResult> {
    let out = market_ops::lp_withdraw(m, call.side, call.amount_in, call.min_output, now, m.resolved_at, cfg.winner_claim_priority)?;
    let paid = pay_usdc(ctx, cfg, out)?;
    emit!(LiquidityChanged {
        market: market_address(m.id),
        added: false,
        usdc: paid,
        lp: call.amount_in,
        total_lp: m.total_lp,
        reserves: m.reserves,
    });
    Ok(VenueResult { minted: paid, usdc_out: paid })
}

/// The `extra` of MKT_CREATE.
fn parse_create_extra(extra: &[u8]) -> Result<(u8, i64, i64, [u8; 32])> {
    require!(extra.len() == CREATE_EXTRA_LEN, VenueError::BadExtra);
    let n = extra[0];
    let close_ts = i64::from_le_bytes(extra[1..9].try_into().map_err(|_| error!(VenueError::BadExtra))?);
    let resolution_deadline = i64::from_le_bytes(extra[9..17].try_into().map_err(|_| error!(VenueError::BadExtra))?);
    let mut hash = [0u8; 32];
    hash.copy_from_slice(&extra[17..49]);
    Ok((n, close_ts, resolution_deadline, hash))
}

/// MKT_CREATE: USDC in, LP units out, the metadata hash bound.
fn create_market(ctx: &Context<Execute>, cfg: &VenueConfig, call: &VenueCall, now: i64, slot: u64) -> Result<VenueResult> {
    require!(!cfg.is_paused(PAUSE_CREATE), VenueError::Paused);
    let (n, close_ts, resolution_deadline, metadata_hash) = parse_create_extra(&call.extra)?;
    require!(metadata_hash != [0u8; 32], VenueError::BadMetadataHash);
    let close_delay = close_ts.checked_sub(now).ok_or(error!(VenueError::BadCloseTime))?;
    require!((CREATE_CLOSE_MIN_DELAY..=CREATE_CLOSE_MAX_DELAY).contains(&close_delay), VenueError::BadCloseTime);
    let resolution_delay = resolution_deadline.checked_sub(close_ts).ok_or(error!(VenueError::BadResolutionDeadline))?;
    let min_resolution_delay = cfg
        .vote_window
        .checked_mul(2)
        .and_then(|v| v.checked_add(cfg.dispute_window))
        .ok_or(error!(VenueError::Overflow))?;
    require!((min_resolution_delay..=CREATE_RESOLUTION_MAX_DELAY).contains(&resolution_delay), VenueError::BadResolutionDeadline);
    // The creation fee comes out of what the creator put in, on top of the liquidity: it funds the market's
    // resolution (its protocol fee pot, half of which pays the voters) and makes spam markets cost something. A
    // config from before the fee reads 0: the whole amount is liquidity, as before.
    let fee = cfg.creation_fee;
    require!(
        call.amount_in >= fee.checked_add(cfg.min_liquidity).ok_or(error!(VenueError::Overflow))?,
        VenueError::BelowMinLiquidity
    );
    let liquidity = call.amount_in - fee;
    let id = derive_market_id(&metadata_hash);
    let key = market_address(id);
    require_keys_eq!(ctx.accounts.market.key(), key, VenueError::BadMarketId);
    require!(ctx.accounts.market.data_is_empty(), VenueError::MarketExists);
    let (_, bump) = Pubkey::find_program_address(&[MARKET_SEED, &id.to_le_bytes()], &crate::ID);
    let space = 8 + Market::INIT_SPACE;
    let id_bytes = id.to_le_bytes();
    // The new account is the market PDA, so it signs its own creation; the payer is the relayer.
    let market_bump = [bump];
    let market_seeds: [&[u8]; 3] = [MARKET_SEED, &id_bytes, &market_bump];
    // Not a plain create_account: market addresses are public once the metadata is posted, and 1 lamport sent there
    // would make create_account fail for that market forever.
    crate::pda::create_pda(
        &ctx.accounts.payer.to_account_info(),
        &ctx.accounts.market.to_account_info(),
        &ctx.accounts.system_program,
        &market_seeds,
        space,
    )?;
    let mut m = Market::default_for_account();
    // What reaches the vault is `amount_in` (the pool sent `amount_in` + the relayer fee, which is `veiled`'s): the
    // creation fee is booked into the protocol fee pot, the rest is the market's liquidity, so the books still sum
    // to the vault.
    let lp = market_ops::create(
        &mut m,
        id,
        bump,
        n,
        liquidity,
        fee,
        metadata_hash,
        close_ts,
        resolution_deadline,
        now,
        slot,
    )?;
    require!(lp > 0 && lp >= call.min_output, VenueError::Slippage);
    {
        let info = ctx.accounts.market.to_account_info();
        let mut data = info.try_borrow_mut_data()?;
        let mut w = &mut data[..];
        m.try_serialize(&mut w)?;
    }
    check_usdc_in(ctx, cfg)?;
    emit!(MarketCreated {
        market: key,
        market_id: id,
        n,
        metadata_hash,
        close_ts,
        resolution_deadline,
        liquidity,
        lp,
        creation_fee: fee,
    });
    Ok(VenueResult { minted: lp, usdc_out: 0 })
}

