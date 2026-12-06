//! Parser tests: synthetic vectors for every error and the ring arithmetic, plus the real
//! devnet accounts.
//!
//! The synthetic buffers below pin the wire layout byte-for-byte, so a store-side change fails
//! loudly here. `fixtures_parse` replays the real accounts captured from devnet (see
//! `fixtures/README.md`); it is the test that proves the layout matches the chain.

use std::path::PathBuf;
use veiled_chainlink::*;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

/// One ring entry as written by the store.
#[derive(Clone, Copy)]
struct Tx {
    slot: u64,
    timestamp: u32,
    answer: i128,
}

/// A well-formed `Transmissions` buffer: header fields as given, `live` as the live ring, and
/// `historical` zeroed entries after it (the historical ring the parser never reads).
fn buffer(latest_round_id: u32, live_cursor: u32, live: &[Tx], historical: usize) -> Vec<u8> {
    let mut v = Vec::new();
    v.extend_from_slice(&DISCRIMINATOR);
    v.push(FEED_VERSION); // 8 version
    v.push(STATE_FLAGGED); // 9 state
    v.extend_from_slice(&[0x11; 32]); // 10 owner
    v.extend_from_slice(&[0x22; 32]); // 42 proposed_owner
    v.extend_from_slice(&[0x33; 32]); // 74 writer
    let mut desc = [0u8; 32];
    desc[..9].copy_from_slice(b"ETH / USD");
    v.extend_from_slice(&desc); // 106 description
    v.push(8); // 138 decimals
    v.extend_from_slice(&0u32.to_le_bytes()); // 139 flagging_threshold
    v.extend_from_slice(&latest_round_id.to_le_bytes()); // 143
    v.push(1); // 147 granularity
    v.extend_from_slice(&(live.len() as u32).to_le_bytes()); // 148 live_length
    v.extend_from_slice(&live_cursor.to_le_bytes()); // 152
    v.extend_from_slice(&0u32.to_le_bytes()); // 156 historical_cursor
    assert_eq!(v.len(), 160);
    v.resize(HEADER_LEN, 0); // reserved
    for t in live {
        v.extend_from_slice(&t.slot.to_le_bytes());
        v.extend_from_slice(&t.timestamp.to_le_bytes());
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&t.answer.to_le_bytes());
        v.extend_from_slice(&[0u8; 16]);
    }
    v.resize(v.len() + historical * TRANSMISSION_LEN, 0);
    v
}

fn one() -> Vec<u8> {
    buffer(42, 0, &[Tx { slot: 530_000_000, timestamp: 1_796_541_033, answer: 138_352_183_196 }], 0)
}

/// Overwrites a little-endian u32 header field.
fn set_u32(v: &mut [u8], at: usize, x: u32) {
    v[at..at + 4].copy_from_slice(&x.to_le_bytes());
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
    assert!(bytes.len().is_multiple_of(4), "bad base64 length");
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

/// The value of `"key": <value>` in the flat fixture JSON, quotes stripped (no serde: the crate
/// stays dependency-free). Takes the first match, so the nested `latest` keys are unambiguous
/// only where the names differ from the header's; `slot`/`timestamp`/`answer` are unique.
fn json_field(json: &str, key: &str) -> String {
    let pat = format!("\"{key}\":");
    let start = json.find(&pat).unwrap_or_else(|| panic!("no {key} in fixture json")) + pat.len();
    let rest = json[start..].trim_start();
    let end = rest.find([',', '\n', '}']).unwrap();
    rest[..end].trim().trim_matches('"').to_string()
}

// ----------------------------------------------------------------------------
// Synthetic vectors
// ----------------------------------------------------------------------------

#[test]
fn constants_match_the_store() {
    assert_eq!(DISCRIMINATOR, [0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75]);
    assert_eq!(HEADER_LEN, 8 + 192);
    assert_eq!(TRANSMISSION_LEN, 8 + 4 + 4 + 16 + 8 + 8);
    assert_eq!(FEED_VERSION, 2);
    assert_eq!(STORE_PROGRAM_ID, "HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny");
}

#[test]
fn parses_every_header_field_and_the_latest_round() {
    let v = one();
    assert_eq!(v.len(), 248, "one live entry, like the devnet accounts");
    let f = parse(&v).unwrap();
    assert_eq!((f.version, f.state, f.is_flagged()), (2, STATE_FLAGGED, true));
    assert_eq!((f.owner, f.proposed_owner, f.writer), ([0x11; 32], [0x22; 32], [0x33; 32]));
    assert_eq!(f.description_str(), Some("ETH / USD"));
    assert_eq!((f.decimals, f.flagging_threshold, f.latest_round_id, f.granularity), (8, 0, 42, 1));
    assert_eq!((f.live_length, f.live_cursor, f.historical_cursor), (1, 0, 0));
    assert_eq!(
        f.latest,
        Round { round_id: 42, slot: 530_000_000, timestamp: 1_796_541_033, answer: 138_352_183_196 }
    );
}

#[test]
fn trailing_bytes_are_ignored() {
    // A historical ring after the live one (the store allocates both).
    let v = buffer(7, 0, &[Tx { slot: 1, timestamp: 2, answer: 3 }], 5);
    assert_eq!(parse(&v).unwrap().latest.answer, 3);
}

#[test]
fn negative_and_wide_answers_decode() {
    // i128 two's complement, little-endian; the parser reports, the program enforces ranges.
    for answer in [-1i128, i64::MAX as i128 + 1, i128::MIN, i128::MAX] {
        let v = buffer(1, 0, &[Tx { slot: 9, timestamp: 10, answer }], 0);
        assert_eq!(parse(&v).unwrap().latest.answer, answer);
    }
}

#[test]
fn truncated() {
    let v = one();
    for n in [0, 8, 199] {
        assert_eq!(parse(&v[..n]), Err(ChainlinkError::Truncated { got: n }));
    }
    // A full header but not the whole entry the cursor points at.
    for n in [200, 247] {
        assert_eq!(parse(&v[..n]), Err(ChainlinkError::Truncated { got: n }));
    }
    assert!(parse(&v[..248]).is_ok());
    // live_length 3, cursor 0 → latest is entry 2 at 296..344; 343 bytes is one short.
    let t = Tx { slot: 1, timestamp: 1, answer: 1 };
    let v3 = buffer(5, 0, &[t, t, t], 0);
    assert_eq!(v3.len(), 344);
    assert_eq!(parse(&v3[..343]), Err(ChainlinkError::Truncated { got: 343 }));
}

#[test]
fn bad_discriminator() {
    let mut v = one();
    v[0] ^= 1;
    assert_eq!(parse(&v), Err(ChainlinkError::BadDiscriminator));
    // A Pyth PriceUpdateV2 discriminator is not a Transmissions one.
    v[..8].copy_from_slice(&[0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);
    assert_eq!(parse(&v), Err(ChainlinkError::BadDiscriminator));
}

#[test]
fn bad_version() {
    for ver in [0u8, 1, 3, 255] {
        let mut v = one();
        v[8] = ver;
        assert_eq!(parse(&v), Err(ChainlinkError::UnsupportedVersion(ver)));
    }
}

#[test]
fn state_is_not_checked() {
    for state in [STATE_NORMAL, STATE_FLAGGED, 7] {
        let mut v = one();
        v[9] = state;
        let f = parse(&v).unwrap();
        assert_eq!((f.state, f.is_flagged()), (state, state == STATE_FLAGGED));
    }
}

#[test]
fn no_round_yet() {
    let mut v = one();
    set_u32(&mut v, 143, 0);
    assert_eq!(parse(&v), Err(ChainlinkError::NoRound));
}

#[test]
fn live_length_zero() {
    let mut v = one();
    set_u32(&mut v, 148, 0);
    assert_eq!(parse(&v), Err(ChainlinkError::BadLiveRing { live_length: 0, live_cursor: 0 }));
}

#[test]
fn cursor_out_of_range() {
    let mut v = one();
    set_u32(&mut v, 152, 1);
    assert_eq!(parse(&v), Err(ChainlinkError::BadLiveRing { live_length: 1, live_cursor: 1 }));
    set_u32(&mut v, 152, u32::MAX);
    assert_eq!(parse(&v), Err(ChainlinkError::BadLiveRing { live_length: 1, live_cursor: u32::MAX }));
    // Huge length and cursor: no overflow, the entry is simply not there.
    set_u32(&mut v, 148, u32::MAX);
    set_u32(&mut v, 152, u32::MAX - 1);
    assert_eq!(parse(&v), Err(ChainlinkError::Truncated { got: 248 }));
}

#[test]
fn wraparound_with_three_live_entries() {
    let live = [
        Tx { slot: 100, timestamp: 1_000, answer: 10 },
        Tx { slot: 101, timestamp: 1_003, answer: 11 },
        Tx { slot: 102, timestamp: 1_006, answer: 12 },
    ];
    // The latest is the entry before the cursor, wrapping from 0 to the end.
    for (cursor, want) in [(0u32, 2usize), (1, 0), (2, 1)] {
        let v = buffer(77, cursor, &live, 2);
        let f = parse(&v).unwrap();
        assert_eq!((f.live_length, f.live_cursor), (3, cursor));
        let t = live[want];
        assert_eq!(
            f.latest,
            Round { round_id: 77, slot: t.slot, timestamp: t.timestamp, answer: t.answer },
            "cursor {cursor}"
        );
    }
}

#[test]
fn freshness_guard() {
    let f = parse(&one()).unwrap();
    let ts = 1_796_541_033i64;
    // Exactly max_age old is fresh; one second more is stale.
    assert_eq!(f.latest_no_older_than(ts + 60, 60).unwrap().answer, 138_352_183_196);
    assert_eq!(
        f.latest_no_older_than(ts + 61, 60),
        Err(ChainlinkError::Stale { timestamp: ts, now_unix: ts + 61, max_age_secs: 60 })
    );
    // A timestamp in the future counts as fresh (clock skew), and i64::MAX disables the bound.
    assert!(f.latest_no_older_than(ts - 30, 60).is_ok());
    assert!(f.latest_no_older_than(i64::MAX, i64::MAX).is_ok());
    assert!(f.latest_no_older_than(i64::MIN, 0).is_ok());
}

#[test]
fn description_without_padding() {
    let mut v = one();
    v[106..138].copy_from_slice(&[b'A'; 32]);
    assert_eq!(parse(&v).unwrap().description_str(), Some("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));
    v[106] = 0xff;
    assert_eq!(parse(&v).unwrap().description_str(), None);
}

// ----------------------------------------------------------------------------
// Real devnet accounts
// ----------------------------------------------------------------------------

#[test]
fn fixtures_parse() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let mut entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|_| panic!("fixtures/ is missing"))
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "base64").unwrap_or(false))
        .collect();
    entries.sort_by_key(|e| e.file_name());
    let stems: Vec<String> =
        entries.iter().map(|e| e.path().file_stem().unwrap().to_string_lossy().into_owned()).collect();
    assert_eq!(stems, ["btc-usd", "eth-usd", "link-usd", "sol-usd"]);
    for e in entries {
        let stem = e.path().file_stem().unwrap().to_string_lossy().into_owned();
        let data = b64decode(&std::fs::read_to_string(e.path()).unwrap());
        let meta = std::fs::read_to_string(e.path().with_extension("json"))
            .unwrap_or_else(|_| panic!("{stem}: missing fixtures/{stem}.json"));
        // The capture metadata records the on-chain owner; it must be the store program.
        assert_eq!(json_field(&meta, "owner"), STORE_PROGRAM_ID, "{stem}: owner");
        assert_eq!(json_field(&meta, "data_len").parse::<usize>().unwrap(), data.len(), "{stem}: length");
        let f = parse(&data).unwrap_or_else(|err| panic!("{stem}: parse failed: {err:?}"));
        let pair = stem.replace("-usd", "").to_uppercase() + " / USD";
        assert_eq!(f.description_str(), Some(pair.as_str()), "{stem}: description");
        assert_eq!(json_field(&meta, "description"), pair);
        assert_eq!(f.version as u64, json_field(&meta, "version").parse::<u64>().unwrap());
        assert_eq!(f.state as u64, json_field(&meta, "state").parse::<u64>().unwrap());
        assert!(f.is_flagged(), "{stem}: devnet feeds run flagged (threshold 0)");
        assert_eq!(f.flagging_threshold, 0);
        assert_eq!(f.decimals as u64, json_field(&meta, "decimals").parse::<u64>().unwrap(), "{stem}: decimals");
        assert_eq!(f.latest_round_id as u64, json_field(&meta, "latest_round_id").parse::<u64>().unwrap());
        assert_eq!(f.live_length as u64, json_field(&meta, "live_length").parse::<u64>().unwrap());
        assert_eq!(f.live_cursor as u64, json_field(&meta, "live_cursor").parse::<u64>().unwrap());
        assert_eq!(f.latest.round_id, f.latest_round_id);
        assert_eq!(f.latest.slot, json_field(&meta, "slot").parse::<u64>().unwrap(), "{stem}: slot");
        assert_eq!(f.latest.timestamp as u64, json_field(&meta, "timestamp").parse::<u64>().unwrap(), "{stem}: timestamp");
        assert_eq!(f.latest.answer, json_field(&meta, "answer").parse::<i128>().unwrap(), "{stem}: answer");
        assert!(f.latest.answer > 0 && f.latest.answer <= i64::MAX as i128, "{stem}: answer fits a turbo price");
        // A just-captured account passes the round's own guard at its read time, and is stale
        // one second past the bound.
        let read_at = json_field(&meta, "read_at").parse::<i64>().unwrap();
        assert!(f.latest_no_older_than(read_at, 60).is_ok(), "{stem}: fresh guard failed");
        let ts = f.latest.timestamp as i64;
        assert!(matches!(f.latest_no_older_than(ts + 61, 60), Err(ChainlinkError::Stale { .. })));
        eprintln!(
            "{stem}: answer={} decimals={} timestamp={} slot={} round={}",
            f.latest.answer, f.decimals, f.latest.timestamp, f.latest.slot, f.latest_round_id
        );
    }
}

#[test]
fn base64_decoder_roundtrips() {
    assert_eq!(b64decode(""), Vec::<u8>::new());
    assert_eq!(b64decode("Zg=="), vec![0x66]);
    assert_eq!(b64decode("Zm9v"), b"foo".to_vec());
    assert_eq!(b64decode("Zm9vYmFy\n"), b"foobar".to_vec());
}
