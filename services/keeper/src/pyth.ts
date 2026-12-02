// A decoder for Pyth `PriceUpdateV2` account data: the TypeScript twin of `solana/crates/veiled-pyth` (parse.rs),
// limited to what the keeper reads. Layout (pyth-solana-receiver-sdk v2.0.0, Borsh, little-endian):
//
//   0   discriminator [8]          sha256("account:PriceUpdateV2")[..8]
//   8   write_authority [32]
//   40  verification tag u8        0 = Partial (then num_signatures u8 at 41), 1 = Full
//   m   feed_id [32]               m = 41 (Full) or 42 (Partial)
//   m+32 price i64 · m+40 conf u64 · m+48 exponent i32 · m+52 publish_time i64 · m+60 prev_publish_time i64
//   m+68 ema_price i64 · m+76 ema_conf u64 · m+84 posted_slot u64
//
// Accounts on chain are 134 bytes; a Full update leaves the last byte unused, so 133 or 134 bytes parse under Full
// and 134 are required under Partial. Like the crate, this never checks the account's owner or identity: callers
// compare the owner with PYTH_RECEIVER and the address with the configured price account.

/** Owner of every `PriceUpdateV2` account (the Pyth push-oracle receiver). */
export const PYTH_RECEIVER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
/** `sha256("account:PriceUpdateV2")[..8]` (veiled-pyth `DISCRIMINATOR`). */
export const PRICE_UPDATE_DISCRIMINATOR = Uint8Array.of(0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd);
export const FULL_LEN = 133;
export const PARTIAL_LEN = 134;

export type PythErrorCode = 'Truncated' | 'BadDiscriminator' | 'UnknownVerificationLevel' | 'BadPublishTime';

export class PythDecodeError extends Error {
  constructor(readonly code: PythErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'PythDecodeError';
  }
}

export type Verification = { level: 'full' } | { level: 'partial'; numSignatures: number };

export interface PriceUpdate {
  writeAuthority: Uint8Array;
  verification: Verification;
  /** 32-byte feed id, lowercase hex without 0x. */
  feedId: string;
  price: bigint;
  conf: bigint;
  exponent: number;
  /** Unix seconds. */
  publishTime: number;
  prevPublishTime: number;
  emaPrice: bigint;
  emaConf: bigint;
  postedSlot: bigint;
}

const hex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');

/** Unix seconds as a JS number; anything outside ±2^53 is not a time this keeper can reason about. */
function seconds(v: bigint, field: string): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new PythDecodeError('BadPublishTime', `${field} ${v} is not a safe integer`);
  }
  return Number(v);
}

/** Parses raw `PriceUpdateV2` account data (veiled-pyth `parse`). Throws PythDecodeError. */
export function decodePriceUpdate(data: Uint8Array): PriceUpdate {
  if (data.length < FULL_LEN) throw new PythDecodeError('Truncated', `got ${data.length} bytes`);
  for (let i = 0; i < 8; i++) {
    if (data[i] !== PRICE_UPDATE_DISCRIMINATOR[i]) throw new PythDecodeError('BadDiscriminator', 'not a PriceUpdateV2 account');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = data[40]!;
  let verification: Verification;
  if (tag === 0) {
    if (data.length < PARTIAL_LEN) throw new PythDecodeError('Truncated', `got ${data.length} bytes under Partial`);
    verification = { level: 'partial', numSignatures: data[41]! };
  } else if (tag === 1) {
    verification = { level: 'full' };
  } else {
    throw new PythDecodeError('UnknownVerificationLevel', `tag ${tag}`);
  }
  const m = verification.level === 'partial' ? 42 : 41;
  return {
    writeAuthority: data.slice(8, 40),
    verification,
    feedId: hex(data.subarray(m, m + 32)),
    price: view.getBigInt64(m + 32, true),
    conf: view.getBigUint64(m + 40, true),
    exponent: view.getInt32(m + 48, true),
    publishTime: seconds(view.getBigInt64(m + 52, true), 'publish_time'),
    prevPublishTime: seconds(view.getBigInt64(m + 60, true), 'prev_publish_time'),
    emaPrice: view.getBigInt64(m + 68, true),
    emaConf: view.getBigUint64(m + 76, true),
    postedSlot: view.getBigUint64(m + 84, true),
  };
}

export const isFull = (u: PriceUpdate): boolean => u.verification.level === 'full';

/** The program's price rails (turbo/pyth.rs `check_price`): positive, and conf ≤ price / 200. */
export function priceRailsOk(u: Pick<PriceUpdate, 'price' | 'conf'>): boolean {
  return u.price > 0n && u.conf <= u.price / 200n;
}

/** The program's move rail (turbo/pyth.rs `check_move`): |close − baseline| ≤ baseline / 2. */
export function moveRailOk(baseline: bigint, close: bigint): boolean {
  const diff = close > baseline ? close - baseline : baseline - close;
  return baseline > 0n && diff <= baseline / 2n;
}

/** A human price for logs and /health: `price × 10^exponent` as a decimal string. */
export function formatPrice(price: bigint, exponent: number): string {
  if (exponent >= 0) return (price * 10n ** BigInt(exponent)).toString();
  const neg = price < 0n;
  const digits = (neg ? -price : price).toString().padStart(-exponent + 1, '0');
  const cut = digits.length + exponent;
  return `${neg ? '-' : ''}${digits.slice(0, cut)}.${digits.slice(cut)}`;
}
