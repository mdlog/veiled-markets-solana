//! deposit: origin binding, screening attestation (A1, I-01), caps (A2, F-06 live TVL, min_deposit), pause (A4).
use veiled_tests::*;

fn setup() -> (Env, usize) {
    let mut env = Env::new();
    let w = env.new_wallet(100_000 * USDC);
    (env, w)
}

/// A deposit transaction with a custom attestation instruction list in front.
fn deposit_with_pre(env: &mut Env, w: usize, amount: u64, pre: Vec<Instruction>) -> Res {
    let key = env.wallets[w].key();
    let inner = env.wallets[w].inner(&random_field());
    let mut ixs = pre;
    ixs.push(env.deposit_ix(&key, env.wallet_usdc(w), amount, inner, vec![7; MEMO_BYTES]));
    let kp = env.wallets[w].kp.insecure_clone();
    env.send(&ixs, &[&kp])
}

#[test]
fn deposit_binds_origin_and_inserts_pair() {
    let (mut env, w) = setup();
    let (i, sent) = env.deposit_with(w, 250 * USDC, random_field()).unwrap();
    assert_eq!((env.notes[i].tree, env.notes[i].index), (0, 0));
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 250 * USDC);
    assert_eq!(env.balance(&env.wallet_usdc(w)), (100_000 - 250) * USDC);
    let d = Depositor::try_deserialize(&mut env.svm.get_account(&depositor_pda(&env.wallets[w].key())).unwrap().data.as_slice()).unwrap();
    assert_eq!((d.window_start, d.amount_in_window), (T0, 250 * USDC));
    let ev = &cpi_events::<events::Deposited>(&sent)[0];
    assert_eq!(ev.tree, 0);
    assert_eq!(ev.depositor, env.wallets[w].key());
    assert_eq!(ev.memo.len(), MEMO_BYTES);
    // Second deposit lands at index 2 (pairs).
    let j = env.deposit(w, USDC).unwrap();
    assert_eq!(env.notes[j].index, 2);
    env.check_invariants();
    println!("CU deposit: {:?}", sent.cu);
}

#[test]
fn deposit_matches_fixture_commitment() {
    // Fixture D1_alice: the program's commitment for (amount, inner, depositor) equals A's.
    let f = fixtures();
    let mut env = Env::new();
    let alice = fixture_wallet(&f, "alice");
    let w = env.add_wallet(alice, 1_000 * USDC);
    for d in f["deposits"].as_array().unwrap().iter().filter(|d| d["wallet"] == "alice") {
        let amount: u64 = d["amount"].as_str().unwrap().parse().unwrap();
        let inner = h32(d["innerHex"].as_str().unwrap());
        let memo = hex::decode(d["memoHex"].as_str().unwrap()).unwrap();
        let key = env.wallets[w].key();
        let att = env.attestation_ix(&key, env.now() + 60);
        let ix = env.deposit_ix(&key, env.wallet_usdc(w), amount, inner, memo);
        let kp = env.wallets[w].kp.insecure_clone();
        let sent = ok(env.send(&[att, ix], &[&kp]));
        let ev = &cpi_events::<events::Deposited>(&sent)[0];
        assert_eq!(hex::encode(ev.commitment), d["commitmentHex"].as_str().unwrap(), "{}", d["name"]);
        return;
    }
    panic!("no alice deposit in fixtures");
}

#[test]
fn deposit_amount_and_memo_limits() {
    let (mut env, w) = setup();
    let key = env.wallets[w].key();
    let a = env.attestation_ix(&key, env.now() + 60);
    // min_deposit (1 USDC by default) stops dust inserts (F-02 / F-03).
    assert_veiled_err(deposit_with_pre(&mut env, w, 0, vec![a.clone()]), VeiledError::AmountTooSmall);
    assert_veiled_err(deposit_with_pre(&mut env, w, MIN_DEPOSIT - 1, vec![a.clone()]), VeiledError::AmountTooSmall);
    ok(deposit_with_pre(&mut env, w, MIN_DEPOSIT, vec![a.clone()]));
    assert_veiled_err(deposit_with_pre(&mut env, w, MAX_DEPOSIT + 1, vec![a.clone()]), VeiledError::BadDepositAmount);
    ok(deposit_with_pre(&mut env, w, MAX_DEPOSIT, vec![a.clone()]));
    // memo > 96 bytes
    let inner = env.wallets[w].inner(&random_field());
    let ix = env.deposit_ix(&key, env.wallet_usdc(w), USDC, inner, vec![0; MAX_MEMO + 1]);
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[a.clone(), ix], &[&kp]), VeiledError::MemoTooLong);
    // inner must be a field element
    let ix = env.deposit_ix(&key, env.wallet_usdc(w), USDC, [0xff; 32], vec![]);
    assert_veiled_err(env.send(&[a, ix], &[&kp]), VeiledError::NotAFieldElement);
}

#[test]
fn deposit_source_must_be_the_depositors_usdc() {
    let (mut env, w) = setup();
    let other = env.new_wallet(1_000 * USDC);
    let key = env.wallets[w].key();
    let a = env.attestation_ix(&key, env.now() + 60);
    let inner = env.wallets[w].inner(&random_field());
    // Someone else's USDC account.
    let ix = env.deposit_ix(&key, env.wallet_usdc(other), USDC, inner, vec![]);
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[a.clone(), ix], &[&kp]), VeiledError::BadTokenAccount);
    // The depositor's account of another mint.
    let fake_mint = Pubkey::new_unique();
    env.put(fake_mint, mint_data(&key, 0, 6), TOKEN_PROGRAM_ID);
    let acc = Pubkey::new_unique();
    env.token_account_of(acc, &fake_mint, &key, 1_000 * USDC);
    let ix = env.deposit_ix(&key, acc, USDC, inner, vec![]);
    assert_veiled_err(env.send(&[a, ix], &[&kp]), VeiledError::BadTokenAccount);
}

#[test]
fn wallet_cap_per_24h_window() {
    let (mut env, w) = setup();
    for _ in 0..2 {
        env.deposit(w, MAX_DEPOSIT).unwrap();
    }
    // 20k deposited; cap 25k.
    let over = WALLET_CAP - 2 * MAX_DEPOSIT + 1;
    let key = env.wallets[w].key();
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w, over, vec![a]), VeiledError::WalletCapExceeded);
    env.deposit(w, over - 1).unwrap();
    // Still inside the window a minute before it ends.
    env.set_time(T0 + WINDOW_SECS - 1);
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w, MIN_DEPOSIT, vec![a]), VeiledError::WalletCapExceeded);
    // The window resets after 24 h.
    env.set_time(T0 + WINDOW_SECS);
    env.deposit(w, MAX_DEPOSIT).unwrap();
    let d = Depositor::try_deserialize(&mut env.svm.get_account(&depositor_pda(&key)).unwrap().data.as_slice()).unwrap();
    assert_eq!((d.window_start, d.amount_in_window), (T0 + WINDOW_SECS, MAX_DEPOSIT));
    // Caps are per wallet.
    let w2 = env.new_wallet(100_000 * USDC);
    env.deposit(w2, MAX_DEPOSIT).unwrap();
    env.check_invariants();
}

#[test]
fn tvl_cap_is_checked_against_the_live_pool_balance() {
    // F-06: the cap compares Pool USDC's actual balance + amount with tvl_cap (no drifting counter).
    let (mut env, w) = setup();
    let admin = env.admin.insecure_clone();
    ok(env.update_config(&admin, veiled::ConfigUpdate { tvl_cap: Some(15 * USDC), ..Default::default() }, None));
    env.deposit(w, 10 * USDC).unwrap();
    let w2 = env.new_wallet(100 * USDC);
    let key = env.wallets[w2].key();
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w2, 5 * USDC + 1, vec![a]), VeiledError::TvlCapExceeded);
    env.deposit(w2, 5 * USDC).unwrap();
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 15 * USDC);
    // Value leaving the pool frees room at once: withdrawing a 5 USDC note (amount + fee leave the pool) lets 5 USDC in.
    let n = env.unspent(w2, (KIND_BALANCE, USDC_ASSET, 0))[0];
    ok(env.spend(&Spend::new(w2, vec![n], ACTION_WITHDRAW, 0, None, 5 * USDC)));
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 10 * USDC);
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w2, 5 * USDC + 1, vec![a]), VeiledError::TvlCapExceeded);
    env.deposit(w2, 5 * USDC).unwrap();
    // USDC sent to the pool outside a deposit counts too: the cap bounds what the pool actually holds.
    env.mint_usdc(&POOL_USDC_ADDRESS, USDC);
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w2, MIN_DEPOSIT, vec![a]), VeiledError::TvlCapExceeded);
}

#[test]
fn paused_deposits_are_rejected_then_resume() {
    let (mut env, w) = setup();
    let g = env.guardian.insecure_clone();
    ok(env.set_paused(&g, true));
    let key = env.wallets[w].key();
    let a = env.attestation_ix(&key, env.now() + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::DepositsPaused);
    ok(env.set_paused(&g, false));
    env.deposit(w, USDC).unwrap();
}

#[test]
fn attestation_is_required_and_checked() {
    let (mut env, w) = setup();
    let key = env.wallets[w].key();
    let now = env.now();

    // Missing entirely.
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![]), VeiledError::MissingAttestation);

    // For another address.
    let other = Keypair::new().pubkey();
    let a = env.attestation_ix(&other, now + 60);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::AttestationSubjectMismatch);

    // For another cluster.
    let s = env.screener.insecure_clone();
    let a = env.attestation_ix_by(&s, &key, now + 60, CLUSTER_DEVNET);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::AttestationSubjectMismatch);

    // Signed by a key that is not the screening signer (a valid signature, so the precompile passes).
    let rogue = Keypair::new();
    let a = env.attestation_ix_by(&rogue, &key, now + 60, CLUSTER_LOCALNET);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);

    // Expired / too long-lived.
    let a = env.attestation_ix(&key, now - 1);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::AttestationExpired);
    let a = env.attestation_ix(&key, now + ATTEST_TTL + 1);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::AttestationTooLong);
    let a = env.attestation_ix(&key, now);
    ok(deposit_with_pre(&mut env, w, USDC, vec![a]));

    // Forged: the screener's pubkey with a bad signature. The Ed25519 precompile fails the whole transaction.
    let mut a = env.attestation_ix(&key, now + 60);
    a.data[48] ^= 1;
    let f = assert_failed(deposit_with_pre(&mut env, w, USDC, vec![a]));
    assert!(matches!(f.err, TransactionError::InstructionError(1, _)), "precompile rejects: {:?}", f.err);

    // Not immediately before: an unrelated instruction in between.
    let a = env.attestation_ix(&key, now + 60);
    let between = Instruction {
        program_id: Pubkey::from_str_const("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
        accounts: vec![],
        data: b"between".to_vec(),
    };
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a.clone(), between]), VeiledError::MissingAttestation);

    // Placed after the deposit instead of before.
    let inner = env.wallets[w].inner(&random_field());
    let ix = env.deposit_ix(&key, env.wallet_usdc(w), USDC, inner, vec![]);
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[ix, a.clone()], &[&kp]), VeiledError::MissingAttestation);
}

#[test]
fn attestation_offsets_must_point_into_the_ed25519_instruction() {
    let (mut env, w) = setup();
    let key = env.wallets[w].key();
    let now = env.now();
    let good = env.attestation_ix(&key, now + 60);

    // Two signatures in one instruction.
    let mut two = good.clone();
    two.data[0] = 2;
    assert_failed(deposit_with_pre(&mut env, w, USDC, vec![two]));

    // The signed message read from another instruction (here: the deposit's own memo bytes). The precompile is
    // satisfied, but what it verified is not inside the Ed25519 instruction, so the program rejects it.
    let msg = screen_message(&key, now + 60, CLUSTER_LOCALNET);
    let sig: [u8; 64] = env.screener.sign_message(&msg).into();
    let mut d = vec![1u8, 0];
    // tx: [compute budget (0), ed25519 (1), deposit (2)]; deposit data = disc 8 | amount 8 | inner 32 | len 4 | memo
    for v in [48u16, u16::MAX, 16, u16::MAX, 52, msg.len() as u16, 2] {
        d.extend_from_slice(&v.to_le_bytes());
    }
    d.extend_from_slice(env.screener.pubkey().as_ref());
    d.extend_from_slice(&sig);
    let ed = Instruction { program_id: ED25519_PROGRAM_ID, accounts: vec![], data: d };
    let inner = env.wallets[w].inner(&random_field());
    let dep = env.deposit_ix(&key, env.wallet_usdc(w), USDC, inner, msg.clone());
    assert_eq!(&dep.data[52..52 + msg.len()], msg.as_slice());
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[ed, dep], &[&kp]), VeiledError::BadAttestation);

    // A message of the wrong length.
    let long = [msg.clone(), vec![0]].concat();
    let sig: [u8; 64] = env.screener.sign_message(&long).into();
    let a = ed25519_ix(&env.screener.pubkey(), &sig, &long);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);

    // Wrong domain.
    let mut bad = msg.clone();
    bad[0] ^= 1;
    let sig: [u8; 64] = env.screener.sign_message(&bad).into();
    let a = ed25519_ix(&env.screener.pubkey(), &sig, &bad);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);

    // I-01: an attestation for another program (same signer, subject, expiry and cluster) is not valid here.
    let mut other_program = msg.clone();
    other_program[16..48].copy_from_slice(Pubkey::new_unique().as_ref());
    let sig: [u8; 64] = env.screener.sign_message(&other_program).into();
    let a = ed25519_ix(&env.screener.pubkey(), &sig, &other_program);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::AttestationSubjectMismatch);
    // The pre-review 57-byte message (no program id) is rejected.
    let mut legacy = SCREEN_DOMAIN.to_vec();
    legacy.extend_from_slice(key.as_ref());
    legacy.extend_from_slice(&(now + 60).to_le_bytes());
    legacy.push(CLUSTER_LOCALNET);
    assert_eq!((legacy.len(), msg.len()), (57, 89));
    let sig: [u8; 64] = env.screener.sign_message(&legacy).into();
    let a = ed25519_ix(&env.screener.pubkey(), &sig, &legacy);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);

    ok(deposit_with_pre(&mut env, w, USDC, vec![good]));
}

#[test]
fn signer_rotation_accepts_both_signers_until_applied() {
    // F-04 (localnet: CONFIG_TIMELOCK 0, so apply may follow at once; the delay itself is tested in admin.rs).
    let (mut env, w) = setup();
    let key = env.wallets[w].key();
    let admin = env.admin.insecure_clone();
    let new_screener = Keypair::new();
    ok(env.propose_config(&admin, veiled::TimelockedUpdate { screening_signer: Some(new_screener.pubkey()), ..Default::default() }));
    assert_eq!(env.config().screening_signer, env.screener.pubkey(), "proposal alone changes nothing");
    let old = env.attestation_ix(&key, env.now() + 60);
    ok(deposit_with_pre(&mut env, w, USDC, vec![old.clone()]));
    let fresh = env.attestation_ix_by(&new_screener, &key, env.now() + 60, CLUSTER_LOCALNET);
    ok(deposit_with_pre(&mut env, w, USDC, vec![fresh.clone()]));
    // A third key is still rejected while the rotation is pending.
    let rogue = Keypair::new();
    let a = env.attestation_ix_by(&rogue, &key, env.now() + 60, CLUSTER_LOCALNET);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);
    ok(env.apply_config(&admin));
    assert_eq!(env.config().screening_signer, new_screener.pubkey());
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![old]), VeiledError::BadAttestation);
    ok(deposit_with_pre(&mut env, w, USDC, vec![fresh]));
    // A cancelled rotation stops accepting the proposed key.
    let next = Keypair::new();
    ok(env.propose_config(&admin, veiled::TimelockedUpdate { screening_signer: Some(next.pubkey()), ..Default::default() }));
    ok(env.cancel_config(&admin));
    let a = env.attestation_ix_by(&next, &key, env.now() + 60, CLUSTER_LOCALNET);
    assert_veiled_err(deposit_with_pre(&mut env, w, USDC, vec![a]), VeiledError::BadAttestation);
}
