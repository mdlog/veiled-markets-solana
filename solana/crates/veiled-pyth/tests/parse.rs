//! Parser tests: synthetic vectors for every error, plus the real devnet accounts.
//!
//! The synthetic buffers below pin the wire layout byte-for-byte, so a Pyth-side change
//! fails loudly here. `fixtures_parse` replays the real accounts captured from devnet
//! (see `fixtures/README.md`); it is the test that proves the layout matches the chain.

use std::path::PathBuf;
use veiled_pyth::*;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

/// Feed ids from the NEAR keeper (`backend/src/near-turbo-oracle.ts` `PYTH_FEED_IDS`).
fn feed_id(hex: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

fn sol_feed() -> [u8; 32] {
    feed_id("ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d")
}

fn btc_feed() -> [u8; 32] {
    feed_id("e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43")
}

/// A well-formed update buffer with caller-chosen fields; `partial` selects the tag.
fn buffer(
    partial: Option<u8>,
    feed: [u8; 32],
    price: i64,
    conf: u64,
    expo: i32,
    publish_time: i64,
    prev_publish_time: i64,
    ema_price: i64,
    ema_conf: u64,
    posted_slot: u64,
) -> Vec<u8> {
    let mut v = Vec::new();
    v.extend_from_slice(&DISCRIMINATOR);
    v.extend_from_slice(&[0xabu8; 32]); // write_authority: opaque, never trusted
    match partial {
        Some(n) => {
            v.push(0);
            v.push(n);
        }
        None => v.push(1),
    }
    v.extend_from_slice(&feed);
    v.extend_from_slice(&price.to_le_bytes());
    v.extend_from_slice(&conf.to_le_bytes());
    v.extend_from_slice(&expo.to_le_bytes());
    v.extend_from_slice(&publish_time.to_le_bytes());
    v.extend_from_slice(&prev_publish_time.to_le_bytes());
    v.extend_from_slice(&ema_price.to_le_bytes());
    v.extend_from_slice(&ema_conf.to_le_bytes());
    v.extend_from_slice(&posted_slot.to_le_bytes());
    v
}

fn full_update() -> Vec<u8> {
    buffer(
        None,
        sol_feed(),
        210_450_321,
        125_000,
        -8,
        1_765_000_000,
        1_764_999_970,
        210_400_000,
        200_000,
        412_000_111,
    )
}

/// Minimal base64 decoder (the crate stays dependency-free, tests included).
fn b64decode(s: &str) -> Vec<u8> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    assert!(bytes.len() % 4 == 0, "bad base64 length");
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for q in bytes.chunks(4) {
        let pad = q.iter().rev().take_while(|&&c| c == b'=').count();
        let mut n: u32 = 0;
        for (i, &c) in q.iter().enumerate() {
            if c == b'=' {
                continue;
            }
            n |= (val(c).expect("bad base64 char") as u32) << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    out
}

// ----------------------------------------------------------------------------
// Synthetic vectors: every field and every error
// ----------------------------------------------------------------------------

#[test]
fn full_update_parses_field_for_field() {
    let u = parse(&full_update()).unwrap();
    assert_eq!(u.write_authority, [0xabu8; 32]);
    assert_eq!(u.verification_level, VerificationLevel::Full);
    assert!(u.is_full());
    let m = u.price_message;
    assert_eq!(m.feed_id, sol_feed());
    assert_eq!(m.price, 210_450_321);
    assert_eq!(m.conf, 125_000);
    assert_eq!(m.exponent, -8);
    assert_eq!(m.publish_time, 1_765_000_000);
    assert_eq!(m.prev_publish_time, 1_764_999_970);
    assert_eq!(m.ema_price, 210_400_000);
    assert_eq!(m.ema_conf, 200_000);
    assert_eq!(u.posted_slot, 412_000_111);
}

#[test]
fn partial_update_parses_with_signature_count() {
    let b = buffer(
        Some(7),
        sol_feed(),
        100,
        1,
        -8,
        1_765_000_000,
        1_764_999_000,
        100,
        1,
        9,
    );
    assert_eq!(b.len(), PARTIAL_LEN);
    let u = parse(&b).unwrap();
    assert_eq!(
        u.verification_level,
        VerificationLevel::Partial { num_signatures: 7 }
    );
    assert!(!u.is_full());
    assert_eq!(u.posted_slot, 9);
    // The message starts one byte later under Partial, but reads identically.
    assert_eq!(u.price_message.price, 100);
    assert_eq!(u.price_message.publish_time, 1_765_000_000);
}

#[test]
fn full_and_partial_lengths_match_the_sdk() {
    assert_eq!(full_update().len(), FULL_LEN);
    assert_eq!(FULL_LEN, 133);
    assert_eq!(PARTIAL_LEN, 134);
}

#[test]
fn truncated_data_is_rejected() {
    for len in [0, 7, 8, 40, 41, FULL_LEN - 1] {
        assert_eq!(
            parse(&full_update()[..len]),
            Err(PythError::Truncated { got: len }),
            "len {len}"
        );
    }
    // A Partial tag with the Full length is missing its signature-count byte.
    let mut b = full_update();
    b[40] = 0;
    assert_eq!(parse(&b), Err(PythError::Truncated { got: FULL_LEN }));
}

#[test]
fn wrong_discriminator_is_rejected() {
    let mut b = full_update();
    b[7] ^= 1;
    assert_eq!(parse(&b), Err(PythError::BadDiscriminator));
    assert_eq!(parse(&[0u8; FULL_LEN]), Err(PythError::BadDiscriminator));
}

#[test]
fn unknown_verification_tag_is_rejected() {
    let mut b = full_update();
    b[40] = 2;
    assert_eq!(parse(&b), Err(PythError::UnknownVerificationLevel(2)));
}

#[test]
fn guard_accepts_a_fresh_full_price() {
    let u = parse(&full_update()).unwrap();
    let m = u
        .price_no_older_than(1_765_000_010, 60, &sol_feed(), true)
        .unwrap();
    assert_eq!(m.price, 210_450_321);
}

#[test]
fn guard_rejects_the_wrong_feed() {
    let u = parse(&full_update()).unwrap();
    assert_eq!(
        u.price_no_older_than(1_765_000_010, 60, &btc_feed(), true),
        Err(PythError::WrongFeedId)
    );
}

#[test]
fn guard_rejects_stale_data() {
    let u = parse(&full_update()).unwrap();
    assert_eq!(
        u.price_no_older_than(1_765_000_000 + 61, 60, &sol_feed(), true),
        Err(PythError::Stale {
            publish_time: 1_765_000_000,
            now_unix: 1_765_000_061,
            max_age_secs: 60,
        })
    );
    // Exactly at the bound is still fresh.
    assert!(u.price_no_older_than(1_765_000_060, 60, &sol_feed(), true).is_ok());
}

#[test]
fn guard_rejects_partial_when_full_is_required() {
    let b = buffer(Some(3), sol_feed(), 100, 1, -8, 1_765_000_000, 1, 100, 1, 9);
    let u = parse(&b).unwrap();
    assert_eq!(
        u.price_no_older_than(1_765_000_000, 60, &sol_feed(), true),
        Err(PythError::PartialVerification { num_signatures: 3 })
    );
    // Without the requirement the same update is usable.
    assert!(u.price_no_older_than(1_765_000_000, 60, &sol_feed(), false).is_ok());
}

#[test]
fn slightly_future_publish_time_counts_as_fresh() {
    // Publisher-to-chain clock skew must not fail a live round's open.
    let u = parse(&full_update()).unwrap();
    assert!(u.price_no_older_than(1_764_999_990, 60, &sol_feed(), true).is_ok());
}

// ----------------------------------------------------------------------------
// Real devnet accounts
// ----------------------------------------------------------------------------

/// Expected feed per fixture file stem.
fn expected_feed(stem: &str) -> [u8; 32] {
    match stem {
        "sol-usd" => sol_feed(),
        "btc-usd" => btc_feed(),
        "eth-usd" => feed_id("ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace"),
        _ => panic!("unknown fixture {stem}: add its feed id here"),
    }
}

#[test]
fn fixtures_parse() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let mut entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|_| panic!("fixtures/ is missing; capture it with fixtures/fetch.sh"))
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "base64").unwrap_or(false))
        .collect();
    entries.sort_by_key(|e| e.file_name());
    assert!(!entries.is_empty(), "no fixtures/*.base64; run fixtures/fetch.sh to capture them");
    for e in entries {
        let stem = e.path().file_stem().unwrap().to_string_lossy().into_owned();
        let raw = std::fs::read_to_string(e.path()).unwrap();
        let data = b64decode(&raw);
        let u = parse(&data).unwrap_or_else(|err| panic!("{stem}: parse failed: {err:?}"));
        // The capture metadata records the on-chain owner; it must be the receiver program.
        let meta = std::fs::read_to_string(e.path().with_extension("json"))
            .unwrap_or_else(|_| panic!("{stem}: missing fixtures/{stem}.json; re-run fetch.sh"));
        assert!(meta.contains(RECEIVER_PROGRAM_ID), "{stem}: owner is not the receiver program");
        // The discriminator check inside `parse` already proves these are PriceUpdateV2
        // accounts; here we prove they are the feed we think they are, with live data.
        assert_eq!(u.price_message.feed_id, expected_feed(&stem), "{stem}: feed mismatch");
        assert!(u.price_message.price > 0, "{stem}: non-positive price");
        assert!(u.price_message.publish_time > 1_700_000_000, "{stem}: implausible publish_time");
        assert!(u.posted_slot > 0, "{stem}: zero slot");
        if stem == "eth-usd" {
            // Stale on devnet: the round's own guard must refuse it, deterministically —
            // one second past the bound is Stale, whatever the wall clock says.
            match u.price_no_older_than(
                u.price_message.publish_time + 61,
                60,
                &expected_feed(&stem),
                false,
            ) {
                Err(PythError::Stale { publish_time, .. }) => {
                    assert_eq!(publish_time, u.price_message.publish_time)
                }
                r => panic!("{stem}: expected Stale, got {r:?}"),
            }
        } else {
            // A just-captured account must pass the round's own guard at its publish time.
            assert!(
                u.price_no_older_than(u.price_message.publish_time + 10, 60, &expected_feed(&stem), false)
                    .is_ok(),
                "{stem}: fresh guard failed"
            );
        }
        eprintln!(
            "{stem}: price={} conf={} expo={} publish_time={} slot={} {:?}",
            u.price_message.price,
            u.price_message.conf,
            u.price_message.exponent,
            u.price_message.publish_time,
            u.posted_slot,
            u.verification_level,
        );
    }
}

#[test]
fn base64_decoder_roundtrips() {
    assert_eq!(b64decode(""), vec![]);
    assert_eq!(b64decode("Zg=="), vec![0x66]);
    assert_eq!(b64decode("Zm9v"), b"foo".to_vec());
    assert_eq!(b64decode("Zm9vYmFy\n"), b"foobar".to_vec());
}
