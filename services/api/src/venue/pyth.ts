// Pyth `PriceUpdateV2` accounts (the pull oracle's receiver program), parsed as `solana/crates/veiled-pyth` parses them
// for the turbo rounds: an Anchor account, `write_authority`, the verification level (0 Partial + its signature count,
// 1 Full), then the price message in pythnet-sdk field order and the posted slot. Little-endian throughout. Feeds,
// freshness and verification strength are not judged here: the venue program does that when it opens or settles a
// round; the API only shows the latest price.
import { hex } from '../util/bytes.js';

/** `sha256("account:PriceUpdateV2")[..8]`. */
export const PYTH_PRICE_UPDATE_DISCRIMINATOR = Uint8Array.from([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);
/** A Full update is 133 bytes; accounts are allocated at 134 (the Partial size). */
const FULL_LEN = 133;
const PARTIAL_LEN = 134;

export interface PythPrice {
  /** 64 hex. */
  feedId: string;
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: number;
  prevPublishTime: number;
  emaPrice: bigint;
  emaConf: bigint;
  postedSlot: bigint;
  /** Full: verified by every guardian signature; Partial: by some (the venue refuses Partial prices). */
  verification: 'full' | 'partial';
}

export class PythParseError extends Error {}

/** Parses raw `PriceUpdateV2` account data. Throws `PythParseError` on another layout. */
export function parsePriceUpdate(data: Uint8Array): PythPrice {
  if (data.length < FULL_LEN) throw new PythParseError(`a PriceUpdateV2 is at least ${FULL_LEN} bytes, got ${data.length}`);
  for (let i = 0; i < 8; i++) if (data[i] !== PYTH_PRICE_UPDATE_DISCRIMINATOR[i]) throw new PythParseError('not a PriceUpdateV2 account');
  const tag = data[40];
  if (tag !== 0 && tag !== 1) throw new PythParseError(`unknown verification level ${tag}`);
  if (tag === 0 && data.length < PARTIAL_LEN) throw new PythParseError(`a partial PriceUpdateV2 is ${PARTIAL_LEN} bytes`);
  // Partial carries its signature count at 41, so the message starts one byte later.
  const m = tag === 0 ? 42 : 41;
  const v = new DataView(data.buffer, data.byteOffset, data.length);
  return {
    feedId: hex(data.slice(m, m + 32)),
    price: v.getBigInt64(m + 32, true),
    conf: v.getBigUint64(m + 40, true),
    expo: v.getInt32(m + 48, true),
    publishTime: Number(v.getBigInt64(m + 52, true)),
    prevPublishTime: Number(v.getBigInt64(m + 60, true)),
    emaPrice: v.getBigInt64(m + 68, true),
    emaConf: v.getBigUint64(m + 76, true),
    postedSlot: v.getBigUint64(m + 84, true),
    verification: tag === 1 ? 'full' : 'partial',
  };
}

/** `price × 10^expo` as a decimal string, exact (no float): 210450321 with expo −8 → "2.10450321". */
export function scaledPrice(price: bigint, expo: number): string {
  const neg = price < 0n;
  const digits = (neg ? -price : price).toString();
  let out: string;
  if (expo >= 0) out = digits + '0'.repeat(expo);
  else {
    const k = -expo;
    const padded = digits.padStart(k + 1, '0');
    out = `${padded.slice(0, padded.length - k)}.${padded.slice(padded.length - k)}`.replace(/\.?0+$/, '');
  }
  return neg ? `-${out}` : out;
}
