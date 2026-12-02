//! The resolution committee (N-21): the admin names it (`set_committee`), its members vote on an escalated dispute
//! (`committee_vote_resolve`, one CommitteeVote PDA each) and anyone counts the votes (`finalize_committee_vote`).
//! The decision is applied by the next touch of the market (`advance`), by `settle_market` or by `admin_resolve`.
use anchor_lang::prelude::*;

use super::resolution::settle;
use crate::constants::*;
use crate::errors::VenueError;
use crate::events::{CommitteeDecided, CommitteeSet, CommitteeVoted};
use crate::state::{Committee, CommitteeVote, Market, VenueConfig};

/// NEAR `check_committee`: 1..=15 distinct members (none the default key) and a quorum above half of them, so two
/// outcomes can never both reach it.
pub fn check_committee(members: &[Pubkey], quorum: u8) -> Result<()> {
    require!((1..=MAX_COMMITTEE).contains(&members.len()), VenueError::BadCommittee);
    for (i, m) in members.iter().enumerate() {
        require!(*m != Pubkey::default() && !members[..i].contains(m), VenueError::BadCommittee);
    }
    let n = members.len() as u8;
    require!(quorum > n / 2 && quorum <= n, VenueError::BadCommittee);
    Ok(())
}

#[derive(Accounts)]
pub struct SetCommittee<'info> {
    /// The admin; pays the Committee account's rent the first time.
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VenueError::NotAdmin)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(
        init_if_needed,
        payer = admin,
        space = 8 + Committee::INIT_SPACE,
        seeds = [COMMITTEE_SEED],
        bump
    )]
    pub committee: Box<Account<'info, Committee>>,
    pub system_program: Program<'info, System>,
}

/// NEAR `set_committee`, admin only: replaces the members and the quorum (mirrored into the config's
/// `committee_quorum`, which is not timelocked for that reason). Votes of members no longer on it stop counting.
pub fn handle_set_committee(ctx: Context<SetCommittee>, members: Vec<Pubkey>, quorum: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    check_committee(&members, quorum)?;
    let c = &mut ctx.accounts.committee;
    c.version = 1;
    c.bump = ctx.bumps.committee;
    c.quorum = quorum;
    c.members = members.clone();
    c.updated_at = now;
    c.reserved = [0; 32];
    ctx.accounts.config.committee_quorum = quorum;
    emit!(CommitteeSet { members, quorum });
    Ok(())
}

#[derive(Accounts)]
pub struct CommitteeVoteResolve<'info> {
    /// A committee member; pays the CommitteeVote account's rent.
    #[account(mut)]
    pub member: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(seeds = [COMMITTEE_SEED], bump = committee.bump)]
    pub committee: Box<Account<'info, Committee>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init_if_needed,
        payer = member,
        space = 8 + CommitteeVote::INIT_SPACE,
        seeds = [CVOTE_SEED, market.key().as_ref(), member.key().as_ref()],
        bump
    )]
    pub cvote: Box<Account<'info, CommitteeVote>>,
    pub system_program: Program<'info, System>,
}

/// NEAR `committee_vote_resolve`: a member's vote on an escalated dispute, while the committee's time runs (once it
/// has run out, `advance` has cancelled the market). One vote per member per market.
pub fn handle_committee_vote_resolve(ctx: Context<CommitteeVoteResolve>, outcome: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let member = ctx.accounts.member.key();
    require!(ctx.accounts.committee.contains(&member), VenueError::NotCommittee);
    require!(ctx.accounts.cvote.member == Pubkey::default(), VenueError::AlreadyVoted);
    let key = ctx.accounts.market.key();
    {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        // Checked before settling: the next touch applies a decision (the market is then RESOLVED).
        require!(m.resolution_flags & FLAG_COMMITTEE_FINALIZED == 0, VenueError::CommitteeDecided);
        settle(m, cfg, now, member, key)?;
        require!(m.status == STATUS_DISPUTED, VenueError::WrongStage);
        require!(m.escalation_tier == TIER_COMMITTEE, VenueError::NotEscalated);
        require!(outcome >= 1 && outcome <= m.n, VenueError::BadOutcome);
    }
    let v = &mut ctx.accounts.cvote;
    v.version = 1;
    v.bump = ctx.bumps.cvote;
    v.market = key;
    v.member = member;
    v.outcome = outcome;
    v.voted_at = now;
    emit!(CommitteeVoted { market: key, member, outcome });
    Ok(())
}

#[derive(Accounts)]
pub struct FinalizeCommitteeVote<'info> {
    /// Anyone.
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(seeds = [COMMITTEE_SEED], bump = committee.bump)]
    pub committee: Box<Account<'info, Committee>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    // remaining_accounts: the market's CommitteeVote accounts to count.
}

/// Reads one CommitteeVote from `remaining_accounts`: owned by this program, of the right type, at its PDA, for
/// this market.
fn read_cvote(acc: &AccountInfo, market: &Pubkey) -> Result<CommitteeVote> {
    require_keys_eq!(*acc.owner, crate::ID, VenueError::BadCommitteeVote);
    let v = {
        let data = acc.try_borrow_data()?;
        let mut slice: &[u8] = &data;
        CommitteeVote::try_deserialize(&mut slice).map_err(|_| error!(VenueError::BadCommitteeVote))?
    };
    require_keys_eq!(v.market, *market, VenueError::BadCommitteeVote);
    let pda = Pubkey::create_program_address(
        &[CVOTE_SEED, market.as_ref(), v.member.as_ref(), &[v.bump]],
        &crate::ID,
    )
    .map_err(|_| error!(VenueError::BadCommitteeVote))?;
    require_keys_eq!(pda, acc.key(), VenueError::BadCommitteeVote);
    Ok(v)
}

/// NEAR `finalize_committee_vote`: counts the CommitteeVote accounts passed in `remaining_accounts` (members still on
/// the committee only, each once). One outcome needs `quorum` votes; as the quorum is above half of the members,
/// leaving a vote out can only fail the count, never change its result. The decision is written as the committee's;
/// the next touch of the market resolves it.
pub fn handle_finalize_committee_vote(ctx: Context<FinalizeCommitteeVote>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let caller = ctx.accounts.caller.key();
    let key = ctx.accounts.market.key();
    {
        let cfg = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        require!(m.resolution_flags & FLAG_COMMITTEE_FINALIZED == 0, VenueError::CommitteeDecided);
        settle(m, cfg, now, caller, key)?;
        require!(m.status == STATUS_DISPUTED, VenueError::WrongStage);
        require!(m.escalation_tier == TIER_COMMITTEE, VenueError::NotEscalated);
    }
    let committee = &ctx.accounts.committee;
    let quorum = committee.quorum as usize;
    let mut seen: Vec<Pubkey> = Vec::with_capacity(MAX_COMMITTEE);
    let mut counts = [0usize; 4];
    let n = ctx.accounts.market.n;
    for acc in ctx.remaining_accounts.iter() {
        let v = read_cvote(acc, &key)?;
        require!(!seen.contains(&v.member), VenueError::BadCommitteeVote);
        seen.push(v.member);
        if !committee.contains(&v.member) {
            continue;
        }
        require!(v.outcome >= 1 && v.outcome <= n, VenueError::BadCommitteeVote);
        counts[(v.outcome - 1) as usize] += 1;
    }
    let total: usize = counts.iter().sum();
    require!(quorum > 0 && total >= quorum, VenueError::NoQuorum);
    let max = counts.iter().copied().max().unwrap_or(0);
    let leaders: Vec<usize> = (0..4).filter(|&k| counts[k] == max).collect();
    require!(max >= quorum && leaders.len() == 1, VenueError::NoMajority);
    let outcome = leaders[0] as u8 + 1;
    let m = &mut ctx.accounts.market;
    m.committee_outcome = outcome;
    m.committee_at = now;
    m.resolution_flags |= FLAG_COMMITTEE_FINALIZED;
    emit!(CommitteeDecided { market: key, outcome, votes: max as u8, decided_at: now });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseCommitteeVote<'info> {
    #[account(mut)]
    pub member: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, VenueConfig>>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        close = member,
        seeds = [CVOTE_SEED, market.key().as_ref(), member.key().as_ref()],
        bump = cvote.bump
    )]
    pub cvote: Box<Account<'info, CommitteeVote>>,
}

/// A member takes back the rent of their CommitteeVote once the market is final (it can no longer count).
pub fn handle_close_committee_vote(ctx: Context<CloseCommitteeVote>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let member = ctx.accounts.member.key();
    let key = ctx.accounts.market.key();
    let cfg = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    settle(m, cfg, now, member, key)?;
    require!(m.is_final(), VenueError::NotFinal);
    Ok(())
}
