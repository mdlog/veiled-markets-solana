//! Randomized sequence of deposits, trades, redemptions and withdrawals across wallets and markets, with the
//! accounting invariants of ARCHITECTURE §5.3 checked after every step:
//!   Pool USDC >= Σ unspent USDC notes (+ Σ unspent winning shares of settled markets),
//!   Pool YES/NO >= Σ unspent shares notes of that market/side (until settlement),
//!   every on-chain tree == its host mirror.
//! Halfway through, the pool rolls over to tree 1 (§12 F-02), so later steps spend notes of both trees.
//! Seed: VEILED_SEED (default 7); steps: VEILED_STEPS (default 40).
use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use veiled_tests::*;

fn pick<T: Copy>(rng: &mut StdRng, v: &[T]) -> Option<T> {
    if v.is_empty() { None } else { Some(v[rng.gen_range(0..v.len())]) }
}

#[test]
fn randomized_sequence_keeps_the_pool_solvent() {
    let seed: u64 = std::env::var("VEILED_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(7);
    let steps: usize = std::env::var("VEILED_STEPS").ok().and_then(|s| s.parse().ok()).unwrap_or(40);
    let mut rng = StdRng::seed_from_u64(seed);
    let mut env = Env::new();
    let wallets: Vec<usize> = (0..3).map(|_| env.new_wallet(5_000 * USDC)).collect();
    let markets = vec![env.market(101), env.curated_market(102, 30 * 86_400, 3_000 * USDC).unwrap()];
    let mut stats = std::collections::BTreeMap::<&str, (u32, u32)>::new();
    let mut bump = |k: &'static str, okd: bool| {
        let e = stats.entry(k).or_insert((0, 0));
        if okd { e.0 += 1 } else { e.1 += 1 }
    };

    for w in &wallets {
        env.deposit(*w, rng.gen_range(50..500) * USDC).unwrap();
    }
    env.check_invariants();

    for step in 0..steps {
        if step == steps / 2 {
            env.roll_over();
            env.check_invariants();
        }
        let w = wallets[rng.gen_range(0..wallets.len())];
        let m = markets[rng.gen_range(0..markets.len())];
        let usdc = env.unspent(w, (KIND_BALANCE, USDC_ASSET, 0));
        let roll = rng.gen_range(0..100);
        if roll < 15 || usdc.is_empty() {
            let r = env.deposit(w, rng.gen_range(1..200) * USDC);
            bump("deposit", r.is_ok());
        } else if roll < 50 {
            // BUY from one or two USDC notes.
            let n1 = pick(&mut rng, &usdc).unwrap();
            let mut notes = vec![n1];
            if usdc.len() > 1 && rng.gen_bool(0.3) {
                // One proof spends notes of one tree.
                let tree = env.notes[n1].tree;
                if let Some(n2) = usdc.iter().copied().find(|&n| n != n1 && env.notes[n].tree == tree) {
                    notes.push(n2);
                }
            }
            let total: u64 = notes.iter().map(|&n| env.notes[n].amount).sum();
            if total <= 2 * MIN_FEE {
                continue;
            }
            let amount = rng.gen_range(MIN_FEE + 1..=total.min(300 * USDC));
            let side = if rng.gen_bool(0.5) { YES } else { NO };
            let r = env.spend(&Spend::new(w, notes, ACTION_BUY, side, Some(m), amount));
            bump("buy", r.is_ok());
            ok(r);
        } else if roll < 75 {
            let side = if rng.gen_bool(0.5) { YES } else { NO };
            let sh = env.unspent(w, (KIND_SHARES, env.markets[m].id, side as u64));
            let Some(n) = pick(&mut rng, &sh) else { continue };
            let have = env.notes[n].amount;
            if have <= MIN_FEE * 3 {
                continue;
            }
            let amount = rng.gen_range(MIN_FEE * 3..=have);
            let r = env.spend(&Spend::new(w, vec![n], ACTION_SELL, side, Some(m), amount));
            // Tiny sales can legitimately fail when proceeds do not cover the fee; nothing may change then.
            bump("sell", r.is_ok());
        } else {
            let n = pick(&mut rng, &usdc).unwrap();
            let have = env.notes[n].amount;
            if have <= MIN_FEE {
                continue;
            }
            let amount = rng.gen_range(MIN_FEE + 1..=have);
            let r = env.spend(&Spend::new(w, vec![n], ACTION_WITHDRAW, 0, None, amount));
            bump("withdraw", r.is_ok());
            ok(r);
        }
        env.check_invariants();
    }

    // Resolve both markets (one each way), settle one explicitly, redeem every winning note, withdraw everything.
    let end = env.markets.iter().map(|m| m.end_ts).max().unwrap();
    env.set_time(end);
    ok(env.resolve_external(markets[0], YES));
    let a = env.admin.insecure_clone();
    ok(env.resolve_curated(&a, markets[1], NO));
    ok(env.settle(markets[1]));
    env.check_invariants();
    for &w in &wallets {
        for (mi, win) in [(markets[0], YES), (markets[1], NO)] {
            let id = env.markets[mi].id;
            for n in env.unspent(w, (KIND_SHARES, id, win as u64)) {
                let amt = env.notes[n].amount;
                if amt <= MIN_FEE {
                    continue;
                }
                ok(env.spend(&Spend::new(w, vec![n], ACTION_REDEEM, win, Some(mi), amt)));
                bump("redeem", true);
                env.check_invariants();
            }
        }
        for n in env.unspent(w, (KIND_BALANCE, USDC_ASSET, 0)) {
            let amt = env.notes[n].amount;
            if amt <= MIN_FEE {
                continue;
            }
            ok(env.spend(&Spend::new(w, vec![n], ACTION_WITHDRAW, 0, None, amt)));
            bump("withdraw", true);
            env.check_invariants();
        }
    }
    // Whatever is left in the pool is dust below the fee floor plus the losing side's never-redeemed value: no note
    // can claim more than the pool holds.
    let left_notes: u64 = env.notes.iter().filter(|n| !n.spent && n.kind == KIND_BALANCE).map(|n| n.amount).sum();
    println!("seed {seed}: {stats:?}; pool left {} vs USDC notes {left_notes}", env.balance(&POOL_USDC_ADDRESS));
    assert!(env.balance(&POOL_USDC_ADDRESS) >= left_notes);
}
