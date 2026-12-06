//! Why a Chainlink price could not be used.

/// Why a Chainlink feed account could not be parsed or trusted.
///
/// Each variant is a distinct guard the turbo round logic needs: the program maps `Stale` to
/// its stale-price error and every other variant to "the account does not parse", and the
/// keeper maps `Stale` / `NoRound` to "retry later" versus the rest to "misconfigured feed".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ChainlinkError {
    /// The account data is shorter than the [`crate::HEADER_LEN`]-byte header, or than the
    /// live ring entry the cursor points at. Carries what was found.
    Truncated {
        /// Bytes available.
        got: usize,
    },
    /// The first 8 bytes are not the `Transmissions` Anchor discriminator.
    BadDiscriminator,
    /// The header's `version` is not [`crate::FEED_VERSION`]. Carries the version found.
    UnsupportedVersion(u8),
    /// `latest_round_id` is 0: the feed has never been written, so it has no latest round.
    NoRound,
    /// The live ring is unusable: `live_length` is 0, or `live_cursor` is not below it.
    BadLiveRing {
        /// The header's `live_length`.
        live_length: u32,
        /// The header's `live_cursor`.
        live_cursor: u32,
    },
    /// The latest round's `timestamp` is older than `max_age_secs` at `now_unix`.
    Stale {
        /// The round's `timestamp` (unix seconds).
        timestamp: i64,
        /// The caller-supplied now (unix seconds).
        now_unix: i64,
        /// The bound that was exceeded (seconds).
        max_age_secs: i64,
    },
}
