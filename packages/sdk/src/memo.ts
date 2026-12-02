// Encrypted note memos (ARCHITECTURE §3). One per leaf, opaque on chain:
//   memo      = iv(12) || AES-256-GCM(memoKey, plaintext) || tag(16)          (79 bytes)
//   plaintext = version u8 (=2) || kind u8 || asset u64 LE || sub u8 || amount u64 LE || blinding 32 BE
// A minted note's amount is unknown when proving: its memo says 0 and the amount comes from the `Leaves` event.
import { gcm } from '@noble/ciphers/aes';
import { bigIntToBytes, bytesToBigInt, concatBytes, leBytesToU64, randomBytes, u64ToLeBytes } from './bytes.js';
import { MEMO_BYTES, MEMO_PLAINTEXT_BYTES, MEMO_VERSION } from './constants.js';

export interface MemoPlain {
  kind: number;
  asset: bigint;
  sub: number;
  /** 0 for a note the program mints (amount from the Leaves event). */
  amount: bigint;
  blinding: bigint;
}

export interface EncryptMemoOptions {
  /**
   * Fixed 12-byte IV. Tests and fixtures only: reusing an IV with the same key breaks AES-GCM. Omit it in
   * production (a fresh random IV is drawn).
   */
  iv?: Uint8Array;
}

function checkKey(memoKey: Uint8Array) {
  if (memoKey.length !== 32) throw new Error('memo key must be 32 bytes');
}

export function encodeMemoPlaintext(plain: MemoPlain): Uint8Array {
  if (!Number.isInteger(plain.kind) || plain.kind < 0 || plain.kind > 255) throw new RangeError('kind');
  if (!Number.isInteger(plain.sub) || plain.sub < 0 || plain.sub > 255) throw new RangeError('sub');
  return concatBytes(
    new Uint8Array([MEMO_VERSION, plain.kind]),
    u64ToLeBytes(plain.asset),
    new Uint8Array([plain.sub]),
    u64ToLeBytes(plain.amount),
    bigIntToBytes(plain.blinding, 32),
  );
}

export function decodeMemoPlaintext(p: Uint8Array): MemoPlain | null {
  if (p.length !== MEMO_PLAINTEXT_BYTES || p[0] !== MEMO_VERSION) return null;
  return {
    kind: p[1] ?? 0,
    asset: leBytesToU64(p, 2),
    sub: p[10] ?? 0,
    amount: leBytesToU64(p, 11),
    blinding: bytesToBigInt(p.subarray(19, 51)),
  };
}

export function encryptMemo(memoKey: Uint8Array, plain: MemoPlain, opts: EncryptMemoOptions = {}): Uint8Array {
  checkKey(memoKey);
  const iv = opts.iv ?? randomBytes(12);
  if (iv.length !== 12) throw new Error('memo IV must be 12 bytes');
  const sealed = gcm(memoKey, iv).encrypt(encodeMemoPlaintext(plain));
  return concatBytes(iv, sealed);
}

/** The memo's note if `memoKey` sealed it, else null (wrong key, other version, tampered or malformed). */
export function decryptMemo(memoKey: Uint8Array, bytes: Uint8Array): MemoPlain | null {
  checkKey(memoKey);
  if (bytes.length !== MEMO_BYTES) return null;
  try {
    return decodeMemoPlaintext(gcm(memoKey, bytes.subarray(0, 12)).decrypt(bytes.subarray(12)));
  } catch {
    return null;
  }
}
