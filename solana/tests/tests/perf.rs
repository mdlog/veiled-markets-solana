//! Compute units and transaction sizes (ARCHITECTURE §5.3 / §11, §12): every private action is sent as a v0
//! transaction through two address lookup tables (protocol-wide incl. every tree + per-market) and must fit one
//! packet (1232 B), also when the input tree is an older one than the active tree; worst-case BUY must stay under
//! 1.2M CU.
use veiled_tests::*;

const BUY_CU_BUDGET: u64 = 1_200_000;

fn alts(env: &mut Env, m: usize) -> Vec<solana_message::AddressLookupTableAccount> {
    let g = global_alt_addresses(env);
    let mk = market_alt_addresses(&env.markets[m].clone());
    vec![env.create_alt(&g), env.create_alt(&mk)]
}

/// Sends `p` as v0 + ALTs (relayer pays) and books it.
fn send_v0(env: &mut Env, p: &Prepared, alts: &[solana_message::AddressLookupTableAccount]) -> Sent {
    let ixs = env.transact_ixs(p);
    let r = env.relayer.insecure_clone();
    let sent = ok(env.send_v0(&ixs, &[&r], alts));
    env.book(p, &sent);
    let accounts = ixs.last().unwrap().accounts.len();
    println!("action {}: {} transact accounts, event self-CPIs consumed {:?} CU (+ ~1k invoke overhead each)", p.args.action, accounts, event_cpi_cu(&sent));
    sent
}

#[test]
fn every_action_fits_one_packet_with_alts() {
    let mut env = Env::new();
    let alice = env.new_wallet(10_000 * USDC);
    let n0 = env.deposit(alice, 500 * USDC).unwrap();
    let n1 = env.deposit(alice, 500 * USDC).unwrap();
    let m = env.market(7);
    let tables = alts(&mut env, m);
    let mut rows = vec![];

    // BUY from two notes (both inputs real), full-size memos.
    let p = env.prepare(&Spend::new(alice, vec![n0, n1], ACTION_BUY, YES, Some(m), 300 * USDC));
    let legacy = env.transact_ixs(&p);
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("BUY", s.cu[0], s.size));
    // The same instruction as a legacy transaction does not fit; v0 + ALT does.
    let tx = solana_transaction::Transaction::new_with_payer(
        &[vec![compute_limit_ix(CU_LIMIT)], legacy].concat(),
        Some(&env.relayer.pubkey()),
    );
    let legacy_size = 1 + 64 + tx.message_data().len();
    println!("BUY legacy size {legacy_size} B (limit {PACKET})");
    assert!(legacy_size > PACKET);

    let sh = *env.unspent(alice, (KIND_SHARES, 7, YES as u64)).last().unwrap();
    let half = env.notes[sh].amount / 2;
    let p = env.prepare(&Spend::new(alice, vec![sh], ACTION_SELL, YES, Some(m), half));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("SELL", s.cu[0], s.size));

    let u = *env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0)).last().unwrap();
    let p = env.prepare(&Spend::new(alice, vec![u], ACTION_BUY, NO, Some(m), 50 * USDC));
    send_v0(&mut env, &p, &tables);

    env.set_time(env.markets[m].end_ts);
    ok(env.resolve_external(m, YES));
    let sh = *env.unspent(alice, (KIND_SHARES, 7, YES as u64)).last().unwrap();
    let amt = env.notes[sh].amount / 2;
    let p = env.prepare(&Spend::new(alice, vec![sh], ACTION_REDEEM, YES, Some(m), amt));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("REDEEM (settles inline)", s.cu[0], s.size));
    let sh = *env.unspent(alice, (KIND_SHARES, 7, YES as u64)).last().unwrap();
    let amt = env.notes[sh].amount;
    let p = env.prepare(&Spend::new(alice, vec![sh], ACTION_REDEEM, YES, Some(m), amt));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("REDEEM (settled)", s.cu[0], s.size));

    let us = env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0));
    let two = vec![us[us.len() - 2], us[us.len() - 1]];
    let total: u64 = two.iter().map(|&i| env.notes[i].amount).sum();
    let p = env.prepare(&Spend::new(alice, two, ACTION_WITHDRAW, 0, None, total));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("WITHDRAW (+ Ed25519 attestation)", s.cu[0], s.size));

    // Input tree ≠ active tree (§12 F-02): notes of tree 0 spent after the rollover to tree 1. The relayer extends
    // the protocol table with tree 1 (here: a new table with trees 0 and 1).
    let a0 = env.deposit(alice, 200 * USDC).unwrap();
    let a1 = env.deposit(alice, 200 * USDC).unwrap();
    let b0 = env.deposit(alice, 200 * USDC).unwrap();
    let m2 = env.market(8);
    env.roll_over();
    let tables = alts(&mut env, m2);
    let p = env.prepare(&Spend::new(alice, vec![a0, a1], ACTION_WITHDRAW, 0, None, 400 * USDC));
    assert_eq!((p.args.tree_id, env.active_tree()), (0, 1));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("WITHDRAW, input tree 0, active tree 1", s.cu[0], s.size));
    let p = env.prepare(&Spend::new(alice, vec![b0], ACTION_BUY, YES, Some(m2), 100 * USDC));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("BUY, input tree 0, active tree 1", s.cu[0], s.size));

    println!("| action | CU (veiled, incl. CPIs) | v0 + 2 ALT size (B) |");
    for (a, cu, size) in &rows {
        println!("| {a} | {cu} | {size} |");
        assert!(*size <= PACKET, "{a}: {size} B > {PACKET}");
    }
    env.check_invariants();
}

#[test]
fn buy_compute_units_worst_case_sweep() {
    // pm-AMM's swap cost depends on price, size and time to expiry; the verifier, tree insert and nullifiers are
    // constant. Sweep the corners.
    let mut env = Env::new();
    let w = env.new_wallet(1_000_000 * USDC);
    let admin = env.admin.insecure_clone();
    // The default BUY cap (10 % of the market vault, F-05) would refuse the large swaps; lift it to 100 % so the
    // sweep still reaches pm-AMM's most expensive cases.
    ok(env.update_config(
        &admin,
        veiled::ConfigUpdate { max_deposit: Some(100_000 * USDC), wallet_cap_24h: Some(1_000_000 * USDC), max_buy_bps: Some(10_000), ..Default::default() },
        None,
    ));
    let mut cus = vec![];
    let mut id = 500;
    for (price, duration, liquidity) in [(5_000u16, 30 * 86_400i64, 10_000 * USDC), (300, 3_600, 1_000 * USDC), (9_700, 3_600, 1_000 * USDC), (5_000, 400, 200 * USDC)] {
        id += 1;
        let m = env.create_external_market(id, duration, price, liquidity);
        ok(env.register(m));
        ok(env.set_listed(&admin, m, true));
        for (side, amount) in [(YES, MIN_FEE + 1), (NO, 20 * USDC), (YES, liquidity / 2), (NO, liquidity)] {
            let n = env.deposit(w, amount.max(USDC) + MIN_FEE).unwrap();
            let p = env.prepare(&Spend::new(w, vec![n], ACTION_BUY, side, Some(m), amount + MIN_FEE));
            match env.submit(&p) {
                Ok(s) => cus.push((price, duration, side, amount, s.cu[0])),
                Err(f) => println!("price {price} dur {duration} side {side} amount {amount}: refused ({:?})", f.err),
            }
        }
        // Near expiry (pm-AMM's math is most expensive as time to expiry shrinks).
        let end = env.markets[m].end_ts;
        let now = env.now();
        for left in [60i64, 5, 1] {
            env.set_time(end - left);
            for amount in [5 * USDC, liquidity / 2] {
                let side = if left == 5 { NO } else { YES };
                let n = env.deposit(w, amount + MIN_FEE).unwrap();
                let p = env.prepare(&Spend::new(w, vec![n], ACTION_BUY, side, Some(m), amount + MIN_FEE));
                match env.submit(&p) {
                    Ok(s) => cus.push((price, -left, side, amount, s.cu[0])),
                    Err(f) => println!("{left} s before expiry: refused ({:?})", f.err),
                }
            }
        }
        env.set_time(now);
    }
    cus.sort_by_key(|c| c.4);
    for c in &cus {
        println!("BUY price {} bps, duration {} s, side {}, amount {}: {} CU", c.0, c.1, c.2, c.3, c.4);
    }
    let max = cus.last().unwrap().4;
    let median = cus[cus.len() / 2].4;
    println!("BUY CU: median {median}, max {max} over {} swaps (budget {BUY_CU_BUDGET})", cus.len());
    assert!(cus.len() >= 30);
    assert!(max < BUY_CU_BUDGET, "worst-case BUY {max} CU");
    env.check_invariants();
}

#[test]
fn venue_actions_fit_one_packet_with_alts() {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let creator = env.new_wallet(10_000 * USDC);
    let create_note = env.deposit(creator, 1_000 * USDC).unwrap();

    let mut hash = [0u8; 32];
    hash.copy_from_slice(&Sha256::digest(b"perf-venue-market"));
    let id = venue_id(&hash);
    let m = venue_market_pda(id);
    let global = global_alt_addresses(&env);
    let tables = vec![env.create_alt(&global), env.create_alt(&[VENUE, VENUE_CONFIG, VENUE_VAULT, m])];
    let mut rows = vec![];

    // MKT_CREATE (11).
    let p = env.prepare_venue_create(create_note, 2, 100 * USDC, hash, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("MKT_CREATE", s.cu[0], s.size));

    // MKT_BUY (5).
    let n = *env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0)).last().unwrap();
    let p = env.prepare_venue(n, ACTION_MKT_BUY, 1, 10 * USDC, 0, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("MKT_BUY", s.cu[0], s.size));

    // MKT_SELL (6): the CU risk (bisection sell through the venue CPI).
    let sh = *env.unspent(alice, (KIND_VENUE_SHARES, id, 1)).last().unwrap();
    let half = env.notes[sh].amount / 2;
    let p = env.prepare_venue(sh, ACTION_MKT_SELL, 1, half, 0, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("MKT_SELL", s.cu[0], s.size));

    // LP_ADD (9), from alice's largest USDC note (the last one is the SELL's small proceeds).
    let n = env
        .unspent(alice, (KIND_BALANCE, USDC_ASSET, 0))
        .into_iter()
        .max_by_key(|&i| env.notes[i].amount)
        .unwrap();
    let p = env.prepare_venue(n, ACTION_LP_ADD, 0, 20 * USDC, 0, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
    let s = send_v0(&mut env, &p, &tables);
    rows.push(("LP_ADD", s.cu[0], s.size));

    println!("| venue action | CU (veiled, incl. CPIs) | v0 + 2 ALT size (B) |");
    for (a, cu, size) in &rows {
        println!("| {a} | {cu} | {size} |");
        assert!(*size <= PACKET, "{a}: {size} B > {PACKET}");
        assert!(*cu <= CU_LIMIT as u64, "{a}: {cu} CU > relayer limit {CU_LIMIT}");
    }
    env.check_invariants();
}

#[test]
fn other_instruction_costs() {
    let mut env = Env::boot();
    let p = env.default_params();
    let s = ok(env.initialize(p));
    println!("CU initialize: {:?}, tx {} B", s.cu, s.size);
    let s = ok(env.advance_tree(0));
    println!("CU advance_tree(0) x{} (bootstrap): {:?}, tx {} B", s.cu.len(), s.cu, s.size);
    assert_eq!(s.cu.len(), 7);
    assert!(s.size <= PACKET);
    let admin = env.admin.insecure_clone();
    let s = ok(env.propose_config(&admin, veiled::TimelockedUpdate { max_fee: Some(MAX_FEE + 1), ..Default::default() }));
    println!("CU propose_config: {:?}", s.cu);
    let s = ok(env.apply_config(&admin));
    println!("CU apply_config: {:?}", s.cu);
    let w = env.new_wallet(1_000 * USDC);
    let (_, s) = env.deposit_with(w, 10 * USDC, random_field()).unwrap();
    println!("CU deposit (+ attestation check): {:?}, Deposited self-CPI {:?}", s.cu, event_cpi_cu(&s));
    let m = env.create_external_market(9, 86_400, 5_000, 1_000 * USDC);
    let s = ok(env.register(m));
    println!("CU register_market: {:?}", s.cu);
    let s = env.curated_market(10, 86_400, 1_000 * USDC).map(|_| ()).is_ok();
    assert!(s);
    let s = env.roll_over();
    println!("CU advance_tree(1) x{} (rollover): {:?}, tx {} B", s.cu.len(), s.cu, s.size);
    assert!(s.size <= PACKET);
}
