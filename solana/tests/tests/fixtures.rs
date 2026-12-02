//! A's fixtures (circuits/fixtures/v2.json): 128-byte compressed proofs made off-chain against a fixed tree 0, checked
//! by the program with public inputs it rebuilds itself. The fee recipient is Treasury USDC (§12 F-01); the fixture
//! market is a placeholder, so the test writes the tree, a MarketRecord for the placeholder market and its accounts
//! directly. `valid_until` is fixed (2,000,000,000), so the clock is set inside `submitClockWindow` (§12 I-07).
use anchor_lang::AccountSerialize;
use veiled_tests::*;

struct Fx {
    env: Env,
    f: serde_json::Value,
    alice: usize,
    bob: usize,
    market: Pubkey,
}

fn setup() -> Fx {
    let f = fixtures();
    assert_eq!(f["placeholders"]["programId"]["base58"].as_str().unwrap(), VEILED.to_string());
    assert_eq!(f["placeholders"]["cluster"].as_u64().unwrap(), CLUSTER_LOCALNET as u64);
    assert_eq!(f["placeholders"]["treeId"].as_u64().unwrap(), 0);
    let mut env = Env::new();
    let w = &f["placeholders"]["submitClockWindow"];
    let from: i64 = w["from"].as_str().unwrap().parse().unwrap();
    let until: i64 = w["until"].as_str().unwrap().parse().unwrap();
    assert_eq!(until - from, MAX_VALID_FOR);
    env.set_time(from + 120);
    let alice = env.add_wallet(fixture_wallet(&f, "alice"), 0);
    let bob = env.add_wallet(fixture_wallet(&f, "bob"), 0);
    // The whole fixture tree (16 leaves), every intermediate root in the ring.
    let leaves: Vec<[u8; 32]> = f["tree"]["leaves"].as_array().unwrap().iter().map(|l| from_dec(l.as_str().unwrap())).collect();
    assert_eq!(f["tree"]["id"].as_u64().unwrap(), 0);
    let t = host_tree(0, &leaves);
    for r in f["tree"]["roots"].as_array().unwrap() {
        assert!(t.knows_root(&h32(r["rootHex"].as_str().unwrap())), "fixture root in the ring");
    }
    env.write_tree(&t);
    env.trees[0] = leaves;
    env.mint_usdc(&POOL_USDC_ADDRESS, 1_000 * USDC);
    let fee_to: Pubkey = f["placeholders"]["feeRecipientTokenAccount"]["base58"].as_str().unwrap().parse().unwrap();
    assert_eq!(fee_to, TREASURY_ADDRESS);
    let market: Pubkey = f["placeholders"]["market"]["base58"].as_str().unwrap().parse().unwrap();
    Fx { env, f, alice, bob, market }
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
        tree: tree_pda(fx.env.active_tree()),
        input_tree: tree_pda(args.tree_id),
        nullifier1: nullifier_pda(&nf1),
        nullifier2: nullifier_pda(&nf2),
        authority: AUTHORITY_ADDRESS,
        pool_usdc: POOL_USDC_ADDRESS,
        treasury_usdc: TREASURY_ADDRESS,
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
        venue_market: None,
        venue_program: None,
        venue_config: None,
        venue_vault: None,
        event_authority: EVENT_AUTHORITY,
        program: VEILED,
    };
    let mut ixs = vec![];
    if withdraw {
        ixs.push(fx.env.attestation_ix(&args.recipient, fx.env.now() + 60));
    }
    ixs.push(fx.env.transact_ix_with(nf1, nf2, args, acc));
    let r = fx.env.relayer.insecure_clone();
    fx.env.send(&ixs, &[&r])
}

#[test]
fn fixture_withdraw_alice_and_bob() {
    let mut fx = setup();
    let t = fx.f["transacts"]["WITHDRAW"].clone();
    let (_, _, args) = fixture_args(&t);
    let to = fx.env.wallet_usdc(fx.alice);
    let treasury0 = fx.env.balance(&TREASURY_ADDRESS);
    let sent = ok(submit(&mut fx, &t, None));
    assert_eq!(fx.env.balance(&to), args.out_amount - args.fee);
    assert_eq!(fx.env.balance(&TREASURY_ADDRESS), treasury0 + args.fee);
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
    assert_eq!(neg.len(), 11);
    for (name, t) in neg {
        let mut fx = setup();
        let (nf1, nf2, args) = fixture_args(&t);
        let market = (args.action != ACTION_WITHDRAW).then(|| placeholder_market(&mut fx, None));
        let expect = match name.as_str() {
            "withdraw_wrong_origin" => code_of(VeiledError::WrongOrigin),
            "reveal_on_buy" => code_of(VeiledError::BadReveal),
            "same_note_twice" => code_of(VeiledError::DuplicateNullifier),
            // C's x has no curve point: decompression fails with a program error (no panic).
            "proof_not_on_curve" => code_of(VeiledError::BadProofEncoding),
            // A flipped bit in C's x still decompresses to a valid point: the pairing rejects it.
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

// ------------------------------------------------------------------ compressed proof encoding (§12)

mod encoding {
    use super::*;
    use ark_bn254::{Fq, Fq2, G1Affine, G2Affine};
    use ark_ff::{BigInteger, PrimeField};
    use num_bigint::BigUint;

    /// p (the BN254 base field modulus), 32 bytes big-endian.
    fn p_be() -> [u8; 32] {
        Fq::MODULUS.to_bytes_be().try_into().unwrap()
    }

    fn be(x: &BigUint) -> [u8; 32] {
        let b = x.to_bytes_be();
        assert!(b.len() <= 32);
        let mut o = [0u8; 32];
        o[32 - b.len()..].copy_from_slice(&b);
        o
    }

    fn fq_be(x: Fq) -> [u8; 32] {
        x.into_bigint().to_bytes_be().try_into().unwrap()
    }

    /// Smallest x ≥ 1 with no G1 point (x³ + 3 is not a square).
    fn g1_x_off_curve() -> [u8; 32] {
        let x = (1u64..).find(|&x| G1Affine::get_point_from_x_unchecked(Fq::from(x), false).is_none()).unwrap();
        be(&BigUint::from(x))
    }

    /// x = (c0, c1) with no point on the G2 twist.
    fn g2_x_off_curve() -> [u8; 64] {
        let (c0, c1) = (1u64..).map(|i| (i, 1u64)).find(|&(a, b)| G2Affine::get_point_from_x_unchecked(Fq2::new(Fq::from(a), Fq::from(b)), false).is_none()).unwrap();
        let mut o = [0u8; 64];
        o[..32].copy_from_slice(&be(&BigUint::from(c1)));
        o[32..].copy_from_slice(&be(&BigUint::from(c0)));
        o
    }

    /// A point on the G2 twist curve outside the r-order subgroup (compressed x.c1 || x.c0, no flags).
    fn g2_not_in_subgroup() -> [u8; 64] {
        let p = (1u64..)
            .filter_map(|i| G2Affine::get_point_from_x_unchecked(Fq2::new(Fq::from(i), Fq::from(2u64)), false))
            .find(|p| p.is_on_curve() && !p.is_in_correct_subgroup_assuming_on_curve())
            .unwrap();
        let mut o = [0u8; 64];
        o[..32].copy_from_slice(&fq_be(p.x.c1));
        o[32..].copy_from_slice(&fq_be(p.x.c0));
        o
    }

    /// Compute units the veiled invocation consumed before it failed.
    fn consumed(f: &Failed) -> u64 {
        let prefix = format!("Program {VEILED} consumed ");
        f.logs.iter().rev().find_map(|l| l.strip_prefix(&prefix)?.split(' ').next()?.parse().ok()).unwrap()
    }

    #[test]
    fn malformed_or_non_canonical_points_fail_with_a_program_error() {
        // Every variant is submitted as Alice's WITHDRAW fixture with only the proof changed: nothing before the proof
        // check fails, so each result is the verifier's. Never a panic (that would be ProgramFailedToComplete, not
        // a custom code), never accepted.
        let mut fx = setup();
        let t = fx.f["transacts"]["WITHDRAW"].clone();
        let (nf1, nf2, args) = fixture_args(&t);
        let good = args.proof;
        let p = p_be();
        let p_big = BigUint::from_bytes_be(&p);
        let run = |fx: &mut Fx, name: &str, proof: [u8; 128], want: VeiledError| -> Failed {
            let mut t = t.clone();
            t["args"]["proof"] = serde_json::Value::String(hex::encode(proof));
            let f = match submit(fx, &t, None) {
                Ok(_) => panic!("{name}: accepted"),
                Err(f) => f,
            };
            assert_eq!(f.code(), Some(code_of(want)), "{name}: {:?}\n{}", f.err, f.logs.join("\n"));
            assert!(!fx.env.exists(&nullifier_pda(&nf1)) && !fx.env.exists(&nullifier_pda(&nf2)), "{name}: nothing recorded");
            println!("{name}: {want:?} after {} CU", consumed(&f));
            f
        };
        let with = |at: std::ops::Range<usize>, bytes: &[u8]| {
            let mut q = good;
            q[at].copy_from_slice(bytes);
            q
        };
        let (a, b, c) = (0..32, 32..96, 96..128);
        let bad = VeiledError::BadProofEncoding;

        // G1 (A; C is covered by A's proof_not_on_curve fixture and below).
        let mut inf = [0u8; 32];
        inf[0] = 0x40;
        run(&mut fx, "A = point at infinity (flag)", with(a.clone(), &inf), bad);
        run(&mut fx, "A = all zero", with(a.clone(), &[0u8; 32]), bad);
        let mut q = good;
        q[0] |= 0xc0;
        run(&mut fx, "A with both flags", q, bad);
        let mut x = p;
        x[0] |= good[0] & 0x80;
        run(&mut fx, "A.x = p", with(a.clone(), &x), bad);
        let fa = run(&mut fx, "A.x not on the curve", with(a.clone(), &g1_x_off_curve()), bad);
        // x and x + p name the same field element: only the canonical one decompresses. The generator (1, 2) has
        // x = 1, so x + p still fits under the two flag bits.
        let one = be(&BigUint::from(1u8));
        run(&mut fx, "A = generator, canonical (decompresses; pairing fails)", with(a.clone(), &one), VeiledError::InvalidProof);
        let alias = be(&(BigUint::from(1u8) + &p_big));
        assert_eq!(alias[0] & 0xc0, 0);
        run(&mut fx, "A = generator, x + p alias", with(a.clone(), &alias), bad);
        let mut q = good;
        q[0] ^= 0x80;
        run(&mut fx, "A sign flipped (-A, a valid point)", q, VeiledError::InvalidProof);

        // G2 (B = x.c1 || x.c0).
        let mut inf = [0u8; 64];
        inf[0] = 0x40;
        run(&mut fx, "B = point at infinity (flag)", with(b.clone(), &inf), bad);
        run(&mut fx, "B = all zero", with(b.clone(), &[0u8; 64]), bad);
        let mut q = good;
        q[32] |= 0xc0;
        run(&mut fx, "B with both flags", q, bad);
        let mut x = [0u8; 64];
        x[..32].copy_from_slice(&p);
        x[32..].copy_from_slice(&good[64..96]);
        x[0] |= good[32] & 0x80;
        run(&mut fx, "B.x.c1 = p", with(b.clone(), &x), bad);
        // B.x.c0 + p always fits (no flags in the second half): an alias of B itself.
        let c0 = BigUint::from_bytes_be(&good[64..96]) + &p_big;
        run(&mut fx, "B.x.c0 + p alias of the real B", with(64..96, &be(&c0)), bad);
        let fb = run(&mut fx, "B.x not on the twist", with(b.clone(), &g2_x_off_curve()), bad);
        let mut q = good;
        q[32] ^= 0x80;
        run(&mut fx, "B sign flipped (-B, a valid point)", q, VeiledError::InvalidProof);
        // On the twist but outside the r-order subgroup: decompression does not check the subgroup; the pairing
        // syscall does, and fails.
        let ns = g2_not_in_subgroup();
        for flag in [0u8, 0x80] {
            let mut x = ns;
            x[0] |= flag;
            run(&mut fx, &format!("B not in the subgroup (flag {flag:#x})"), with(b.clone(), &x), VeiledError::InvalidProof);
        }

        // C.
        let mut inf = [0u8; 32];
        inf[0] = 0x40;
        run(&mut fx, "C = point at infinity (flag)", with(c.clone(), &inf), bad);
        let mut x = p;
        x[0] |= good[96] & 0x80;
        run(&mut fx, "C.x = p", with(c.clone(), &x), bad);
        let fc = run(&mut fx, "C.x not on the curve", with(c.clone(), &g1_x_off_curve()), bad);

        // Cost of decompressing (and re-compressing to check) A and B: C's failure comes after both, A's before.
        println!(
            "decompression: A + B (canonical checks included) {} CU; B fails after A at +{} CU",
            consumed(&fc) - consumed(&fa),
            consumed(&fb) - consumed(&fa)
        );
        // The honest proof still verifies.
        ok(submit(&mut fx, &t, None));
    }
}
