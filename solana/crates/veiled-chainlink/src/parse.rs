//! Parsing of the Chainlink store's `Transmissions` account data.

use crate::error::ChainlinkError;

/// First 8 bytes of every `Transmissions` account: `sha256("account:Transmissions")[..8]`.
pub const DISCRIMINATOR: [u8; 8] = [0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75];

/// The only header `version` this parser reads (the store's `FEED_VERSION`).
pub const FEED_VERSION: u8 = 2;

/// Header `state` of a feed that is not flagged.
pub const STATE_NORMAL: u8 = 0;
/// Header `state` of a feed whose last answer moved past `flagging_threshold`. Devnet feeds run
/// with a threshold of 0, so they are always flagged: the state says nothing about freshness or
/// validity, and the parser does not check it.
pub const STATE_FLAGGED: u8 = 1;

/// Discriminator (8) plus the store's `HEADER_SIZE` (192): where the live ring starts.
pub const HEADER_LEN: usize = 200;

/// One `Transmission` in a ring: `slot u64, timestamp u32, _padding0 u32, answer i128,
/// _padding1 u64, _padding2 u64`.
pub const TRANSMISSION_LEN: usize = 48;

/// The Chainlink store program a `Transmissions` account must be owned by.
///
/// The parser only sees account *data*, so it cannot check ownership itself: the Solana
/// program must compare the account's owner against this id before calling [`parse`].
/// (Mainnet and devnet share this program id; confirmed as the owner of the four devnet
/// feeds captured under `fixtures/`, see `fixtures/README.md`.)
pub const STORE_PROGRAM_ID: &str = "HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny";

// Header field offsets (absolute, discriminator included).
const VERSION: usize = 8;
const STATE: usize = 9;
const OWNER: usize = 10;
const PROPOSED_OWNER: usize = 42;
const WRITER: usize = 74;
const DESCRIPTION: usize = 106;
const DECIMALS: usize = 138;
const FLAGGING_THRESHOLD: usize = 139;
const LATEST_ROUND_ID: usize = 143;
const GRANULARITY: usize = 147;
const LIVE_LENGTH: usize = 148;
const LIVE_CURSOR: usize = 152;
const HISTORICAL_CURSOR: usize = 156;

/// The latest round of a feed: the entry the store's `Feed::latest` returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Round {
    /// The header's `latest_round_id`.
    pub round_id: u32,
    /// The Solana slot the transmission was written in.
    pub slot: u64,
    /// Unix seconds of the report (the observations' timestamp). Turbo rounds compare this
    /// against the clock, never the slot.
    pub timestamp: u32,
    /// `answer × 10^-decimals` USD.
    pub answer: i128,
}

/// A parsed `Transmissions` account: the header and its latest round.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Feed {
    /// Always [`FEED_VERSION`] (anything else is refused).
    pub version: u8,
    /// [`STATE_NORMAL`] or [`STATE_FLAGGED`]; informational (see [`STATE_FLAGGED`]).
    pub state: u8,
    /// The feed's owner (may reconfigure it); informational: the trust comes from the account
    /// owner (the store program), not this key.
    pub owner: [u8; 32],
    /// Pending owner transfer, or zero.
    pub proposed_owner: [u8; 32],
    /// The OCR aggregator allowed to write transmissions; informational, as `owner`.
    pub writer: [u8; 32],
    /// UTF-8, zero padded, e.g. `"ETH / USD"`; see [`Feed::description_str`].
    pub description: [u8; 32],
    /// Number of decimals in [`Round::answer`].
    pub decimals: u8,
    /// Deviation threshold that flags the feed (0 on devnet).
    pub flagging_threshold: u32,
    /// The newest round id; 0 means never written (refused as [`ChainlinkError::NoRound`]).
    pub latest_round_id: u32,
    /// How many live rounds make one historical round.
    pub granularity: u8,
    /// Entries in the live ring (1 on the devnet feeds).
    pub live_length: u32,
    /// Where the next live transmission goes; the latest is the one before it.
    pub live_cursor: u32,
    /// Where the next historical transmission goes.
    pub historical_cursor: u32,
    /// The latest round, read from the live ring.
    pub latest: Round,
}

impl Feed {
    /// The description without its zero padding, if it is valid UTF-8.
    pub fn description_str(&self) -> Option<&str> {
        let end = self.description.iter().position(|&b| b == 0).unwrap_or(self.description.len());
        core::str::from_utf8(&self.description[..end]).ok()
    }

    /// True when the header says the feed is flagged (always, on devnet).
    pub fn is_flagged(&self) -> bool {
        self.state == STATE_FLAGGED
    }
}

fn read_u32(data: &[u8], at: usize) -> u32 {
    let mut b = [0u8; 4];
    b.copy_from_slice(&data[at..at + 4]);
    u32::from_le_bytes(b)
}

fn read_u64(data: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(b)
}

fn read_i128(data: &[u8], at: usize) -> i128 {
    let mut b = [0u8; 16];
    b.copy_from_slice(&data[at..at + 16]);
    i128::from_le_bytes(b)
}

fn read_32(data: &[u8], at: usize) -> [u8; 32] {
    let mut b = [0u8; 32];
    b.copy_from_slice(&data[at..at + 32]);
    b
}

/// Parse raw `Transmissions` account data and read its latest round.
///
/// Checks the Anchor discriminator, the header `version`, that a round was ever written, the
/// live ring's length and cursor, and that the data holds the entry the cursor points at; every
/// integer is read little-endian (Borsh, packed). The latest entry is the store's
/// `Feed::latest`: `live[(live_cursor + live_length - 1) % live_length]`. The header `state`
/// (flagged or not) is *not* checked, and neither is freshness: call
/// [`Feed::latest_no_older_than`] with the round's bound.
pub fn parse(data: &[u8]) -> Result<Feed, ChainlinkError> {
    if data.len() < HEADER_LEN {
        return Err(ChainlinkError::Truncated { got: data.len() });
    }
    if data[..8] != DISCRIMINATOR {
        return Err(ChainlinkError::BadDiscriminator);
    }
    let version = data[VERSION];
    if version != FEED_VERSION {
        return Err(ChainlinkError::UnsupportedVersion(version));
    }
    let latest_round_id = read_u32(data, LATEST_ROUND_ID);
    if latest_round_id == 0 {
        return Err(ChainlinkError::NoRound);
    }
    let live_length = read_u32(data, LIVE_LENGTH);
    let live_cursor = read_u32(data, LIVE_CURSOR);
    if live_length == 0 || live_cursor >= live_length {
        return Err(ChainlinkError::BadLiveRing { live_length, live_cursor });
    }
    // Both are below 2^32, so the sum fits in u64 and `i < live_length`.
    let i = ((live_cursor as u64 + live_length as u64 - 1) % live_length as u64) as usize;
    let at = i
        .checked_mul(TRANSMISSION_LEN)
        .and_then(|o| o.checked_add(HEADER_LEN))
        .filter(|&o| o.checked_add(TRANSMISSION_LEN).is_some_and(|end| end <= data.len()))
        .ok_or(ChainlinkError::Truncated { got: data.len() })?;

    Ok(Feed {
        version,
        state: data[STATE],
        owner: read_32(data, OWNER),
        proposed_owner: read_32(data, PROPOSED_OWNER),
        writer: read_32(data, WRITER),
        description: read_32(data, DESCRIPTION),
        decimals: data[DECIMALS],
        flagging_threshold: read_u32(data, FLAGGING_THRESHOLD),
        latest_round_id,
        granularity: data[GRANULARITY],
        live_length,
        live_cursor,
        historical_cursor: read_u32(data, HISTORICAL_CURSOR),
        latest: Round {
            round_id: latest_round_id,
            slot: read_u64(data, at),
            timestamp: read_u32(data, at + 8),
            answer: read_i128(data, at + 16),
        },
    })
}

impl Feed {
    /// The round's freshness guard: the latest round's `timestamp` must be within
    /// `max_age_secs` of `now_unix`.
    ///
    /// `now_unix` is the chain's `Clock::unix_timestamp` on chain, or the keeper's wall clock
    /// off chain; `timestamp` speaks the same unix seconds. A `timestamp` slightly in the future
    /// (clock skew between the oracle network and the chain) counts as fresh: it is at least as
    /// new as now. Same rule as `veiled_pyth::PriceUpdate::price_no_older_than`.
    pub fn latest_no_older_than(&self, now_unix: i64, max_age_secs: i64) -> Result<&Round, ChainlinkError> {
        let timestamp = self.latest.timestamp as i64;
        if now_unix.saturating_sub(timestamp) > max_age_secs {
            return Err(ChainlinkError::Stale { timestamp, now_unix, max_age_secs });
        }
        Ok(&self.latest)
    }
}
