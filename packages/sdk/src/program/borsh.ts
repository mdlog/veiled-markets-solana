// Minimal Borsh writer/reader for the veiled program's instruction arguments, accounts and events.
// Checked against @anchor-lang/core's coder over the same IDL in test/program.test.ts.
import { type PublicKeyLike, pubkeyBytes } from '../bytes.js';

const U64_MAX = (1n << 64n) - 1n;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

export class Writer {
  private parts: Uint8Array[] = [];
  private n = 0;

  private push(b: Uint8Array): this {
    this.parts.push(b);
    this.n += b.length;
    return this;
  }
  u8(x: number): this {
    if (!Number.isInteger(x) || x < 0 || x > 255) throw new RangeError(`u8 out of range: ${x}`);
    return this.push(Uint8Array.of(x));
  }
  bool(x: boolean): this {
    return this.u8(x ? 1 : 0);
  }
  u16(x: number): this {
    if (!Number.isInteger(x) || x < 0 || x > 0xffff) throw new RangeError(`u16 out of range: ${x}`);
    return this.push(Uint8Array.of(x & 0xff, x >> 8));
  }
  u32(x: number): this {
    if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) throw new RangeError(`u32 out of range: ${x}`);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, x, true);
    return this.push(b);
  }
  u64(x: bigint): this {
    if (typeof x !== 'bigint' || x < 0n || x > U64_MAX) throw new RangeError(`u64 out of range: ${x}`);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, x, true);
    return this.push(b);
  }
  i64(x: bigint): this {
    if (typeof x !== 'bigint' || x < I64_MIN || x > I64_MAX) throw new RangeError(`i64 out of range: ${x}`);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, x, true);
    return this.push(b);
  }
  fixed(b: Uint8Array, len: number, what = 'bytes'): this {
    if (b.length !== len) throw new RangeError(`${what} must be ${len} bytes, got ${b.length}`);
    return this.push(b.slice());
  }
  pubkey(k: PublicKeyLike): this {
    return this.push(pubkeyBytes(k).slice());
  }
  bytes(b: Uint8Array): this {
    return this.u32(b.length).push(b.slice());
  }
  string(s: string): this {
    return this.bytes(new TextEncoder().encode(s));
  }
  option<T>(v: T | null | undefined, f: (w: this, v: T) => void): this {
    if (v === null || v === undefined) return this.u8(0);
    this.u8(1);
    f(this, v);
    return this;
  }
  raw(b: Uint8Array): this {
    return this.push(b.slice());
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.n);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

export class Reader {
  private o = 0;
  private readonly v: DataView;
  constructor(private readonly b: Uint8Array, offset = 0) {
    this.v = new DataView(b.buffer, b.byteOffset, b.length);
    this.o = offset;
  }
  private need(n: number) {
    if (this.o + n > this.b.length) throw new RangeError('buffer too short');
  }
  get offset(): number {
    return this.o;
  }
  u8(): number {
    this.need(1);
    return this.b[this.o++] as number;
  }
  bool(): boolean {
    const x = this.u8();
    if (x > 1) throw new RangeError('bad bool');
    return x === 1;
  }
  u16(): number {
    this.need(2);
    const x = this.v.getUint16(this.o, true);
    this.o += 2;
    return x;
  }
  u32(): number {
    this.need(4);
    const x = this.v.getUint32(this.o, true);
    this.o += 4;
    return x;
  }
  u64(): bigint {
    this.need(8);
    const x = this.v.getBigUint64(this.o, true);
    this.o += 8;
    return x;
  }
  i64(): bigint {
    this.need(8);
    const x = this.v.getBigInt64(this.o, true);
    this.o += 8;
    return x;
  }
  fixed(n: number): Uint8Array {
    this.need(n);
    const x = this.b.slice(this.o, this.o + n);
    this.o += n;
    return x;
  }
  bytes(): Uint8Array {
    return this.fixed(this.u32());
  }
  string(): string {
    return new TextDecoder().decode(this.bytes());
  }
  /** Borsh Option<T>: 0 = None (undefined), 1 = Some. */
  option<T>(f: (r: Reader) => T): T | undefined {
    const tag = this.u8();
    if (tag > 1) throw new RangeError('bad option tag');
    return tag === 1 ? f(this) : undefined;
  }
}
