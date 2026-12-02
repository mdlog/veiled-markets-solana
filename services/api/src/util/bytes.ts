// Byte encodings at the HTTP boundary. Requests accept 0x-hex, plain hex of the exact expected length, or base64;
// responses always use lowercase hex without a prefix.
import { PublicKey } from '@solana/web3.js';

export class InputError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(`${field}: ${message}`);
  }
}

const HEX = /^[0-9a-fA-F]*$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decodes a byte field. `size` = exact length (fixed fields) or undefined with `max` for variable ones. */
export function decodeBytes(field: string, v: unknown, opts: { size?: number; max?: number }): Uint8Array {
  if (typeof v !== 'string') throw new InputError(field, 'must be a string (0x-hex or base64)');
  let out: Buffer | undefined;
  if (v.startsWith('0x')) {
    const h = v.slice(2);
    if (h.length % 2 || !HEX.test(h)) throw new InputError(field, 'invalid hex');
    out = Buffer.from(h, 'hex');
  } else if (v.length % 2 === 0 && HEX.test(v) && (opts.size === undefined || v.length === opts.size * 2)) {
    // Bare hex (what the SDK and the circuit fixtures produce). A base64 string made only of hex digits is not
    // something a client produces for ciphertext; send 0x-hex or base64 to be explicit.
    out = Buffer.from(v, 'hex');
  } else if (v === '') {
    out = Buffer.alloc(0);
  } else {
    if (!B64.test(v) || v.length % 4) throw new InputError(field, 'expected 0x-hex or base64');
    out = Buffer.from(v, 'base64');
  }
  if (opts.size !== undefined && out.length !== opts.size) throw new InputError(field, `must be ${opts.size} bytes (got ${out.length})`);
  if (opts.max !== undefined && out.length > opts.max) throw new InputError(field, `at most ${opts.max} bytes (got ${out.length})`);
  return new Uint8Array(out);
}

export const hex = (b: Uint8Array | number[]): string => Buffer.from(b as Uint8Array).toString('hex');
/** Hex (as `hex` writes it) back to bytes. */
export const unhex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));

export function decodeU64(field: string, v: unknown): bigint {
  const str = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof str !== 'string' || !/^[0-9]{1,20}$/.test(str)) throw new InputError(field, 'must be a decimal u64 string');
  const x = BigInt(str);
  if (x > 0xffff_ffff_ffff_ffffn) throw new InputError(field, 'exceeds u64');
  return x;
}

export function decodeInt(field: string, v: unknown, min: number, max: number): number {
  const x = typeof v === 'string' && /^-?[0-9]+$/.test(v) ? Number(v) : v;
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < min || x > max) throw new InputError(field, `must be an integer in [${min}, ${max}]`);
  return x;
}

export function decodePubkey(field: string, v: unknown): PublicKey {
  if (typeof v !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) throw new InputError(field, 'must be a base58 public key');
  try {
    return new PublicKey(v);
  } catch {
    throw new InputError(field, 'must be a base58 public key');
  }
}

export function isPubkey(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return false;
  try {
    return new PublicKey(v).toBytes().length === 32;
  } catch {
    return false;
  }
}

/** u64 little-endian. */
export function u64le(x: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, x, true);
  return b;
}

export function i64le(x: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, x, true);
  return b;
}
