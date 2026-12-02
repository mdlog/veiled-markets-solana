// Note scheme v2 (ARCHITECTURE §3):
//   sk         = field(sha256(walletSignature(KEY_MESSAGE)))      pk = P(sk)
//   origin     = P(hi128(walletPubkey), lo128(walletPubkey))
//   inner      = P(pk, blinding)                                  ownerBlind = P(inner, origin)
//   commitment = P(kind, asset, sub, amount, ownerBlind)          nullifier  = P(sk, commitment)
//   memoKey    = HKDF-SHA256(ikm = sha256(walletSignature), salt = "veiled", info = "memo-v2", 32)
// P = Poseidon with circomlib parameters (poseidon-lite), identical to the circuit and the sol_poseidon syscall.
import { ed25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { poseidon1, poseidon2, poseidon5 } from 'poseidon-lite';
import {
  type PublicKeyLike, assertField, bytesToBigInt, fieldFromBytes, pubkeyBytes, randomField,
} from './bytes.js';
import { KEY_MESSAGE } from './constants.js';

export interface NoteKeys {
  /** Spending key: never leaves the device. */
  sk: bigint;
  /** P(sk). */
  pk: bigint;
  /** 32-byte AES-256-GCM key for memos (also the viewing key for disclosure). */
  memoKey: Uint8Array;
}

/** A note's public parts and owner field. */
export interface Note {
  kind: number;
  asset: bigint;
  sub: number;
  amount: bigint;
  ownerBlind: bigint;
}

/** UTF-8 bytes of KEY_MESSAGE: pass these to the wallet's `signMessage`. */
export const keyMessageBytes = (): Uint8Array => new TextEncoder().encode(KEY_MESSAGE);

/**
 * Note keys from the wallet's ed25519 signature over KEY_MESSAGE. ed25519 signatures are deterministic, so the same
 * wallet derives the same keys in any browser. Check the signature with `verifyKeySignature` first: a wallet that
 * returns something else (or signs non-deterministically) would derive keys that cannot be recovered.
 */
export function deriveKeys(signature: Uint8Array): NoteKeys {
  if (signature.length !== 64) throw new Error('expected a 64-byte ed25519 signature');
  const ikm = sha256(signature);
  const sk = fieldFromBytes(ikm);
  if (sk === 0n) throw new Error('degenerate key');
  const memoKey = hkdf(sha256, ikm, new TextEncoder().encode('veiled'), new TextEncoder().encode('memo-v2'), 32);
  return { sk, pk: pkOf(sk), memoKey };
}

/** True when `signature` is the wallet `pubkey`'s valid ed25519 signature over KEY_MESSAGE. */
export function verifyKeySignature(pubkey: PublicKeyLike, signature: Uint8Array): boolean {
  try {
    return ed25519.verify(signature, keyMessageBytes(), pubkeyBytes(pubkey));
  } catch {
    return false;
  }
}

export const pkOf = (sk: bigint): bigint => poseidon1([assertField(sk, 'sk')]);

/** origin = P(hi128, lo128) of the wallet's 32-byte public key (big-endian halves). */
export function origin(pubkey: PublicKeyLike): bigint {
  const b = pubkeyBytes(pubkey);
  return poseidon2([bytesToBigInt(b.subarray(0, 16)), bytesToBigInt(b.subarray(16, 32))]);
}

/** inner = P(pk, blinding): what `deposit(amount, inner, memo)` takes; the program adds the depositor's origin. */
export const inner = (pk: bigint, blinding: bigint): bigint =>
  poseidon2([assertField(pk, 'pk'), assertField(blinding, 'blinding')]);

export const ownerBlind = (innerValue: bigint, originValue: bigint): bigint =>
  poseidon2([assertField(innerValue, 'inner'), assertField(originValue, 'origin')]);

/** Owner field of a note of (pk, blinding) deposited from the wallet with `originValue`. */
export const ownerBlindFor = (pk: bigint, blinding: bigint, originValue: bigint): bigint =>
  ownerBlind(inner(pk, blinding), originValue);

const U64_MAX = (1n << 64n) - 1n;

export function commitment(note: Note): bigint {
  if (!Number.isInteger(note.kind) || note.kind < 0 || note.kind > 255) throw new RangeError('kind');
  if (!Number.isInteger(note.sub) || note.sub < 0 || note.sub > 255) throw new RangeError('sub');
  if (note.asset < 0n || note.asset > U64_MAX) throw new RangeError('asset must be a u64');
  if (note.amount < 0n || note.amount > U64_MAX) throw new RangeError('amount must be a u64');
  return poseidon5([BigInt(note.kind), note.asset, BigInt(note.sub), note.amount, assertField(note.ownerBlind, 'ownerBlind')]);
}

export const nullifier = (sk: bigint, commitmentValue: bigint): bigint =>
  poseidon2([assertField(sk, 'sk'), assertField(commitmentValue, 'commitment')]);

/** A fresh random blinding (field element). */
export const randomBlinding = (): bigint => randomField();
