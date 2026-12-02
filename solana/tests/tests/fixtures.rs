//! A's fixtures (circuits/fixtures/v2.json): proofs made off-chain against a fixed tree, checked by the program with
//! public inputs it rebuilds itself. The fixture market and fee account are placeholders, so the test writes the
//! tree, a MarketRecord for the placeholder market and the token accounts directly.
use anchor_lang::AccountSerialize;
use veiled_tests::*;

struct Fx {
    env: Env,
    f: serde_json::Value,
    alice: usize,
    bob: usize,
    market: Pubkey,
    fee_to: Pubkey,
}

fn setup() -> Fx {
    let f = fixtures();
    assert_eq!(f["placeholders"]["programId"]["base58"].as_str().unwrap(), VEILED.to_string());
    assert_eq!(f["placeholders"]["cluster"].as_u64().unwrap(), CLUSTER_LOCALNET as u64);
    let mut env = Env::new();
    let alice = env.add_wallet(fixture_wallet(&f, "alice"), 0);
    let bob = env.add_wallet(fixture_wallet(&f, "bob"), 0);
    // The whole fixture tree (16 leaves), every intermediate root in the ring.
    let leaves: Vec<[u8; 32]> = f["tree"]["leaves"].as_array().unwrap().iter().map(|l| from_dec(l.as_str().unwrap())).collect();
    let t = host_tree(&leaves);
    for r in f["tree"]["roots"].as_array().unwrap() {
        assert!(t.knows_root(&h32(r["rootHex"].as_str().unwrap())), "fixture root in the ring");
    }
    env.write_tree(&t);
    env.leaves = leaves;
    env.mint_usdc(&POOL_USDC_ADDRESS, 1_000 * USDC);
    let fee_to: Pubkey = f["placeholders"]["feeRecipientTokenAccount"]["base58"].as_str().unwrap().parse().unwrap();
    let rk = env.relayer.pubkey();
    env.token_account_at(fee_to, &rk, 0);
    let market: Pubkey = f["placeholders"]["market"]["base58"].as_str().unwrap().parse().unwrap();
    Fx { env, f, alice, bob, market, fee_to }
}

/// Writes a MarketRecord (and the pool outcome accounts) for the placeholder market, with a pm-AMM-owned market
/// account cloned from a real one (market_id patched to the fixture's), so every on-chain check before the pm-AMM
/// CPI passes and the proof is verified against the fixture's market.
fn placeholder_market(fx: &mut Fx, settled_side: Option<u8>) -> Market {
    let real = fx.env.market(1_000);
    let rm = fx.env.markets[real].clone();
    let id: u64 = fx.f["placeholders"]["marketId"].as_str().unwrap().parse().unwrap();
    let mut data = fx.env.svm.get_account(&rm.key).unwrap().data;
    data[40..48].copy_from_slice(&id.to_le_bytes());
    let mk = fx.market;
    fx.env.put(mk, data, PM_AMM);
    let m = Market {
        id,
        key: mk,
        yes_mint: rm.yes_mint,
        no_mint: rm.no_mint,
        vault: rm.vault,
        record: record_pda(&mk),
        pool_yes: position_pda(&mk, YES),
        pool_no: position_pda(&mk, NO),
        creator: rm.creator,
        creator_usdc: rm.creator_usdc,
        end_ts: rm.end_ts,
    };
    fx.env.token_account_of(m.pool_yes, &rm.yes_mint, &AUTHORITY_ADDRESS, 0);
    fx.env.token_account_of(m.pool_no, &rm.no_mint, &AUTHORITY_ADDRESS, 0);
    let rec = MarketRecord {
        market: mk,
        market_id: id,
        yes_mint: m.yes_mint,
        no_mint: m.no_mint,
        pool_yes: m.pool_yes,
        pool_no: m.pool_no,
        curated: false,
        listed: true,
        settled: settled_side.is_some(),
        winning_side: settled_side.unwrap_or(0),
        bump: Pubkey::find_program_address(&[MARKET_RECORD_SEED, mk.as_ref()], &VEILED).1,
    };
    let mut buf = Vec::new();
    rec.try_serialize(&mut buf).unwrap();
    buf.resize(8 + <MarketRecord as anchor_lang::Space>::INIT_SPACE, 0);
    fx.env.put(m.record, buf, VEILED);
    fx.env.markets.push(m.clone());
    m
}

/// Submits fixture `t` (attestation for WITHDRAW recipients).
fn submit(fx: &mut Fx, t: &serde_json::Value, market: Option<&Market>) -> Res {
    let (nf1, nf2, args) = fixture_args(t);
    let withdraw = args.action == ACTION_WITHDRAW;
    let usdc = fx.env.usdc;
    let acc = veiled::accounts::Transact {
        relayer: fx.env.relayer.pubkey(),
        config: CONFIG_ADDRESS,
        tree: TREE_ADDRESS,
        nullifier1: nullifier_pda(&nf1),
        nullifier2: nullifier_pda(&nf2),
        authority: AUTHORITY_ADDRESS,
        pool_usdc: POOL_USDC_ADDRESS,
        relayer_usdc: fx.fee_to,
        token_program: TOKEN_PROGRAM_ID,
        system_program: SYSTEM,
        record: market.map(|m| m.record),
        pool_yes: market.map(|m| m.pool_yes),
        pool_no: market.map(|m| m.pool_no),
        pm_amm_program: market.map(|_| PM_AMM),
        market: market.map(|m| m.key),
        collateral_mint: market.map(|_| usdc),
        yes_mint: market.map(|m| m.yes_mint),
        no_mint: market.map(|m| m.no_mint),
        market_vault: market.map(|m| m.vault),
        dao_usdc: market.map(|_| fx.env.dao_usdc),
        creator_usdc: market.map(|m| m.creator_usdc),
        recipient_usdc: withdraw.then(|| ata(&args.recipient, &usdc)),
        instructions: withdraw.then_some(INSTRUCTIONS_SYSVAR_ID),
        event_authority: EVENT_AUTHORITY,
        program: VEILED,
    };
    let mut ixs = vec![];
    if withdraw {
        ixs.push(fx.env.attestation_ix(&args.recipient, fx.env.now() + 60));
    }
    let recipient = args.recipient;
    ixs.push(fx.env.transact_ix_with(nf1, nf2, args, acc));
    let _ = recipient;
    let r = fx.env.relayer.insecure_clone();
    fx.env.send(&ixs, &[&r])
}

#[test]
fn fixture_withdraw_alice_and_bob() {
    let mut fx = setup();
    let t = fx.f["transacts"]["WITHDRAW"].clone();
    let (_, _, args) = fixture_args(&t);
    let to = fx.env.wallet_usdc(fx.alice);
    let sent = ok(submit(&mut fx, &t, None));
    assert_eq!(fx.env.balance(&to), args.out_amount - args.fee);
    assert_eq!(fx.env.balance(&fx.fee_to), args.fee);
    let ev = &cpi_events::<events::Leaves>(&sent)[0];
    assert_eq!(hex::encode(ev.left), t["insert"]["leftHex"].as_str().unwrap());
    assert_eq!(ev.right, [0u8; 32]);
    println!("CU fixture WITHDRAW: {:?}", sent.cu);

    let t = fx.f["transacts"]["WITHDRAW_BOB"].clone();
    let (_, _, args) = fixture_args(&t);
    ok(submit(&mut fx, &t, None));
    assert_eq!(fx.env.balance(&fx.env.wallet_usdc(fx.bob)), args.out_amount - args.fee);
    // Replays fail.
    let t = fx.f["transacts"]["WITHDRAW"].clone();
    assert_veiled_err(submit(&mut fx, &t, None), VeiledError::NullifierSpent);
}

#[test]
fn fixture_redeem_settled_market() {
    let mut fx = setup();
    let t = fx.f["transacts"]["REDEEM"].clone();
    let (_, _, args) = fixture_args(&t);
    let m = placeholder_market(&mut fx, Some(args.side));
    let pool0 = fx.env.balance(&POOL_USDC_ADDRESS);
    let sent = ok(submit(&mut fx, &t, Some(&m)));
    let ev = &cpi_events::<events::Leaves>(&sent)[0];
    assert_eq!(ev.minted_amount, args.out_amount - args.fee);
    assert_eq!(hex::encode(ev.left), t["insert"]["leftHex"].as_str().unwrap());
    assert_eq!(hex::encode(ev.right), t["insert"]["rightHex"].as_str().unwrap(), "minted note equals A's");
    assert_eq!(fx.env.balance(&POOL_USDC_ADDRESS), pool0 - args.fee);
    // The same proof against the losing side.
    let mut fx2 = setup();
    let other = if args.side == YES { NO } else { YES };
    let m2 = placeholder_market(&mut fx2, Some(other));
    assert_veiled_err(submit(&mut fx2, &t, Some(&m2)), VeiledError::LosingSide);
}

#[test]
fn fixture_buy_and_sell_proofs_verify_on_chain() {
    // The placeholder market is not a real pm-AMM market, so the swap CPI fails, but only after the program
    // accepted the proof with the public inputs it rebuilt (kind/asset/sub from the record, ext hash with the
    // record's market).
    for name in ["BUY", "SELL"] {
        let mut fx = setup();
        let m = placeholder_market(&mut fx, None);
        let t = fx.f["transacts"][name].clone();
        let f = assert_failed(submit(&mut fx, &t, Some(&m)));
        assert_ne!(f.code(), Some(code_of(VeiledError::InvalidProof)), "{name}: proof must verify");
        assert!(f.has_log("Program GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y invoke"), "{name} reached the pm-AMM CPI");
    }
}

#[test]
fn fixture_negatives() {
    let f = fixtures();
    let neg = f["negative"].as_object().unwrap().clone();
    assert_eq!(neg.len(), 10);
    for (name, t) in neg {
        let mut fx = setup();
        let (nf1, nf2, args) = fixture_args(&t);
        let market = (args.action != ACTION_WITHDRAW).then(|| placeholder_market(&mut fx, None));
        let expect = match name.as_str() {
            "withdraw_wrong_origin" => code_of(VeiledError::WrongOrigin),
            "reveal_on_buy" => code_of(VeiledError::BadReveal),
            "same_note_twice" => code_of(VeiledError::DuplicateNullifier),
            "withdraw_origin_swapped" | "transfer_mint_to_other_pk" | "transfer_change_to_other_pk" | "bad_proof"
            | "bad_proof_other_statement" | "fee_tampered" | "root_swapped" => code_of(VeiledError::InvalidProof),
            other => panic!("unknown negative fixture {other}"),
        };
        let r = submit(&mut fx, &t, market.as_ref());
        match r {
            Ok(_) => panic!("{name}: accepted ({})", t["expect"]),
            Err(e) => assert_eq!(e.code(), Some(expect), "{name} ({}): {:?}\n{}", t["expect"], e.err, e.logs.join("\n")),
        }
        assert!(!fx.env.exists(&nullifier_pda(&nf1)) && !fx.env.exists(&nullifier_pda(&nf2)), "{name}: nothing recorded");
    }
}
