// The SDK against circuits/fixtures/v2.json, which circuits/scripts/gen-fixtures.mjs produced with a separate
// implementation (circomlibjs + node:crypto) and circuits/vkgen cross-checked in Rust (groth16-solana,
// light-poseidon). Agreement here means the browser, the program and the circuit compute the same bytes.
import { readFileSync } from 'node:fs';
import { buildPoseidon } from 'circomlibjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex, fieldToHex, hexToBytes, randomField } from '../src/bytes.js';
import { ACTION, KEY_MESSAGE } from '../src/constants.js';
import { encodeExt, extDataHash, type ExtFields } from '../src/ext.js';
import { decryptMemo, encryptMemo } from '../src/memo.js';
import {
  commitment, deriveKeys, inner, keyMessageBytes, nullifier, origin, ownerBlind, pkOf, verifyKeySignature,
} from '../src/notes.js';
import { proveSpend, terminateProver, verifySpendProof, type VerificationKey } from '../src/prover.js';
import { buildSpendCore } from '../src/internal/spend-core.js';
import {
  buildSpendInputs, compressG1, compressG2, decompressG1, decompressG2, proof128To256, proof256To128, proofFrom128, proofFrom256,
  proofTo128, proofTo256, publicInputsBytes, type Groth16Proof,
} from '../src/spend.js';
import { IncrementalTree, rootFromPath, zeroHashes } from '../src/tree.js';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url));
// Shapes of the fixture file (only the fields used here).
interface WalletFx {
  pubkey: { base58: string; hex: string };
  origin: string;
  signatureHex: string;
  sk: string;
  pk: string;
  memoKeyHex: string;
}
interface DepositFx {
  name: string;
  wallet: 'alice' | 'bob';
  depositor: { hex: string };
  amount: string;
  blinding: string;
  inner: string;
  ownerBlind: string;
  commitment: string;
  memoHex: string;
  index: number;
}
interface NoteFx { index: number | null; amount: string; blinding: string; commitment?: string; nullifier: string; dummy?: boolean }
interface TransactFx {
  wallet: 'alice' | 'bob';
  action: number;
  side: number;
  spends: { kind: number; asset: string; sub: number; notes: NoteFx[] };
  nf1: string;
  nf2: string;
  args: {
    proof: string; proof256Hex: string | null; tree_id: number; root: string; change_commitment: string; out_amount: string; min_output: string; fee: string;
    mint_owner_blind: string; reveal_origin: number; origin_out: string; valid_until: string; recipientHex: string;
    new_memo: string; change_memo: string;
  };
  ext: { preimageHex: string; hash: string; market: string; feeRecipient: string };
  publicSignals: string[];
  publicInputsHex: string[];
  snarkjsProof: Groth16Proof | null;
  changeBlinding: string;
  mintBlinding: string;
  insert: { index: number; left: string; right: string; rootAfter: string } | null;
  proofVerifies?: boolean;
}
interface Fixture {
  placeholders: { programId: { hex: string }; cluster: number; market: { hex: string }; feeRecipientTokenAccount: { hex: string } };
  wallets: { alice: WalletFx; bob: WalletFx };
  deposits: DepositFx[];
  transacts: Record<string, TransactFx>;
  negative: Record<string, TransactFx>;
  tree: { leaves: string[]; roots: { nextIndex: number; root: string }[] };
}

const fx = JSON.parse(read('../../../circuits/fixtures/v2.json').toString('utf8')) as Fixture;
const vk = JSON.parse(read('../../../circuits/build/verification_key.json').toString('utf8')) as VerificationKey;
const WASM = new URL('../../../circuits/build/spend_v2.wasm', import.meta.url).pathname;
const ZKEY = new URL('../../../circuits/build/spend_v2_final.zkey', import.meta.url).pathname;

const keysOf = (w: WalletFx) => deriveKeys(hexToBytes(w.signatureHex));
const extOf = (t: TransactFx): ExtFields => ({
  programId: hexToBytes(fx.placeholders.programId.hex),
  cluster: fx.placeholders.cluster,
  action: t.action,
  side: t.side,
  market: t.action === ACTION.WITHDRAW ? null : hexToBytes(t.ext.market),
  minOutput: BigInt(t.args.min_output),
  fee: BigInt(t.args.fee),
  feeRecipient: hexToBytes(t.ext.feeRecipient),
  recipient: t.action === ACTION.WITHDRAW ? hexToBytes(t.args.recipientHex) : null,
  validUntil: BigInt(t.args.valid_until),
  newMemo: hexToBytes(t.args.new_memo),
  changeMemo: hexToBytes(t.args.change_memo),
});

afterAll(async () => {
  await terminateProver();
});

describe('keys (§3)', () => {
  it('derives the fixture sk, pk and memo key from the wallet signature', () => {
    for (const w of [fx.wallets.alice, fx.wallets.bob]) {
      const k = keysOf(w);
      expect(k.sk.toString()).toBe(w.sk);
      expect(k.pk.toString()).toBe(w.pk);
      expect(pkOf(k.sk)).toBe(k.pk);
      expect(bytesToHex(k.memoKey)).toBe(w.memoKeyHex);
    }
  });

  it('checks the signature is the wallet signing KEY_MESSAGE', () => {
    const a = fx.wallets.alice;
    expect(new TextDecoder().decode(keyMessageBytes())).toBe(KEY_MESSAGE);
    expect(verifyKeySignature(a.pubkey.base58, hexToBytes(a.signatureHex))).toBe(true);
    expect(verifyKeySignature(fx.wallets.bob.pubkey.base58, hexToBytes(a.signatureHex))).toBe(false);
    const bad = hexToBytes(a.signatureHex);
    bad[0] = (bad[0] ?? 0) ^ 1;
    expect(verifyKeySignature(hexToBytes(a.pubkey.hex), bad)).toBe(false);
  });

  it('computes origin from base58 and raw bytes alike', () => {
    for (const w of [fx.wallets.alice, fx.wallets.bob]) {
      expect(origin(w.pubkey.base58).toString()).toBe(w.origin);
      expect(origin(hexToBytes(w.pubkey.hex)).toString()).toBe(w.origin);
    }
  });
});

describe('notes and memos (§3)', () => {
  it('rebuilds every deposit: inner, ownerBlind, commitment', () => {
    for (const d of fx.deposits) {
      const k = keysOf(fx.wallets[d.wallet]);
      const i = inner(k.pk, BigInt(d.blinding));
      expect(i.toString()).toBe(d.inner);
      const ob = ownerBlind(i, origin(hexToBytes(d.depositor.hex)));
      expect(ob.toString()).toBe(d.ownerBlind);
      expect(commitment({ kind: 1, asset: 1n, sub: 0, amount: BigInt(d.amount), ownerBlind: ob }).toString()).toBe(d.commitment);
    }
  });

  it('decrypts every fixture memo with the owner key only, and re-encrypts to the same bytes', () => {
    for (const d of fx.deposits) {
      const own = keysOf(fx.wallets[d.wallet]).memoKey;
      const other = keysOf(fx.wallets[d.wallet === 'alice' ? 'bob' : 'alice']).memoKey;
      const bytes = hexToBytes(d.memoHex);
      expect(bytes.length).toBe(79);
      const m = decryptMemo(own, bytes);
      expect(m).toEqual({ kind: 1, asset: 1n, sub: 0, amount: BigInt(d.amount), blinding: BigInt(d.blinding) });
      expect(decryptMemo(other, bytes)).toBeNull();
      expect(bytesToHex(encryptMemo(own, m!, { iv: bytes.slice(0, 12) }))).toBe(d.memoHex);
    }
  });

  it('minted-note memos carry amount 0 and the mint blinding', () => {
    const t = fx.transacts.BUY!;
    const m = decryptMemo(keysOf(fx.wallets.alice).memoKey, hexToBytes(t.args.new_memo));
    expect(m?.amount).toBe(0n);
    expect(m?.kind).toBe(2);
    expect(m?.sub).toBe(t.side);
    expect(m?.blinding.toString()).toBe(t.mintBlinding);
  });

  it('rejects a tampered memo and a memo of the wrong length', () => {
    const d = fx.deposits[0]!;
    const k = keysOf(fx.wallets[d.wallet]).memoKey;
    const bytes = hexToBytes(d.memoHex);
    bytes[40] = (bytes[40] ?? 0) ^ 1;
    expect(decryptMemo(k, bytes)).toBeNull();
    expect(decryptMemo(k, hexToBytes(d.memoHex).slice(0, 78))).toBeNull();
  });

  it('nullifiers match the fixture', () => {
    for (const t of Object.values(fx.transacts)) {
      const k = keysOf(fx.wallets[t.wallet]);
      const [n1, n2] = t.spends.notes;
      if (n1?.commitment) expect(nullifier(k.sk, BigInt(n1.commitment)).toString()).toBe(t.nf1);
      if (n2?.commitment) expect(nullifier(k.sk, BigInt(n2.commitment)).toString()).toBe(t.nf2);
    }
  });
});

describe('extDataHash (§6)', () => {
  it('encodes every positive and negative case byte for byte', () => {
    for (const [name, t] of [...Object.entries(fx.transacts), ...Object.entries(fx.negative)]) {
      const f = extOf(t);
      expect(bytesToHex(encodeExt(f)), name).toBe(t.ext.preimageHex);
      expect(extDataHash(f).toString(), name).toBe(t.ext.hash);
    }
  });

  it('refuses fields the program would reject', () => {
    const t = fx.transacts.WITHDRAW!;
    expect(() => encodeExt({ ...extOf(t), market: hexToBytes(fx.placeholders.market.hex) })).toThrow(/market must be zero/);
    expect(() => encodeExt({ ...extOf(t), recipient: null })).toThrow(/recipient/);
    const b = fx.transacts.BUY!;
    expect(() => encodeExt({ ...extOf(b), recipient: hexToBytes(fx.wallets.alice.pubkey.hex) })).toThrow(/recipient must be zero/);
    expect(() => encodeExt({ ...extOf(b), newMemo: new Uint8Array(97) })).toThrow(/96/);
  });
});

describe('tree (§2)', () => {
  it('reproduces every root the fixture recorded, pair by pair', () => {
    const t = new IncrementalTree({ id: 0 });
    expect(t.root().toString()).toBe(fx.tree.roots[0]!.root);
    const leaves = fx.tree.leaves.map(BigInt);
    for (let i = 0; i < leaves.length; i += 2) {
      t.insertPair(leaves[i]!, leaves[i + 1]!);
      const want = fx.tree.roots.find((r) => r.nextIndex === t.size);
      expect(t.root().toString()).toBe(want!.root);
    }
  });

  it('paths hash to the root for every leaf', () => {
    const t = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });
    for (let i = 0; i < t.size; i++) expect(rootFromPath(t.leaf(i), t.pathFor(i))).toBe(t.root());
  });

  it('matches circomlibjs Poseidon on random inputs', async () => {
    const P = await buildPoseidon();
    const ref = (xs: bigint[]) => P.F.toObject(P(xs));
    const zeros = zeroHashes();
    expect(zeros[1]).toBe(ref([0n, 0n]));
    for (let i = 0; i < 5; i++) {
      const [a, b, c, d, e] = [randomField(), randomField(), randomField(), randomField(), randomField()];
      expect(inner(a, b)).toBe(ref([a, b]));
      expect(commitment({ kind: 2, asset: 7n, sub: 1, amount: 5n, ownerBlind: e })).toBe(ref([2n, 7n, 1n, 5n, e]));
      expect(pkOf(c)).toBe(ref([c]));
      expect(nullifier(c, d)).toBe(ref([c, d]));
    }
  });
});

describe('spend inputs and proofs (§4, §5)', () => {
  let tree: IncrementalTree;
  beforeAll(() => {
    tree = new IncrementalTree({ id: 0 });
  });

  it('rebuilds the exact public signals of every positive fixture from its private data', () => {
    const leaves = fx.tree.leaves.map(BigInt);
    for (const [name, t] of Object.entries(fx.transacts)) {
      const w = fx.wallets[t.wallet];
      const k = keysOf(w);
      const at = IncrementalTree.fromLeaves(leaves.slice(0, t.insert!.index), { id: 0 });
      const built = buildSpendCore({
        sk: k.sk,
        origin: origin(w.pubkey.base58),
        tree: at,
        kind: t.spends.kind,
        asset: BigInt(t.spends.asset),
        sub: t.spends.sub,
        notes: t.spends.notes.map((n) => ({ amount: BigInt(n.amount), blinding: BigInt(n.blinding), index: n.index })),
        outAmount: BigInt(t.args.out_amount),
        revealOrigin: t.args.reveal_origin === 1,
        extDataHash: extDataHash(extOf(t)),
      }, { changeBlinding: BigInt(t.changeBlinding), mintBlinding: BigInt(t.mintBlinding) });
      expect(built.publicSignals.map(String), name).toEqual(t.publicSignals);
      expect(publicInputsBytes(built.publicSignals).map(bytesToHex), name).toEqual(t.publicInputsHex);
      expect(fieldToHex(built.changeCommitment)).toBe(t.args.change_commitment);
      expect(fieldToHex(built.mintOwnerBlind)).toBe(t.args.mint_owner_blind);
      expect(fieldToHex(built.inputs.originOut)).toBe(t.args.origin_out);
    }
    expect(tree.size).toBe(0);
  });

  it('converts every fixture snarkjs proof to the exact 128-byte on-chain proof (and 256-byte form) and back', async () => {
    for (const [name, t] of Object.entries(fx.transacts)) {
      const p = t.snarkjsProof!;
      expect(bytesToHex(proofTo128(p)), name).toBe(t.args.proof);
      expect(bytesToHex(proofTo256(p)), name).toBe(t.args.proof256Hex);
      expect(bytesToHex(proof128To256(hexToBytes(t.args.proof))), name).toBe(t.args.proof256Hex);
      expect(bytesToHex(proof256To128(hexToBytes(t.args.proof256Hex!))), name).toBe(t.args.proof);
      expect(proofFrom128(hexToBytes(t.args.proof)), name).toEqual(proofFrom256(hexToBytes(t.args.proof256Hex!)));
      expect(await verifySpendProof(vk, t.publicSignals, hexToBytes(t.args.proof)), name).toBe(true);
      expect(await verifySpendProof(vk, t.publicSignals, hexToBytes(t.args.proof256Hex!)), name).toBe(true);
      expect(t.args.tree_id).toBe(0);
    }
  });

  it('negative fixtures verify (or not) exactly as labelled', async () => {
    for (const [name, t] of Object.entries(fx.negative)) {
      let ok: boolean;
      try {
        ok = await verifySpendProof(vk, t.publicSignals, hexToBytes(t.args.proof));
      } catch {
        ok = false;
      }
      expect(ok, name).toBe(t.proofVerifies);
    }
  });

  it('refuses a note that is not the leaf it points at', () => {
    const t = fx.transacts.WITHDRAW!;
    const w = fx.wallets.alice;
    const k = keysOf(w);
    const at = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt).slice(0, t.insert!.index), { id: 0 });
    const n = t.spends.notes[0]!;
    expect(() =>
      buildSpendInputs({
        sk: k.sk, origin: origin(fx.wallets.bob.pubkey.base58), tree: at, kind: 1, asset: 1n, sub: 0,
        notes: [{ amount: BigInt(n.amount), blinding: BigInt(n.blinding), index: n.index }], outAmount: 1n,
        revealOrigin: false, extDataHash: 1n,
      }),
    ).toThrow(/is not this note/);
    expect(() =>
      buildSpendInputs({
        sk: k.sk, origin: origin(w.pubkey.base58), tree: at, kind: 1, asset: 1n, sub: 0,
        notes: [{ amount: BigInt(n.amount), blinding: BigInt(n.blinding), index: n.index }], outAmount: BigInt(n.amount) + 1n,
        revealOrigin: false, extDataHash: 1n,
      }),
    ).toThrow(/exceeds/);
  });

  it('compression: G1/G2 round trips, both flag values, and the not-on-curve fixture point is refused', () => {
    const flags = { g1: new Set<number>(), g2: new Set<number>() };
    for (const t of Object.values(fx.transacts)) {
      const full = hexToBytes(t.args.proof256Hex!);
      for (const off of [0, 192]) {
        const c = compressG1(full.subarray(off, off + 64));
        flags.g1.add(c[0]! & 0x80);
        expect(bytesToHex(decompressG1(c))).toBe(bytesToHex(full.subarray(off, off + 64)));
      }
      const c2 = compressG2(full.subarray(64, 192));
      flags.g2.add(c2[0]! & 0x80);
      expect(bytesToHex(decompressG2(c2))).toBe(bytesToHex(full.subarray(64, 192)));
    }
    expect([...flags.g1].sort()).toEqual([0, 0x80]);
    expect([...flags.g2].sort()).toEqual([0, 0x80]);
    const off = hexToBytes(fx.negative.proof_not_on_curve!.args.proof);
    expect(() => decompressG1(off.subarray(96, 128))).toThrow(/not on the curve/);
    expect(() => proofFrom128(off)).toThrow(/not on the curve/);
    // x >= q, both flags, wrong sizes, a 64-byte point off the curve
    expect(() => decompressG1(new Uint8Array(32).fill(0x3f))).toThrow(/canonical/);
    expect(() => decompressG1(Uint8Array.from([0xc0, ...new Uint8Array(31)]))).toThrow(/flags/);
    expect(() => compressG1(new Uint8Array(63))).toThrow(/64 bytes/);
    const bad = hexToBytes(fx.transacts.BUY!.args.proof256Hex!).slice(0, 64);
    bad[63] = bad[63]! ^ 1;
    expect(() => compressG1(bad)).toThrow(/not on the curve/);
    // the identity is all zeros, as the syscall encodes it
    expect(decompressG1(new Uint8Array(32))).toEqual(new Uint8Array(64));
    expect(compressG2(new Uint8Array(128))).toEqual(new Uint8Array(64));
  });

  it('proves a fresh WITHDRAW in Node; the 128-byte proof verifies and progress reaches done', async () => {
    const t = fx.transacts.WITHDRAW!;
    const w = fx.wallets.alice;
    const k = keysOf(w);
    const at = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt).slice(0, t.insert!.index), { id: 0 });
    const built = buildSpendCore({
      sk: k.sk, origin: origin(w.pubkey.base58), tree: at, kind: 1, asset: 1n, sub: 0,
      notes: t.spends.notes.map((n) => ({ amount: BigInt(n.amount), blinding: BigInt(n.blinding), index: n.index })),
      outAmount: BigInt(t.args.out_amount), revealOrigin: true, extDataHash: BigInt(t.ext.hash),
    }, { changeBlinding: BigInt(t.changeBlinding), mintBlinding: BigInt(t.mintBlinding) });
    const stages: string[] = [];
    const t0 = performance.now();
    const res = await proveSpend(built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY, onProgress: (p) => stages.push(p.stage) });
    const ms = performance.now() - t0;
    expect(res.proof128.length).toBe(128);
    expect(res.proof256.length).toBe(256);
    expect(bytesToHex(proof256To128(res.proof256))).toBe(bytesToHex(res.proof128));
    expect(await verifySpendProof(vk, res.publicSignals, res.proof128)).toBe(true);
    expect(res.publicSignals).toEqual(t.publicSignals);
    expect(await verifySpendProof(vk, res.publicSignals, res.proof256)).toBe(true);
    expect(bytesToHex(proofTo256(proofFrom256(res.proof256)))).toBe(bytesToHex(res.proof256));
    expect(stages[0]).toBe('witness');
    expect(stages.at(-1)).toBe('done');
    console.info(`proveSpend (Node, multi-threaded): ${Math.round(ms)} ms`);
  });
});
