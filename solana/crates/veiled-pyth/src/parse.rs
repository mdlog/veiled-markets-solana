//! Parsing of `PriceUpdateV2` account data.

use crate::error::PythError;

/// First 8 bytes of every `PriceUpdateV2` account: `sha256("account:PriceUpdateV2")[..8]`.
pub const DISCRIMINATOR: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

/// Wire length of a fully-verified update: 8 discriminator + 32 authority + 1 tag +
/// 84 price message + 8 slot. On chain every account occupies [`PARTIAL_LEN`] bytes
/// (the SDK's `LEN`); a Full update simply leaves the last byte unused.
pub const FULL_LEN: usize = 133;

/// On-chain size of every `PriceUpdateV2` account (the SDK's `LEN`): [`FULL_LEN`] plus
/// the `num_signatures` byte present under Partial verification.
pub const PARTIAL_LEN: usize = 134;

/// The Pyth push-oracle receiver program a `PriceUpdateV2` account must be owned by.
///
/// The parser only sees account *data*, so it cannot check ownership itself: the Solana
/// program must compare the account's owner against this id before calling [`parse`].
/// (Mainnet and devnet share this program id; confirmed as the owner of the devnet
/// sponsored SOL/USD account, see `fixtures/README.md`.)
pub const RECEIVER_PROGRAM_ID: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";

/// How the price in a [`PriceUpdate`] was verified on Pythnet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerificationLevel {
    /// Attested by guardian signatures only; not yet settled to full Pythnet finality.
    Partial {
        /// How many guardian signatures back the attestation.
        num_signatures: u8,
    },
    /// Settled to Pythnet finality: the price the round logic should require.
    Full,
}

/// The price message inside a [`PriceUpdate`], in `pythnet-sdk` field order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceFeedMessage {
    /// The 32-byte feed id (e.g. SOL/USD `ef0d8b6f…`), identifying the symbol.
    pub feed_id: [u8; 32],
    /// `price × 10^exponent` USD.
    pub price: i64,
    /// `conf × 10^exponent` USD.
    pub conf: u64,
    /// Power of ten applied to [`PriceFeedMessage::price`] and [`PriceFeedMessage::conf`].
    pub exponent: i32,
    /// Unix seconds the price was published. Turbo rounds compare this against the clock,
    /// never the slot: slots on a congested devnet do not tick uniformly.
    pub publish_time: i64,
    /// `publish_time` of the previous update in this feed.
    pub prev_publish_time: i64,
    /// Exponentially-weighted moving average price, same units as `price`.
    pub ema_price: i64,
    /// Confidence of the EMA, same units as `conf`.
    pub ema_conf: u64,
}

/// A parsed `PriceUpdateV2` account.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceUpdate {
    /// The authority allowed to write to the account (the Pyth pusher); informational for
    /// turbo: the trust comes from the account owner (the receiver program), not this key.
    pub write_authority: [u8; 32],
    /// Partial or Full verification (see [`VerificationLevel`]).
    pub verification_level: VerificationLevel,
    /// The price itself.
    pub price_message: PriceFeedMessage,
    /// The Solana slot at which the update was posted.
    pub posted_slot: u64,
}

impl PriceUpdate {
    /// True when the price settled to full Pythnet finality.
    pub fn is_full(&self) -> bool {
        self.verification_level == VerificationLevel::Full
    }
}

fn read_i64(data: &[u8], at: usize) -> i64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(b)
}

fn read_u64(data: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(b)
}

fn read_i32(data: &[u8], at: usize) -> i32 {
    let mut b = [0u8; 4];
    b.copy_from_slice(&data[at..at + 4]);
    i32::from_le_bytes(b)
}

/// Parse raw `PriceUpdateV2` account data.
///
/// Checks the Anchor discriminator, the verification-level tag and the length; every
/// integer is read little-endian (Borsh). On-chain accounts are always [`PARTIAL_LEN`]
/// bytes, so a trailing unused byte after a Full update is accepted, not rejected.
/// Feed identity, verification strength and freshness are *not* checked here: call
/// [`PriceUpdate::price_no_older_than`] with the round's expectations.
pub fn parse(data: &[u8]) -> Result<PriceUpdate, PythError> {
    if data.len() < FULL_LEN {
        return Err(PythError::Truncated { got: data.len() });
    }
    let mut disc = [0u8; 8];
    disc.copy_from_slice(&data[..8]);
    if disc != DISCRIMINATOR {
        return Err(PythError::BadDiscriminator);
    }
    let mut write_authority = [0u8; 32];
    write_authority.copy_from_slice(&data[8..40]);

    let verification_level = match data[40] {
        0 => {
            if data.len() < PARTIAL_LEN {
                return Err(PythError::Truncated { got: data.len() });
            }
            VerificationLevel::Partial {
                num_signatures: data[41],
            }
        }
        1 => VerificationLevel::Full,
        tag => return Err(PythError::UnknownVerificationLevel(tag)),
    };
    // Partial carries its signature count at 41, so the message starts one byte later.
    let m = if verification_level.is_partial() { 42 } else { 41 };

    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&data[m..m + 32]);
    let price_message = PriceFeedMessage {
        feed_id,
        price: read_i64(data, m + 32),
        conf: read_u64(data, m + 40),
        exponent: read_i32(data, m + 48),
        publish_time: read_i64(data, m + 52),
        prev_publish_time: read_i64(data, m + 60),
        ema_price: read_i64(data, m + 68),
        ema_conf: read_u64(data, m + 76),
    };
    let posted_slot = read_u64(data, m + 84);

    Ok(PriceUpdate {
        write_authority,
        verification_level,
        price_message,
        posted_slot,
    })
}

impl VerificationLevel {
    fn is_partial(self) -> bool {
        matches!(self, VerificationLevel::Partial { .. })
    }
}

impl PriceUpdate {
    /// The round's price guard: the update must be for `expected_feed_id`, must be fully
    /// verified when `require_full` is set, and its `publish_time` must be within
    /// `max_age_secs` of `now_unix`.
    ///
    /// `now_unix` is the chain's `Clock::unix_timestamp` on chain, or the keeper's wall clock
    /// off chain; `publish_time` speaks the same unix seconds. A `publish_time` slightly in
    /// the future (clock skew between Pyth publishers and the chain) counts as fresh: it is
    /// at least as new as now.
    ///
    /// Returns the price message so callers read the price, conf and expo from one place.
    pub fn price_no_older_than(
        &self,
        now_unix: i64,
        max_age_secs: i64,
        expected_feed_id: &[u8; 32],
        require_full: bool,
    ) -> Result<&PriceFeedMessage, PythError> {
        if self.price_message.feed_id != *expected_feed_id {
            return Err(PythError::WrongFeedId);
        }
        if require_full {
            if let VerificationLevel::Partial { num_signatures } = self.verification_level {
                return Err(PythError::PartialVerification { num_signatures });
            }
        }
        let age = now_unix.saturating_sub(self.price_message.publish_time);
        if age > max_age_secs {
            return Err(PythError::Stale {
                publish_time: self.price_message.publish_time,
                now_unix,
                max_age_secs,
            });
        }
        Ok(&self.price_message)
    }
}
