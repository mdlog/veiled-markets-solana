//! Turbo rounds on Chainlink Data Feeds (the venue alone, as `turbo_round.rs`): `set_turbo_feed`'s Chainlink close
//! window floor, `open_round` and `settle_round` reading a store-owned `Transmissions` account (the captured devnet
//! bytes from `crates/veiled-chainlink/fixtures/`, patched per test), the oracle being picked by the account's owner,
//! and a round opened on Pyth settling on Pyth after its feed moved to Chainlink. The solvency rule is checked after
//! every step that moves USDC.
mod turbo_common;

use turbo::{ACTION_TURBO_BET, DOWN, ROUND_ACTIVE, ROUND_RESOLVED, UP};
use turbo_common::*;
use venue::turbo::events::{RoundOpened, RoundSettled};
use venue::VenueCall;

const SYM: &str = "SOL";
const DUR: i64 = 300;
/// The configured Chainlink window (the floor is 20 s).
const WIN: i64 = 30;
/// Chainlink devnet feeds carry 8 decimals.
const CL_EXPO: i32 = -8;
/// The captured Chainlink SOL/USD answer ($58.31903208).
const CL_SOL: i64 = 5_831_903_208;

struct W {
    env: Env,
    auth: Keypair,
    auth_usdc: Pubkey,
    keeper: Keypair,
    rounds: Vec<Pubkey>,
}

fn world() -> W {
    let mut env = Env::new();
    let auth = Keypair::new();
    env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
    let auth_usdc = Pubkey::new_unique();
    let usdc = env.usdc;
    env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 100_000 * USDC);
    ok(env.venue_initialize(auth.pubkey()));
    let keeper = Keypair::new();
    env.svm.airdrop(&keeper.pubkey(), 10_000_000_000).unwrap();
    ok(set_feed(&mut env, SYM, cl_params(CL_SOL_ACCOUNT, WIN)));
    W { env, auth, auth_usdc, keeper, rounds: vec![] }
}

/// A Chainlink feed: `feed_id` is the account's own address.
fn cl_params(account: Pubkey, close_window: i64) -> TurboFeedParams {
    feed_params(account, cl_feed_id(account), DUR, close_window)
}

fn code(e: VenueError) -> u32 {
    venue_code_of(e)
}

/// The token `Transfer` of `amount` from the caller's account into the vault (what `veiled` does before the CPI).
fn fund_ix(from: Pubkey, auth: Pubkey, amount: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![AccountMeta::new(from, false), AccountMeta::new(VENUE_VAULT, false), AccountMeta::new_readonly(auth, true)],
        data,
    }
}

impl W {
    fn solvent(&self) {
        check_solvent(&self.env, &[], &self.rounds);
    }

    fn next_open(&self) -> i64 {
        aligned(self.env.now(), DUR) + DUR
    }

    fn open_on(&mut self, symbol: &str, open_ts: i64, acc: Pubkey) -> Res {
        let k = self.keeper.insecure_clone();
        open_round(&mut self.env, &k, symbol, open_ts, acc)
    }

    /// Opens SOL's round at `open_ts` with the clock there and a Chainlink baseline stamped 3 s earlier.
    fn open(&mut self, open_ts: i64, baseline: i64) -> Pubkey {
        self.env.set_time(open_ts);
        cl_sol_price(&mut self.env, baseline, open_ts - 3);
        ok(self.open_on(SYM, open_ts, CL_SOL_ACCOUNT));
        let key = round_pda(SYM, open_ts);
        self.rounds.push(key);
        self.solvent();
        key
    }

    /// TURBO_BET of `amount` through `execute`, funded in the same transaction.
    fn bet(&mut self, round: Pubkey, side: u8, amount: u64) {
        let auth = self.auth.insecure_clone();
        let relayer = self.env.relayer.insecure_clone();
        let fund = fund_ix(self.auth_usdc, auth.pubkey(), amount);
        let c = VenueCall { action: ACTION_TURBO_BET, amount_in: amount, side, min_output: 0, extra: vec![] };
        let ix = self.env.execute_ix(&auth.pubkey(), &relayer.pubkey(), self.auth_usdc, round, c);
        ok(self.env.send(&[fund, ix], &[&auth, &relayer]));
        self.solvent();
    }

    /// Settles with the clock at `now` and the Chainlink SOL account holding `answer` stamped `timestamp`.
    fn settle_at(&mut self, round: Pubkey, now: i64, answer: i64, timestamp: i64) -> Res {
        self.env.set_time(now);
        cl_sol_price(&mut self.env, answer, timestamp);
        let k = self.keeper.insecure_clone();
        let r = settle(&mut self.env, &k, round, CL_SOL_ACCOUNT);
        self.solvent();
        r
    }
}

// ------------------------------------------------------------------ feeds

#[test]
fn chainlink_feed_window_floor_is_20s() {
    let mut w = world();
    let f = feed(&w.env, SYM);
    assert_eq!((f.price_account, f.feed_id, f.duration, f.close_window), (CL_SOL_ACCOUNT, CL_SOL_ACCOUNT.to_bytes(), DUR, WIN));
    // The program's ids and floor agree with the parser crate and the research doc.
    assert_eq!(turbo::CHAINLINK_STORE.to_string(), veiled_chainlink::STORE_PROGRAM_ID);
    assert_eq!((turbo::CHAINLINK_MIN_CLOSE_WINDOW, turbo::MIN_CLOSE_WINDOW, turbo::BTC_MIN_CLOSE_WINDOW), (20, 60, 150));
    // A Chainlink feed (feed_id == the account's bytes): 20-300 s.
    ok(set_feed(&mut w.env, "CL20", cl_params(CL_SOL_ACCOUNT, 20)));
    assert_eq!(feed(&w.env, "CL20").close_window, 20);
    assert_code(set_feed(&mut w.env, "CL19", cl_params(CL_SOL_ACCOUNT, 19)), code(VenueError::TurboBadFeed));
    ok(set_feed(&mut w.env, "CL300", cl_params(CL_SOL_ACCOUNT, 300)));
    assert_code(set_feed(&mut w.env, "CL301", cl_params(CL_SOL_ACCOUNT, 301)), code(VenueError::TurboBadFeed));
    // Chainlink BTC/USD has no 150 s floor: its devnet feed updates every ~3 s too.
    ok(set_feed(&mut w.env, "CLBTC", cl_params(CL_BTC_ACCOUNT, 20)));
    // Pyth feeds keep their floors: 60 s, and 150 s for BTC/USD.
    assert_code(set_feed(&mut w.env, "PSOL", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, 59)), code(VenueError::TurboBadFeed));
    assert_code(set_feed(&mut w.env, "PSOL", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, 20)), code(VenueError::TurboBadFeed));
    ok(set_feed(&mut w.env, "PSOL", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, 60)));
    assert_code(set_feed(&mut w.env, "PBTC", feed_params(BTC_PRICE_ACCOUNT, btc_feed(), DUR, 149)), code(VenueError::TurboBadFeed));
    ok(set_feed(&mut w.env, "PBTC", feed_params(BTC_PRICE_ACCOUNT, btc_feed(), DUR, 150)));
    // The floor follows the convention, not the account: a Chainlink account under any other feed id gets the Pyth
    // floor (and could never open a round: its feed id is not the account).
    assert_code(set_feed(&mut w.env, "CLX", feed_params(CL_SOL_ACCOUNT, sol_feed(), DUR, 20)), code(VenueError::TurboBadFeed));
    assert_code(set_feed(&mut w.env, "CLX", feed_params(CL_BTC_ACCOUNT, btc_feed(), DUR, 60)), code(VenueError::TurboBadFeed));
}

// ------------------------------------------------------------------ open

#[test]
fn open_reads_the_chainlink_baseline() {
    let mut w = world();
    let t = w.next_open();
    w.env.set_time(t);
    cl_sol_price(&mut w.env, CL_SOL, t - 4);
    let s = ok(w.open_on(SYM, t, CL_SOL_ACCOUNT));
    let key = round_pda(SYM, t);
    w.rounds.push(key);
    let r = round(&w.env, key);
    // Baseline = the answer, expo = −decimals, conf 0, publish_time = the round's timestamp.
    assert_eq!((r.baseline_price, r.baseline_conf, r.baseline_expo, r.baseline_publish_time), (CL_SOL, 0, CL_EXPO, t - 4));
    assert_eq!((r.status, r.price_account, r.feed_id, r.close_window), (ROUND_ACTIVE, CL_SOL_ACCOUNT, CL_SOL_ACCOUNT.to_bytes(), WIN));
    assert_eq!((r.open_ts, r.close_ts, r.betting_deadline), (t, t + DUR, t + DUR - DUR / 5));
    let ev = decode_events::<RoundOpened>(&s.meta.logs);
    assert_eq!(ev.len(), 1);
    let e = &ev[0];
    assert_eq!((e.price_account, e.feed_id, e.price, e.conf, e.expo, e.publish_time), (CL_SOL_ACCOUNT, CL_SOL_ACCOUNT.to_bytes(), CL_SOL, 0, CL_EXPO, t - 4));
    println!("open_round (Chainlink): {} CU, {} B", venue_cu(&s), s.size);
    w.solvent();
}

#[test]
fn every_devnet_capture_opens_at_its_own_time() {
    // The four captures, unpatched, with the clock at their read time: ETH/USD and LINK/USD open as SOL and BTC do.
    let mut w = world();
    for (stem, acc, sym) in [("sol-usd", CL_SOL_ACCOUNT, "CLSOL"), ("btc-usd", CL_BTC_ACCOUNT, "CLBTC"), ("eth-usd", CL_ETH_ACCOUNT, "CLETH"), ("link-usd", CL_LINK_ACCOUNT, "CLLINK")] {
        let meta = cl_meta(stem);
        let read_at = meta["read_at"].as_i64().unwrap();
        let ts = meta["latest"]["timestamp"].as_i64().unwrap();
        let answer: i64 = meta["latest"]["answer"].as_str().unwrap().parse().unwrap();
        w.env.put(acc, cl_fixture_bytes(stem), CHAINLINK_STORE);
        ok(set_feed(&mut w.env, sym, cl_params(acc, WIN)));
        w.env.set_time(read_at);
        let t = aligned(read_at, DUR);
        assert!(read_at - t <= turbo::OPEN_TOLERANCE, "{stem}: capture time close enough to a round start");
        ok(w.open_on(sym, t, acc));
        let r = round(&w.env, round_pda(sym, t));
        assert_eq!((r.baseline_price, r.baseline_conf, r.baseline_expo, r.baseline_publish_time), (answer, 0, CL_EXPO, ts), "{stem}");
    }
}

#[test]
fn open_refusals_on_chainlink() {
    let mut w = world();
    let t = w.next_open();
    w.env.set_time(t);
    // Stale baseline: 61 s old is refused (60 s passes, below).
    cl_sol_price(&mut w.env, CL_SOL, t - 61);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboStalePrice));
    // Wrong owner: the right bytes at the right address, owned by neither oracle.
    let good = cl_patched("sol-usd", CL_SOL as i128, (t - 1) as u32);
    w.env.put(CL_SOL_ACCOUNT, good.clone(), SYSTEM);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    // The owner picks the parser: Chainlink bytes under the Pyth receiver do not parse as a PriceUpdateV2, and Pyth
    // bytes under the Chainlink store do not parse as Transmissions.
    w.env.put(CL_SOL_ACCOUNT, good.clone(), RECEIVER);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    w.env.put(CL_SOL_ACCOUNT, patched("sol-usd", Px::at(SOL_PRICE, t - 1)), CHAINLINK_STORE);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    // Another store-owned account (BTC's) passed for SOL's feed: the key check comes first.
    write_chainlink(&mut w.env, CL_BTC_ACCOUNT, "btc-usd", 4_339_649_988_590, (t - 1) as u32);
    cl_sol_price(&mut w.env, CL_SOL, t - 1);
    assert_code(w.open_on(SYM, t, CL_BTC_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    // feed_id ≠ the account's bytes: another feed's address, or a Pyth feed id, on the configured Chainlink account.
    ok(set_feed(&mut w.env, "X1", feed_params(CL_SOL_ACCOUNT, cl_feed_id(CL_BTC_ACCOUNT), DUR, 60)));
    assert_code(w.open_on("X1", t, CL_SOL_ACCOUNT), code(VenueError::TurboWrongFeedId));
    ok(set_feed(&mut w.env, "X2", feed_params(CL_SOL_ACCOUNT, sol_feed(), DUR, 60)));
    assert_code(w.open_on("X2", t, CL_SOL_ACCOUNT), code(VenueError::TurboWrongFeedId));
    // Answers that are not a positive i64.
    for answer in [0i128, -1, i64::MAX as i128 + 1, i128::MAX] {
        write_chainlink(&mut w.env, CL_SOL_ACCOUNT, "sol-usd", answer, (t - 1) as u32);
        assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPrice));
    }
    // Layout faults: more than 18 decimals, another version, no round yet, an empty ring, a cursor out of range,
    // a truncated account, garbage.
    let faults: [(usize, &[u8]); 5] = [(138, &[19]), (8, &[1]), (143, &[0, 0, 0, 0]), (148, &[0, 0, 0, 0]), (152, &[1, 0, 0, 0])];
    for (at, bytes) in faults {
        let mut d = good.clone();
        d[at..at + bytes.len()].copy_from_slice(bytes);
        w.env.put(CL_SOL_ACCOUNT, d, CHAINLINK_STORE);
        assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    }
    w.env.put(CL_SOL_ACCOUNT, good[..247].to_vec(), CHAINLINK_STORE);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    w.env.put(CL_SOL_ACCOUNT, vec![7u8; 248], CHAINLINK_STORE);
    assert_code(w.open_on(SYM, t, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    assert!(!w.env.exists(&round_pda(SYM, t)), "nothing was created by a refused open");

    // The edges that pass: exactly 60 s old; the flagged state (always set on devnet) and the 18-decimal limit.
    let mut d = cl_patched("sol-usd", CL_SOL as i128, (t - 60) as u32);
    assert_eq!(d[9], veiled_chainlink::STATE_FLAGGED, "the capture is flagged, as every devnet feed");
    w.env.put(CL_SOL_ACCOUNT, d.clone(), CHAINLINK_STORE);
    ok(w.open_on(SYM, t, CL_SOL_ACCOUNT));
    w.rounds.push(round_pda(SYM, t));
    d[138] = 18;
    d[CL_LIVE0 + 8..CL_LIVE0 + 12].copy_from_slice(&((t - 1) as u32).to_le_bytes());
    w.env.put(CL_SOL_ACCOUNT, d, CHAINLINK_STORE);
    ok(set_feed(&mut w.env, "SOL18", cl_params(CL_SOL_ACCOUNT, WIN)));
    ok(w.open_on("SOL18", t, CL_SOL_ACCOUNT));
    let r = round(&w.env, round_pda("SOL18", t));
    assert_eq!((r.baseline_price, r.baseline_expo), (CL_SOL, -18));
    // A timestamp ahead of the chain clock counts as fresh (oracle / validator clock skew).
    let t2 = t + DUR;
    w.env.set_time(t2);
    cl_sol_price(&mut w.env, CL_SOL, t2 + 2);
    ok(w.open_on(SYM, t2, CL_SOL_ACCOUNT));
    assert_eq!(round(&w.env, round_pda(SYM, t2)).baseline_publish_time, t2 + 2);
}

// ------------------------------------------------------------------ settle

#[test]
fn settle_up_and_down_on_chainlink() {
    let mut w = world();
    // (close answer relative to the baseline) → winner; a tie is DOWN.
    for (delta, winner) in [(1i64, UP), (-1, DOWN), (0, DOWN)] {
        let t = w.next_open();
        let key = w.open(t, CL_SOL);
        w.bet(key, UP, 3 * USDC);
        w.bet(key, DOWN, 2 * USDC);
        let c = round(&w.env, key).close_ts;
        let s = ok(w.settle_at(key, c + 4, CL_SOL + delta, c + 2));
        let r = round(&w.env, key);
        assert_eq!((r.status, r.winner), (ROUND_RESOLVED, winner), "delta {delta}");
        assert_eq!((r.close_price, r.close_conf, r.close_publish_time, r.settled_at), (CL_SOL + delta, 0, c + 2, c + 4));
        assert_eq!((r.payout_pool, r.winning_stake), (r.pool_up + r.pool_down, if winner == UP { r.pool_up } else { r.pool_down }));
        let ev = decode_events::<RoundSettled>(&s.meta.logs);
        assert_eq!((ev[0].price_account, ev[0].price, ev[0].conf, ev[0].expo, ev[0].publish_time, ev[0].winner), (CL_SOL_ACCOUNT, CL_SOL + delta, 0, CL_EXPO, c + 2, winner));
        if delta == 1 {
            println!("settle_round (Chainlink): {} CU, {} B", venue_cu(&s), s.size);
        }
        w.env.set_time(c + 10);
    }
}

#[test]
fn settle_rules_and_windows_on_chainlink() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, CL_SOL);
    w.bet(key, UP, 4 * USDC);
    w.bet(key, DOWN, 3 * USDC);
    let r = round(&w.env, key);
    let (c, end) = (r.close_ts, r.close_ts + WIN);
    // Before the close time.
    assert_code(w.settle_at(key, c - 1, CL_SOL + 1, c - 1), code(VenueError::TurboRoundNotEnded));
    // The latest round was reported before the close time.
    assert_code(w.settle_at(key, c + 3, CL_SOL + 1, c - 1), code(VenueError::TurboPriceTooEarly));
    // Reported after the window (an oracle clock ahead of the chain).
    assert_code(w.settle_at(key, end, CL_SOL + 1, end + 1), code(VenueError::TurboPriceTooLate));
    // A good price, but the call lands after the window.
    assert_code(w.settle_at(key, end + 1, CL_SOL + 1, c + 5), code(VenueError::TurboWindowClosed));
    // Other accounts and owners, the decimals changing under the round, the rails.
    w.env.set_time(c + 5);
    let k = w.keeper.insecure_clone();
    write_chainlink(&mut w.env, CL_BTC_ACCOUNT, "btc-usd", 4_339_649_988_590, (c + 2) as u32);
    assert_code(settle(&mut w.env, &k, key, CL_BTC_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    w.env.put(CL_SOL_ACCOUNT, cl_patched("sol-usd", CL_SOL as i128 + 1, (c + 2) as u32), SYSTEM);
    assert_code(settle(&mut w.env, &k, key, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    let mut nine = cl_patched("sol-usd", CL_SOL as i128 * 10, (c + 2) as u32);
    nine[138] = 9;
    w.env.put(CL_SOL_ACCOUNT, nine, CHAINLINK_STORE);
    assert_code(settle(&mut w.env, &k, key, CL_SOL_ACCOUNT), code(VenueError::TurboExpoMismatch));
    assert_code(w.settle_at(key, c + 5, -1, c + 2), code(VenueError::TurboBadPrice));
    let half = CL_SOL / 2;
    assert_code(w.settle_at(key, c + 5, CL_SOL + half + 1, c + 2), code(VenueError::TurboPriceMove));
    assert_code(w.settle_at(key, c + 5, CL_SOL - half - 1, c + 2), code(VenueError::TurboPriceMove));
    assert_eq!(round(&w.env, key).status, ROUND_ACTIVE, "nothing settled");
    // The last second of the window, a round reported at the close time itself, a move of exactly half: UP.
    ok(w.settle_at(key, end, CL_SOL + half, c));
    let r = round(&w.env, key);
    assert_eq!((r.status, r.winner, r.close_price, r.close_publish_time, r.settled_at), (ROUND_RESOLVED, UP, CL_SOL + half, c, end));
    // Once only.
    assert_code(w.settle_at(key, end, CL_SOL - 1, c + 1), code(VenueError::TurboRoundNotActive));
}

// ------------------------------------------------------------------ Pyth → Chainlink switch

#[test]
fn a_pyth_round_still_settles_on_pyth_after_the_switch() {
    let mut w = world();
    // SOL on Pyth (60 s window), a round opens on it.
    ok(set_feed(&mut w.env, SYM, feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, 60)));
    let t = w.next_open();
    sol_now(&mut w.env, t, SOL_PRICE, 5);
    ok(w.open_on(SYM, t, SOL_PRICE_ACCOUNT));
    let pyth_round = round_pda(SYM, t);
    w.rounds.push(pyth_round);
    w.bet(pyth_round, UP, 2 * USDC);
    w.bet(pyth_round, DOWN, USDC);
    // The feed moves to Chainlink (30 s window) while the round runs; the next round opens on Chainlink.
    ok(set_feed(&mut w.env, SYM, cl_params(CL_SOL_ACCOUNT, WIN)));
    let r = round(&w.env, pyth_round);
    assert_eq!((r.price_account, r.feed_id, r.close_window, r.baseline_conf), (SOL_PRICE_ACCOUNT, sol_feed(), 60, SOL_CONF));
    let t2 = t + DUR;
    let cl_round = w.open(t2, CL_SOL);
    assert_eq!(round(&w.env, cl_round).price_account, CL_SOL_ACCOUNT);
    // The Pyth round refuses the feed's new Chainlink account, fresh as it is, and settles on its own Pyth account,
    // inside its own 60 s window (past the new 30 s one).
    let c = r.close_ts;
    w.env.set_time(c + 45);
    cl_sol_price(&mut w.env, CL_SOL - 1, c + 44);
    let k = w.keeper.insecure_clone();
    assert_code(settle(&mut w.env, &k, pyth_round, CL_SOL_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    sol_price(&mut w.env, Px::at(SOL_PRICE - 1, c + 40));
    let s = ok(settle(&mut w.env, &k, pyth_round, SOL_PRICE_ACCOUNT));
    let r = round(&w.env, pyth_round);
    assert_eq!((r.status, r.winner, r.close_price, r.close_conf, r.close_publish_time), (ROUND_RESOLVED, DOWN, SOL_PRICE - 1, SOL_CONF, c + 40));
    let ev = decode_events::<RoundSettled>(&s.meta.logs);
    assert_eq!((ev[0].price_account, ev[0].expo), (SOL_PRICE_ACCOUNT, EXPO));
    w.solvent();
    // The Chainlink round, in turn, refuses the Pyth account.
    w.bet(cl_round, DOWN, USDC);
    let c2 = round(&w.env, cl_round).close_ts;
    w.env.set_time(c2 + 3);
    sol_price(&mut w.env, Px::at(SOL_PRICE, c2 + 1));
    assert_code(settle(&mut w.env, &k, cl_round, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    ok(w.settle_at(cl_round, c2 + 3, CL_SOL - 2, c2 + 1));
    assert_eq!((round(&w.env, cl_round).status, round(&w.env, cl_round).winner), (ROUND_RESOLVED, DOWN));
    w.solvent();
}
