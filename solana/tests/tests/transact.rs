//! transact: BUY / SELL / REDEEM / WITHDRAW happy paths and every rejection of ARCHITECTURE §5.3 / §7.
//! Proofs come from A's prover (circuits/scripts/prove-cli.mjs) against the live tree.
use veiled_tests::*;

struct World {
    env: Env,
    alice: usize,
    m: usize,
}

/// Pool with one registered external market and Alice holding one 100 USDC note.
fn world() -> World {
    let mut env = Env::new();
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 100 * USDC).unwrap();
    let m = env.market(7);
    World { env, alice, m }
}

fn usdc_note(env: &Env, w: usize) -> usize {
    *env.unspent(w, (KIND_BALANCE, USDC_ASSET, 0)).last().expect("a USDC note")
}

fn shares_note(env: &Env, w: usize, m: usize, side: u8) -> usize {
    *env.unspent(w, (KIND_SHARES, env.markets[m].id, side as u64)).last().expect("a shares note")
}

fn buy(env: &mut Env, w: usize, m: usize, side: u8, amount: u64) -> Sent {
    let n = usdc_note(env, w);
    ok(env.spend(&Spend::new(w, vec![n], ACTION_BUY, side, Some(m), amount)))
}

fn nullifiers_absent(env: &Env, p: &Prepared) -> bool {
    !env.exists(&nullifier_pda(&p.nf1)) && !env.exists(&nullifier_pda(&p.nf2))
}

#[test]
fn full_lifecycle_buy_sell_redeem_withdraw() {
    let World { mut env, alice, m } = world();
    let mk = env.markets[m].clone();
    let treasury0 = env.balance(&TREASURY_ADDRESS);

    // BUY 40 USDC of YES (fee 0.01 USDC to Treasury).
    let sent = buy(&mut env, alice, m, YES, 40 * USDC);
    let yes = env.notes.last().unwrap().clone();
    assert_eq!((yes.kind, yes.asset, yes.sub), (KIND_SHARES, 7, YES as u64));
    assert!(yes.amount > 0);
    assert_eq!(env.balance(&mk.pool_yes), yes.amount);
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 60 * USDC);
    assert_eq!(env.balance(&TREASURY_ADDRESS) - treasury0, MIN_FEE);
    // External market: pm-AMM paid the creator half of its fee to the creator's account.
    assert!(env.balance(&mk.creator_usdc) > 0);
    assert!(env.balance(&env.dao_usdc) > 0);
    env.check_invariants();
    println!("CU BUY: {:?}  size {}", sent.cu, sent.size);

    // SELL half the YES shares.
    let n = shares_note(&env, alice, m, YES);
    let half = env.notes[n].amount / 2;
    let usdc_before = env.balance(&POOL_USDC_ADDRESS);
    let sent = ok(env.spend(&Spend::new(alice, vec![n], ACTION_SELL, YES, Some(m), half)));
    let got = env.notes.last().unwrap().amount;
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), usdc_before + got, "proceeds minus the relayer fee stay as a note");
    env.check_invariants();
    println!("CU SELL: {:?}", sent.cu);

    // BUY NO with the remaining USDC change note, then resolve YES.
    let n = usdc_note(&env, alice);
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_BUY, NO, Some(m), 10 * USDC)));
    env.set_time(mk.end_ts);
    ok(env.resolve_external(m, YES));
    env.check_invariants();

    // REDEEM the YES shares (the first REDEEM settles the pool's position inline).
    let n = shares_note(&env, alice, m, YES);
    let shares = env.notes[n].amount;
    let sent = ok(env.spend(&Spend::new(alice, vec![n], ACTION_REDEEM, YES, Some(m), shares)));
    let r = env.record(&mk);
    assert!(r.settled && r.winning_side == YES);
    assert!(!env.exists(&mk.pool_yes) && !env.exists(&mk.pool_no), "pm-AMM closed the pool outcome accounts");
    assert_eq!(env.notes.last().unwrap().amount, shares - MIN_FEE);
    let st = cpi_events::<events::Settled>(&sent);
    assert_eq!(st.len(), 1, "inline settlement emits Settled");
    assert_eq!((st[0].market, st[0].winning_side), (mk.key, YES));
    env.check_invariants();
    println!("CU REDEEM (with inline settle): {:?}", sent.cu);

    // NO shares lost.
    let n = shares_note(&env, alice, m, NO);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_REDEEM, NO, Some(m), env.notes[n].amount));
    assert_veiled_err(env.submit(&p), VeiledError::LosingSide);
    assert!(nullifiers_absent(&env, &p));

    // WITHDRAW everything USDC to Alice's own wallet: two notes.
    let notes = env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0));
    assert!(notes.len() >= 2);
    let two = vec![notes[notes.len() - 2], notes[notes.len() - 1]];
    let total: u64 = two.iter().map(|&i| env.notes[i].amount).sum();
    let wallet_before = env.balance(&env.wallet_usdc(alice));
    let sent = ok(env.spend(&Spend::new(alice, two, ACTION_WITHDRAW, 0, None, total)));
    assert_eq!(env.balance(&env.wallet_usdc(alice)) - wallet_before, total - MIN_FEE);
    let ev = &cpi_events::<events::Withdrawn>(&sent)[0];
    assert_eq!((ev.recipient, ev.amount, ev.fee), (env.wallets[alice].key(), total - MIN_FEE, MIN_FEE));
    let lv = &cpi_events::<events::Leaves>(&sent)[0];
    assert_eq!((ev.nf1, ev.nf2), (lv.nf1, lv.nf2));
    assert!(decode_events::<events::Withdrawn>(&sent.meta.logs).is_empty());
    env.check_invariants();
    println!("CU WITHDRAW: {:?}", sent.cu);
}

#[test]
fn settle_then_redeem_and_curated_fees_to_treasury() {
    let mut env = Env::new();
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 100 * USDC).unwrap();
    let m = env.curated_market(9, 3_600, 1_000 * USDC).unwrap();
    let treasury0 = env.balance(&TREASURY_ADDRESS);
    buy(&mut env, alice, m, NO, 30 * USDC);
    assert!(env.balance(&TREASURY_ADDRESS) > treasury0, "curated creator fee went to Treasury");
    env.check_invariants();
    // Curated: creator_usdc must be Treasury USDC.
    let n = usdc_note(&env, alice);
    let mut p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, NO, Some(m), 10 * USDC));
    let mut acc = env.transact_accounts(&p);
    let rogue = Pubkey::new_unique();
    env.token_account_at(rogue, &AUTHORITY_ADDRESS, 0);
    acc.creator_usdc = Some(rogue);
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::BadCreatorAccount);
    p.market = Some(m);
    ok(env.submit(&p));

    let end = env.markets[m].end_ts;
    env.set_time(end);
    let a = env.admin.insecure_clone();
    ok(env.resolve_curated(&a, m, NO));
    let pool0 = env.balance(&POOL_USDC_ADDRESS);
    let held = env.balance(&env.markets[m].pool_no);
    let sent = ok(env.settle(m));
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), pool0 + held);
    let ev = &cpi_events::<events::Settled>(&sent)[0];
    assert_eq!((ev.winning_side, ev.amount), (NO, held));
    println!("CU settle (claim): {:?}", sent.cu);
    env.check_invariants();
    // Every NO note redeems 1:1 after settlement.
    for n in env.unspent(alice, (KIND_SHARES, 9, NO as u64)) {
        let amt = env.notes[n].amount;
        ok(env.spend(&Spend::new(alice, vec![n], ACTION_REDEEM, NO, Some(m), amt)));
    }
    env.check_invariants();
}

#[test]
fn spent_nullifier_and_replay_rejected() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    ok(env.submit(&p));
    // Exact replay (new transaction, same args).
    assert_veiled_err(env.submit(&p), VeiledError::NullifierSpent);
    // A fresh proof spending the same note (same nullifier) against the newer root.
    env.notes[n].spent = false;
    let p2 = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 5 * USDC));
    assert_eq!(p2.nf1, p.nf1);
    assert_veiled_err(env.submit(&p2), VeiledError::NullifierSpent);
    // The spent nullifier in the second slot.
    let mut p3 = p2.clone();
    std::mem::swap(&mut p3.nf1, &mut p3.nf2);
    assert_veiled_err(env.submit(&p3), VeiledError::NullifierSpent);
    env.notes[n].spent = true;
    env.check_invariants();
}

#[test]
fn prefunded_nullifier_pda_cannot_block_a_spend() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    // Someone who sees the nullifiers (in flight or in a failed attempt) sends lamports to both PDAs first: one below
    // rent exemption, one above. Creation must top up / allocate / assign instead of failing like create_account,
    // otherwise the note would be dead forever.
    // (A system transfer cannot leave a new account below the 0-byte rent minimum, so that is the smallest grief.)
    let rent = env.svm.minimum_balance_for_rent_exemption(8);
    let rent0 = env.svm.minimum_balance_for_rent_exemption(0);
    assert!(rent0 < rent);
    env.svm.airdrop(&nullifier_pda(&p.nf1), rent0).unwrap();
    env.svm.airdrop(&nullifier_pda(&p.nf2), rent + 5_000_000).unwrap();
    ok(env.submit(&p));
    for (nf, lamports) in [(&p.nf1, rent), (&p.nf2, rent + 5_000_000)] {
        let a = env.svm.get_account(&nullifier_pda(nf)).unwrap();
        assert_eq!(a.owner, VEILED);
        assert_eq!(&a.data[..], veiled::state::Nullifier::DISCRIMINATOR);
        assert_eq!(a.lamports, lamports);
    }
    // Spent now: the replay fails.
    assert_veiled_err(env.submit(&p), VeiledError::NullifierSpent);
    // Same for a WITHDRAW whose single real input's nullifier was pre-funded.
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 5 * USDC));
    env.svm.airdrop(&nullifier_pda(&p.nf1), rent0).unwrap();
    env.svm.airdrop(&nullifier_pda(&p.nf2), rent0 + 1).unwrap();
    ok(env.submit(&p));
    env.check_invariants();
}

#[test]
fn nullifier_pda_must_be_canonical() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    // A non-canonical bump of the same seeds.
    let (canonical, bump) = Pubkey::find_program_address(&[NULLIFIER_SEED, &p.nf1], &VEILED);
    let other = (0..bump)
        .rev()
        .find_map(|b| Pubkey::create_program_address(&[NULLIFIER_SEED, &p.nf1, &[b]], &VEILED).ok())
        .expect("another bump");
    assert_ne!(other, canonical);
    let mut acc = env.transact_accounts(&p);
    acc.nullifier1 = other;
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    let r = env.relayer.insecure_clone();
    assert_code(env.send(&[ix], &[&r]), 2006); // ConstraintSeeds
}

#[test]
fn unknown_root_rejected() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let mut p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    p.args.root = random_field();
    assert_veiled_err(env.submit(&p), VeiledError::UnknownRoot);
    p.args.root = [0u8; 32];
    assert_veiled_err(env.submit(&p), VeiledError::UnknownRoot);
}

#[test]
fn old_root_within_history_accepted() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    // Other activity moves the root before Alice's transaction lands.
    let bob = env.new_wallet(1_000 * USDC);
    for _ in 0..3 {
        env.deposit(bob, USDC).unwrap();
    }
    assert_ne!(env.onchain_root(), p.args.root);
    ok(env.submit(&p));
    env.check_invariants();
}

#[test]
fn expired_valid_until() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.valid_until = Some(env.now() + 10);
    let p = env.prepare(&s);
    env.set_time(env.now() + 11);
    assert_veiled_err(env.submit(&p), VeiledError::Expired);
    assert!(nullifiers_absent(&env, &p));
    env.set_time(env.now() - 1);
    ok(env.submit(&p));
}

#[test]
fn valid_until_at_most_an_hour_ahead() {
    // I-07: a proof cannot stay submittable for longer than MAX_VALID_FOR (an hour) from now.
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.valid_until = Some(env.now() + MAX_VALID_FOR + 1);
    let p = env.prepare(&s);
    assert_veiled_err(env.submit(&p), VeiledError::ValidityTooLong);
    assert!(nullifiers_absent(&env, &p));
    // The same proof becomes submittable once now + MAX_VALID_FOR reaches valid_until.
    env.set_time(env.now() + 1);
    ok(env.submit(&p));
    let n = usdc_note(&env, alice);
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.valid_until = Some(env.now() + MAX_VALID_FOR);
    ok(env.spend(&s));
}

#[test]
fn fee_below_minimum() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.fee = MIN_FEE - 1;
    let p = env.prepare(&s);
    assert_veiled_err(env.submit(&p), VeiledError::FeeTooLow);
}

#[test]
fn amount_rule_per_action() {
    // ARCHITECTURE §12 / circuits/NOTES.md #1: with two dummy inputs pk/origin are unconstrained, so every action
    // must force a real input. BUY / REDEEM / WITHDRAW: out_amount > fee (same unit). SELL: out_amount > 0 (shares) and
    // USDC proceeds > fee; shares are never compared with micro-USDC.
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, YES, 20 * USDC);
    let pmamm_ran = |f: &Failed| f.has_log(&format!("Program {PM_AMM} invoke [2]"));
    for (action, side, market) in [(ACTION_BUY, YES, Some(m)), (ACTION_SELL, YES, Some(m)), (ACTION_REDEEM, YES, Some(m)), (ACTION_WITHDRAW, 0, None)] {
        // A valid proof over two dummy notes (out_amount 0): rejected for every action, before verification.
        let p = env.prepare(&Spend::new(alice, vec![], action, side, market, 0));
        let f = assert_veiled_err(env.submit(&p), VeiledError::AmountTooSmall);
        assert!(!pmamm_ran(&f));
        assert!(nullifiers_absent(&env, &p));
        let class = env.spend_class(action, side, market);
        let n = *env.unspent(alice, class).last().unwrap();
        if action == ACTION_SELL {
            // out_amount (shares) <= fee is allowed by the precheck: a real proof reaches the swap, and only the
            // proceeds check rejects it (9,999 shares sell for less than the 10,000 micro-USDC fee).
            for out in [MIN_FEE, MIN_FEE - 1, 2_000] {
                let mut sp = Spend::new(alice, vec![n], action, side, market, out);
                sp.min_output = 0;
                let p = env.prepare(&sp);
                let f = assert_veiled_err(env.submit(&p), VeiledError::AmountTooSmall);
                assert!(pmamm_ran(&f), "SELL {out}: rejected after the swap, on proceeds");
                assert!(nullifiers_absent(&env, &p));
            }
        } else {
            // out_amount == fee and fee − 1 with a real note: rejected by the precheck (no CPI, no nullifiers).
            let mut p = env.prepare(&Spend::new(alice, vec![n], action, side, market, MIN_FEE));
            let f = assert_veiled_err(env.submit(&p), VeiledError::AmountTooSmall);
            assert!(!pmamm_ran(&f));
            p.args.out_amount = MIN_FEE - 1;
            assert_veiled_err(env.submit(&p), VeiledError::AmountTooSmall);
            assert!(nullifiers_absent(&env, &p));
        }
    }
    // The smallest accepted amounts: BUY fee + 1 and WITHDRAW fee + 1 succeed.
    let n = usdc_note(&env, alice);
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_BUY, NO, Some(m), MIN_FEE + 1)));
    let n = usdc_note(&env, alice);
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, MIN_FEE + 1)));
    env.check_invariants();
}

#[test]
fn fees_go_to_treasury_within_bounds() {
    // F-01: the fee account is pinned to Treasury USDC and min_fee ≤ fee ≤ max_fee.
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    let r = env.relayer.insecure_clone();
    // Any other fee account is refused before the proof is checked.
    let thief = Pubkey::new_unique();
    let o = Keypair::new().pubkey();
    env.token_account_at(thief, &o, 0);
    for bad in [thief, POOL_USDC_ADDRESS, env.relayer_usdc] {
        let mut acc = env.transact_accounts(&p);
        acc.treasury_usdc = bad;
        let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
        assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::BadFeeRecipient);
    }
    // A proof whose ext hash names another fee account: refused with that account, and fails verification with
    // Treasury's (the program hashes Treasury as the fee recipient).
    let p2 = env.prepare_to(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC), thief);
    assert_veiled_err(env.submit(&p2), VeiledError::BadFeeRecipient);
    let ix = env.transact_ix_with(p2.nf1, p2.nf2, p2.args.clone(), {
        let mut acc = env.transact_accounts(&p2);
        acc.treasury_usdc = TREASURY_ADDRESS;
        acc
    });
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::InvalidProof);
    // Fee above max_fee.
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.fee = MAX_FEE + 1;
    let p3 = env.prepare(&s);
    assert_veiled_err(env.submit(&p3), VeiledError::FeeTooHigh);
    // The largest allowed fee lands in Treasury.
    s.fee = MAX_FEE;
    let t0 = env.balance(&TREASURY_ADDRESS);
    let p4 = env.prepare(&s);
    ok(env.submit(&p4));
    assert_eq!(env.balance(&TREASURY_ADDRESS) - t0, MAX_FEE);
    assert_eq!(env.balance(&thief), 0);
    env.check_invariants();
}

#[test]
fn tampered_arguments_fail_verification() {
    let World { mut env, alice, m } = world();
    // A SELL proof for the "other statement" case, from a second note.
    let n0 = env.deposit(alice, 30 * USDC).unwrap();
    ok(env.spend(&Spend::new(alice, vec![n0], ACTION_BUY, YES, Some(m), 5 * USDC)));
    let sh = shares_note(&env, alice, m, YES);
    let sell = env.prepare(&Spend::new(alice, vec![sh], ACTION_SELL, YES, Some(m), 1_000));
    let n = env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0))[0];
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    let cases: Vec<(&str, Box<dyn Fn(&mut Prepared)>)> = vec![
        // The sign flag of C: still a canonical point (−C), so it decompresses and fails the pairing.
        ("C negated", Box::new(|p| p.args.proof[96] ^= 0x80)),
        ("A negated", Box::new(|p| p.args.proof[0] ^= 0x80)),
        ("B negated", Box::new(|p| p.args.proof[32] ^= 0x80)),
        ("fee raised", Box::new(|p| p.args.fee += 1)),
        ("min_output changed", Box::new(|p| p.args.min_output += 1)),
        ("valid_until extended", Box::new(|p| p.args.valid_until += 1)),
        ("out_amount changed", Box::new(|p| p.args.out_amount += 1)),
        ("change commitment replaced", Box::new(|p| p.args.change_commitment = random_field())),
        ("mint owner replaced", Box::new(|p| p.args.mint_owner_blind = random_field())),
        ("memo changed", Box::new(|p| p.args.new_memo[0] ^= 1)),
        ("change memo changed", Box::new(|p| p.args.change_memo[0] ^= 1)),
        ("side flipped", Box::new(|p| p.args.side = NO)),
        ("nullifier swapped", Box::new(|p| std::mem::swap(&mut p.nf1, &mut p.nf2))),
        ("nullifier replaced", Box::new(|p| p.nf2 = random_field())),
    ];
    for (name, f) in cases {
        let mut q = p.clone();
        f(&mut q);
        let r = env.submit(&q);
        assert!(
            matches!(&r, Err(e) if e.code() == Some(code_of(VeiledError::InvalidProof))),
            "{name}: {:?}",
            r.as_ref().err().map(|e| (&e.err, e.logs.join("\n")))
        );
        assert!(nullifiers_absent(&env, &q), "{name}");
    }
    // A valid proof of another statement (a SELL) under BUY arguments.
    let mut q = p.clone();
    q.args.proof = sell.args.proof;
    assert_veiled_err(env.submit(&q), VeiledError::InvalidProof);
    assert!(nullifiers_absent(&env, &q));
    // The untampered one still works.
    ok(env.submit(&p));
}

#[test]
fn values_must_be_field_elements() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    for i in 0..4 {
        let mut q = p.clone();
        match i {
            0 => q.args.change_commitment = [0xff; 32],
            1 => q.args.mint_owner_blind = [0xff; 32],
            2 => q.nf1 = [0xff; 32],
            _ => q.args.root = [0xff; 32],
        }
        assert_veiled_err(env.submit(&q), VeiledError::NotAFieldElement);
    }
}

#[test]
fn bad_action_side_reveal_recipient_combinations() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    let mut q = p.clone();
    // 5-17 are the venue actions (12-13 turbo, 14-15 parlays, 16-17 evidence); 18 is not an action.
    q.args.action = 18;
    assert_veiled_err(env.submit(&q), VeiledError::BadAction);
    // Evidence (16, 17) is a venue action now: EVIDENCE_COMMIT needs its content hash in `recipient`, and either
    // needs its venue accounts, all refused before any proof work.
    let mut q = p.clone();
    q.args.action = ACTION_EVIDENCE_COMMIT;
    q.args.side = 0;
    assert_veiled_err(env.submit(&q), VeiledError::BadRecipient);
    let mut q = p.clone();
    q.args.action = ACTION_EVIDENCE_CLAIM;
    q.args.side = 0;
    assert_veiled_err(env.submit(&q), VeiledError::MissingMarketAccounts);
    // Turbo (12, 13) is a venue action now: without its venue accounts it is refused before any proof work.
    for action in [12u8, 13] {
        let mut q = p.clone();
        q.args.action = action;
        assert_veiled_err(env.submit(&q), VeiledError::MissingMarketAccounts);
    }
    // A venue action without its venue accounts is refused before any proof work.
    let mut q = p.clone();
    q.args.action = ACTION_MKT_BUY;
    assert_veiled_err(env.submit(&q), VeiledError::MissingMarketAccounts);
    let mut q = p.clone();
    q.args.side = 0;
    assert_veiled_err(env.submit(&q), VeiledError::BadSide);
    let mut q = p.clone();
    q.args.side = 3;
    assert_veiled_err(env.submit(&q), VeiledError::BadSide);
    // A market action never reveals the origin (positions stay private).
    let mut q = p.clone();
    q.args.reveal_origin = 1;
    assert_veiled_err(env.submit(&q), VeiledError::BadReveal);
    let mut q = p.clone();
    q.args.origin_out = env.wallets[alice].origin();
    assert_veiled_err(env.submit(&q), VeiledError::BadReveal);
    let mut q = p.clone();
    q.args.recipient = env.wallets[alice].key();
    assert_veiled_err(env.submit(&q), VeiledError::BadRecipient);
    // WITHDRAW must reveal and name a recipient, with side 0.
    let w = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 10 * USDC));
    let mut q = w.clone();
    q.args.reveal_origin = 0;
    assert_veiled_err(env.submit(&q), VeiledError::BadReveal);
    let mut q = w.clone();
    q.args.side = YES;
    assert_veiled_err(env.submit(&q), VeiledError::BadSide);
    let mut q = w.clone();
    q.args.recipient = Pubkey::default();
    let ix = env.transact_ix_with(q.nf1, q.nf2, q.args.clone(), env.transact_accounts(&w));
    let att = env.attestation_ix(&env.wallets[alice].key(), env.now() + 60);
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&[att, ix], &[&r]), VeiledError::BadRecipient);
    // memos over 96 bytes
    let mut q = p.clone();
    q.args.new_memo = vec![0; MAX_MEMO + 1];
    assert_veiled_err(env.submit(&q), VeiledError::MemoTooLong);
    ok(env.submit(&p));
}

#[test]
fn same_note_twice_rejected() {
    let World { mut env, alice, m: _ } = world();
    let p = env.prepare(&Spend::new(alice, vec![usdc_note(&env, alice)], ACTION_WITHDRAW, 0, None, 10 * USDC));
    let mut q = p.clone();
    q.nf2 = q.nf1;
    assert_veiled_err(env.submit(&q), VeiledError::DuplicateNullifier);
}

#[test]
fn market_accounts_must_match_the_record() {
    let World { mut env, alice, m } = world();
    let m2 = env.market(8);
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    let r = env.relayer.insecure_clone();
    let other = env.markets[m2].clone();
    let fields: Vec<(&str, Box<dyn Fn(&mut veiled::accounts::Transact)>)> = vec![
        ("pool_yes", Box::new(move |a| a.pool_yes = Some(other.pool_yes))),
        ("pool_no", Box::new({ let o = env.markets[m2].clone(); move |a| a.pool_no = Some(o.pool_no) })),
        ("market", Box::new({ let o = env.markets[m2].clone(); move |a| a.market = Some(o.key) })),
        ("yes_mint", Box::new({ let o = env.markets[m2].clone(); move |a| a.yes_mint = Some(o.yes_mint) })),
        ("no_mint", Box::new({ let o = env.markets[m2].clone(); move |a| a.no_mint = Some(o.no_mint) })),
        ("collateral", Box::new(|a| a.collateral_mint = Some(Pubkey::new_unique()))),
    ];
    for (name, f) in fields {
        let mut acc = env.transact_accounts(&p);
        f(&mut acc);
        let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
        let res = env.send(&[ix], &[&r]);
        assert!(matches!(&res, Err(e) if e.code() == Some(code_of(VeiledError::MarketMismatch))), "{name}: {:?}", res.err());
    }
    // The other market's whole account set (its record included): the ext hash names market 7, so the proof fails.
    let mut q = p.clone();
    q.market = Some(m2);
    assert_veiled_err(env.submit(&q), VeiledError::InvalidProof);
    // Missing market accounts.
    let mut acc = env.transact_accounts(&p);
    acc.market_vault = None;
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::MissingMarketAccounts);
    let mut acc = env.transact_accounts(&p);
    acc.record = None;
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::MissingMarketAccounts);
    // The vault is read for the BUY cap (F-05), so it is checked against the market here; the DAO account is
    // pm-AMM's to check: a wrong one makes pm-AMM revert.
    let mut acc = env.transact_accounts(&p);
    acc.market_vault = Some(env.markets[m2].vault);
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::MarketMismatch);
    let mut acc = env.transact_accounts(&p);
    let fake_dao = Pubkey::new_unique();
    let o = Keypair::new().pubkey();
    env.token_account_at(fake_dao, &o, 0);
    acc.dao_usdc = Some(fake_dao);
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert!(env.send(&[ix], &[&r]).is_err());
    assert!(nullifiers_absent(&env, &p));
    ok(env.submit(&p));
}

#[test]
fn unlisted_market_blocks_buy_only() {
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, YES, 20 * USDC);
    let a = env.admin.insecure_clone();
    ok(env.set_listed(&a, m, false));
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    assert_veiled_err(env.submit(&p), VeiledError::NotListed);
    // SELL still works.
    let s = shares_note(&env, alice, m, YES);
    let amt = env.notes[s].amount / 2;
    ok(env.spend(&Spend::new(alice, vec![s], ACTION_SELL, YES, Some(m), amt)));
    // REDEEM too, after resolution.
    env.set_time(env.markets[m].end_ts);
    ok(env.resolve_external(m, YES));
    let s = shares_note(&env, alice, m, YES);
    let amt = env.notes[s].amount;
    ok(env.spend(&Spend::new(alice, vec![s], ACTION_REDEEM, YES, Some(m), amt)));
    env.check_invariants();
}

#[test]
fn unregistered_market_cannot_trade() {
    let World { mut env, alice, m: _ } = world();
    let m2 = env.create_external_market(99, 86_400, 5_000, 1_000 * USDC);
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m2), 10 * USDC));
    // The record PDA does not exist: Anchor refuses the optional account.
    assert!(env.submit(&p).is_err());
    assert!(nullifiers_absent(&env, &p));
}

#[test]
fn market_timing_rules() {
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, YES, 20 * USDC);
    let end = env.markets[m].end_ts;
    // BUY / SELL after end_ts.
    env.set_time(end);
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    assert_veiled_err(env.submit(&p), VeiledError::MarketEnded);
    let s = shares_note(&env, alice, m, YES);
    let amt = env.notes[s].amount;
    let sell = env.prepare(&Spend::new(alice, vec![s], ACTION_SELL, YES, Some(m), amt));
    assert_veiled_err(env.submit(&sell), VeiledError::MarketEnded);
    // REDEEM before resolution.
    let red = env.prepare(&Spend::new(alice, vec![s], ACTION_REDEEM, YES, Some(m), amt));
    assert_veiled_err(env.submit(&red), VeiledError::NotResolved);
    ok(env.resolve_external(m, YES));
    // SELL after resolution: MarketResolved (checked before expiry).
    assert_veiled_err(env.submit(&sell), VeiledError::MarketResolved);
    ok(env.submit(&red));
    // After settlement BUY/SELL stay closed.
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    assert_veiled_err(env.submit(&p), VeiledError::MarketResolved);
    env.check_invariants();
}

#[test]
fn slippage_revert_leaves_no_nullifiers() {
    let World { mut env, alice, m } = world();
    let n = usdc_note(&env, alice);
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC);
    s.min_output = 1_000_000 * USDC;
    let p = env.prepare(&s);
    let pool0 = env.balance(&POOL_USDC_ADDRESS);
    let root0 = env.onchain_root();
    let f = assert_failed(env.submit(&p));
    assert!(f.has_log("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y failed"), "pm-AMM reverted: {:?}", f.err);
    assert!(nullifiers_absent(&env, &p));
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), pool0);
    assert_eq!(env.onchain_root(), root0);
    // The note is still spendable.
    let n = usdc_note(&env, alice);
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC)));
    // SELL with an impossible floor too.
    let sh = shares_note(&env, alice, m, YES);
    let mut s = Spend::new(alice, vec![sh], ACTION_SELL, YES, Some(m), env.notes[sh].amount);
    s.min_output = 1_000_000 * USDC;
    let p = env.prepare(&s);
    assert_failed(env.submit(&p));
    assert!(nullifiers_absent(&env, &p));
    env.check_invariants();
}

#[test]
fn sell_proceeds_must_cover_the_fee() {
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, YES, 20 * USDC);
    let sh = shares_note(&env, alice, m, YES);
    // A tiny sale whose USDC proceeds are below the fee (out_amount in shares > fee, proceeds < fee).
    let mut s = Spend::new(alice, vec![sh], ACTION_SELL, YES, Some(m), MIN_FEE + 1);
    s.fee = MIN_FEE;
    let p = env.prepare(&s);
    let r = env.submit(&p);
    let f = assert_failed(r);
    assert!(
        f.code() == Some(code_of(VeiledError::AmountTooSmall)) || f.has_log("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y failed"),
        "{:?}",
        f.err
    );
    assert!(nullifiers_absent(&env, &p));
}

#[test]
fn withdraw_only_to_the_origin_wallet() {
    let World { mut env, alice, m: _ } = world();
    let bob = env.new_wallet(0);
    let n = usdc_note(&env, alice);
    // Proof made out to Bob: valid proof (origin_out = origin(Alice)), but recipient Bob ≠ origin.
    let mut s = Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 10 * USDC);
    s.recipient = Some(env.wallets[bob].key());
    let p = env.prepare(&s);
    assert_eq!(p.args.origin_out, env.wallets[alice].origin());
    let bob_key = env.wallets[bob].key();
    let ixs = vec![env.attestation_ix(&bob_key, env.now() + 60), env.transact_ix(&p)];
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&ixs, &[&r]), VeiledError::WrongOrigin);
    // Claiming origin_out = origin(Bob) breaks the proof.
    let mut q = p.clone();
    q.args.origin_out = env.wallets[bob].origin();
    let ixs = vec![env.attestation_ix(&bob_key, env.now() + 60), env.transact_ix(&q)];
    assert_veiled_err(env.send(&ixs, &[&r]), VeiledError::InvalidProof);
    assert!(nullifiers_absent(&env, &p));
}

#[test]
fn withdraw_needs_screening_and_the_recipient_ata() {
    let World { mut env, alice, m: _ } = world();
    let n = usdc_note(&env, alice);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 10 * USDC));
    let key = env.wallets[alice].key();
    let r = env.relayer.insecure_clone();
    // No attestation.
    let ix = env.transact_ix(&p);
    assert_veiled_err(env.send(&[ix.clone()], &[&r]), VeiledError::MissingAttestation);
    // No instructions sysvar passed.
    let mut acc = env.transact_accounts(&p);
    acc.instructions = None;
    let ix2 = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    let att = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(env.send(&[att.clone(), ix2], &[&r]), VeiledError::MissingAttestation);
    // Attestation for someone else / expired / by a rogue key.
    let other = Keypair::new().pubkey();
    assert_veiled_err(env.send(&[env.attestation_ix(&other, env.now() + 60), ix.clone()], &[&r]), VeiledError::AttestationSubjectMismatch);
    assert_veiled_err(env.send(&[env.attestation_ix(&key, env.now() - 1), ix.clone()], &[&r]), VeiledError::AttestationExpired);
    let rogue = Keypair::new();
    let bad = env.attestation_ix_by(&rogue, &key, env.now() + 60, CLUSTER_LOCALNET);
    assert_veiled_err(env.send(&[bad, ix.clone()], &[&r]), VeiledError::BadAttestation);
    // A token account of Alice that is not her ATA.
    let side = Pubkey::new_unique();
    env.token_account_at(side, &key, 0);
    let mut acc = env.transact_accounts(&p);
    acc.recipient_usdc = Some(side);
    let ix3 = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[att.clone(), ix3], &[&r]), VeiledError::BadTokenAccount);
    // Pool USDC as the "recipient account".
    let mut acc = env.transact_accounts(&p);
    acc.recipient_usdc = Some(POOL_USDC_ADDRESS);
    let ix4 = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[att.clone(), ix4], &[&r]), VeiledError::BadTokenAccount);
    assert!(nullifiers_absent(&env, &p));
    ok(env.submit(&p));
}

#[test]
fn withdraw_works_while_deposits_are_paused() {
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, YES, 20 * USDC);
    let g = env.guardian.insecure_clone();
    ok(env.set_paused(&g, true));
    // Trades and withdrawals are never pausable.
    let sh = shares_note(&env, alice, m, YES);
    let amt = env.notes[sh].amount / 2;
    ok(env.spend(&Spend::new(alice, vec![sh], ACTION_SELL, YES, Some(m), amt)));
    let n = usdc_note(&env, alice);
    let amt = env.notes[n].amount;
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, amt)));
    env.check_invariants();
}

#[test]
fn redeem_losing_side_and_wrong_side_claims() {
    let World { mut env, alice, m } = world();
    buy(&mut env, alice, m, NO, 20 * USDC);
    env.set_time(env.markets[m].end_ts);
    ok(env.resolve_external(m, YES));
    ok(env.settle(m));
    let sh = shares_note(&env, alice, m, NO);
    let amt = env.notes[sh].amount;
    let p = env.prepare(&Spend::new(alice, vec![sh], ACTION_REDEEM, NO, Some(m), amt));
    assert_veiled_err(env.submit(&p), VeiledError::LosingSide);
    // Claiming the NO note is a YES note: the program rebuilds sub from args.side, the proof fails.
    let mut q = p.clone();
    q.args.side = YES;
    assert_veiled_err(env.submit(&q), VeiledError::InvalidProof);
    assert!(nullifiers_absent(&env, &p));
    env.check_invariants();
}

#[test]
fn two_wallets_cannot_spend_each_others_notes() {
    let World { mut env, alice, m: _ } = world();
    let bob = env.new_wallet(1_000 * USDC);
    let n = usdc_note(&env, alice);
    // Bob's spending key on Alice's note: the prover itself refuses (leaf mismatch), so build Bob's proof over his
    // own deposit and then point the transaction at Alice's note via a forged change: covered by the circuit.
    let m_note = env.deposit(bob, 5 * USDC).unwrap();
    let p = env.prepare(&Spend::new(bob, vec![m_note], ACTION_WITHDRAW, 0, None, 5 * USDC));
    // Bob withdraws to Alice's wallet: WrongOrigin.
    let mut q = p.clone();
    q.args.recipient = env.wallets[alice].key();
    let alice_key = env.wallets[alice].key();
    let ixs = vec![env.attestation_ix(&alice_key, env.now() + 60), env.transact_ix(&q)];
    let r = env.relayer.insecure_clone();
    let res = env.send(&ixs, &[&r]);
    assert!(matches!(&res, Err(e) if e.code() == Some(code_of(VeiledError::WrongOrigin))), "{:?}", res.err());
    let _ = n;
    ok(env.submit(&p));
}

#[test]
fn event_instruction_cannot_be_forged() {
    // The indexer trusts Deposited / Leaves / Withdrawn / Settled only as veiled → veiled self-CPIs; a direct call with
    // the event tag must fail unless the event authority PDA signs, which only the program can do.
    let World { mut env, alice: _, m: _ } = world();
    let mut data = anchor_lang::event::EVENT_IX_TAG_LE.to_vec();
    data.extend_from_slice(events::Leaves::DISCRIMINATOR);
    data.extend_from_slice(&[0u8; 300]);
    let r = env.relayer.insecure_clone();
    let ix = Instruction { program_id: VEILED, accounts: vec![AccountMeta::new_readonly(EVENT_AUTHORITY, false)], data: data.clone() };
    assert_code(env.send(&[ix], &[&r]), 2002); // ConstraintSigner
    let fake = Keypair::new();
    let ix = Instruction { program_id: VEILED, accounts: vec![AccountMeta::new_readonly(fake.pubkey(), true)], data };
    assert_code(env.send(&[ix], &[&r, &fake]), 2006); // ConstraintSeeds
    assert_eq!(EVENT_AUTHORITY, Pubkey::find_program_address(&[b"__event_authority"], &VEILED).0);
}
