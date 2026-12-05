//! The bonded vote (N-19), the dispute (N-20), the permissionless cranks (`finalize_votes`, `confirm_resolution`,
//! `settle_market`, N-22) and the bond claims (N-23). Every bond is USDC that moves between the signer's token
//! account and the venue's vault; the market's `bond_pool` books it, so the vault always equals
//! Σ (market_credits + protocol_fees + bond_pool + resolver_reward) over the markets.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::set_return_data;

use super::resolution::{pay_from_vault, pull_bond, settle};
use crate::advance;
use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{BondClaimed, Disputed, Escalated, Voted};
use crate::state::{Market, VenueConfig, Vote};

fn add_u(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or(error!(VenueError::Overflow))
}

fn sub_u(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or(error!(VenueError::Overflow))
}

// ------------------------------------------------------------------------------------------ vote (N-19)

#[derive(Accounts)]
pub struct VoteOutcome<'info> {
    /// The voter: signs, pays the Vote account's rent, and bonds from `voter_usdc`.
    #[account(mut)]
    pub voter: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// One per voter per market. `init_if_needed` so that a second vote fails with `AlreadyVoted`.
    #[account(
        init_if_needed,
        payer = voter,
        space = 8 + Vote::INIT_SPACE,
        seeds = [VOTE_SEED, market.key().as_ref(), voter.key().as_ref()],
        bump
    )]
    pub vote: Box<Account<'info, Vote>>,
    /// CHECK: the voter's USDC token account (owner and mint checked in the handler).
    #[account(mut)]
    pub voter_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault, checked against the config and read as a token account.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// NEAR `vote_outcome`: a bonded vote once trading is over and until the resolution deadline. The bond is
/// `max(vote_bond, 1 % (bond_floor_bps) of the market's collateral)` (K-2), taken exactly. The first vote opens the
/// window and fixes the dispute deadline after it; a window that closed short of the quorum reopens with the next
/// vote (NEAR `:538`), so one early vote cannot leave cancellation as the only way out.
pub fn handle_vote_outcome(ctx: Context<VoteOutcome>, outcome: u8, evidence: String) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(evidence.len() <= MAX_EVIDENCE, VenueError::EvidenceTooLong);
    require!(ctx.accounts.vote.voter == Pubkey::default(), VenueError::AlreadyVoted);
    let voter = ctx.accounts.voter.key();
    let key = ctx.accounts.market.key();
    let (bond, first) = {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        settle(m, cfg, now, voter, key)?;
        require!(outcome >= 1 && outcome <= m.n, VenueError::BadOutcome);
        require!(now <= m.resolution_deadline, VenueError::ResolutionExpired);
        match m.status {
            STATUS_CLOSED | STATUS_PENDING_RESOLUTION => {}
            STATUS_ACTIVE if now >= m.close_ts => {}
            STATUS_ACTIVE => return err!(VenueError::TradingOpen),
            STATUS_PENDING_FINALIZATION | STATUS_DISPUTED => return err!(VenueError::VotingClosed),
            _ => return err!(VenueError::WrongStage),
        }
        if m.total_voters == 0 || (now > m.voting_deadline && m.total_voters < cfg.min_voters) {
            m.voting_deadline = now.checked_add(cfg.vote_window).ok_or(error!(VenueError::Overflow))?;
            m.dispute_deadline =
                m.voting_deadline.checked_add(cfg.dispute_window).ok_or(error!(VenueError::Overflow))?;
        } else {
            require!(now <= m.voting_deadline, VenueError::VotingClosed);
        }
        let bond = advance::required_vote_bond(m, cfg)?;
        let o = (outcome - 1) as usize;
        let first = m.bonds[o] == 0;
        m.bonds[o] = add_u(m.bonds[o], bond)?;
        m.total_voters = m.total_voters.checked_add(1).ok_or(error!(VenueError::TooManyVoters))?;
        m.total_bonded = add_u(m.total_bonded, bond)?;
        m.bond_pool = add_u(m.bond_pool, bond)?;
        m.status = STATUS_PENDING_RESOLUTION;
        (bond, first)
    };
    {
        let a = &ctx.accounts;
        pull_bond(
            &a.token_program.to_account_info(),
            &a.voter_usdc.to_account_info(),
            &a.vault.to_account_info(),
            &a.voter.to_account_info(),
            &a.config,
            bond,
        )?;
    }
    let v = &mut ctx.accounts.vote;
    v.version = 1;
    v.bump = ctx.bumps.vote;
    v.market = key;
    v.voter = voter;
    v.outcome = outcome;
    v.first = first;
    v.bond = bond;
    v.reward = 0;
    v.voted_at = now;
    v.evidence = evidence.clone();
    let m = &ctx.accounts.market;
    emit!(Voted {
        market: key,
        voter,
        outcome,
        bond,
        first,
        evidence,
        voting_deadline: m.voting_deadline,
        dispute_deadline: m.dispute_deadline,
        total_voters: m.total_voters,
        total_bonded: m.total_bonded,
    });
    Ok(())
}

// ------------------------------------------------------------------------------------------ permissionless cranks

#[derive(Accounts)]
pub struct MarketCrank<'info> {
    /// Anyone (named in the events as the actor).
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// NEAR `finalize_votes`: counts a vote whose window closed with its quorum. Optional: the next call that touches
/// the market counts it anyway.
pub fn handle_finalize_votes(ctx: Context<MarketCrank>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let caller = ctx.accounts.caller.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    require!(m.status == STATUS_PENDING_RESOLUTION && !m.tally_finalized, VenueError::WrongStage);
    require!(now > m.voting_deadline, VenueError::VotingOpen);
    require!(m.total_voters >= cfg.min_voters, VenueError::NoQuorum);
    let fx = settle(m, cfg, now, caller, key)?;
    require!(fx.counted.is_some(), VenueError::WrongStage);
    Ok(())
}

/// NEAR `confirm_resolution`: makes the voted outcome final once the dispute window has passed undisputed (counting
/// the vote first if nobody has). Optional, like `finalize_votes`.
pub fn handle_confirm_resolution(ctx: Context<MarketCrank>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let caller = ctx.accounts.caller.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    require!(
        m.status == STATUS_PENDING_RESOLUTION || m.status == STATUS_PENDING_FINALIZATION,
        VenueError::WrongStage
    );
    let fx = settle(m, cfg, now, caller, key)?;
    if fx.resolved.is_none() {
        return if m.status == STATUS_PENDING_FINALIZATION {
            err!(VenueError::DisputeWindowOpen)
        } else {
            err!(VenueError::WrongStage)
        };
    }
    Ok(())
}

/// NEAR `settle_market`: anyone writes the stage the clock has reached; the return data is the status (1 byte).
pub fn handle_settle_market(ctx: Context<MarketCrank>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let caller = ctx.accounts.caller.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    let fx = settle(m, cfg, now, caller, key)?;
    set_return_data(&[fx.status]);
    Ok(())
}

/// NEAR `initiate_escalation`: anyone sends a dispute to the committee, which then has `disputed_timeout` to decide
/// before the market is cancelled. A dispute nobody escalates goes there by itself at its timeout (T-2).
pub fn handle_initiate_escalation(ctx: Context<MarketCrank>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let caller = ctx.accounts.caller.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    settle(m, cfg, now, caller, key)?;
    require!(m.status == STATUS_DISPUTED, VenueError::WrongStage);
    require!(m.escalation_tier == 0, VenueError::AlreadyEscalated);
    m.escalation_tier = TIER_COMMITTEE;
    m.escalated_at = now;
    emit!(Escalated {
        market: key,
        actor: caller,
        reason: ESCALATE_MANUAL,
        escalated_at: now,
        committee_deadline: now.saturating_add(cfg.disputed_timeout),
    });
    Ok(())
}

// ------------------------------------------------------------------------------------------ dispute (N-20)

#[derive(Accounts)]
pub struct DisputeResolution<'info> {
    pub disputer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: the disputer's USDC token account (owner and mint checked in the handler).
    #[account(mut)]
    pub disputer_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// NEAR `dispute_resolution`: from the count of the vote until the dispute deadline, one dispute proposing another
/// outcome, with a bond of `dispute_bond_multiplier × total_bonded` (taken exactly: the minimum NEAR required).
pub fn handle_dispute_resolution(ctx: Context<DisputeResolution>, outcome: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let disputer = ctx.accounts.disputer.key();
    let key = ctx.accounts.market.key();
    let (bond, original) = {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        settle(m, cfg, now, disputer, key)?;
        require!(!m.has_dispute(), VenueError::AlreadyDisputed);
        require!(m.status == STATUS_PENDING_FINALIZATION, VenueError::WrongStage);
        require!(now <= m.dispute_deadline, VenueError::WrongStage);
        require!(outcome >= 1 && outcome <= m.n, VenueError::BadOutcome);
        require!(outcome != m.voted_outcome, VenueError::SameOutcome);
        let bond = advance::required_dispute_bond(m, cfg)?;
        require!(bond > 0, VenueError::WrongStage);
        let original = m.voted_outcome;
        m.disputer = disputer;
        m.dispute_outcome = outcome;
        m.dispute_bond = bond;
        m.disputed_at = now;
        m.dispute_claimed = false;
        m.bond_pool = add_u(m.bond_pool, bond)?;
        m.status = STATUS_DISPUTED;
        (bond, original)
    };
    let a = &ctx.accounts;
    pull_bond(
        &a.token_program.to_account_info(),
        &a.disputer_usdc.to_account_info(),
        &a.vault.to_account_info(),
        &a.disputer.to_account_info(),
        &a.config,
        bond,
    )?;
    emit!(Disputed { market: key, disputer, original_outcome: original, proposed_outcome: outcome, bond, disputed_at: now });
    Ok(())
}

// ------------------------------------------------------------------------------------------ claims (N-23)

/// What one claim pays: (bond back, share of the losing bonds, resolver reward).
struct Payout {
    bond: u64,
    share: u64,
    reward: u64,
}

impl Payout {
    fn total(&self) -> Result<u64> {
        add_u(add_u(self.bond, self.share)?, self.reward)
    }
}

#[derive(Accounts)]
pub struct ClaimVoterBond<'info> {
    /// The voter; gets the Vote account's rent back (it is closed by the claim).
    #[account(mut)]
    pub voter: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        close = voter,
        seeds = [VOTE_SEED, market.key().as_ref(), voter.key().as_ref()],
        bump = vote.bump
    )]
    pub vote: Box<Account<'info, Vote>>,
    /// CHECK: the voter's USDC token account (owner and mint checked when anything is paid).
    #[account(mut)]
    pub voter_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// NEAR `claim_voter_bond`, once the market is final:
/// - cancelled: the bond back;
/// - resolved, a winning vote: the bond, its pro-rata share of the losing bonds (K-2) and its pro-rata share, by
///   bond, of the resolver reward set aside at resolution (`advance::voter_reward`; pulled here). NEAR paid the whole
///   reward to the first voter of the winner, so the other correct voters a quorum needs earned nothing;
/// - resolved, a losing vote: nothing (the bond was slashed to the winners).
///
/// The Vote account is closed in every case, so its rent goes back to the voter and a second claim finds nothing.
pub fn handle_claim_voter_bond(ctx: Context<ClaimVoterBond>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let voter = ctx.accounts.voter.key();
    let key = ctx.accounts.market.key();
    let (vote_outcome, vote_bond) = {
        let v = &ctx.accounts.vote;
        (v.outcome, v.bond)
    };
    let p = {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        settle(m, cfg, now, voter, key)?;
        require!(m.is_final(), VenueError::NotFinal);
        if m.is_cancelled() {
            m.bond_pool = sub_u(m.bond_pool, vote_bond)?;
            Payout { bond: vote_bond, share: 0, reward: 0 }
        } else if vote_outcome == m.winner {
            // The reward reads the winning stake still unclaimed, so it is taken before the claim is booked.
            let reward = advance::voter_reward(m, vote_bond)?;
            let share = advance::winning_share(m, vote_bond)?;
            advance::book_winning_claim(m, vote_bond, share)?;
            Payout { bond: vote_bond, share, reward }
        } else {
            Payout { bond: 0, share: 0, reward: 0 }
        }
    };
    let paid = p.total()?;
    {
        let a = &ctx.accounts;
        pay_from_vault(
            &a.token_program.to_account_info(),
            &a.vault.to_account_info(),
            &a.voter_usdc.to_account_info(),
            &a.config.to_account_info(),
            &voter,
            &a.config,
            paid,
        )?;
    }
    ctx.accounts.vote.reward = p.reward;
    emit!(BondClaimed {
        market: key,
        claimant: voter,
        kind: CLAIM_VOTE,
        outcome: vote_outcome,
        bond: p.bond,
        slash_share: p.share,
        reward: p.reward,
        paid,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ClaimDisputeBond<'info> {
    pub disputer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: the disputer's USDC token account (owner and mint checked in the handler).
    #[account(mut)]
    pub disputer_usdc: UncheckedAccount<'info>,
    /// CHECK: the venue's vault.
    #[account(mut, address = config.vault @ VenueError::BadVault)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

/// NEAR `claim_dispute_bond`: the bond back on a cancel; on a resolution for the proposed outcome, the bond, its
/// pro-rata share of the losing bonds and its pro-rata share of the resolver reward: the dispute bond is winning stake
/// like a vote's, so a disputer nobody else sided with is all of it and takes the whole reward (NEAR's rule). A
/// dispute that lost was slashed.
pub fn handle_claim_dispute_bond(ctx: Context<ClaimDisputeBond>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let disputer = ctx.accounts.disputer.key();
    let key = ctx.accounts.market.key();
    let (p, outcome) = {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        settle(m, cfg, now, disputer, key)?;
        require!(m.has_dispute() && m.disputer == disputer, VenueError::NotDisputer);
        require!(!m.dispute_claimed, VenueError::AlreadyClaimed);
        require!(m.is_final(), VenueError::NotFinal);
        let bond = m.dispute_bond;
        let w = m.winner;
        let p = if m.is_cancelled() {
            m.bond_pool = sub_u(m.bond_pool, bond)?;
            Payout { bond, share: 0, reward: 0 }
        } else {
            require!(m.dispute_outcome == w, VenueError::LosingDispute);
            let reward = advance::voter_reward(m, bond)?;
            let share = advance::winning_share(m, bond)?;
            advance::book_winning_claim(m, bond, share)?;
            Payout { bond, share, reward }
        };
        m.dispute_claimed = true;
        (p, m.dispute_outcome)
    };
    let paid = p.total()?;
    let a = &ctx.accounts;
    pay_from_vault(
        &a.token_program.to_account_info(),
        &a.vault.to_account_info(),
        &a.disputer_usdc.to_account_info(),
        &a.config.to_account_info(),
        &disputer,
        &a.config,
        paid,
    )?;
    emit!(BondClaimed {
        market: key,
        claimant: disputer,
        kind: CLAIM_DISPUTE,
        outcome,
        bond: p.bond,
        slash_share: p.share,
        reward: p.reward,
        paid,
    });
    Ok(())
}
