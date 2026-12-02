//! Turbo rounds on the venue alone (no `veiled`; the caller authority is a test key, as in `venue_market.rs`):
//! `set_turbo_feed`, `open_round` (the baseline read on chain from the captured devnet `PriceUpdateV2` bytes, patched
//! per test), TURBO_BET and TURBO_CLAIM through `execute`, `settle_round`, `cancel_round` and `close_round`. The SDK's
//! turbo vectors (`packages/sdk/test/vectors/turbo.json`) are replayed against the program, and the solvency rule
//! `vault = Σ market books + Σ round holdings` is checked after every step.
mod turbo_common;

use anchor_lang::Space;
use turbo::{ACTION_TURBO_BET, ACTION_TURBO_CLAIM, DOWN, ROUND_ACTIVE, ROUND_CANCELLED, ROUND_RESOLVED, UP};
use turbo_common::*;
use venue::turbo::events::{RoundCancelled, RoundClosed, RoundOpened, RoundSettled, TurboBet, TurboClaimed, TurboFeedSet};
use venue::VenueCall;

const SYM: &str = "SOL";
const DUR: i64 = 300;
const WIN: i64 = 60;

struct W {
    env: Env,
    auth: Keypair,
    auth_usdc: Pubkey,
    keeper: Keypair,
    rounds: Vec<Pubkey>,
    markets: Vec<u64>,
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
    ok(set_feed(&mut env, SYM, feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN)));
    W { env, auth, auth_usdc, keeper, rounds: vec![], markets: vec![] }
}

fn code(e: VenueError) -> u32 {
    venue_code_of(e)
}

fn call(action: u8, amount_in: u64, side: u8) -> VenueCall {
    VenueCall { action, amount_in, side, min_output: 0, extra: vec![] }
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

/// `(minted, usdc_out)` from the venue's return data.
fn result_of(s: &Sent) -> (u64, u64) {
    let d = &s.meta.return_data.data;
    assert_eq!(s.meta.return_data.program_id, VENUE);
    assert_eq!(d.len(), 16);
    (u64::from_le_bytes(d[..8].try_into().unwrap()), u64::from_le_bytes(d[8..].try_into().unwrap()))
}

impl W {
    fn solvent(&self) {
        check_solvent(&self.env, &self.markets, &self.rounds);
    }

    fn next_open(&self) -> i64 {
        aligned(self.env.now(), DUR) + DUR
    }

    /// Opens SOL's round at `open_ts` with the clock there and a baseline published 5 s earlier.
    fn open(&mut self, open_ts: i64, baseline: i64) -> Pubkey {
        sol_now(&mut self.env, open_ts, baseline, 5);
        let keeper = self.keeper.insecure_clone();
        ok(open_round(&mut self.env, &keeper, SYM, open_ts, SOL_PRICE_ACCOUNT));
        let key = round_pda(SYM, open_ts);
        self.rounds.push(key);
        self.solvent();
        key
    }

    /// A raw `execute` call as the caller authority, with `extra_first` instructions in the same transaction.
    fn exec(&mut self, round: Pubkey, c: VenueCall, extra_first: Vec<Instruction>) -> Res {
        let auth = self.auth.insecure_clone();
        let relayer = self.env.relayer.insecure_clone();
        let mut ixs = extra_first;
        ixs.push(self.env.execute_ix(&auth.pubkey(), &relayer.pubkey(), self.auth_usdc, round, c));
        self.env.send(&ixs, &[&auth, &relayer])
    }

    /// TURBO_BET of `amount`: the USDC moves into the vault in the same transaction, so a refused bet moves nothing.
    fn bet(&mut self, round: Pubkey, side: u8, amount: u64) -> Res {
        let fund = fund_ix(self.auth_usdc, self.auth.pubkey(), amount);
        let r = self.exec(round, call(ACTION_TURBO_BET, amount, side), vec![fund]);
        self.solvent();
        r
    }

    fn claim(&mut self, round: Pubkey, side: u8, stake: u64) -> Res {
        let r = self.exec(round, call(ACTION_TURBO_CLAIM, stake, side), vec![]);
        self.solvent();
        r
    }

    /// Settles with the clock at `now` and the SOL account holding `price` published at `publish_time`.
    fn settle_at(&mut self, round: Pubkey, now: i64, price: i64, publish_time: i64) -> Res {
        self.env.set_time(now);
        sol_price(&mut self.env, Px::at(price, publish_time));
        let k = self.keeper.insecure_clone();
        let r = settle(&mut self.env, &k, round, SOL_PRICE_ACCOUNT);
        self.solvent();
        r
    }

    fn close(&mut self, round: Pubkey) -> Res {
        let k = self.keeper.insecure_clone();
        let opener = self.keeper.pubkey();
        let r = close(&mut self.env, &k, round, opener);
        self.solvent();
        r
    }

    fn set_paused(&mut self, paused: bool, bits: u8) {
        let g = self.env.guardian.insecure_clone();
        let ix = Instruction {
            program_id: VENUE,
            accounts: venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG }.to_account_metas(None),
            data: venue::instruction::SetPaused { paused, actions: bits }.data(),
        };
        ok(self.env.send(&[ix], &[&g]));
    }
}

// ------------------------------------------------------------------ feeds

#[test]
fn feed_is_admin_only_and_bounded() {
    let mut w = world();
    let f = feed(&w.env, SYM);
    assert_eq!((f.symbol_bytes(), f.price_account, f.feed_id, f.duration, f.close_window, f.enabled), (SYM.as_bytes(), SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN, true));
    // Not the admin.
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = set_feed_ix(&stranger.pubkey(), "XYZ", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN));
    assert_code(w.env.send(&[ix], &[&stranger]), code(VenueError::NotAdmin));
    // Bounds.
    for (d, win) in [(59, 60), (3_601, 60), (300, 59), (300, 301), (-300, 60)] {
        assert_code(set_feed(&mut w.env, "XYZ", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), d, win)), code(VenueError::TurboBadFeed));
    }
    assert_code(set_feed(&mut w.env, "XYZ", feed_params(SOL_PRICE_ACCOUNT, [0; 32], DUR, WIN)), code(VenueError::TurboBadFeed));
    assert_code(set_feed(&mut w.env, "XYZ", feed_params(Pubkey::default(), sol_feed(), DUR, WIN)), code(VenueError::TurboBadFeed));
    // BTC/USD's window is at least 150 s (its devnet account updates 62-89 s apart).
    assert_code(set_feed(&mut w.env, "BTC", feed_params(BTC_PRICE_ACCOUNT, btc_feed(), DUR, 149)), code(VenueError::TurboBadFeed));
    ok(set_feed(&mut w.env, "BTC", feed_params(BTC_PRICE_ACCOUNT, btc_feed(), DUR, 150)));
    // Symbols: 1-16 printable ASCII bytes.
    for bad in ["", "SOL USD", "ABCDEFGHIJKLMNOPQ"] {
        assert_code(set_feed(&mut w.env, bad, feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN)), code(VenueError::TurboBadSymbol));
    }
    // 0 selects the 5-minute default; a later call replaces the settings and logs them.
    let s = ok(set_feed(&mut w.env, "SOL5", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 0, 90)));
    assert_eq!(feed(&w.env, "SOL5").duration, turbo::DEFAULT_DURATION);
    let ev = decode_events::<TurboFeedSet>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].symbol.as_str(), ev[0].duration, ev[0].close_window), (1, "SOL5", 300, 90));
    let mut p = feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 60, 120);
    p.enabled = false;
    ok(set_feed(&mut w.env, "SOL5", p));
    let f = feed(&w.env, "SOL5");
    assert_eq!((f.duration, f.close_window, f.enabled), (60, 120, false));
}

// ------------------------------------------------------------------ open

#[test]
fn open_reads_the_baseline_on_chain() {
    let mut w = world();
    let open_ts = w.next_open();
    assert_eq!(open_ts, 1_900_000_200);
    sol_now(&mut w.env, open_ts, SOL_PRICE, 7);
    let keeper = w.keeper.insecure_clone();
    let before = w.env.lamports(&keeper.pubkey());
    let s = ok(open_round(&mut w.env, &keeper, SYM, open_ts, SOL_PRICE_ACCOUNT));
    let key = round_pda(SYM, open_ts);
    w.rounds.push(key);
    let r = round(&w.env, key);
    // The id is the SDK rule (vector in turbo.json: SOL @ 1_900_000_200).
    let rid = round_id(SYM, open_ts);
    assert_eq!(hex::encode(rid), "1a4e78185e221c129833c2cb5c60b0af67c73fa8e41b159f75c8bd184bedbdc3");
    assert_eq!(r.round_id, rid);
    assert_eq!(r.asset_id, 8_487_241_409_830_436_291);
    assert_eq!(r.asset_id, asset_of(&rid));
    // `asset_id` sits where `Market.id` does, so `veiled`'s `market_id_of` reads it unchanged.
    let data = w.env.svm.get_account(&key).unwrap().data;
    assert_eq!(u64::from_le_bytes(data[8..16].try_into().unwrap()), r.asset_id);
    assert_eq!(data.len(), 8 + TurboRound::INIT_SPACE);
    // Baseline as published (no operator value), times in seconds.
    assert_eq!((r.baseline_price, r.baseline_conf, r.baseline_expo, r.baseline_publish_time), (SOL_PRICE, SOL_CONF, EXPO, open_ts - 7));
    assert_eq!((r.open_ts, r.close_ts, r.betting_deadline), (open_ts, open_ts + DUR, open_ts + DUR - DUR / 5));
    assert_eq!((r.status, r.winner, r.opener, r.price_account, r.feed_id, r.close_window), (ROUND_ACTIVE, 0, keeper.pubkey(), SOL_PRICE_ACCOUNT, sol_feed(), WIN));
    assert_eq!(r.symbol_bytes(), SYM.as_bytes());
    // The opener paid the rent (plus the fee).
    let rent = w.env.svm.minimum_balance_for_rent_exemption(8 + TurboRound::INIT_SPACE);
    assert_eq!(w.env.lamports(&key), rent);
    assert!(before - w.env.lamports(&keeper.pubkey()) >= rent);
    // N-32: the audit log is on chain.
    let ev = decode_events::<RoundOpened>(&s.meta.logs);
    assert_eq!(ev.len(), 1);
    let e = &ev[0];
    assert_eq!((e.round, e.price_account, e.price, e.conf, e.expo, e.publish_time), (key, SOL_PRICE_ACCOUNT, SOL_PRICE, SOL_CONF, EXPO, open_ts - 7));
    assert_eq!((e.symbol.as_str(), e.asset_id, e.open_ts, e.close_ts, e.betting_deadline), (SYM, r.asset_id, open_ts, r.close_ts, r.betting_deadline));
    println!("open_round: {} CU, {} B; round account {} B, rent {} lamports", venue_cu(&s), s.size, data.len(), rent);
    w.solvent();
}

#[test]
fn open_refusals() {
    let mut w = world();
    let keeper = w.keeper.insecure_clone();
    let t = w.next_open();
    let open = |w: &mut W, open_ts: i64, acc: Pubkey| open_round(&mut w.env, &keeper, SYM, open_ts, acc);

    // Stale baseline: 61 s old is refused, 60 s is fine (next round).
    sol_now(&mut w.env, t, SOL_PRICE, 61);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboStalePrice));
    // Partial verification.
    w.env.set_time(t);
    sol_price(&mut w.env, Px { full: false, ..Px::at(SOL_PRICE, t - 1) });
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboPartialPrice));
    // Wrong owner: the right bytes at the right address, not owned by the Pyth receiver.
    let data = patched("sol-usd", Px::at(SOL_PRICE, t - 1));
    w.env.put(SOL_PRICE_ACCOUNT, data.clone(), SYSTEM);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    // Another receiver-owned account (BTC's) passed for SOL's feed.
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px::at(5_993_329_000_000, t - 1));
    sol_price(&mut w.env, Px::at(SOL_PRICE, t - 1));
    assert_code(open(&mut w, t, BTC_PRICE_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    // The configured account carrying another feed (BTC's bytes at SOL's address).
    write_price(&mut w.env, SOL_PRICE_ACCOUNT, "btc-usd", Px::at(5_993_329_000_000, t - 1));
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboWrongFeedId));
    // Garbage bytes.
    w.env.put(SOL_PRICE_ACCOUNT, vec![7u8; 134], RECEIVER);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPriceUpdate));
    // Confidence wider than price/200, and a non-positive price.
    sol_price(&mut w.env, Px { conf: SOL_PRICE as u64 / 200 + 1, ..Px::at(SOL_PRICE, t - 1) });
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPrice));
    sol_price(&mut w.env, Px::at(-SOL_PRICE, t - 1));
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPrice));
    // Misaligned, and more than 60 s from now either way (the price is fresh each time).
    sol_now(&mut w.env, t, SOL_PRICE, 1);
    assert_code(open(&mut w, t + 1, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadOpenTime));
    sol_now(&mut w.env, t - 61, SOL_PRICE, 1);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadOpenTime));
    sol_now(&mut w.env, t + 61, SOL_PRICE, 1);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadOpenTime));
    // The wrong round account for (symbol, open_ts).
    sol_now(&mut w.env, t, SOL_PRICE, 1);
    let ix = open_ix_at(&keeper.pubkey(), SYM, t, SOL_PRICE_ACCOUNT, round_pda(SYM, t + DUR));
    assert_code(w.env.send(&[ix], &[&keeper]), code(VenueError::TurboRoundMismatch));
    // Disabled feed; paused.
    let mut p = feed_params(SOL_PRICE_ACCOUNT, sol_feed(), DUR, WIN);
    p.enabled = false;
    ok(set_feed(&mut w.env, SYM, p.clone()));
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboFeedDisabled));
    p.enabled = true;
    ok(set_feed(&mut w.env, SYM, p));
    w.set_paused(true, venue::PAUSE_TURBO);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::Paused));
    w.set_paused(false, venue::PAUSE_TURBO);
    assert!(!w.env.exists(&round_pda(SYM, t)), "nothing was created by a refused open");

    // The edges that pass: 60 s old, opened 60 s early. Then a duplicate is refused.
    sol_now(&mut w.env, t - 60, SOL_PRICE, 60);
    ok(open(&mut w, t, SOL_PRICE_ACCOUNT));
    w.rounds.push(round_pda(SYM, t));
    sol_now(&mut w.env, t, SOL_PRICE, 0);
    assert_code(open(&mut w, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboRoundExists));
    // And 60 s late for the next one.
    sol_now(&mut w.env, t + DUR + 60, SOL_PRICE, 0);
    ok(open(&mut w, t + DUR, SOL_PRICE_ACCOUNT));
    w.rounds.push(round_pda(SYM, t + DUR));
    w.solvent();
}

#[test]
fn eth_stays_closed_on_its_stale_devnet_account() {
    let mut w = world();
    // The real capture, unpatched: ETH/USD's devnet account is ~15 days old, so no round can open on it.
    let raw = fixture_bytes("eth-usd");
    w.env.put(ETH_PRICE_ACCOUNT, raw, RECEIVER);
    ok(set_feed(&mut w.env, "ETH", feed_params(ETH_PRICE_ACCOUNT, h32(ETH_FEED_HEX), DUR, WIN)));
    let t = w.next_open();
    w.env.set_time(t);
    let k = w.keeper.insecure_clone();
    assert_code(open_round(&mut w.env, &k, "ETH", t, ETH_PRICE_ACCOUNT), code(VenueError::TurboStalePrice));
}

#[test]
fn open_survives_a_prefunded_round_address() {
    let mut w = world();
    let t = w.next_open();
    let key = round_pda(SYM, t);
    // Anyone can send lamports to a predictable round address; a plain create_account would then fail forever.
    let griefer = Keypair::new();
    w.env.svm.airdrop(&griefer.pubkey(), 1_000_000_000).unwrap();
    let ix = Instruction {
        program_id: SYSTEM,
        accounts: vec![AccountMeta::new(griefer.pubkey(), true), AccountMeta::new(key, false)],
        data: {
            let mut d = 2u32.to_le_bytes().to_vec();
            d.extend_from_slice(&1_000_000u64.to_le_bytes());
            d
        },
    };
    ok(w.env.send(&[ix], &[&griefer]));
    assert_eq!(w.env.lamports(&key), 1_000_000);
    let r = w.open(t, SOL_PRICE);
    let a = w.env.svm.get_account(&r).unwrap();
    assert_eq!(a.owner, VENUE);
    assert_eq!(a.lamports, w.env.svm.minimum_balance_for_rent_exemption(a.data.len()));
    assert_eq!(round(&w.env, r).status, ROUND_ACTIVE);
}

// ------------------------------------------------------------------ bets

#[test]
fn bets_until_the_deadline_then_refused() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    let r0 = round(&w.env, key);
    // A bet: USDC in, the net stake minted, the 0.5 % fee in the round's pot.
    let s = ok(w.bet(key, UP, 1_000_000));
    assert_eq!(result_of(&s), (995_000, 0));
    let r = round(&w.env, key);
    assert_eq!((r.pool_up, r.pool_down, r.fee_pot, r.bets_up), (995_000, 0, 5_000, 1));
    let ev = decode_events::<TurboBet>(&s.meta.logs);
    assert_eq!((ev[0].side, ev[0].amount, ev[0].fee, ev[0].stake, ev[0].asset_id), (UP, 1_000_000, 5_000, 995_000, r.asset_id));
    println!("TURBO_BET via execute: {} CU", venue_cu(&s));
    // The last second before the cutoff is open; the cutoff itself is not (NEAR / SDK: bets close at the start of
    // the last fifth).
    w.env.set_time(r0.betting_deadline - 1);
    ok(w.bet(key, DOWN, 2_000));
    w.env.set_time(r0.betting_deadline);
    assert_code(w.bet(key, DOWN, 2_000), code(VenueError::TurboBettingClosed));
    w.env.set_time(r0.close_ts + 1);
    assert_code(w.bet(key, UP, 2_000), code(VenueError::TurboBettingClosed));
    w.env.set_time(t + 10);
    // Bad side, below the minimum, a min_output or extra bytes.
    for side in [0u8, 3] {
        assert_code(w.bet(key, side, 2_000), code(VenueError::BadOutcome));
    }
    assert_code(w.bet(key, UP, 999), code(VenueError::BelowMinTrade));
    let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), 2_000);
    assert_code(w.exec(key, VenueCall { action: ACTION_TURBO_BET, amount_in: 2_000, side: UP, min_output: 1, extra: vec![] }, vec![fund]), code(VenueError::BadExtra));
    // A market account is not a round (discriminator), and a round is not a market.
    let hash = {
        let mut h = [0u8; 32];
        h.copy_from_slice(&Sha256::digest(b"turbo-not-a-round"));
        h
    };
    let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), 50 * USDC);
    let id = venue_id(&hash);
    let mut extra = vec![2u8];
    let close_ts = w.env.now() + 7_200;
    extra.extend_from_slice(&close_ts.to_le_bytes());
    extra.extend_from_slice(&(close_ts + 3_600).to_le_bytes());
    extra.extend_from_slice(&hash);
    ok(w.exec(venue_market_pda(id), VenueCall { action: ACTION_MKT_CREATE, amount_in: 50 * USDC, side: 2, min_output: 0, extra }, vec![fund]));
    w.markets.push(id);
    w.solvent();
    assert_failed(w.bet(venue_market_pda(id), UP, 2_000));
    let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), 2_000);
    assert_failed(w.exec(key, VenueCall { action: ACTION_MKT_BUY, amount_in: 2_000, side: 1, min_output: 0, extra: vec![] }, vec![fund]));
    // Only the caller authority may call (V7).
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let st = stranger.insecure_clone();
    assert_code(w.env.execute(&st, w.auth_usdc, key, call(ACTION_TURBO_BET, 2_000, UP)), code(VenueError::NotCallerAuthority));
    let r = round(&w.env, key);
    assert_eq!((r.pool_up, r.pool_down, r.fee_pot), (995_000, 1_990, 5_010), "refused bets booked nothing");
    w.solvent();
}

#[test]
fn pause_stops_open_and_bets_but_never_claims() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    ok(w.bet(key, UP, 3 * USDC));
    ok(w.bet(key, DOWN, 2 * USDC));
    w.set_paused(true, venue::PAUSE_ALL);
    assert_code(w.bet(key, UP, USDC), code(VenueError::Paused));
    let t2 = t + DUR;
    sol_now(&mut w.env, t2, SOL_PRICE, 1);
    let k = w.keeper.insecure_clone();
    assert_code(open_round(&mut w.env, &k, SYM, t2, SOL_PRICE_ACCOUNT), code(VenueError::Paused));
    // Settle, claim and close all work while paused (D-8).
    let r = round(&w.env, key);
    ok(w.settle_at(key, r.close_ts + 5, SOL_PRICE + 1, r.close_ts + 2));
    let paid0 = w.env.balance(&w.auth_usdc);
    ok(w.claim(key, UP, 2_985_000));
    assert_eq!(w.env.balance(&w.auth_usdc) - paid0, 2_985_000 * (2_985_000 + 1_990_000) / 2_985_000);
    ok(w.close(key));
    w.set_paused(false, venue::PAUSE_ALL);
}

// ------------------------------------------------------------------ settle

#[test]
fn settle_rules_and_windows() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    ok(w.bet(key, UP, 4 * USDC));
    ok(w.bet(key, DOWN, 3 * USDC));
    let r = round(&w.env, key);
    let (c, end) = (r.close_ts, r.close_ts + WIN);
    // Before the close time.
    assert_code(w.settle_at(key, c - 1, SOL_PRICE + 1, c - 1), code(VenueError::TurboRoundNotEnded));
    // A price published before the close time (the account's latest is still the old one).
    assert_code(w.settle_at(key, c + 3, SOL_PRICE + 1, c - 1), code(VenueError::TurboPriceTooEarly));
    // A price published after the window (a publisher clock ahead of the chain).
    assert_code(w.settle_at(key, end, SOL_PRICE + 1, end + 1), code(VenueError::TurboPriceTooLate));
    // A good price, but the call lands after the window: nobody can wait and pick a late update.
    assert_code(w.settle_at(key, end + 1, SOL_PRICE + 1, c + 5), code(VenueError::TurboWindowClosed));
    // Other accounts, weak verification, the rails.
    w.env.set_time(c + 5);
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px::at(5_993_329_000_000, c + 2));
    let k = w.keeper.insecure_clone();
    assert_code(settle(&mut w.env, &k, key, BTC_PRICE_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    sol_price(&mut w.env, Px { full: false, ..Px::at(SOL_PRICE + 1, c + 2) });
    assert_code(settle(&mut w.env, &k, key, SOL_PRICE_ACCOUNT), code(VenueError::TurboPartialPrice));
    sol_price(&mut w.env, Px { expo: -9, ..Px::at(SOL_PRICE * 10, c + 2) });
    assert_code(settle(&mut w.env, &k, key, SOL_PRICE_ACCOUNT), code(VenueError::TurboExpoMismatch));
    sol_price(&mut w.env, Px { conf: (SOL_PRICE as u64 + 1) / 200 + 1, ..Px::at(SOL_PRICE + 1, c + 2) });
    assert_code(settle(&mut w.env, &k, key, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPrice));
    let half = SOL_PRICE / 2;
    assert_code(w.settle_at(key, c + 5, SOL_PRICE + half + 1, c + 2), code(VenueError::TurboPriceMove));
    assert_code(w.settle_at(key, c + 5, SOL_PRICE - half - 1, c + 2), code(VenueError::TurboPriceMove));
    let mut wrong_owner = patched("sol-usd", Px::at(SOL_PRICE + 1, c + 2));
    w.env.put(SOL_PRICE_ACCOUNT, std::mem::take(&mut wrong_owner), SYSTEM);
    assert_code(settle(&mut w.env, &k, key, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadPriceAccount));
    assert_eq!(round(&w.env, key).status, ROUND_ACTIVE, "nothing settled");
    // The last second of the window, a price at the close time itself, a move of exactly half: UP.
    let s = ok(w.settle_at(key, end, SOL_PRICE + half, c));
    let r = round(&w.env, key);
    assert_eq!((r.status, r.winner, r.close_price, r.close_publish_time, r.settled_at), (ROUND_RESOLVED, UP, SOL_PRICE + half, c, end));
    assert_eq!((r.payout_pool, r.winning_stake), (r.pool_up + r.pool_down, r.pool_up));
    let ev = decode_events::<RoundSettled>(&s.meta.logs);
    assert_eq!((ev[0].price_account, ev[0].price, ev[0].expo, ev[0].publish_time, ev[0].winner, ev[0].status), (SOL_PRICE_ACCOUNT, SOL_PRICE + half, EXPO, c, UP, ROUND_RESOLVED));
    println!("settle_round: {} CU, {} B", venue_cu(&s), s.size);
    // Once only.
    assert_code(w.settle_at(key, end, SOL_PRICE - 1, c + 1), code(VenueError::TurboRoundNotActive));
}

#[test]
fn up_down_tie_and_no_winner_outcomes() {
    let mut w = world();
    // (close price relative to the baseline, bets) → (status, winner).
    let cases: [(i64, &[(u8, u64)], u8, u8); 5] = [
        (1, &[(UP, USDC), (DOWN, USDC)], ROUND_RESOLVED, UP),
        (-1, &[(UP, USDC), (DOWN, USDC)], ROUND_RESOLVED, DOWN),
        (0, &[(UP, USDC), (DOWN, USDC)], ROUND_RESOLVED, DOWN), // a tie goes DOWN
        (0, &[(UP, USDC)], ROUND_CANCELLED, DOWN),              // DOWN won with no stake: cancelled, refunds
        (5, &[], ROUND_CANCELLED, UP),                          // no bets at all
    ];
    for (delta, bets, status, winner) in cases {
        let t = w.next_open();
        let key = w.open(t, SOL_PRICE);
        for &(side, amount) in bets {
            ok(w.bet(key, side, amount));
        }
        let c = round(&w.env, key).close_ts;
        ok(w.settle_at(key, c + 3, SOL_PRICE + delta, c + 1));
        let r = round(&w.env, key);
        assert_eq!((r.status, r.winner), (status, winner), "delta {delta}");
        if status == ROUND_CANCELLED {
            assert_eq!(r.winning_stake, 0);
        }
        w.env.set_time(c + 10);
    }
}

#[test]
fn btc_uses_its_own_wider_window() {
    let mut w = world();
    ok(set_feed(&mut w.env, "BTC", feed_params(BTC_PRICE_ACCOUNT, btc_feed(), DUR, 150)));
    let btc = 5_993_329_000_000i64;
    let t = w.next_open();
    w.env.set_time(t);
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px { conf: 1_000_000_000, ..Px::at(btc, t - 30) });
    let k = w.keeper.insecure_clone();
    ok(open_round(&mut w.env, &k, "BTC", t, BTC_PRICE_ACCOUNT));
    let key = round_pda("BTC", t);
    w.rounds.push(key);
    let r = round(&w.env, key);
    assert_eq!((r.close_window, r.feed_id, r.price_account), (150, btc_feed(), BTC_PRICE_ACCOUNT));
    ok(w.bet(key, DOWN, USDC));
    // 89 s after the close (BTC's worst measured gap) is inside its window, where SOL's 60 s would have stranded it.
    let c = r.close_ts;
    w.env.set_time(c + 151);
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px { conf: 1_000_000_000, ..Px::at(btc - 1, c + 89) });
    assert_code(settle(&mut w.env, &k, key, BTC_PRICE_ACCOUNT), code(VenueError::TurboWindowClosed));
    w.env.set_time(c + 150);
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px { conf: 1_000_000_000, ..Px::at(btc - 1, c + 151) });
    assert_code(settle(&mut w.env, &k, key, BTC_PRICE_ACCOUNT), code(VenueError::TurboPriceTooLate));
    write_price(&mut w.env, BTC_PRICE_ACCOUNT, "btc-usd", Px { conf: 1_000_000_000, ..Px::at(btc - 1, c + 89) });
    ok(settle(&mut w.env, &k, key, BTC_PRICE_ACCOUNT));
    let r = round(&w.env, key);
    assert_eq!((r.status, r.winner), (ROUND_RESOLVED, DOWN));
    w.solvent();
}

// ------------------------------------------------------------------ cancel, claim, close

#[test]
fn cancel_rules() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    ok(w.bet(key, UP, 2 * USDC));
    ok(w.bet(key, DOWN, 3 * USDC));
    let r = round(&w.env, key);
    let end = r.close_ts + WIN;
    let anyone = Keypair::new();
    w.env.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    // Anyone, only once the close window has passed with no settle.
    w.env.set_time(r.close_ts + 1);
    assert_code(cancel(&mut w.env, &anyone, key), code(VenueError::TurboWindowOpen));
    w.env.set_time(end);
    assert_code(cancel(&mut w.env, &anyone, key), code(VenueError::TurboWindowOpen));
    w.env.set_time(end + 1);
    let s = ok(cancel(&mut w.env, &anyone, key));
    let ev = decode_events::<RoundCancelled>(&s.meta.logs);
    assert!(!ev[0].by_admin);
    let r = round(&w.env, key);
    assert_eq!((r.status, r.winner, r.payout_pool, r.winning_stake), (ROUND_CANCELLED, 0, r.pool_up + r.pool_down, 0));
    // Not twice, and no settle after it.
    assert_code(cancel(&mut w.env, &anyone, key), code(VenueError::TurboRoundNotActive));
    assert_code(w.settle_at(key, end, SOL_PRICE + 1, r.close_ts + 1), code(VenueError::TurboRoundNotActive));
    // Every stake refunds, fee kept (as NEAR and the SDK: CANCELLED → stake).
    let b0 = w.env.balance(&w.auth_usdc);
    ok(w.claim(key, UP, r.pool_up));
    ok(w.claim(key, DOWN, r.pool_down));
    assert_eq!(w.env.balance(&w.auth_usdc) - b0, r.pool_up + r.pool_down);

    // The admin's emergency cancel works at any time before a settle, even while bets are open; then bets stop.
    let t2 = aligned(w.env.now(), DUR) + DUR;
    let k2 = w.open(t2, SOL_PRICE);
    ok(w.bet(k2, UP, USDC));
    let admin = w.env.admin.insecure_clone();
    let s = ok(cancel(&mut w.env, &admin, k2));
    assert!(decode_events::<RoundCancelled>(&s.meta.logs)[0].by_admin);
    assert_code(w.bet(k2, UP, USDC), code(VenueError::TurboRoundNotActive));
    // A settled round can never be cancelled, by anyone.
    let t3 = aligned(w.env.now(), DUR) + DUR;
    let k3 = w.open(t3, SOL_PRICE);
    ok(w.bet(k3, UP, USDC));
    let c3 = round(&w.env, k3).close_ts;
    ok(w.settle_at(k3, c3 + 1, SOL_PRICE + 1, c3 + 1));
    assert_code(cancel(&mut w.env, &admin, k3), code(VenueError::TurboRoundNotActive));
    w.solvent();
}

#[test]
fn claims_win_lose_refund_and_never_twice() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    ok(w.bet(key, UP, 6 * USDC));
    ok(w.bet(key, DOWN, 4 * USDC));
    // Not settled yet.
    assert_code(w.claim(key, UP, USDC), code(VenueError::TurboNotSettled));
    let c = round(&w.env, key).close_ts;
    ok(w.settle_at(key, c + 2, SOL_PRICE + 10, c + 1));
    let r = round(&w.env, key);
    assert_eq!(r.winner, UP);
    // A loser gets nothing.
    assert_code(w.claim(key, DOWN, r.pool_down), code(VenueError::TurboNotWinner));
    // A win pays stake × pool / winning stake, floored (the vault keeps the dust).
    let b0 = w.env.balance(&w.auth_usdc);
    let s = ok(w.claim(key, UP, 1_000_000));
    let want = 1_000_000u128 * r.payout_pool as u128 / r.winning_stake as u128;
    assert_eq!(result_of(&s), (want as u64, want as u64));
    assert_eq!((w.env.balance(&w.auth_usdc) - b0) as u128, want);
    let ev = decode_events::<TurboClaimed>(&s.meta.logs);
    assert_eq!((ev[0].side, ev[0].stake, ev[0].payout, ev[0].status), (UP, 1_000_000, want as u64, ROUND_RESOLVED));
    println!("TURBO_CLAIM via execute: {} CU", venue_cu(&s));
    // The rest of the winning stake, then nothing more: a side never claims more than it staked.
    let rest = r.pool_up - 1_000_000;
    ok(w.claim(key, UP, rest));
    assert_code(w.claim(key, UP, 1), code(VenueError::TurboOverclaim));
    let r = round(&w.env, key);
    assert_eq!(r.claimed_up, r.pool_up);
    assert!(r.paid_out <= r.payout_pool && r.payout_pool - r.paid_out <= 1, "only the floor's dust stays");
    // A zero claim and a bad payout account are refused.
    assert_code(w.claim(key, UP, 0), code(VenueError::BelowMinTrade));
    let t2 = w.next_open();
    let k2 = w.open(t2, SOL_PRICE);
    ok(w.bet(k2, UP, USDC));
    let c2 = round(&w.env, k2).close_ts;
    ok(w.settle_at(k2, c2 + 1, SOL_PRICE + 1, c2 + 1));
    let someone_else = Pubkey::new_unique();
    let usdc = w.env.usdc;
    w.env.token_account_of(someone_else, &usdc, &Pubkey::new_unique(), 0);
    let auth = w.auth.insecure_clone();
    let relayer = w.env.relayer.insecure_clone();
    let ix = w.env.execute_ix(&auth.pubkey(), &relayer.pubkey(), someone_else, k2, call(ACTION_TURBO_CLAIM, 995_000, UP));
    assert_code(w.env.send(&[ix], &[&auth, &relayer]), code(VenueError::BadTokenAccount));
    assert_eq!(round(&w.env, k2).claimed_up, 0);
    ok(w.claim(k2, UP, 995_000));
    w.solvent();
}

#[test]
fn close_returns_rent_and_sweeps_to_treasury() {
    let mut w = world();
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    ok(w.bet(key, UP, 5 * USDC));
    ok(w.bet(key, DOWN, 3 * USDC));
    let k = w.keeper.insecure_clone();
    // Not while active.
    assert_code(w.close(key), code(VenueError::TurboNotSettled));
    let c = round(&w.env, key).close_ts;
    ok(w.settle_at(key, c + 1, SOL_PRICE + 1, c + 1));
    // Winners still owed: refused until they claim (or the timeout).
    assert_code(w.close(key), code(VenueError::TurboClaimsOutstanding));
    let r = round(&w.env, key);
    ok(w.claim(key, UP, r.pool_up - 10));
    assert_code(w.close(key), code(VenueError::TurboClaimsOutstanding));
    // Wrong opener or wrong destination.
    let other = Pubkey::new_unique();
    assert_code(close(&mut w.env, &k, key, other), code(VenueError::TurboRoundMismatch));
    let elsewhere = Pubkey::new_unique();
    let usdc = w.env.usdc;
    w.env.token_account_of(elsewhere, &usdc, &k.pubkey(), 0);
    assert_code(w.env.send(&[close_ix(key, k.pubkey(), elsewhere)], &[&k]), code(VenueError::BadTokenAccount));
    // The last winner claims; the close sweeps the fee pot and the dust to Treasury and refunds the rent.
    ok(w.claim(key, UP, 10));
    let r = round(&w.env, key);
    let swept = held(&r);
    assert_eq!(swept, r.fee_pot + (r.payout_pool - r.paid_out));
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let vault0 = w.env.vault();
    let rent = w.env.lamports(&key);
    let lamports0 = w.env.lamports(&k.pubkey());
    let s = ok(w.close(key));
    assert!(!w.env.exists(&key), "the round account is closed");
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, swept);
    assert_eq!(vault0 - w.env.vault(), swept);
    assert_eq!(w.env.lamports(&k.pubkey()) + 5_000, lamports0 + rent, "rent back to the opener (less the fee)");
    let ev = decode_events::<RoundClosed>(&s.meta.logs);
    assert_eq!((ev[0].swept, ev[0].fee_pot, ev[0].unclaimed, ev[0].rent_to), (swept, r.fee_pot, 0, k.pubkey()));
    println!("close_round: {} CU, {} B", venue_cu(&s), s.size);
    // The closed id can never be opened again (its open time is long past), so its losing notes stay worthless.
    let now = w.env.now();
    sol_now(&mut w.env, now, SOL_PRICE, 1);
    assert_code(open_round(&mut w.env, &k, SYM, t, SOL_PRICE_ACCOUNT), code(VenueError::TurboBadOpenTime));

    // An empty round closes right after its settle (no stake is owed).
    let t2 = w.next_open();
    let k2 = w.open(t2, SOL_PRICE);
    let c2 = round(&w.env, k2).close_ts;
    ok(w.settle_at(k2, c2 + 1, SOL_PRICE, c2 + 1));
    assert_eq!(round(&w.env, k2).status, ROUND_CANCELLED);
    ok(w.close(k2));

    // Unclaimed stakes block the close until CLAIM_TIMEOUT after the settle; then they go to Treasury too.
    let t3 = w.next_open();
    let k3 = w.open(t3, SOL_PRICE);
    ok(w.bet(k3, UP, 2 * USDC));
    ok(w.bet(k3, DOWN, USDC));
    let c3 = round(&w.env, k3).close_ts;
    ok(w.settle_at(k3, c3 + 1, SOL_PRICE - 1, c3 + 1));
    let r3 = round(&w.env, k3);
    w.env.set_time(r3.settled_at + turbo::CLAIM_TIMEOUT - 1);
    assert_code(w.close(k3), code(VenueError::TurboClaimsOutstanding));
    w.env.set_time(r3.settled_at + turbo::CLAIM_TIMEOUT);
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let s = ok(w.close(k3));
    let ev = decode_events::<RoundClosed>(&s.meta.logs);
    assert_eq!((ev[0].unclaimed, ev[0].swept), (r3.pool_down, held(&r3)));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, held(&r3));
    w.solvent();
}

// ------------------------------------------------------------------ the SDK's numbers (turbo.json)

fn vectors() -> serde_json::Value {
    let p = repo_root().join("packages/sdk/test/vectors/turbo.json");
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

fn n(v: &serde_json::Value) -> u64 {
    v.as_str().expect("a decimal string").parse().unwrap()
}

fn i(v: &serde_json::Value) -> i64 {
    v.as_str().expect("a decimal string").parse().unwrap()
}

#[test]
fn sdk_vectors_host_functions() {
    let doc = vectors();
    // The program's own functions (compiled for the host) against the SDK's numbers.
    for v in doc["roundIds"].as_array().unwrap() {
        let id = turbo::round_id(v["symbol"].as_str().unwrap().as_bytes(), i(&v["openTs"]));
        assert_eq!(hex::encode(id), v["roundId"].as_str().unwrap());
        assert_eq!(turbo::asset_id(&id), n(&v["assetId"]));
    }
    for v in doc["fees"].as_array().unwrap() {
        if v.get("error").is_some() {
            assert!(n(&v["amountIn"]) < turbo::MIN_TRADE);
            continue;
        }
        assert_eq!(turbo::bet_fee(n(&v["amountIn"])), n(&v["fee"]));
        assert_eq!(n(&v["amountIn"]) - turbo::bet_fee(n(&v["amountIn"])), n(&v["stake"]));
    }
    for v in doc["bettingDeadlines"].as_array().unwrap() {
        assert_eq!(turbo::betting_deadline(i(&v["openTs"]), i(&v["closeTs"])), Some(i(&v["bettingDeadline"])));
    }
    for v in doc["payouts"].as_array().unwrap() {
        assert_eq!(turbo::payout(n(&v["stake"]), n(&v["payoutPool"]), n(&v["winningStake"])), Some(n(&v["payout"])));
    }
    assert_eq!(turbo::PYTH_RECEIVER.to_string(), veiled_pyth::RECEIVER_PROGRAM_ID);
}

#[test]
fn sdk_vectors_fees_and_claims_on_chain() {
    let mut w = world();
    let doc = vectors();
    // Fees: each bet's stake and fee, exactly as turboFee / turboStake.
    let t = w.next_open();
    let key = w.open(t, SOL_PRICE);
    for v in doc["fees"].as_array().unwrap() {
        let amount = n(&v["amountIn"]);
        let before = round(&w.env, key);
        if v.get("error").is_some() {
            assert_code(w.bet(key, UP, amount), code(VenueError::BelowMinTrade));
            continue;
        }
        let s = ok(w.bet(key, UP, amount));
        let after = round(&w.env, key);
        assert_eq!(result_of(&s).0, n(&v["stake"]), "stake of {amount}");
        assert_eq!(after.pool_up - before.pool_up, n(&v["stake"]));
        assert_eq!(after.fee_pot - before.fee_pot, n(&v["fee"]));
    }
    // Claims with the SDK's tiny pools: a real round, its books set to the vector's state (and the vault funded to
    // match), then claimed through the program.
    for v in doc["claims"].as_array().unwrap() {
        w.env.set_time(w.env.now() + DUR);
        let t = w.next_open();
        let key = w.open(t, SOL_PRICE);
        let mut r = round(&w.env, key);
        let (up, down) = (n(&v["totalUp"]), n(&v["totalDown"]));
        let status = v["status"].as_u64().unwrap() as u8;
        let winner = v["winningOutcome"].as_u64().unwrap() as u8;
        r.status = status;
        r.winner = if status == ROUND_RESOLVED { winner } else { 0 };
        r.pool_up = up;
        r.pool_down = down;
        r.payout_pool = n(&v["payoutPool"]);
        r.winning_stake = if status == ROUND_RESOLVED { if winner == UP { up } else { down } } else { 0 };
        r.settled_at = w.env.now();
        write_round(&mut w.env, key, &r);
        let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), up + down);
        let a = w.auth.insecure_clone();
        ok(w.env.send(&[fund], &[&a]));
        w.solvent();
        let side = v["side"].as_u64().unwrap() as u8;
        let stake = n(&v["stake"]);
        match v.get("error").and_then(|e| e.as_str()) {
            Some("NotWinner") => assert_code(w.claim(key, side, stake), code(VenueError::TurboNotWinner)),
            Some("BadStatus") => assert_code(w.claim(key, side, stake), code(VenueError::TurboNotSettled)),
            Some(other) => panic!("unknown vector error {other}"),
            None => {
                let s = ok(w.claim(key, side, stake));
                assert_eq!(result_of(&s).0, n(&v["payout"]), "claim {v}");
            }
        }
    }
    w.solvent();
}

#[test]
fn sdk_vectors_whole_rounds_on_chain() {
    let mut w = world();
    let doc = vectors();
    for case in doc["rounds"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let baseline = i(&case["baseline"]);
        let t = w.next_open();
        let key = w.open(t, baseline);
        for b in case["bets"].as_array().unwrap() {
            let s = ok(w.bet(key, b["side"].as_u64().unwrap() as u8, n(&b["amountIn"])));
            assert_eq!(result_of(&s).0, n(&b["stake"]), "{name}");
        }
        let r = round(&w.env, key);
        assert_eq!((r.pool_up, r.pool_down, r.fee_pot), (n(&case["poolUp"]), n(&case["poolDown"]), n(&case["feePot"])), "{name}");
        ok(w.settle_at(key, r.close_ts + 4, i(&case["close"]), r.close_ts + 2));
        let r = round(&w.env, key);
        let want = (case["status"].as_u64().unwrap() as u8, case["winner"].as_u64().unwrap() as u8);
        assert_eq!((r.status, r.winner), want, "{name}");
        assert_eq!((r.payout_pool, r.winning_stake), (n(&case["payoutPool"]), n(&case["winningStake"])), "{name}");
        for c in case["claims"].as_array().unwrap() {
            let side = c["side"].as_u64().unwrap() as u8;
            let stake = n(&c["stake"]);
            if c.get("error").is_some() {
                assert_code(w.claim(key, side, stake), code(VenueError::TurboNotWinner));
                continue;
            }
            let b0 = w.env.balance(&w.auth_usdc);
            let s = ok(w.claim(key, side, stake));
            assert_eq!(result_of(&s), (n(&c["payout"]), n(&c["payout"])), "{name}");
            assert_eq!(w.env.balance(&w.auth_usdc) - b0, n(&c["payout"]), "{name}");
        }
        let treasury0 = w.env.balance(&TREASURY_ADDRESS);
        ok(w.close(key));
        assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, n(&case["sweptAtClose"]), "{name}");
        w.env.set_time(r.close_ts + 10);
    }
    w.solvent();
    assert_eq!(w.env.vault(), 0, "every round closed: the vault holds nothing");
}

// ------------------------------------------------------------------ solvency with markets, and layout

#[test]
fn solvency_with_markets_and_rounds_together() {
    let mut w = world();
    // A market and two rounds share the vault.
    let hash = {
        let mut h = [0u8; 32];
        h.copy_from_slice(&Sha256::digest(b"turbo-solvency-market"));
        h
    };
    let id = venue_id(&hash);
    let mut extra = vec![2u8];
    let close_ts = w.env.now() + 7_200;
    extra.extend_from_slice(&close_ts.to_le_bytes());
    extra.extend_from_slice(&(close_ts + 3_600).to_le_bytes());
    extra.extend_from_slice(&hash);
    let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), 100 * USDC);
    ok(w.exec(venue_market_pda(id), VenueCall { action: ACTION_MKT_CREATE, amount_in: 100 * USDC, side: 2, min_output: 0, extra }, vec![fund]));
    w.markets.push(id);
    w.solvent();
    let fund = fund_ix(w.auth_usdc, w.auth.pubkey(), 5 * USDC);
    ok(w.exec(venue_market_pda(id), VenueCall { action: ACTION_MKT_BUY, amount_in: 5 * USDC, side: 1, min_output: 0, extra: vec![] }, vec![fund]));
    w.solvent();
    let t = w.next_open();
    let r1 = w.open(t, SOL_PRICE);
    ok(set_feed(&mut w.env, "SOL1M", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 60, 60)));
    let k = w.keeper.insecure_clone();
    ok(open_round(&mut w.env, &k, "SOL1M", t, SOL_PRICE_ACCOUNT));
    let r2 = round_pda("SOL1M", t);
    w.rounds.push(r2);
    for (key, side, amount) in [(r1, UP, 7 * USDC), (r2, DOWN, 3 * USDC), (r1, DOWN, 2 * USDC), (r2, UP, 1_234_567)] {
        ok(w.bet(key, side, amount));
    }
    let c2 = round(&w.env, r2).close_ts;
    ok(w.settle_at(r2, c2 + 1, SOL_PRICE + 1, c2));
    let p2 = round(&w.env, r2);
    ok(w.claim(r2, UP, p2.pool_up));
    ok(w.close(r2));
    let c1 = round(&w.env, r1).close_ts;
    w.env.set_time(c1 + WIN + 1);
    let anyone = Keypair::new();
    w.env.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    ok(cancel(&mut w.env, &anyone, r1));
    w.solvent();
    let p1 = round(&w.env, r1);
    ok(w.claim(r1, UP, p1.pool_up));
    ok(w.claim(r1, DOWN, p1.pool_down));
    ok(w.close(r1));
    w.solvent();
    // Only the market's books remain.
    let m = w.env.venue_market(id);
    assert_eq!(w.env.vault(), m.market_credits + m.protocol_fees);
}

#[test]
fn layout_is_fixed() {
    // Turbo adds no field to the shared accounts.
    assert_eq!(8 + VenueConfig::INIT_SPACE, 526);
    assert_eq!(8 + VenueMarket::INIT_SPACE, 472);
    // The round's `asset_id` is its first field, at the offset of `Market.id`.
    let r = TurboRound {
        asset_id: 0x0102_0304_0506_0708,
        round_id: [9; 32],
        bump: 0,
        status: 0,
        winner: 0,
        symbol_len: 0,
        symbol: [0; 16],
        opener: Pubkey::default(),
        price_account: Pubkey::default(),
        feed_id: [0; 32],
        close_window: 0,
        baseline_price: 0,
        baseline_conf: 0,
        baseline_expo: 0,
        baseline_publish_time: 0,
        open_ts: 0,
        close_ts: 0,
        betting_deadline: 0,
        pool_up: 0,
        pool_down: 0,
        fee_pot: 0,
        bets_up: 0,
        bets_down: 0,
        close_price: 0,
        close_conf: 0,
        close_publish_time: 0,
        payout_pool: 0,
        winning_stake: 0,
        claimed_up: 0,
        claimed_down: 0,
        paid_out: 0,
        settled_at: 0,
        reserved: [0; 16],
    };
    let mut data = Vec::new();
    r.try_serialize(&mut data).unwrap();
    assert_eq!(&data[8..16], &0x0102_0304_0506_0708u64.to_le_bytes());
    assert_eq!(data.len(), 8 + TurboRound::INIT_SPACE);
    println!("TurboRound {} B, TurboFeed {} B", 8 + TurboRound::INIT_SPACE, 8 + TurboFeed::INIT_SPACE);
}
