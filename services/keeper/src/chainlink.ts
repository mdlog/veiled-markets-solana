// A decoder for Chainlink Data Feeds `Transmissions` accounts (the chainlink-solana store program): the TypeScript
// twin of `solana/crates/veiled-chainlink`, limited to what the keeper reads. Layout (Anchor `#[account]`, Borsh
// packed, little-endian):
//
//   0   discriminator [8]          sha256("account:Transmissions")[..8] = 60 b3 45 42 80 81 49 75
//   8   version u8 (must be 2) · 9 state u8 (ignored: devnet feeds are always FLAGGED because flagging_threshold is 0)
//   10  owner [32] · 42 proposed_owner [32] · 74 writer [32] · 106 description [32] (UTF-8, zero padded, "SOL / USD")
//   138 decimals u8 · 139 flagging_threshold u32 · 143 latest_round_id u32 · 147 granularity u8
//   148 live_length u32 · 152 live_cursor u32 · 156 historical_cursor u32
//   200 live ring: live_length × Transmission (48 bytes)
//       slot u64 +0 · timestamp u32 +8 · pad u32 +12 · answer i128 +16 · pad u64 +32 · pad u64 +40
//
// The latest transmission is none while latest_round_id is 0, else ring[(live_cursor + live_length − 1) % live_length].
// Like the Pyth decoder this never checks the account's owner: callers compare it with CHAINLINK_STORE.
//
// Turbo reads a Chainlink feed the way the program does (turbo/oracle): price = answer (must fit i64), conf = 0,
// exponent = −decimals, publish_time = timestamp, always Full; the TurboFeed's feed_id is the price account's own
// 32 bytes, so the keeper's feed-id checks work unchanged.
import { PublicKey } from '@solana/web3.js';
import type { PriceUpdate } from './pyth.js';

/** Owner of every Chainlink `Transmissions` account (the chainlink-solana store program, devnet and mainnet). */
export const CHAINLINK_STORE = 'HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny';
/** `sha256("account:Transmissions")[..8]`. */
export const TRANSMISSIONS_DISCRIMINATOR = Uint8Array.of(0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75);
export const TRANSMISSIONS_VERSION = 2;
export const HEADER_LEN = 200;
export const TRANSMISSION_LEN = 48;

export type ChainlinkErrorCode = 'Truncated' | 'BadDiscriminator' | 'BadVersion' | 'BadRing' | 'NoRound' | 'AnswerOverflow';

export class ChainlinkDecodeError extends Error {
  constructor(readonly code: ChainlinkErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'ChainlinkDecodeError';
  }
}

export interface Transmission {
  slot: bigint;
  /** Unix seconds. */
  timestamp: number;
  /** i128 as stored. */
  answer: bigint;
}

export interface Transmissions {
  version: number;
  state: number;
  /** "SOL / USD"; trailing zero bytes trimmed. */
  description: string;
  decimals: number;
  latestRoundId: number;
  liveLength: number;
  liveCursor: number;
  /** null while no round was ever transmitted (latest_round_id == 0). */
  latest: Transmission | null;
}

const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

/** Parses raw `Transmissions` account data. Throws ChainlinkDecodeError. */
export function decodeTransmissions(data: Uint8Array): Transmissions {
  if (data.length < HEADER_LEN) throw new ChainlinkDecodeError('Truncated', `got ${data.length} bytes, need ≥ ${HEADER_LEN}`);
  for (let i = 0; i < 8; i++) {
    if (data[i] !== TRANSMISSIONS_DISCRIMINATOR[i]) throw new ChainlinkDecodeError('BadDiscriminator', 'not a Transmissions account');
  }
  const version = data[8]!;
  if (version !== TRANSMISSIONS_VERSION) throw new ChainlinkDecodeError('BadVersion', `version ${version}, need ${TRANSMISSIONS_VERSION}`);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const descBytes = data.subarray(106, 138);
  let end = descBytes.length;
  while (end > 0 && descBytes[end - 1] === 0) end--;
  const description = new TextDecoder().decode(descBytes.subarray(0, end));
  const decimals = data[138]!;
  const latestRoundId = view.getUint32(143, true);
  const liveLength = view.getUint32(148, true);
  const liveCursor = view.getUint32(152, true);
  if (liveLength === 0) throw new ChainlinkDecodeError('BadRing', 'live_length is 0');
  if (liveCursor >= liveLength) throw new ChainlinkDecodeError('BadRing', `live_cursor ${liveCursor} ≥ live_length ${liveLength}`);
  const need = HEADER_LEN + liveLength * TRANSMISSION_LEN;
  if (data.length < need) throw new ChainlinkDecodeError('Truncated', `got ${data.length} bytes, the live ring needs ${need}`);
  let latest: Transmission | null = null;
  if (latestRoundId !== 0) {
    const i = (liveCursor + liveLength - 1) % liveLength;
    const o = HEADER_LEN + i * TRANSMISSION_LEN;
    const lo = view.getBigUint64(o + 16, true);
    const hi = view.getBigInt64(o + 24, true);
    latest = { slot: view.getBigUint64(o, true), timestamp: view.getUint32(o + 8, true), answer: (hi << 64n) | lo };
  }
  return { version, state: data[9]!, description, decimals, latestRoundId, liveLength, liveCursor, latest };
}

/** The 32 bytes of a price account as lowercase hex: a Chainlink TurboFeed's `feed_id`. */
export function accountFeedId(account: PublicKey | string): string {
  const key = typeof account === 'string' ? new PublicKey(account) : account;
  return Buffer.from(key.toBytes()).toString('hex');
}

/** A feed (or a round, which copies both at open) reads Chainlink iff its feed_id is its price account's bytes. */
export function isChainlinkFeed(feedIdHex: string, priceAccount: PublicKey | string): boolean {
  return feedIdHex.toLowerCase() === accountFeedId(priceAccount);
}

/**
 * The latest transmission as the program reads it, in the keeper's PriceUpdate shape: feedId = the account's bytes,
 * Full, conf 0, exponent −decimals, publishTime = timestamp (other fields 0). Throws ChainlinkDecodeError.
 */
export function chainlinkPriceUpdate(account: PublicKey | string, data: Uint8Array): PriceUpdate {
  const t = decodeTransmissions(data);
  if (!t.latest) throw new ChainlinkDecodeError('NoRound', 'latest_round_id is 0: no transmission yet');
  const { answer, timestamp, slot } = t.latest;
  if (answer < I64_MIN || answer > I64_MAX) throw new ChainlinkDecodeError('AnswerOverflow', `answer ${answer} does not fit i64`);
  return {
    writeAuthority: new Uint8Array(32),
    verification: { level: 'full' },
    feedId: accountFeedId(account),
    price: answer,
    conf: 0n,
    exponent: -t.decimals,
    publishTime: timestamp,
    prevPublishTime: 0,
    emaPrice: 0n,
    emaConf: 0n,
    postedSlot: slot,
  };
}
