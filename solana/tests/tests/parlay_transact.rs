//! Parlays through `veiled` (actions 14-15, NEAR-PORT §2.2): PARLAY_BUY spends a USDC note and mints the kind-5
//! ticket note `(5, ticket asset, 0)` of the payout; PARLAY_CLAIM spends that note whole and mints USDC. The leg
//! binding (recipient = outcomes, side = n, ticket = PDA of sha256(legs ‖ nf1)), V1/V2/V5 negatives, the
//! prefunded ticket address, and the 4-leg CU and v0 size. Proofs come from the prover against the live tree.
mod parlay_common;

use parlay_common::*;
use venue::parlay::{PARLAY_ACTIVE, PARLAY_CANCELLED, PARLAY_LOST, PARLAY_WON};

struct World {
    env: Env,
    alice: usize,
    creator: usize,
    markets: Vec<u64>,
    tickets: Vec<Pubkey>,
}

/// `veiled` plus the venue (caller authority = `veiled`'s Authority PDA), a parlay pool of 50 USDC, a funded wallet
/// and a market creator.
fn world() -> World {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let creator = env.new_wallet(10_000 * USDC);
    env.deposit(creator, 10_000 * USDC).unwrap();
    ok(init_parlay(&mut env, ParlayParams::default()));
    ok(fund_parlay(&mut env, 50 * USDC));
    World { env, alice, creator, markets: vec![], tickets: vec![] }
}

impl World {
    /// A private MKT_CREATE (from the creator's notes), approved as a parlay leg at the default cap.
    fn leg(&mut self, label: &str, n: u8, liquidity: u64) -> u64 {
        let hash = meta(label);
        let id = venue_id(&hash);
        let m = venue_market_pda(id);
        let note = self.largest_usdc(self.creator);
        let p = self.env.prepare_venue_create(note, n, liquidity, hash, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        let ixs = self.env.transact_ixs(&p);
        let r = self.env.relayer.insecure_clone();
        let sent = ok(self.env.send(&ixs, &[&r]));
        self.env.book(&p, &sent);
        ok(set_leg(&mut self.env, id, true, 0));
        self.markets.push(id);
        self.check();
        id
    }

    fn largest_usdc(&self, wallet: usize) -> usize {
        self.env
            .unspent(wallet, (KIND_BALANCE, USDC_ASSET, 0))
            .into_iter()
            .max_by_key(|&i| self.env.notes[i].amount)
            .expect("an unspent USDC note")
    }

    /// A PARLAY_BUY of `stake` (the note pays `stake` + the relayer fee) from Alice's largest USDC note.
    fn prep_buy(&self, legs: &[(u64, u8)], stake: u64, min_payout: u64) -> Prepared {
        let n = self.largest_usdc(self.alice);
        self.env.prepare_parlay_buy(n, legs, stake + MIN_FEE, min_payout)
    }

    /// Submits a prepared buy: (ticket, the minted kind-5 note).
    fn buy(&mut self, p: &Prepared) -> (Pubkey, usize) {
        ok(self.env.submit(p));
        let ticket = p.venue_market.unwrap();
        self.tickets.push(ticket);
        self.check();
        (ticket, self.env.notes.len() - 1)
    }

    /// The venue's books (`vault = Σ markets + pool + fees`), the pool's notes, and every ticket note backed: an
    /// unclaimed ticket's note is unspent and worth its payout; the exposure is what the unclaimed tickets owe
    /// (ACTIVE / WON the payout, CANCELLED the stake, LOST nothing).
    fn check(&self) {
        check_solvent(&self.env, &self.markets);
        self.env.check_invariants();
        let mut owed = 0u64;
        for key in &self.tickets {
            if !self.env.exists(key) {
                continue;
            }
            let t = self.env.ticket(key);
            let held: u64 = self.env.unspent(self.alice, (KIND_PARLAY, t.asset_id, 0)).iter().map(|&i| self.env.notes[i].amount).sum();
            assert_eq!(held, if t.claimed { 0 } else { t.payout }, "ticket {key}: its note");
            if !t.claimed {
                owed += match t.status {
                    PARLAY_ACTIVE | PARLAY_WON => t.payout,
                    PARLAY_CANCELLED => t.stake,
                    _ => 0,
                };
            }
        }
        assert_eq!(self.env.parlay_globals().exposure, owed, "exposure = what the open tickets owe");
    }
}

#[test]
fn parlay_buy_resolve_claim_through_veiled() {
    let mut w = world();
    let a = w.leg("pt-a", 2, 100 * USDC);
    let b = w.leg("pt-b", 2, 100 * USDC);
    let legs = [(a, 1), (b, 1)];
    let p = w.prep_buy(&legs, 200_000, 800_000);
    // The ticket is the PDA of sha256(legs ‖ nf1), nf1 = P(sk, commitment) of the note (as the SDK derives it); the
    // proof binds it (ext.market), the outcomes (recipient) and the leg count (side).
    let tid = parlay_ticket_id(&legs, &p.nf1);
    assert_eq!(p.venue_market, Some(parlay_ticket_pda(&tid)));
    assert_eq!((p.args.action, p.args.side, p.args.recipient), (ACTION_PARLAY_BUY, 2, parlay_outcomes(&legs)));
    assert_eq!(p.args.min_output, 800_000);
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let vault0 = w.env.vault();
    let relayer0 = w.env.lamports(&w.env.relayer.pubkey());
    let (ticket, note) = w.buy(&p);
    let n = &w.env.notes[note];
    assert_eq!((n.kind, n.asset, n.sub, n.amount), (KIND_PARLAY, parlay_asset(&tid), 0, 800_000));
    let t = w.env.ticket(&ticket);
    assert_eq!((t.ticket_id, t.asset_id, t.stake, t.payout, t.status), (tid, parlay_asset(&tid), 200_000, 800_000, PARLAY_ACTIVE));
    assert_eq!(t.payer, w.env.relayer.pubkey(), "the relayer pays the ticket's rent");
    assert!(relayer0 - w.env.lamports(&w.env.relayer.pubkey()) >= w.env.svm.minimum_balance_for_rent_exemption(218));
    // USDC: the stake to the vault, the relayer fee to Treasury.
    assert_eq!(pool0 - w.env.balance(&POOL_USDC_ADDRESS), 200_000 + MIN_FEE);
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, MIN_FEE);
    assert_eq!(w.env.vault() - vault0, 200_000);
    assert_eq!((w.env.parlay_globals().pool, w.env.parlay_globals().exposure), (50 * USDC + 200_000, 800_000));

    // Not final: the claim is refused by the venue and the note stays unspent.
    let c = w.env.prepare_parlay_claim(note, ticket, &[a, b]);
    assert_code(w.env.try_submit(&c), venue_code_of(VenueError::ParlayNotFinal));
    assert!(!w.env.notes[note].spent);

    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    w.check();
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let c = w.env.prepare_parlay_claim(note, ticket, &[a, b]);
    assert_eq!((c.args.action, c.args.side, c.args.min_output, c.args.out_amount), (ACTION_PARLAY_CLAIM, 0, 0, 800_000));
    let s = ok(w.env.submit(&c));
    // Payout 0.8 less the 2 % fee (kept for Treasury in the pot) less the relayer fee.
    let usdc = w.env.notes.last().unwrap();
    assert_eq!((usdc.kind, usdc.asset, usdc.amount), (KIND_BALANCE, USDC_ASSET, 800_000 - 16_000 - MIN_FEE));
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS) - pool0, 800_000 - 16_000 - MIN_FEE);
    let g = w.env.parlay_globals();
    assert_eq!((g.pool, g.exposure, g.fees), (50 * USDC + 200_000 - 800_000, 0, 16_000));
    let t = w.env.ticket(&ticket);
    assert_eq!((t.status, t.claimed), (PARLAY_WON, true));
    println!("PARLAY_CLAIM (2 legs, settled on use): {} CU, {} B legacy", s.cu[0], s.size);
    w.check();
    // Once: the ticket note's nullifier is spent.
    assert_failed(w.env.try_submit(&c));
    ok(withdraw_parlay_fees(&mut w.env));
    w.check();
}

#[test]
fn parlay_leg_binding_cannot_be_swapped() {
    let mut w = world();
    let a = w.leg("pb-a", 2, 100 * USDC);
    let b = w.leg("pb-b", 2, 100 * USDC);
    let c = w.leg("pb-c", 3, 300 * USDC);
    let legs = [(a, 1), (b, 2)];
    let p = w.prep_buy(&legs, 200_000, 0);
    let note = p.spent[0];
    let refuse = |w: &mut World, q: &Prepared, e: VeiledError| {
        assert_veiled_err(w.env.try_submit(q), e);
        assert!(!w.env.notes[note].spent);
    };

    // Another order, another leg, another outcome: not the proven ticket.
    let mut q = p.clone();
    q.remaining = parlay_remaining(&[b, a], false);
    refuse(&mut w, &q, VeiledError::ParlayTicketMismatch);
    q.remaining = parlay_remaining(&[a, c], false);
    refuse(&mut w, &q, VeiledError::ParlayTicketMismatch);
    let mut q = p.clone();
    q.args.recipient = parlay_outcomes(&[(a, 1), (b, 1)]);
    refuse(&mut w, &q, VeiledError::ParlayTicketMismatch);
    // The swapped outcome with its own ticket: the proof binds both.
    q.venue_market = Some(parlay_ticket_pda(&parlay_ticket_id(&[(a, 1), (b, 1)], &p.nf1)));
    refuse(&mut w, &q, VeiledError::InvalidProof);
    // The swapped order with its own ticket: the proof binds the ticket.
    let mut q = p.clone();
    q.remaining = parlay_remaining(&[b, a], false);
    q.venue_market = Some(parlay_ticket_pda(&parlay_ticket_id(&[(b, 2), (a, 1)], &p.nf1)));
    q.args.recipient = parlay_outcomes(&[(b, 2), (a, 1)]);
    refuse(&mut w, &q, VeiledError::InvalidProof);
    // Leg count and outcome bytes.
    let mut q = p.clone();
    q.args.side = 3;
    refuse(&mut w, &q, VeiledError::BadRecipient);
    q.args.side = 5;
    refuse(&mut w, &q, VeiledError::BadOutcomeCount);
    q.args.side = 1;
    refuse(&mut w, &q, VeiledError::BadOutcomeCount);
    let mut q = p.clone();
    q.args.recipient = Pubkey::default();
    refuse(&mut w, &q, VeiledError::BadRecipient);
    q.args.recipient = parlay_outcomes(&[(a, 1), (b, 5)]);
    refuse(&mut w, &q, VeiledError::BadRecipient);
    let mut r = parlay_outcomes(&legs).to_bytes();
    r[31] = 1;
    q.args.recipient = Pubkey::new_from_array(r);
    refuse(&mut w, &q, VeiledError::BadRecipient);
    // The leg accounts: exactly [globals, leg 1 … n], all the venue's (V1).
    let mut q = p.clone();
    q.remaining = parlay_remaining(&[a], false);
    refuse(&mut w, &q, VeiledError::MissingMarketAccounts);
    q.remaining = parlay_remaining(&[a, b, c], false);
    refuse(&mut w, &q, VeiledError::MissingMarketAccounts);
    q.remaining = vec![];
    refuse(&mut w, &q, VeiledError::MissingMarketAccounts);
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&venue_market_pda(b)).unwrap().data;
    w.env.put(fake, data, SYSTEM);
    q.remaining = parlay_remaining(&[a, b], false);
    q.remaining[2] = AccountMeta::new_readonly(fake, false);
    refuse(&mut w, &q, VeiledError::BadVenueAccount);
    let fake_globals = Pubkey::new_unique();
    let data = w.env.svm.get_account(&parlay_globals_pda()).unwrap().data;
    w.env.put(fake_globals, data, SYSTEM);
    q.remaining = parlay_remaining(&[a, b], false);
    q.remaining[0] = AccountMeta::new(fake_globals, false);
    refuse(&mut w, &q, VeiledError::BadVenueAccount);
    // V5: the venue program is the constant.
    let mut q = p.clone();
    q.venue_program = Some(PM_AMM);
    refuse(&mut w, &q, VeiledError::BadVenueProgram);
    // V1: the ticket address held by an account that is not empty and not the venue's.
    let ticket = p.venue_market.unwrap();
    w.env.put(ticket, vec![1, 2, 3], SYSTEM);
    refuse(&mut w, &p, VeiledError::BadVenueAccount);
    w.env.svm.set_account(ticket, solana_account::Account::default()).unwrap();

    // The proven buy goes through.
    let (ticket, tnote) = w.buy(&p);
    assert_eq!(w.env.ticket(&ticket).legs().iter().map(|l| (l.market_id, l.outcome)).collect::<Vec<_>>(), legs.to_vec());

    // V2: a claim of this ticket's note against another ticket fails the proof (its class is the other asset).
    let p2 = w.prep_buy(&[(c, 1), (a, 1)], 150_000, 0);
    let (other, _) = w.buy(&p2);
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 2);
    resolve(&mut w.env, c, 1);
    let mut q = w.env.prepare_parlay_claim(tnote, ticket, &[a, b]);
    q.venue_market = Some(other);
    q.remaining = parlay_remaining(&[c, a], true);
    assert_veiled_err(w.env.try_submit(&q), VeiledError::InvalidProof);
    // A claim's legs are the venue's too (V1), and at most four.
    let mut q = w.env.prepare_parlay_claim(tnote, ticket, &[a, b]);
    q.remaining[1] = AccountMeta::new(fake, false);
    assert_veiled_err(w.env.try_submit(&q), VeiledError::BadVenueAccount);
    q.remaining = vec![];
    assert_veiled_err(w.env.try_submit(&q), VeiledError::MissingMarketAccounts);
    // The venue checks the order of a claim's legs.
    q.remaining = parlay_remaining(&[b, a], true);
    assert_code(w.env.try_submit(&q), venue_code_of(VenueError::ParlayLegAccounts));
    let q = w.env.prepare_parlay_claim(tnote, ticket, &[a, b]);
    ok(w.env.submit(&q));
    w.check();
}

#[test]
fn parlay_lost_and_cancelled_through_veiled() {
    let mut w = world();
    let a = w.leg("pl-a", 2, 100 * USDC);
    let b = w.leg("pl-b", 2, 100 * USDC);
    let c = w.leg("pl-c", 2, 100 * USDC);
    let (lost, lost_note) = { let p = w.prep_buy(&[(a, 2), (b, 1)], 200_000, 0); w.buy(&p) };
    let (refund, refund_note) = { let p = w.prep_buy(&[(c, 1), (b, 1)], 240_000, 0); w.buy(&p) };
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    cancel(&mut w.env, c);
    w.check();

    // A lost ticket pays nothing: the claim is refused, the note stays; anyone settles it and its exposure is freed.
    let q = w.env.prepare_parlay_claim(lost_note, lost, &[a, b]);
    assert_code(w.env.try_submit(&q), venue_code_of(VenueError::TicketLost));
    assert!(!w.env.notes[lost_note].spent);
    ok(settle_ticket(&mut w.env, lost, &[a, b]));
    assert_eq!(w.env.ticket(&lost).status, PARLAY_LOST);
    assert_code(w.env.try_submit(&q), venue_code_of(VenueError::TicketLost));
    w.check();

    // A cancelled leg with the other won: the stake back (less the relayer fee), no win fee.
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let q = w.env.prepare_parlay_claim(refund_note, refund, &[c, b]);
    ok(w.env.submit(&q));
    assert_eq!(w.env.notes.last().unwrap().amount, 240_000 - MIN_FEE);
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS) - pool0, 240_000 - MIN_FEE);
    assert_eq!(w.env.ticket(&refund).status, PARLAY_CANCELLED);
    let g = w.env.parlay_globals();
    assert_eq!((g.pool, g.exposure, g.fees), (50 * USDC + 200_000, 0, 0));
    w.check();
    // Both owe nothing now: their rent goes back to the relayer.
    let relayer = w.env.relayer.pubkey();
    ok(close_ticket(&mut w.env, lost, relayer));
    ok(close_ticket(&mut w.env, refund, relayer));
    w.check();
}

#[test]
fn parlay_margin_and_aggregate_cap_through_veiled() {
    let mut w = world();
    let a = w.leg("pm-a", 2, 100 * USDC);
    let b = w.leg("pm-b", 2, 100 * USDC);
    // A 3 % margin per leg, and open tickets may pay 1.5 % of a leg's depth (1.5 USDC here) together.
    ok(set_parlay_risk(&mut w.env, 300, 150));
    // 0.2 at 1.94 × 1.94 = 3.7636×: the ticket note holds the margined payout, booked on both legs.
    let p = w.prep_buy(&[(a, 1), (b, 1)], 200_000, 752_720);
    let (ticket, note) = w.buy(&p);
    assert_eq!(w.env.notes[note].amount, 752_720);
    let t = w.env.ticket(&ticket);
    assert_eq!((t.legs[0].odds_bps, t.legs[1].odds_bps, t.combined_odds_bps, t.payout), (19_400, 19_400, 37_636, 752_720));
    assert!(t.exposure_booked);
    assert_eq!([a, b].map(|id| w.env.venue_market(id).parlay_exposure), [752_720; 2]);
    // Another 0.2 would put 1.50544 USDC on each leg, above 1.5: the venue refuses it and the note stays unspent.
    let q = w.prep_buy(&[(a, 2), (b, 2)], 200_000, 0);
    assert_code(w.env.try_submit(&q), venue_code_of(VenueError::ParlayLegExposure));
    assert!(!w.env.notes[q.spent[0]].spent);
    // The claim settles the ticket on use and releases its payout from both legs.
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    let c = w.env.prepare_parlay_claim(note, ticket, &[a, b]);
    ok(w.env.submit(&c));
    assert_eq!(w.env.notes.last().unwrap().amount, 752_720 - 15_054 - MIN_FEE);
    assert_eq!([a, b].map(|id| w.env.venue_market(id).parlay_exposure), [0; 2]);
    w.check();
}

#[test]
fn parlay_buy_survives_a_prefunded_ticket_address_through_veiled() {
    let mut w = world();
    let a = w.leg("pf-a", 2, 100 * USDC);
    let b = w.leg("pf-b", 2, 100 * USDC);
    let p = w.prep_buy(&[(a, 1), (b, 1)], 200_000, 0);
    let ticket = p.venue_market.unwrap();
    // The address is public once the legs and nf1 are (a front-runner can see the transaction): a transfer to it
    // must not block the buy.
    let griefer = Keypair::new();
    w.env.svm.airdrop(&griefer.pubkey(), 10_000_000_000).unwrap();
    ok(w.env.send(&[lamports_ix(&griefer.pubkey(), &ticket, 1_000_000)], &[&griefer]));
    let (ticket, note) = w.buy(&p);
    let acc = w.env.svm.get_account(&ticket).unwrap();
    assert_eq!((acc.owner, acc.data.len(), acc.lamports), (VENUE, 218, w.env.svm.minimum_balance_for_rent_exemption(218)));
    assert_eq!(w.env.notes[note].amount, 800_000);
}

#[test]
fn parlay_four_legs_fit_one_packet_with_alts() {
    let mut w = world();
    // Deep legs (1,000 USDC each) so a 0.1 USDC stake at 48× fits each leg's 1 % cap.
    let a = w.leg("pp-a", 2, 1_000 * USDC);
    let b = w.leg("pp-b", 2, 1_000 * USDC);
    let c = w.leg("pp-c", 3, 1_000 * USDC);
    let d = w.leg("pp-d", 4, 1_000 * USDC);
    let legs = [(a, 1), (b, 2), (c, 3), (d, 4)];
    let ids = [a, b, c, d];
    let global = global_alt_addresses(&w.env);
    let mut venue_alt = vec![VENUE, VENUE_CONFIG, VENUE_VAULT, parlay_globals_pda()];
    venue_alt.extend(ids.iter().map(|&id| venue_market_pda(id)));
    let tables = vec![w.env.create_alt(&global), w.env.create_alt(&venue_alt)];
    let send = |w: &mut World, p: &Prepared| -> Sent {
        let ixs = w.env.transact_ixs(p);
        let relayer = w.env.relayer.insecure_clone();
        let s = ok(w.env.send_v0(&ixs, &[&relayer], &tables));
        w.env.book(p, &s);
        s
    };
    let mut rows = vec![];
    let p = w.prep_buy(&legs, 100_000, 0);
    let s = send(&mut w, &p);
    let ticket = p.venue_market.unwrap();
    w.tickets.push(ticket);
    let note = w.env.notes.len() - 1;
    let t = w.env.ticket(&ticket);
    // About 2 × 2 × 3 × 4 = 48× (the 3-outcome split floors).
    let combined = t.legs().iter().fold(10_000u64, |acc, l| acc * l.odds_bps / 10_000);
    assert_eq!((t.n, t.combined_odds_bps, t.payout), (4, combined, 100_000 * combined / 10_000));
    assert!((479_000..=480_000).contains(&combined), "{combined}");
    let payout = t.payout;
    rows.push(("PARLAY_BUY (4 legs)", s.cu[0], s.size));
    w.check();
    for (id, o) in legs {
        resolve(&mut w.env, id, o);
    }
    let q = w.env.prepare_parlay_claim(note, ticket, &ids);
    let s = send(&mut w, &q);
    rows.push(("PARLAY_CLAIM (4 legs, settled on use)", s.cu[0], s.size));
    assert_eq!(w.env.notes.last().unwrap().amount, payout - payout * 200 / 10_000 - MIN_FEE);
    w.check();
    println!("| parlay action | CU (veiled, incl. CPIs) | v0 + 2 ALT size (B) |");
    for (a, cu, size) in &rows {
        println!("| {a} | {cu} | {size} |");
        assert!(*size <= PACKET, "{a}: {size} B > {PACKET}");
        assert!(*cu <= CU_LIMIT as u64, "{a}: {cu} CU > relayer limit {CU_LIMIT}");
    }
}
