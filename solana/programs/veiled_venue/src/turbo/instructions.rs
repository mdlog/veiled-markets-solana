//! The public turbo instructions: `set_turbo_feed` (admin), `open_round`, `settle_round`, `cancel_round` and
//! `close_round` (permissionless; the admin may also cancel early). The private actions are in `execute.rs`.
use anchor_lang::prelude::*;
use anchor_lang::system_program;

use super::constants::*;
use super::events::{RoundCancelled, RoundClosed, RoundOpened, RoundSettled, TurboFeedSet};
use super::pyth;
use super::state::{TurboFeed, TurboRound};
use crate::constants::{CONFIG_SEED, PAUSE_TURBO, TOKEN_PROGRAM_ID, TREASURY_USDC, VENUE_ADDRESS};
use crate::errors::VenueError;
use crate::state::VenueConfig;
use crate::token::{read_token_account, transfer_from_vault};

// A closed round's id can never be opened again: `close_round` needs `now > close_ts ≥ open_ts + MIN_DURATION`,
// and `open_round` needs `now ≤ open_ts + OPEN_TOLERANCE`. Losing kind-4 notes of a closed round outlive it, so a
// reopened id would let them claim from the new round.
const _: () = assert!(MIN_DURATION >= OPEN_TOLERANCE);

/// `set_turbo_feed` settings.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct TurboFeedParams {
    /// The Pyth `PriceUpdateV2` account rounds read (owned by the Pyth receiver; checked on every use).
    pub price_account: Pubkey,
    pub feed_id: [u8; 32],
    /// Round length in seconds (60–3,600); 0 selects the 5-minute default.
    pub duration: i64,
    /// Seconds after `close_ts` that the close price may be published and settled (60–300; BTC/USD ≥ 150).
    pub close_window: i64,
    pub enabled: bool,
}

#[derive(Accounts)]
#[instruction(symbol: String)]
pub struct SetTurboFeed<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(init_if_needed, payer = admin, space = 8 + TurboFeed::INIT_SPACE, seeds = [FEED_SEED, symbol.as_bytes()], bump)]
    pub feed: Box<Account<'info, TurboFeed>>,
    pub system_program: Program<'info, System>,
}

/// Admin: creates or replaces a symbol's feed. Open rounds keep the price account, feed id and window they copied.
pub fn handle_set_turbo_feed(ctx: Context<SetTurboFeed>, symbol: String, p: TurboFeedParams) -> Result<()> {
    let s = symbol.as_bytes();
    require!(valid_symbol(s), VenueError::TurboBadSymbol);
    let duration = if p.duration == 0 { DEFAULT_DURATION } else { p.duration };
    require!((MIN_DURATION..=MAX_DURATION).contains(&duration), VenueError::TurboBadFeed);
    let min_window = if p.feed_id == BTC_USD_FEED_ID { BTC_MIN_CLOSE_WINDOW } else { MIN_CLOSE_WINDOW };
    require!((min_window..=MAX_CLOSE_WINDOW).contains(&p.close_window), VenueError::TurboBadFeed);
    require!(p.feed_id != [0u8; 32] && p.price_account != Pubkey::default(), VenueError::TurboBadFeed);
    let mut sym = [0u8; MAX_SYMBOL_LEN];
    sym[..s.len()].copy_from_slice(s);
    let f = &mut ctx.accounts.feed;
    f.bump = ctx.bumps.feed;
    f.symbol_len = s.len() as u8;
    f.symbol = sym;
    f.price_account = p.price_account;
    f.feed_id = p.feed_id;
    f.duration = duration;
    f.close_window = p.close_window;
    f.enabled = p.enabled;
    emit!(TurboFeedSet {
        feed: f.key(),
        symbol,
        price_account: p.price_account,
        feed_id: p.feed_id,
        duration,
        close_window: p.close_window,
        enabled: p.enabled,
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(symbol: String)]
pub struct OpenRound<'info> {
    /// Anyone (the keeper): pays the round's rent and gets it back from `close_round`.
    #[account(mut)]
    pub opener: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(seeds = [FEED_SEED, symbol.as_bytes()], bump = feed.bump)]
    pub feed: Box<Account<'info, TurboFeed>>,
    /// CHECK: the feed's `PriceUpdateV2`: key, owner (Pyth receiver), layout, feed id, verification and age are
    /// checked by `pyth::read_price`.
    pub price_update: UncheckedAccount<'info>,
    /// CHECK: the new round, `["round", sha256(symbol ‖ open_ts)]`: derived and created by the handler.
    #[account(mut)]
    pub round: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Creates a program-owned PDA, also when someone has already sent lamports to its address (a plain
/// `create_account` would fail then, and round addresses are predictable, so that would block a symbol's rounds).
fn create_pda<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system: &Program<'info, System>,
    seeds: &[&[u8]],
    space: usize,
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space);
    let signer = &[seeds];
    let have = target.lamports();
    if have == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(
                system.key(),
                system_program::CreateAccount { from: payer.clone(), to: target.clone() },
                signer,
            ),
            rent,
            space as u64,
            &crate::ID,
        );
    }
    let top_up = rent.saturating_sub(have);
    if top_up > 0 {
        system_program::transfer(
            CpiContext::new(system.key(), system_program::Transfer { from: payer.clone(), to: target.clone() }),
            top_up,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(system.key(), system_program::Allocate { account_to_allocate: target.clone() }, signer),
        space as u64,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(system.key(), system_program::Assign { account_to_assign: target.clone() }, signer),
        &crate::ID,
    )
}

/// Anyone: opens `symbol`'s round starting at `open_ts`, with the baseline read on chain from the feed's Pyth account
/// (fully verified, at most 60 s old, conf ≤ price/200). No price is ever an argument.
pub fn handle_open_round(ctx: Context<OpenRound>, symbol: String, open_ts: i64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    require!(!a.config.is_paused(PAUSE_TURBO), VenueError::Paused);
    let feed = &a.feed;
    require!(feed.enabled, VenueError::TurboFeedDisabled);
    let s = symbol.as_bytes();
    require!(feed.symbol_bytes() == s, VenueError::TurboBadSymbol);
    require!(feed.duration >= MIN_DURATION && open_ts > 0 && open_ts % feed.duration == 0, VenueError::TurboBadOpenTime);
    let skew = now.checked_sub(open_ts).ok_or(error!(VenueError::TurboBadOpenTime))?;
    require!(skew.unsigned_abs() <= OPEN_TOLERANCE as u64, VenueError::TurboBadOpenTime);
    let base = pyth::read_price(&a.price_update.to_account_info(), &feed.price_account, &feed.feed_id, now, BASELINE_MAX_AGE)?;
    pyth::check_price(&base)?;

    let rid = round_id(s, open_ts);
    let (key, bump) = round_address(&rid);
    let info = a.round.to_account_info();
    require_keys_eq!(info.key(), key, VenueError::TurboRoundMismatch);
    require!(*info.owner == system_program::ID && info.data_is_empty(), VenueError::TurboRoundExists);
    let space = 8 + TurboRound::INIT_SPACE;
    create_pda(&a.opener.to_account_info(), &info, &a.system_program, &[ROUND_SEED, &rid, &[bump]], space)?;

    let close_ts = open_ts.checked_add(feed.duration).ok_or(error!(VenueError::Overflow))?;
    let cutoff = betting_deadline(open_ts, close_ts).ok_or(error!(VenueError::Overflow))?;
    let round = TurboRound {
        asset_id: asset_id(&rid),
        round_id: rid,
        bump,
        status: ROUND_ACTIVE,
        winner: 0,
        symbol_len: feed.symbol_len,
        symbol: feed.symbol,
        opener: a.opener.key(),
        price_account: feed.price_account,
        feed_id: feed.feed_id,
        close_window: feed.close_window,
        baseline_price: base.price,
        baseline_conf: base.conf,
        baseline_expo: base.exponent,
        baseline_publish_time: base.publish_time,
        open_ts,
        close_ts,
        betting_deadline: cutoff,
        pool_up: 0,
        pool_down: 0,
        fee_pot: 0,
        bets_up: 0,
        bets_down: 0,
        close_price: 0,
        close_conf: 0,
        close_publish_time: 0,
        payout_pool: 0,
        winning_stake: 0,
        claimed_up: 0,
        claimed_down: 0,
        paid_out: 0,
        settled_at: 0,
        reserved: [0; 16],
    };
    {
        let mut data = info.try_borrow_mut_data()?;
        let mut w = &mut data[..];
        round.try_serialize(&mut w)?;
    }
    emit!(RoundOpened {
        round: key,
        round_id: rid,
        asset_id: round.asset_id,
        symbol,
        opener: round.opener,
        price_account: round.price_account,
        feed_id: round.feed_id,
        price: base.price,
        conf: base.conf,
        expo: base.exponent,
        publish_time: base.publish_time,
        open_ts,
        close_ts,
        betting_deadline: cutoff,
        close_window: round.close_window,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleRound<'info> {
    #[account(mut, seeds = [ROUND_SEED, round.round_id.as_ref()], bump = round.bump)]
    pub round: Box<Account<'info, TurboRound>>,
    /// CHECK: must be the round's own price account (copied from the feed at open); checked by `pyth::read_price`.
    pub price_update: UncheckedAccount<'info>,
}

/// Anyone, from `close_ts` until `close_ts + close_window` (Clock): settles on the price in the round's Pyth account,
/// which must be fully verified and published inside `[close_ts, close_ts + close_window]`. `close > baseline` is UP;
/// otherwise (a tie too) DOWN. No stake on the winning side cancels the round (every stake refunds).
pub fn handle_settle_round(ctx: Context<SettleRound>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let pu = ctx.accounts.price_update.to_account_info();
    let r = &mut ctx.accounts.round;
    require!(r.is_active(), VenueError::TurboRoundNotActive);
    require!(now >= r.close_ts, VenueError::TurboRoundNotEnded);
    let window_end = r.close_ts.checked_add(r.close_window).ok_or(error!(VenueError::Overflow))?;
    require!(now <= window_end, VenueError::TurboWindowClosed);
    // The age bound is the window below, not `now`: read without one, then bound publish_time on both sides.
    let close = pyth::read_price(&pu, &r.price_account, &r.feed_id, now, i64::MAX)?;
    require!(close.publish_time >= r.close_ts, VenueError::TurboPriceTooEarly);
    require!(close.publish_time <= window_end, VenueError::TurboPriceTooLate);
    pyth::check_price(&close)?;
    require!(close.exponent == r.baseline_expo, VenueError::TurboExpoMismatch);
    pyth::check_move(r.baseline_price, close.price)?;

    let winner = if close.price > r.baseline_price { UP } else { DOWN };
    let winning = r.pool(winner);
    r.close_price = close.price;
    r.close_conf = close.conf;
    r.close_publish_time = close.publish_time;
    r.winner = winner;
    r.payout_pool = r.pool_up.checked_add(r.pool_down).ok_or(error!(VenueError::Overflow))?;
    r.winning_stake = winning;
    r.status = if winning > 0 { ROUND_RESOLVED } else { ROUND_CANCELLED };
    r.settled_at = now;
    emit!(RoundSettled {
        round: r.key(),
        asset_id: r.asset_id,
        price_account: r.price_account,
        price: close.price,
        conf: close.conf,
        expo: close.exponent,
        publish_time: close.publish_time,
        baseline_price: r.baseline_price,
        winner,
        status: r.status,
        pool_up: r.pool_up,
        pool_down: r.pool_down,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelRound<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.as_ref()], bump = round.bump)]
    pub round: Box<Account<'info, TurboRound>>,
}

/// Cancels an unsettled round, which refunds every stake: anyone once the close window has passed with no settle;
/// the admin at any time before a settle (emergency cancel). A settled round can never be cancelled.
pub fn handle_cancel_round(ctx: Context<CancelRound>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let by_admin = ctx.accounts.signer.key() == ctx.accounts.config.admin;
    let r = &mut ctx.accounts.round;
    require!(r.is_active(), VenueError::TurboRoundNotActive);
    let window_end = r.close_ts.checked_add(r.close_window).ok_or(error!(VenueError::Overflow))?;
    require!(by_admin || now > window_end, VenueError::TurboWindowOpen);
    r.status = ROUND_CANCELLED;
    r.winner = 0;
    r.payout_pool = r.pool_up.checked_add(r.pool_down).ok_or(error!(VenueError::Overflow))?;
    r.winning_stake = 0;
    r.settled_at = now;
    emit!(RoundCancelled { round: r.key(), asset_id: r.asset_id, by_admin, pool_up: r.pool_up, pool_down: r.pool_down });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseRound<'info> {
    #[account(mut, close = opener, seeds = [ROUND_SEED, round.round_id.as_ref()], bump = round.bump)]
    pub round: Box<Account<'info, TurboRound>>,
    /// CHECK: the round's opener, who paid its rent and gets it back.
    #[account(mut, address = round.opener @ VenueError::TurboRoundMismatch)]
    pub opener: UncheckedAccount<'info>,
    /// The venue PDA: signs the vault transfer.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: `veiled`'s Treasury USDC and nothing else (F-01, N-10); the mint is checked in the handler.
    #[account(mut, address = TREASURY_USDC @ VenueError::BadTokenAccount)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// Anyone, once a settled or cancelled round owes no stake (every winner or refund claimed), or `CLAIM_TIMEOUT` after
/// it settled: moves what the round still holds (its fee pot, the payout rounding and anything unclaimed at the
/// timeout) to `veiled`'s Treasury USDC, and returns the rent to the opener.
pub fn handle_close_round(ctx: Context<CloseRound>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    let r = &a.round;
    require!(!r.is_active(), VenueError::TurboNotSettled);
    require!(now > r.close_ts, VenueError::TurboRoundNotEnded);
    let unclaimed = r.outstanding()?;
    let timed_out = now >= r.settled_at.saturating_add(CLAIM_TIMEOUT);
    require!(unclaimed == 0 || timed_out, VenueError::TurboClaimsOutstanding);
    let swept = r.held()?;
    let mint = a.config.usdc_mint;
    let v = read_token_account(&a.vault.to_account_info())?;
    require!(v.owner == VENUE_ADDRESS && v.mint == mint, VenueError::BadVault);
    let t = read_token_account(&a.treasury.to_account_info())?;
    require!(t.mint == mint, VenueError::BadMint);
    transfer_from_vault(
        &a.token_program.to_account_info(),
        &a.vault.to_account_info(),
        &a.treasury.to_account_info(),
        &a.config.to_account_info(),
        swept,
    )?;
    emit!(RoundClosed {
        round: r.key(),
        asset_id: r.asset_id,
        swept,
        fee_pot: r.fee_pot,
        unclaimed,
        rent_to: a.opener.key(),
    });
    Ok(())
}
