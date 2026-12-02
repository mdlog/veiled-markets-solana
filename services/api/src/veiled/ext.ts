// The proof statement the relayer checks before it spends anything: the same Groth16 statement the program
// verifies, rebuilt from the request exactly as the program rebuilds it (kind/asset/sub from action + market
// record, never from the caller). extDataHash (§6), origin (§3) and verification come from @veiled/sdk (A);
// this file only adapts them. Cross-checked against circuits/fixtures/v2.json in test/ext.test.ts.
import { readFileSync } from 'node:fs';
import type { PublicKey } from '@solana/web3.js';
import { extDataHash as sdkExtDataHash, origin, terminateProver, verifySpendProof, type ExtFields, type VerificationKey } from '../sdk.js';

export { encodeExt, proofFrom128, proofFrom256, proof256To128 } from '../sdk.js';
export type { ExtFields };

export const FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export const extDataHash = (f: ExtFields): bigint => sdkExtDataHash(f);
export const originOf = (pubkey: PublicKey): bigint => origin(pubkey.toBytes());
export const be32ToBig = (b: Uint8Array): bigint => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));

export interface SpendStatement {
  root: bigint;
  nf1: bigint;
  nf2: bigint;
  changeCommitment: bigint;
  kind: bigint;
  asset: bigint;
  sub: bigint;
  outAmount: bigint;
  extDataHash: bigint;
  mintOwnerBlind: bigint;
  revealOrigin: bigint;
  originOut: bigint;
}

/** Public signals in the order of §4. */
export function publicSignals(s: SpendStatement): bigint[] {
  return [s.root, s.nf1, s.nf2, s.changeCommitment, s.kind, s.asset, s.sub, s.outAmount, s.extDataHash, s.mintOwnerBlind, s.revealOrigin, s.originOut];
}

/** Groth16 verification with the spend_v2 key (circuits/build/verification_key.json). */
export class ProofVerifier {
  constructor(readonly vk: VerificationKey & { veiled_setup?: string }) {
    if (vk.nPublic !== 12) throw new Error(`verification key has ${vk.nPublic} public inputs, expected 12 (spend_v2)`);
  }

  static fromFile(path: string): ProofVerifier {
    return new ProofVerifier(JSON.parse(readFileSync(path, 'utf8')));
  }

  get setup(): string | undefined {
    return this.vk.veiled_setup;
  }

  /**
   * `proof`: the program's bytes, 128 (compressed A ‖ B ‖ C; the SDK decompresses it with proofFrom128) or 256
   * (uncompressed, earlier builds). An invalid point is false, never a throw.
   */
  async verify(proof: Uint8Array, statement: SpendStatement): Promise<boolean> {
    try {
      return (await verifySpendProof(this.vk, publicSignals(statement), proof)) === true;
    } catch {
      return false;
    }
  }
}

/** Stops snarkjs' curve worker threads (lets a short-lived process or a test file exit). */
export const stopProofWorkers = terminateProver;
