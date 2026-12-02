// Screening attestations (ARCHITECTURE §7 A1/A3): the Ed25519 program instruction that must sit immediately before
// `deposit` (subject = depositor) or a WITHDRAW `transact` (subject = recipient).
import { TransactionInstruction } from '@solana/web3.js';
import { type PublicKeyLike, concatBytes, i64ToLeBytes, pubkeyBytes } from '../bytes.js';
import { ED25519_PROGRAM_ID, SCREEN_DOMAIN } from './constants.js';
import { pk } from './pda.js';

/** The signed message: "veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8 (57 bytes). */
export function screenMessage(subject: PublicKeyLike, expiresAt: bigint, cluster: number): Uint8Array {
  if (!Number.isInteger(cluster) || cluster < 0 || cluster > 255) throw new RangeError('cluster must be a u8');
  return concatBytes(new TextEncoder().encode(SCREEN_DOMAIN), pubkeyBytes(subject), i64ToLeBytes(expiresAt), Uint8Array.of(cluster));
}

export interface Attestation {
  /** The screening signer (Config.screening_signer). */
  signer: PublicKeyLike;
  /** 64-byte Ed25519 signature over screenMessage(subject, expiresAt, cluster) (from GET /v1/screen). */
  signature: Uint8Array;
  subject: PublicKeyLike;
  expiresAt: bigint;
  cluster: number;
}

/**
 * Ed25519 program instruction with one signature whose public key, signature and message all live inside this
 * instruction (offset instruction index u16::MAX), the only layout the program accepts.
 */
export function screeningInstruction(a: Attestation): TransactionInstruction {
  if (a.signature.length !== 64) throw new RangeError('signature must be 64 bytes');
  const msg = screenMessage(a.subject, a.expiresAt, a.cluster);
  const pkOff = 16;
  const sigOff = 48;
  const msgOff = 112;
  const head = new Uint8Array(16);
  const v = new DataView(head.buffer);
  head[0] = 1;
  [sigOff, 0xffff, pkOff, 0xffff, msgOff, msg.length, 0xffff].forEach((x, i) => v.setUint16(2 + 2 * i, x, true));
  const data = concatBytes(head, pubkeyBytes(a.signer), a.signature, msg);
  return new TransactionInstruction({ programId: pk(ED25519_PROGRAM_ID), keys: [], data: Buffer.from(data) });
}
