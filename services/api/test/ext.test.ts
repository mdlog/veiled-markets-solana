import { PublicKey } from '@solana/web3.js';
import { afterAll, describe, expect, it } from 'vitest';
import { encodeExt, extDataHash, originOf, proof256To128, proofFrom128, ProofVerifier, stopProofWorkers, type ExtFields } from '../src/veiled/ext.js';
import { FIX_FEE_RECIPIENT, FIX_MARKET, PROGRAM_ID, VK_PATH, fx } from './helpers/fixtures.js';

const extOf = (t: any): ExtFields => ({
  programId: new PublicKey(PROGRAM_ID),
  cluster: fx.placeholders.cluster,
  action: t.action,
  side: t.side,
  market: t.action === 4 ? null : new PublicKey(FIX_MARKET),
  minOutput: BigInt(t.args.min_output),
  fee: BigInt(t.args.fee),
  feeRecipient: new PublicKey(FIX_FEE_RECIPIENT),
  recipient: t.action === 4 ? new PublicKey(t.args.recipient) : null,
  validUntil: BigInt(t.args.valid_until),
  newMemo: Buffer.from(t.args.new_memo, 'hex'),
  changeMemo: Buffer.from(t.args.change_memo, 'hex'),
});

afterAll(stopProofWorkers);

describe('extDataHash v2 (§6) matches the circuit fixtures', () => {
  for (const [name, t] of Object.entries<any>(fx.transacts)) {
    it(name, () => {
      const f = extOf(t);
      expect(Buffer.from(encodeExt(f)).toString('hex')).toBe(t.ext.preimageHex);
      expect(extDataHash(f).toString()).toBe(t.ext.hash);
      expect(t.publicSignals[8]).toBe(t.ext.hash);
    });
  }
});

describe('origin (§3)', () => {
  it('matches both fixture wallets', () => {
    for (const w of Object.values<any>(fx.wallets)) {
      expect(originOf(new PublicKey(w.pubkey.base58)).toString()).toBe(w.origin);
    }
  });
});

describe('proof format and off-chain Groth16 check', () => {
  const verifier = ProofVerifier.fromFile(VK_PATH);
  it('converts the on-chain 128-byte compressed proof back to the snarkjs proof', () => {
    const t = fx.transacts.BUY;
    expect(t.args.proof).toHaveLength(256);
    const p = proofFrom128(Buffer.from(t.args.proof, 'hex'));
    expect(p.pi_a.slice(0, 2)).toEqual(t.snarkjsProof.pi_a.slice(0, 2));
    expect(p.pi_b.slice(0, 2)).toEqual(t.snarkjsProof.pi_b.slice(0, 2));
    expect(p.pi_c.slice(0, 2)).toEqual(t.snarkjsProof.pi_c.slice(0, 2));
  });
  const stmt = (t: any) => {
    const s = t.publicSignals.map(BigInt);
    return {
      root: s[0], nf1: s[1], nf2: s[2], changeCommitment: s[3], kind: s[4], asset: s[5], sub: s[6], outAmount: s[7],
      extDataHash: s[8], mintOwnerBlind: s[9], revealOrigin: s[10], originOut: s[11],
    };
  };
  for (const [name, t] of Object.entries<any>(fx.transacts)) {
    it(`verifies ${name}`, async () => {
      expect(await verifier.verify(Buffer.from(t.args.proof, 'hex'), stmt(t))).toBe(true);
    });
  }
  it('also checks the 256-byte uncompressed form (programs built before the compressed proof)', async () => {
    const t = fx.transacts.BUY;
    const { proof128To256 } = await import('../src/sdk.js');
    const p256 = proof128To256(Buffer.from(t.args.proof, 'hex'));
    expect(Buffer.from(proof256To128(p256)).toString('hex')).toBe(t.args.proof);
    expect(await verifier.verify(p256, stmt(t))).toBe(true);
  });
  for (const [name, t] of Object.entries<any>(fx.negative)) {
    it(`negative ${name}: verifies=${t.proofVerifies}`, async () => {
      expect(await verifier.verify(Buffer.from(t.args.proof, 'hex'), stmt(t))).toBe(t.proofVerifies);
    });
  }
});
