//! The venue alone (no `veiled`): initialize, MKT_CREATE, MKT_BUY, MKT_SELL, LP_ADD, LP_WITHDRAW, close and
//! resolve, MKT_REDEEM, cancel and MKT_REFUND. Bounds, fee splits (against `veiled-fpmm` directly), 2/3/4 outcomes,
//! refusals, and the solvency invariant after every step:
//!   Σ market_credits + Σ protocol fees == vault balance.
use anchor_lang::Space;
use veiled_tests::*;
use venue::VenueCall;

struct W {
    env: Env,
    // caller_authority: a test keypair (not a PDA: the venue only checks its signature)
    auth: Keypair,
    auth_usdc: Pubkey,
}

fn world() -> W {
    let mut env = Env::new();
    let auth = Keypair::new();
    env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
    let auth_usdc = Pubkey::new_unique();
    let usdc = env.usdc;
    // The caller funds every market, trade and LP add of a test out of this account.
    env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 100_000 * USDC);
    ok(env.venue_initialize(auth.pubkey()));
    W { env, auth, auth_usdc }
}

fn meta(label: &str) -> [u8; 32] {
    let mut h = [0u8; 32];
    let d = Sha256::digest(label.as_bytes());
    h.copy_from_slice(&d);
    h
}

fn create(w: &mut W, n: u8, liquidity: u64) -> u64 {
    let hash = meta(&format!("market-{n}-{liquidity}-{}", rand::random::<u64>()));
    // The market's liquidity is in the vault when `execute` runs (as `veiled` sends it before the CPI).
    fund(w, liquidity);
    ok(w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, n, liquidity, hash, 3_600));
    venue_id(&hash)
}

/// A call with no relayer fee (the venue-alone tests are not going through `veiled`, which charges it).
fn call(action: u8, amount_in: u64, side: u8, min_output: u64) -> VenueCall {
    VenueCall { action, amount_in, side, min_output, extra: vec![] }
}

/// Tops the vault up to what the markets' books say it should hold (the venue-alone tests start from an empty
/// vault and the caller, not a note pool, is the source of every USDC).
fn back(w: &mut W, markets: &[u64]) {
    let owed: u64 = markets.iter().map(|&id| {
        let m = w.env.venue_market(id);
        m.market_credits + m.protocol_fees
    }).sum();
    let have = w.env.vault();
    if owed > have {
        fund(w, owed - have);
    }
}

/// Sends the caller's USDC for a USDC-spending action into the vault first, as `veiled` does.
fn fund(w: &mut W, amount: u64) {
    let from = w.auth_usdc;
    let tp = TOKEN_PROGRAM_ID;
    let auth = w.auth.pubkey();
    let ix = Instruction {
        program_id: tp,
        accounts: vec![
            AccountMeta::new(from, false),
            AccountMeta::new(VENUE_VAULT, false),
            AccountMeta::new_readonly(auth, true),
        ],
        data: {
            let mut d = vec![3u8];
            d.extend_from_slice(&amount.to_le_bytes());
            d
        },
    };
    let a = w.auth.insecure_clone();
    let have = w.env.balance(&from);
    let r = w.env.send(&[ix], &[&a]);
    if r.is_err() {
        panic!("fund {amount} from an account with {have}");
    }
}

/// A call that must fail: no USDC is moved into the vault (a failed call must leave the books as they were).
fn buy_must_fail(w: &mut W, id: u64, side: u8, amount: u64) -> Res {
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_BUY, amount, side, 0))
}

fn buy(w: &mut W, id: u64, side: u8, amount: u64) -> Res {
    fund(w, amount);
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_BUY, amount, side, 0))
}

fn sell(w: &mut W, id: u64, side: u8, shares: u64, min_out: u64) -> Res {
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_SELL, shares, side, min_out))
}

fn lp_add(w: &mut W, id: u64, amount: u64) -> Res {
    fund(w, amount);
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_LP_ADD, amount, 0, 0))
}

/// LP_WITHDRAW of `lp` units of LP class `side` (0 regular, 1 founder).
fn lp_withdraw(w: &mut W, id: u64, side: u8, lp: u64, min_out: u64) -> Res {
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_LP_WITHDRAW, lp, side, min_out))
}

fn redeem(w: &mut W, id: u64, side: u8, shares: u64) -> Res {
    back(w, &[id]);
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_REDEEM, shares, side, 0))
}

fn refund(w: &mut W, id: u64, side: u8, shares: u64) -> Res {
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_REFUND, shares, side, 0))
}

/// Moves the clock to the market's close time, then closes it as anyone may.
fn close(w: &mut W, id: u64) -> Res {
    // Exactly the close time: closing is allowed from then on (`now < close_ts` is the early-close case).
    let t = w.env.venue_market(id).close_ts;
    w.env.set_time(t);
    close_now(w, id)
}

/// Closes without moving the clock.
fn close_now(w: &mut W, id: u64) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CloseMarket { signer: w.auth.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) }
            .to_account_metas(None),
        data: venue::instruction::CloseMarket {}.data(),
    };
    let a = w.auth.insecure_clone();
    w.env.send(&[ix], &[&a])
}

fn resolve(w: &mut W, id: u64, winner: u8) -> Res {
    let admin = w.env.admin.insecure_clone();
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ResolveAdmin { admin: admin.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) }
            .to_account_metas(None),
        data: venue::instruction::ResolveAdmin { winner }.data(),
    };
    w.env.send(&[ix], &[&admin])
}

fn cancel(w: &mut W, id: u64, signer: &Keypair) -> Res {
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelMarket { signer: signer.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) }
            .to_account_metas(None),
        data: venue::instruction::CancelMarket {}.data(),
    };
    let s = signer.insecure_clone();
    w.env.send(&[ix], &[&s])
}

#[test]
fn initialize_creates_config_and_vault_once_only() {
    let mut env = Env::new();
    let auth = Keypair::new();
    ok(env.venue_initialize(auth.pubkey()));
    let cfg = env.venue_config();
    assert_eq!((cfg.admin, cfg.caller_authority), (env.admin.pubkey(), auth.pubkey()));
    assert_eq!((cfg.protocol_fee_bps, cfg.creator_fee_bps, cfg.lp_fee_bps), (50, 50, 100));
    assert_eq!(cfg.total_fee_bps().unwrap(), 200);
    assert_eq!(cfg.vault, VENUE_VAULT);
    assert_eq!(cfg.paused, 0);
    // The vault is an SPL account owned by the venue PDA.
    let a = env.svm.get_account(&VENUE_VAULT).unwrap();
    assert_eq!(a.owner, TOKEN_PROGRAM_ID);
    assert_eq!(&a.data[32..64], VENUE_CONFIG.as_ref());
    assert_eq!(&a.data[..32], env.usdc.as_ref());
    // Again fails (the config account exists).
    let r = env.venue_initialize(auth.pubkey());
    assert!(r.is_err());
    // A non-upgrade-authority signer is refused: the program data names the admin.
    let mut env2 = Env::new();
    let stranger = Keypair::new();
    env2.svm.airdrop(&stranger.pubkey(), 100_000_000_000).unwrap();
    let p = venue_params(stranger.pubkey(), env2.guardian.pubkey());
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::Initialize {
            admin: stranger.pubkey(),
            config: VENUE_CONFIG,
            vault: VENUE_VAULT,
            usdc_mint: env2.usdc,
            program: VENUE,
            program_data: pda(&[VENUE.as_ref()], &LOADER_V3),
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::Initialize { params: p }.data(),
    };
    assert_code(env2.send(&[ix], &[&stranger]), venue_code_of(VenueError::NotUpgradeAuthority));
}

#[test]
fn initialize_rejects_bad_params() {
    let mut env = Env::new();
    let auth = Keypair::new();
    let admin = env.admin.insecure_clone();
    let usdc = env.usdc;
    let mk = |p: venue::InitializeParams| Instruction {
        program_id: VENUE,
        accounts: venue::accounts::Initialize {
            admin: admin.pubkey(),
            config: VENUE_CONFIG,
            vault: VENUE_VAULT,
            usdc_mint: usdc,
            program: VENUE,
            program_data: pda(&[VENUE.as_ref()], &LOADER_V3),
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::Initialize { params: p }.data(),
    };
    // Each bad parameter is refused; the config does not exist yet, so each attempt is independent.
    let mut p = venue_params(auth.pubkey(), env.guardian.pubkey());
    p.protocol_fee_bps = 400;
    p.creator_fee_bps = 400;
    p.lp_fee_bps = 300; // 1,100 > 1,000
    assert_code(env.send(&[mk(p)], &[&admin]), venue_code_of(VenueError::BadConfig));
    let mut p = venue_params(auth.pubkey(), env.guardian.pubkey());
    p.caller_authority = Pubkey::default();
    assert_code(env.send(&[mk(p)], &[&admin]), venue_code_of(VenueError::BadConfig));
    // Then the good one; after that, the config exists.
    let p = venue_params(auth.pubkey(), env.guardian.pubkey());
    ok(env.send(&[mk(p)], &[&admin]));
    // A new deployment charges the default creation fee (an upgraded account reads 0 until `set_creation_fee`).
    assert_eq!(env.venue_config().creation_fee, venue::DEFAULT_CREATION_FEE);
    assert_eq!(venue::DEFAULT_CREATION_FEE, 5 * USDC);
}

#[test]
fn create_buy_sell_lifecycle_two_outcomes() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let m = w.env.venue_market(id);
    assert_eq!((m.n, m.status, m.total_lp), (2, venue::STATUS_ACTIVE, 100 * USDC));
    assert_eq!(m.reserves, [50 * USDC, 50 * USDC, 0, 0]);
    assert_eq!(m.market_credits, 100 * USDC);
    w.env.check_venue_solvent(&[id]);

    // BUY 10 USDC of outcome 1.
    let before = w.env.venue_market(id);
    ok(buy(&mut w, id, 1, 10 * USDC));
    let after = w.env.venue_market(id);
    assert!(after.outcome_shares[0] > 0);
    assert_eq!(after.trades, 1);
    // Fee split is exactly the crate's.
    let crate_buy = veiled_fpmm::buy(
        before.reserves.map(|v| v as u128),
        2,
        1,
        10 * USDC as u128,
        50,
        50,
    )
    .unwrap();
    assert_eq!(after.protocol_fees, crate_buy.fees.protocol as u64);
    assert_eq!(after.creator_fees, crate_buy.fees.creator as u64);
    assert_eq!(after.outcome_shares[0], crate_buy.shares_out as u64);
    assert_eq!(after.reserves, crate_buy.reserves.map(|v| v as u64));
    w.env.check_venue_solvent(&[id]);
    // K-1: the first trade of a slot snapshots the reserves it started from.
    assert_eq!(after.snap_reserves, before.reserves);
    assert_eq!(after.snap_slot, w.env.svm.get_sysvar::<Clock>().slot);

    // SELL half the shares.
    let half = after.outcome_shares[0] / 2;
    let crate_sell = veiled_fpmm::sell(
        after.reserves.map(|v| v as u128),
        2,
        1,
        half as u128,
        0,
        50,
        50,
        100,
    )
    .unwrap();
    let auth0 = w.env.balance(&w.auth_usdc);
    ok(sell(&mut w, id, 1, half, 0));
    let post = w.env.venue_market(id);
    assert_eq!(post.protocol_fees - after.protocol_fees, crate_sell.fees.protocol as u64);
    assert_eq!(post.creator_fees - after.creator_fees, crate_sell.fees.creator as u64);
    assert_eq!(post.lp_fees - after.lp_fees, crate_sell.fees.lp as u64);
    assert_eq!(w.env.balance(&w.auth_usdc) - auth0, crate_sell.fees.net as u64);
    assert_eq!(post.reserves, crate_sell.sell.reserves.map(|v| v as u64));
    w.env.check_venue_solvent(&[id]);
}

#[test]
fn three_and_four_outcome_markets() {
    let mut w = world();
    let mut all = vec![];
    for n in [3u8, 4] {
        let id = create(&mut w, n, 120 * USDC);
        all.push(id);
        let m = w.env.venue_market(id);
        assert_eq!(m.n, n);
        let per = 120 * USDC / n as u64;
        for k in 0..4 {
            assert_eq!(m.reserves[k], if k < n as usize { per } else { 0 });
        }
        for side in 1..=n {
            ok(buy(&mut w, id, side, 5 * USDC));
            w.env.check_venue_solvent(&all);
        }
        let m = w.env.venue_market(id);
        for side in 1..=n {
            let sh = m.outcome_shares[(side - 1) as usize];
            if sh > 0 {
                ok(sell(&mut w, id, side, sh / 2, 0));
            }
            w.env.check_venue_solvent(&all);
        }
        // An outcome outside 1..=n is refused (and takes no USDC: it fails before any move).
        assert_code(buy_must_fail(&mut w, id, n + 1, USDC), venue_code_of(VenueError::BadOutcome));
        // 5 outcomes never exist.
        let hash = meta("five");
        assert_code(
            w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, 5, 100 * USDC, hash, 3_600),
            venue_code_of(VenueError::BadOutcomeCount),
        );
    }
}

#[test]
fn buy_bounds_min_trade_max_buy_and_liquidity() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    // Below min_trade (1,000).
    assert_code(buy_must_fail(&mut w, id, 1, 999), venue_code_of(VenueError::BelowMinTrade));
    // Above max_buy_bps (2,000 = 20 %) of the reserves' sum (100 USDC): 20 USDC + 1 is too much.
    assert_code(buy_must_fail(&mut w, id, 1, 20 * USDC + 1), venue_code_of(VenueError::BuyTooLarge));
    ok(buy(&mut w, id, 1, 20 * USDC));
    // min_output above what the trade gives.
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    assert_code(
        w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_MKT_BUY, 5 * USDC, 1, u64::MAX)),
        venue_code_of(VenueError::Slippage),
    );
    // min_liquidity on create.
    let hash = meta("small");
    assert_code(
        w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, 2, 10 * USDC - 1, hash, 3_600),
        venue_code_of(VenueError::BelowMinLiquidity),
    );
    // A close time in the past.
    let hash = meta("past");
    assert_code(
        w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, 2, 100 * USDC, hash, -10),
        venue_code_of(VenueError::BadCloseTime),
    );
    // A zero metadata hash.
    assert_code(
        w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, 2, 100 * USDC, [0u8; 32], 3_600),
        venue_code_of(VenueError::BadMetadataHash),
    );
    w.env.check_venue_solvent(&[id]);
}

#[test]
fn sell_min_output_is_enforced() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 10 * USDC));
    let shares = w.env.venue_market(id).outcome_shares[0];
    assert_code(sell(&mut w, id, 1, shares, u64::MAX), venue_code_of(VenueError::Slippage));
    ok(sell(&mut w, id, 1, shares, 1));
}

#[test]
fn lp_add_and_withdraw_after_resolution() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    // LP_ADD 50 USDC (the USDC is in the vault first, as `veiled` sends it).
    let lp0 = w.env.venue_market(id).total_lp;
    fund(&mut w, 50 * USDC);
    ok(w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_LP_ADD, 50 * USDC, 0, 0)));
    let m = w.env.venue_market(id);
    assert_eq!(m.total_lp, lp0 + 50 * USDC);
    assert_eq!(m.market_credits, 150 * USDC);
    w.env.check_venue_solvent(&[id]);
    // A trade, then resolve outcome 1.
    ok(buy(&mut w, id, 1, 10 * USDC));
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    let m = w.env.venue_market(id);
    assert!(m.is_resolved() && m.winner == 1 && m.resolved_at > 0);
    // LP_WITHDRAW everything: the LP pool is the credits less the winners' unredeemed shares. The added units are
    // regular (side 0) and share it less the creator fee; the creator's founder units (side 1) take the rest.
    assert_eq!((m.founder_lp, m.total_lp - m.founder_lp), (lp0, 50 * USDC));
    let pool = m.lp_pool_resolved().unwrap();
    let fee = m.creator_fees as u128;
    let regular = (50 * USDC) as u128 * (pool - fee) / m.total_lp as u128;
    let before = w.env.balance(&w.auth_usdc);
    ok(lp_withdraw(&mut w, id, 0, 50 * USDC, 0));
    assert_eq!((w.env.balance(&w.auth_usdc) - before) as u128, regular);
    let before = w.env.balance(&w.auth_usdc);
    ok(lp_withdraw(&mut w, id, 1, lp0, 0));
    assert_eq!((w.env.balance(&w.auth_usdc) - before) as u128, pool - regular, "the founder takes the rest, fee included");
    assert_eq!(w.env.venue_market(id).total_lp, 0);
    w.env.check_venue_solvent(&[id]);
    // min_out above the payout is refused (and nothing moved).
    assert_code(lp_withdraw(&mut w, id, 0, 1, u64::MAX), venue_code_of(VenueError::NothingToWithdraw));
}

/// Withdraws `lp` units of class `side` and checks the payout against the founder-tranche rule, computed here from
/// the market before the call: every unit gets `lp × (pool − unpaid) / total_lp`; a founder unit also gets
/// `unpaid × lp / founder_lp`, where `unpaid = creator_fees − creator_paid` (0 when `founder_lp` is 0).
/// Returns (paid, the founder extra).
fn withdraw_checked(w: &mut W, id: u64, side: u8, lp: u64) -> (u64, u64) {
    let m = w.env.venue_market(id);
    let pool = if m.is_resolved() { m.lp_pool_resolved().unwrap() } else { m.lp_pool_cancelled() };
    let unpaid = if m.founder_lp > 0 { (m.creator_fees - m.creator_paid) as u128 } else { 0 };
    let regular = lp as u128 * (pool - unpaid) / m.total_lp as u128;
    let extra = if side == 1 { (unpaid * lp as u128 / m.founder_lp as u128) as u64 } else { 0 };
    let before = w.env.balance(&w.auth_usdc);
    ok(lp_withdraw(w, id, side, lp, 0));
    let paid = w.env.balance(&w.auth_usdc) - before;
    assert_eq!(paid, regular as u64 + extra, "side {side}, {lp} units");
    let after = w.env.venue_market(id);
    assert_eq!(after.total_lp, m.total_lp - lp);
    assert_eq!(after.market_credits, m.market_credits - paid);
    let founder_out = if side == 1 { lp } else { 0 };
    assert_eq!((after.founder_lp, after.creator_paid), (m.founder_lp - founder_out, m.creator_paid + extra));
    w.env.check_venue_solvent(&[id]);
    (paid, extra)
}

/// The creator's LP (MKT_CREATE's founder units) alone earns the creator fee: a later LP shares the pool less the
/// unpaid fee, and the founder's withdrawals, in parts and around the late LP's, split the fee pro rata and sum to
/// it exactly. With every unit out, the pool is paid out to the last micro-USDC.
#[test]
fn founder_lp_takes_the_creator_fee_and_a_late_lp_does_not() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    let m = w.env.venue_market(id);
    assert_eq!((m.founder_lp, m.total_lp, m.creator_paid), (100 * USDC, 100 * USDC, 0));
    // A late LP adds 60 USDC (regular units: LP_ADD leaves the founder units alone).
    ok(lp_add(&mut w, id, 60 * USDC));
    let m = w.env.venue_market(id);
    let late = m.total_lp - 100 * USDC;
    assert_eq!(m.founder_lp, 100 * USDC);
    // Trades on both sides accrue the creator fee (0.5 % of every buy and sell).
    ok(buy(&mut w, id, 1, 20 * USDC + 333));
    ok(buy(&mut w, id, 2, 15 * USDC + 7));
    let sh = w.env.venue_market(id).outcome_shares[0] / 3;
    ok(sell(&mut w, id, 1, sh, 0));
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    let m = w.env.venue_market(id);
    let fee = m.creator_fees;
    assert!(fee > 0);
    let pool0 = m.lp_pool_resolved().unwrap();
    // Founder part, late LP (all of it), founder part, founder rest (a third of the units does not split the fee
    // evenly: the parts floor, and the last takes what they left).
    let (p1, e1) = withdraw_checked(&mut w, id, 1, 100 * USDC / 3);
    let m = w.env.venue_market(id);
    let pool = m.lp_pool_resolved().unwrap();
    let (p2, e2) = withdraw_checked(&mut w, id, 0, late);
    assert_eq!(e2, 0);
    // Before the founder tranche the late LP would have shared the whole pool, fee included.
    assert!((p2 as u128) < late as u128 * pool / m.total_lp as u128, "the late LP gets no creator fee");
    let (p3, e3) = withdraw_checked(&mut w, id, 1, 100 * USDC / 3 + 7);
    let rest = w.env.venue_market(id).founder_lp;
    let (p4, e4) = withdraw_checked(&mut w, id, 1, rest);
    assert_eq!(e1 + e3 + e4, fee, "the founder's parts sum to the whole creator fee");
    assert_eq!((p1 + p2 + p3 + p4) as u128, pool0, "every unit out: the whole pool was paid");
    let m = w.env.venue_market(id);
    assert_eq!((m.total_lp, m.founder_lp, m.creator_paid), (0, 0, fee));
    // What is left is exactly what the winners' unredeemed shares are owed.
    assert_eq!(m.market_credits, m.outcome_shares[0]);
}

/// The same split on a cancelled market: the LPs share what the refunds leave, and the founder takes the fee.
#[test]
fn founder_lp_takes_the_creator_fee_on_a_cancelled_market() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(lp_add(&mut w, id, 50 * USDC));
    let late = w.env.venue_market(id).total_lp - 100 * USDC;
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 10 * USDC));
    let admin = w.env.admin.insecure_clone();
    ok(cancel(&mut w, id, &admin));
    // A refund before and one after the LPs: neither moves the LP pool.
    let sh = w.env.venue_market(id).outcome_shares[0];
    ok(refund(&mut w, id, 1, sh));
    let m = w.env.venue_market(id);
    let fee = m.creator_fees;
    let pool0 = m.lp_pool_cancelled();
    assert!(fee > 0 && pool0 > fee as u128);
    let (p1, _) = withdraw_checked(&mut w, id, 0, late);
    let (p2, e2) = withdraw_checked(&mut w, id, 1, 100 * USDC);
    assert_eq!(e2, fee);
    assert_eq!((p1 + p2) as u128, pool0);
    let sh = w.env.venue_market(id).outcome_shares[1];
    ok(refund(&mut w, id, 2, sh));
    w.env.check_venue_solvent(&[id]);
}

/// LP_WITHDRAW's side is the LP class: 0 or 1, and each class withdraws at most its own units.
#[test]
fn lp_withdraw_refuses_a_bad_class_or_more_than_the_class_holds() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(lp_add(&mut w, id, 40 * USDC));
    let late = w.env.venue_market(id).total_lp - 100 * USDC;
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    assert_code(lp_withdraw(&mut w, id, 2, 1, 0), venue_code_of(VenueError::BadOutcome));
    assert_code(lp_withdraw(&mut w, id, 0, late + 1, 0), venue_code_of(VenueError::NothingToWithdraw));
    assert_code(lp_withdraw(&mut w, id, 1, 100 * USDC + 1, 0), venue_code_of(VenueError::NothingToWithdraw));
    withdraw_checked(&mut w, id, 0, late);
    // The founder units are all that is left: the regular class has none.
    assert_code(lp_withdraw(&mut w, id, 0, 1, 0), venue_code_of(VenueError::NothingToWithdraw));
    withdraw_checked(&mut w, id, 1, 100 * USDC);
    assert_eq!(w.env.venue_market(id).total_lp, 0);
}

/// A market created before the founder tranche (`founder_lp` reads 0, its creator's LP note is sub 0) behaves as
/// before: every unit is regular and shares the whole pool, creator fee included; side 1 has nothing to withdraw.
#[test]
fn a_market_from_before_the_founder_tranche_withdraws_as_before() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 15 * USDC));
    w.env.venue_market_edit(id, |m| m.founder_lp = 0);
    ok(lp_add(&mut w, id, 30 * USDC));
    ok(buy(&mut w, id, 2, 10 * USDC));
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 2));
    let m = w.env.venue_market(id);
    assert!(m.creator_fees > 0 && m.founder_lp == 0);
    assert_code(lp_withdraw(&mut w, id, 1, 1, 0), venue_code_of(VenueError::NothingToWithdraw));
    // The creator's 100 USDC of units: their share of the whole pool, as before this stage.
    let pool = m.lp_pool_resolved().unwrap();
    let before = w.env.balance(&w.auth_usdc);
    ok(lp_withdraw(&mut w, id, 0, 100 * USDC, 0));
    assert_eq!((w.env.balance(&w.auth_usdc) - before) as u128, (100 * USDC) as u128 * pool / m.total_lp as u128);
    let rest = w.env.venue_market(id).total_lp;
    withdraw_checked(&mut w, id, 0, rest);
    let m = w.env.venue_market(id);
    assert_eq!((m.total_lp, m.creator_paid), (0, 0));
    assert_eq!(m.market_credits, m.outcome_shares[1]);
}

#[test]
fn redeem_pays_winners_one_to_one() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 10 * USDC));
    let shares = w.env.venue_market(id).outcome_shares[0];
    // Not resolved yet: nothing to redeem.
    assert_code(redeem(&mut w, id, 1, shares), venue_code_of(VenueError::NotResolved));
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    // The losing side never redeems.
    assert_code(redeem(&mut w, id, 2, 1), venue_code_of(VenueError::BadOutcome));
    let before = w.env.balance(&w.auth_usdc);
    let all = w.env.venue_market(id).outcome_shares[0];
    ok(redeem(&mut w, id, 1, all));
    assert_eq!(w.env.balance(&w.auth_usdc) - before, all);
    assert_eq!(w.env.venue_market(id).outcome_shares[0], 0);
    w.env.check_venue_solvent(&[id]);
}

#[test]
fn cancel_then_refund_by_collateral() {
    let mut w = world();
    let id = create(&mut w, 3, 120 * USDC);
    // Each buy is at most max_buy_bps (20 %) of the reserves' sum (120 USDC): 24 USDC.
    ok(buy(&mut w, id, 1, 20 * USDC));
    ok(buy(&mut w, id, 2, 20 * USDC));
    ok(buy(&mut w, id, 3, 10 * USDC));
    let admin = w.env.admin.insecure_clone();
    ok(cancel(&mut w, id, &admin));
    let m = w.env.venue_market(id);
    assert!(m.is_cancelled());
    // Refund everything outcome by outcome: the total is the ledger, never more.
    let owed: u64 = m.outcome_collateral.iter().sum();
    let mut paid = 0u64;
    for side in 1..=3u8 {
        let sh = w.env.venue_market(id).outcome_shares[(side - 1) as usize];
        if sh == 0 {
            continue;
        }
        let before = w.env.balance(&w.auth_usdc);
        ok(refund(&mut w, id, side, sh));
        paid += w.env.balance(&w.auth_usdc) - before;
        w.env.check_venue_solvent(&[id]);
    }
    // All the shares are back, so the whole ledger has been paid out: per-outcome flooring can leave a few
    // units behind (the last refund of an outcome rounds down), and those stay with the LPs.
    let m = w.env.venue_market(id);
    assert!(paid <= owed && paid + 4 >= owed, "Σ refunds == Σ collateral (T-1): paid {paid} of {owed}");
    assert_eq!(m.outcome_shares, [0; 4]);
    assert!(m.refunds_owed == m.outcome_collateral.iter().sum::<u64>());
    // A resolved market never cancels.
    let id2 = create(&mut w, 2, 100 * USDC);
    ok(close(&mut w, id2));
    ok(resolve(&mut w, id2, 1));
    assert_code(cancel(&mut w, id2, &admin), venue_code_of(VenueError::CannotCancel));
}

#[test]
fn unauthorized_callers_and_wrong_vault_rejected() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    // A signer that is not caller_authority (V7).
    let (other, other_usdc) = w.env.venue_caller(100 * USDC);
    let r = w.env.execute(&other, other_usdc, venue_market_pda(id), call(ACTION_MKT_BUY, 10 * USDC, 1, 0));
    assert_code(r, venue_code_of(VenueError::NotCallerAuthority));
    // A caller USDC account that is not the caller's.
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    let r = w.env.execute(&a, other_usdc, venue_market_pda(id), call(ACTION_MKT_BUY, 10 * USDC, 1, 0));
    assert_code(r, venue_code_of(VenueError::BadTokenAccount));
    // A wrong vault: another token account of the venue PDA.
    let rogue = Pubkey::new_unique();
    let usdc = w.env.usdc;
    w.env.token_account_of(rogue, &usdc, &VENUE_CONFIG, 0);
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::Execute {
            caller: a.pubkey(),
            payer: w.env.relayer.pubkey(),
            config: VENUE_CONFIG,
            vault: rogue,
            market: venue_market_pda(id),
            caller_usdc: ta,
            fee_to: TREASURY_ADDRESS,
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::Execute { call: call(ACTION_MKT_BUY, 10 * USDC, 1, 0) }.data(),
    };
    let r = w.env.relayer.insecure_clone();
    assert_code(w.env.send(&[ix], &[&a, &r]), venue_code_of(VenueError::BadVault));
    // A market account that is not the PDA of its id.
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&venue_market_pda(id)).unwrap().data;
    let owner = VENUE;
    w.env.put(fake, data, owner);
    assert_code(
        w.env.execute(&a, ta, fake, call(ACTION_MKT_BUY, 10 * USDC, 1, 0)),
        venue_code_of(VenueError::MarketMismatch),
    );
    w.env.check_venue_solvent(&[id]);
}

#[test]
fn pause_never_blocks_exits() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 20 * USDC));
    let shares = w.env.venue_market(id).outcome_shares[0] / 2;
    // Guardian pauses entry actions.
    let g = w.env.guardian.insecure_clone();
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetPaused { paused: true, actions: venue::PAUSE_ALL }.data(),
    };
    ok(w.env.send(&[ix], &[&g]));
    assert_eq!(w.env.venue_config().paused, venue::PAUSE_ALL);
    // Entry is blocked (no USDC is moved for a call that must fail).
    assert_code(buy_must_fail(&mut w, id, 1, 5 * USDC), venue_code_of(VenueError::Paused));
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    assert_code(w.env.execute(&a, ta, venue_market_pda(id), call(ACTION_LP_ADD, 10 * USDC, 0, 0)), venue_code_of(VenueError::Paused));
    // SELL is blocked too (it is an entry action of the venue's pause bit: trading).
    assert_code(sell(&mut w, id, 1, shares, 0), venue_code_of(VenueError::Paused));
    // But a resolved market still redeems and LPs still withdraw under full pause (D-8).
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    let win = w.env.venue_market(id).outcome_shares[0];
    ok(redeem(&mut w, id, 1, win / 2));
    // The LP pool on a resolved market is the credits minus the winners' unredeemed shares: the withdraw pays
    // the whole LP supply's share of it, which may be 0 while winners still hold notes, so take a small part.
    let part = w.env.venue_market(id).total_lp / 4;
    ok(lp_withdraw(&mut w, id, 1, part, 0));
    // Unpause.
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetPaused { paused: false, actions: venue::PAUSE_ALL }.data(),
    };
    ok(w.env.send(&[ix], &[&g]));
    assert_eq!(w.env.venue_config().paused, 0);
    w.env.check_venue_solvent(&[id]);
}

#[test]
fn close_by_anyone_after_time_and_by_trading_closer_early() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    // Before the close time, a random signer cannot close.
    assert_code(close_now(&mut w, id), venue_code_of(VenueError::NotTradingCloser));
    // The trading closer can (it is a key in the config).
    let closer = Keypair::new();
    w.env.svm.airdrop(&closer.pubkey(), 1_000_000_000).unwrap();
    let admin = w.env.admin.insecure_clone();
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AdminOnly { admin: admin.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::SetTradingCloser { closer: closer.pubkey() }.data(),
    };
    ok(w.env.send(&[ix], &[&admin]));
    ok({
        let ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::CloseMarket { signer: closer.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) }
                .to_account_metas(None),
            data: venue::instruction::CloseMarket {}.data(),
        };
        w.env.send(&[ix], &[&closer])
    });
    let m = w.env.venue_market(id);
    assert_eq!(m.status, venue::STATUS_CLOSED);
    assert!(m.resolution_flags & venue::FLAG_EARLY_CLOSE != 0);
    assert_eq!(m.close_ts, w.env.now());
    // Closed once only; a buy is refused.
    assert_code(close(&mut w, id), venue_code_of(VenueError::AlreadyClosed));
    assert_code(buy(&mut w, id, 1, 5 * USDC), venue_code_of(VenueError::MarketNotActive));
}

#[test]
fn resolve_admin_needs_trading_over() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    assert_code(resolve(&mut w, id, 1), venue_code_of(VenueError::TradingOpen));
    assert_code(resolve(&mut w, id, 3), venue_code_of(VenueError::TradingOpen));
    ok(close(&mut w, id));
    assert_code(resolve(&mut w, id, 3), venue_code_of(VenueError::BadOutcome));
    ok(resolve(&mut w, id, 2));
    assert_code(resolve(&mut w, id, 1), venue_code_of(VenueError::AlreadyWon));
    // Any signer that is not the admin is refused.
    let a = w.auth.insecure_clone();
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::ResolveAdmin { admin: a.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) }
            .to_account_metas(None),
        data: venue::instruction::ResolveAdmin { winner: 1 }.data(),
    };
    assert_code(w.env.send(&[ix], &[&a]), venue_code_of(VenueError::NotAdmin));
}

#[test]
fn config_timelock() {
    let mut w = world();
    let admin = w.env.admin.insecure_clone();
    let propose = |env: &mut Env, admin: &Keypair, u: venue::TimelockedUpdate| {
        let ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::AdminOnly { admin: admin.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
            data: venue::instruction::ProposeConfig { update: u }.data(),
        };
        let a = admin.insecure_clone();
        env.send(&[ix], &[&a])
    };
    let apply = |env: &mut Env, admin: &Keypair| {
        let ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::AdminOnly { admin: admin.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
            data: venue::instruction::ApplyConfig {}.data(),
        };
        let a = admin.insecure_clone();
        env.send(&[ix], &[&a])
    };
    // Nothing pending.
    assert_code(apply(&mut w.env, &admin), venue_code_of(VenueError::NoPendingConfig));
    // A fee that would break the 1,000 bps bound is refused at proposal time.
    assert_code(
        propose(&mut w.env, &admin, venue::TimelockedUpdate { protocol_fee_bps: Some(1_000), ..Default::default() }),
        venue_code_of(VenueError::BadConfig),
    );
    // Localnet timelock is 0, so a proposal applies at once; on devnet it waits 600 s.
    ok(propose(&mut w.env, &admin, venue::TimelockedUpdate { protocol_fee_bps: Some(60), ..Default::default() }));
    assert_eq!(w.env.venue_config().pending_eta, w.env.now(), "localnet timelock is 0 (eta is never 0: 0 = nothing pending)");
    ok(apply(&mut w.env, &admin));
    assert_eq!(w.env.venue_config().protocol_fee_bps, 60);
    // The timelock on devnet: propose, then applying now fails (600 s later it applies). The eta is at least the
    // clock at the proposal + 600 (the on-chain clock never runs behind).
    w.env.venue_force_cluster(CLUSTER_DEVNET);
    let now = w.env.now();
    ok(propose(&mut w.env, &admin, venue::TimelockedUpdate { lp_fee_bps: Some(90), ..Default::default() }));
    let eta = w.env.venue_config().pending_eta;
    assert!(eta >= now + 600 && eta <= now + 601, "eta {eta}, proposed at {now}");
    assert_code(apply(&mut w.env, &admin), venue_code_of(VenueError::TimelockNotExpired));
    // One second before the eta it still waits.
    w.env.set_time(eta - 1);
    assert_code(apply(&mut w.env, &admin), venue_code_of(VenueError::TimelockNotExpired));
    w.env.set_time(eta);
    ok(apply(&mut w.env, &admin));
    assert_eq!(w.env.venue_config().lp_fee_bps, 90);
    // Cancel.
    ok(propose(&mut w.env, &admin, venue::TimelockedUpdate { lp_fee_bps: Some(80), ..Default::default() }));
    let ix = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AdminOnly { admin: admin.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::CancelConfig {}.data(),
    };
    ok(w.env.send(&[ix], &[&admin]));
    assert_eq!(w.env.venue_config().pending_eta, 0);
    assert_eq!(w.env.venue_config().lp_fee_bps, 90);
}

#[test]
fn two_step_admin() {
    let mut w = world();
    let (a, b) = (w.env.admin.insecure_clone(), Keypair::new());
    w.env.svm.airdrop(&b.pubkey(), 1_000_000_000).unwrap();
    let admin_ix = |signer: &Keypair, data: Vec<u8>| Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AdminOnly { admin: signer.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data,
    };
    ok(w.env.send(&[admin_ix(&a, venue::instruction::ProposeAdmin { new_admin: b.pubkey() }.data())], &[&a]));
    assert_eq!(w.env.venue_config().pending_admin, b.pubkey());
    // b has not accepted yet: a is still admin.
    assert_code(
        w.env.send(&[admin_ix(&b, venue::instruction::CancelConfig {}.data())], &[&b]),
        venue_code_of(VenueError::NotAdmin),
    );
    let accept = Instruction {
        program_id: VENUE,
        accounts: venue::accounts::AcceptAdmin { new_admin: b.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
        data: venue::instruction::AcceptAdmin {}.data(),
    };
    ok(w.env.send(&[accept], &[&b]));
    assert_eq!(w.env.venue_config().admin, b.pubkey());
    assert_eq!(w.env.venue_config().pending_admin, Pubkey::default());
    // The caller authority is not the admin's to change: no instruction sets it.
    assert_eq!(w.env.venue_config().caller_authority, w.auth.pubkey());
}

#[test]
fn create_time_bounds_at_their_edges() {
    let mut w = world();
    let now = w.env.now();
    let a = w.auth.insecure_clone();
    let ta = w.auth_usdc;
    let try_create = |w: &mut W, label: &str, close: i64, deadline: i64| {
        w.env.venue_create_times(&a, ta, 2, 100 * USDC, meta(label), close, deadline)
    };
    // close_ts < now + 3600 and close_ts > now + 366 days are refused; both edges themselves are accepted.
    assert_code(try_create(&mut w, "close-too-soon", now + 3_599, now + 3_599 + 3_600), venue_code_of(VenueError::BadCloseTime));
    assert_code(try_create(&mut w, "close-too-late", now + 366 * 86_400 + 1, now + 366 * 86_400 + 1 + 3_600), venue_code_of(VenueError::BadCloseTime));
    ok(try_create(&mut w, "close-min-edge", now + 3_600, now + 3_600 + 2_700));
    ok(try_create(&mut w, "close-max-edge", now + 366 * 86_400, now + 366 * 86_400 + 2_700));
    // resolution_deadline - close_ts < 2*vote_window + dispute_window (2_700 here) and > 90 days are refused.
    assert_code(try_create(&mut w, "room-too-short", now + 3_600, now + 3_600 + 2_699), venue_code_of(VenueError::BadResolutionDeadline));
    assert_code(try_create(&mut w, "room-too-long", now + 3_600, now + 3_600 + 90 * 86_400 + 1), venue_code_of(VenueError::BadResolutionDeadline));
    ok(try_create(&mut w, "room-max-edge", now + 3_600, now + 3_600 + 90 * 86_400));
}

#[test]
fn payout_to_a_bad_caller_usdc_is_an_error_and_books_nothing() {
    let mut w = world();
    let id = create(&mut w, 2, 100 * USDC);
    ok(buy(&mut w, id, 1, 10 * USDC));
    ok(close(&mut w, id));
    ok(resolve(&mut w, id, 1));
    let shares_before = w.env.venue_market(id).outcome_shares;
    let credits_before = w.env.venue_market(id).market_credits;
    let a = w.auth.insecure_clone();
    // Not a token account at all.
    let not_token = Pubkey::new_unique();
    assert_code(
        w.env.execute(&a, not_token, venue_market_pda(id), call(ACTION_MKT_REDEEM, 1, 1, 0)),
        venue_code_of(VenueError::BadTokenAccount),
    );
    // A token account of the right mint but owned by someone other than the caller.
    let (_other, other_usdc) = w.env.venue_caller(0);
    assert_code(
        w.env.execute(&a, other_usdc, venue_market_pda(id), call(ACTION_MKT_REDEEM, 1, 1, 0)),
        venue_code_of(VenueError::BadTokenAccount),
    );
    // Nothing was booked for either refused payout (F5).
    let m = w.env.venue_market(id);
    assert_eq!(m.outcome_shares, shares_before);
    assert_eq!(m.market_credits, credits_before);
}

#[test]
fn reserved_space_is_zero_and_sizes_are_fixed() {
    let mut w = world();
    let cfg = w.env.venue_config();
    // The bytes still reserved (after the resolution stage carved its fields) are zero.
    assert!(!cfg.reserved.is_empty() && cfg.reserved.iter().all(|&b| b == 0), "VenueConfig.reserved is zero");
    let id = create(&mut w, 2, 100 * USDC);
    let m = w.env.venue_market(id);
    // Account sizes (8-byte discriminator + INIT_SPACE) never change as fields are carved from `reserved`.
    let a = w.env.svm.get_account(&VENUE_CONFIG).unwrap();
    assert_eq!(a.data.len(), 8 + VenueConfig::INIT_SPACE);
    let b = w.env.svm.get_account(&venue_market_pda(id)).unwrap();
    assert_eq!(b.data.len(), 8 + VenueMarket::INIT_SPACE);
    // Pinned: a later layout that grows either account (instead of carving from `reserved`) fails here.
    assert_eq!(a.data.len(), 526, "VenueConfig size");
    assert_eq!(b.data.len(), 472, "Market size");
    // Parlays carved `parlay_leg` (1) and `parlay_leg_cap_bps` (2) from the tail, the economics stage
    // `founder_lp`, `creator_paid` and `parlay_exposure` (8 each), and the launch stage the last 8 bytes,
    // `launch_lp_rate`: a new market is not a leg, has paid no creator fees, books no parlay exposure and did not
    // come from a launch (its last 8 bytes are zero, as every older account's).
    assert_eq!((m.parlay_leg, m.parlay_leg_cap_bps, m.launch_lp_rate), (false, 0, [0, 0]));
    assert_eq!((m.creator_paid, m.parlay_exposure), (0, 0));
    assert!(b.data[472 - 8..].iter().all(|&x| x == 0), "Market.launch_lp_rate (the old reserved tail) is zero");
}

/// Market addresses are public once the metadata is posted (and the id is derived from it): anyone can send lamports
/// there (any rent-exempt amount, about 0.0009 SOL) before the creator's MKT_CREATE lands. A plain `create_account` would then fail for that market forever;
/// the venue tops the account up, allocates and assigns it instead.
#[test]
fn create_survives_a_prefunded_market_address() {
    let mut w = world();
    let hash = meta("prefunded-market");
    let id = venue_id(&hash);
    let key = venue_market_pda(id);
    let griefer = Keypair::new();
    w.env.svm.airdrop(&griefer.pubkey(), 1_000_000_000).unwrap();
    let ix = Instruction {
        program_id: SYSTEM,
        accounts: vec![AccountMeta::new(griefer.pubkey(), true), AccountMeta::new(key, false)],
        data: {
            let mut d = 2u32.to_le_bytes().to_vec(); // SystemInstruction::Transfer
            d.extend_from_slice(&1_000_000u64.to_le_bytes()); // a new system account must be rent-exempt
            d
        },
    };
    ok(w.env.send(&[ix], &[&griefer]));
    assert_eq!(w.env.lamports(&key), 1_000_000);
    fund(&mut w, 100 * USDC);
    ok(w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, 2, 100 * USDC, hash, 3_600));
    let a = w.env.svm.get_account(&key).unwrap();
    assert_eq!(a.owner, VENUE);
    assert_eq!(a.data.len(), 8 + venue::Market::INIT_SPACE);
    assert_eq!(a.lamports, w.env.svm.minimum_balance_for_rent_exemption(a.data.len()));
    assert_eq!(w.env.venue_market(id).n, 2);
}

// ------------------------------------------------------------------ the creation fee (economics stage)

/// MKT_CREATE of `amount` (the vault is funded first, as `veiled` does): the creation fee comes out of it.
fn create_paying(w: &mut W, n: u8, amount: u64, label: &str) -> (Res, u64) {
    let hash = meta(&format!("fee-{label}-{}", rand::random::<u64>()));
    fund(w, amount);
    let r = w.env.venue_create(&w.auth.insecure_clone(), w.auth_usdc, n, amount, hash, 3_600);
    (r, venue_id(&hash))
}

/// `set_creation_fee` is the admin's alone, bounded by `MAX_CREATION_FEE`, immediate, and logged.
#[test]
fn set_creation_fee_is_the_admins_and_bounded() {
    let mut w = world();
    assert_eq!(w.env.venue_config().creation_fee, 0, "the fixture runs the older suites with no fee");
    let guardian = w.env.guardian.insecure_clone();
    w.env.svm.airdrop(&guardian.pubkey(), 1_000_000_000).unwrap();
    assert_code(w.env.venue_set_creation_fee(&guardian, USDC), venue_code_of(VenueError::NotAdmin));
    let (stranger, _) = w.env.venue_caller(0);
    assert_code(w.env.venue_set_creation_fee(&stranger, USDC), venue_code_of(VenueError::NotAdmin));
    let admin = w.env.admin.insecure_clone();
    assert_code(w.env.venue_set_creation_fee(&admin, venue::MAX_CREATION_FEE + 1), venue_code_of(VenueError::BadConfig));
    assert_eq!(venue::MAX_CREATION_FEE, 100 * USDC);
    let s = ok(w.env.venue_set_creation_fee(&admin, venue::MAX_CREATION_FEE));
    let e = decode_events::<venue::events::CreationFeeSet>(&s.meta.logs);
    assert_eq!((e.len(), e[0].fee), (1, venue::MAX_CREATION_FEE));
    assert_eq!(w.env.venue_config().creation_fee, venue::MAX_CREATION_FEE);
    // No timelock: nothing is pending, the next create pays it.
    assert_eq!(w.env.venue_config().pending_eta, 0);
    ok(w.env.venue_set_creation_fee(&admin, 5 * USDC));
    assert_eq!(w.env.venue_config().creation_fee, 5 * USDC);
}

/// The fee is taken on top of the liquidity, into the market's protocol fee pot: the reserves, the LP units and the
/// market's credits are the liquidity alone, and the books still sum to the vault.
#[test]
fn the_creation_fee_goes_to_the_fee_pot_and_the_reserves_hold_the_liquidity() {
    let mut w = world();
    let admin = w.env.admin.insecure_clone();
    ok(w.env.venue_set_creation_fee(&admin, 5 * USDC));
    let vault0 = w.env.vault();
    let (r, id) = create_paying(&mut w, 2, 105 * USDC, "booked");
    let s = ok(r);
    assert_eq!(w.env.vault() - vault0, 105 * USDC, "the vault holds what the creator put in");
    let m = w.env.venue_market(id);
    assert_eq!(m.reserves, [50 * USDC, 50 * USDC, 0, 0]);
    assert_eq!((m.total_lp, m.market_credits, m.protocol_fees), (100 * USDC, 100 * USDC, 5 * USDC));
    assert_eq!((m.creator_fees, m.lp_fees, m.trader_collateral), (0, 0, 0));
    assert_eq!(s.meta.return_data.data[..8], (100 * USDC).to_le_bytes(), "the LP note is the liquidity");
    let e = decode_events::<venue::events::MarketCreated>(&s.meta.logs);
    assert_eq!((e[0].liquidity, e[0].lp, e[0].creation_fee), (100 * USDC, 100 * USDC, 5 * USDC));
    w.env.check_venue_solvent(&[id]);
    // A trade's protocol fee adds to the same pot; the creation fee is never part of the pool's depth or the LPs'.
    ok(buy(&mut w, id, 1, 10 * USDC));
    let m = w.env.venue_market(id);
    assert!(m.protocol_fees > 5 * USDC);
    w.env.check_venue_solvent(&[id]);
    // 3 outcomes: 30 USDC of liquidity over 3 outcomes, 5 to the pot.
    let (r, id3) = create_paying(&mut w, 3, 35 * USDC, "three");
    ok(r);
    let m = w.env.venue_market(id3);
    assert_eq!((m.reserves, m.total_lp, m.protocol_fees), ([10 * USDC, 10 * USDC, 10 * USDC, 0], 30 * USDC, 5 * USDC));
    w.env.check_venue_solvent(&[id, id3]);
}

/// A create must bring `creation_fee + min_liquidity`; one micro-USDC less is refused and moves nothing.
#[test]
fn a_create_below_the_fee_plus_min_liquidity_is_refused() {
    let mut w = world();
    let admin = w.env.admin.insecure_clone();
    ok(w.env.venue_set_creation_fee(&admin, 5 * USDC));
    let min = w.env.venue_config().min_liquidity;
    let hash = meta("fee-too-little");
    let id = venue_id(&hash);
    let a = w.auth.insecure_clone();
    // The fee alone, or the minimum liquidity alone, is not enough.
    for amount in [5 * USDC, min, 5 * USDC + min - 1] {
        assert_code(w.env.venue_create(&a, w.auth_usdc, 2, amount, hash, 3_600), venue_code_of(VenueError::BelowMinLiquidity));
        assert!(!w.env.venue_market_exists(id));
    }
    let (r, id) = create_paying(&mut w, 2, 5 * USDC + min, "exact");
    ok(r);
    let m = w.env.venue_market(id);
    assert_eq!((m.market_credits, m.total_lp, m.protocol_fees), (min, min, 5 * USDC));
    w.env.check_venue_solvent(&[id]);
}

/// Fee 0 (an upgraded config until the admin sets one, or set back to 0) is the pre-fee create, byte for byte.
#[test]
fn a_zero_creation_fee_creates_exactly_as_before() {
    let mut w = world();
    let admin = w.env.admin.insecure_clone();
    ok(w.env.venue_set_creation_fee(&admin, 7 * USDC));
    ok(w.env.venue_set_creation_fee(&admin, 0));
    let (r, id) = create_paying(&mut w, 2, 100 * USDC, "zero");
    let s = ok(r);
    let m = w.env.venue_market(id);
    assert_eq!(m.reserves, [50 * USDC, 50 * USDC, 0, 0]);
    assert_eq!((m.total_lp, m.market_credits, m.protocol_fees), (100 * USDC, 100 * USDC, 0));
    let e = decode_events::<venue::events::MarketCreated>(&s.meta.logs);
    assert_eq!((e[0].liquidity, e[0].lp, e[0].creation_fee), (100 * USDC, 100 * USDC, 0));
    // The minimum is min_liquidity alone again.
    let min = w.env.venue_config().min_liquidity;
    let (r, id2) = create_paying(&mut w, 2, min, "zero-min");
    ok(r);
    w.env.check_venue_solvent(&[id, id2]);
}
