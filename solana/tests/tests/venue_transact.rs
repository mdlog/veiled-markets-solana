//! Through `veiled`: the venue actions of `transact` (actions 5-11) and the invariants V1-V7 of NEAR-PORT §2.2.
//! Proofs come from the prover against the live tree (`prepare_venue`), so every test is self-contained. The
//! venue's caller authority is `veiled`'s Authority PDA, as on devnet, so the only way in is through the CPI.
use base64::Engine as _;
use anchor_lang::{AccountSerialize, Space};
use veiled_tests::*;
use venue::PAUSE_ALL;

struct World {
    env: Env,
    alice: usize,
    /// A wallet of its own for the market creation of a test, so the notes other steps spend stay untouched.
    creator: usize,
}

/// `veiled` initialized plus a venue initialized with `veiled`'s Authority PDA as its caller authority, and one
/// wallet funded with a private USDC balance.
fn world() -> World {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let creator = env.new_wallet(10_000 * USDC);
    env.deposit(creator, 10_000 * USDC).unwrap();
    World { env, alice, creator }
}

fn market_hash(label: &str) -> [u8; 32] {
    let mut h = [0u8; 32];
    h.copy_from_slice(&Sha256::digest(label.as_bytes()));
    h
}

impl World {
    /// MKT_CREATE for `label`'s market: `liquidity` USDC from Alice, a kind-3 LP note back. Returns the id.
    fn create_market(&mut self, label: &str, n: u8, liquidity: u64) -> u64 {
        let hash = market_hash(label);
        let id = venue_id(&hash);
        let m = venue_market_pda(id);
        let note = self.largest_usdc(self.creator);
        let p = self.env.prepare_venue_create(
            note,
            n,
            liquidity,
            hash,
            m,
            Some(m),
            Some(VENUE),
            Some(VENUE_CONFIG),
            Some(VENUE_VAULT),
        );
        // Send first, read the market, then book (`submit` books and would assert on a missing market).
        let ixs = self.env.transact_ixs(&p);
        let r = self.env.relayer.insecure_clone();
        let sent = ok(self.env.send(&ixs, &[&r]));
        let mk = self.env.venue_market(id);
        // The pool's relayer fee (MIN_FEE) goes to Treasury, never to the market: it holds the rest, less the
        // LP rounding of the add (`lp * pool / total_lp` floors: the market's LP sum was 100,000 above its
        // credits, so the new LP units price the add a little below its USDC).
        assert_eq!(mk.n, n);
        // The first market's LP units were 100,000 higher than its credits, so its add floors by 200,000.
        let tolerance = 1_000 + if self.env.venue_market(id).trades == 0 { 200_000 } else { 0 };
        assert!(
            mk.market_credits <= liquidity - MIN_FEE && mk.market_credits + tolerance >= liquidity - MIN_FEE,
            "credits {}",
            mk.market_credits
        );
        self.env.book(&p, &sent);
        assert_eq!(self.env.notes.last().unwrap().kind, KIND_VENUE_LP);
        id
    }

    /// Prepares an MKT_CREATE with explicit proven times (F2).
    fn prep_create(&self, hash: [u8; 32], n: u8, liquidity: u64, close_ts: i64, deadline: i64) -> Prepared {
        let id = venue_id(&hash);
        let m = venue_market_pda(id);
        let note = self.largest_usdc(self.creator);
        self.env.prepare_venue_create_at(note, n, liquidity, hash, close_ts, deadline, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT))
    }

    /// Prepares a venue action on market `id` from note `n` (all venue accounts correct).
    fn prep(&self, n: usize, action: u8, side: u8, amount: u64, min_output: u64, id: u64) -> Prepared {
        let m = venue_market_pda(id);
        self.env.prepare_venue(n, action, side, amount, min_output, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT))
    }

    fn usdc_note(&self) -> usize {
        self.largest_usdc(self.alice)
    }

    /// The wallet's largest unspent USDC note (the last one may be a small payout from an earlier step).
    fn largest_usdc(&self, wallet: usize) -> usize {
        self.env
            .unspent(wallet, (KIND_BALANCE, USDC_ASSET, 0))
            .into_iter()
            .max_by_key(|&i| self.env.notes[i].amount)
            .expect("an unspent USDC note")
    }

    fn close_and_resolve(&mut self, id: u64, winner: u8) {
        let close_ts = self.env.venue_market(id).close_ts;
        self.env.set_time(close_ts);
        let admin = self.env.admin.insecure_clone();
        let m = venue_market_pda(id);
        let close_ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::CloseMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: m }.to_account_metas(None),
            data: venue::instruction::CloseMarket {}.data(),
        };
        let resolve_ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::ResolveAdmin { admin: admin.pubkey(), config: VENUE_CONFIG, market: m }.to_account_metas(None),
            data: venue::instruction::ResolveAdmin { winner }.data(),
        };
        ok(self.env.send(&[close_ix, resolve_ix], &[&admin]));
    }
}

#[test]
fn venue_create_binds_the_market_id() {
    let mut w = world();
    let id = w.create_market("create", 3, 60 * USDC);
    let hash = market_hash("create");
    assert_eq!(id, venue_id(&hash));
    let mk = w.env.venue_market(id);
    assert_eq!(mk.metadata_hash, hash);
    // The market's liquidity is what reached the vault (the pool's fee did not), split over the outcomes, and
    // floored: the LP units of the add are `amount * total_lp / Σ reserves`, which rounds down twice here.
    let got: u64 = mk.reserves[..3].iter().sum();
    // The last outcome takes the rounding remainder, so its reserve absorbs the floor.
    assert!(got <= mk.market_credits && got + 3 >= mk.market_credits, "reserves {got} vs credits {}", mk.market_credits);
    assert!(mk.reserves[0] == mk.reserves[1] && mk.reserves[1] == mk.reserves[2] && mk.reserves[3] == 0);
    assert!(mk.market_credits <= 60 * USDC - MIN_FEE && mk.market_credits + 200_000 >= 60 * USDC - MIN_FEE);
    // The creator's LP is a founder note (sub 1): the market counts its units as `founder_lp`.
    let lp = w.env.notes.last().unwrap();
    assert_eq!((lp.kind, lp.asset, lp.sub), (KIND_VENUE_LP, id, LP_FOUNDER as u64));
    assert_eq!((mk.founder_lp, mk.total_lp), (lp.amount, lp.amount));
    // The LP units are `liquidity * total_lp / Σ reserves` of the new market, and its total_lp starts at the
    // liquidity asked for while its reserves hold the liquidity received: the units floor below the USDC by that
    // ratio (here 100,000 / 60,000,000 of 60,000,000 ≈ 100,000, twice over).
    assert!(lp.amount <= mk.market_credits && lp.amount + 1_000 >= mk.market_credits, "lp {} credits {}", lp.amount, mk.market_credits);
    // The vault holds the market's credits (the pool's fee went to Treasury).
    let vault = w.env.balance(&VENUE_VAULT);
    assert_eq!(vault, mk.market_credits);
    w.env.check_invariants();
}

/// The creation fee through `veiled`: the pool sends the create's amount (less its relayer fee) to the vault; the
/// venue books the creation fee into the new market's fee pot and mints the LP note on the rest, so the note, the
/// reserves and the market's credits are the liquidity alone.
#[test]
fn the_creation_fee_comes_out_of_a_private_create() {
    let mut w = world();
    let admin = w.env.admin.insecure_clone();
    ok(w.env.venue_set_creation_fee(&admin, 5 * USDC));
    let hash = market_hash("fee-create");
    let id = venue_id(&hash);
    let m = venue_market_pda(id);
    let note = w.largest_usdc(w.creator);
    let p = w.env.prepare_venue_create(note, 2, 60 * USDC, hash, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let vault0 = w.env.vault();
    let ixs = w.env.transact_ixs(&p);
    let r = w.env.relayer.insecure_clone();
    let sent = ok(w.env.send(&ixs, &[&r]));
    let into_vault = w.env.vault() - vault0;
    let mk = w.env.venue_market(id);
    assert_eq!(mk.protocol_fees, 5 * USDC);
    assert_eq!(mk.market_credits, into_vault - 5 * USDC);
    assert_eq!((mk.total_lp, mk.reserves[0] + mk.reserves[1]), (mk.market_credits, mk.market_credits));
    w.env.book(&p, &sent);
    let lp = w.env.notes.last().unwrap();
    assert_eq!((lp.kind, lp.asset, lp.amount), (KIND_VENUE_LP, id, mk.market_credits));
    w.env.check_venue_solvent(&[id]);
    w.env.check_invariants();
}

#[test]
fn venue_buy_then_sell() {
    let mut w = world();
    let id = w.create_market("buy-sell", 2, 100 * USDC);
    let n = w.usdc_note();
    let shares0 = w.env.venue_market(id).outcome_shares[0];
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let mk = w.env.venue_market(id);
    assert!(mk.outcome_shares[0] > shares0);
    // The minted note is a kind-6 note of the market id, and its amount is the venue's own result.
    let minted = w.env.notes.last().unwrap();
    assert_eq!((minted.kind, minted.asset, minted.sub), (KIND_VENUE_SHARES, id, 1));
    assert_eq!(minted.amount, mk.outcome_shares[0] - shares0);

    // SELL half of them back: a kind-1 USDC note mints exactly the measured pool increase minus the fee.
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let half = w.env.notes[sh].amount / 2;
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_SELL, 1, half, 0, id)));
    let got = w.env.notes.last().unwrap().amount;
    assert_eq!(w.env.notes.last().unwrap().kind, KIND_BALANCE);
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS), pool0 + got, "the minted note is exactly the pool's increase");
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, MIN_FEE);
    w.env.check_invariants();
}

#[test]
fn venue_lp_add_and_withdraw() {
    let mut w = world();
    let id = w.create_market("lp", 2, 100 * USDC);
    // LP_ADD: USDC in, a kind-3 LP note out.
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_LP_ADD, 0, 20 * USDC, 0, id)));
    let lp = w.env.notes.last().unwrap();
    assert_eq!((lp.kind, lp.asset, lp.sub), (KIND_VENUE_LP, id, 0));
    assert!(lp.amount > 0);
    // LP_WITHDRAW of one unit after resolution.
    w.close_and_resolve(id, 1);
    let lp_note = *w.env.unspent(w.alice, (KIND_VENUE_LP, id, 0)).last().unwrap();
    let amt = w.env.notes[lp_note].amount / 2;
    ok(w.env.submit(&w.prep(lp_note, ACTION_LP_WITHDRAW, 0, amt, 0, id)));
    assert_eq!(w.env.notes.last().unwrap().kind, KIND_BALANCE);
    w.env.check_invariants();
}

/// What the venue pays for `lp` units of class `side` on `m` (the founder-tranche rule): every unit gets
/// `lp × (pool − unpaid) / total_lp`; a founder unit also `unpaid × lp / founder_lp`, `unpaid = creator_fees −
/// creator_paid` (0 when `founder_lp` is 0). Returns (regular, extra).
fn lp_payout(m: &VenueMarket, side: u8, lp: u64) -> (u64, u64) {
    let pool = if m.is_resolved() { m.lp_pool_resolved().unwrap() } else { m.lp_pool_cancelled() };
    let unpaid = if m.founder_lp > 0 { (m.creator_fees - m.creator_paid) as u128 } else { 0 };
    let regular = (lp as u128 * (pool - unpaid) / m.total_lp as u128) as u64;
    let extra = if side == LP_FOUNDER { (unpaid * lp as u128 / m.founder_lp as u128) as u64 } else { 0 };
    (regular, extra)
}

impl World {
    /// LP_WITHDRAW of `lp` units from LP note `n` with `side` = its class; checks the minted USDC note against
    /// `lp_payout` (less the relayer fee) and returns the founder extra.
    fn lp_withdraw_checked(&mut self, n: usize, side: u8, lp: u64, id: u64) -> u64 {
        let m = self.env.venue_market(id);
        let (regular, extra) = lp_payout(&m, side, lp);
        let p = self.prep(n, ACTION_LP_WITHDRAW, side, lp, 0, id);
        ok(self.env.submit(&p));
        let got = self.env.notes.last().unwrap();
        assert_eq!((got.kind, got.amount + p.args.fee), (KIND_BALANCE, regular + extra), "side {side}, {lp} units");
        let after = self.env.venue_market(id);
        let founder_out = if side == LP_FOUNDER { lp } else { 0 };
        assert_eq!((after.total_lp, after.founder_lp), (m.total_lp - lp, m.founder_lp - founder_out));
        assert_eq!(after.creator_paid, m.creator_paid + extra);
        self.env.check_invariants();
        extra
    }
}

/// The founder tranche through `veiled`: MKT_CREATE mints the creator's LP as a founder note (sub 1) and LP_ADD a
/// regular one (sub 0); LP_WITHDRAW spends the class its side names. After resolution the founder note takes its
/// regular share plus the whole creator fee, in parts that split it pro rata; the late LP gets none of it.
#[test]
fn founder_lp_note_takes_the_creator_fee_through_veiled() {
    let mut w = world();
    let id = w.create_market("founder", 2, 100 * USDC);
    let f = *w.env.unspent(w.creator, (KIND_VENUE_LP, id, LP_FOUNDER as u64)).last().unwrap();
    let founder = w.env.notes[f].amount;
    assert_eq!(w.env.venue_market(id).founder_lp, founder);
    // Alice adds liquidity (a regular note) and trades: buys on both sides and a sell accrue the creator fee.
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_LP_ADD, 0, 50 * USDC, 0, id)));
    let a = w.env.notes.len() - 1;
    assert_eq!((w.env.notes[a].kind, w.env.notes[a].asset, w.env.notes[a].sub), (KIND_VENUE_LP, id, LP_REGULAR as u64));
    assert_eq!(w.env.venue_market(id).founder_lp, founder, "LP_ADD mints regular units only");
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 20 * USDC, 0, id)));
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 2, 12 * USDC, 0, id)));
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let k = w.env.notes[sh].amount / 2;
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_SELL, 1, k, 0, id)));
    // The losing side is sold whole, so once every LP unit is out the market still backs every share note held.
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 2)).last().unwrap();
    let k = w.env.notes[sh].amount;
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_SELL, 2, k, 0, id)));
    w.close_and_resolve(id, 1);
    let fee = w.env.venue_market(id).creator_fees;
    assert!(fee > 0);
    // Alice's whole LP note (side 0): her share of the pool less the unpaid fee.
    let alice_lp = w.env.notes[a].amount;
    let before = w.env.venue_market(id);
    assert_eq!(w.lp_withdraw_checked(a, LP_REGULAR, alice_lp, id), 0);
    let paid = w.env.notes.last().unwrap().amount + MIN_FEE;
    let pool = before.lp_pool_resolved().unwrap();
    assert!((paid as u128) < alice_lp as u128 * pool / before.total_lp as u128, "the late LP gets no creator fee");
    // The founder note in two parts (the first leaves a founder change note): the fee splits pro rata and sums.
    let e1 = w.lp_withdraw_checked(f, LP_FOUNDER, founder / 3, id);
    let change = *w.env.unspent(w.creator, (KIND_VENUE_LP, id, LP_FOUNDER as u64)).last().unwrap();
    assert_eq!(w.env.notes[change].amount, founder - founder / 3);
    let e2 = w.lp_withdraw_checked(change, LP_FOUNDER, founder - founder / 3, id);
    assert_eq!(e1 + e2, fee, "the founder took the whole creator fee");
    let m = w.env.venue_market(id);
    assert_eq!((m.total_lp, m.founder_lp, m.creator_paid), (0, 0, fee));
}

/// LP_WITHDRAW's side is the spent note's LP class, bound by the proof: side 2 is refused before the proof, and a
/// founder note cannot be spent as a regular one, nor the other way round.
#[test]
fn lp_withdraw_side_is_the_proven_lp_class() {
    let mut w = world();
    let id = w.create_market("lp-class", 2, 100 * USDC);
    let f = *w.env.unspent(w.creator, (KIND_VENUE_LP, id, LP_FOUNDER as u64)).last().unwrap();
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_LP_ADD, 0, 30 * USDC, 0, id)));
    let a = w.env.notes.len() - 1;
    w.close_and_resolve(id, 2);
    let class_f = (KIND_VENUE_LP, id, LP_FOUNDER as u64);
    let class_a = (KIND_VENUE_LP, id, LP_REGULAR as u64);
    let p = w.env.prepare_venue_with_class(f, ACTION_LP_WITHDRAW, 2, 1_000, id, class_f);
    assert_veiled_err(w.env.try_submit(&p), VeiledError::BadSide);
    // Each note proven with its real class but the other side: the program's class differs, the proof fails.
    let p = w.env.prepare_venue_with_class(f, ACTION_LP_WITHDRAW, LP_REGULAR, 1_000, id, class_f);
    assert_veiled_err(w.env.try_submit(&p), VeiledError::InvalidProof);
    let p = w.env.prepare_venue_with_class(a, ACTION_LP_WITHDRAW, LP_FOUNDER, 1_000, id, class_a);
    assert_veiled_err(w.env.try_submit(&p), VeiledError::InvalidProof);
    // Both classes withdraw with their own side.
    let (fa, aa) = (w.env.notes[f].amount, w.env.notes[a].amount);
    w.lp_withdraw_checked(a, LP_REGULAR, aa, id);
    w.lp_withdraw_checked(f, LP_FOUNDER, fa, id);
    assert_eq!(w.env.venue_market(id).total_lp, 0);
}

/// A market created before the founder tranche (`founder_lp` reads 0): no unit is a founder unit, so the venue
/// refuses side 1, and a regular note withdraws its share of the whole pool, creator fee included, as before.
#[test]
fn an_old_market_has_no_founder_class_through_veiled() {
    let mut w = world();
    let id = w.create_market("old-market", 2, 100 * USDC);
    let f = *w.env.unspent(w.creator, (KIND_VENUE_LP, id, LP_FOUNDER as u64)).last().unwrap();
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_LP_ADD, 0, 40 * USDC, 0, id)));
    let a = w.env.notes.len() - 1;
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 2, 15 * USDC, 0, id)));
    w.env.venue_market_edit(id, |m| m.founder_lp = 0);
    w.close_and_resolve(id, 1);
    let m = w.env.venue_market(id);
    assert!(m.creator_fees > 0);
    let p = w.prep(f, ACTION_LP_WITHDRAW, LP_FOUNDER, 1_000, 0, id);
    assert_code(w.env.try_submit(&p), venue_code_of(VenueError::NothingToWithdraw));
    let aa = w.env.notes[a].amount;
    let pool = m.lp_pool_resolved().unwrap();
    assert_eq!(lp_payout(&m, LP_REGULAR, aa).0 as u128, aa as u128 * pool / m.total_lp as u128);
    assert_eq!(w.lp_withdraw_checked(a, LP_REGULAR, aa, id), 0);
    assert_eq!(w.env.venue_market(id).creator_paid, 0);
}

#[test]
fn venue_redeem() {
    let mut w = world();
    let id = w.create_market("redeem", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    // Not resolved yet: the venue refuses.
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let half = w.env.notes[sh].amount / 2;
    assert_failed(w.env.try_submit(&w.prep(sh, ACTION_MKT_REDEEM, 1, half, 0, id)));
    w.close_and_resolve(id, 1);
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let vault0 = w.env.balance(&VENUE_VAULT);
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_REDEEM, 1, half, 0, id)));
    let got = w.env.notes.last().unwrap().amount;
    let paid = w.env.balance(&VENUE_VAULT);
    let paid = vault0 - paid;
    // The venue paid `paid` to the pool; the pool minted the note as that minus the fee, and sent the fee on.
    assert_eq!(got, paid - MIN_FEE);
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS), pool0 + paid - MIN_FEE);
    // A losing note never redeems: buy outcome 2 and try to redeem it after outcome 1 won. (The prover only proves
    // a note's real class, so the action's side is the note's; the market is resolved, so trading is over and a
    // buy is refused, so the note comes from a second market resolved the other way.)
    // A fresh wallet trades in a second market (the first wallet's USDC is mostly in the venue).
    let bob = w.env.new_wallet(1_000 * USDC);
    w.env.deposit(bob, 300 * USDC).unwrap();
    let id2 = w.create_market("redeem-2", 2, 100 * USDC);
    // Bob buys with a note of his own (picked after every spend above).
    let n = *w.env.unspent(bob, (KIND_BALANCE, USDC_ASSET, 0)).last().unwrap();
    assert_eq!(w.env.notes[n].wallet, bob);
    let buy_bob = w.env.prepare_venue(n, ACTION_MKT_BUY, 1, 5 * USDC, 0, venue_market_pda(id2), Some(venue_market_pda(id2)), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    ok(w.env.submit(&buy_bob));
    w.close_and_resolve(id2, 2);
    let lose = *w.env.unspent(bob, (KIND_VENUE_SHARES, id2, 1)).last().unwrap();
    let amt = w.env.notes[lose].amount;
    let p = w.env.prepare_venue_with_class(lose, ACTION_MKT_REDEEM, 1, amt, id2, (KIND_VENUE_SHARES, id2, 1));
    assert_failed(w.env.try_submit(&p));
    w.env.check_invariants();
}

#[test]
fn venue_refund() {
    let mut w = world();
    let id = w.create_market("refund", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let admin = w.env.admin.insecure_clone();
    let m = venue_market_pda(id);
    let cancel_ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: m }.to_account_metas(None),
        data: venue::instruction::CancelMarket {}.data(),
    };
    ok(w.env.send(&[cancel_ix], &[&admin]));
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let amt = w.env.notes[sh].amount;
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_REFUND, 1, amt, 0, id)));
    assert_eq!(w.env.notes.last().unwrap().kind, KIND_BALANCE);
    w.env.check_invariants();
}

// ------------------------------------------------------------------ F1-F6 regression tests

#[test]
fn f1_devnet_config_account_still_deserializes_byte_for_byte() {
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/data/devnet-config.json")).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let bytes = base64::engine::general_purpose::STANDARD.decode(v["data_base64"].as_str().unwrap()).unwrap();
    assert_eq!(bytes.len(), 463, "the live devnet Config account is exactly 463 bytes");
    assert_eq!(8 + Config::INIT_SPACE, 463);
    let cfg = Config::try_deserialize(&mut bytes.as_slice()).expect("the live account must deserialize after the upgrade");
    // Borsh writes an empty `Option` as one byte, so the serialized value can be shorter than the space reserved
    // for it: the account is the serialized value followed by zeros.
    let mut out = Vec::new();
    cfg.try_serialize(&mut out).unwrap();
    assert!(out.len() <= bytes.len());
    assert_eq!(out[..], bytes[..out.len()], "re-serializing gives the same bytes");
    assert!(bytes[out.len()..].iter().all(|&b| b == 0), "the rest of the account is zero");
}

#[test]
fn f3_sdk_market_id_vectors() {
    let mut w = world();
    // (metadata, metadata_hash hex, id) computed with the SDK: id is the low 63 bits of the big-endian hash.
    let vectors: [(&[u8], &str, u64); 3] = [
        (b"veiled-venue-fixture:market", "6874a9cb638dd0eadab64f903921663dd3e741cae5539780b31d36f9f11a0313", 3_683_160_517_378_704_147),
        (b"a", "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb", 4_143_443_073_246_841_019),
        (
            br#"{"question":"Will SOL close above $200 on 2026-12-31?"}"#,
            "d2b095c0b56e4c55fcd1d49ede3786d14404bda2964eacca3f1b0300e869ef18",
            4_547_231_551_194_787_608,
        ),
    ];
    for (metadata, hash_hex, want_id) in vectors {
        let hash = market_hash(std::str::from_utf8(metadata).unwrap());
        assert_eq!(hex::encode(hash), hash_hex);
        assert_eq!(venue_id(&hash), want_id);
        // Through `veiled` too: its own derivation must agree, or the market lands at a different PDA.
        let label = std::str::from_utf8(metadata).unwrap();
        let id = w.create_market(label, 2, 50 * USDC);
        assert_eq!(id, want_id);
        assert_eq!(w.env.venue_market(id).metadata_hash, hash);
    }
}

#[test]
fn f2_create_parameters_are_bound_by_the_proof() {
    let mut w = world();
    let now = w.env.now();
    let (close, deadline) = (now + 7 * 86_400, now + 7 * 86_400 + 86_400);
    // A relayer that changes the metadata hash after proving (and the market account to match) fails the proof.
    let hash = market_hash("f2-tamper-hash");
    let mut p = w.prep_create(hash, 2, 60 * USDC, close, deadline);
    let other = market_hash("f2-tamper-hash-other");
    p.args.recipient = Pubkey::new_from_array(other);
    p.venue_market = Some(venue_market_pda(venue_id(&other)));
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    // Changing n after proving fails the proof.
    let mut p = w.prep_create(hash, 2, 60 * USDC, close, deadline);
    p.args.side = 3;
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    // Changing either proven time after proving fails the proof.
    let mut p = w.prep_create(hash, 2, 60 * USDC, close, deadline);
    p.args.min_output = venue_create_min_output(close + 3_600, deadline);
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
    let mut p = w.prep_create(hash, 2, 60 * USDC, close, deadline);
    p.args.min_output = venue_create_min_output(close, deadline + 3_600);
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
}

#[test]
fn f2_created_market_stores_exactly_the_proven_parameters() {
    let mut w = world();
    let now = w.env.now();
    let (close, deadline) = (now + 123_456, now + 123_456 + 4_000);
    let hash = market_hash("f2-stored");
    let p = w.prep_create(hash, 3, 60 * USDC, close, deadline);
    let ixs = w.env.transact_ixs(&p);
    let r = w.env.relayer.insecure_clone();
    let sent = ok(w.env.send(&ixs, &[&r]));
    w.env.book(&p, &sent);
    let mk = w.env.venue_market(venue_id(&hash));
    assert_eq!((mk.close_ts, mk.resolution_deadline, mk.metadata_hash, mk.n), (close, deadline, hash, 3));
}

#[test]
fn f2_create_bounds_are_refused_at_their_edges_through_veiled() {
    let mut w = world();
    let now = w.env.now();
    // close_ts one second too soon.
    let p = w.prep_create(market_hash("f2-edge-soon"), 2, 60 * USDC, now + 3_599, now + 3_599 + 3_600);
    assert_failed(w.env.submit(&p));
    // Resolution room one second too short (minimum is 2*vote_window + dispute_window = 2_700 here).
    let p = w.prep_create(market_hash("f2-edge-room"), 2, 60 * USDC, now + 7_200, now + 7_200 + 2_699);
    assert_failed(w.env.submit(&p));
}

#[test]
fn f4_fee_is_never_taken_from_shares_or_lp_units() {
    let mut w = world();
    assert!(MIN_FEE > 0);
    let id = w.create_market("f4", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    // SELL k shares (fee = MIN_FEE): outcome_shares falls by exactly k.
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let k = w.env.notes[sh].amount / 2;
    let before = w.env.venue_market(id).outcome_shares[0];
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_SELL, 1, k, 0, id)));
    assert_eq!(w.env.venue_market(id).outcome_shares[0], before - k, "SELL");
    // REDEEM k shares: exactly k.
    w.close_and_resolve(id, 1);
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let k = w.env.notes[sh].amount / 2;
    let before = w.env.venue_market(id).outcome_shares[0];
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_REDEEM, 1, k, 0, id)));
    assert_eq!(w.env.venue_market(id).outcome_shares[0], before - k, "REDEEM");
    // LP_WITHDRAW k units (the creator holds the market's founder LP note): total_lp falls by exactly k.
    let lp_note = *w.env.unspent(w.creator, (KIND_VENUE_LP, id, LP_FOUNDER as u64)).last().unwrap();
    let k = w.env.notes[lp_note].amount / 2;
    let before = w.env.venue_market(id).total_lp;
    ok(w.env.submit(&w.prep(lp_note, ACTION_LP_WITHDRAW, LP_FOUNDER, k, 0, id)));
    assert_eq!(w.env.venue_market(id).total_lp, before - k, "LP_WITHDRAW");
    // REFUND k shares on a cancelled market: exactly k.
    let id2 = w.create_market("f4-refund", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id2)));
    let admin = w.env.admin.insecure_clone();
    let cancel_ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id2) }.to_account_metas(None),
        data: venue::instruction::CancelMarket {}.data(),
    };
    ok(w.env.send(&[cancel_ix], &[&admin]));
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id2, 1)).last().unwrap();
    let k = w.env.notes[sh].amount / 2;
    let before = w.env.venue_market(id2).outcome_shares[0];
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_REFUND, 1, k, 0, id2)));
    assert_eq!(w.env.venue_market(id2).outcome_shares[0], before - k, "REFUND");
    w.env.check_invariants();
}

#[test]
fn v3_a_proof_claiming_more_than_the_venue_paid_is_refused() {
    let mut w = world();
    let id = w.create_market("v3", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let half = w.env.notes[sh].amount / 2;
    // The proof binds a min_output far above what these shares can pay into the pool: refused, nothing mints.
    let notes0 = w.env.notes.len();
    assert_failed(w.env.submit(&w.prep(sh, ACTION_MKT_SELL, 1, half, 1_000_000 * USDC, id)));
    assert_eq!(w.env.notes.len(), notes0, "no note was minted or spent");
    w.env.check_invariants();
}

// ------------------------------------------------------------------ V1-V7 negative tests

#[test]
fn v1_venue_account_must_be_owned_by_the_venue() {
    let mut w = world();
    w.create_market("v1", 2, 100 * USDC);
    let n = w.usdc_note();
    let fake = Pubkey::new_unique();
    let id = w.env.venue_market_id(venue_market_pda(venue_id(&market_hash("v1"))));
    let data = w.env.svm.get_account(&venue_market_pda(id)).unwrap().data;
    w.env.put(fake, data, SYSTEM); // not the venue program
    let p = w.env.prepare_venue(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, fake, Some(fake), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    assert_veiled_err(w.env.submit(&p), VeiledError::BadVenueAccount);
}

#[test]
fn v5_venue_program_is_the_constant() {
    let mut w = world();
    let id = w.create_market("v5", 2, 100 * USDC);
    let n = w.usdc_note();
    let m = venue_market_pda(id);
    let p = w.env.prepare_venue(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, m, Some(m), Some(PM_AMM), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    assert_veiled_err(w.env.submit(&p), VeiledError::BadVenueProgram);
}

#[test]
fn v7_the_venue_checks_the_authority_signature() {
    let mut w = world();
    let id = w.create_market("v7", 2, 100 * USDC);
    // Rewrite the venue's caller authority to a key that is not the Authority PDA.
    let mut a = w.env.svm.get_account(&VENUE_CONFIG).unwrap();
    let other = Pubkey::new_unique();
    let bytes = w.env.venue_config().caller_authority.to_bytes();
    let pos = a.data.windows(32).position(|x| x == bytes).expect("caller authority in the config");
    a.data[pos..pos + 32].copy_from_slice(other.as_ref());
    w.env.svm.set_account(VENUE_CONFIG, a).unwrap();
    assert_eq!(w.env.venue_config().caller_authority, other);
    let n = w.usdc_note();
    let p = w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id);
    let f = assert_failed(w.env.submit(&p));
    assert!(f.has_log("NotCallerAuthority"), "{}", f.logs.join("\n"));
}

#[test]
fn v2_swapping_the_market_fails_the_proof() {
    let mut w = world();
    let id = w.create_market("v2a", 2, 100 * USDC);
    let id2 = w.create_market("v2b", 2, 100 * USDC);
    let n = w.usdc_note();
    let mut p = w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id);
    p.venue_market = Some(venue_market_pda(id2));
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
}

#[test]
fn v4_a_failed_venue_payout_mints_nothing() {
    let mut w = world();
    let id = w.create_market("v4", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let half = w.env.notes[sh].amount / 2;
    // The venue's caller_usdc is Treasury USDC (not the Authority's pool), so the venue's payout reaches a token
    // account veiled does not control: veiled's own measurement (V4) still sees Pool USDC unchanged, while the
    // venue paid out of the vault. The minted note is what the pool measured (0 USDC increase), never the
    // venue's claim: the vault loses, the pool's notes do not gain.
    let mut p = w.prep(sh, ACTION_MKT_SELL, 1, half, 0, id);
    p.caller_usdc_is_treasury = true;
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let notes0 = w.env.notes.len();
    let r = w.env.submit(&p);
    if r.is_ok() {
        let minted = w.env.notes[notes0 + 1].amount;
        assert_eq!(minted, 0, "no USDC note from a payout the pool never received");
    } else {
        assert_eq!(w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)), vec![sh], "the note is not spent");
    }
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS), pool0, "the pool did not gain");
}

#[test]
fn v6_no_return_data_is_refused() {
    let mut w = world();
    let id = w.create_market("v6", 2, 100 * USDC);
    // A venue action whose market account is not the venue program's: refused before the CPI (V1), so no return
    // data of any program is read.
    let real = venue_market_pda(id);
    let n = w.usdc_note();
    let p = w.env.prepare_venue(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, real, Some(real), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let not_venue = Pubkey::new_unique();
    let data = w.env.svm.get_account(&real).unwrap().data;
    w.env.put(not_venue, data, SYSTEM);
    let mut acc = w.env.transact_accounts(&p);
    acc.venue_market = Some(not_venue);
    let ix = w.env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    let r = w.env.relayer.insecure_clone();
    assert_veiled_err(w.env.send(&[ix], &[&r]), VeiledError::BadVenueAccount);
}

#[test]
fn pause_blocks_entry_not_exit_through_veiled() {
    let mut w = world();
    let id = w.create_market("pause", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let g = w.env.guardian.insecure_clone();
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetPaused { paused: true, actions: PAUSE_ALL }.data(),
    };
    ok(w.env.send(&[ix], &[&g]));
    let n = w.usdc_note();
    assert_failed(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 5 * USDC, 0, id)));
    // Redeem under pause after resolution.
    w.close_and_resolve(id, 1);
    let sh = *w.env.unspent(w.alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let amt = w.env.notes[sh].amount / 2;
    ok(w.env.submit(&w.prep(sh, ACTION_MKT_REDEEM, 1, amt, 0, id)));
    w.env.check_invariants();
}

#[test]
fn the_relayer_fee_is_usdc_to_treasury() {
    let mut w = world();
    let id = w.create_market("fee", 2, 100 * USDC);
    let n = w.usdc_note();
    let t0 = w.env.balance(&TREASURY_ADDRESS);
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, MIN_FEE);
    // A fee the caller did not prove (raised after proving) fails the proof.
    let n = w.usdc_note();
    let mut p = w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id);
    p.args.fee = MIN_FEE + 1;
    assert_veiled_err(w.env.submit(&p), VeiledError::InvalidProof);
}

/// F-01 / N-10: a market's protocol fees leave the vault only for `veiled`'s Treasury USDC, only by the admin, only
/// from a final market, and never more than the market accrued; the vault and the books stay in step.
#[test]
fn protocol_fees_go_only_to_the_veiled_treasury() {
    let mut w = world();
    assert_eq!(venue::TREASURY_USDC, TREASURY_ADDRESS, "the venue's constant is veiled's Treasury PDA");
    let id = w.create_market("fees", 2, 100 * USDC);
    let n = w.usdc_note();
    ok(w.env.submit(&w.prep(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, id)));
    let accrued = w.env.venue_market(id).protocol_fees;
    assert!(accrued > 0, "a buy accrues a protocol fee");

    let m = venue_market_pda(id);
    let withdraw = |signer: Pubkey, to: Pubkey, amount: u64| Instruction {
        program_id: VENUE,
        accounts: venue::accounts::WithdrawFees {
            admin: signer,
            config: VENUE_CONFIG,
            market: m,
            vault: VENUE_VAULT,
            venue: VENUE_CONFIG,
            to,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::WithdrawFees { market: m, amount }.data(),
    };
    let admin = w.env.admin.insecure_clone();

    // Any other USDC account is refused, even the admin's own.
    let elsewhere = Pubkey::new_unique();
    let mint = w.env.usdc;
    w.env.token_account_of(elsewhere, &mint, &admin.pubkey(), 0);
    assert_failed(w.env.send(&[withdraw(admin.pubkey(), elsewhere, accrued)], &[&admin]));
    // A signer other than the admin is refused.
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    assert_failed(w.env.send(&[withdraw(stranger.pubkey(), TREASURY_ADDRESS, accrued)], &[&stranger]));
    // An open market is refused: its fee pot is what pays its voters at resolution.
    assert_failed(w.env.send(&[withdraw(admin.pubkey(), TREASURY_ADDRESS, accrued)], &[&admin]));
    let cancel_ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: m }.to_account_metas(None),
        data: venue::instruction::CancelMarket {}.data(),
    };
    ok(w.env.send(&[cancel_ix], &[&admin]));
    assert_eq!(w.env.venue_market(id).protocol_fees, accrued, "a cancel keeps the fee pot");
    // More than accrued is refused.
    assert_failed(w.env.send(&[withdraw(admin.pubkey(), TREASURY_ADDRESS, accrued + 1)], &[&admin]));

    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let vault0 = w.env.balance(&VENUE_VAULT);
    ok(w.env.send(&[withdraw(admin.pubkey(), TREASURY_ADDRESS, accrued)], &[&admin]));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, accrued);
    assert_eq!(vault0 - w.env.balance(&VENUE_VAULT), accrued);
    assert_eq!(w.env.venue_market(id).protocol_fees, 0);
    w.env.check_invariants();
}
