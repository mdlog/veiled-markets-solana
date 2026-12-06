//! Shared helpers of the turbo tests (`turbo_round.rs`, `turbo_transact.rs`, `turbo_chainlink.rs`): the Pyth
//! `PriceUpdateV2` writer (the captured devnet bytes from `crates/veiled-pyth/fixtures/`, patched per test), the
//! Chainlink `Transmissions` writer (likewise from `crates/veiled-chainlink/fixtures/`), the turbo instructions, and
//! the venue's solvency rule with rounds: `vault = Σ market books + Σ round.held()`.
#![allow(dead_code)]

pub use anchor_lang::AccountSerialize;
use base64::Engine as _;
pub use veiled_tests::*;
pub use venue::turbo::{self, TurboFeed, TurboRound};
pub use venue::TurboFeedParams;

pub const RECEIVER: Pubkey = venue::turbo::PYTH_RECEIVER;
/// The sponsored devnet `PriceUpdateV2` accounts (research §1).
pub const SOL_PRICE_ACCOUNT: Pubkey = Pubkey::from_str_const("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
pub const BTC_PRICE_ACCOUNT: Pubkey = Pubkey::from_str_const("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo");
pub const ETH_PRICE_ACCOUNT: Pubkey = Pubkey::from_str_const("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC");
pub const SOL_FEED_HEX: &str = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
pub const BTC_FEED_HEX: &str = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
pub const ETH_FEED_HEX: &str = "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace";
/// The captured SOL/USD price ($72.20845769, expo −8) and its confidence.
pub const SOL_PRICE: i64 = 7_220_845_769;
pub const SOL_CONF: u64 = 4_538_331;
pub const EXPO: i32 = -8;

pub fn sol_feed() -> [u8; 32] {
    h32(SOL_FEED_HEX)
}

pub fn btc_feed() -> [u8; 32] {
    h32(BTC_FEED_HEX)
}

/// One price as a test wants it in the account.
#[derive(Clone, Copy, Debug)]
pub struct Px {
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
    /// Full (true) or Partial verification.
    pub full: bool,
}

impl Px {
    pub fn at(price: i64, publish_time: i64) -> Px {
        Px { price, conf: SOL_CONF, expo: EXPO, publish_time, full: true }
    }
}

/// The raw captured account (`sol-usd`, `btc-usd`, `eth-usd`): 134 bytes, Full, owned by the receiver.
pub fn fixture_bytes(stem: &str) -> Vec<u8> {
    let p = repo_root().join(format!("solana/crates/veiled-pyth/fixtures/{stem}.base64"));
    let b64 = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
    let raw = base64::engine::general_purpose::STANDARD.decode(b64.trim()).unwrap();
    assert_eq!(raw.len(), 134, "{stem}: a PriceUpdateV2 account is 134 bytes");
    assert_eq!(raw[40], 1, "{stem}: captured as Full");
    let meta: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(repo_root().join(format!("solana/crates/veiled-pyth/fixtures/{stem}.json"))).unwrap(),
    )
    .unwrap();
    assert_eq!(meta["owner"].as_str().unwrap(), veiled_pyth::RECEIVER_PROGRAM_ID);
    raw
}

/// The captured bytes of `stem` with the price message patched (feed id kept), re-encoded as Full or Partial. The
/// result is checked by parsing it back with `veiled-pyth`.
pub fn patched(stem: &str, px: Px) -> Vec<u8> {
    let raw = fixture_bytes(stem);
    // Full layout: discriminator 0..8, write_authority 8..40, tag 40, message 41..125, posted_slot 125..133, pad.
    let mut msg = raw[41..133].to_vec();
    msg[32..40].copy_from_slice(&px.price.to_le_bytes());
    msg[40..48].copy_from_slice(&px.conf.to_le_bytes());
    msg[48..52].copy_from_slice(&px.expo.to_le_bytes());
    msg[52..60].copy_from_slice(&px.publish_time.to_le_bytes());
    msg[60..68].copy_from_slice(&(px.publish_time - 32).to_le_bytes());
    let mut out = raw[..40].to_vec();
    if px.full {
        out.push(1);
        out.extend_from_slice(&msg);
        out.push(0);
    } else {
        out.push(0);
        out.push(13); // guardian signatures
        out.extend_from_slice(&msg);
    }
    assert_eq!(out.len(), 134);
    let back = veiled_pyth::parse(&out).expect("patched update parses");
    assert_eq!(back.price_message.price, px.price);
    assert_eq!(back.price_message.publish_time, px.publish_time);
    assert_eq!(back.is_full(), px.full);
    out
}

/// Writes the patched fixture `stem` at `key`, owned by the Pyth receiver.
pub fn write_price(env: &mut Env, key: Pubkey, stem: &str, px: Px) {
    let data = patched(stem, px);
    env.put(key, data, RECEIVER);
}

/// The SOL/USD account at `px`.
pub fn sol_price(env: &mut Env, px: Px) {
    write_price(env, SOL_PRICE_ACCOUNT, "sol-usd", px);
}

// ------------------------------------------------------------------ Chainlink Data Feeds

pub const CHAINLINK_STORE: Pubkey = venue::turbo::CHAINLINK_STORE;
/// The devnet Chainlink `Transmissions` feed accounts (`docs/solana/research/chainlink-devnet.md`).
pub const CL_SOL_ACCOUNT: Pubkey = Pubkey::from_str_const("99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR");
pub const CL_BTC_ACCOUNT: Pubkey = Pubkey::from_str_const("6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe");
pub const CL_ETH_ACCOUNT: Pubkey = Pubkey::from_str_const("669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P");
pub const CL_LINK_ACCOUNT: Pubkey = Pubkey::from_str_const("HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv");
/// Where the single live entry of a captured account starts (header 200 B; live_length 1, live_cursor 0).
pub const CL_LIVE0: usize = veiled_chainlink::HEADER_LEN;

/// A Chainlink feed's `feed_id`: the feed account's own address.
pub fn cl_feed_id(account: Pubkey) -> [u8; 32] {
    account.to_bytes()
}

/// The fixture metadata of a captured Chainlink account (`sol-usd`, `btc-usd`, `eth-usd`, `link-usd`).
pub fn cl_meta(stem: &str) -> serde_json::Value {
    let p = repo_root().join(format!("solana/crates/veiled-chainlink/fixtures/{stem}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

/// The raw captured account: 248 bytes (one live entry), owned by the store, latest round as in its JSON.
pub fn cl_fixture_bytes(stem: &str) -> Vec<u8> {
    let p = repo_root().join(format!("solana/crates/veiled-chainlink/fixtures/{stem}.base64"));
    let b64 = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
    let raw = base64::engine::general_purpose::STANDARD.decode(b64.trim()).unwrap();
    assert_eq!(raw.len(), 248, "{stem}: the devnet Transmissions accounts are 248 bytes");
    let meta = cl_meta(stem);
    assert_eq!(meta["owner"].as_str().unwrap(), veiled_chainlink::STORE_PROGRAM_ID);
    let f = veiled_chainlink::parse(&raw).expect("fixture parses");
    assert_eq!((f.live_length, f.live_cursor), (1, 0), "{stem}: one live entry, at index 0");
    assert_eq!(f.latest.answer.to_string(), meta["latest"]["answer"].as_str().unwrap());
    raw
}

/// The captured bytes of `stem` with its latest round's answer and timestamp replaced (slot, header, description and
/// decimals kept). Checked by parsing it back with `veiled-chainlink`.
pub fn cl_patched(stem: &str, answer: i128, timestamp: u32) -> Vec<u8> {
    let mut raw = cl_fixture_bytes(stem);
    raw[CL_LIVE0 + 8..CL_LIVE0 + 12].copy_from_slice(&timestamp.to_le_bytes());
    raw[CL_LIVE0 + 16..CL_LIVE0 + 32].copy_from_slice(&answer.to_le_bytes());
    let back = veiled_chainlink::parse(&raw).expect("patched feed parses");
    assert_eq!((back.latest.answer, back.latest.timestamp), (answer, timestamp));
    raw
}

/// Writes the patched Chainlink fixture `stem` at `key`, owned by the Chainlink store.
pub fn write_chainlink(env: &mut Env, key: Pubkey, stem: &str, answer: i128, timestamp: u32) {
    let data = cl_patched(stem, answer, timestamp);
    env.put(key, data, CHAINLINK_STORE);
}

/// The Chainlink SOL/USD account holding `answer` (8 decimals) stamped `timestamp`.
pub fn cl_sol_price(env: &mut Env, answer: i64, timestamp: i64) {
    write_chainlink(env, CL_SOL_ACCOUNT, "sol-usd", answer as i128, u32::try_from(timestamp).unwrap());
}

// ------------------------------------------------------------------ feeds and rounds

pub fn feed_pda(symbol: &str) -> Pubkey {
    pda(&[turbo::FEED_SEED, symbol.as_bytes()], &VENUE)
}

pub fn round_id(symbol: &str, open_ts: i64) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(symbol.as_bytes());
    h.update(open_ts.to_le_bytes());
    h.finalize().into()
}

pub fn round_pda(symbol: &str, open_ts: i64) -> Pubkey {
    pda(&[turbo::ROUND_SEED, &round_id(symbol, open_ts)], &VENUE)
}

/// The SDK's `assetIdFromHash`: low 63 bits of the big-endian id.
pub fn asset_of(id: &[u8; 32]) -> u64 {
    u64::from_be_bytes(id[24..32].try_into().unwrap()) & ((1u64 << 63) - 1)
}

/// The latest multiple of `duration` at or before `now`.
pub fn aligned(now: i64, duration: i64) -> i64 {
    now - now.rem_euclid(duration)
}

pub fn feed_params(price_account: Pubkey, feed_id: [u8; 32], duration: i64, close_window: i64) -> TurboFeedParams {
    TurboFeedParams { price_account, feed_id, duration, close_window, enabled: true }
}

pub fn set_feed_ix(admin: &Pubkey, symbol: &str, params: TurboFeedParams) -> Instruction {
    Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SetTurboFeed {
            admin: *admin,
            config: VENUE_CONFIG,
            feed: feed_pda(symbol),
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::SetTurboFeed { symbol: symbol.to_string(), params }.data(),
    }
}

/// `set_turbo_feed` signed by the admin.
pub fn set_feed(env: &mut Env, symbol: &str, params: TurboFeedParams) -> Res {
    let admin = env.admin.insecure_clone();
    env.send(&[set_feed_ix(&admin.pubkey(), symbol, params)], &[&admin])
}

pub fn feed(env: &Env, symbol: &str) -> TurboFeed {
    let a = env.svm.get_account(&feed_pda(symbol)).expect("feed");
    TurboFeed::try_deserialize(&mut a.data.as_slice()).unwrap()
}

pub fn open_ix(opener: &Pubkey, symbol: &str, open_ts: i64, price_update: Pubkey) -> Instruction {
    open_ix_at(opener, symbol, open_ts, price_update, round_pda(symbol, open_ts))
}

pub fn open_ix_at(opener: &Pubkey, symbol: &str, open_ts: i64, price_update: Pubkey, round: Pubkey) -> Instruction {
    Instruction {
        program_id: VENUE,
        accounts: venue::accounts::OpenRound {
            opener: *opener,
            config: VENUE_CONFIG,
            feed: feed_pda(symbol),
            price_update,
            round,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: venue::instruction::OpenRound { symbol: symbol.to_string(), open_ts }.data(),
    }
}

pub fn open_round(env: &mut Env, opener: &Keypair, symbol: &str, open_ts: i64, price_update: Pubkey) -> Res {
    let k = opener.insecure_clone();
    env.send(&[open_ix(&k.pubkey(), symbol, open_ts, price_update)], &[&k])
}

pub fn settle_ix(round: Pubkey, price_update: Pubkey) -> Instruction {
    Instruction {
        program_id: VENUE,
        accounts: venue::accounts::SettleRound { round, price_update }.to_account_metas(None),
        data: venue::instruction::SettleRound {}.data(),
    }
}

/// `settle_round`, sent (and paid) by `payer`, who signs nothing else.
pub fn settle(env: &mut Env, payer: &Keypair, round: Pubkey, price_update: Pubkey) -> Res {
    let k = payer.insecure_clone();
    env.send(&[settle_ix(round, price_update)], &[&k])
}

pub fn cancel_ix(signer: &Pubkey, round: Pubkey) -> Instruction {
    Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CancelRound { signer: *signer, config: VENUE_CONFIG, round }.to_account_metas(None),
        data: venue::instruction::CancelRound {}.data(),
    }
}

pub fn cancel(env: &mut Env, signer: &Keypair, round: Pubkey) -> Res {
    let k = signer.insecure_clone();
    env.send(&[cancel_ix(&k.pubkey(), round)], &[&k])
}

pub fn close_ix(round: Pubkey, opener: Pubkey, treasury: Pubkey) -> Instruction {
    Instruction {
        program_id: VENUE,
        accounts: venue::accounts::CloseRound {
            round,
            opener,
            config: VENUE_CONFIG,
            vault: VENUE_VAULT,
            treasury,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
        data: venue::instruction::CloseRound {}.data(),
    }
}

/// `close_round` sent by `payer` (anyone) for a round whose opener is `opener`.
pub fn close(env: &mut Env, payer: &Keypair, round: Pubkey, opener: Pubkey) -> Res {
    let k = payer.insecure_clone();
    env.send(&[close_ix(round, opener, TREASURY_ADDRESS)], &[&k])
}

pub fn round(env: &Env, key: Pubkey) -> TurboRound {
    let a = env.svm.get_account(&key).unwrap_or_else(|| panic!("round {key} does not exist"));
    TurboRound::try_deserialize(&mut a.data.as_slice()).unwrap()
}

/// What a round holds in the vault: stakes plus fees, less what claims paid.
pub fn held(r: &TurboRound) -> u64 {
    r.pool_up + r.pool_down + r.fee_pot - r.paid_out
}

/// The solvency rule with rounds: `vault = Σ market (credits + protocol fees) + Σ open round holdings` (closed rounds
/// hold nothing). Also checks each round's own books: claims never exceed stakes, payouts never exceed the pool.
pub fn check_solvent(env: &Env, markets: &[u64], rounds: &[Pubkey]) {
    let mut sum = 0u128;
    for &id in markets {
        let m = env.venue_market(id);
        sum += m.market_credits as u128 + m.protocol_fees as u128;
    }
    for key in rounds {
        if !env.exists(key) {
            continue;
        }
        let r = round(env, *key);
        assert!(r.claimed_up <= r.pool_up && r.claimed_down <= r.pool_down, "round {key}: claims exceed stakes");
        assert!(r.paid_out <= r.pool_up + r.pool_down, "round {key}: payouts exceed the pool");
        sum += held(&r) as u128;
    }
    assert_eq!(sum, env.vault() as u128, "Σ market books + Σ round holdings != vault");
}

/// Every unspent kind-4 note is backed: on an active round by its side's pool; on a resolved round a winner's notes
/// by the winners' unclaimed stake; on a cancelled round by its side's unclaimed stake.
pub fn check_turbo_notes(env: &Env, rounds: &[Pubkey]) {
    for key in rounds {
        if !env.exists(key) {
            continue;
        }
        let r = round(env, *key);
        for side in [turbo::UP, turbo::DOWN] {
            let notes: u64 = env
                .notes
                .iter()
                .filter(|n| !n.spent && n.kind == KIND_TURBO && n.asset == r.asset_id && n.sub == side as u64)
                .map(|n| n.amount)
                .sum();
            let (pool, claimed) = if side == turbo::UP { (r.pool_up, r.claimed_up) } else { (r.pool_down, r.claimed_down) };
            assert!(notes <= pool - claimed, "round {key} side {side}: notes {notes} > unclaimed stake {}", pool - claimed);
        }
    }
}

/// A `TurboRound` as stored, for tests that write a round's state directly (the SDK vectors with tiny pools).
pub fn write_round(env: &mut Env, key: Pubkey, r: &TurboRound) {
    let mut data = Vec::new();
    r.try_serialize(&mut data).unwrap();
    data.resize(8 + <TurboRound as anchor_lang::Space>::INIT_SPACE, 0);
    env.put(key, data, VENUE);
}

/// Sets the clock and refreshes the SOL price at `price`, published `age` seconds ago.
pub fn sol_now(env: &mut Env, now: i64, price: i64, age: i64) {
    env.set_time(now);
    sol_price(env, Px::at(price, now - age));
}

/// Compute units of the top-level venue invocations of a transaction (`Sent::cu` counts `veiled`'s only).
pub fn venue_cu(s: &Sent) -> u64 {
    let mut depth = 0usize;
    let mut total = 0u64;
    for l in &s.meta.logs {
        if l.starts_with("Program ") && l.contains(" invoke [") {
            depth += 1;
        } else if l.starts_with("Program ") && (l.ends_with(" success") || l.contains(" failed")) {
            depth = depth.saturating_sub(1);
        } else if depth == 1 {
            if let Some(n) = l
                .strip_prefix(&format!("Program {VENUE} consumed "))
                .and_then(|r| r.split(' ').next())
                .and_then(|n| n.parse::<u64>().ok())
            {
                total += n;
            }
        }
    }
    total
}
