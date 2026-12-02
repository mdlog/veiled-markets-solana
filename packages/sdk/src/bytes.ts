// Byte, field and pubkey helpers shared by every module. No platform dependencies: runs in browsers, Web Workers
// and Node 22 alike.

/** BN254 scalar field r (circuit field, Poseidon inputs and outputs). */
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
/** BN254 base field q (curve coordinates; used to negate proof point A). */
export const BASE_FIELD = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

/** A 32-byte Solana public key: raw bytes, a base58 string, or anything with `toBytes()` (web3.js PublicKey). */
export type PublicKeyLike = Uint8Array | string | { toBytes(): Uint8Array };

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

/** Big-endian, fixed length; throws if the value is negative or does not fit. */
export function bigIntToBytes(value: bigint, length = 32): Uint8Array {
  if (value < 0n) throw new RangeError('negative value');
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new RangeError(`value does not fit ${length} bytes`);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/** Accepts optional `0x`; throws on odd length or non-hex characters. */
export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) throw new Error('invalid hex string');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** A field element as 32 bytes big-endian hex (the API and fixture encoding). */
export const fieldToHex = (x: bigint): string => bytesToHex(bigIntToBytes(x));
export const hexToField = (hex: string): bigint => assertField(bytesToBigInt(hexToBytes(hex)));

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}

const U64_MAX = (1n << 64n) - 1n;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

export function u64ToLeBytes(value: bigint): Uint8Array {
  if (value < 0n || value > U64_MAX) throw new RangeError('u64 out of range');
  const out = new Uint8Array(8);
  let v = value;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function i64ToLeBytes(value: bigint): Uint8Array {
  if (value < I64_MIN || value > I64_MAX) throw new RangeError('i64 out of range');
  return u64ToLeBytes(value < 0n ? value + (1n << 64n) : value);
}

export function leBytesToU64(bytes: Uint8Array, offset = 0): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[offset + i] ?? 0);
  return v;
}

export function u16ToLeBytes(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError('u16 out of range');
  return new Uint8Array([value & 0xff, value >> 8]);
}

/** Throws unless 0 <= x < r. */
export function assertField(x: bigint, what = 'value'): bigint {
  if (x < 0n || x >= FIELD) throw new RangeError(`${what} is not a BN254 field element`);
  return x;
}

/** Big-endian integer mod r (ARCHITECTURE §3 `field(x)`). */
export const fieldFromBytes = (bytes: Uint8Array): bigint => bytesToBigInt(bytes) % FIELD;

/** Cryptographically secure random bytes (Web Crypto: browsers, workers, Node >= 19). */
export function randomBytes(length: number): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues<T extends ArrayBufferView>(a: T): T } }).crypto;
  if (!c?.getRandomValues) throw new Error('no secure random source (globalThis.crypto.getRandomValues)');
  return c.getRandomValues(new Uint8Array(length));
}

/** A uniformly random field element (64 random bytes reduced mod r; bias < 2^-250). */
export const randomField = (): bigint => fieldFromBytes(randomBytes(64));

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes: Uint8Array): string {
  let n = bytesToBigInt(bytes);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error('invalid base58 string');
    n = n * 58n + BigInt(i);
  }
  const body: number[] = [];
  while (n > 0n) {
    body.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  return concatBytes(new Uint8Array(zeros), Uint8Array.from(body));
}

/** The 32 raw bytes of a public key. */
export function pubkeyBytes(key: PublicKeyLike): Uint8Array {
  const bytes = typeof key === 'string' ? base58Decode(key) : key instanceof Uint8Array ? key : key.toBytes();
  if (bytes.length !== 32) throw new Error('a Solana public key is 32 bytes');
  return bytes;
}

/** Parses a decimal/hex string, number or bigint to bigint (numbers must be safe integers). */
export function toBigInt(x: bigint | number | string): bigint {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') {
    if (!Number.isSafeInteger(x)) throw new RangeError('unsafe integer; pass a bigint or a string');
    return BigInt(x);
  }
  return BigInt(x);
}
