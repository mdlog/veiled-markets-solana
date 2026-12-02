//! Regression tests for docs/solana/reviews/program-review-2026-12-02.md (independent review, 2 Dec 2026).
//! Each test replays a PoC of the review against the fixed program (ARCHITECTURE §12 "security review fixes") and
//! asserts that the attack now fails with the intended error, and that honest users are unaffected.
use veiled_tests::*;

fn usdc_notes(env: &Env, w: usize) -> Vec<usize> {
    env.unspent(w, (KIND_BALANCE, USDC_ASSET, 0))
}

/// A raw deposit that does not touch the host mirror (used once the mirror is deliberately out of sync).
fn raw_deposit(env: &mut Env, w: usize, amount: u64) -> Res {
    let key = env.wallets[w].key();
    let att = env.attestation_ix(&key, env.now() + 600);
    let ix = env.deposit_ix(&key, env.wallet_usdc(w), amount, random_field(), vec![]);
    let kp = env.wallets[w].kp.insecure_clone();
    env.send(&[att, ix], &[&kp])
}

// ------------------------------------------------------------------------------------------------ F-01

/// PoC: a BUY whose "relayer fee" (99 USDC, bound in extDataHash) pays an unscreened wallet. Fixed: the fee account
/// must be Treasury USDC (BadFeeRecipient) and the fee is at most max_fee ≤ 1 USDC (FeeTooHigh).
#[test]
fn f01_fee_cannot_move_value_to_another_wallet() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    env.deposit(alice, 100 * USDC).unwrap();
    let m = env.market(7);
    let mallory = Keypair::new();
    let mallory_usdc = Pubkey::new_unique();
    env.token_account_at(mallory_usdc, &mallory.pubkey(), 0);
    let payer = Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();
    let n = usdc_notes(&env, alice)[0];

    // The original attack: proof bound to Mallory's account, self-relayed.
    let mut s = Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 100 * USDC);
    s.fee = 99 * USDC;
    let p = env.prepare_to(&s, mallory_usdc);
    let mut acc = env.transact_accounts(&p);
    acc.relayer = payer.pubkey();
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[ix], &[&payer]), VeiledError::BadFeeRecipient);

    // Routed through Treasury instead, the fee is capped.
    let p = env.prepare(&s);
    let mut acc = env.transact_accounts(&p);
    acc.relayer = payer.pubkey();
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    assert_veiled_err(env.send(&[ix], &[&payer]), VeiledError::FeeTooHigh);
    assert_eq!(env.balance(&mallory_usdc), 0);
    assert!(!env.exists(&nullifier_pda(&p.nf1)));

    // Self-relaying is still allowed (the relayer is only the fee payer); the fee goes to Treasury.
    let t0 = env.balance(&TREASURY_ADDRESS);
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 10 * USDC));
    let mut acc = env.transact_accounts(&p);
    acc.relayer = payer.pubkey();
    let ix = env.transact_ix_with(p.nf1, p.nf2, p.args.clone(), acc);
    let sent = ok(env.send(&[ix], &[&payer]));
    env.book(&p, &sent);
    assert_eq!(env.balance(&TREASURY_ADDRESS) - t0, MIN_FEE);
    env.check_invariants();
}

/// PoC: WITHDRAW pays 1 micro-USDC to the screened origin and the rest as "fee" to an unscreened account. Fixed: same
/// two checks.
#[test]
fn f01b_withdraw_fee_cannot_skip_screening() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    env.deposit(alice, 50 * USDC).unwrap();
    let sink = Pubkey::new_unique();
    env.token_account_at(sink, &Keypair::new().pubkey(), 0);
    let n = usdc_notes(&env, alice)[0];
    let mut s = Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 50 * USDC);
    s.fee = 50 * USDC - 1;
    let p = env.prepare_to(&s, sink);
    assert_veiled_err(env.submit(&p), VeiledError::BadFeeRecipient);
    let p = env.prepare(&s);
    assert_veiled_err(env.submit(&p), VeiledError::FeeTooHigh);
    assert_eq!(env.balance(&sink), 0);
    // An honest full exit: everything but the (bounded) fee reaches the origin.
    s.fee = MIN_FEE;
    let before = env.balance(&env.wallet_usdc(alice));
    ok(env.spend(&s));
    assert_eq!(env.balance(&env.wallet_usdc(alice)) - before, 50 * USDC - MIN_FEE);
    env.check_invariants();
}

// ------------------------------------------------------------------------------------------------ F-02

/// PoC: a full tree (2^20 leaves) made every exit revert forever. Fixed: dust deposits are refused (min_deposit), and a
/// full tree only pauses inserts until anyone calls `advance_tree`; proofs reference their input tree, so the exit
/// proved before the rollover still lands, with its leaves in the new tree.
#[test]
fn f02_exits_still_work_after_the_tree_fills() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 100 * USDC).unwrap();
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 100 * USDC));
    let mallory = env.new_wallet(10 * USDC);
    // The dust primitive of the PoC (1 micro-USDC deposits) is gone.
    assert_veiled_err(raw_deposit(&mut env, mallory, 1), VeiledError::AmountTooSmall);

    // Fast-forward to a full tree: two leaves of room, filled by one more deposit.
    let mut t = env.tree();
    t.next_index = TREE_CAPACITY - 2;
    env.write_tree(&t);
    ok(raw_deposit(&mut env, mallory, MIN_DEPOSIT));
    assert_eq!(env.tree().next_index, TREE_CAPACITY);
    assert!(env.tree().knows_root(&p.args.root));
    // While full, inserts fail (nothing is spent: the nullifiers are not created).
    assert_veiled_err(env.submit(&p), VeiledError::TreeFull);
    assert_veiled_err(raw_deposit(&mut env, mallory, MIN_DEPOSIT), VeiledError::TreeFull);
    assert!(!env.exists(&nullifier_pda(&p.nf1)));

    // Anyone rolls over; the same proof (input tree 0) now succeeds and its leaves go into tree 1.
    let keeper = Keypair::new();
    env.svm.airdrop(&keeper.pubkey(), 2_000_000_000).unwrap();
    let ixs: Vec<Instruction> = (0..7).map(|_| env.advance_tree_ix(&keeper.pubkey(), 1)).collect();
    let sent = ok(env.send(&ixs, &[&keeper]));
    env.trees.push(vec![]);
    assert_eq!(decode_events::<events::TreeAdvanced>(&sent.meta.logs)[0].tree, 1);
    assert_eq!(env.active_tree(), 1);
    let before = env.balance(&env.wallet_usdc(alice));
    let sent = ok(env.submit(&p));
    assert_eq!(cpi_events::<events::Leaves>(&sent)[0].tree, 1);
    assert_eq!(env.balance(&env.wallet_usdc(alice)) - before, 100 * USDC - MIN_FEE);
    // Deposits resume in tree 1.
    let (_, sent) = env.deposit_with(mallory, MIN_DEPOSIT, random_field()).unwrap();
    assert_eq!(cpi_events::<events::Deposited>(&sent)[0].tree, 1);
}

// ------------------------------------------------------------------------------------------------ F-03

/// PoC: 128 dust deposits pushed a pending proof's root out of the 128-root ring. Fixed: 2048 roots per tree and
/// min_deposit. A burst of 300 deposits (more than twice the old ring) leaves a pending exit valid; flushing the
/// ring now takes 2048 inserts of at least 1 USDC each.
#[test]
fn f03_pending_exit_survives_a_deposit_burst() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 100 * USDC).unwrap();
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 100 * USDC));
    let mallory = env.new_wallet(1_000 * USDC);
    assert_veiled_err(raw_deposit(&mut env, mallory, MIN_DEPOSIT - 1), VeiledError::AmountTooSmall);
    let key = env.wallets[mallory].key();
    env.deposit(mallory, MIN_DEPOSIT).unwrap();
    let before = env.lamports(&key);
    for _ in 0..299 {
        env.deposit(mallory, MIN_DEPOSIT).unwrap();
    }
    let paid = before - env.lamports(&key);
    assert!(env.tree().knows_root(&p.args.root), "300 inserts later the root is still in the 2048-root history");
    ok(env.submit(&p));
    println!(
        "F-03: 299 deposits cost {paid} lamports + 299 USDC; flushing 2048 roots needs ≥ 2048 USDC of deposits and ≈ {:.4} SOL",
        paid as f64 * 2048.0 / 299.0 / 1e9
    );
    env.check_invariants();
}

/// The ring itself: a root is accepted until 2048 newer roots exist (host model of the on-chain Tree).
#[test]
fn f03_root_history_is_2048() {
    let mut t = host_tree(0, &[]);
    t.insert_pair(&fe(1), &fe(2)).unwrap();
    let first = t.roots[t.root_index as usize];
    for i in 0..(ROOTS as u64 - 1) {
        t.insert_pair(&fe(i + 3), &[0u8; 32]).unwrap();
    }
    assert!(t.knows_root(&first), "2047 newer roots: still known");
    t.insert_pair(&fe(9), &[0u8; 32]).unwrap();
    assert!(!t.knows_root(&first), "2048 newer roots: overwritten");
}

// ------------------------------------------------------------------------------------------------ F-04

/// PoC: the admin froze every exit with `min_fee = u64::MAX`, or by rotating the screening signer. Fixed: fees are
/// bounded (min_fee ≤ max_fee ≤ 1 USDC), and the signer, TTL and fees change only through a timelock during which
/// both signers are accepted (devnet: 600 s).
#[test]
fn f04_admin_cannot_freeze_withdrawals() {
    let mut env = Env::boot();
    let mut prm = env.default_params();
    prm.cluster = CLUSTER_DEVNET;
    ok(env.initialize(prm));
    env.cluster = CLUSTER_DEVNET;
    ok(env.advance_tree(0));
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 100 * USDC).unwrap();
    let admin = env.admin.insecure_clone();

    // 1. An unbounded fee floor cannot be set at all.
    assert_veiled_err(
        env.propose_config(&admin, veiled::TimelockedUpdate { min_fee: Some(u64::MAX), ..Default::default() }),
        VeiledError::BadConfig,
    );
    assert_veiled_err(
        env.propose_config(
            &admin,
            veiled::TimelockedUpdate { min_fee: Some(MAX_FEE_CEILING + 1), max_fee: Some(MAX_FEE_CEILING + 1), ..Default::default() },
        ),
        VeiledError::BadConfig,
    );
    // 2. A 1 s attestation TTL cannot be set either.
    assert_veiled_err(
        env.propose_config(&admin, veiled::TimelockedUpdate { attestation_max_ttl: Some(1), ..Default::default() }),
        VeiledError::BadConfig,
    );
    // 3. Rotating the screening signer to a dead key, with the highest allowed fee floor: nothing changes for the
    //    timelock's duration, and the exit goes through with the current signer.
    let dead = Keypair::new().pubkey();
    ok(env.propose_config(
        &admin,
        veiled::TimelockedUpdate {
            screening_signer: Some(dead),
            min_fee: Some(MAX_FEE_CEILING),
            max_fee: Some(MAX_FEE_CEILING),
            ..Default::default()
        },
    ));
    assert_veiled_err(env.apply_config(&admin), VeiledError::TimelockNotExpired);
    let before = env.balance(&env.wallet_usdc(alice));
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 100 * USDC)));
    assert_eq!(env.balance(&env.wallet_usdc(alice)) - before, 100 * USDC - MIN_FEE);
    // After the delay the worst the admin can do is the bounded fee.
    env.set_time(env.now() + config_timelock(CLUSTER_DEVNET));
    ok(env.apply_config(&admin));
    assert_eq!((env.config().min_fee, env.config().max_fee), (MAX_FEE_CEILING, MAX_FEE_CEILING));
}

// ------------------------------------------------------------------------------------------------ F-05

/// PoC: a creator-controlled thin market was BUY-able on registration; a 1,000 USDC private BUY into 100 USDC of
/// liquidity ended up with the creator. Fixed: external markets register unlisted (NotListed until the admin lists
/// them), and a BUY may spend at most max_buy_bps (10 %) of the market vault (BuyTooLarge).
#[test]
fn f05_thin_creator_market_cannot_absorb_a_large_buy() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let m = env.create_external_market(4242, 600, 5_000, 100 * USDC);
    let rr = Keypair::new();
    env.svm.airdrop(&rr.pubkey(), 10_000_000_000).unwrap();
    let ix = env.register_ix(&rr.pubkey(), &env.markets[m].clone());
    ok(env.send(&[ix], &[&rr]));
    let mk = env.markets[m].clone();
    assert!(!env.record(&mk).listed, "external markets register unlisted");
    let nn = usdc_notes(&env, alice)[0];
    let p = env.prepare(&Spend::new(alice, vec![nn], ACTION_BUY, YES, Some(m), 1_000 * USDC));
    assert_veiled_err(env.submit(&p), VeiledError::NotListed);

    // Even once listed, the BUY is capped at 10 % of the vault's 100 USDC.
    let a = env.admin.insecure_clone();
    ok(env.set_listed(&a, m, true));
    assert_veiled_err(env.submit(&p), VeiledError::BuyTooLarge);
    let vault = env.balance(&mk.vault);
    assert_eq!(vault, 100 * USDC);
    let cap = vault * MAX_BUY_BPS as u64 / 10_000;
    // amount_in = out_amount − fee: one micro-USDC over the cap fails, exactly the cap succeeds.
    let p = env.prepare(&Spend::new(alice, vec![nn], ACTION_BUY, YES, Some(m), cap + MIN_FEE + 1));
    assert_veiled_err(env.submit(&p), VeiledError::BuyTooLarge);
    let p = env.prepare(&Spend::new(alice, vec![nn], ACTION_BUY, YES, Some(m), cap + MIN_FEE));
    ok(env.submit(&p));
    env.check_invariants();
}

/// Curated markets (Authority-owned, admin-resolved) are listed at creation and capped the same way.
#[test]
fn f05_curated_markets_are_listed_and_capped() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    env.deposit(alice, 500 * USDC).unwrap();
    let m = env.curated_market(77, 3_600, 1_000 * USDC).unwrap();
    assert!(env.record(&env.markets[m]).listed);
    let n = usdc_notes(&env, alice)[0];
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 101 * USDC));
    assert_veiled_err(env.submit(&p), VeiledError::BuyTooLarge);
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 100 * USDC)));
    env.check_invariants();
}

// ------------------------------------------------------------------------------------------------ F-06

/// PoC: Config.tvl never decreased on losses, so the cap filled with value that no longer existed. Fixed: the cap is
/// checked against Pool USDC's live balance.
#[test]
fn f06_tvl_cap_follows_the_pool_balance() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    ok(env.update_config(&admin, veiled::ConfigUpdate { tvl_cap: Some(200 * USDC), ..Default::default() }, None));
    let alice = env.new_wallet(1_000 * USDC);
    env.deposit(alice, 200 * USDC).unwrap();
    // Market liquidity 2,000 USDC so a 200 USDC BUY is within 10 %.
    let m = env.create_external_market(7, 7 * 86_400, 5_000, 2_000 * USDC);
    ok(env.register(m));
    ok(env.set_listed(&admin, m, true));
    let n = usdc_notes(&env, alice)[0];
    ok(env.spend(&Spend::new(alice, vec![n], ACTION_BUY, YES, Some(m), 200 * USDC)));
    let mk = env.markets[m].clone();
    env.set_time(mk.end_ts);
    ok(env.resolve_external(m, NO));
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 0, "the pool lost everything");
    let bob = env.new_wallet(500 * USDC);
    env.deposit(bob, 200 * USDC).expect("the cap counts what the pool holds, not lost deposits");
    let key = env.wallets[bob].key();
    let att = env.attestation_ix(&key, env.now() + 60);
    let ix = env.deposit_ix(&key, env.wallet_usdc(bob), MIN_DEPOSIT, random_field(), vec![]);
    let kp = env.wallets[bob].kp.insecure_clone();
    assert_veiled_err(env.send(&[att, ix], &[&kp]), VeiledError::TvlCapExceeded);
}

// ------------------------------------------------------------------------------------------------ I-01 / I-07

/// I-01: the attestation message names this program, so a signature made for another deployment sharing the
/// screening key is refused (deposit.rs covers deposits; this is the WITHDRAW path).
#[test]
fn i01_attestation_for_another_program_is_rejected() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 10 * USDC).unwrap();
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 10 * USDC));
    let key = env.wallets[alice].key();
    let mut msg = screen_message(&key, env.now() + 60, CLUSTER_LOCALNET);
    msg[16..48].copy_from_slice(Pubkey::new_unique().as_ref());
    let sig: [u8; 64] = env.screener.sign_message(&msg).into();
    let att = ed25519_ix(&env.screener.pubkey(), &sig, &msg);
    let ix = env.transact_ix(&p);
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&[att, ix], &[&r]), VeiledError::AttestationSubjectMismatch);
    ok(env.submit(&p));
}

/// I-07: valid_until is bounded to now + MAX_VALID_FOR (transact.rs `valid_until_at_most_an_hour_ahead` covers
/// the boundary).
#[test]
fn i07_long_lived_proof_is_rejected() {
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 10 * USDC).unwrap();
    let mut s = Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 10 * USDC);
    s.valid_until = Some(env.now() + 30 * 86_400);
    let p = env.prepare(&s);
    assert_veiled_err(env.submit(&p), VeiledError::ValidityTooLong);
}
