//! The venue's resolution stage alone (no `veiled`): bonded votes and the reopened window (N-19), disputes (N-20),
//! the committee and the T-2 timeout (N-21), settle on use (N-22), bond claims with K-2 slashing and the resolver
//! reward (N-23), the early close (N-18), the K-2 bond floor, and the carved layout. Ports the NEAR resolution
//! tests (`governance_tests.rs`, `behaviour_tests.rs`, `integration-tests/tests/markets.rs`) to unix seconds.
//!
//! After every step: Σ (market_credits + protocol_fees + bond_pool + resolver_reward) == vault balance.
use anchor_lang::Space;
use veiled_tests::*;
use venue::events as ev;
use venue::VenueCall;

const DAY: i64 = 86_400;
/// Anchor's AccountNotInitialized (a claim after the Vote account was closed).
const ACCOUNT_NOT_INITIALIZED: u32 = 3012;
/// Anchor's ConstraintSeeds.
const CONSTRAINT_SEEDS: u32 = 2006;

struct W {
    env: Env,
    auth: Keypair,
    auth_usdc: Pubkey,
    /// Every market created: the solvency check sums them all.
    ids: Vec<u64>,
}

/// A wallet with SOL and its own USDC account.
struct Who {
    kp: Keypair,
    usdc: Pubkey,
}

impl Who {
    fn key(&self) -> Pubkey {
        self.kp.pubkey()
    }
}

fn world() -> W {
    let mut env = Env::new();
    let auth = Keypair::new();
    env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
    let auth_usdc = Pubkey::new_unique();
    let usdc = env.usdc;
    env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 100_000 * USDC);
    ok(env.venue_initialize(auth.pubkey()));
    W { env, auth, auth_usdc, ids: vec![] }
}

fn who(w: &mut W) -> Who {
    let (kp, usdc) = w.env.venue_caller(1_000 * USDC);
    Who { kp, usdc }
}

fn code(e: VenueError) -> u32 {
    venue_code_of(e)
}

fn mk(id: u64) -> Pubkey {
    venue_market_pda(id)
}

fn admin(w: &W) -> Keypair {
    w.env.admin.insecure_clone()
}

fn books(w: &W) {
    w.env.check_venue_books(&w.ids);
}

fn meta(label: &str) -> [u8; 32] {
    let mut h = [0u8; 32];
    h.copy_from_slice(&Sha256::digest(label.as_bytes()));
    h
}

fn send1(w: &mut W, ix: Instruction, s: &Keypair) -> Res {
    let k = s.insecure_clone();
    w.env.send(&[ix], &[&k])
}

/// Sends the caller's USDC for a USDC-spending action into the vault first, as `veiled` does.
fn fund(w: &mut W, amount: u64) {
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(w.auth_usdc, false),
            AccountMeta::new(VENUE_VAULT, false),
            AccountMeta::new_readonly(w.auth.pubkey(), true),
        ],
        data: {
            let mut d = vec![3u8];
            d.extend_from_slice(&amount.to_le_bytes());
            d
        },
    };
    let a = w.auth.insecure_clone();
    ok(w.env.send(&[ix], &[&a]));
}

/// A market closing `close_in` from now, with its resolution deadline `resolve_in` after the close.
fn create_times(w: &mut W, n: u8, liquidity: u64, close_in: i64, resolve_in: i64) -> u64 {
    let hash = meta(&format!("resolution-{n}-{liquidity}-{}", rand::random::<u64>()));
    fund(w, liquidity);
    let close_ts = w.env.now() + close_in;
    let a = w.auth.insecure_clone();
    ok(w.env.venue_create_times(&a, w.auth_usdc, n, liquidity, hash, close_ts, close_ts + resolve_in));
    let id = venue_id(&hash);
    w.ids.push(id);
    id
}

/// A market closing in an hour, with ten days to resolve (room for a dispute and the committee).
fn create(w: &mut W, n: u8, liquidity: u64) -> u64 {
    create_times(w, n, liquidity, 3_600, 10 * DAY)
}

fn call(action: u8, amount_in: u64, side: u8) -> VenueCall {
    VenueCall { action, amount_in, side, min_output: 0, extra: vec![] }
}

fn exec(w: &mut W, id: u64, c: VenueCall) -> Res {
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, mk(id), c)
}

fn buy(w: &mut W, id: u64, side: u8, amount: u64) -> Res {
    fund(w, amount);
    exec(w, id, call(ACTION_MKT_BUY, amount, side))
}

/// A buy whose USDC never reaches the vault (it must fail, and books nothing).
fn buy_unfunded(w: &mut W, id: u64, side: u8, amount: u64) -> Res {
    exec(w, id, call(ACTION_MKT_BUY, amount, side))
}

fn redeem(w: &mut W, id: u64, side: u8, shares: u64) -> Res {
    exec(w, id, call(ACTION_MKT_REDEEM, shares, side))
}

fn refund(w: &mut W, id: u64, side: u8, shares: u64) -> Res {
    exec(w, id, call(ACTION_MKT_REFUND, shares, side))
}

/// The bond a vote costs now: max(vote_bond, ceil(market_credits × bond_floor_bps / 10,000)) (K-2).
fn bond_now(w: &W, id: u64) -> u64 {
    let m = w.env.venue_market(id);
    let c = w.env.venue_config();
    let floor = (m.market_credits as u128 * c.bond_floor_bps as u128).div_ceil(10_000) as u64;
    c.vote_bond.max(floor)
}

// ------------------------------------------------------------------ instructions

fn vote_with(w: &mut W, id: u64, v: &Who, from: Pubkey, outcome: u8, evidence: &str) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::VoteOutcome {
            voter: v.key(),
            config: VENUE_CONFIG,
            market: mk(id),
            vote: venue_vote_pda(&mk(id), &v.key()),
            voter_usdc: from,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::VoteOutcome { outcome, evidence: evidence.to_string() }.data(),
    };
    send1(w, ix, &v.kp)
}

fn vote(w: &mut W, id: u64, v: &Who, outcome: u8) -> Res {
    let from = v.usdc;
    vote_with(w, id, v, from, outcome, "ipfs://receipt")
}

#[derive(Clone, Copy)]
enum Crank {
    Finalize,
    Confirm,
    Settle,
    Escalate,
}

fn crank(w: &mut W, id: u64, c: Crank, by: &Keypair) -> Res {
    let data = match c {
        Crank::Finalize => venue::instruction::FinalizeVotes {}.data(),
        Crank::Confirm => venue::instruction::ConfirmResolution {}.data(),
        Crank::Settle => venue::instruction::SettleMarket {}.data(),
        Crank::Escalate => venue::instruction::InitiateEscalation {}.data(),
    };
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::MarketCrank { caller: by.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data,
    };
    send1(w, ix, by)
}

/// `settle_market` by the test caller: returns the transaction (its return data is the status).
fn settle(w: &mut W, id: u64) -> Sent {
    let a = w.auth.insecure_clone();
    ok(crank(w, id, Crank::Settle, &a))
}

fn status_of(s: &Sent) -> u8 {
    s.meta.return_data.data[0]
}

fn dispute_with(w: &mut W, id: u64, d: &Who, from: Pubkey, outcome: u8) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::DisputeResolution {
            disputer: d.key(),
            config: VENUE_CONFIG,
            market: mk(id),
            disputer_usdc: from,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::DisputeResolution { outcome }.data(),
    };
    send1(w, ix, &d.kp)
}

fn dispute(w: &mut W, id: u64, d: &Who, outcome: u8) -> Res {
    let from = d.usdc;
    dispute_with(w, id, d, from, outcome)
}

fn set_committee_by(w: &mut W, signer: &Keypair, members: &[Pubkey], quorum: u8) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetCommittee {
            admin: signer.pubkey(),
            config: VENUE_CONFIG,
            committee: venue_committee_pda(),
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::SetCommittee { members: members.to_vec(), quorum }.data(),
    };
    send1(w, ix, signer)
}

fn set_committee(w: &mut W, members: &[&Who], quorum: u8) -> Res {
    let a = admin(w);
    let keys: Vec<Pubkey> = members.iter().map(|m| m.key()).collect();
    set_committee_by(w, &a, &keys, quorum)
}

fn cvote(w: &mut W, id: u64, m: &Who, outcome: u8) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CommitteeVoteResolve {
            member: m.key(),
            config: VENUE_CONFIG,
            committee: venue_committee_pda(),
            market: mk(id),
            cvote: venue_cvote_pda(&mk(id), &m.key()),
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::CommitteeVoteResolve { outcome }.data(),
    };
    send1(w, ix, &m.kp)
}

/// `finalize_committee_vote` counting exactly the accounts `accs` (remaining accounts).
fn finalize_accs(w: &mut W, id: u64, accs: &[Pubkey]) -> Res {
    let mut metas = venue::accounts::FinalizeCommitteeVote {
        caller: w.auth.pubkey(),
        config: VENUE_CONFIG,
        committee: venue_committee_pda(),
        market: mk(id),
    }
    .to_account_metas(None);
    metas.extend(accs.iter().map(|k| AccountMeta::new_readonly(*k, false)));
    let ix = Instruction { program_id: VENUE, accounts: metas, data: venue::instruction::FinalizeCommitteeVote {}.data() };
    let a = w.auth.insecure_clone();
    send1(w, ix, &a)
}

/// `finalize_committee_vote` counting the CommitteeVotes of `members`.
fn finalize(w: &mut W, id: u64, members: &[&Who]) -> Res {
    let accs: Vec<Pubkey> = members.iter().map(|m| venue_cvote_pda(&mk(id), &m.key())).collect();
    finalize_accs(w, id, &accs)
}

fn claim_vote_with(w: &mut W, id: u64, signer: &Who, vote_of: &Pubkey, to: Pubkey) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ClaimVoterBond {
            voter: signer.key(),
            config: VENUE_CONFIG,
            market: mk(id),
            vote: venue_vote_pda(&mk(id), vote_of),
            voter_usdc: to,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::ClaimVoterBond {}.data(),
    };
    send1(w, ix, &signer.kp)
}

fn claim_vote(w: &mut W, id: u64, v: &Who) -> Res {
    let (k, to) = (v.key(), v.usdc);
    claim_vote_with(w, id, v, &k, to)
}

/// Claims a voter's bond and returns the USDC it paid.
fn claimed(w: &mut W, id: u64, v: &Who) -> u64 {
    let before = w.env.balance(&v.usdc);
    ok(claim_vote(w, id, v));
    books(w);
    w.env.balance(&v.usdc) - before
}

fn claim_dispute_with(w: &mut W, id: u64, d: &Who, to: Pubkey) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ClaimDisputeBond {
            disputer: d.key(),
            config: VENUE_CONFIG,
            market: mk(id),
            disputer_usdc: to,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::ClaimDisputeBond {}.data(),
    };
    send1(w, ix, &d.kp)
}

fn claim_dispute(w: &mut W, id: u64, d: &Who) -> Res {
    let to = d.usdc;
    claim_dispute_with(w, id, d, to)
}

fn claimed_dispute(w: &mut W, id: u64, d: &Who) -> u64 {
    let before = w.env.balance(&d.usdc);
    ok(claim_dispute(w, id, d));
    books(w);
    w.env.balance(&d.usdc) - before
}

fn close_cvote(w: &mut W, id: u64, m: &Who) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CloseCommitteeVote {
            member: m.key(),
            config: VENUE_CONFIG,
            market: mk(id),
            cvote: venue_cvote_pda(&mk(id), &m.key()),
        }
        .to_account_metas(None),
        data: venue::instruction::CloseCommitteeVote {}.data(),
    };
    send1(w, ix, &m.kp)
}

fn admin_resolve_by(w: &mut W, signer: &Keypair, id: u64, winner: u8) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ResolveAdmin { admin: signer.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::AdminResolve { winner }.data(),
    };
    send1(w, ix, signer)
}

fn admin_resolve(w: &mut W, id: u64, winner: u8) -> Res {
    let a = admin(w);
    admin_resolve_by(w, &a, id, winner)
}

/// The Stage 1 instruction name: the same handler as `admin_resolve`.
fn resolve_admin_legacy(w: &mut W, id: u64, winner: u8) -> Res {
    let a = admin(w);
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ResolveAdmin { admin: a.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::ResolveAdmin { winner }.data(),
    };
    send1(w, ix, &a)
}

fn cancel(w: &mut W, id: u64, signer: &Keypair) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelMarket { signer: signer.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::CancelMarket {}.data(),
    };
    send1(w, ix, signer)
}

fn close_market(w: &mut W, id: u64, signer: &Keypair) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CloseMarket { signer: signer.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::CloseMarket {}.data(),
    };
    send1(w, ix, signer)
}

fn close_trading(w: &mut W, id: u64, signer: &Keypair, evidence: &str) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CloseMarket { signer: signer.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::CloseTrading { evidence: evidence.to_string() }.data(),
    };
    send1(w, ix, signer)
}

fn set_early_close(w: &mut W, id: u64, signer: &Keypair, allowed: bool) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AdminMarket { admin: signer.pubkey(), config: VENUE_CONFIG, market: mk(id) }
            .to_account_metas(None),
        data: venue::instruction::SetEarlyClose { allowed }.data(),
    };
    send1(w, ix, signer)
}

fn set_trading_closer(w: &mut W, closer: &Pubkey) {
    let a = admin(w);
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AdminOnly { admin: a.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetTradingCloser { closer: *closer }.data(),
    };
    ok(send1(w, ix, &a));
}

/// Proposes `u` and applies it (the localnet timelock is 0).
fn reconfigure(w: &mut W, u: venue::TimelockedUpdate) -> Res {
    let a = admin(w);
    let metas = venue::accounts::AdminOnly { admin: a.pubkey(), config: VENUE_CONFIG }.to_account_metas(None);
    let p = Instruction { program_id: VENUE, accounts: metas.clone(), data: venue::instruction::ProposeConfig { update: u }.data() };
    send1(w, p, &a)?;
    let ap = Instruction { program_id: VENUE, accounts: metas, data: venue::instruction::ApplyConfig {}.data() };
    send1(w, ap, &a)
}

/// Three voters: two on outcome 1 and one on outcome 2, at the close time (the window opens then).
fn three_votes(w: &mut W, id: u64) -> (Who, Who, Who) {
    let (a, b, c) = (who(w), who(w), who(w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    ok(vote(w, id, &a, 1));
    ok(vote(w, id, &b, 1));
    ok(vote(w, id, &c, 2));
    books(w);
    (a, b, c)
}

/// The three votes, counted (one second after the window), then disputed for outcome 2 by `d`.
fn disputed(w: &mut W, id: u64) -> (Who, Who, Who, Who) {
    let (a, b, c) = three_votes(w, id);
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    let d = who(w);
    ok(dispute(w, id, &d, 2));
    books(w);
    (a, b, c, d)
}

fn committee3(w: &mut W) -> (Who, Who, Who) {
    let (m1, m2, m3) = (who(w), who(w), who(w));
    ok(set_committee(w, &[&m1, &m2, &m3], 2));
    (m1, m2, m3)
}

// ------------------------------------------------------------------ votes (N-19) and settle on use (N-22)

/// NEAR integration `lifecycle`: trade, vote with bonds, count, confirm by use (a REDEEM), claim with K-2 shares and
/// the resolver reward; the losing vote's account is closed and its rent returned.
#[test]
fn bonded_vote_lifecycle_redeem_settles_and_claims_pay_k2_shares() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 10 * USDC));
    books(&w);
    let (a, b, c) = (who(&mut w), who(&mut w), who(&mut w));
    // Trading is open: no vote.
    assert_code(vote(&mut w, id, &a, 1), code(VenueError::TradingOpen));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    // No close_market needed: an ACTIVE market past its close time takes votes.
    let bond = bond_now(&w, id);
    let (a0, v0) = (w.env.balance(&a.usdc), w.env.vault());
    let s = ok(vote(&mut w, id, &a, 1));
    assert_eq!(w.env.balance(&a.usdc), a0 - bond, "the bond left the voter");
    assert_eq!(w.env.vault(), v0 + bond, "and is in the vault");
    let e = decode_events::<ev::Voted>(&s.meta.logs);
    assert_eq!(e.len(), 1);
    assert_eq!((e[0].market, e[0].voter, e[0].outcome, e[0].bond, e[0].first), (mk(id), a.key(), 1, bond, true));
    assert_eq!((e[0].voting_deadline, e[0].dispute_deadline, e[0].evidence.as_str()), (close_ts + 900, close_ts + 1_800, "ipfs://receipt"));
    books(&w);
    let m = w.env.venue_market(id);
    assert_eq!(m.status, venue::STATUS_PENDING_RESOLUTION);
    assert_eq!((m.voting_deadline, m.dispute_deadline), (close_ts + 900, close_ts + 1_800));
    assert_eq!((m.total_voters, m.total_bonded, m.bond_pool, m.bonds), (1, bond, bond, [bond, 0, 0, 0]));
    w.env.set_time(close_ts + 10);
    ok(vote(&mut w, id, &b, 1));
    ok(vote(&mut w, id, &c, 2));
    books(&w);
    let va = w.env.venue_vote(id, &a.key()).unwrap();
    assert_eq!((va.market, va.voter, va.outcome, va.bond, va.first, va.reward, va.voted_at), (mk(id), a.key(), 1, bond, true, 0, close_ts));
    assert_eq!(va.evidence, "ipfs://receipt");
    assert!(!w.env.venue_vote(id, &b.key()).unwrap().first, "the second bond on outcome 1 is not the resolver");
    assert!(w.env.venue_vote(id, &c.key()).unwrap().first);
    // Trading is over for good.
    assert_code(buy_unfunded(&mut w, id, 1, 5 * USDC), code(VenueError::MarketNotActive));
    // Shares wait for a final winner.
    let sh1 = w.env.venue_market(id).outcome_shares[0];
    assert_code(redeem(&mut w, id, 1, sh1), code(VenueError::NotResolved));
    // The window is open: nothing to count.
    let ak = a.kp.insecure_clone();
    assert_code(crank(&mut w, id, Crank::Finalize, &ak), code(VenueError::VotingOpen));
    w.env.set_time(close_ts + 901);
    let s = ok(crank(&mut w, id, Crank::Finalize, &ak));
    let e = decode_events::<ev::VotesCounted>(&s.meta.logs);
    assert_eq!((e[0].outcome, e[0].total_voters, e[0].total_bonded), (1, 3, 3 * bond));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.voted_outcome, m.tally_finalized), (venue::STATUS_PENDING_FINALIZATION, 1, false));
    assert_code(crank(&mut w, id, Crank::Finalize, &ak), code(VenueError::WrongStage));
    // In the dispute window: nothing final, no redeem.
    w.env.set_time(close_ts + 1_800);
    assert_code(crank(&mut w, id, Crank::Confirm, &ak), code(VenueError::DisputeWindowOpen));
    assert_code(redeem(&mut w, id, 1, sh1), code(VenueError::NotResolved));
    // One second after the window, a REDEEM settles the market and pays.
    w.env.set_time(close_ts + 1_801);
    let fees = w.env.venue_market(id).protocol_fees;
    let reward = fees * 5_000 / 10_000;
    let before = w.env.balance(&w.auth_usdc);
    let s = ok(redeem(&mut w, id, 1, sh1));
    assert_eq!(w.env.balance(&w.auth_usdc) - before, sh1, "winning shares pay 1:1");
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!(r.len(), 1);
    assert_eq!((r[0].winner, r[0].by, r[0].actor, r[0].resolved_at), (1, venue::BY_VOTES, w.auth.pubkey(), close_ts + 1_801));
    assert_eq!((r[0].slashed, r[0].slashed_to_fees, r[0].resolver_reward), (bond, 0, reward));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.winner, m.resolved_by, m.tally_finalized), (venue::STATUS_RESOLVED, 1, venue::BY_VOTES, true));
    assert_eq!((m.protocol_fees, m.resolver_reward), (fees - reward, reward));
    books(&w);
    // Already final.
    assert_code(crank(&mut w, id, Crank::Confirm, &ak), code(VenueError::WrongStage));
    // Claims: W = 2 bonds, L = 1 bond. Each winner gets bond + floor(bond / 2) and half the reward (the first claim
    // floor(R / 2), the last what is left), whoever bonded first.
    let share = bond / 2;
    let pa = claimed(&mut w, id, &a);
    assert_eq!(pa, bond + share + reward / 2);
    let fees_before_last = w.env.venue_market(id).protocol_fees;
    let pb = claimed(&mut w, id, &b);
    assert_eq!(pb, bond + share + (reward - reward / 2));
    let dust = 3 * bond + reward - pa - pb;
    let m = w.env.venue_market(id);
    assert_eq!((m.bond_pool, m.resolver_reward, m.win_claimed), (0, 0, 2 * bond));
    assert_eq!(m.protocol_fees, fees_before_last + dust, "rounding dust goes to the fee pot");
    // The losing vote: nothing paid, the account closed, its rent back to the voter.
    let vote_c = venue_vote_pda(&mk(id), &c.key());
    let rent = w.env.lamports(&vote_c);
    assert_eq!(rent, w.env.svm.minimum_balance_for_rent_exemption(8 + venue::Vote::INIT_SPACE));
    let sol = w.env.lamports(&c.key());
    let s = ok(claim_vote(&mut w, id, &c));
    let e = decode_events::<ev::BondClaimed>(&s.meta.logs);
    assert_eq!((e[0].claimant, e[0].kind, e[0].outcome, e[0].bond, e[0].slash_share, e[0].reward, e[0].paid), (c.key(), venue::CLAIM_VOTE, 2, 0, 0, 0, 0));
    assert!(!w.env.exists(&vote_c), "the Vote account is closed");
    let back = w.env.lamports(&c.key()) + 5_000 - sol;
    assert_eq!(back, rent, "the rent is back (less the 5,000 lamport signature fee)");
    books(&w);
    // Claimed once only.
    assert_code(claim_vote(&mut w, id, &a), ACCOUNT_NOT_INITIALIZED);
    assert_code(claim_vote(&mut w, id, &c), ACCOUNT_NOT_INITIALIZED);
    assert!(w.env.venue_vote(id, &a.key()).is_none());
}

/// NEAR `:538`: a window that closed short of the quorum reopens with the next vote; one inside an open window
/// does not move it; with the quorum met, a vote after the window is refused.
#[test]
fn vote_window_reopens_while_the_quorum_is_short() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let (a, b, c, d, e) = (who(&mut w), who(&mut w), who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    ok(vote(&mut w, id, &a, 1));
    w.env.set_time(close_ts + 500);
    ok(vote(&mut w, id, &b, 1));
    assert_eq!(w.env.venue_market(id).voting_deadline, close_ts + 900, "a vote inside the window leaves it");
    // The window closes with 2 < 3 voters: nothing is counted.
    w.env.set_time(close_ts + 901);
    let s = settle(&mut w, id);
    assert_eq!(status_of(&s), venue::STATUS_PENDING_RESOLUTION);
    assert_code(crank(&mut w, id, Crank::Finalize, &a.kp.insecure_clone()), code(VenueError::NoQuorum));
    // The next vote reopens it from now.
    w.env.set_time(close_ts + 1_000);
    ok(vote(&mut w, id, &c, 2));
    let m = w.env.venue_market(id);
    assert_eq!((m.voting_deadline, m.dispute_deadline), (close_ts + 1_900, close_ts + 2_800));
    w.env.set_time(close_ts + 1_900);
    ok(vote(&mut w, id, &d, 1));
    books(&w);
    // The quorum is met and the window is over: counted on use, so the vote is refused.
    w.env.set_time(close_ts + 1_901);
    assert_code(vote(&mut w, id, &e, 1), code(VenueError::VotingClosed));
    let s = settle(&mut w, id);
    assert_eq!(status_of(&s), venue::STATUS_PENDING_FINALIZATION);
    assert_eq!(w.env.venue_market(id).voted_outcome, 1);
    books(&w);
}

/// NEAR `raised quorum`: the quorum of the live config counts, so a raised one holds the count back until enough
/// voters have bonded (the window reopens for them).
#[test]
fn a_raised_quorum_applies_to_the_count() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(reconfigure(&mut w, venue::TimelockedUpdate { min_voters: Some(4), ..Default::default() }));
    let (_a, _b, _c) = three_votes(&mut w, id);
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    let k = w.auth.insecure_clone();
    assert_code(crank(&mut w, id, Crank::Finalize, &k), code(VenueError::NoQuorum));
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_PENDING_RESOLUTION);
    let d = who(&mut w);
    ok(vote(&mut w, id, &d, 1));
    let vd2 = w.env.venue_market(id).voting_deadline;
    assert_eq!(vd2, vd + 1 + 900);
    w.env.set_time(vd2 + 1);
    ok(crank(&mut w, id, Crank::Finalize, &k));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.voted_outcome, m.total_voters), (venue::STATUS_PENDING_FINALIZATION, 1, 4));
    books(&w);
}

/// One vote per voter per market; the outcome and the evidence are bounded.
#[test]
fn double_votes_bad_outcomes_and_long_evidence_are_refused() {
    let mut w = world();
    let id = create(&mut w, 3, 100 * USDC);
    let (a, b) = (who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    let from = a.usdc;
    assert_code(vote_with(&mut w, id, &a, from, 4, ""), code(VenueError::BadOutcome));
    assert_code(vote_with(&mut w, id, &a, from, 0, ""), code(VenueError::BadOutcome));
    assert_code(vote_with(&mut w, id, &a, from, 1, &"x".repeat(301)), code(VenueError::EvidenceTooLong));
    ok(vote_with(&mut w, id, &a, from, 3, &"x".repeat(300)));
    assert_eq!(w.env.venue_vote(id, &a.key()).unwrap().evidence.len(), 300);
    assert_code(vote_with(&mut w, id, &a, from, 3, ""), code(VenueError::AlreadyVoted));
    assert_code(vote_with(&mut w, id, &a, from, 1, ""), code(VenueError::AlreadyVoted));
    // The bond comes from the voter's own USDC account only.
    assert_code(vote_with(&mut w, id, &b, from, 1, ""), code(VenueError::BadTokenAccount));
    let m = w.env.venue_market(id);
    assert_eq!((m.total_voters, m.bonds[2]), (1, bond_now(&w, id)));
    books(&w);
}

/// K-2: the bond is max(vote_bond, 1 % of the market's collateral), rounded up; the floor is a timelocked setting.
#[test]
fn the_bond_floor_scales_with_collateral() {
    let mut w = world();
    assert_eq!(w.env.venue_config().bond_floor_bps, 100, "initialize writes the default floor");
    let id = create(&mut w, 2, 1_000 * USDC);
    ok(buy(&mut w, id, 1, 1_234_567));
    let credits = w.env.venue_market(id).market_credits;
    assert!(credits % 100 != 0, "a collateral the floor has to round");
    let expect = (credits as u128 * 100).div_ceil(10_000) as u64;
    assert!(expect > USDC);
    let (a, b) = (who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    let before = w.env.balance(&a.usdc);
    ok(vote(&mut w, id, &a, 1));
    assert_eq!(before - w.env.balance(&a.usdc), expect, "ceil(credits / 100)");
    // The floor off: vote_bond.
    ok(reconfigure(&mut w, venue::TimelockedUpdate { bond_floor_bps: Some(0), ..Default::default() }));
    let before = w.env.balance(&b.usdc);
    ok(vote(&mut w, id, &b, 2));
    assert_eq!(before - w.env.balance(&b.usdc), USDC);
    assert_eq!(w.env.venue_market(id).total_bonded, expect + USDC);
    // Bounded at 100 %; the committee quorum is not a timelocked setting (set_committee owns it).
    assert_code(reconfigure(&mut w, venue::TimelockedUpdate { bond_floor_bps: Some(10_001), ..Default::default() }), code(VenueError::BadConfig));
    assert_code(reconfigure(&mut w, venue::TimelockedUpdate { committee_quorum: Some(3), ..Default::default() }), code(VenueError::BadConfig));
    ok(reconfigure(&mut w, venue::TimelockedUpdate { bond_floor_bps: Some(10_000), ..Default::default() }));
    books(&w);
}

/// NEAR views: `advance` is a pure function, so a client shows the stage the clock has reached on a copy of the
/// account without writing it.
#[test]
fn views_run_the_pure_state_machine_on_a_copy() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    three_votes(&mut w, id);
    let m = w.env.venue_market(id);
    let cfg = w.env.venue_config();
    let mut view = m.clone();
    let fx = venue::advance::advance(&mut view, &cfg, m.dispute_deadline + 1).unwrap();
    assert_eq!((fx.counted, fx.resolved, fx.by, view.status), (Some(1), Some(1), venue::BY_VOTES, venue::STATUS_RESOLVED));
    // Nothing was written.
    assert_eq!(w.env.venue_market(id).status, venue::STATUS_PENDING_RESOLUTION);
    // Settling at that time writes exactly what the view showed.
    w.env.set_time(m.dispute_deadline + 1);
    settle(&mut w, id);
    let after = w.env.venue_market(id);
    assert_eq!((after.status, after.winner, after.resolved_at, after.resolver_reward), (view.status, view.winner, view.resolved_at, view.resolver_reward));
    books(&w);
}

// ------------------------------------------------------------------ disputes (N-20) and the committee (N-21)

/// NEAR integration `committee dispute`: a dispute, a manual escalation, the committee sides with the disputer;
/// the admin writes that decision (`governance_resolve`) and nothing else; the winners share the losing bonds.
#[test]
fn dispute_escalation_and_a_committee_decision_for_the_disputer() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 10 * USDC));
    let (m1, m2, m3) = committee3(&mut w);
    let (a, b, c) = three_votes(&mut w, id);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let d = who(&mut w);
    // Before the count there is nothing to dispute.
    assert_code(dispute(&mut w, id, &d, 2), code(VenueError::WrongStage));
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    // No finalize_votes needed: the dispute counts the vote first.
    assert_code(dispute(&mut w, id, &d, 1), code(VenueError::SameOutcome));
    assert_code(dispute(&mut w, id, &d, 3), code(VenueError::BadOutcome));
    let e = who(&mut w);
    let from = e.usdc;
    assert_code(dispute_with(&mut w, id, &d, from, 2), code(VenueError::BadTokenAccount));
    let before = w.env.balance(&d.usdc);
    let s = ok(dispute(&mut w, id, &d, 2));
    assert_eq!(before - w.env.balance(&d.usdc), 9 * bond, "3 × total bonded");
    let ev0 = decode_events::<ev::Disputed>(&s.meta.logs);
    assert_eq!((ev0[0].disputer, ev0[0].original_outcome, ev0[0].proposed_outcome, ev0[0].bond), (d.key(), 1, 2, 9 * bond));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.disputer, m.dispute_outcome, m.dispute_bond, m.bond_pool), (venue::STATUS_DISPUTED, d.key(), 2, 9 * bond, 12 * bond));
    books(&w);
    assert_code(dispute(&mut w, id, &e, 2), code(VenueError::AlreadyDisputed));
    let ek = e.kp.insecure_clone();
    assert_code(crank(&mut w, id, Crank::Confirm, &ek), code(VenueError::WrongStage));
    // The committee acts only on an escalated dispute.
    assert_code(cvote(&mut w, id, &m1, 2), code(VenueError::NotEscalated));
    assert_code(cvote(&mut w, id, &e, 2), code(VenueError::NotCommittee));
    let now = w.env.now();
    let s = ok(crank(&mut w, id, Crank::Escalate, &ek));
    let x = decode_events::<ev::Escalated>(&s.meta.logs);
    assert_eq!((x[0].actor, x[0].reason, x[0].escalated_at, x[0].committee_deadline), (e.key(), venue::ESCALATE_MANUAL, now, now + DAY));
    assert_eq!(w.env.venue_market(id).escalation_tier, venue::TIER_COMMITTEE);
    assert_code(crank(&mut w, id, Crank::Escalate, &ek), code(VenueError::AlreadyEscalated));
    let s = ok(cvote(&mut w, id, &m1, 2));
    let cv = decode_events::<ev::CommitteeVoted>(&s.meta.logs);
    assert_eq!((cv[0].member, cv[0].outcome), (m1.key(), 2));
    assert_code(cvote(&mut w, id, &m1, 1), code(VenueError::AlreadyVoted));
    assert_code(finalize(&mut w, id, &[&m1]), code(VenueError::NoQuorum));
    ok(cvote(&mut w, id, &m2, 2));
    // Before the decision the admin has no way to set a winner (a bonded vote is in progress).
    assert_code(admin_resolve(&mut w, id, 2), code(VenueError::VoteInProgress));
    let s = ok(finalize(&mut w, id, &[&m1, &m2]));
    let dec = decode_events::<ev::CommitteeDecided>(&s.meta.logs);
    assert_eq!((dec[0].outcome, dec[0].votes), (2, 2));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.committee_outcome), (venue::STATUS_DISPUTED, 2));
    assert!(m.resolution_flags & venue::FLAG_COMMITTEE_FINALIZED != 0);
    assert_code(cvote(&mut w, id, &m3, 1), code(VenueError::CommitteeDecided));
    assert_code(finalize(&mut w, id, &[&m1, &m2]), code(VenueError::CommitteeDecided));
    // The admin writes the committee's decision, never another outcome.
    assert_code(admin_resolve(&mut w, id, 1), code(VenueError::BadOutcome));
    let fees = w.env.venue_market(id).protocol_fees;
    let reward = fees / 2;
    let s = ok(admin_resolve(&mut w, id, 2));
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!((r[0].winner, r[0].by, r[0].actor, r[0].slashed, r[0].resolver_reward), (2, venue::BY_DISPUTE, w.env.admin.pubkey(), 2 * bond, reward));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.winner, m.resolved_at), (venue::STATUS_RESOLVED, 2, m.committee_at));
    books(&w);
    // W = C's bond + the dispute bond = 10 bonds; L = A's and B's = 2 bonds.
    let share_c = bond * 2 / 10;
    let share_d = (9 * bond as u128 * 2 * bond as u128 / (10 * bond as u128)) as u64;
    // The reward is shared by stake too: C is 1 of the 10 winning bonds, the disputer 9 (and claims last: the rest).
    assert_eq!(claimed(&mut w, id, &c), bond + share_c + reward / 10, "C: a tenth of the reward");
    let pd = claimed_dispute(&mut w, id, &d);
    assert_eq!(pd, 9 * bond + share_d + (reward - reward / 10), "the disputer shares the losing bonds and the reward");
    assert_eq!(claimed(&mut w, id, &a), 0);
    assert_eq!(claimed(&mut w, id, &b), 0);
    let m = w.env.venue_market(id);
    assert_eq!((m.bond_pool, m.resolver_reward), (0, 0));
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::AlreadyClaimed));
    // Committee members take back their CommitteeVote rent.
    let cv1 = venue_cvote_pda(&mk(id), &m1.key());
    assert!(w.env.exists(&cv1));
    ok(close_cvote(&mut w, id, &m1));
    assert!(!w.env.exists(&cv1));
    assert_failed(close_cvote(&mut w, id, &m3));
    books(&w);
}

/// The committee confirms the voted outcome: the disputer's bond is slashed to the voters; anyone settles it.
#[test]
fn a_committee_decision_for_the_voted_outcome_slashes_the_disputer() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 2, 15 * USDC));
    let (m1, m2, m3) = committee3(&mut w);
    let (a, b, c, d) = disputed(&mut w, id);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    // Claims wait for a final market.
    assert_code(claim_vote(&mut w, id, &a), code(VenueError::NotFinal));
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::NotFinal));
    assert_code(claim_dispute(&mut w, id, &a), code(VenueError::NotDisputer));
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Escalate, &k));
    ok(cvote(&mut w, id, &m1, 1));
    ok(cvote(&mut w, id, &m2, 1));
    ok(cvote(&mut w, id, &m3, 2));
    ok(finalize(&mut w, id, &[&m1, &m2, &m3]));
    let fees = w.env.venue_market(id).protocol_fees;
    let s = settle(&mut w, id);
    assert_eq!(status_of(&s), venue::STATUS_RESOLVED);
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!((r[0].winner, r[0].by, r[0].slashed), (1, venue::BY_COMMITTEE, 10 * bond));
    books(&w);
    // W = 2 bonds (A, B); L = C's bond + the dispute's 9 = 10 bonds: each winner gets 5 bonds on top of its own, and
    // half the reward R = fees / 2.
    let reward = fees / 2;
    assert_eq!(claimed(&mut w, id, &a), 6 * bond + reward / 2);
    assert_eq!(claimed(&mut w, id, &b), 6 * bond + (reward - reward / 2));
    assert_eq!(claimed(&mut w, id, &c), 0);
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::LosingDispute));
    assert_eq!(w.env.venue_market(id).bond_pool, 0);
    books(&w);
}

/// T-2: a dispute nobody escalates goes to the committee at its timeout, not to a cancel; only when the committee
/// has also let `disputed_timeout` pass is the market cancelled, and then every bond comes back in full.
#[test]
fn a_dispute_timeout_escalates_to_the_committee_then_cancels() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    let (m1, m2, _m3) = committee3(&mut w);
    let (a, b, c, d) = disputed(&mut w, id);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let td = w.env.venue_market(id).disputed_at;
    w.env.set_time(td + DAY);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_DISPUTED);
    assert_eq!(w.env.venue_market(id).escalation_tier, 0);
    w.env.set_time(td + DAY + 1);
    let s = settle(&mut w, id);
    let x = decode_events::<ev::Escalated>(&s.meta.logs);
    assert_eq!((x[0].reason, x[0].escalated_at, x[0].committee_deadline), (venue::ESCALATE_TIMEOUT, td + DAY, td + 2 * DAY));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.escalation_tier, m.escalated_at), (venue::STATUS_DISPUTED, venue::TIER_COMMITTEE, td + DAY));
    let k = w.auth.insecure_clone();
    assert_code(crank(&mut w, id, Crank::Escalate, &k), code(VenueError::AlreadyEscalated));
    // The committee may still act in its window.
    ok(cvote(&mut w, id, &m1, 2));
    w.env.set_time(td + 2 * DAY);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_DISPUTED);
    // NEAR `committee after time limit`: past its window the market is cancelled; the committee can no longer act.
    w.env.set_time(td + 2 * DAY + 1);
    assert_code(cvote(&mut w, id, &m2, 2), code(VenueError::WrongStage));
    assert_code(finalize(&mut w, id, &[&m1]), code(VenueError::WrongStage));
    let s = settle(&mut w, id);
    assert_eq!(status_of(&s), venue::STATUS_CANCELLED);
    let cn = decode_events::<ev::Cancelled>(&s.meta.logs);
    assert_eq!((cn[0].reason, cn[0].actor), (venue::CANCEL_COMMITTEE_TIMEOUT, w.auth.pubkey()));
    books(&w);
    // Every bond back in full, the disputer's too (once).
    assert_eq!(claimed(&mut w, id, &a), bond);
    assert_eq!(claimed(&mut w, id, &b), bond);
    assert_eq!(claimed(&mut w, id, &c), bond);
    assert_eq!(claimed_dispute(&mut w, id, &d), 9 * bond);
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::AlreadyClaimed));
    assert_eq!(w.env.venue_market(id).bond_pool, 0);
    // Refunds by collateral are open.
    let sh = w.env.venue_market(id).outcome_shares[0];
    ok(refund(&mut w, id, 1, sh));
    books(&w);
    ok(close_cvote(&mut w, id, &m1));
}

/// R-5: a tie at the top of the vote is not settled by outcome order; it goes to the committee (whose clock starts
/// when the vote window closed). Undecided, it is cancelled like a dispute.
#[test]
fn a_tied_vote_goes_to_the_committee() {
    let mut w = world();
    let id = create(&mut w, 3, 100 * USDC);
    let id2 = create(&mut w, 2, 100 * USDC);
    let (m1, m2, _m3) = committee3(&mut w);
    let (a, b, c) = (who(&mut w), who(&mut w), who(&mut w));
    let (p, q, r) = (who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    ok(vote(&mut w, id, &a, 1));
    ok(vote(&mut w, id, &b, 2));
    ok(vote(&mut w, id, &c, 3));
    let close2 = w.env.venue_market(id2).close_ts;
    w.env.set_time(close2);
    let s2 = who(&mut w);
    ok(vote(&mut w, id2, &p, 1));
    ok(vote(&mut w, id2, &q, 2));
    ok(vote(&mut w, id2, &r, 1));
    ok(vote(&mut w, id2, &s2, 2));
    books(&w);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    let s = settle(&mut w, id);
    assert_eq!(status_of(&s), venue::STATUS_DISPUTED);
    assert_eq!(decode_events::<ev::VotesCounted>(&s.meta.logs)[0].outcome, 0);
    assert_eq!(decode_events::<ev::Escalated>(&s.meta.logs)[0].reason, venue::ESCALATE_TIE);
    let m = w.env.venue_market(id);
    assert_eq!((m.escalation_tier, m.escalated_at, m.voted_outcome), (venue::TIER_COMMITTEE, vd, 0));
    assert!(m.resolution_flags & venue::FLAG_VOTE_TIE != 0);
    // Nothing to dispute: the committee has it.
    let d = who(&mut w);
    assert_code(dispute(&mut w, id, &d, 1), code(VenueError::WrongStage));
    ok(cvote(&mut w, id, &m1, 3));
    ok(cvote(&mut w, id, &m2, 3));
    ok(finalize(&mut w, id, &[&m1, &m2]));
    // The winner's claim applies the decision (settle on use) and pays it: W = 1 bond, L = 2 bonds.
    let fees = w.env.venue_market(id).protocol_fees;
    assert_eq!(claimed(&mut w, id, &c), 3 * bond + fees / 2);
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.winner, m.resolved_by), (venue::STATUS_RESOLVED, 3, venue::BY_COMMITTEE));
    assert_eq!(claimed(&mut w, id, &a), 0);
    assert_eq!(claimed(&mut w, id, &b), 0);
    assert_eq!(w.env.venue_market(id).bond_pool, 0);
    // The 2-2 tie nobody decides: cancelled once the committee's time is up, bonds back.
    let vd2 = w.env.venue_market(id2).voting_deadline;
    w.env.set_time(vd2 + DAY);
    assert_eq!(status_of(&settle(&mut w, id2)), venue::STATUS_DISPUTED);
    w.env.set_time(vd2 + DAY + 1);
    assert_eq!(status_of(&settle(&mut w, id2)), venue::STATUS_CANCELLED);
    let bond2 = w.env.venue_vote(id2, &p.key()).unwrap().bond;
    for v in [&p, &q, &r, &s2] {
        assert_eq!(claimed(&mut w, id2, v), bond2);
    }
    books(&w);
}

/// The committee needs one outcome at its quorum: a split is NoMajority, too few counted votes NoQuorum. A new
/// committee (`set_committee`) drops the votes of members no longer on it (NEAR `committee rotation`).
#[test]
fn committee_split_quorum_and_rotation() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let (m1, m2, m3, m4, m5) = (who(&mut w), who(&mut w), who(&mut w), who(&mut w), who(&mut w));
    ok(set_committee(&mut w, &[&m1, &m2, &m3, &m4], 3));
    let (a, _b, _c, d) = disputed(&mut w, id);
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Escalate, &k));
    ok(cvote(&mut w, id, &m1, 1));
    ok(cvote(&mut w, id, &m2, 2));
    assert_code(finalize(&mut w, id, &[&m1, &m2]), code(VenueError::NoQuorum));
    ok(cvote(&mut w, id, &m3, 1));
    ok(cvote(&mut w, id, &m4, 2));
    assert_code(finalize(&mut w, id, &[&m1, &m2, &m3, &m4]), code(VenueError::NoMajority));
    // Rotation: m2 and m4 leave, m5 joins (quorum 2 of 3). Their votes stop counting.
    ok(set_committee(&mut w, &[&m1, &m3, &m5], 2));
    let cm = w.env.venue_committee().unwrap();
    assert_eq!((cm.quorum, cm.members.len()), (2, 3));
    assert_eq!(w.env.venue_config().committee_quorum, 2, "mirrored into the config");
    assert_code(cvote(&mut w, id, &m2, 1), code(VenueError::NotCommittee));
    // Counting only m2 and m4 (both removed): nothing counts.
    assert_code(finalize(&mut w, id, &[&m2, &m4]), code(VenueError::NoQuorum));
    let s = ok(finalize(&mut w, id, &[&m1, &m2, &m3, &m4]));
    let dec = decode_events::<ev::CommitteeDecided>(&s.meta.logs);
    assert_eq!((dec[0].outcome, dec[0].votes), (1, 2), "m1 and m3 for outcome 1; the removed members ignored");
    assert_code(cvote(&mut w, id, &m5, 1), code(VenueError::CommitteeDecided));
    settle(&mut w, id);
    let m = w.env.venue_market(id);
    assert_eq!((m.winner, m.resolved_by), (1, venue::BY_COMMITTEE));
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::LosingDispute));
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    // W = 2 bonds, L = 1 + 9 bonds.
    assert_eq!(claimed(&mut w, id, &a), 6 * bond);
    books(&w);
}

/// `finalize_committee_vote` reads its votes from remaining accounts: each must be a CommitteeVote of this market,
/// at its PDA, counted once.
#[test]
fn the_committee_count_refuses_forged_or_repeated_votes() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let id2 = create(&mut w, 2, 100 * USDC);
    let (m1, m2, _m3) = committee3(&mut w);
    let (a, _b, _c, _d) = disputed(&mut w, id);
    let close2 = w.env.venue_market(id2).close_ts;
    assert!(close2 <= w.env.now());
    let (p, q, r) = (who(&mut w), who(&mut w), who(&mut w));
    ok(vote(&mut w, id2, &p, 1));
    ok(vote(&mut w, id2, &q, 1));
    ok(vote(&mut w, id2, &r, 2));
    let vd2 = w.env.venue_market(id2).voting_deadline;
    w.env.set_time(vd2 + 1);
    let d2 = who(&mut w);
    ok(dispute(&mut w, id2, &d2, 2));
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Escalate, &k));
    ok(crank(&mut w, id2, Crank::Escalate, &k));
    ok(cvote(&mut w, id, &m1, 2));
    ok(cvote(&mut w, id2, &m2, 2));
    let cv1 = venue_cvote_pda(&mk(id), &m1.key());
    let cv2_other = venue_cvote_pda(&mk(id2), &m2.key());
    // The same vote twice.
    assert_code(finalize_accs(&mut w, id, &[cv1, cv1]), code(VenueError::BadCommitteeVote));
    // A vote of another market.
    assert_code(finalize_accs(&mut w, id, &[cv1, cv2_other]), code(VenueError::BadCommitteeVote));
    // Another account type of this program (a Vote), and an account it does not own (a token account).
    let vote_a = venue_vote_pda(&mk(id), &a.key());
    assert_code(finalize_accs(&mut w, id, &[cv1, vote_a]), code(VenueError::BadCommitteeVote));
    let tok = a.usdc;
    assert_code(finalize_accs(&mut w, id, &[cv1, tok]), code(VenueError::BadCommitteeVote));
    // A CommitteeVote moved to another address (same bytes, wrong PDA).
    let mut acc = w.env.svm.get_account(&cv1).unwrap();
    let fake = Pubkey::new_unique();
    acc.data[8 + 2 + 32..8 + 2 + 64].copy_from_slice(m2.key().as_ref());
    w.env.svm.set_account(fake, acc).unwrap();
    assert_code(finalize_accs(&mut w, id, &[cv1, fake]), code(VenueError::BadCommitteeVote));
    assert_eq!(w.env.venue_market(id).resolution_flags & venue::FLAG_COMMITTEE_FINALIZED, 0);
    books(&w);
}

/// NEAR `check_committee`: 1..=15 distinct members, a quorum above half; admin only.
#[test]
fn set_committee_bounds() {
    let mut w = world();
    let a = admin(&w);
    let keys: Vec<Pubkey> = (0..16).map(|_| Pubkey::new_unique()).collect();
    assert_code(set_committee_by(&mut w, &a, &[], 1), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &keys, 9), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &[keys[0], keys[1], keys[0]], 2), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &[keys[0], Pubkey::default()], 2), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &keys[..4], 2), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &keys[..3], 4), code(VenueError::BadCommittee));
    assert_code(set_committee_by(&mut w, &a, &keys[..3], 0), code(VenueError::BadCommittee));
    let other = who(&mut w);
    let ok_keys = &keys[..15];
    assert_code(set_committee_by(&mut w, &other.kp, ok_keys, 8), code(VenueError::NotAdmin));
    assert!(w.env.venue_committee().is_none());
    let s = ok(set_committee_by(&mut w, &a, ok_keys, 8));
    let e = decode_events::<ev::CommitteeSet>(&s.meta.logs);
    assert_eq!((e[0].members.len(), e[0].quorum), (15, 8));
    let c = w.env.venue_committee().unwrap();
    assert_eq!((c.members.as_slice(), c.quorum), (ok_keys, 8));
    assert_eq!(w.env.venue_config().committee_quorum, 8);
    // One member, quorum 1; the account is reused.
    ok(set_committee_by(&mut w, &a, &keys[..1], 1));
    assert_eq!(w.env.venue_committee().unwrap().members, vec![keys[0]]);
    assert_eq!(w.env.svm.get_account(&venue_committee_pda()).unwrap().data.len(), 8 + venue::Committee::INIT_SPACE);
}

// ------------------------------------------------------------------ slashing (K-2) and the resolver reward

/// The winners' shares are floored; the dust left when the last winning bond claims goes to the fee pot, never to
/// a claimant.
#[test]
fn slashing_sums_floor_and_sweep_the_dust() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let (a, b, c, d) = (who(&mut w), who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    // 100 USDC of collateral: the bond is exactly 1 USDC, which a third of does not divide.
    let bond = bond_now(&w, id);
    assert_eq!(bond, USDC);
    ok(vote(&mut w, id, &d, 2));
    ok(vote(&mut w, id, &a, 1));
    ok(vote(&mut w, id, &b, 1));
    ok(vote(&mut w, id, &c, 1));
    let dd = w.env.venue_market(id).dispute_deadline;
    w.env.set_time(dd + 1);
    settle(&mut w, id);
    // No trades, so no protocol fees and no reward.
    assert_eq!(w.env.venue_market(id).resolver_reward, 0);
    let share = bond / 3;
    assert_eq!(share, 333_333);
    let fees0 = w.env.venue_market(id).protocol_fees;
    assert_eq!(claimed(&mut w, id, &a), bond + share);
    assert_eq!(claimed(&mut w, id, &b), bond + share);
    assert_eq!(w.env.venue_market(id).protocol_fees, fees0, "no dust before the last winner");
    assert_eq!(claimed(&mut w, id, &c), bond + share);
    let m = w.env.venue_market(id);
    assert_eq!((m.bond_pool, m.protocol_fees - fees0, m.win_claimed), (0, 1, 3 * bond), "1 unit of dust to the fee pot");
    assert_eq!(claimed(&mut w, id, &d), 0);
    assert!(w.env.venue_vote(id, &d.key()).is_none());
    books(&w);
}

/// Nobody bonded the winning outcome (W = 0): the losing bonds go to the protocol fee pot (NEAR's treasury) and
/// there is no resolver to reward.
#[test]
fn nobody_bonded_the_winner_so_the_bonds_go_to_the_fee_pot() {
    let mut w = world();
    let id = create(&mut w, 3, 100 * USDC);
    ok(buy(&mut w, id, 3, 10 * USDC));
    let (m1, m2, _m3) = committee3(&mut w);
    let (a, b, c) = (who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    ok(vote(&mut w, id, &a, 1));
    ok(vote(&mut w, id, &b, 1));
    ok(vote(&mut w, id, &c, 1));
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    let d = who(&mut w);
    ok(dispute(&mut w, id, &d, 2));
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Escalate, &k));
    ok(cvote(&mut w, id, &m1, 3));
    ok(cvote(&mut w, id, &m2, 3));
    ok(finalize(&mut w, id, &[&m1, &m2]));
    let fees = w.env.venue_market(id).protocol_fees;
    let s = settle(&mut w, id);
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!((r[0].winner, r[0].slashed, r[0].slashed_to_fees, r[0].resolver_reward), (3, 12 * bond, 12 * bond, 0));
    let m = w.env.venue_market(id);
    assert_eq!((m.bond_pool, m.protocol_fees, m.resolver_reward), (0, fees + 12 * bond, 0));
    books(&w);
    assert_eq!(claimed(&mut w, id, &a), 0);
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::LosingDispute));
    books(&w);
}

/// NEAR `reward bps change`: the live `resolver_reward_bps` at the resolution sets the reward; it is pulled with
/// the winning claims, each its share by bond, and recorded on the Vote.
#[test]
fn the_resolver_reward_follows_the_live_bps_and_is_paid_at_claim() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 20 * USDC));
    ok(reconfigure(&mut w, venue::TimelockedUpdate { resolver_reward_bps: Some(1_000), ..Default::default() }));
    let (a, b, c) = three_votes(&mut w, id);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let dd = w.env.venue_market(id).dispute_deadline;
    w.env.set_time(dd + 1);
    let fees = w.env.venue_market(id).protocol_fees;
    assert!(fees > 0);
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Confirm, &k));
    let reward = fees / 10;
    assert_eq!(w.env.venue_market(id).resolver_reward, reward);
    // The reward is not in the withdrawable fee pot any more.
    assert_eq!(w.env.venue_market(id).protocol_fees, fees - reward);
    // A bonded first and B second: each takes half of the reward whatever the order (B claims first here).
    assert_eq!(claimed(&mut w, id, &b), bond + bond / 2 + reward / 2);
    let rest = reward - reward / 2;
    let s = {
        let before = w.env.balance(&a.usdc);
        let s = ok(claim_vote(&mut w, id, &a));
        assert_eq!(w.env.balance(&a.usdc) - before, bond + bond / 2 + rest);
        s
    };
    let e = decode_events::<ev::BondClaimed>(&s.meta.logs);
    assert_eq!((e[0].bond, e[0].slash_share, e[0].reward, e[0].paid), (bond, bond / 2, rest, bond + bond / 2 + rest));
    assert_eq!(claimed(&mut w, id, &c), 0);
    let m = w.env.venue_market(id);
    assert_eq!((m.resolver_reward, m.bond_pool), (0, 0));
    books(&w);
}

/// `withdraw_fees` of `amount` from market `id` to `veiled`'s Treasury USDC, by the admin.
fn withdraw_fees(w: &mut W, id: u64, amount: u64) -> Res {
    let a = admin(w);
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::WithdrawFees {
            admin: a.pubkey(),
            config: VENUE_CONFIG,
            market: mk(id),
            vault: VENUE_VAULT,
            venue: VENUE_CONFIG,
            to: TREASURY_ADDRESS,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::WithdrawFees { market: mk(id), amount }.data(),
    };
    send1(w, ix, &a)
}

/// Claims `v`'s vote and returns its `BondClaimed` (bond, slash share, reward, paid), checking `paid` reached `v`.
fn claim_event(w: &mut W, id: u64, v: &Who) -> (u64, u64, u64, u64) {
    let before = w.env.balance(&v.usdc);
    let s = ok(claim_vote(w, id, v));
    books(w);
    let e = decode_events::<ev::BondClaimed>(&s.meta.logs);
    assert_eq!(e.len(), 1);
    assert_eq!(w.env.balance(&v.usdc) - before, e[0].paid);
    (e[0].bond, e[0].slash_share, e[0].reward, e[0].paid)
}

/// The economics stage: a quorum is 3 voters, and every one who voted the winner shares the resolver reward by bond,
/// not only the first. Three equal bonds, all on the winner, claimed in three orders: each gets floor(R / 3) or one
/// micro-USDC more, and the claims pay R exactly.
#[test]
fn every_correct_voter_shares_the_reward_in_any_claim_order() {
    let mut w = world();
    for order in [[0usize, 1, 2], [2, 1, 0], [1, 2, 0]] {
        let id = create(&mut w, 2, 100 * USDC);
        ok(buy(&mut w, id, 1, 20 * USDC));
        ok(buy(&mut w, id, 2, 10 * USDC));
        let voters = [who(&mut w), who(&mut w), who(&mut w)];
        let close_ts = w.env.venue_market(id).close_ts;
        w.env.set_time(close_ts);
        let bond = bond_now(&w, id);
        for v in &voters {
            ok(vote(&mut w, id, v, 1));
        }
        assert_eq!(w.env.venue_vote(id, &voters[1].key()).unwrap().first, false, "only the first bond is `first`");
        let dd = w.env.venue_market(id).dispute_deadline;
        w.env.set_time(dd + 1);
        settle(&mut w, id);
        let m = w.env.venue_market(id);
        let r = m.resolver_reward;
        assert!(r > 0);
        assert_eq!(m.win_lose().unwrap(), (3 * bond, 0));
        let mut rewards = [0u64; 3];
        for &i in &order {
            let (b, share, reward, paid) = claim_event(&mut w, id, &voters[i]);
            assert_eq!((b, share, paid), (bond, 0, bond + reward));
            rewards[i] = reward;
        }
        assert_eq!(rewards.iter().sum::<u64>(), r, "the claims pay R exactly");
        assert!(rewards.iter().all(|&x| x == r / 3 || x == r / 3 + 1), "{rewards:?} of {r}");
        let m = w.env.venue_market(id);
        assert_eq!((m.resolver_reward, m.bond_pool, m.win_claimed), (0, 0, 3 * bond));
    }
}

/// Unequal bonds (the bond follows the live `vote_bond`) and a losing vote: the losing bond is split by
/// `winning_share` as before, and the reward by bond, each winner getting at least floor(R × bond / W).
#[test]
fn unequal_winning_bonds_share_the_reward_pro_rata_and_the_losers_bond() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 20 * USDC));
    let (a, b, c, d) = (who(&mut w), who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    let bond_a = bond_now(&w, id);
    ok(vote(&mut w, id, &a, 1));
    ok(reconfigure(&mut w, venue::TimelockedUpdate { vote_bond: Some(3 * USDC), ..Default::default() }));
    ok(vote(&mut w, id, &b, 1));
    ok(reconfigure(&mut w, venue::TimelockedUpdate { vote_bond: Some(2 * USDC), ..Default::default() }));
    ok(vote(&mut w, id, &c, 2));
    ok(vote(&mut w, id, &d, 1));
    assert!(bond_a < 2 * USDC);
    let bonds = [(&b, 3 * USDC), (&d, 2 * USDC), (&a, bond_a)];
    let dd = w.env.venue_market(id).dispute_deadline;
    w.env.set_time(dd + 1);
    settle(&mut w, id);
    let m = w.env.venue_market(id);
    let (win, lose) = m.win_lose().unwrap();
    assert_eq!((win, lose), (5 * USDC + bond_a, 2 * USDC));
    let r = m.resolver_reward;
    assert!(r > 0);
    // B, D, then A (the first bond, which claims last and takes what is left).
    let (mut r_left, mut w_left, mut sum) = (r, win, 0);
    for (v, bond) in bonds {
        let (got_bond, share, reward, paid) = claim_event(&mut w, id, v);
        let expect = if bond == w_left { r_left } else { (r_left as u128 * bond as u128 / w_left as u128) as u64 };
        assert_eq!((got_bond, share, reward), (bond, (bond as u128 * lose as u128 / win as u128) as u64, expect));
        assert_eq!(paid, bond + share + reward);
        assert!(reward >= (r as u128 * bond as u128 / win as u128) as u64, "never below its pro-rata floor");
        r_left -= reward;
        w_left -= bond;
        sum += reward;
    }
    assert_eq!(sum, r);
    // The losing vote is paid nothing.
    assert_eq!(claim_event(&mut w, id, &c), (0, 0, 0, 0));
    let m = w.env.venue_market(id);
    assert_eq!((m.resolver_reward, m.bond_pool), (0, 0));
}

/// Unchanged: a disputer whose outcome nobody voted, and which the committee confirms, is the whole winning stake, so
/// it takes the losing bonds and the whole reward (NEAR's disputer-as-resolver).
#[test]
fn a_disputer_nobody_sided_with_takes_the_whole_reward() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    let (m1, m2, _m3) = committee3(&mut w);
    let (a, b, c) = (who(&mut w), who(&mut w), who(&mut w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    for v in [&a, &b, &c] {
        ok(vote(&mut w, id, v, 1));
    }
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    let vd = w.env.venue_market(id).voting_deadline;
    w.env.set_time(vd + 1);
    let d = who(&mut w);
    ok(dispute(&mut w, id, &d, 2));
    let k = w.auth.insecure_clone();
    ok(crank(&mut w, id, Crank::Escalate, &k));
    ok(cvote(&mut w, id, &m1, 2));
    ok(cvote(&mut w, id, &m2, 2));
    ok(finalize(&mut w, id, &[&m1, &m2]));
    let fees = w.env.venue_market(id).protocol_fees;
    let s = settle(&mut w, id);
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!((r[0].winner, r[0].by, r[0].resolver_reward), (2, venue::BY_DISPUTE, fees / 2));
    assert_eq!(w.env.venue_market(id).win_lose().unwrap(), (9 * bond, 3 * bond));
    for v in [&a, &b, &c] {
        assert_eq!(claimed(&mut w, id, v), 0);
    }
    assert_eq!(claimed_dispute(&mut w, id, &d), 9 * bond + 3 * bond + fees / 2);
    let m = w.env.venue_market(id);
    assert_eq!((m.resolver_reward, m.bond_pool), (0, 0));
    books(&w);
}

/// The creation fee funds the resolution: on a market nobody traded, the fee is the whole protocol fee pot, so half of
/// it pays the voters (shared by bond) and `withdraw_fees` sends the other half to Treasury.
#[test]
fn the_voters_share_half_the_creation_fee_on_a_market_with_no_trades() {
    let mut w = world();
    let a = admin(&w);
    ok(w.env.venue_set_creation_fee(&a, 5 * USDC));
    // 105 USDC in: 100 of liquidity, 5 to the fee pot.
    let id = create(&mut w, 2, 105 * USDC);
    let m = w.env.venue_market(id);
    assert_eq!((m.market_credits, m.protocol_fees, m.trades), (100 * USDC, 5 * USDC, 0));
    books(&w);
    let (x, y, z) = three_votes_on(&mut w, id, 1);
    let dd = w.env.venue_market(id).dispute_deadline;
    w.env.set_time(dd + 1);
    let s = settle(&mut w, id);
    assert_eq!(decode_events::<ev::Resolved>(&s.meta.logs)[0].resolver_reward, 2_500_000);
    let m = w.env.venue_market(id);
    assert_eq!((m.resolver_reward, m.protocol_fees), (2_500_000, 2_500_000));
    let bond = w.env.venue_vote(id, &x.key()).unwrap().bond;
    let got: Vec<u64> = [&x, &y, &z].iter().map(|v| claimed(&mut w, id, v) - bond).collect();
    assert_eq!(got, vec![833_333, 833_333, 833_334]);
    assert_eq!(w.env.venue_market(id).resolver_reward, 0);
    // The rest of the fee is Treasury's.
    let t0 = w.env.balance(&TREASURY_ADDRESS);
    assert_failed(withdraw_fees(&mut w, id, 2_500_001));
    ok(withdraw_fees(&mut w, id, 2_500_000));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, 2_500_000);
    assert_eq!(w.env.venue_market(id).protocol_fees, 0);
    books(&w);
}

/// A cancelled market refunds the traders and the LPs, never the fee pot: the creation fee stays for Treasury, so a
/// market created only to be cancelled still costs it.
#[test]
fn a_cancelled_market_keeps_the_creation_fee_for_treasury() {
    let mut w = world();
    let a = admin(&w);
    ok(w.env.venue_set_creation_fee(&a, 5 * USDC));
    let id = create(&mut w, 2, 105 * USDC);
    ok(cancel(&mut w, id, &a));
    assert!(w.env.venue_market(id).is_cancelled());
    // The creator's LP units (all founder units, class 1) take back the liquidity, not the fee.
    let lp = w.env.venue_market(id).total_lp;
    assert_eq!((lp, w.env.venue_market(id).founder_lp), (100 * USDC, 100 * USDC));
    let before = w.env.balance(&w.auth_usdc);
    ok(exec(&mut w, id, call(ACTION_LP_WITHDRAW, lp, 1)));
    assert_eq!(w.env.balance(&w.auth_usdc) - before, 100 * USDC);
    let m = w.env.venue_market(id);
    assert_eq!((m.market_credits, m.total_lp, m.protocol_fees), (0, 0, 5 * USDC));
    books(&w);
    let t0 = w.env.balance(&TREASURY_ADDRESS);
    ok(withdraw_fees(&mut w, id, 5 * USDC));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, 5 * USDC);
    books(&w);
}

/// The fee pot stays in the market until it is final: it is what pays the voters, so the admin cannot take it
/// while the market trades or waits for its result.
#[test]
fn protocol_fees_leave_only_a_final_market() {
    let mut w = world();
    let a = admin(&w);
    ok(w.env.venue_set_creation_fee(&a, 5 * USDC));
    let id = create(&mut w, 2, 105 * USDC);
    assert_failed(withdraw_fees(&mut w, id, 1));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts + 1);
    assert_failed(withdraw_fees(&mut w, id, 1));
    assert_eq!(w.env.venue_market(id).protocol_fees, 5 * USDC);
    ok(cancel(&mut w, id, &a));
    ok(withdraw_fees(&mut w, id, 5 * USDC));
    books(&w);
}

/// Three voters all on `outcome`, at the close time.
fn three_votes_on(w: &mut W, id: u64, outcome: u8) -> (Who, Who, Who) {
    let (a, b, c) = (who(w), who(w), who(w));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    for v in [&a, &b, &c] {
        ok(vote(w, id, v, outcome));
    }
    books(w);
    (a, b, c)
}

// ------------------------------------------------------------------ deadlines and cancellation

/// NEAR `deadline cancel / refund`: past the resolution deadline without a counted vote, the market is cancelled
/// by anyone, or by the first REFUND (settle on use); REDEEM pays only on a final winner, REFUND only on a cancel.
#[test]
fn the_resolution_deadline_cancels_and_opens_refunds() {
    let mut w = world();
    let id = create_times(&mut w, 2, 100 * USDC, 3_600, 3_600);
    let id2 = create_times(&mut w, 2, 100 * USDC, 3_600, 3_600);
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id2, 2, 20 * USDC));
    let stranger = who(&mut w);
    assert_code(cancel(&mut w, id, &stranger.kp), code(VenueError::NotAdmin));
    let deadline = w.env.venue_market(id).resolution_deadline;
    w.env.set_time(deadline);
    let sh = w.env.venue_market(id).outcome_shares[0];
    assert_code(refund(&mut w, id, 1, sh), code(VenueError::NotCancelled));
    assert_code(redeem(&mut w, id, 1, sh), code(VenueError::NotResolved));
    w.env.set_time(deadline + 1);
    // The first REFUND settles the cancel itself.
    let before = w.env.balance(&w.auth_usdc);
    let s = ok(refund(&mut w, id, 1, sh));
    assert!(w.env.balance(&w.auth_usdc) > before);
    let cn = decode_events::<ev::Cancelled>(&s.meta.logs);
    assert_eq!((cn[0].market, cn[0].reason), (mk(id), venue::CANCEL_DEADLINE));
    assert!(w.env.venue_market(id).is_cancelled());
    books(&w);
    // Anyone cancels the other one; a vote is too late; a second cancel has nothing to do.
    let late = who(&mut w);
    assert_code(vote(&mut w, id2, &late, 1), code(VenueError::ResolutionExpired));
    let s = ok(cancel(&mut w, id2, &stranger.kp));
    assert_eq!(decode_events::<ev::Cancelled>(&s.meta.logs)[0].actor, stranger.key());
    assert_code(cancel(&mut w, id2, &stranger.kp), code(VenueError::CannotCancel));
    assert_code(admin_resolve(&mut w, id2, 1), code(VenueError::AlreadyWon));
    let sh2 = w.env.venue_market(id2).outcome_shares[1];
    assert_code(redeem(&mut w, id2, 2, sh2), code(VenueError::NotResolved));
    ok(refund(&mut w, id2, 2, sh2));
    books(&w);
}

/// NEAR `open vote at the deadline`: a window opened before the deadline is left to close, then counted and
/// confirmed as usual; nobody can cancel it meanwhile, and no new vote is taken after the deadline.
#[test]
fn an_open_vote_window_at_the_deadline_is_left_to_close() {
    let mut w = world();
    let id = create_times(&mut w, 2, 100 * USDC, 3_600, 3_600);
    let deadline = w.env.venue_market(id).resolution_deadline;
    let (a, b, c, e) = (who(&mut w), who(&mut w), who(&mut w), who(&mut w));
    w.env.set_time(deadline - 10);
    ok(vote(&mut w, id, &a, 2));
    ok(vote(&mut w, id, &b, 2));
    ok(vote(&mut w, id, &c, 1));
    w.env.set_time(deadline + 1);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_PENDING_RESOLUTION);
    assert_code(vote(&mut w, id, &e, 2), code(VenueError::ResolutionExpired));
    let ak = admin(&w);
    assert_code(cancel(&mut w, id, &ak), code(VenueError::VoteInProgress));
    assert_code(cancel(&mut w, id, &e.kp), code(VenueError::NotAdmin));
    let m = w.env.venue_market(id);
    w.env.set_time(m.voting_deadline + 1);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_PENDING_FINALIZATION);
    w.env.set_time(m.dispute_deadline + 1);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_RESOLVED);
    assert_eq!(w.env.venue_market(id).winner, 2);
    let bond = w.env.venue_vote(id, &a.key()).unwrap().bond;
    assert_eq!(claimed(&mut w, id, &a), bond + bond / 2);
    books(&w);
}

/// NEAR `short quorum refund`: one vote, no quorum by the deadline: cancelled, and the bond comes back in full.
#[test]
fn a_short_quorum_at_the_deadline_cancels_and_returns_the_bond() {
    let mut w = world();
    let id = create_times(&mut w, 2, 100 * USDC, 3_600, 3_600);
    let a = who(&mut w);
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    let before = w.env.balance(&a.usdc);
    ok(vote(&mut w, id, &a, 1));
    let deadline = w.env.venue_market(id).resolution_deadline;
    w.env.set_time(deadline + 1);
    // The claim settles the cancel and pays the bond back.
    ok(claim_vote(&mut w, id, &a));
    assert_eq!(w.env.balance(&a.usdc), before);
    assert!(w.env.venue_market(id).is_cancelled());
    assert!(w.env.venue_vote(id, &a.key()).is_none());
    books(&w);
}

/// The admin's hand: cancel before any bonded vote, never after one; a resolved market never cancels.
#[test]
fn admin_cancel_only_before_a_bonded_vote() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let id2 = create(&mut w, 2, 100 * USDC);
    let ak = admin(&w);
    // An open market: the admin may cancel it.
    let s = ok(cancel(&mut w, id, &ak));
    assert_eq!(decode_events::<ev::Cancelled>(&s.meta.logs)[0].reason, venue::CANCEL_BY_ADMIN);
    assert_code(cancel(&mut w, id, &ak), code(VenueError::CannotCancel));
    let (a, _b, _c) = three_votes(&mut w, id2);
    assert_code(cancel(&mut w, id2, &ak), code(VenueError::VoteInProgress));
    let dd = w.env.venue_market(id2).dispute_deadline;
    w.env.set_time(dd + 1);
    // Resolved on use by the cancel attempt (which then fails, so nothing is written) ...
    assert_code(cancel(&mut w, id2, &ak), code(VenueError::CannotCancel));
    settle(&mut w, id2);
    assert_code(cancel(&mut w, id2, &ak), code(VenueError::CannotCancel));
    // A voter of another market has no Vote here.
    assert_code(claim_vote(&mut w, id, &a), ACCOUNT_NOT_INITIALIZED);
    books(&w);
}

// ------------------------------------------------------------------ the admin's resolution

/// `admin_resolve` and its Stage 1 name `resolve_admin` are one path: a market nobody bonded a vote on, once
/// trading is over; never one with a vote in progress or already final.
#[test]
fn admin_resolve_is_one_path_with_resolve_admin() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let id2 = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 10 * USDC));
    assert_code(admin_resolve(&mut w, id, 1), code(VenueError::TradingOpen));
    let close_ts = w.env.venue_market(id).close_ts;
    w.env.set_time(close_ts);
    // No close_market needed once the close time has passed.
    assert_code(admin_resolve(&mut w, id, 3), code(VenueError::BadOutcome));
    let stranger = who(&mut w);
    assert_code(admin_resolve_by(&mut w, &stranger.kp, id, 1), code(VenueError::NotAdmin));
    let fees = w.env.venue_market(id).protocol_fees;
    let s = ok(resolve_admin_legacy(&mut w, id, 1));
    let r = decode_events::<ev::Resolved>(&s.meta.logs);
    assert_eq!((r[0].winner, r[0].by, r[0].actor, r[0].slashed, r[0].resolver_reward), (1, venue::BY_ADMIN, w.env.admin.pubkey(), 0, 0));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.resolved_by, m.voted_outcome, m.protocol_fees), (venue::STATUS_RESOLVED, venue::BY_ADMIN, 1, fees));
    assert!(m.resolution_flags & venue::FLAG_RESOLVED_BY_ADMIN != 0);
    assert_code(admin_resolve(&mut w, id, 2), code(VenueError::AlreadyWon));
    assert_code(resolve_admin_legacy(&mut w, id, 1), code(VenueError::AlreadyWon));
    let sh = m.outcome_shares[0];
    ok(redeem(&mut w, id, 1, sh));
    books(&w);
    // A bonded vote takes the admin's hand away (both names).
    let (_a, _b, _c) = three_votes(&mut w, id2);
    assert_code(admin_resolve(&mut w, id2, 1), code(VenueError::VoteInProgress));
    assert_code(resolve_admin_legacy(&mut w, id2, 1), code(VenueError::VoteInProgress));
    books(&w);
}

// ------------------------------------------------------------------ closing (N-18)

/// NEAR `close_trading`: the admin, or the trading closer on a market open to early close, ends trading before
/// the close time, with evidence; the admin withdraws a market from early close; past the close time trading has
/// ended by itself (BUY, SELL and LP_ADD refused with MarketEnded).
#[test]
fn close_trading_and_the_trading_clock() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let id2 = create(&mut w, 2, 100 * USDC);
    let id3 = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id3, 1, 10 * USDC));
    let closer = who(&mut w);
    let stranger = who(&mut w);
    set_trading_closer(&mut w, &closer.key());
    assert_code(close_trading(&mut w, id, &stranger.kp, "x"), code(VenueError::NotTradingCloser));
    assert_code(close_trading(&mut w, id, &closer.kp, &"e".repeat(301)), code(VenueError::EvidenceTooLong));
    w.env.set_time(w.env.now() + 60);
    let previous = w.env.venue_market(id).close_ts;
    let s = ok(close_trading(&mut w, id, &closer.kp, "https://source/result"));
    let e = decode_events::<ev::TradingClosed>(&s.meta.logs);
    assert_eq!((e[0].by, e[0].previous_close_ts, e[0].close_ts, e[0].evidence.as_str()), (closer.key(), previous, w.env.now(), "https://source/result"));
    let m = w.env.venue_market(id);
    assert_eq!((m.status, m.close_ts), (venue::STATUS_CLOSED, w.env.now()));
    assert!(m.resolution_flags & venue::FLAG_EARLY_CLOSE != 0);
    assert_code(close_trading(&mut w, id, &closer.kp, ""), code(VenueError::AlreadyClosed));
    assert_code(buy_unfunded(&mut w, id, 1, 5 * USDC), code(VenueError::MarketNotActive));
    // Votes may start at once.
    let v = who(&mut w);
    ok(vote(&mut w, id, &v, 1));
    // The admin withdraws id2 from early close: the closer is refused (both instructions), the admin is not.
    let ak = admin(&w);
    assert_code(set_early_close(&mut w, id2, &stranger.kp, false), code(VenueError::NotAdmin));
    let s = ok(set_early_close(&mut w, id2, &ak, false));
    assert!(!decode_events::<ev::EarlyCloseSet>(&s.meta.logs)[0].allowed);
    assert_code(close_trading(&mut w, id2, &closer.kp, ""), code(VenueError::NotTradingCloser));
    assert_code(close_market(&mut w, id2, &closer.kp), code(VenueError::NotTradingCloser));
    ok(set_early_close(&mut w, id2, &ak, true));
    ok(set_early_close(&mut w, id2, &ak, false));
    ok(close_trading(&mut w, id2, &ak, "admin"));
    assert_eq!(w.env.venue_market(id2).status, venue::STATUS_CLOSED);
    // id3 stays ACTIVE in its account, but at its close time trading has ended by itself.
    let close3 = w.env.venue_market(id3).close_ts;
    w.env.set_time(close3 - 1);
    ok(buy(&mut w, id3, 2, 5 * USDC));
    w.env.set_time(close3);
    assert_code(buy_unfunded(&mut w, id3, 1, 5 * USDC), code(VenueError::MarketEnded));
    let sh = w.env.venue_market(id3).outcome_shares[0];
    assert_code(exec(&mut w, id3, call(ACTION_MKT_SELL, sh / 2, 1)), code(VenueError::MarketEnded));
    assert_code(exec(&mut w, id3, call(ACTION_LP_ADD, 5 * USDC, 0)), code(VenueError::MarketEnded));
    assert_code(close_trading(&mut w, id3, &closer.kp, ""), code(VenueError::AlreadyClosed));
    // Anyone writes the close now.
    ok(close_market(&mut w, id3, &stranger.kp));
    assert_eq!(w.env.venue_market(id3).status, venue::STATUS_CLOSED);
    books(&w);
}

// ------------------------------------------------------------------ unauthorized callers

#[test]
fn unauthorized_callers_and_wrong_accounts_are_refused() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let (m1, _m2, _m3) = committee3(&mut w);
    let k = w.auth.insecure_clone();
    // Cranks on the wrong stage.
    assert_code(crank(&mut w, id, Crank::Finalize, &k), code(VenueError::WrongStage));
    assert_code(crank(&mut w, id, Crank::Confirm, &k), code(VenueError::WrongStage));
    assert_code(crank(&mut w, id, Crank::Escalate, &k), code(VenueError::WrongStage));
    assert_code(cvote(&mut w, id, &m1, 1), code(VenueError::WrongStage));
    let (a, b, _c) = three_votes(&mut w, id);
    assert_code(crank(&mut w, id, Crank::Escalate, &k), code(VenueError::WrongStage));
    // Claims before the end, and with another voter's Vote or USDC account.
    assert_code(claim_vote(&mut w, id, &a), code(VenueError::NotFinal));
    let dd = w.env.venue_market(id).dispute_deadline;
    w.env.set_time(dd + 1);
    let ak = a.key();
    let (bk_usdc, a_usdc) = (b.usdc, a.usdc);
    assert_code(claim_vote_with(&mut w, id, &b, &ak, bk_usdc), CONSTRAINT_SEEDS);
    assert_code(claim_vote_with(&mut w, id, &a, &ak, bk_usdc), code(VenueError::BadTokenAccount));
    // A dispute after the window: the market is final.
    let d = who(&mut w);
    assert_code(dispute(&mut w, id, &d, 2), code(VenueError::WrongStage));
    assert_code(claim_dispute(&mut w, id, &d), code(VenueError::NotDisputer));
    // The committee and the admin hooks need their keys.
    let stranger = who(&mut w);
    assert_code(set_committee_by(&mut w, &stranger.kp, &[stranger.key()], 1), code(VenueError::NotAdmin));
    assert_code(set_early_close(&mut w, id, &stranger.kp, true), code(VenueError::NotAdmin));
    assert_code(admin_resolve_by(&mut w, &stranger.kp, id, 1), code(VenueError::NotAdmin));
    ok(claim_vote_with(&mut w, id, &a, &ak, a_usdc));
    books(&w);
}

// ------------------------------------------------------------------ layout

/// Fixed sizes: the carved fields never grow an account; the new accounts are pinned too.
#[test]
fn account_sizes_are_pinned() {
    assert_eq!(8 + VenueConfig::INIT_SPACE, 526);
    assert_eq!(8 + VenueMarket::INIT_SPACE, 472);
    assert_eq!(8 + venue::Vote::INIT_SPACE, 404);
    assert_eq!(8 + venue::CommitteeVote::INIT_SPACE, 83);
    assert_eq!(8 + venue::Committee::INIT_SPACE, 535);
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let m = w.env.venue_market(id);
    assert_eq!(m.launch_lp_rate, [0, 0], "the last 8 bytes (once reserved) are zero on a created market");
    assert_eq!(w.env.svm.get_account(&mk(id)).unwrap().data.len(), 472);
    let a = who(&mut w);
    w.env.set_time(m.close_ts);
    ok(vote(&mut w, id, &a, 1));
    assert_eq!(w.env.svm.get_account(&venue_vote_pda(&mk(id), &a.key())).unwrap().data.len(), 404);
}

fn ser<T: AnchorSerialize>(t: &T) -> Vec<u8> {
    let mut v = vec![];
    t.serialize(&mut v).unwrap();
    v
}

/// The Stage 1 layouts, as deployed (the resolution stage carved its fields out of `reserved`).
mod stage1 {
    use veiled_tests::*;

    #[derive(AnchorSerialize, Default, Clone)]
    pub struct Update {
        pub protocol_fee_bps: Option<u16>,
        pub creator_fee_bps: Option<u16>,
        pub lp_fee_bps: Option<u16>,
        pub min_trade: Option<u64>,
        pub min_liquidity: Option<u64>,
        pub max_buy_bps: Option<u16>,
        pub vote_window: Option<i64>,
        pub dispute_window: Option<i64>,
        pub disputed_timeout: Option<i64>,
        pub vote_bond: Option<u64>,
        pub min_voters: Option<u8>,
        pub dispute_bond_multiplier: Option<u8>,
        pub committee_quorum: Option<u8>,
        pub resolver_reward_bps: Option<u16>,
        pub winner_claim_priority: Option<i64>,
    }

    #[derive(AnchorSerialize)]
    pub struct Config {
        pub version: u8,
        pub cluster: u8,
        pub bump: u8,
        pub vault_bump: u8,
        pub admin: Pubkey,
        pub pending_admin: Pubkey,
        pub guardian: Pubkey,
        pub caller_authority: Pubkey,
        pub usdc_mint: Pubkey,
        pub vault: Pubkey,
        pub trading_closer: Pubkey,
        pub protocol_fee_bps: u16,
        pub creator_fee_bps: u16,
        pub lp_fee_bps: u16,
        pub min_trade: u64,
        pub min_liquidity: u64,
        pub max_buy_bps: u16,
        pub paused: u8,
        pub vote_window: i64,
        pub dispute_window: i64,
        pub disputed_timeout: i64,
        pub vote_bond: u64,
        pub min_voters: u8,
        pub dispute_bond_multiplier: u8,
        pub committee_quorum: u8,
        pub resolver_reward_bps: u16,
        pub winner_claim_priority: i64,
        pub pending_eta: i64,
        pub pending: Update,
        pub reserved: [u8; 128],
    }

    #[derive(AnchorSerialize)]
    pub struct Market {
        pub id: u64,
        pub bump: u8,
        pub n: u8,
        pub status: u8,
        pub winner: u8,
        pub resolution_flags: u8,
        pub reserves: [u64; 4],
        pub total_lp: u64,
        pub outcome_collateral: [u64; 4],
        pub outcome_shares: [u64; 4],
        pub trader_collateral: u64,
        pub market_credits: u64,
        pub protocol_fees: u64,
        pub creator_fees: u64,
        pub lp_fees: u64,
        pub created_at: i64,
        pub resolved_at: i64,
        pub close_ts: i64,
        pub resolution_deadline: i64,
        pub metadata_hash: [u8; 32],
        pub snap_reserves: [u64; 4],
        pub snap_slot: u64,
        pub trades: u64,
        pub voting_deadline: i64,
        pub dispute_deadline: i64,
        pub bonds: [u64; 4],
        pub total_voters: u8,
        pub total_bonded: u64,
        pub tally_finalized: bool,
        pub voted_outcome: u8,
        pub refunds_owed: u64,
        pub reserved: [u8; 128],
    }
}

/// An account written by Stage 1 (zero `reserved`) reads with the new layout: every Stage 1 field as it was, the
/// carved fields zero / default. Also with a pending timelocked update (variable-length options) in the config.
#[test]
fn stage1_accounts_deserialize_with_the_carved_layout() {
    let admin = Pubkey::new_unique();
    for pending in [
        stage1::Update::default(),
        stage1::Update { min_trade: Some(5_000), winner_claim_priority: Some(7), resolver_reward_bps: Some(10), ..Default::default() },
    ] {
        let old = stage1::Config {
            version: 1,
            cluster: venue::CLUSTER_DEVNET,
            bump: 254,
            vault_bump: 253,
            admin,
            pending_admin: Pubkey::default(),
            guardian: Pubkey::new_unique(),
            caller_authority: Pubkey::new_unique(),
            usdc_mint: Pubkey::new_unique(),
            vault: VENUE_VAULT,
            trading_closer: Pubkey::new_unique(),
            protocol_fee_bps: 50,
            creator_fee_bps: 50,
            lp_fee_bps: 100,
            min_trade: 1_000,
            min_liquidity: 10 * USDC,
            max_buy_bps: 2_000,
            paused: 0,
            vote_window: 900,
            dispute_window: 900,
            disputed_timeout: DAY,
            vote_bond: USDC,
            min_voters: 3,
            dispute_bond_multiplier: 3,
            committee_quorum: 2,
            resolver_reward_bps: 5_000,
            winner_claim_priority: 60,
            pending_eta: 1_234,
            pending: pending.clone(),
            reserved: [0; 128],
        };
        let mut data = VenueConfig::DISCRIMINATOR.to_vec();
        data.extend(ser(&old));
        assert!(data.len() <= 526);
        data.resize(526, 0);
        let new = VenueConfig::try_deserialize(&mut data.as_slice()).unwrap();
        assert_eq!((new.admin, new.cluster, new.vote_bond, new.winner_claim_priority, new.pending_eta), (admin, venue::CLUSTER_DEVNET, USDC, 60, 1_234));
        assert_eq!((new.pending.min_trade, new.pending.winner_claim_priority, new.pending.resolver_reward_bps), (pending.min_trade, pending.winner_claim_priority, pending.resolver_reward_bps));
        assert_eq!(new.pending.bond_floor_bps, None, "the new option reads as None");
        assert_eq!(new.bond_floor_bps, 0, "the floor reads 0 (off) until a timelocked update sets it");
        assert!(new.reserved.iter().all(|&b| b == 0));
    }
    let old = stage1::Market {
        id: 42,
        bump: 251,
        n: 3,
        status: venue::STATUS_RESOLVED,
        winner: 2,
        resolution_flags: venue::FLAG_RESOLVED_BY_ADMIN | venue::FLAG_EARLY_CLOSE,
        reserves: [1, 2, 3, 0],
        total_lp: 4,
        outcome_collateral: [5, 6, 7, 0],
        outcome_shares: [8, 9, 10, 0],
        trader_collateral: 11,
        market_credits: 12,
        protocol_fees: 13,
        creator_fees: 14,
        lp_fees: 15,
        created_at: 16,
        resolved_at: 17,
        close_ts: 18,
        resolution_deadline: 19,
        metadata_hash: [20; 32],
        snap_reserves: [21, 22, 23, 0],
        snap_slot: 24,
        trades: 25,
        voting_deadline: 26,
        dispute_deadline: 27,
        bonds: [0; 4],
        total_voters: 0,
        total_bonded: 0,
        tally_finalized: true,
        voted_outcome: 2,
        refunds_owed: 18,
        reserved: [0; 128],
    };
    let mut data = VenueMarket::DISCRIMINATOR.to_vec();
    data.extend(ser(&old));
    assert_eq!(data.len(), 472, "Stage 1 Market is fixed-size");
    let m = VenueMarket::try_deserialize(&mut data.as_slice()).unwrap();
    assert_eq!((m.id, m.n, m.status, m.winner, m.resolved_at, m.refunds_owed, m.voted_outcome, m.tally_finalized), (42, 3, venue::STATUS_RESOLVED, 2, 17, 18, 2, true));
    assert_eq!((m.metadata_hash, m.snap_slot, m.trades, m.dispute_deadline), ([20; 32], 24, 25, 27));
    assert_eq!((m.disputer, m.dispute_bond, m.disputed_at, m.dispute_outcome, m.dispute_claimed), (Pubkey::default(), 0, 0, 0, false));
    assert_eq!((m.escalation_tier, m.escalated_at, m.committee_outcome, m.committee_at, m.resolved_by), (0, 0, 0, 0, 0));
    assert_eq!((m.bond_pool, m.resolver_reward, m.win_claimed), (0, 0, 0));
    assert_eq!(m.launch_lp_rate, [0, 0], "a Stage 1 market reads as not launched");
    // A Stage 1 market the program meets again: settle_market reads it and leaves a final market alone.
    let mut w = world();
    let hash = [77u8; 32];
    let id = venue_id(&hash);
    let (_, bump) = Pubkey::find_program_address(&[venue::MARKET_SEED, &id.to_le_bytes()], &VENUE);
    let stage1_closed = stage1::Market { id, bump, n: 2, status: venue::STATUS_CLOSED, close_ts: w.env.now() - 10, resolution_deadline: w.env.now() + DAY, resolved_at: 0, winner: 0, resolution_flags: 0, tally_finalized: false, voted_outcome: 0, outcome_collateral: [0; 4], outcome_shares: [0; 4], refunds_owed: 0, ..old };
    let mut data = VenueMarket::DISCRIMINATOR.to_vec();
    data.extend(ser(&stage1_closed));
    w.env.put(mk(id), data, VENUE);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_CLOSED);
    w.env.set_time(w.env.now() + DAY + 1);
    assert_eq!(status_of(&settle(&mut w, id)), venue::STATUS_CANCELLED, "past its deadline without a vote: cancelled");
}
