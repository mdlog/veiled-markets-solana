// Not part of the package's public API. BN254 point compression exactly as Solana's alt_bn128 compression syscalls
// (solana-bn254 3.2 `alt_bn128_g{1,2}_{compress,decompress}_be`, which groth16-solana 0.3.1's `decompress_g1/_g2`
// call) encode it: arkworks' compressed form with every 32-byte field element big-endian.
//   G1 (32 B): x, big-endian; byte 0 |= 0x80 when y is the larger of (y, -y) as integers.
//   G2 (64 B): x.c1 || x.c0, big-endian; byte 0 |= 0x80 when y is the larger of (y, -y) in arkworks' Fq2 order
//              (compare c1, then c0).
//   0x40 in byte 0 is arkworks' point-at-infinity flag; all-zero bytes are the syscall's identity.
// Decompression refuses x >= q and any x with no point on the curve (as the syscall does).
import { BASE_FIELD, bigIntToBytes, bytesToBigInt } from '../bytes.js';

const Q = BASE_FIELD;
const mod = (a: bigint): bigint => ((a % Q) + Q) % Q;

function fpow(base: bigint, exp: bigint): bigint {
  let r = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % Q;
    b = (b * b) % Q;
    e >>= 1n;
  }
  return r;
}

/** sqrt in Fq (q ≡ 3 mod 4), or null. */
function fsqrt(a: bigint): bigint | null {
  const r = fpow(a, (Q + 1n) / 4n);
  return (r * r) % Q === mod(a) ? r : null;
}

type Fp2 = readonly [bigint, bigint]; // c0 + c1·u, u² = −1
const f2 = {
  add: (a: Fp2, b: Fp2): Fp2 => [mod(a[0] + b[0]), mod(a[1] + b[1])],
  mul: (a: Fp2, b: Fp2): Fp2 => [mod(a[0] * b[0] - a[1] * b[1]), mod(a[0] * b[1] + a[1] * b[0])],
  neg: (a: Fp2): Fp2 => [mod(-a[0]), mod(-a[1])],
  eq: (a: Fp2, b: Fp2): boolean => mod(a[0]) === mod(b[0]) && mod(a[1]) === mod(b[1]),
  conj: (a: Fp2): Fp2 => [mod(a[0]), mod(-a[1])],
  inv(a: Fp2): Fp2 {
    const n = fpow(mod(a[0] * a[0] + a[1] * a[1]), Q - 2n);
    return [mod(a[0] * n), mod(-a[1] * n)];
  },
  pow(a: Fp2, exp: bigint): Fp2 {
    let r: Fp2 = [1n, 0n];
    let b = a;
    let e = exp;
    while (e > 0n) {
      if (e & 1n) r = f2.mul(r, b);
      b = f2.mul(b, b);
      e >>= 1n;
    }
    return r;
  },
  /** Square root in Fq2 for q ≡ 3 mod 4 (Adj–Rodríguez-Henríquez, algorithm 9), or null. */
  sqrt(a: Fp2): Fp2 | null {
    if (mod(a[0]) === 0n && mod(a[1]) === 0n) return [0n, 0n];
    const a1 = f2.pow(a, (Q - 3n) / 4n);
    const alpha = f2.mul(f2.mul(a1, a1), a);
    const minusOne: Fp2 = [Q - 1n, 0n];
    if (f2.eq(f2.mul(f2.conj(alpha), alpha), minusOne)) return null;
    const x0 = f2.mul(a1, a);
    const x = f2.eq(alpha, minusOne) ? f2.mul([0n, 1n], x0) : f2.mul(f2.pow(f2.add([1n, 0n], alpha), (Q - 1n) / 2n), x0);
    return f2.eq(f2.mul(x, x), a) ? x : null;
  },
};

const B1 = 3n;
/** b of the twist: 3 / (9 + u). */
const B2: Fp2 = f2.mul([3n, 0n], f2.inv([9n, 1n]));

const fpLarger = (y: bigint): boolean => mod(y) > mod(-y);
const fp2Larger = (y: Fp2): boolean => {
  const c1 = mod(y[1]);
  const n1 = mod(-y[1]);
  return c1 !== n1 ? c1 > n1 : fpLarger(y[0]);
};

const word = (b: Uint8Array, i: number): bigint => bytesToBigInt(b.subarray(i * 32, i * 32 + 32));
const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

function canonical(v: bigint, what: string): bigint {
  if (v >= Q) throw new Error(`${what} is not a canonical field element`);
  return v;
}

/** 64 bytes x || y (big-endian) -> 32 bytes. */
export function compressG1(point: Uint8Array): Uint8Array {
  if (point.length !== 64) throw new Error('G1 point must be 64 bytes');
  if (isZero(point)) return new Uint8Array(32);
  const x = canonical(word(point, 0), 'G1 x');
  const y = canonical(word(point, 1), 'G1 y');
  if (mod(y * y) !== mod(x * x * x + B1)) throw new Error('G1 point is not on the curve');
  const out = bigIntToBytes(x, 32);
  if (fpLarger(y)) out[0] = (out[0] as number) | 0x80;
  return out;
}

/** 32 bytes -> 64 bytes x || y (big-endian). Throws for a non-canonical x or an x with no curve point. */
export function decompressG1(c: Uint8Array): Uint8Array {
  if (c.length !== 32) throw new Error('compressed G1 point must be 32 bytes');
  if (isZero(c)) return new Uint8Array(64);
  const flags = (c[0] as number) & 0xc0;
  if (flags === 0xc0) throw new Error('compressed G1: invalid flags');
  const body = c.slice();
  body[0] = (body[0] as number) & 0x3f;
  const x = canonical(bytesToBigInt(body), 'compressed G1 x');
  if (flags === 0x40) return new Uint8Array(64);
  const y = fsqrt(mod(x * x * x + B1));
  if (y === null) throw new Error('compressed G1 point is not on the curve');
  const larger = fpLarger(y) ? y : mod(-y);
  const smaller = fpLarger(y) ? mod(-y) : y;
  const out = new Uint8Array(64);
  out.set(bigIntToBytes(x, 32), 0);
  out.set(bigIntToBytes(flags === 0x80 ? larger : smaller, 32), 32);
  return out;
}

/** 128 bytes x.c1 || x.c0 || y.c1 || y.c0 (big-endian) -> 64 bytes. */
export function compressG2(point: Uint8Array): Uint8Array {
  if (point.length !== 128) throw new Error('G2 point must be 128 bytes');
  if (isZero(point)) return new Uint8Array(64);
  const x: Fp2 = [canonical(word(point, 1), 'G2 x.c0'), canonical(word(point, 0), 'G2 x.c1')];
  const y: Fp2 = [canonical(word(point, 3), 'G2 y.c0'), canonical(word(point, 2), 'G2 y.c1')];
  if (!f2.eq(f2.mul(y, y), f2.add(f2.mul(f2.mul(x, x), x), B2))) throw new Error('G2 point is not on the curve');
  const out = new Uint8Array(64);
  out.set(bigIntToBytes(x[1], 32), 0);
  out.set(bigIntToBytes(x[0], 32), 32);
  if (fp2Larger(y)) out[0] = (out[0] as number) | 0x80;
  return out;
}

/** 64 bytes -> 128 bytes x.c1 || x.c0 || y.c1 || y.c0 (big-endian). */
export function decompressG2(c: Uint8Array): Uint8Array {
  if (c.length !== 64) throw new Error('compressed G2 point must be 64 bytes');
  if (isZero(c)) return new Uint8Array(128);
  const flags = (c[0] as number) & 0xc0;
  if (flags === 0xc0) throw new Error('compressed G2: invalid flags');
  const hi = c.slice(0, 32);
  hi[0] = (hi[0] as number) & 0x3f;
  const x: Fp2 = [canonical(word(c, 1), 'compressed G2 x.c0'), canonical(bytesToBigInt(hi), 'compressed G2 x.c1')];
  if (flags === 0x40) return new Uint8Array(128);
  const y = f2.sqrt(f2.add(f2.mul(f2.mul(x, x), x), B2));
  if (y === null) throw new Error('compressed G2 point is not on the curve');
  const chosen = fp2Larger(y) === (flags === 0x80) ? y : f2.neg(y);
  const out = new Uint8Array(128);
  out.set(bigIntToBytes(x[1], 32), 0);
  out.set(bigIntToBytes(x[0], 32), 32);
  out.set(bigIntToBytes(mod(chosen[1]), 32), 64);
  out.set(bigIntToBytes(mod(chosen[0]), 32), 96);
  return out;
}
