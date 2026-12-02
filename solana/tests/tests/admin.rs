//! initialize, update_config, the config timelock (F-04), two-step admin transfer, guardian pause, market listing,
//! treasury withdrawal.
use veiled_tests::*;

#[test]
fn constants_match_runtime_ids() {
    assert_eq!(TOKEN_PROGRAM_ID.to_string(), "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    assert_eq!(ED25519_PROGRAM_ID, Pubkey::from_str_const("Ed25519SigVerify111111111111111111111111111"));
    assert_eq!(INSTRUCTIONS_SYSVAR_ID, Pubkey::from_str_const("Sysvar1nstructions1111111111111111111111111"));
    assert_eq!(ATA_PROGRAM_ID, Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"));
    assert_eq!(VEILED.to_string(), "DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i");
    // The compile-time PDAs equal the runtime derivation.
    for (seed, addr) in [
        (CONFIG_SEED, CONFIG_ADDRESS),
        (AUTHORITY_SEED, AUTHORITY_ADDRESS),
        (POOL_USDC_SEED, POOL_USDC_ADDRESS),
        (TREASURY_SEED, TREASURY_ADDRESS),
    ] {
        assert_eq!(pda(&[seed], &VEILED), addr);
    }
    let (_, b) = Pubkey::find_program_address(&[AUTHORITY_SEED], &VEILED);
    assert_eq!(b, AUTHORITY_BUMP);
    // The multi-party ceremony key (circuits/ceremony/transcript.json) replaced the single-contributor dev key.
    assert_eq!(veiled::vk::SETUP_LEVEL, "ceremony");
    // Trees: ["tree", id u32 LE], 66,880 bytes, created in 7 steps of 10,240.
    assert_eq!(tree_pda(1), Pubkey::find_program_address(&[b"tree", &[1, 0, 0, 0]], &VEILED).0);
    assert_eq!((TREE_ACCOUNT_SIZE, TREE_ACCOUNT_BYTES as usize, ROOT_HISTORY as usize), (66_880, 66_880, ROOTS));
    assert_eq!(TREE_ACCOUNT_SIZE.div_ceil(TREE_GROWTH_STEP), 7);
    assert_eq!((MAX_FEE_CEILING, MAX_VALID_FOR, MIN_ATTESTATION_TTL), (1_000_000, 3_600, 300));
    assert_eq!(SCREEN_MSG_LEN, 89);
}

#[test]
fn config_timelock_per_cluster() {
    assert_eq!(config_timelock(CLUSTER_LOCALNET), 0);
    assert_eq!(config_timelock(CLUSTER_DEVNET), 600);
    assert_eq!(config_timelock(CLUSTER_MAINNET), 72 * 3_600);
}

#[test]
fn initialize_creates_config_and_pool_accounts_then_tree_0() {
    let mut env = Env::boot();
    let p = env.default_params();
    ok(env.initialize(p));
    let c = env.config();
    assert_eq!(c.version, CONFIG_VERSION);
    assert_eq!(c.cluster, CLUSTER_LOCALNET);
    assert_eq!(c.admin, env.admin.pubkey());
    assert_eq!(c.guardian, env.guardian.pubkey());
    assert_eq!(c.screening_signer, env.screener.pubkey());
    assert_eq!(c.usdc_mint, env.usdc);
    assert_eq!(c.dao_usdc, env.dao_usdc);
    assert_eq!(c.pmamm_program, PM_AMM);
    assert_eq!((c.pool_usdc, c.treasury_usdc, c.authority), (POOL_USDC_ADDRESS, TREASURY_ADDRESS, AUTHORITY_ADDRESS));
    assert_eq!((c.min_fee, c.max_fee, c.min_deposit, c.max_deposit), (MIN_FEE, MAX_FEE, MIN_DEPOSIT, MAX_DEPOSIT));
    assert_eq!((c.wallet_cap_24h, c.tvl_cap, c.max_buy_bps, c.attestation_max_ttl), (WALLET_CAP, TVL_CAP, MAX_BUY_BPS, ATTEST_TTL));
    assert_eq!((c.active_tree, c.pending_eta, c.pending.clone()), (0, 0, veiled::TimelockedUpdate::default()));
    assert!(!c.deposits_paused);
    for k in [POOL_USDC_ADDRESS, TREASURY_ADDRESS] {
        let a = env.svm.get_account(&k).unwrap();
        assert_eq!(a.owner, TOKEN_PROGRAM_ID);
        assert_eq!(&a.data[..32], env.usdc.as_ref());
        assert_eq!(&a.data[32..64], AUTHORITY_ADDRESS.as_ref(), "owned by the Authority PDA");
    }
    // No tree yet: deposits fail until anyone runs advance_tree(0).
    assert!(!env.exists(&tree_pda(0)));
    let w = env.new_wallet(10 * USDC);
    assert!(env.deposit(w, USDC).is_err());
    ok(env.advance_tree(0));
    // Empty tree root = zeros[20]; the host mirror agrees.
    assert_eq!(env.onchain_root(), tree_root(&[]));
    let t = env.tree();
    assert_eq!((t.id, t.next_index), (0, 0));
    env.deposit(w, USDC).unwrap();
}

#[test]
fn initialize_only_by_upgrade_authority() {
    let mut env = Env::boot();
    let intruder = Keypair::new();
    env.svm.airdrop(&intruder.pubkey(), 10_000_000_000).unwrap();
    let ix = env.initialize_ix(&intruder.pubkey(), env.default_params());
    assert_veiled_err(env.send(&[ix], &[&intruder]), VeiledError::NotUpgradeAuthority);
    // A program whose upgrade authority was removed cannot be initialized either.
    let mut env2 = Env::boot();
    let pd = pda(&[VEILED.as_ref()], &LOADER_V3);
    let mut a = env2.svm.get_account(&pd).unwrap();
    a.data[12] = 0;
    a.data.drain(13..45);
    env2.svm.set_account(pd, a).unwrap();
    let p = env2.default_params();
    assert_veiled_err(env2.initialize(p), VeiledError::NotUpgradeAuthority);
}

#[test]
fn initialize_once() {
    let mut env = Env::new();
    let p = env.default_params();
    assert!(env.initialize(p).is_err());
}

#[test]
fn setup_level_gates_the_cluster() {
    // The installed key is the ceremony key, which allows every cluster; the dev "single-contributor" level
    // allowed localnet and devnet only (ARCHITECTURE §12). The pure rule below covers every level.
    assert_eq!(veiled::vk::SETUP_LEVEL, "ceremony");
    let mut env = Env::boot();
    let mut p = env.default_params();
    p.cluster = 9;
    assert_veiled_err(env.initialize(p.clone()), VeiledError::BadConfig);
    p.cluster = CLUSTER_DEVNET;
    ok(env.initialize(p));
    assert_eq!(env.config().cluster, CLUSTER_DEVNET);
    // The pure rule, for every level.
    use veiled::crypto::setup_allows_cluster as allows;
    assert!(allows("local-insecure", false, CLUSTER_LOCALNET) && !allows("local-insecure", false, CLUSTER_DEVNET));
    assert!(!allows("local-insecure", false, CLUSTER_MAINNET));
    assert!(allows("single-contributor", false, CLUSTER_DEVNET) && !allows("single-contributor", false, CLUSTER_MAINNET));
    assert!(allows("ceremony", false, CLUSTER_MAINNET) && allows("ceremony", false, CLUSTER_DEVNET));
    assert!(!allows("ceremony", true, CLUSTER_DEVNET), "an insecure test key is localnet-only whatever its label");
    assert!(!allows("unknown", false, CLUSTER_LOCALNET));
}

#[test]
fn initialize_rejects_bad_params() {
    let cases: Vec<(&str, Box<dyn Fn(&mut veiled::InitializeParams)>)> = vec![
        ("min_fee 0", Box::new(|p| p.min_fee = 0)),
        ("min_fee > max_fee", Box::new(|p| p.min_fee = p.max_fee + 1)),
        ("max_fee > ceiling", Box::new(|p| p.max_fee = MAX_FEE_CEILING + 1)),
        ("min_fee u64::MAX", Box::new(|p| p.min_fee = u64::MAX)),
        ("min_deposit 0", Box::new(|p| p.min_deposit = 0)),
        ("min_deposit > max_deposit", Box::new(|p| p.min_deposit = p.max_deposit + 1)),
        ("max_buy_bps 0", Box::new(|p| p.max_buy_bps = 0)),
        ("max_buy_bps > 100%", Box::new(|p| p.max_buy_bps = 10_001)),
        ("ttl < 300 s", Box::new(|p| p.attestation_max_ttl = MIN_ATTESTATION_TTL - 1)),
        ("max_deposit 0", Box::new(|p| p.max_deposit = 0)),
        ("wallet cap 0", Box::new(|p| p.wallet_cap_24h = 0)),
        ("tvl cap 0", Box::new(|p| p.tvl_cap = 0)),
        ("ttl 0", Box::new(|p| p.attestation_max_ttl = 0)),
        ("ttl > 24h", Box::new(|p| p.attestation_max_ttl = MAX_ATTESTATION_TTL + 1)),
        ("no guardian", Box::new(|p| p.guardian = Pubkey::default())),
        ("no screener", Box::new(|p| p.screening_signer = Pubkey::default())),
    ];
    for (name, f) in cases {
        let mut env = Env::boot();
        let mut p = env.default_params();
        f(&mut p);
        let r = env.initialize(p);
        assert!(matches!(&r, Err(e) if e.code() == Some(code_of(VeiledError::BadConfig))), "{name}: {:?}", r.err());
    }
    // dao_usdc must be a USDC account of the pm-AMM DAO.
    let mut env = Env::boot();
    let fake = Pubkey::new_unique();
    let owner = Keypair::new().pubkey();
    env.token_account_at(fake, &owner, 0);
    env.dao_usdc = fake;
    let p = env.default_params();
    assert_veiled_err(env.initialize(p), VeiledError::BadConfig);
}

#[test]
fn update_config_admin_only_and_validated() {
    let mut env = Env::new();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let u = veiled::ConfigUpdate { max_deposit: Some(20 * USDC), ..Default::default() };
    assert_veiled_err(env.update_config(&stranger, u.clone(), None), VeiledError::NotAdmin);
    let g = env.guardian.insecure_clone();
    assert_veiled_err(env.update_config(&g, u.clone(), None), VeiledError::NotAdmin);

    // Immediate settings: caps, listing policy, guardian. (Fees, signer and TTL are timelocked: not in ConfigUpdate.)
    let admin = env.admin.insecure_clone();
    let sent = ok(env.update_config(
        &admin,
        veiled::ConfigUpdate {
            min_deposit: Some(2 * USDC),
            max_deposit: Some(5 * USDC),
            wallet_cap_24h: Some(7 * USDC),
            tvl_cap: Some(9 * USDC),
            max_buy_bps: Some(500),
            guardian: Some(stranger.pubkey()),
            dao_usdc: None,
        },
        None,
    ));
    assert_eq!(decode_events::<events::ConfigChanged>(&sent.meta.logs).len(), 6);
    let c = env.config();
    assert_eq!((c.min_deposit, c.max_deposit, c.wallet_cap_24h, c.tvl_cap), (2 * USDC, 5 * USDC, 7 * USDC, 9 * USDC));
    assert_eq!((c.max_buy_bps, c.guardian), (500, stranger.pubkey()));

    for bad in [
        veiled::ConfigUpdate { min_deposit: Some(0), ..Default::default() },
        veiled::ConfigUpdate { min_deposit: Some(5 * USDC + 1), ..Default::default() },
        veiled::ConfigUpdate { tvl_cap: Some(0), ..Default::default() },
        veiled::ConfigUpdate { max_buy_bps: Some(0), ..Default::default() },
        veiled::ConfigUpdate { max_buy_bps: Some(10_001), ..Default::default() },
        veiled::ConfigUpdate { guardian: Some(Pubkey::default()), ..Default::default() },
        // dao_usdc without the account
        veiled::ConfigUpdate { dao_usdc: Some(env.dao_usdc), ..Default::default() },
    ] {
        assert_veiled_err(env.update_config(&admin, bad, None), VeiledError::BadConfig);
    }
    // dao_usdc: must be a DAO-owned USDC account, and the account passed must be the one named.
    let other = Pubkey::new_unique();
    env.token_account_at(other, &PMAMM_DAO, 0);
    let not_dao = Pubkey::new_unique();
    env.token_account_at(not_dao, &stranger.pubkey(), 0);
    assert_veiled_err(
        env.update_config(&admin, veiled::ConfigUpdate { dao_usdc: Some(not_dao), ..Default::default() }, Some(not_dao)),
        VeiledError::BadConfig,
    );
    assert_veiled_err(
        env.update_config(&admin, veiled::ConfigUpdate { dao_usdc: Some(other), ..Default::default() }, Some(not_dao)),
        VeiledError::BadConfig,
    );
    ok(env.update_config(&admin, veiled::ConfigUpdate { dao_usdc: Some(other), ..Default::default() }, Some(other)));
    assert_eq!(env.config().dao_usdc, other);
}

#[test]
fn timelocked_settings_are_validated_and_admin_only() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let u = veiled::TimelockedUpdate { min_fee: Some(20_000), ..Default::default() };
    assert_veiled_err(env.propose_config(&stranger, u.clone()), VeiledError::NotAdmin);
    assert_veiled_err(env.apply_config(&admin), VeiledError::NoPendingConfig);
    assert_veiled_err(env.cancel_config(&admin), VeiledError::NoPendingConfig);
    // F-04: fees stay bounded (min_fee ≤ max_fee ≤ 1 USDC), the TTL ≥ 300 s, a signer is always set.
    for bad in [
        veiled::TimelockedUpdate::default(),
        veiled::TimelockedUpdate { min_fee: Some(u64::MAX), ..Default::default() },
        veiled::TimelockedUpdate { min_fee: Some(MAX_FEE + 1), ..Default::default() },
        veiled::TimelockedUpdate { min_fee: Some(0), ..Default::default() },
        veiled::TimelockedUpdate { max_fee: Some(MAX_FEE_CEILING + 1), ..Default::default() },
        veiled::TimelockedUpdate { max_fee: Some(MIN_FEE - 1), ..Default::default() },
        veiled::TimelockedUpdate { attestation_max_ttl: Some(MIN_ATTESTATION_TTL - 1), ..Default::default() },
        veiled::TimelockedUpdate { attestation_max_ttl: Some(MAX_ATTESTATION_TTL + 1), ..Default::default() },
        veiled::TimelockedUpdate { attestation_max_ttl: Some(-1), ..Default::default() },
        veiled::TimelockedUpdate { screening_signer: Some(Pubkey::default()), ..Default::default() },
    ] {
        assert_veiled_err(env.propose_config(&admin, bad), VeiledError::BadConfig);
    }
    let new_signer = Keypair::new().pubkey();
    let all = veiled::TimelockedUpdate {
        screening_signer: Some(new_signer),
        attestation_max_ttl: Some(MIN_ATTESTATION_TTL),
        min_fee: Some(MAX_FEE_CEILING),
        max_fee: Some(MAX_FEE_CEILING),
    };
    let sent = ok(env.propose_config(&admin, all.clone()));
    let ev = decode_events::<events::ConfigProposed>(&sent.meta.logs);
    assert_eq!((ev[0].update.clone(), ev[0].eta), (all.clone(), env.now()), "localnet: eta = now");
    assert_eq!((env.config().pending.clone(), env.config().min_fee), (all, MIN_FEE));
    assert_veiled_err(env.apply_config(&stranger), VeiledError::NotAdmin);
    assert_veiled_err(env.cancel_config(&stranger), VeiledError::NotAdmin);
    ok(env.apply_config(&admin));
    let c = env.config();
    assert_eq!((c.screening_signer, c.attestation_max_ttl, c.min_fee, c.max_fee), (new_signer, 300, MAX_FEE_CEILING, MAX_FEE_CEILING));
    assert_eq!((c.pending_eta, c.pending.clone()), (0, veiled::TimelockedUpdate::default()));
    assert_veiled_err(env.apply_config(&admin), VeiledError::NoPendingConfig);
    // Cancel drops a proposal.
    ok(env.propose_config(&admin, veiled::TimelockedUpdate { min_fee: Some(MIN_FEE), ..Default::default() }));
    ok(env.cancel_config(&admin));
    assert_veiled_err(env.apply_config(&admin), VeiledError::NoPendingConfig);
    assert_eq!(env.config().min_fee, MAX_FEE_CEILING);
}

#[test]
fn devnet_timelock_delays_signer_rotation_and_both_signers_work_meanwhile() {
    // F-04 on devnet (CONFIG_TIMELOCK 600 s): a rotation cannot cut off exits in flight; the old signer keeps working
    // until apply, and the new one works from the proposal on.
    let mut env = Env::boot();
    let mut p = env.default_params();
    p.cluster = CLUSTER_DEVNET;
    ok(env.initialize(p));
    env.cluster = CLUSTER_DEVNET;
    ok(env.advance_tree(0));
    let alice = env.new_wallet(1_000 * USDC);
    let n1 = env.deposit(alice, 100 * USDC).unwrap();
    let n2 = env.deposit(alice, 100 * USDC).unwrap();
    let admin = env.admin.insecure_clone();
    let new_screener = Keypair::new();
    let t0 = env.now();
    ok(env.propose_config(&admin, veiled::TimelockedUpdate { screening_signer: Some(new_screener.pubkey()), min_fee: Some(20_000), ..Default::default() }));
    assert_eq!(env.config().pending_eta, t0 + 600);
    assert_veiled_err(env.apply_config(&admin), VeiledError::TimelockNotExpired);
    env.set_time(t0 + 599);
    assert_veiled_err(env.apply_config(&admin), VeiledError::TimelockNotExpired);
    assert_eq!(env.config().min_fee, MIN_FEE, "fees are unchanged during the delay");

    // During the delay: an exit attested by the old signer, and one attested by the new signer, both succeed.
    let key = env.wallets[alice].key();
    let p1 = env.prepare(&Spend::new(alice, vec![n1], ACTION_WITHDRAW, 0, None, 100 * USDC));
    let att_old = env.attestation_ix(&key, env.now() + 60);
    let ix = env.transact_ix(&p1);
    ok(env.submit_ixs(&p1, &[att_old, ix]));
    let p2 = env.prepare(&Spend::new(alice, vec![n2], ACTION_WITHDRAW, 0, None, 100 * USDC));
    let att_new = env.attestation_ix_by(&new_screener, &key, env.now() + 60, CLUSTER_DEVNET);
    let ix = env.transact_ix(&p2);
    ok(env.submit_ixs(&p2, &[att_new, ix]));

    env.set_time(t0 + 600);
    ok(env.apply_config(&admin));
    let c = env.config();
    assert_eq!((c.screening_signer, c.min_fee, c.pending_eta), (new_screener.pubkey(), 20_000, 0));
    // After apply only the new signer is accepted.
    let w = env.new_wallet(10 * USDC);
    let wk = env.wallets[w].key();
    let old = env.attestation_ix(&wk, env.now() + 60);
    let ix = env.deposit_ix(&wk, env.wallet_usdc(w), USDC, random_field(), vec![]);
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[old, ix], &[&kp]), VeiledError::BadAttestation);
    // The new signer through the normal path (booked in the host mirror).
    env.screener = new_screener.insecure_clone();
    env.deposit(w, USDC).unwrap();
    env.check_invariants();
}

#[test]
fn mainnet_timelock_is_72_hours() {
    let mut env = Env::new();
    env.force_cluster(CLUSTER_MAINNET);
    let admin = env.admin.insecure_clone();
    let t0 = env.now();
    ok(env.propose_config(&admin, veiled::TimelockedUpdate { max_fee: Some(MAX_FEE_CEILING), ..Default::default() }));
    assert_eq!(env.config().pending_eta, t0 + 259_200);
    env.set_time(t0 + 259_199);
    assert_veiled_err(env.apply_config(&admin), VeiledError::TimelockNotExpired);
    env.set_time(t0 + 259_200);
    ok(env.apply_config(&admin));
    assert_eq!(env.config().max_fee, MAX_FEE_CEILING);
}

#[test]
fn admin_transfer_is_two_step() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let next = Keypair::new();
    let stranger = Keypair::new();
    for k in [&next, &stranger] {
        env.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
    }
    // Nothing pending: nobody can accept.
    assert_veiled_err(env.accept_admin(&next), VeiledError::NotPendingAdmin);
    assert_veiled_err(env.propose_admin(&stranger, stranger.pubkey()), VeiledError::NotAdmin);
    ok(env.propose_admin(&admin, next.pubkey()));
    assert_eq!(env.config().pending_admin, next.pubkey());
    assert_eq!(env.config().admin, admin.pubkey(), "proposal alone changes nothing");
    assert_veiled_err(env.accept_admin(&stranger), VeiledError::NotPendingAdmin);
    // Cancel, then accepting fails.
    ok(env.propose_admin(&admin, Pubkey::default()));
    assert_veiled_err(env.accept_admin(&next), VeiledError::NotPendingAdmin);
    ok(env.propose_admin(&admin, next.pubkey()));
    ok(env.accept_admin(&next));
    let c = env.config();
    assert_eq!((c.admin, c.pending_admin), (next.pubkey(), Pubkey::default()));
    // The old admin lost its rights.
    assert_veiled_err(env.set_paused(&admin, true).map(|s| s), VeiledError::NotGuardian);
    assert_veiled_err(env.update_config(&admin, veiled::ConfigUpdate::default(), None), VeiledError::NotAdmin);
    ok(env.update_config(&next, veiled::ConfigUpdate { max_deposit: Some(11 * USDC), ..Default::default() }, None));
    assert_veiled_err(env.propose_config(&admin, veiled::TimelockedUpdate { min_fee: Some(11_000), ..Default::default() }), VeiledError::NotAdmin);
    ok(env.propose_config(&next, veiled::TimelockedUpdate { min_fee: Some(11_000), ..Default::default() }));
}

#[test]
fn pause_by_guardian_or_admin_only() {
    let mut env = Env::new();
    let (g, a, s) = (env.guardian.insecure_clone(), env.admin.insecure_clone(), Keypair::new());
    env.svm.airdrop(&s.pubkey(), 1_000_000_000).unwrap();
    assert_veiled_err(env.set_paused(&s, true), VeiledError::NotGuardian);
    ok(env.set_paused(&g, true));
    assert!(env.config().deposits_paused);
    ok(env.set_paused(&a, false));
    assert!(!env.config().deposits_paused);
    ok(env.set_paused(&a, true));
    ok(env.set_paused(&g, false));
    assert!(!env.config().deposits_paused);
}

#[test]
fn market_listing_admin_only() {
    let mut env = Env::new();
    let m = env.create_external_market(11, 7 * 86_400, 5_000, 10_000 * USDC);
    ok(env.register(m));
    assert!(!env.record(&env.markets[m]).listed, "external markets register unlisted (F-05)");
    let (g, a) = (env.guardian.insecure_clone(), env.admin.insecure_clone());
    assert_veiled_err(env.set_listed(&g, m, true), VeiledError::NotAdmin);
    ok(env.set_listed(&a, m, true));
    assert!(env.record(&env.markets[m]).listed);
    assert_veiled_err(env.set_listed(&g, m, false), VeiledError::NotAdmin);
    ok(env.set_listed(&a, m, false));
    assert!(!env.record(&env.markets[m]).listed);
    ok(env.set_listed(&a, m, true));
    assert!(env.record(&env.markets[m]).listed);
}

#[test]
fn treasury_withdrawal() {
    let mut env = Env::new();
    env.mint_usdc(&TREASURY_ADDRESS, 50 * USDC);
    env.mint_usdc(&POOL_USDC_ADDRESS, 10 * USDC);
    let (a, g) = (env.admin.insecure_clone(), env.guardian.insecure_clone());
    let to = Pubkey::new_unique();
    env.token_account_at(to, &a.pubkey(), 0);
    assert_veiled_err(env.withdraw_treasury(&g, to, USDC), VeiledError::NotAdmin);
    assert_veiled_err(env.withdraw_treasury(&a, POOL_USDC_ADDRESS, USDC), VeiledError::BadDestination);
    assert_veiled_err(env.withdraw_treasury(&a, TREASURY_ADDRESS, USDC), VeiledError::BadDestination);
    assert_veiled_err(env.withdraw_treasury(&a, to, 0), VeiledError::BadConfig);
    assert!(env.withdraw_treasury(&a, to, 51 * USDC).is_err(), "more than the treasury holds");
    ok(env.withdraw_treasury(&a, to, 20 * USDC));
    assert_eq!(env.balance(&to), 20 * USDC);
    assert_eq!(env.balance(&TREASURY_ADDRESS), 30 * USDC);
    assert_eq!(env.balance(&POOL_USDC_ADDRESS), 10 * USDC, "pool untouched");
}
