//! Turbo through `veiled` (actions 12 TURBO_BET and 13 TURBO_CLAIM of `transact`), with the venue's caller authority
//! set to `veiled`'s Authority PDA as on devnet: a private bet mints a kind-4 stake note `(4, round asset_id, side)`,
//! a private claim burns it for a USDC note. The V1-V7 invariants of NEAR-PORT §2.2 hold for both actions; the
//! relayer fee is USDC to Treasury (off the bet, out of the claim's proceeds); the solvency rule
//! `vault = Σ market books + Σ round holdings` and the pool's note backing are checked after every step.
mod turbo_common;

use turbo::{DOWN, ROUND_CANCELLED, ROUND_RESOLVED, UP};
use turbo_common::*;

const SYM: &str = "SOL";
const DUR: i64 = 300;
const WIN: i64 = 60;

struct World {
    env: Env,
    alice: usize,
    bob: usize,
    keeper: Keypair,
    rounds: Vec<Pubkey>,
}

fn world() -> World {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    ok(set_feed(&mut env, SYM, feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN)));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let bob = env.new_wallet(10_000 * USDC);
    env.deposit(bob, 1_000 * USDC).unwrap();
    let keeper = Keypair::new();
    env.svm.airdrop(&keeper.pubkey(), 10_000_000_000).unwrap();
    World { env, alice, bob, keeper, rounds: vec![] }
}

fn code(e: VenueError) -> u32 {
    venue_code_of(e)
}

impl World {
    fn check(&self) {
        check_solvent(&self.env, &[], &self.rounds);
        check_turbo_notes(&self.env, &self.rounds);
        self.env.check_invariants();
    }

    fn open(&mut self) -> Pubkey {
        let t = aligned(self.env.now(), DUR) + DUR;
        sol_now(&mut self.env, t, SOL_PRICE, 3);
        let k = self.keeper.insecure_clone();
        ok(open_round(&mut self.env, &k, SYM, t, SOL_PRICE_ACCOUNT));
        let key = round_pda(SYM, t);
        self.rounds.push(key);
        key
    }

    fn usdc_note(&self, wallet: usize) -> usize {
        self.env
            .unspent(wallet, (KIND_BALANCE, USDC_ASSET, 0))
            .into_iter()
            .max_by_key(|&i| self.env.notes[i].amount)
            .expect("an unspent USDC note")
    }

    fn stake_note(&self, wallet: usize, round: Pubkey, side: u8) -> usize {
        let id = round_of(&self.env, round).asset_id;
        *self.env.unspent(wallet, (KIND_TURBO, id, side as u64)).last().expect("a stake note")
    }

    /// A venue action on `round` from note `n`, every venue account correct.
    fn prep(&self, n: usize, action: u8, side: u8, amount: u64, min_output: u64, round: Pubkey) -> Prepared {
        self.env.prepare_venue(n, action, side, amount, min_output, round, Some(round), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT))
    }

    /// TURBO_BET of `out_amount` (the relayer fee included) from the wallet's largest USDC note.
    fn bet(&mut self, wallet: usize, round: Pubkey, side: u8, out_amount: u64) -> Res {
        let n = self.usdc_note(wallet);
        let p = self.prep(n, turbo::ACTION_TURBO_BET, side, out_amount, 0, round);
        let r = self.env.submit(&p);
        self.check();
        r
    }

    fn claim(&mut self, n: usize, round: Pubkey, side: u8, stake: u64) -> Res {
        let p = self.prep(n, turbo::ACTION_TURBO_CLAIM, side, stake, 0, round);
        let r = self.env.submit(&p);
        self.check();
        r
    }

    fn settle(&mut self, round: Pubkey, delta: i64) {
        let c = round_of(&self.env, round).close_ts;
        self.env.set_time(c + 2);
        sol_price(&mut self.env, Px::at(SOL_PRICE + delta, c + 1));
        let k = self.keeper.insecure_clone();
        ok(settle(&mut self.env, &k, round, SOL_PRICE_ACCOUNT));
        self.check();
    }
}

fn round_of(env: &Env, key: Pubkey) -> TurboRound {
    round(env, key)
}

/// The stake a bet of `out_amount` mints: the relayer fee off first, then the venue's 0.5 %.
fn stake_of(out_amount: u64) -> u64 {
    let in_ = out_amount - MIN_FEE;
    in_ - turbo::bet_fee(in_)
}

#[test]
fn bet_settle_claim_through_veiled() {
    let mut w = world();
    let r = w.open();
    let id = round_of(&w.env, r).asset_id;
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    // Alice bets UP, Bob DOWN: each mints a kind-4 note of the round's asset id and side, for the net stake.
    let s = ok(w.bet(w.alice, r, UP, 10 * USDC + MIN_FEE));
    let note = w.env.notes.last().unwrap().clone();
    assert_eq!((note.kind, note.asset, note.sub, note.amount), (KIND_TURBO, id, UP as u64, stake_of(10 * USDC + MIN_FEE)));
    assert_eq!(note.amount, 9_950_000);
    println!("TURBO_BET through veiled: {} CU, {} B legacy", s.cu[0], s.size);
    ok(w.bet(w.bob, r, DOWN, 4 * USDC + MIN_FEE));
    let rd = round_of(&w.env, r);
    assert_eq!((rd.pool_up, rd.pool_down, rd.fee_pot), (9_950_000, 3_980_000, 50_000 + 20_000));
    // The relayer fee went to Treasury; the bets' USDC to the vault (the pool paid both).
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, 2 * MIN_FEE);
    assert_eq!(pool0 - w.env.balance(&POOL_USDC_ADDRESS), 14 * USDC + 2 * MIN_FEE);
    assert_eq!(w.env.vault(), 14 * USDC);

    // Not settled yet: no claim. UP wins.
    let sn = w.stake_note(w.alice, r, UP);
    assert_code(w.claim(sn, r, UP, 1_000_000), code(VenueError::TurboNotSettled));
    w.settle(r, 1);
    let rd = round_of(&w.env, r);
    assert_eq!((rd.status, rd.winner), (ROUND_RESOLVED, UP));
    // Bob lost: his note buys nothing, and stays unspent.
    let bn = w.stake_note(w.bob, r, DOWN);
    assert_code(w.claim(bn, r, DOWN, 3_980_000), code(VenueError::TurboNotWinner));
    assert!(!w.env.notes[bn].spent);

    // Alice claims half her stake, then the rest from the change note: the pool receives each payout, she gets a
    // USDC note of the payout less the relayer fee.
    let pool1 = w.env.balance(&POOL_USDC_ADDRESS);
    let treasury1 = w.env.balance(&TREASURY_ADDRESS);
    let half = 4_975_000;
    let p = w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, half, 0, r);
    let s = ok(w.env.submit(&p));
    w.check();
    let pay1 = turbo::payout(half, rd.payout_pool, rd.winning_stake).unwrap();
    assert_eq!(pay1, 6_965_000);
    let out = w.env.notes.last().unwrap().clone();
    assert_eq!((out.kind, out.asset, out.amount), (KIND_BALANCE, USDC_ASSET, pay1 - MIN_FEE));
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS) - pool1, pay1 - MIN_FEE);
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury1, MIN_FEE);
    println!("TURBO_CLAIM through veiled: {} CU, {} B legacy", s.cu[0], s.size);
    // The same note again: its nullifier is spent.
    assert_veiled_err(w.env.submit(&p), VeiledError::NullifierSpent);
    let change = w.stake_note(w.alice, r, UP);
    assert_eq!(w.env.notes[change].amount, 9_950_000 - half);
    ok(w.claim(change, r, UP, 9_950_000 - half));
    let rd = round_of(&w.env, r);
    assert_eq!(rd.claimed_up, rd.pool_up);
    // Bob's losing claim, proven now and sent after the close.
    let late = w.prep(bn, turbo::ACTION_TURBO_CLAIM, DOWN, 3_980_000, 0, r);
    // Every winner paid: the close sends the fee pot and the floor's dust to Treasury, the rent to the keeper.
    let k = w.keeper.insecure_clone();
    let t2 = w.env.balance(&TREASURY_ADDRESS);
    ok(close(&mut w.env, &k, r, k.pubkey()));
    w.check();
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t2, held(&rd));
    assert_eq!(w.env.vault(), 0);
    // Bob's losing note is worthless for ever (the round is gone and its id can never be opened again).
    assert_veiled_err(w.env.submit(&late), VeiledError::BadVenueAccount);
    assert!(!w.env.notes[bn].spent);
}

#[test]
fn cancelled_round_refunds_through_veiled() {
    let mut w = world();
    let r = w.open();
    ok(w.bet(w.alice, r, UP, 3 * USDC + MIN_FEE));
    ok(w.bet(w.bob, r, DOWN, 2 * USDC + MIN_FEE));
    // No settle inside the window: anyone cancels after it.
    let c = round_of(&w.env, r).close_ts;
    w.env.set_time(c + WIN + 1);
    let k = w.keeper.insecure_clone();
    ok(cancel(&mut w.env, &k, r));
    assert_eq!(round_of(&w.env, r).status, ROUND_CANCELLED);
    for (wallet, side) in [(w.alice, UP), (w.bob, DOWN)] {
        let n = w.stake_note(wallet, r, side);
        let stake = w.env.notes[n].amount;
        ok(w.claim(n, r, side, stake));
        assert_eq!(w.env.notes.last().unwrap().amount, stake - MIN_FEE, "the stake back, less the relayer fee");
    }
    let rd = round_of(&w.env, r);
    assert_eq!(held(&rd), rd.fee_pot, "only the fee pot is left");
    ok(close(&mut w.env, &k, r, k.pubkey()));
    w.check();
}

#[test]
fn relayer_fee_rules() {
    let mut w = world();
    let r = w.open();
    // A bet must leave the venue at least its minimum trade after the relayer fee.
    assert_code(w.bet(w.alice, r, UP, MIN_FEE + 999), code(VenueError::BelowMinTrade));
    // The smallest bet: its stake (995) is below the relayer fee, so it can never pay a claim through a relayer:
    // `veiled` refuses a payout that does not exceed the fee (it would mint a zero note). The SDK warns of this.
    ok(w.bet(w.alice, r, UP, MIN_FEE + 1_000));
    assert_eq!(w.env.notes.last().unwrap().amount, 995);
    w.settle(r, 1);
    assert_eq!(round_of(&w.env, r).payout_pool, 995, "the only bet wins its own stake back");
    let n = w.stake_note(w.alice, r, UP);
    assert_veiled_err(w.claim(n, r, UP, 995), VeiledError::AmountTooSmall);
    assert!(!w.env.notes[n].spent, "nothing spent");
    // A fee the caller did not prove fails the proof.
    let n = w.usdc_note(w.bob);
    let mut p = w.prep(n, turbo::ACTION_TURBO_BET, UP, USDC, 0, r);
    p.args.fee = MIN_FEE + 1;
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
}

#[test]
fn sides_and_min_output_are_checked() {
    let mut w = world();
    let r = w.open();
    for side in [0u8, 3] {
        assert_veiled_err(w.bet(w.alice, r, side, USDC), VeiledError::BadSide);
    }
    // min_output is bound by the proof and must be 0 for turbo (the venue refuses anything else).
    let n = w.usdc_note(w.alice);
    assert_code(w.env.submit(&w.prep(n, turbo::ACTION_TURBO_BET, UP, USDC, 1, r)), code(VenueError::BadExtra));
    ok(w.bet(w.alice, r, UP, USDC));
    w.settle(r, 1);
    let sn = w.stake_note(w.alice, r, UP);
    let stake = w.env.notes[sn].amount;
    assert_code(w.env.submit(&w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, stake, 1, r)), code(VenueError::BadExtra));
    ok(w.claim(sn, r, UP, stake));
    // A losing note sent as the winning side: the side is bound by the proof (and names the spent class).
    let r2 = w.open();
    ok(w.bet(w.bob, r2, DOWN, USDC));
    ok(w.bet(w.alice, r2, UP, USDC));
    w.settle(r2, 1);
    let bn = w.stake_note(w.bob, r2, DOWN);
    let mut p = w.prep(bn, turbo::ACTION_TURBO_CLAIM, DOWN, w.env.notes[bn].amount, 0, r2);
    p.args.side = UP;
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    assert!(!w.env.notes[bn].spent);
}

#[test]
fn v1_round_must_be_owned_by_the_venue() {
    let mut w = world();
    let r = w.open();
    ok(w.bet(w.alice, r, UP, USDC));
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&r).unwrap().data;
    w.env.put(fake, data, SYSTEM);
    let n = w.usdc_note(w.alice);
    assert_veiled_err(w.env.submit(&w.prep(n, turbo::ACTION_TURBO_BET, UP, USDC, 0, fake)), VeiledError::BadVenueAccount);
    let sn = w.stake_note(w.alice, r, UP);
    let stake = w.env.notes[sn].amount;
    assert_veiled_err(w.env.submit(&w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, stake, 0, fake)), VeiledError::BadVenueAccount);
    // A venue-owned copy at another address: the venue's PDA check refuses it.
    let data = w.env.svm.get_account(&r).unwrap().data;
    w.env.put(fake, data, VENUE);
    assert_code(w.env.submit(&w.prep(n, turbo::ACTION_TURBO_BET, UP, USDC, 0, fake)), code(VenueError::TurboRoundMismatch));
    w.check();
}

#[test]
fn v2_swapping_the_round_fails_the_proof() {
    let mut w = world();
    let r1 = w.open();
    ok(set_feed(&mut w.env, "SOL1M", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 60, 60)));
    let t = round_of(&w.env, r1).open_ts;
    let k = w.keeper.insecure_clone();
    ok(open_round(&mut w.env, &k, "SOL1M", t, SOL_PRICE_ACCOUNT));
    let r2 = round_pda("SOL1M", t);
    w.rounds.push(r2);
    // A bet proven for r1 sent with r2.
    let n = w.usdc_note(w.alice);
    let mut p = w.prep(n, turbo::ACTION_TURBO_BET, UP, USDC, 0, r1);
    p.venue_market = Some(r2);
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    // A stake note of r2 claimed against r1 (both resolved UP): its class names r2's asset id.
    ok(w.bet(w.alice, r2, UP, USDC));
    ok(w.bet(w.alice, r1, UP, USDC));
    w.settle(r2, 1);
    w.settle(r1, 1);
    let sn = w.stake_note(w.alice, r2, UP);
    let stake = w.env.notes[sn].amount;
    let mut p = w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, stake, 0, r2);
    p.venue_market = Some(r1);
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    ok(w.claim(sn, r2, UP, stake));
}

#[test]
fn v4_a_claim_paid_elsewhere_mints_nothing() {
    let mut w = world();
    let r = w.open();
    ok(w.bet(w.alice, r, UP, 2 * USDC));
    ok(w.bet(w.bob, r, DOWN, 2 * USDC));
    w.settle(r, 1);
    let sn = w.stake_note(w.alice, r, UP);
    let stake = w.env.notes[sn].amount;
    // The venue's caller_usdc is Treasury USDC, not the pool: the venue refuses to pay an account that is not the
    // caller's (or, were it paid, `veiled` would see the pool unchanged). Either way nothing is spent or minted.
    let mut p = w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, stake, 0, r);
    p.caller_usdc_is_treasury = true;
    let (pool0, treasury0, vault0, notes0) = (w.env.balance(&POOL_USDC_ADDRESS), w.env.balance(&TREASURY_ADDRESS), w.env.vault(), w.env.notes.len());
    assert_failed(w.env.submit(&p));
    assert_eq!((w.env.balance(&POOL_USDC_ADDRESS), w.env.balance(&TREASURY_ADDRESS), w.env.vault(), w.env.notes.len()), (pool0, treasury0, vault0, notes0));
    assert_eq!(round_of(&w.env, r).claimed_up, 0);
    ok(w.claim(sn, r, UP, stake));
}

#[test]
fn v4_a_bet_paid_from_elsewhere_books_nothing() {
    let mut w = world();
    let r = w.open();
    // The bet's USDC must leave Pool USDC (and nothing else) for the vault: with Treasury USDC standing in for the
    // pool account, the transaction fails and no stake is booked.
    let n = w.usdc_note(w.alice);
    let mut p = w.prep(n, turbo::ACTION_TURBO_BET, UP, 3 * USDC, 0, r);
    p.caller_usdc_is_treasury = true;
    let (pool0, treasury0, vault0, notes0) = (w.env.balance(&POOL_USDC_ADDRESS), w.env.balance(&TREASURY_ADDRESS), w.env.vault(), w.env.notes.len());
    assert_failed(w.env.submit(&p));
    assert_eq!((w.env.balance(&POOL_USDC_ADDRESS), w.env.balance(&TREASURY_ADDRESS), w.env.vault(), w.env.notes.len()), (pool0, treasury0, vault0, notes0));
    let rd = round_of(&w.env, r);
    assert_eq!((rd.pool_up, rd.fee_pot), (0, 0));
    assert!(!w.env.notes[n].spent);
    w.check();
}

#[test]
fn pause_blocks_bets_never_claims() {
    let mut w = world();
    let r = w.open();
    ok(w.bet(w.alice, r, UP, 2 * USDC));
    ok(w.bet(w.bob, r, DOWN, 2 * USDC));
    let g = w.env.guardian.insecure_clone();
    let pause = |paused: bool| Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetPaused { paused, actions: venue::PAUSE_TURBO }.data(),
    };
    ok(w.env.send(&[pause(true)], &[&g]));
    assert_code(w.bet(w.alice, r, UP, USDC), code(VenueError::Paused));
    w.settle(r, -1);
    let bn = w.stake_note(w.bob, r, DOWN);
    let stake = w.env.notes[bn].amount;
    ok(w.claim(bn, r, DOWN, stake));
    ok(w.env.send(&[pause(false)], &[&g]));
}

#[test]
fn turbo_actions_fit_one_packet_with_alts() {
    let mut w = world();
    let r = w.open();
    let global = global_alt_addresses(&w.env);
    let tables = vec![w.env.create_alt(&global), w.env.create_alt(&[VENUE, VENUE_CONFIG, VENUE_VAULT, r])];
    let send = |w: &mut World, p: &Prepared| -> Sent {
        let ixs = w.env.transact_ixs(p);
        let relayer = w.env.relayer.insecure_clone();
        let s = ok(w.env.send_v0(&ixs, &[&relayer], &tables));
        w.env.book(p, &s);
        s
    };
    let mut rows = vec![];
    let n = w.usdc_note(w.alice);
    let p = w.prep(n, turbo::ACTION_TURBO_BET, UP, 25 * USDC, 0, r);
    let s = send(&mut w, &p);
    rows.push(("TURBO_BET", s.cu[0], s.size));
    ok(w.bet(w.bob, r, DOWN, 7 * USDC));
    w.settle(r, 9);
    let sn = w.stake_note(w.alice, r, UP);
    let stake = w.env.notes[sn].amount;
    let p = w.prep(sn, turbo::ACTION_TURBO_CLAIM, UP, stake, 0, r);
    let s = send(&mut w, &p);
    rows.push(("TURBO_CLAIM", s.cu[0], s.size));
    println!("| turbo action | CU (veiled, incl. CPIs) | v0 + 2 ALT size (B) |");
    for (a, cu, size) in &rows {
        println!("| {a} | {cu} | {size} |");
        assert!(*size <= PACKET, "{a}: {size} B > {PACKET}");
        assert!(*cu <= CU_LIMIT as u64, "{a}: {cu} CU > relayer limit {CU_LIMIT}");
    }
    w.check();
}
