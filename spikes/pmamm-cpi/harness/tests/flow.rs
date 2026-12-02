//! End to end in Mollusk: pm-AMM (devnet binary) + SPL Token (p-token, devnet binary) + Metaplex + the spike program.
//! deposit -> private BUY (verify + 2 nullifiers + CPI swap USDC->YES + insert) -> private SELL (YES->USDC)
//! -> resolve -> settle (CPI claim_winnings) + REDEEM, and REDEEM with the claim inlined.
//! Prints CU per step, account counts, and serialized transaction sizes (legacy, v0 +/- ALT, v1).
use solana_hash::Hash;
use solana_instruction::{AccountMeta, Instruction};
use solana_message::{AddressLookupTableAccount, VersionedMessage, legacy, v0, v1};
use solana_pubkey::Pubkey;
use veiled_pmamm_harness::*;

const SK: u64 = 987_654_321;
const MARKET_ID: u64 = 4242;
const USDC: u64 = 1_000_000;
const FEE: u64 = 50_000; // relayer fee, 0.05 USDC
const T0: i64 = 1_800_000_000;
const MEMO: usize = 80; // binary memo size assumed in research 6.1

struct W {
    env: Env,
    leaves: Vec<[u8; 32]>,
    usdc_mint: Pubkey,
    creator: Pubkey,
    relayer: Pubkey,
    relayer_usdc: Pubkey,
    dao_usdc: Pubkey,
    creator_usdc: Pubkey,
    market: Pubkey,
    yes_mint: Pubkey,
    no_mint: Pubkey,
    vault: Pubkey,
    config: Pubkey,
    tree: Pubkey,
    authority: Pubkey,
    pool_usdc: Pubkey,
    pool_yes: Pubkey,
    pool_no: Pubkey,
    record: Pubkey,
    end_ts: i64,
}

fn nf_pda(nf: &[u8; 32]) -> Pubkey {
    pda(&[b"nf", nf], &VEILED)
}

impl W {
    fn transact_metas(&self, nf1: &[u8; 32], nf2: &[u8; 32]) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new(self.relayer, true),
            AccountMeta::new_readonly(self.config, false),
            AccountMeta::new(self.tree, false),
            AccountMeta::new(nf_pda(nf1), false),
            AccountMeta::new(nf_pda(nf2), false),
            AccountMeta::new(self.record, false),
            AccountMeta::new(self.authority, false),
            AccountMeta::new(self.pool_usdc, false),
            AccountMeta::new(self.pool_yes, false),
            AccountMeta::new(self.pool_no, false),
            AccountMeta::new(self.relayer_usdc, false),
            AccountMeta::new_readonly(PM_AMM, false),
            AccountMeta::new(self.market, false),
            AccountMeta::new_readonly(self.usdc_mint, false),
            AccountMeta::new(self.yes_mint, false),
            AccountMeta::new(self.no_mint, false),
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.dao_usdc, false),
            AccountMeta::new(self.creator_usdc, false),
            AccountMeta::new_readonly(TOKEN, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ]
    }

    fn settle_ix(&self) -> Instruction {
        ix(VEILED, disc("global", "settle"), vec![
            AccountMeta::new_readonly(self.config, false),
            AccountMeta::new(self.record, false),
            AccountMeta::new(self.authority, false),
            AccountMeta::new(self.pool_usdc, false),
            AccountMeta::new(self.pool_yes, false),
            AccountMeta::new(self.pool_no, false),
            AccountMeta::new_readonly(PM_AMM, false),
            AccountMeta::new_readonly(self.market, false),
            AccountMeta::new_readonly(self.usdc_mint, false),
            AccountMeta::new(self.yes_mint, false),
            AccountMeta::new(self.no_mint, false),
            AccountMeta::new(self.vault, false),
            AccountMeta::new_readonly(TOKEN, false),
        ])
    }

    fn onchain_root(&self) -> [u8; 32] {
        let d = &self.env.accts[&self.tree].data;
        let ri = u64::from_le_bytes(d[16..24].try_into().unwrap()) as usize;
        let off = 8 + 16 + 20 * 32 + 21 * 32 + ri * 32;
        d[off..off + 32].try_into().unwrap()
    }

    /// Proves and builds one `transact`. `notes[0]` is the real input note, `notes[1]` a dummy.
    fn build(&self, kind: u64, asset: u64, sub: u64, notes: [Note; 2], change_blinding: u64, a: &Action) -> (Instruction, Proved) {
        let ext = ext_data_hash(&self.market, &self.relayer_usdc, a);
        let p = prove(SK, &self.leaves, kind, asset, sub, &notes, a.out_amount, change_blinding, &ext);
        assert_eq!(p.public["ext_data_hash"].as_str().unwrap(), dec(&ext));
        let data = transact_data(&p, a);
        (ix(VEILED, data, self.transact_metas(&p.nf1, &p.nf2)), p)
    }
}

fn setup() -> W {
    setup_with(5000, 3_600, 1_000 * USDC)
}

fn setup_with(price_bps: u16, duration: i64, liquidity: u64) -> W {
    let verbose = price_bps == 5000 && duration == 3_600;
    let mut env = Env::new();
    env.set_time(T0);
    let usdc_mint = Pubkey::new_unique();
    let (creator, lp, alice, relayer, admin) =
        (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    for k in [creator, lp, alice, relayer, admin] {
        env.fund(&k, 100_000_000_000);
    }
    env.add_mint(&usdc_mint, &Pubkey::new_unique(), 6);
    let (lp_usdc, alice_usdc, relayer_usdc, dao_usdc, creator_usdc) =
        (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    env.add_token_account(&lp_usdc, &usdc_mint, &lp, 100_000 * USDC);
    env.add_token_account(&alice_usdc, &usdc_mint, &alice, 1_000 * USDC);
    env.add_token_account(&relayer_usdc, &usdc_mint, &relayer, 0);
    env.add_token_account(&dao_usdc, &usdc_mint, &PROTOCOL_DAO, 0);
    env.add_token_account(&creator_usdc, &usdc_mint, &creator, 0);

    // --- pm-AMM market created by an external creator (authority = `creator`) ---
    let market = pda(&[b"market", &MARKET_ID.to_le_bytes()], &PM_AMM);
    let yes_mint = pda(&[b"yes_mint", market.as_ref()], &PM_AMM);
    let no_mint = pda(&[b"no_mint", market.as_ref()], &PM_AMM);
    let vault = pda(&[b"vault", market.as_ref()], &PM_AMM);
    let meta = |m: &Pubkey| pda(&[b"metadata", METAPLEX.as_ref(), m.as_ref()], &METAPLEX);
    let end_ts = T0 + duration;
    let name = b"Veiled spike: will it fit in one tx?";
    let mut d = disc("global", "initialize_market");
    d.extend_from_slice(&MARKET_ID.to_le_bytes());
    d.extend_from_slice(&end_ts.to_le_bytes());
    d.extend_from_slice(&(name.len() as u32).to_le_bytes());
    d.extend_from_slice(name);
    d.extend_from_slice(&price_bps.to_le_bytes());
    let o = env.exec(&ix(PM_AMM, d, vec![
        AccountMeta::new(creator, true),
        AccountMeta::new(market, false),
        AccountMeta::new_readonly(usdc_mint, false),
        AccountMeta::new(yes_mint, false),
        AccountMeta::new(no_mint, false),
        AccountMeta::new(vault, false),
        AccountMeta::new(meta(&yes_mint), false),
        AccountMeta::new(meta(&no_mint), false),
        AccountMeta::new_readonly(METAPLEX, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new_readonly(TOKEN, false),
        AccountMeta::new_readonly(RENT_SYSVAR, false),
    ]));
    assert!(o.ok, "pm-AMM initialize_market: {}\n{}", o.err, o.logs.join("\n"));
    if verbose { println!("pm-AMM initialize_market (Metaplex CPI x2): CU={}", o.cu); }

    let mut d = disc("global", "deposit_liquidity");
    d.extend_from_slice(&liquidity.to_le_bytes());
    let o = env.exec(&ix(PM_AMM, d, vec![
        AccountMeta::new(lp, true),
        AccountMeta::new(market, false),
        AccountMeta::new_readonly(usdc_mint, false),
        AccountMeta::new(vault, false),
        AccountMeta::new(lp_usdc, false),
        AccountMeta::new(pda(&[b"lp", market.as_ref(), lp.as_ref()], &PM_AMM), false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new_readonly(TOKEN, false),
    ]));
    assert!(o.ok, "deposit_liquidity: {}\n{}", o.err, o.logs.join("\n"));
    if verbose { println!("pm-AMM deposit_liquidity {} USDC: CU={}", liquidity / USDC, o.cu); }

    // --- Veiled pool ---
    let config = pda(&[b"config"], &VEILED);
    let tree = pda(&[b"tree"], &VEILED);
    let authority = pda(&[b"authority"], &VEILED);
    let pool_usdc = pda(&[b"usdc"], &VEILED);
    let mut d = disc("global", "initialize");
    d.extend_from_slice(&10_000u64.to_le_bytes()); // min relayer fee 0.01 USDC
    let o = env.exec(&ix(VEILED, d, vec![
        AccountMeta::new(admin, true),
        AccountMeta::new(config, false),
        AccountMeta::new(tree, false),
        AccountMeta::new_readonly(authority, false),
        AccountMeta::new(pool_usdc, false),
        AccountMeta::new_readonly(usdc_mint, false),
        AccountMeta::new_readonly(TOKEN, false),
        AccountMeta::new_readonly(SYSTEM, false),
    ]));
    assert!(o.ok, "initialize: {}\n{}", o.err, o.logs.join("\n"));
    if verbose {
    println!("veiled initialize (tree zeros: 20 Poseidon): CU={}", o.cu);
    }

    let record = pda(&[b"mkt", market.as_ref()], &VEILED);
    let pool_yes = pda(&[b"pos", market.as_ref(), &[1]], &VEILED);
    let pool_no = pda(&[b"pos", market.as_ref(), &[2]], &VEILED);
    let o = env.exec(&ix(VEILED, disc("global", "register_market"), vec![
        AccountMeta::new(admin, true),
        AccountMeta::new_readonly(config, false),
        AccountMeta::new_readonly(market, false),
        AccountMeta::new(record, false),
        AccountMeta::new_readonly(authority, false),
        AccountMeta::new(pool_yes, false),
        AccountMeta::new(pool_no, false),
        AccountMeta::new_readonly(yes_mint, false),
        AccountMeta::new_readonly(no_mint, false),
        AccountMeta::new_readonly(TOKEN, false),
        AccountMeta::new_readonly(SYSTEM, false),
    ]));
    assert!(o.ok, "register_market: {}\n{}", o.err, o.logs.join("\n"));
    if verbose {
    println!("veiled register_market (record + pool YES/NO token accounts): CU={}", o.cu);
    }

    let mut w = W {
        env, leaves: vec![], usdc_mint, creator, relayer, relayer_usdc, dao_usdc, creator_usdc, market, yes_mint,
        no_mint, vault, config, tree, authority, pool_usdc, pool_yes, pool_no, record, end_ts,
    };
    assert_eq!(w.onchain_root(), tree_root(&[]), "empty root");

    // --- public deposit by alice: note A = 100 USDC ---
    let ob = owner_blind(SK, 101);
    let mut d = disc("global", "deposit");
    d.extend_from_slice(&(100 * USDC).to_le_bytes());
    d.extend_from_slice(&ob);
    d.extend_from_slice(&(MEMO as u32).to_le_bytes());
    d.extend_from_slice(&[0xab; MEMO]);
    let o = w.env.exec(&ix(VEILED, d, vec![
        AccountMeta::new_readonly(alice, true),
        AccountMeta::new_readonly(config, false),
        AccountMeta::new(tree, false),
        AccountMeta::new(alice_usdc, false),
        AccountMeta::new(pool_usdc, false),
        AccountMeta::new_readonly(TOKEN, false),
    ]));
    assert!(o.ok, "deposit: {}\n{}", o.err, o.logs.join("\n"));
    if verbose {
    println!("veiled deposit 100 USDC (transfer + Poseidon5 + depth-20 insert): CU={}", o.cu);
    }
    w.leaves.push(commitment(1, 1, 0, 100 * USDC, &ob));
    w.leaves.push([0u8; 32]);
    assert_eq!(w.onchain_root(), tree_root(&w.leaves), "root after deposit");
    w
}

fn action(out_amount: u64, act: u8, side: u8, min_output: u64, fee: u64, new_blinding: u64) -> Action {
    Action {
        out_amount, action: act, side, min_output, fee,
        new_owner_blind: owner_blind(SK, new_blinding),
        new_memo: vec![0x11; MEMO],
        change_memo: vec![0x22; MEMO],
    }
}

struct Row {
    name: &'static str,
    total: u64,
    pm: u64,
    ix: Instruction,
    fee_payer: Pubkey,
}

fn print_row(r: &Row) {
    println!("| {:<44} | {:>9} | {:>9} | {:>9} |", r.name, r.total, r.pm, r.total - r.pm);
}


/// A public wallet swapping directly on pm-AMM (no Veiled) at `T0 + t` — the baseline the CPI adds to.
/// For a sell (dir 2) the wallet first buys YES at T0, so the sell pays accrual exactly when t > 0.
fn direct_swap(w: &mut W, t: i64, dir: u8, amount_in: u64) -> (bool, u64, u64) {
    let trader = Pubkey::new_unique();
    let (t_usdc, t_yes, t_no) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    w.env.fund(&trader, 10_000_000_000);
    w.env.add_token_account(&t_usdc, &w.usdc_mint, &trader, 5_000 * USDC);
    w.env.add_token_account(&t_yes, &w.yes_mint, &trader, 0);
    w.env.add_token_account(&t_no, &w.no_mint, &trader, 0);
    if dir == 2 {
        w.env.set_time(T0);
        let (ok, _, _) = swap_as(w, &trader, &t_usdc, &t_yes, &t_no, 0, 50 * USDC);
        assert!(ok);
    }
    w.env.set_time(T0 + t);
    let amt = if dir == 2 { w.env.token_amount(&t_yes) / 2 } else { amount_in };
    swap_as(w, &trader, &t_usdc, &t_yes, &t_no, dir, amt)
}

fn swap_as(w: &mut W, trader: &Pubkey, t_usdc: &Pubkey, t_yes: &Pubkey, t_no: &Pubkey, dir: u8, amount_in: u64) -> (bool, u64, u64) {
    let mut d = disc("global", "swap");
    d.push(dir);
    d.extend_from_slice(&amount_in.to_le_bytes());
    d.extend_from_slice(&1u64.to_le_bytes());
    let o = w.env.exec(&ix(PM_AMM, d, vec![
        AccountMeta::new(*trader, true),
        AccountMeta::new(w.market, false),
        AccountMeta::new_readonly(w.usdc_mint, false),
        AccountMeta::new(w.yes_mint, false),
        AccountMeta::new(w.no_mint, false),
        AccountMeta::new(w.vault, false),
        AccountMeta::new(*t_usdc, false),
        AccountMeta::new(*t_yes, false),
        AccountMeta::new(*t_no, false),
        AccountMeta::new(w.dao_usdc, false),
        AccountMeta::new(w.creator_usdc, false),
        AccountMeta::new_readonly(TOKEN, false),
    ]));
    if !o.ok {
        println!("direct swap failed: {}", o.err);
    }
    (o.ok, o.cu, amount_in)
}

#[test]
fn private_pmamm_actions_in_one_instruction() {
    let mut w = setup();
    let mut rows: Vec<Row> = vec![];

    // ---------------- baseline: direct public swaps on the same market (state restored afterwards) ----------------
    println!("\npm-AMM swap called directly by a wallet (no Veiled), market = 1,000 USDC liquidity, 1 h duration:");
    for (t, label) in [(0i64, "t=0 (no accrual)"), (600, "t=+10 min"), (3_000, "t=+50 min")] {
        for (dir, amt, what) in [(0u8, 1 * USDC, "buy 1 USDC"), (0, 20 * USDC, "buy 20 USDC"), (0, 200 * USDC, "buy 200 USDC"), (0, 900 * USDC, "buy 900 USDC"), (2, 0, "sell YES")] {
            let snap = w.env.accts.clone();
            let (ok, cu, _) = direct_swap(&mut w, t, dir, amt);
            println!("  {label:<18} {what:<13} ok={ok} CU={cu}");
            w.env.accts = snap;
        }
    }
    w.env.set_time(T0 + 600);

    // ---------------- BUY: USDC note -> YES note ----------------
    let a_note = || Note { amount: 100 * USDC, blinding: 101, index: Some(0) };
    let buy_amt = 20 * USDC;

    // (neg 1) slippage: a valid proof that binds an impossible minOutput -> pm-AMM fails, whole tx reverts.
    let a = action(buy_amt, 1, 1, 1_000 * USDC, FEE, 401);
    let (ix_slip, p) = w.build(1, 1, 0, [a_note(), Note { amount: 0, blinding: 201, index: None }], 301, &a);
    let o = w.env.exec(&ix_slip);
    assert!(!o.ok);
    assert!(o.logs.iter().any(|l| l.contains("SlippageExceeded")), "expected SlippageExceeded: {}", o.logs.join("\n"));
    assert!(!w.env.exists(&nf_pda(&p.nf1)), "nullifier must not persist after a reverted swap");
    println!("neg: buy with minOutput 1,000 USDC -> reverted (SlippageExceeded), nullifiers not recorded, CU={}", o.cu);

    // the real buy (min_output small; production sets it from a quote)
    let a = action(buy_amt, 1, 1, 1, FEE, 401);
    let (ix_buy, p) = w.build(1, 1, 0, [a_note(), Note { amount: 0, blinding: 201, index: None }], 301, &a);

    // (neg 2) relayer changes the fee after the user proved: extDataHash mismatch -> Groth16 fails.
    let mut tampered = action(buy_amt, 1, 1, 1, FEE, 401);
    tampered.fee = 1 * USDC;
    let ix_t = ix(VEILED, transact_data(&p, &tampered), w.transact_metas(&p.nf1, &p.nf2));
    let o = w.env.exec(&ix_t);
    assert!(!o.ok && o.err.contains("Custom(6000)"), "tampered fee must fail proof: {}", o.err);
    println!("neg: relayer raises fee without a new proof -> rejected (Proof), CU={}", o.cu);

    let (usdc0, yes0, rel0) = (w.env.token_amount(&w.pool_usdc), w.env.token_amount(&w.pool_yes), w.env.token_amount(&w.relayer_usdc));
    let o = w.env.exec(&ix_buy);
    assert!(o.ok, "buy: {}\n{}", o.err, o.logs.join("\n"));
    let yes_got = w.env.token_amount(&w.pool_yes) - yes0;
    assert_eq!(usdc0 - w.env.token_amount(&w.pool_usdc), buy_amt);
    assert_eq!(w.env.token_amount(&w.relayer_usdc) - rel0, FEE);
    let pm = o.cu_of(&PM_AMM)[0];
    println!("BUY ok: 20 USDC note out (19.95 swapped, 0.05 relayer fee) -> {} YES micro-units into the pool PDA's account; CU={} (pm-AMM CPI {})", yes_got, o.cu, pm);
    rows.push(Row { name: "BUY  verify+2 nf+swap USDC->YES+insert", total: o.cu, pm, ix: ix_buy.clone(), fee_payer: w.relayer });
    w.leaves.push(p.change);
    w.leaves.push(commitment(2, MARKET_ID, 1, yes_got, &owner_blind(SK, 401)));
    assert_eq!(w.onchain_root(), tree_root(&w.leaves), "root after buy");

    // (neg 3) replay of the same transaction: nullifier PDA already exists.
    let o = w.env.exec(&ix_buy);
    assert!(!o.ok);
    println!("neg: replay of the buy -> rejected ({}), CU={}", o.err, o.cu);

    // ---------------- SELL: half of the YES note -> USDC note (10 min later) ----------------
    w.env.set_time(T0 + 1_200);
    let sell_amt = yes_got / 2;
    let a = action(sell_amt, 2, 1, 1, FEE, 402);
    let (ix_sell, p) = w.build(2, MARKET_ID, 1, [Note { amount: yes_got, blinding: 401, index: Some(3) }, Note { amount: 0, blinding: 202, index: None }], 302, &a);
    let usdc0 = w.env.token_amount(&w.pool_usdc);
    let o = w.env.exec(&ix_sell);
    assert!(o.ok, "sell: {}\n{}", o.err, o.logs.join("\n"));
    let usdc_got = w.env.token_amount(&w.pool_usdc) - usdc0 + FEE;
    let pm = o.cu_of(&PM_AMM)[0];
    println!("SELL ok: {} YES -> {} USDC micro-units gross (note gets {}); CU={} (pm-AMM CPI {})", sell_amt, usdc_got, usdc_got - FEE, o.cu, pm);
    rows.push(Row { name: "SELL verify+2 nf+swap YES->USDC+insert", total: o.cu, pm, ix: ix_sell.clone(), fee_payer: w.relayer });
    w.leaves.push(p.change);
    w.leaves.push(commitment(1, 1, 0, usdc_got - FEE, &owner_blind(SK, 402)));
    assert_eq!(w.onchain_root(), tree_root(&w.leaves), "root after sell");
    let rem = yes_got - sell_amt; // YES change note at index 4, blinding 302

    // ---------------- resolve (market creator, after expiry) ----------------
    w.env.set_time(w.end_ts + 10);
    let mut d = disc("global", "resolve_market");
    d.push(0); // Side::Yes
    let o = w.env.exec(&ix(PM_AMM, d, vec![AccountMeta::new_readonly(w.creator, true), AccountMeta::new(w.market, false)]));
    assert!(o.ok, "resolve: {}\n{}", o.err, o.logs.join("\n"));
    let md = &w.env.accts[&w.market].data;
    assert_eq!((md[312], md[313]), (1, 1), "resolved, YES wins (layout check)");
    println!("pm-AMM resolve_market(YES) by creator: CU={}", o.cu);

    let redeem_note = || [Note { amount: rem, blinding: 302, index: Some(4) }, Note { amount: 0, blinding: 203, index: None }];
    let snapshot = (w.env.accts.clone(), w.leaves.clone());

    // ---------------- path A: permissionless settle, then REDEEM without CPI ----------------
    let usdc0 = w.env.token_amount(&w.pool_usdc);
    let o = w.env.exec(&w.settle_ix());
    assert!(o.ok, "settle: {}\n{}", o.err, o.logs.join("\n"));
    assert_eq!(w.env.token_amount(&w.pool_usdc) - usdc0, rem, "claim pays the pool's whole YES balance 1:1");
    assert!(!w.env.exists(&w.pool_yes) && !w.env.exists(&w.pool_no), "pm-AMM closes the pool's YES/NO accounts");
    let pm = o.cu_of(&PM_AMM)[0];
    println!("SETTLE ok (CPI claim_winnings for the pool's {} YES; pool YES/NO accounts closed): CU={} (pm-AMM CPI {})", rem, o.cu, pm);
    rows.push(Row { name: "SETTLE (no proof) CPI claim_winnings", total: o.cu, pm, ix: w.settle_ix(), fee_payer: w.relayer });

    let a = action(rem, 3, 1, 0, FEE, 403);
    let (ix_r, p) = w.build(2, MARKET_ID, 1, redeem_note(), 303, &a);
    let o = w.env.exec(&ix_r);
    assert!(o.ok, "redeem after settle: {}\n{}", o.err, o.logs.join("\n"));
    println!("REDEEM after settle ok: CU={}", o.cu);
    rows.push(Row { name: "REDEEM verify+2 nf+insert (pool settled)", total: o.cu, pm: 0, ix: ix_r.clone(), fee_payer: w.relayer });
    w.leaves.push(p.change);
    w.leaves.push(commitment(1, 1, 0, rem - FEE, &owner_blind(SK, 403)));
    assert_eq!(w.onchain_root(), tree_root(&w.leaves), "root after redeem");
    // Pool solvency: USDC held == unspent USDC notes (80 change + sell note + redeem note).
    let notes_usdc = 80 * USDC + (usdc_got - FEE) + (rem - FEE);
    assert_eq!(w.env.token_amount(&w.pool_usdc), notes_usdc, "pool USDC == sum of unspent USDC notes");
    println!("invariant: pool USDC {} == unspent USDC notes {}", w.env.token_amount(&w.pool_usdc), notes_usdc);

    // ---------------- path B: first REDEEM settles inline (verify + CPI claim + insert) ----------------
    (w.env.accts, w.leaves) = snapshot;
    let (ix_rb, _) = w.build(2, MARKET_ID, 1, redeem_note(), 303, &a);
    let o = w.env.exec(&ix_rb);
    assert!(o.ok, "redeem with inline settle: {}\n{}", o.err, o.logs.join("\n"));
    let pm = o.cu_of(&PM_AMM)[0];
    println!("REDEEM with inline settle ok: CU={} (pm-AMM CPI {})", o.cu, pm);
    rows.push(Row { name: "REDEEM verify+2 nf+CPI claim+insert", total: o.cu, pm, ix: ix_rb.clone(), fee_payer: w.relayer });

    // ---------------- results ----------------
    println!("\nCompute units (Mollusk, Agave 4.1 runtime, all features on; per-tx cap 1,400,000)");
    println!("| {:<44} | {:>9} | {:>9} | {:>9} |", "instruction", "total CU", "pm-AMM", "veiled");
    for r in &rows {
        print_row(r);
    }
    println!("\nTransaction size (1 signature = relayer; legacy/v0 add SetComputeUnitLimit + SetComputeUnitPrice)");
    println!("| {:<44} | {:>8} | {:>9} | {:>6} | {:>8} | {:>8} | {:>9} | {:>6} | {:>8} |", "instruction", "ix accts", "tx keys", "legacy", "v0 noALT", "v0 1 ALT", "v0 2 ALTs", "v1", "static*");
    println!("(! = over the limit: 1,232 B legacy/v0, 4,096 B v1. tx keys = unique keys incl. programs and fee payer. static* = keys left inline with 1 ALT)");
    for r in &rows {
        size_row(&w, r);
    }
}

fn cb_ixs() -> Vec<Instruction> {
    let mut lim = vec![2u8];
    lim.extend_from_slice(&600_000u32.to_le_bytes());
    let mut price = vec![3u8];
    price.extend_from_slice(&100_000u64.to_le_bytes());
    vec![ix(COMPUTE_BUDGET, lim, vec![]), ix(COMPUTE_BUDGET, price, vec![])]
}

/// Global ALT: pool-wide accounts. Market ALT: per-market accounts (created by register_market in production).
fn alts(w: &W) -> (AddressLookupTableAccount, AddressLookupTableAccount) {
    let global = AddressLookupTableAccount {
        key: Pubkey::new_unique(),
        addresses: vec![w.config, w.tree, w.authority, w.pool_usdc, w.relayer_usdc, PM_AMM, w.usdc_mint, w.dao_usdc, TOKEN, SYSTEM],
    };
    let market = AddressLookupTableAccount {
        key: Pubkey::new_unique(),
        addresses: vec![w.record, w.pool_yes, w.pool_no, w.market, w.yes_mint, w.no_mint, w.vault, w.creator_usdc],
    };
    (global, market)
}

fn size_row(w: &W, r: &Row) {
    let mut ixs = cb_ixs();
    ixs.push(r.ix.clone());
    let sig = 1 + 64;
    let lm = VersionedMessage::Legacy(legacy::Message::new(&ixs, Some(&r.fee_payer)));
    lm.sanitize().unwrap();
    let keys = lm.static_account_keys().len();
    let legacy = lm.serialize().len() + sig;
    let v0_of = |alts: &[AddressLookupTableAccount]| {
        let m = VersionedMessage::V0(v0::Message::try_compile(&r.fee_payer, &ixs, alts, Hash::default()).unwrap());
        m.sanitize().unwrap();
        (m.serialize().len() + sig, m.static_account_keys().len())
    };
    let (g, m) = alts(w);
    let mut one = g.clone();
    one.addresses.extend(m.addresses.iter().copied());
    let (v0_none, _) = v0_of(&[]);
    let (v0_one, static_one) = v0_of(&[one]);
    let (v0_two, _) = v0_of(&[g, m]);
    let cfg = v1::TransactionConfig::empty().with_compute_unit_limit(600_000).with_priority_fee(60_000);
    let v1m = v1::Message::try_compile_with_config(&r.fee_payer, std::slice::from_ref(&r.ix), Hash::default(), cfg).unwrap();
    v1m.validate().unwrap();
    let v1 = VersionedMessage::V1(v1m).serialize().len() + 64;
    let fit = |n: usize, lim: usize| if n <= lim { format!("{n}") } else { format!("{n}!") };
    println!(
        "| {:<44} | {:>8} | {:>9} | {:>6} | {:>8} | {:>8} | {:>9} | {:>6} | {:>8} |",
        r.name, r.ix.accounts.len(), keys, fit(legacy, 1232), fit(v0_none, 1232), fit(v0_one, 1232), fit(v0_two, 1232), fit(v1, 4096), static_one
    );
}


/// Scan for pm-AMM's most expensive swap: extreme prices put Phi^-1 (accrual) and the root search (buy) in their
/// tail branches. Then run one private BUY on the worst market found to check the whole transaction still fits.
#[test]
fn pmamm_swap_cu_worst_case() {
    let mut worst = (0u64, String::new(), 0u16, 0i64, 0u8);
    println!("pm-AMM direct swap CU by initial price, time since last touch, direction (1,000 USDC liquidity, 24 h market):");
    for bps in [100u16, 300, 1000, 2500, 5000, 7500, 9000, 9700, 9900] {
        let mut w = setup_with(bps, 86_400, 1_000 * USDC);
        let mut line = format!("  p0={:>5.1}%:", bps as f64 / 100.0);
        for (t, tl) in [(0i64, "0s"), (60, "1m"), (43_200, "12h"), (86_399, "end-1s")] {
            for (dir, dl) in [(0u8, "buyY"), (1, "buyN"), (2, "sellY")] {
                let snap = w.env.accts.clone();
                let (ok, cu, _) = direct_swap(&mut w, t, dir, 20 * USDC);
                w.env.accts = snap;
                line += &format!(" {tl}/{dl}={}{}", cu / 1000, if ok { "k" } else { "k(fail)" });
                if ok && cu > worst.0 {
                    worst = (cu, format!("p0={bps} t={tl} {dl}"), bps, t, dir);
                }
            }
        }
        println!("{line}");
    }
    // Push a 50% market to the tail with a huge buy, then trade after time passes.
    let mut w = setup_with(5000, 86_400, 1_000 * USDC);
    let (ok, cu, _) = direct_swap(&mut w, 60, 0, 1_900 * USDC);
    println!("  p0=50%, buy 1,900 USDC YES at +1m (moves price to the tail): ok={ok} CU={cu}");
    for (t, tl) in [(3_600i64, "+1h"), (80_000, "+22h")] {
        for (dir, dl) in [(0u8, "buyY"), (1, "buyN"), (2, "sellY")] {
            let snap = w.env.accts.clone();
            let (ok, cu, _) = if dir == 2 {
                // sell YES bought right after the big buy, at +1m, then sold at t
                let trader = Pubkey::new_unique();
                let (a, b, c) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
                w.env.fund(&trader, 10_000_000_000);
                w.env.add_token_account(&a, &w.usdc_mint, &trader, 100 * USDC);
                w.env.add_token_account(&b, &w.yes_mint, &trader, 0);
                w.env.add_token_account(&c, &w.no_mint, &trader, 0);
                assert!(swap_as(&mut w, &trader, &a, &b, &c, 0, 20 * USDC).0);
                w.env.set_time(T0 + t);
                let amt = w.env.token_amount(&b) / 2;
                swap_as(&mut w, &trader, &a, &b, &c, 2, amt)
            } else {
                w.env.set_time(T0 + t);
                let trader = Pubkey::new_unique();
                let (a, b, c) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
                w.env.fund(&trader, 10_000_000_000);
                w.env.add_token_account(&a, &w.usdc_mint, &trader, 100 * USDC);
                w.env.add_token_account(&b, &w.yes_mint, &trader, 0);
                w.env.add_token_account(&c, &w.no_mint, &trader, 0);
                swap_as(&mut w, &trader, &a, &b, &c, dir, 20 * USDC)
            };
            w.env.accts = snap;
            println!("    then {tl} {dl}: ok={ok} CU={cu}");
            if ok && cu > worst.0 {
                worst = (cu, format!("tail market {tl} {dl}"), 0, t, dir);
            }
        }
    }
    println!("worst pm-AMM direct swap: {} CU ({})", worst.0, worst.1);

    // Private BUY then SELL on a 99% market, each one minute after the last touch (both pay accrual).
    let mut w = setup_with(9900, 86_400, 1_000 * USDC);
    w.env.set_time(T0 + 60);
    let a = action(20 * USDC, 1, 1, 1, FEE, 401);
    let (ix_buy, p) = w.build(1, 1, 0, [Note { amount: 100 * USDC, blinding: 101, index: Some(0) }, Note { amount: 0, blinding: 201, index: None }], 301, &a);
    let yes0 = w.env.token_amount(&w.pool_yes);
    let o = w.env.exec(&ix_buy);
    assert!(o.ok, "worst-case private buy: {}", o.err);
    let yes_got = w.env.token_amount(&w.pool_yes) - yes0;
    println!("private BUY on p0=99% market at +1m: total CU={} (pm-AMM CPI {})", o.cu, o.cu_of(&PM_AMM)[0]);
    w.leaves.push(p.change);
    w.leaves.push(commitment(2, MARKET_ID, 1, yes_got, &owner_blind(SK, 401)));
    w.env.set_time(T0 + 120);
    let a = action(yes_got / 2, 2, 1, 1, FEE, 402);
    let (ix_sell, _) = w.build(2, MARKET_ID, 1, [Note { amount: yes_got, blinding: 401, index: Some(3) }, Note { amount: 0, blinding: 202, index: None }], 302, &a);
    let o = w.env.exec(&ix_sell);
    assert!(o.ok, "worst-case private sell: {}", o.err);
    println!("private SELL on p0=99% market at +2m: total CU={} (pm-AMM CPI {})", o.cu, o.cu_of(&PM_AMM)[0]);
}
