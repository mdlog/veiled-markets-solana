//! Launches through `veiled` (the minimal cut's alias, LAUNCH-DESIGN §4), with the venue's caller authority set to
//! `veiled`'s Authority PDA as on devnet: TURBO_BET against a Launch is a pledge that mints the launch note
//! `(4, market_id, side)` of the amount the venue booked; TURBO_CLAIM against the Launch withdraws it, and against the
//! graduated Market exits it, both minting USDC. `veiled` is unchanged: it derives both classes from the action and the
//! id at byte 8 of the venue account, which a Launch and its Market share. The pool's invariants, the venue's books
//! (`vault = Σ market books + Σ round holdings + Σ pledged of launches not graduated`) and the launch notes' backing hold after every step.
mod parlay_common;
mod turbo_common;

use parlay_common::*;
use venue::launch::events::LaunchExited;
use venue::launch::{Launch, LAUNCH_GRADUATED};
use venue::LaunchParams;

const DAY: i64 = 86_400;

fn launch_pda(id: u64) -> Pubkey {
    venue::launch::launch_address(id).0
}

fn launch_of(env: &Env, id: u64) -> Launch {
    let a = env.svm.get_account(&launch_pda(id)).expect("launch");
    Launch::try_deserialize(&mut a.data.as_slice()).unwrap()
}

struct World {
    env: Env,
    alice: usize,
    bob: usize,
    markets: Vec<u64>,
    launches: Vec<u64>,
    rounds: Vec<Pubkey>,
}

fn world() -> World {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let bob = env.new_wallet(10_000 * USDC);
    env.deposit(bob, 1_000 * USDC).unwrap();
    World { env, alice, bob, markets: vec![], launches: vec![], rounds: vec![] }
}

impl World {
    #[track_caller]
    fn check(&self) {
        let mut sum = 0u128;
        for &id in &self.markets {
            let m = self.env.venue_market(id);
            sum += m.market_credits as u128 + m.protocol_fees as u128 + m.bond_pool as u128 + m.resolver_reward as u128;
        }
        for &id in &self.launches {
            let l = launch_of(&self.env, id);
            if l.status == LAUNCH_GRADUATED {
                continue;
            }
            sum += l.pledged[0] as u128 + l.pledged[1] as u128;
            // Every unspent launch note of a funding (or cancelled) launch is backed by its side's pledges.
            for (k, side) in [YES, NO].into_iter().enumerate() {
                let notes: u64 = self
                    .env
                    .notes
                    .iter()
                    .filter(|n| !n.spent && n.kind == KIND_TURBO && n.asset == id && n.sub == side as u64)
                    .map(|n| n.amount)
                    .sum();
                assert!(notes <= l.pledged[k], "launch {id} side {side}: notes {notes} > pledged {}", l.pledged[k]);
            }
        }
        for key in &self.rounds {
            sum += turbo_common::held(&turbo_common::round(&self.env, *key)) as u128;
        }
        assert_eq!(sum, self.env.vault() as u128, "Σ market books + Σ rounds + Σ pledged of launches not graduated != vault");
        self.env.check_invariants();
    }

    fn usdc_note(&self, wallet: usize) -> usize {
        self.env
            .unspent(wallet, (KIND_BALANCE, USDC_ASSET, 0))
            .into_iter()
            .max_by_key(|&i| self.env.notes[i].amount)
            .expect("an unspent USDC note")
    }

    fn launch_note(&self, wallet: usize, id: u64, side: u8) -> usize {
        *self.env.unspent(wallet, (KIND_TURBO, id, side as u64)).last().expect("a launch note")
    }

    /// A venue action on `account` (the Launch or its Market) from note `n`, every venue account correct.
    fn prep(&self, n: usize, action: u8, side: u8, amount: u64, account: Pubkey) -> Prepared {
        self.env.prepare_venue(n, action, side, amount, 0, account, Some(account), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT))
    }

    /// `propose_launch` paid by the relayer: funding for a day, trading a week after it.
    fn propose(&mut self, label: &str) -> u64 {
        let funding_deadline = self.env.now() + DAY;
        let close_ts = funding_deadline + 7 * DAY;
        let p = LaunchParams { metadata_hash: meta(label), close_ts, resolution_deadline: close_ts + DAY, funding_deadline, threshold: 100 * USDC };
        let id = venue_id(&p.metadata_hash);
        let relayer = self.env.relayer.insecure_clone();
        let ix = admin_ix(
            venue::accounts::ProposeLaunch { payer: relayer.pubkey(), config: VENUE_CONFIG, launch: launch_pda(id), market: venue_market_pda(id), system_program: SYSTEM },
            venue::instruction::ProposeLaunch { params: p },
        );
        ok(self.env.send(&[ix], &[&relayer]));
        self.launches.push(id);
        self.check();
        id
    }

    fn graduate(&mut self, id: u64) {
        let (anyone, _) = self.env.venue_caller(0);
        let ix = admin_ix(
            venue::accounts::GraduateLaunch { payer: anyone.pubkey(), config: VENUE_CONFIG, launch: launch_pda(id), market: venue_market_pda(id), system_program: SYSTEM },
            venue::instruction::GraduateLaunch {},
        );
        ok(self.env.send(&[ix], &[&anyone]));
        self.markets.push(id);
        self.check();
    }

    /// A pledge of `out_amount` (the relayer fee included) from the wallet's largest USDC note.
    fn pledge(&mut self, wallet: usize, id: u64, side: u8, out_amount: u64) -> Res {
        let n = self.usdc_note(wallet);
        let p = self.prep(n, ACTION_TURBO_BET, side, out_amount, launch_pda(id));
        let r = self.env.submit(&p);
        self.check();
        r
    }

    /// TURBO_CLAIM of `amount` units of launch note `n` against `account`.
    fn claim(&mut self, n: usize, account: Pubkey, side: u8, amount: u64) -> Res {
        let p = self.prep(n, ACTION_TURBO_CLAIM, side, amount, account);
        let r = self.env.submit(&p);
        self.check();
        r
    }
}

#[test]
fn pledge_withdraw_graduate_and_exit_through_veiled() {
    let mut w = world();
    let id = w.propose("launch-through-veiled");
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    // A pledge mints `(4, market_id, side)` of what the venue booked: the amount less the relayer fee, no venue fee.
    let s = ok(w.pledge(w.alice, id, YES, 40 * USDC + MIN_FEE));
    let note = w.env.notes.last().unwrap().clone();
    assert_eq!((note.kind, note.asset, note.sub, note.amount), (KIND_TURBO, id, YES as u64, 40 * USDC));
    println!("LAUNCH_PLEDGE (TURBO_BET) through veiled: {} CU, {} B legacy", s.cu[0], s.size);
    ok(w.pledge(w.bob, id, NO, 70 * USDC + MIN_FEE));
    ok(w.pledge(w.alice, id, YES, 10 * USDC + MIN_FEE));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, 3 * MIN_FEE);
    assert_eq!(launch_of(&w.env, id).pledged, [50 * USDC, 70 * USDC]);
    // A withdrawal burns launch units for as many micro-USDC (less the relayer fee); the change note keeps the rest.
    let bn = w.launch_note(w.bob, id, NO);
    let s = ok(w.claim(bn, launch_pda(id), NO, 10 * USDC));
    let out = w.env.notes.last().unwrap().clone();
    assert_eq!((out.kind, out.asset, out.amount), (KIND_BALANCE, USDC_ASSET, 10 * USDC - MIN_FEE));
    println!("LAUNCH_WITHDRAW (TURBO_CLAIM) through veiled: {} CU, {} B legacy", s.cu[0], s.size);
    let bn = w.launch_note(w.bob, id, NO);
    assert_eq!(w.env.notes[bn].amount, 60 * USDC);
    assert_eq!(launch_of(&w.env, id).pledged, [50 * USDC, 60 * USDC]);

    w.graduate(id);
    // Graduated: no withdrawal, and no exit before the market is final; the note stays unspent.
    assert_code(w.claim(bn, launch_pda(id), NO, 60 * USDC), venue_code_of(VenueError::LaunchAlreadyGraduated));
    assert_code(w.claim(bn, venue_market_pda(id), NO, 60 * USDC), venue_code_of(VenueError::NotFinal));
    assert!(!w.env.notes[bn].spent);
    resolve(&mut w.env, id, YES);
    // The side is bound by the proof: Bob's No note sent as Yes fails it.
    let mut p = w.prep(bn, ACTION_TURBO_CLAIM, NO, 60 * USDC, venue_market_pda(id));
    p.args.side = YES;
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    // Exits mint USDC: the payout less the relayer fee.
    let mut paid = 0;
    for (wallet, side) in [(w.alice, YES), (w.bob, NO), (w.alice, YES)] {
        let n = w.launch_note(wallet, id, side);
        let units = w.env.notes[n].amount;
        let s = ok(w.claim(n, venue_market_pda(id), side, units));
        let ev = decode_events::<LaunchExited>(&s.meta.logs);
        assert_eq!(ev.len(), 1);
        let payout = ev[0].shares_paid + ev[0].lp_paid;
        if side == NO {
            assert_eq!(ev[0].shares_paid, 0, "Yes won: a No note's exit is its LP slice");
        }
        let out = w.env.notes.last().unwrap().clone();
        assert_eq!((out.kind, out.asset, out.amount), (KIND_BALANCE, USDC_ASSET, payout - MIN_FEE));
        println!("LAUNCH_EXIT (TURBO_CLAIM on the Market) through veiled: {} CU, {} B legacy", s.cu[0], s.size);
        paid += payout;
    }
    // Every pledge less the launch fee came back, but for the floors' dust.
    let m = w.env.venue_market(id);
    let net = 110 * USDC - m.protocol_fees;
    assert!(net - paid <= 3 && m.market_credits == net - paid, "paid {paid} of {net}");
}

#[test]
fn a_launch_note_never_claims_against_a_turbo_round_or_the_reverse() {
    use turbo_common::{feed_params, open_round, round, round_pda, set_feed, sol_feed, sol_now, SOL_PRICE, SOL_PRICE_ACCOUNT};
    let mut w = world();
    let id = w.propose("launch-vs-round");
    ok(w.pledge(w.alice, id, YES, 5 * USDC + MIN_FEE));
    ok(set_feed(&mut w.env, "SOL", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 300, 60)));
    let keeper = Keypair::new();
    w.env.svm.airdrop(&keeper.pubkey(), 10_000_000_000).unwrap();
    let t = turbo_common::aligned(w.env.now(), 300) + 300;
    sol_now(&mut w.env, t, SOL_PRICE, 3);
    ok(open_round(&mut w.env, &keeper, "SOL", t, SOL_PRICE_ACCOUNT));
    let r = round_pda("SOL", t);
    w.rounds.push(r);
    // The launch note proven against the Launch, sent with the round: `veiled` derives the round's asset id, so the
    // spent class is not the note's and the proof fails (an asset mismatch, design §6).
    let ln = w.launch_note(w.alice, id, YES);
    let mut p = w.prep(ln, ACTION_TURBO_CLAIM, YES, 5 * USDC, launch_pda(id));
    p.venue_market = Some(r);
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    // A round's stake note against the Launch: the same.
    let n = w.usdc_note(w.bob);
    ok(w.env.submit(&w.prep(n, ACTION_TURBO_BET, YES, 2 * USDC, r)));
    let asset = round(&w.env, r).asset_id;
    let sn = *w.env.unspent(w.bob, (KIND_TURBO, asset, YES as u64)).last().unwrap();
    let stake = w.env.notes[sn].amount;
    let mut p = w.prep(sn, ACTION_TURBO_CLAIM, YES, stake, r);
    p.venue_market = Some(launch_pda(id));
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    assert!(!w.env.notes[ln].spent && !w.env.notes[sn].spent);
    // Each against its own account works.
    ok(w.claim(ln, launch_pda(id), YES, 5 * USDC));
}

#[test]
fn v1_v4_and_sides_hold_for_launches() {
    let mut w = world();
    let id = w.propose("launch-v1-v4");
    // Sides 1 and 2 only (`veiled` refuses others before the venue does).
    for side in [0u8, 3] {
        assert_veiled_err(w.pledge(w.alice, id, side, 2 * USDC), VeiledError::BadSide);
    }
    // V1: the venue account must be owned by the venue.
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&launch_pda(id)).unwrap().data;
    w.env.put(fake, data, SYSTEM);
    let n = w.usdc_note(w.alice);
    assert_veiled_err(w.env.submit(&w.prep(n, ACTION_TURBO_BET, YES, 2 * USDC, fake)), VeiledError::BadVenueAccount);
    // A venue-owned copy elsewhere: the venue's PDA check refuses it.
    let data = w.env.svm.get_account(&launch_pda(id)).unwrap().data;
    w.env.put(fake, data, VENUE);
    assert_code(w.env.submit(&w.prep(n, ACTION_TURBO_BET, YES, 2 * USDC, fake)), venue_code_of(VenueError::LaunchMismatch));
    // V4: a pledge paid from elsewhere books nothing; a withdrawal paid elsewhere mints nothing.
    let mut p = w.prep(n, ACTION_TURBO_BET, YES, 3 * USDC, launch_pda(id));
    p.caller_usdc_is_treasury = true;
    let before = (w.env.balance(&POOL_USDC_ADDRESS), w.env.vault(), w.env.notes.len());
    assert_failed(w.env.submit(&p));
    assert_eq!((w.env.balance(&POOL_USDC_ADDRESS), w.env.vault(), w.env.notes.len()), before);
    assert_eq!(launch_of(&w.env, id).pledged, [0, 0]);
    ok(w.pledge(w.alice, id, YES, 3 * USDC));
    let ln = w.launch_note(w.alice, id, YES);
    let units = w.env.notes[ln].amount;
    let mut p = w.prep(ln, ACTION_TURBO_CLAIM, YES, units, launch_pda(id));
    p.caller_usdc_is_treasury = true;
    let before = (w.env.balance(&POOL_USDC_ADDRESS), w.env.vault(), w.env.notes.len());
    assert_failed(w.env.submit(&p));
    assert_eq!((w.env.balance(&POOL_USDC_ADDRESS), w.env.vault(), w.env.notes.len()), before);
    assert!(!w.env.notes[ln].spent);
    ok(w.claim(ln, launch_pda(id), YES, units));
    w.check();
}
