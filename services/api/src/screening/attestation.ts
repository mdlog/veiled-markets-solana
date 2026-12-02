// Screening attestation (ARCHITECTURE.md §7 A1, CONTRACT):
//   message = "veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8     (57 bytes)
// signed with Ed25519 by the screening key whose public half is Config.screening_signer. The deposit (and, for A3,
// the WITHDRAW relay) carries an Ed25519 program instruction with exactly this message right before the Veiled
// instruction; the program checks it through the instructions sysvar.
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { Ed25519Program, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { i64le } from '../util/bytes.js';

export const SCREEN_DOMAIN = new TextEncoder().encode('veiled-screen-v1');
export const ATTESTATION_MESSAGE_LEN = SCREEN_DOMAIN.length + 32 + 8 + 1;

export function attestationMessage(address: PublicKey, expiresAt: number, cluster: number): Uint8Array {
  if (!Number.isSafeInteger(expiresAt)) throw new RangeError('expiresAt must be an integer');
  if (cluster < 0 || cluster > 255) throw new RangeError('cluster must be a u8');
  const out = new Uint8Array(ATTESTATION_MESSAGE_LEN);
  out.set(SCREEN_DOMAIN, 0);
  out.set(address.toBytes(), SCREEN_DOMAIN.length);
  out.set(i64le(BigInt(expiresAt)), SCREEN_DOMAIN.length + 32);
  out[ATTESTATION_MESSAGE_LEN - 1] = cluster;
  return out;
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');

/** Ed25519 signer held in memory as a KeyObject; the raw secret is not kept around as a string. */
export class ScreeningSigner {
  readonly publicKey: PublicKey;
  private readonly key: KeyObject;
  private readonly pub: KeyObject;

  constructor(secretKey64: Uint8Array) {
    if (secretKey64.length !== 64) throw new Error('screening key must be 64 bytes (seed || public key)');
    const seed = secretKey64.subarray(0, 32);
    const pubBytes = secretKey64.subarray(32);
    this.key = createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: b64url(seed), x: b64url(pubBytes) }, format: 'jwk' });
    this.pub = createPublicKey(this.key);
    const derived = this.pub.export({ format: 'jwk' }).x as string;
    if (derived !== b64url(pubBytes)) throw new Error('screening key: public half does not match the seed');
    this.publicKey = new PublicKey(pubBytes);
  }

  sign(message: Uint8Array): Uint8Array {
    return new Uint8Array(sign(null, message, this.key));
  }

  verify(message: Uint8Array, signature: Uint8Array): boolean {
    return verify(null, message, this.pub, signature);
  }
}

export interface Attestation {
  address: PublicKey;
  expiresAt: number;
  cluster: number;
  message: Uint8Array;
  signature: Uint8Array;
  signer: PublicKey;
}

export function attest(signer: ScreeningSigner, address: PublicKey, expiresAt: number, cluster: number): Attestation {
  const message = attestationMessage(address, expiresAt, cluster);
  return { address, expiresAt, cluster, message, signature: signer.sign(message), signer: signer.publicKey };
}

/** Verifies an attestation the way the program does (signature, signer, message fields, expiry). */
export function verifyAttestation(
  a: { address: PublicKey; expiresAt: number; cluster: number; signature: Uint8Array },
  signerPubkey: PublicKey,
  nowSec: number,
): boolean {
  if (a.expiresAt < nowSec) return false;
  const msg = attestationMessage(a.address, a.expiresAt, a.cluster);
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64url(signerPubkey.toBytes()) }, format: 'jwk' });
  try {
    return verify(null, msg, pub, a.signature);
  } catch {
    return false;
  }
}

/** The Ed25519 program instruction that must sit immediately before `deposit` / a WITHDRAW `transact`. */
export function attestationInstruction(a: Attestation): TransactionInstruction {
  return Ed25519Program.createInstructionWithPublicKey({
    publicKey: a.signer.toBytes(),
    message: a.message,
    signature: a.signature,
  });
}
