//! Why a Pyth price could not be used.

/// Why a Pyth price could not be parsed or trusted.
///
/// Each variant is a distinct guard the turbo round logic needs: the program maps them to
/// its own error codes, and the keeper maps them to "retry later" (`Stale`,
/// `PartialVerification`) versus "misconfigured feed" (`WrongFeedId`, `BadDiscriminator`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum PythError {
    /// The account data is shorter than the [`crate::FULL_LEN`] bytes a `Full` update needs
    /// (or [`crate::PARTIAL_LEN`] once the tag says `Partial`). Carries what was found.
    Truncated {
        /// Bytes available.
        got: usize,
    },
    /// The first 8 bytes are not the `PriceUpdateV2` Anchor discriminator.
    BadDiscriminator,
    /// The verification-level tag is neither `0` (Partial) nor `1` (Full). Carries the tag.
    UnknownVerificationLevel(u8),
    /// The update is for a different price feed than the round's symbol.
    WrongFeedId,
    /// `publish_time` is older than `max_age_secs` at `now_unix`.
    Stale {
        /// The update's `publish_time` (unix seconds).
        publish_time: i64,
        /// The caller-supplied now (unix seconds).
        now_unix: i64,
        /// The bound that was exceeded (seconds).
        max_age_secs: i64,
    },
    /// The update carries only data-availability signatures, but the caller required a fully
    /// verified (Pythnet-finality) price. Carries how many guardian signatures attested it.
    PartialVerification {
        /// Signatures behind the partial verification.
        num_signatures: u8,
    },
}
