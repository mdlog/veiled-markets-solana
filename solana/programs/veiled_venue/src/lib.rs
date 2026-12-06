//! Veiled Markets on Solana: the native FPMM venue. `execute` is the CPI entry point `veiled` calls for private
//! actions 5–17 (I-1; launches ride on turbo's 12–13); the public instructions administer the venue and settle
//! markets. The market maker math is
//! `veiled-fpmm`, a reviewed port of the NEAR contract's `math.rs`: nothing here re-implements it.
#![allow(unexpected_cfgs)]
#![allow(clippy::result_large_err)]

use anchor_lang::prelude::*;

pub mod advance;
pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod market_ops;
pub mod pda;
pub mod state;
pub mod token;
pub mod turbo;
pub mod parlay;
pub mod evidence;
pub mod launch;

pub use constants::*;
pub use errors::VenueError;
pub use instructions::*;
pub use turbo::instructions::*;
pub use parlay::instructions::*;
pub use evidence::instructions::*;
pub use launch::instructions::*;
pub use state::{Committee, CommitteeVote, Market, TimelockedUpdate, VenueConfig, Vote};

declare_id!("8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos");

#[program]
pub mod veiled_venue {
    use super::*;

    /// Create VenueConfig and the USDC vault. Only the program's upgrade authority may call it (once).
    pub fn initialize(ctx: Context<Initialize>, params: InitializeParams) -> Result<()> {
        instructions::admin::handle_initialize(ctx, params)
    }

    /// Admin: schedule a change of the fee, limit or resolution settings after the timelock.
    pub fn propose_config(ctx: Context<AdminOnly>, update: TimelockedUpdate) -> Result<()> {
        instructions::admin::handle_propose_config(ctx, update)
    }

    /// Admin: apply the pending change once its timelock has passed.
    pub fn apply_config(ctx: Context<AdminOnly>) -> Result<()> {
        instructions::admin::handle_apply_config(ctx)
    }

    /// Admin: drop the pending change.
    pub fn cancel_config(ctx: Context<AdminOnly>) -> Result<()> {
        instructions::admin::handle_cancel_config(ctx)
    }

    /// Admin transfer, step 1 (default pubkey cancels).
    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        instructions::admin::handle_propose_admin(ctx, new_admin)
    }

    /// Admin transfer, step 2: signed by the proposed admin.
    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::admin::handle_accept_admin(ctx)
    }

    /// Guardian or admin: pause or unpause an entry action (never an exit, D-8).
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool, actions: u8) -> Result<()> {
        instructions::admin::handle_set_paused(ctx, paused, actions)
    }

    /// Guardian or admin: replace the guardian.
    pub fn set_guardian(ctx: Context<AdminOnly>, guardian: Pubkey) -> Result<()> {
        instructions::admin::handle_set_guardian(ctx, guardian)
    }

    /// Admin: replace the trading closer (the key that may close a market early).
    pub fn set_trading_closer(ctx: Context<AdminOnly>, closer: Pubkey) -> Result<()> {
        instructions::admin::handle_set_trading_closer(ctx, closer)
    }

    /// Admin: the fee every MKT_CREATE pays into the new market's protocol fee pot (≤ 100 USDC; immediate).
    pub fn set_creation_fee(ctx: Context<AdminOnly>, fee: u64) -> Result<()> {
        instructions::admin::handle_set_creation_fee(ctx, fee)
    }

    /// Anyone after the close time; before it, the admin or the trading closer: stop trading on a market.
    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        instructions::resolution::handle_close_market(ctx)
    }

    /// The Stage 1 name of `admin_resolve`: the same handler and accounts, so there is one admin path to a winner.
    pub fn resolve_admin(ctx: Context<ResolveAdmin>, winner: u8) -> Result<()> {
        instructions::resolution::handle_admin_resolve(ctx, winner)
    }

    /// Anyone, once the clock has cancelled the market (resolution deadline, committee timeout); the admin before a
    /// bonded vote has started. Opens refunds.
    pub fn cancel_market(ctx: Context<CancelMarket>) -> Result<()> {
        instructions::resolution::handle_cancel_market(ctx)
    }

    /// Admin: move the market's protocol fees to `to`. The vault is the only source.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, market: Pubkey, amount: u64) -> Result<()> {
        instructions::admin::handle_withdraw_fees(ctx, market, amount)
    }

    /// The CPI entry point of the private actions (I-1). Requires `caller_authority` to sign (V7).
    pub fn execute<'info>(ctx: Context<'info, Execute<'info>>, call: VenueCall) -> Result<()> {
        instructions::execute::handle_execute(ctx, call)
    }

    // --- turbo rounds (src/turbo) ---

    /// Admin: create or replace a symbol's turbo feed (oracle account, feed id, duration, close window, enabled).
    pub fn set_turbo_feed(ctx: Context<SetTurboFeed>, symbol: String, params: TurboFeedParams) -> Result<()> {
        turbo::instructions::handle_set_turbo_feed(ctx, symbol, params)
    }

    /// Anyone: open `symbol`'s round at `open_ts`, the baseline read from the feed's oracle account (Pyth or Chainlink).
    pub fn open_round(ctx: Context<OpenRound>, symbol: String, open_ts: i64) -> Result<()> {
        turbo::instructions::handle_open_round(ctx, symbol, open_ts)
    }

    /// Anyone, inside the close window: settle a round on its own oracle account's price.
    pub fn settle_round(ctx: Context<SettleRound>) -> Result<()> {
        turbo::instructions::handle_settle_round(ctx)
    }

    /// Anyone after the close window, the admin at any time: cancel an unsettled round (stakes refund).
    pub fn cancel_round(ctx: Context<CancelRound>) -> Result<()> {
        turbo::instructions::handle_cancel_round(ctx)
    }

    /// Anyone, once claims are done or timed out: fee pot to Treasury, rent to the opener.
    pub fn close_round(ctx: Context<CloseRound>) -> Result<()> {
        turbo::instructions::handle_close_round(ctx)
    }

    // ---------------------------------------------------------------- resolution stage (N-18..N-23)

    /// Admin (NEAR `governance_resolve`): write the committee's decision, or resolve a market nobody has bonded a
    /// vote on once trading is over.
    pub fn admin_resolve(ctx: Context<ResolveAdmin>, winner: u8) -> Result<()> {
        instructions::resolution::handle_admin_resolve(ctx, winner)
    }

    /// Admin, or the trading closer on a market open to early close: end trading now, with evidence (≤ 300 B).
    pub fn close_trading(ctx: Context<CloseMarket>, evidence: String) -> Result<()> {
        instructions::resolution::handle_close_trading(ctx, evidence)
    }

    /// Admin: open a market to, or withdraw it from, early close by the trading closer.
    pub fn set_early_close(ctx: Context<AdminMarket>, allowed: bool) -> Result<()> {
        instructions::resolution::handle_set_early_close(ctx, allowed)
    }

    /// Any wallet, once trading is over: a bonded vote (USDC into the vault; Vote PDA `["vote", market, voter]`).
    pub fn vote_outcome(ctx: Context<VoteOutcome>, outcome: u8, evidence: String) -> Result<()> {
        instructions::votes::handle_vote_outcome(ctx, outcome, evidence)
    }

    /// Anyone: count a vote whose window closed with its quorum.
    pub fn finalize_votes(ctx: Context<MarketCrank>) -> Result<()> {
        instructions::votes::handle_finalize_votes(ctx)
    }

    /// Any wallet, during the dispute window: dispute the voted outcome with `multiplier × total_bonded` USDC.
    pub fn dispute_resolution(ctx: Context<DisputeResolution>, outcome: u8) -> Result<()> {
        instructions::votes::handle_dispute_resolution(ctx, outcome)
    }

    /// Anyone, after an undisputed dispute window: make the voted outcome final.
    pub fn confirm_resolution(ctx: Context<MarketCrank>) -> Result<()> {
        instructions::votes::handle_confirm_resolution(ctx)
    }

    /// Anyone: write the stage the clock has reached (return data: the status byte).
    pub fn settle_market(ctx: Context<MarketCrank>) -> Result<()> {
        instructions::votes::handle_settle_market(ctx)
    }

    /// Admin: replace the committee (1..=15 members, quorum above half) at `["committee"]`.
    pub fn set_committee(ctx: Context<SetCommittee>, members: Vec<Pubkey>, quorum: u8) -> Result<()> {
        instructions::committee::handle_set_committee(ctx, members, quorum)
    }

    /// Anyone: send a dispute to the committee now (it goes there by itself at the dispute timeout).
    pub fn initiate_escalation(ctx: Context<MarketCrank>) -> Result<()> {
        instructions::votes::handle_initiate_escalation(ctx)
    }

    /// A committee member: vote on an escalated dispute (CommitteeVote PDA `["cvote", market, member]`).
    pub fn committee_vote_resolve(ctx: Context<CommitteeVoteResolve>, outcome: u8) -> Result<()> {
        instructions::committee::handle_committee_vote_resolve(ctx, outcome)
    }

    /// Anyone: count the committee votes passed as remaining accounts; one outcome at the quorum decides.
    pub fn finalize_committee_vote(ctx: Context<FinalizeCommitteeVote>) -> Result<()> {
        instructions::committee::handle_finalize_committee_vote(ctx)
    }

    /// The voter, once the market is final: bond back (cancel), bond + share of the losing bonds + resolver reward
    /// (win), or nothing (lose). Closes the Vote PDA to the voter.
    pub fn claim_voter_bond(ctx: Context<ClaimVoterBond>) -> Result<()> {
        instructions::votes::handle_claim_voter_bond(ctx)
    }

    /// The disputer, once the market is final: bond back (cancel) or bond + share (+ reward) when the dispute won.
    pub fn claim_dispute_bond(ctx: Context<ClaimDisputeBond>) -> Result<()> {
        instructions::votes::handle_claim_dispute_bond(ctx)
    }

    /// A committee member, once the market is final: close their CommitteeVote for its rent.
    pub fn close_committee_vote(ctx: Context<CloseCommitteeVote>) -> Result<()> {
        instructions::committee::handle_close_committee_vote(ctx)
    }

    // ---- parlays (src/parlay; the private PARLAY_BUY / PARLAY_CLAIM run through `execute`) ----

    /// Admin, once: create the parlay globals `["parlay"]` (empty pool).
    pub fn init_parlay(ctx: Context<InitParlay>, params: ParlayParams) -> Result<()> {
        parlay::instructions::handle_init_parlay(ctx, params)
    }

    /// Admin: replace the pool's settings (open tickets keep their payout and fee).
    pub fn set_parlay_config(ctx: Context<SetParlayConfig>, params: ParlayParams) -> Result<()> {
        parlay::instructions::handle_set_parlay_config(ctx, params)
    }

    /// Admin: the house margin per leg (≤ 2,000 bps) and the aggregate cap per leg market (bps of depth, 0 = none).
    pub fn set_parlay_risk(ctx: Context<SetParlayConfig>, leg_margin_bps: u16, leg_exposure_cap_bps: u16) -> Result<()> {
        parlay::instructions::handle_set_parlay_risk(ctx, leg_margin_bps, leg_exposure_cap_bps)
    }

    /// Admin: USDC from the admin's token account into the vault, booked to the parlay pool.
    pub fn fund_parlay_pool(ctx: Context<FundParlayPool>, amount: u64) -> Result<()> {
        parlay::instructions::handle_fund_parlay_pool(ctx, amount)
    }

    /// Admin: pool USDC above 110 % of the exposure to `veiled`'s Treasury USDC.
    pub fn withdraw_parlay_pool(ctx: Context<WithdrawParlayPool>, amount: u64) -> Result<()> {
        parlay::instructions::handle_withdraw_parlay_pool(ctx, amount)
    }

    /// Admin: the parlay win fees to `veiled`'s Treasury USDC.
    pub fn withdraw_parlay_fees(ctx: Context<WithdrawParlayPool>) -> Result<()> {
        parlay::instructions::handle_withdraw_parlay_fees(ctx)
    }

    /// Admin: approve or withdraw a market as a parlay leg, with its payout cap (bps of depth, 0 = default).
    pub fn set_parlay_leg(ctx: Context<SetParlayLeg>, approved: bool, cap_bps: u16) -> Result<()> {
        parlay::instructions::handle_set_parlay_leg(ctx, approved, cap_bps)
    }

    /// Anyone: settle an active ticket from its leg markets (remaining accounts, in order) and release its exposure.
    pub fn settle_ticket(ctx: Context<SettleTicket>) -> Result<()> {
        parlay::instructions::handle_settle_ticket(ctx)
    }

    /// Anyone: close a claimed or lost ticket, the rent back to its payer.
    pub fn close_ticket(ctx: Context<CloseTicket>) -> Result<()> {
        parlay::instructions::handle_close_ticket(ctx)
    }

    // ---- evidence pots (src/evidence; the private EVIDENCE_COMMIT / EVIDENCE_CLAIM run through `execute`) ----

    /// Admin, once per open market: create its evidence pot `["evidence_pot", market_id]`, the subsidy into the vault.
    pub fn open_evidence_pot(
        ctx: Context<OpenEvidencePot>,
        stake: u64,
        subsidy: u64,
        cutoff: i64,
        judge: Pubkey,
        p0: [u16; 4],
    ) -> Result<()> {
        evidence::instructions::handle_open_evidence_pot(ctx, stake, subsidy, cutoff, judge, p0)
    }

    /// The pot's judge, with no item pending and before the close time: move the forecast on public information.
    pub fn refresh_forecast(ctx: Context<RefreshForecast>, p: [u16; 4], receipt_hash: [u8; 32]) -> Result<()> {
        evidence::instructions::handle_refresh_forecast(ctx, p, receipt_hash)
    }

    /// The pot's judge, in commit order and before the close time: judge item `index` (forecasts before and after).
    pub fn judge_evidence(
        ctx: Context<JudgeEvidence>,
        index: u32,
        p_refresh: [u16; 4],
        p_after: [u16; 4],
        verdict: u8,
        receipt_hash: [u8; 32],
    ) -> Result<()> {
        evidence::instructions::handle_judge_evidence(ctx, index, p_refresh, p_after, verdict, receipt_hash)
    }

    /// Admin, once the market is final: the unearned subsidy back to the funder; claims keep working.
    pub fn close_evidence_pot(ctx: Context<CloseEvidencePot>) -> Result<()> {
        evidence::instructions::handle_close_evidence_pot(ctx)
    }

    /// Anyone, on a closed pot once every item has claimed or 30 days after the market became final: what the pot
    /// still holds (forfeits, dust, unclaimed items) to `veiled`'s Treasury USDC; unclaimed items stop claiming.
    pub fn sweep_evidence_pot(ctx: Context<SweepEvidencePot>) -> Result<()> {
        evidence::instructions::handle_sweep_evidence_pot(ctx)
    }

    // ---- launches (src/launch; the private pledge, withdrawal and exit run through `execute` on turbo's codes) ----

    /// Anyone (the API's relayer): propose a Yes/No market that opens once the crowd funds `threshold`.
    pub fn propose_launch(ctx: Context<ProposeLaunch>, params: LaunchParams) -> Result<()> {
        launch::instructions::handle_propose_launch(ctx, params)
    }

    /// Anyone, before the funding deadline: once the pledges reach the threshold with each side at 5 % or more,
    /// create the Market at the pledged odds.
    pub fn graduate_launch(ctx: Context<GraduateLaunch>) -> Result<()> {
        launch::instructions::handle_graduate_launch(ctx)
    }

    /// Admin: cancel a funding launch; every pledge withdraws in full.
    pub fn cancel_launch(ctx: Context<CancelLaunch>) -> Result<()> {
        launch::instructions::handle_cancel_launch(ctx)
    }
}
