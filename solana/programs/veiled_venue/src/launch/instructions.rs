//! The public launch instructions (design §2.2): `propose_launch` (any payer; the API's relayer in practice, so the
//! proposer's wallet never appears), `graduate_launch` (anyone, once the pledges qualify) and `cancel_launch`
//! (admin). The private pledge, withdrawal and exit are in `execute.rs`.
use anchor_lang::prelude::*;
use anchor_lang::system_program;

use super::constants::*;
use super::events::{LaunchCancelled, LaunchGraduated, LaunchProposed};
use super::math;
use super::state::{Launch, LAUNCH_ACCOUNT_LEN};
use crate::constants::{
    derive_market_id, market_address, CONFIG_SEED, CREATE_CLOSE_MAX_DELAY, CREATE_CLOSE_MIN_DELAY, CREATE_RESOLUTION_MAX_DELAY,
    MARKET_SEED, PAUSE_CREATE,
};
use crate::errors::VenueError;
use crate::events::MarketCreated;
use crate::market_ops;
use crate::parlay::execute::store;
use crate::state::{Market, VenueConfig};

/// `propose_launch` terms: the market's metadata and times (as MKT_CREATE's), the funding deadline and the threshold.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct LaunchParams {
    pub metadata_hash: [u8; 32],
    pub close_ts: i64,
    pub resolution_deadline: i64,
    pub funding_deadline: i64,
    /// Gross micro-USDC the pledges must reach.
    pub threshold: u64,
}

#[derive(Accounts)]
pub struct ProposeLaunch<'info> {
    /// Pays the launch's rent and is recorded as its proposer.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    /// CHECK: the new launch, `["launch", market_id]` of the metadata hash: derived and created by the handler.
    #[account(mut)]
    pub launch: UncheckedAccount<'info>,
    /// CHECK: the future Market PDA of the same id, only read: it must not exist yet.
    pub market: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Creates a launch with MKT_CREATE's bounds on the market's times, trading opening no earlier than an hour after the
/// funding deadline, and a threshold whose 5 % covers the creation fee (an expired launch then never costs the fee
/// pot what a created market would have paid).
pub fn handle_propose_launch(ctx: Context<ProposeLaunch>, p: LaunchParams) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    let cfg = &a.config;
    require!(!cfg.is_paused(PAUSE_CREATE), VenueError::Paused);
    require!(p.metadata_hash != [0u8; 32], VenueError::BadMetadataHash);
    let id = derive_market_id(&p.metadata_hash);
    require_keys_eq!(a.market.key(), market_address(id), VenueError::BadMarketId);
    // An MKT_CREATE of the same metadata got there first.
    require!(a.market.data_is_empty(), VenueError::MarketExists);
    let (key, bump) = launch_address(id);
    let info = a.launch.to_account_info();
    require_keys_eq!(info.key(), key, VenueError::LaunchMismatch);
    require!(*info.owner == system_program::ID && info.data_is_empty(), VenueError::LaunchExists);

    let funding = p.funding_deadline.checked_sub(now).ok_or(error!(VenueError::LaunchBadFunding))?;
    require!((LAUNCH_MIN_FUNDING..=LAUNCH_MAX_FUNDING).contains(&funding), VenueError::LaunchBadFunding);
    // A graduation lands before the funding deadline, so the market it opens always trades for at least
    // CREATE_CLOSE_MIN_DELAY, as one MKT_CREATE opens.
    let min_close = p.funding_deadline.checked_add(CREATE_CLOSE_MIN_DELAY).ok_or(error!(VenueError::Overflow))?;
    let close_delay = p.close_ts.checked_sub(now).ok_or(error!(VenueError::BadCloseTime))?;
    require!(p.close_ts >= min_close && close_delay <= CREATE_CLOSE_MAX_DELAY, VenueError::BadCloseTime);
    let resolution_delay = p.resolution_deadline.checked_sub(p.close_ts).ok_or(error!(VenueError::BadResolutionDeadline))?;
    let min_resolution_delay = cfg
        .vote_window
        .checked_mul(2)
        .and_then(|v| v.checked_add(cfg.dispute_window))
        .ok_or(error!(VenueError::Overflow))?;
    require!((min_resolution_delay..=CREATE_RESOLUTION_MAX_DELAY).contains(&resolution_delay), VenueError::BadResolutionDeadline);
    require!(p.threshold >= math::min_threshold(cfg.creation_fee), VenueError::LaunchBadThreshold);

    // The address is public once the metadata is: create it even if someone pre-funded it.
    crate::pda::create_pda(&a.payer.to_account_info(), &info, &a.system_program, &[LAUNCH_SEED, &id.to_le_bytes(), &[bump]], LAUNCH_ACCOUNT_LEN)?;
    let proposer = a.payer.key();
    store(
        &info,
        &Launch {
            market_id: id,
            bump,
            status: LAUNCH_FUNDING,
            metadata_hash: p.metadata_hash,
            close_ts: p.close_ts,
            resolution_deadline: p.resolution_deadline,
            funding_deadline: p.funding_deadline,
            threshold: p.threshold,
            pledged: [0; 2],
            pledge_count: 0,
            proposer,
            created_at: now,
            graduated_at: 0,
            launch_fee: 0,
            reserved: [0; 32],
        },
    )?;
    emit!(LaunchProposed {
        launch: key,
        market_id: id,
        metadata_hash: p.metadata_hash,
        close_ts: p.close_ts,
        resolution_deadline: p.resolution_deadline,
        funding_deadline: p.funding_deadline,
        threshold: p.threshold,
        proposer,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct GraduateLaunch<'info> {
    /// Anyone (the keeper or the relayer): pays the market's rent.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [LAUNCH_SEED, launch.market_id.to_le_bytes().as_ref()], bump = launch.bump)]
    pub launch: Box<Account<'info, Launch>>,
    /// CHECK: the launch's Market PDA (`["market", market_id]`), created by the handler.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Anyone, while the launch is funding and before its deadline: once the pledges reach the threshold with each side
/// at 5 % or more, opens the Market at the pledged odds (design §2.3). The pledged USDC is already in the vault: it
/// moves from the launch's books into the market's (`market_credits` A′ + `protocol_fees` the launch fee).
pub fn handle_graduate_launch(ctx: Context<GraduateLaunch>) -> Result<()> {
    let clock = Clock::get()?;
    let (now, slot) = (clock.unix_timestamp, clock.slot);
    require!(!ctx.accounts.config.is_paused(PAUSE_CREATE), VenueError::Paused);
    let launch_key = ctx.accounts.launch.key();
    let l = &mut ctx.accounts.launch;
    require!(l.is_funding(), VenueError::LaunchNotFunding);
    require!(now < l.funding_deadline, VenueError::LaunchExpired);
    math::check_eligible(l.pledged, l.threshold)?;
    let g = math::graduation(l.pledged)?;

    let id = l.market_id;
    let id_bytes = id.to_le_bytes();
    let (key, bump) = Pubkey::find_program_address(&[MARKET_SEED, &id_bytes], &crate::ID);
    let info = ctx.accounts.market.to_account_info();
    require_keys_eq!(info.key(), key, VenueError::BadMarketId);
    // A direct MKT_CREATE of the same hash (which never sees the launch) got there first: pledgers withdraw.
    require!(info.data_is_empty(), VenueError::MarketExists);
    crate::pda::create_pda(
        &ctx.accounts.payer.to_account_info(),
        &info,
        &ctx.accounts.system_program,
        &[MARKET_SEED, &id_bytes, &[bump]],
        8 + Market::INIT_SPACE,
    )?;
    let mut m = Market::default_for_account();
    let lp = market_ops::create(
        &mut m,
        id,
        bump,
        2,
        g.liquidity,
        g.launch_fee,
        l.metadata_hash,
        l.close_ts,
        l.resolution_deadline,
        now,
        slot,
    )?;
    market_ops::seed_launch(&mut m, &g)?;
    store(&info, &m)?;
    l.status = LAUNCH_GRADUATED;
    l.graduated_at = now;
    l.launch_fee = g.launch_fee;
    // MarketCreated as MKT_CREATE emits it, so the indexer and `/v1/venue/markets` list the market unchanged.
    emit!(MarketCreated {
        market: key,
        market_id: id,
        n: 2,
        metadata_hash: l.metadata_hash,
        close_ts: l.close_ts,
        resolution_deadline: l.resolution_deadline,
        liquidity: g.liquidity,
        lp,
        creation_fee: g.launch_fee,
    });
    emit!(LaunchGraduated {
        launch: launch_key,
        market: key,
        gross: g.gross,
        net: g.net,
        launch_fee: g.launch_fee,
        reserves: g.reserves,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelLaunch<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [LAUNCH_SEED, launch.market_id.to_le_bytes().as_ref()], bump = launch.bump)]
    pub launch: Box<Account<'info, Launch>>,
}

/// Admin: a funding launch (before or after its deadline) is cancelled, the backstop for one that breaks a standard.
/// Pledges stop and every pledger withdraws in full.
pub fn handle_cancel_launch(ctx: Context<CancelLaunch>) -> Result<()> {
    let launch = ctx.accounts.launch.key();
    let admin = ctx.accounts.admin.key();
    let l = &mut ctx.accounts.launch;
    require!(l.is_funding(), VenueError::LaunchNotFunding);
    l.status = LAUNCH_CANCELLED;
    emit!(LaunchCancelled { launch, admin, pledged: l.pledged });
    Ok(())
}
