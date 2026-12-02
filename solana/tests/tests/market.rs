//! register_market, curated create/resolve, settle.
use veiled_tests::*;

#[test]
fn register_external_market() {
    let mut env = Env::new();
    let m = env.create_external_market(21, 86_400, 4_000, 5_000 * USDC);
    let sent = ok(env.register(m));
    let mk = env.markets[m].clone();
    let r = env.record(&mk);
    assert_eq!((r.market, r.market_id, r.yes_mint, r.no_mint), (mk.key, 21, mk.yes_mint, mk.no_mint));
    assert_eq!((r.pool_yes, r.pool_no), (mk.pool_yes, mk.pool_no));
    // External markets register unlisted (§12 F-05): only the admin lists them.
    assert!(!r.curated && !r.listed && !r.settled && r.winning_side == 0);
    for (acc, mint) in [(mk.pool_yes, mk.yes_mint), (mk.pool_no, mk.no_mint)] {
        let a = env.svm.get_account(&acc).unwrap();
        assert_eq!((&a.data[..32], &a.data[32..64]), (mint.as_ref(), AUTHORITY_ADDRESS.as_ref()));
    }
    let ev = &decode_events::<events::MarketRegistered>(&sent.meta.logs)[0];
    assert_eq!((ev.market, ev.market_id, ev.curated), (mk.key, 21, false));
    println!("CU register_market: {:?}", sent.cu);
    // Once only.
    assert!(env.register(m).is_err());
}

#[test]
fn register_rejects_wrong_markets() {
    let mut env = Env::new();
    // Mints passed that are not the market's.
    let m = env.create_external_market(22, 86_400, 5_000, 1_000 * USDC);
    let m2 = env.create_external_market(23, 86_400, 5_000, 1_000 * USDC);
    let mut wrong = env.markets[m].clone();
    wrong.yes_mint = env.markets[m2].yes_mint;
    let ix = env.register_ix(&env.relayer.pubkey(), &wrong);
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::BadMarket);
    let mut wrong = env.markets[m].clone();
    wrong.no_mint = wrong.yes_mint;
    let ix = env.register_ix(&env.relayer.pubkey(), &wrong);
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::BadMarket);

    // Not a pm-AMM market account (a copy of a real market's bytes owned by someone else).
    let fake = Pubkey::new_unique();
    let data = env.svm.get_account(&env.markets[m].key).unwrap().data;
    env.put(fake, data, SYSTEM);
    let mut f = env.markets[m].clone();
    f.key = fake;
    f.record = record_pda(&fake);
    f.pool_yes = position_pda(&fake, YES);
    f.pool_no = position_pda(&fake, NO);
    let ix = env.register_ix(&env.relayer.pubkey(), &f);
    assert!(env.send(&[ix], &[&r]).is_err());

    // A pm-AMM-owned copy at a non-canonical address (as if pm-AMM had a second account for the same id).
    let fake2 = Pubkey::new_unique();
    let data = env.svm.get_account(&env.markets[m].key).unwrap().data;
    env.put(fake2, data, PM_AMM);
    let mut f = env.markets[m].clone();
    f.key = fake2;
    f.record = record_pda(&fake2);
    f.pool_yes = position_pda(&fake2, YES);
    f.pool_no = position_pda(&fake2, NO);
    let ix = env.register_ix(&env.relayer.pubkey(), &f);
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::BadMarket);

    // A market account of another layout size (older pm-AMM layouts have other offsets).
    let m6 = env.create_external_market(28, 86_400, 5_000, 1_000 * USDC);
    let key = env.markets[m6].key;
    let mut acc = env.svm.get_account(&key).unwrap();
    assert_eq!(acc.data.len(), 443, "current pm-AMM Market size");
    acc.data.truncate(429);
    env.svm.set_account(key, acc).unwrap();
    assert_veiled_err(env.register(m6), VeiledError::BadMarket);

    // Other collateral.
    let other_mint = Pubkey::new_unique();
    env.put(other_mint, mint_data(&env.usdc_authority.pubkey(), 0, 6), TOKEN_PROGRAM_ID);
    let saved = env.usdc;
    env.usdc = other_mint;
    let m3 = env.create_external_market(24, 86_400, 5_000, 1_000 * USDC);
    env.usdc = saved;
    assert_veiled_err(env.register(m3), VeiledError::BadMarket);

    // Ended, resolved.
    // pm-AMM's minimum duration is 300 s.
    let m4 = env.create_external_market(25, 400, 5_000, 1_000 * USDC);
    let m5 = env.create_external_market(26, 400, 5_000, 1_000 * USDC);
    env.set_time(T0 + 400);
    assert_veiled_err(env.register(m4), VeiledError::MarketEnded);
    ok(env.resolve_external(m5, YES));
    assert_veiled_err(env.register(m5), VeiledError::MarketResolved);
}

#[test]
fn register_survives_prefunded_pool_accounts() {
    // Griefing: lamports sent to the pool YES/NO PDAs before registration must not block it.
    let mut env = Env::new();
    let m = env.create_external_market(27, 86_400, 5_000, 1_000 * USDC);
    let py = env.markets[m].pool_yes;
    env.svm.airdrop(&py, 1_000_000).unwrap();
    ok(env.register(m));
    assert_eq!(env.svm.get_account(&py).unwrap().owner, TOKEN_PROGRAM_ID);
}

#[test]
fn curated_market_lifecycle() {
    let mut env = Env::new();
    let m = env.curated_market(31, 3_600, 2_000 * USDC).unwrap();
    let mk = env.markets[m].clone();
    let r = env.record(&mk);
    assert!(r.curated && r.listed);
    // pm-AMM market authority = Authority PDA; liquidity came from Treasury.
    let data = env.svm.get_account(&mk.key).unwrap().data;
    assert_eq!(&data[8..40], AUTHORITY_ADDRESS.as_ref());
    assert_eq!(env.balance(&TREASURY_ADDRESS), 0);
    assert_eq!(env.balance(&mk.vault), 2_000 * USDC);
    assert!(env.exists(&mk.lp(&AUTHORITY_ADDRESS)));

    let (a, g) = (env.admin.insecure_clone(), env.guardian.insecure_clone());
    assert_veiled_err(env.resolve_curated(&g, m, YES), VeiledError::NotAdmin);
    // pm-AMM refuses before end_ts.
    assert!(env.resolve_curated(&a, m, YES).is_err());
    env.set_time(mk.end_ts);
    assert_veiled_err(env.resolve_curated(&a, m, 3), VeiledError::BadSide);
    ok(env.resolve_curated(&a, m, NO));
    let data = env.svm.get_account(&mk.key).unwrap().data;
    assert_eq!((data[312], data[313]), (1, NO));
    // Settle with no position: marks settled without a claim.
    ok(env.settle(m));
    let r = env.record(&mk);
    assert!(r.settled && r.winning_side == NO);
    assert_veiled_err(env.settle(m), VeiledError::AlreadySettled);
}

#[test]
fn curated_market_admin_only_and_needs_liquidity() {
    let mut env = Env::new();
    env.mint_usdc(&TREASURY_ADDRESS, 100 * USDC);
    let m = Market::new(41, None, TREASURY_ADDRESS, env.now() + 3_600);
    let p = |liq| veiled::CuratedMarketParams {
        market_id: 41,
        end_ts: m.end_ts,
        name: "x".into(),
        initial_price_bps: 5_000,
        liquidity: liq,
        authority_funding: 100_000_000,
    };
    let g = env.guardian.insecure_clone();
    let ix = env.create_curated_ix(&g.pubkey(), &m, p(USDC));
    assert_veiled_err(env.send(&[ix], &[&g]), VeiledError::NotAdmin);
    let a = env.admin.insecure_clone();
    let ix = env.create_curated_ix(&a.pubkey(), &m, p(0));
    assert_veiled_err(env.send(&[ix], &[&a]), VeiledError::BadConfig);
    let ix = env.create_curated_ix(&a.pubkey(), &m, p(101 * USDC));
    assert!(env.send(&[ix], &[&a]).is_err(), "more than Treasury holds");
    let ix = env.create_curated_ix(&a.pubkey(), &m, p(100 * USDC));
    let sent = ok(env.send(&[ix], &[&a]));
    println!("CU create_curated_market: {:?}", sent.cu);
}

#[test]
fn resolve_curated_rejects_external_markets() {
    let mut env = Env::new();
    let m = env.market(51);
    env.set_time(env.markets[m].end_ts);
    let a = env.admin.insecure_clone();
    assert_veiled_err(env.resolve_curated(&a, m, YES), VeiledError::NotCurated);
}

#[test]
fn settle_requires_resolution() {
    let mut env = Env::new();
    let m = env.market(61);
    assert_veiled_err(env.settle(m), VeiledError::NotResolved);
    env.set_time(env.markets[m].end_ts);
    ok(env.resolve_external(m, YES));
    let sent = ok(env.settle(m));
    assert!(env.record(&env.markets[m]).settled);
    println!("CU settle (empty position): {:?}", sent.cu);
}

#[test]
fn settle_pins_record_accounts() {
    let mut env = Env::new();
    let m = env.market(62);
    let m2 = env.market(63);
    env.set_time(env.markets[m].end_ts);
    ok(env.resolve_external(m, YES));
    let mut mix = env.markets[m].clone();
    mix.pool_yes = env.markets[m2].pool_yes;
    let ix = env.settle_ix(&mix);
    let r = env.relayer.insecure_clone();
    assert_veiled_err(env.send(&[ix], &[&r]), VeiledError::MarketMismatch);
}
