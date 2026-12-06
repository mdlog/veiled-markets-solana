// Chainlink Data Feeds `Transmissions` accounts (the chainlink-solana store program), parsed as
// `solana/crates/veiled-chainlink` parses them for the turbo rounds. Anchor `#[account]`, Borsh packed, little-endian:
//
//   0 discriminator [8] (sha256("account:Transmissions")[..8]) · 8 version u8 (2) · 9 state u8 (ignored: devnet feeds
//   are always FLAGGED) · 10 owner [32] · 42 proposed_owner [32] · 74 writer [32] · 106 description [32] ("SOL / USD",
//   zero padded) · 138 decimals u8 · 139 flagging_threshold u32 · 143 latest_round_id u32 · 147 granularity u8 ·
//   148 live_length u32 · 152 live_cursor u32 · 156 historical_cursor u32 · 200 the live ring: live_length ×
//   Transmission (48 B: slot u64, timestamp u32, pad u32, answer i128, 16 B pad).
//
// The latest transmission is ring[(live_cursor + live_length − 1) % live_length] once latest_round_id is not 0. The
// venue reads it as price = answer (must fit i64), conf = 0, expo = −decimals, publish_time = timestamp. Freshness and
// the price rails are judged by the program when it opens or settles a round; the API only shows the latest price.
import { PublicKey } from '@solana/web3.js';

/** The chainlink-solana store program: the owner of every Transmissions account a turbo feed may name. */
export const CHAINLINK_STORE = 'HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny';
/** `sha256("account:Transmissions")[..8]`. */
export const TRANSMISSIONS_DISCRIMINATOR = Uint8Array.from([0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75]);
const HEADER_LEN = 200;
const TRANSMISSION_LEN = 48;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

export interface ChainlinkPrice {
  /** "SOL / USD". */
  description: string;
  decimals: number;
  roundId: number;
  /** The answer (fits i64 here); the venue's price. */
  answer: bigint;
  /** Unix seconds: the venue's publish_time. */
  timestamp: number;
  slot: bigint;
}

export class ChainlinkParseError extends Error {}

/** Parses raw `Transmissions` account data to its latest transmission. Throws `ChainlinkParseError`. */
export function parseTransmissions(data: Uint8Array): ChainlinkPrice {
  if (data.length < HEADER_LEN) throw new ChainlinkParseError(`a Transmissions account is at least ${HEADER_LEN} bytes, got ${data.length}`);
  for (let i = 0; i < 8; i++) if (data[i] !== TRANSMISSIONS_DISCRIMINATOR[i]) throw new ChainlinkParseError('not a Transmissions account');
  if (data[8] !== 2) throw new ChainlinkParseError(`Transmissions version ${data[8]}, expected 2`);
  const v = new DataView(data.buffer, data.byteOffset, data.length);
  const roundId = v.getUint32(143, true);
  const liveLength = v.getUint32(148, true);
  const liveCursor = v.getUint32(152, true);
  if (liveLength === 0 || liveCursor >= liveLength) throw new ChainlinkParseError(`bad live ring (length ${liveLength}, cursor ${liveCursor})`);
  if (data.length < HEADER_LEN + liveLength * TRANSMISSION_LEN) throw new ChainlinkParseError(`the live ring needs ${HEADER_LEN + liveLength * TRANSMISSION_LEN} bytes, got ${data.length}`);
  if (roundId === 0) throw new ChainlinkParseError('no transmission yet');
  const o = HEADER_LEN + ((liveCursor + liveLength - 1) % liveLength) * TRANSMISSION_LEN;
  const answer = (v.getBigInt64(o + 24, true) << 64n) | v.getBigUint64(o + 16, true);
  if (answer < I64_MIN || answer > I64_MAX) throw new ChainlinkParseError(`answer ${answer} does not fit i64`);
  const desc = data.subarray(106, 138);
  let end = desc.length;
  while (end > 0 && desc[end - 1] === 0) end--;
  return {
    description: new TextDecoder().decode(desc.subarray(0, end)),
    decimals: data[138]!,
    roundId,
    answer,
    timestamp: v.getUint32(o + 8, true),
    slot: v.getBigUint64(o, true),
  };
}

/** A price account's 32 bytes as hex: the `feed_id` of a Chainlink turbo feed. */
export function accountFeedId(account: string | PublicKey): string {
  return Buffer.from((typeof account === 'string' ? new PublicKey(account) : account).toBytes()).toString('hex');
}

/** A feed, or a round (it copies both at open), reads Chainlink iff its feed_id is its price account's own bytes. */
export function isChainlinkFeed(feedId: string, priceAccount: string | PublicKey): boolean {
  try {
    return feedId.toLowerCase() === accountFeedId(priceAccount);
  } catch {
    return false;
  }
}
