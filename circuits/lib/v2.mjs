// Reference implementation of note scheme v2 (docs/solana/ARCHITECTURE.md §3, §4, §6) for the circuit tests, the
// fixture generator and the prover CLI. Built on circomlibjs + node:crypto on purpose: packages/sdk is a second,
// independent implementation (poseidon-lite + @noble/*), and circuits/vkgen a third (light-poseidon + sha2 +
// groth16-solana), so the fixtures cross-check all three.
import { buildPoseidon } from 'circomlibjs';
import * as snarkjs from 'snarkjs';
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, hkdfSync, sign as edSign,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEPTH = 20;
/** BN254 scalar field (circuit field). */
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
/** BN254 base field (curve coordinates), for negating proof point A. */
export const BASE_FIELD = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
export const KEY_MESSAGE = 'Veiled Markets: unlock my private balance on Solana.\nNo transaction. Version 2.';
export const EXT_DOMAIN = 'veiled-v2';
export const EXT_VERSION = 2;
export const MEMO_VERSION = 2;
export const KIND = { USDC: 1, SHARES: 2 };
export const ACTION = { BUY: 1, SELL: 2, REDEEM: 3, WITHDRAW: 4 };
export const CLUSTER = { devnet: 1, mainnet: 2, localnet: 3 };

const here = path.dirname(fileURLToPath(import.meta.url));
export const BUILD = path.join(here, '../build');
export const WASM = path.join(BUILD, 'spend_v2.wasm');
export const ZKEY = path.join(BUILD, 'spend_v2_final.zkey');
export const VKEY = path.join(BUILD, 'verification_key.json');
export const loadVkey = () => JSON.parse(readFileSync(VKEY, 'utf8'));

// ------------------------------------------------------------------ bytes

export const sha256 = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};
export const hex = (b) => Buffer.from(b).toString('hex');
export const unhex = (s) => new Uint8Array(Buffer.from(s.replace(/^0x/, ''), 'hex'));
export const beToBigInt = (b) => (b.length ? BigInt('0x' + hex(b)) : 0n);
export function bigIntToBe(x, len = 32) {
  let v = BigInt(x);
  if (v < 0n) throw new Error('negative');
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new Error(`value does not fit ${len} bytes`);
  return out;
}
export function u64le(x) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(x));
  return new Uint8Array(b);
}
export function i64le(x) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(x));
  return new Uint8Array(b);
}
export function u16le(x) {
  if (x < 0 || x > 0xffff) throw new Error('u16 out of range');
  return new Uint8Array([x & 0xff, x >> 8]);
}
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = beToBigInt(bytes);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}
export function unbase58(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  const body = n === 0n ? new Uint8Array(0) : unhex(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0'));
  const zeros = s.match(/^1*/)[0].length;
  return concat(new Uint8Array(zeros), body);
}

// ------------------------------------------------------------------ Poseidon and the note scheme

let P;
export async function initPoseidon() {
  if (!P) P = await buildPoseidon();
  return P;
}
export function poseidon(...xs) {
  if (!P) throw new Error('call initPoseidon() first');
  return P.F.toObject(P(xs.map((x) => BigInt(x))));
}

export const fieldOf = (bytes) => beToBigInt(bytes) % FIELD;
export const pkOf = (sk) => poseidon(sk);
/** origin = P(hi128(pubkey), lo128(pubkey)), pubkey = 32 raw bytes, big-endian halves. */
export const originOf = (pubkey) => poseidon(beToBigInt(pubkey.slice(0, 16)), beToBigInt(pubkey.slice(16, 32)));
export const innerOf = (pk, blinding) => poseidon(pk, blinding);
export const ownerBlindOf = (inner, origin) => poseidon(inner, origin);
export const ownerBlindFor = (sk, blinding, origin) => ownerBlindOf(innerOf(pkOf(sk), blinding), origin);
export const commitmentOf = ({ kind, asset, sub, amount, ownerBlind }) => poseidon(kind, asset, sub, amount, ownerBlind);
export const nullifierOf = (sk, commitment) => poseidon(sk, commitment);

// ------------------------------------------------------------------ throwaway wallets (ed25519 from a public label)

const PKCS8_ED25519 = unhex('302e020100300506032b657004220420');
/** A throwaway test wallet: the ed25519 seed is sha256 of a public label, so it guards nothing. */
export function testWallet(label) {
  const seed = sha256(`veiled-v2-fixture-wallet:${label}`);
  const key = createPrivateKey({ key: Buffer.from(concat(PKCS8_ED25519, seed)), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  const pubkey = new Uint8Array(spki.subarray(spki.length - 32));
  return {
    label,
    seed,
    pubkey,
    address: base58(pubkey),
    signMessage: (msg) => new Uint8Array(edSign(null, Buffer.from(msg, 'utf8'), key)),
  };
}

/** Keys from the wallet's signature over KEY_MESSAGE (§3). */
export function deriveKeys(signature) {
  const ikm = sha256(signature);
  const sk = fieldOf(ikm);
  const memoKey = new Uint8Array(hkdfSync('sha256', ikm, Buffer.from('veiled'), Buffer.from('memo-v2'), 32));
  return { sk, pk: pkOf(sk), memoKey };
}

// ------------------------------------------------------------------ memos (§3)

/** iv(12) || AES-256-GCM(plaintext) || tag(16); plaintext = 2 || kind || asset u64 LE || sub || amount u64 LE || blinding 32 BE. */
export function encryptMemo(memoKey, { kind, asset, sub, amount, blinding }, iv) {
  const plain = concat(
    new Uint8Array([MEMO_VERSION, Number(kind)]), u64le(asset), new Uint8Array([Number(sub)]), u64le(amount),
    bigIntToBe(blinding),
  );
  const c = createCipheriv('aes-256-gcm', memoKey, iv);
  const ct = concat(c.update(plain), c.final());
  return concat(iv, ct, c.getAuthTag());
}

export function decryptMemo(memoKey, bytes) {
  if (bytes.length !== 12 + 51 + 16) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', memoKey, bytes.subarray(0, 12));
    d.setAuthTag(bytes.subarray(bytes.length - 16));
    const p = concat(d.update(bytes.subarray(12, bytes.length - 16)), d.final());
    if (p[0] !== MEMO_VERSION) return null;
    const v = Buffer.from(p);
    return {
      kind: p[1], asset: v.readBigUInt64LE(2), sub: p[10], amount: v.readBigUInt64LE(11), blinding: beToBigInt(p.subarray(19, 51)),
    };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ extDataHash (§6)

/** Exact preimage of extDataHash. Pubkeys are 32-byte arrays; memos are byte arrays. */
export function encodeExt(f) {
  const key = (k) => {
    if (!(k instanceof Uint8Array) || k.length !== 32) throw new Error('pubkey must be 32 bytes');
    return k;
  };
  return concat(
    new TextEncoder().encode(EXT_DOMAIN),
    key(f.programId),
    new Uint8Array([f.cluster, EXT_VERSION, f.action, f.side]),
    key(f.market ?? new Uint8Array(32)),
    u64le(f.minOutput),
    u64le(f.fee),
    key(f.feeRecipient),
    key(f.recipient ?? new Uint8Array(32)),
    i64le(f.validUntil),
    u16le(f.newMemo.length), f.newMemo,
    u16le(f.changeMemo.length), f.changeMemo,
  );
}
export function extDataHash(f) {
  const h = sha256(encodeExt(f));
  h[0] &= 0x1f;
  return beToBigInt(h);
}

// ------------------------------------------------------------------ tree (§2: depth 20, pairs, zero leaf 0)

export class MerkleTree {
  constructor(depth = DEPTH) {
    this.depth = depth;
    this.zeros = [0n];
    for (let i = 0; i < depth; i++) this.zeros.push(poseidon(this.zeros[i], this.zeros[i]));
    this.leaves = [];
  }
  clone() {
    const t = new MerkleTree(this.depth);
    t.leaves = this.leaves.slice();
    return t;
  }
  insertPair(a, b) {
    this.leaves.push(BigInt(a), BigInt(b));
    return this.leaves.length - 2;
  }
  layers() {
    const layers = [this.leaves.slice()];
    for (let level = 0; level < this.depth; level++) {
      const cur = layers[level];
      const next = [];
      for (let i = 0; i < cur.length; i += 2) next.push(poseidon(cur[i], i + 1 < cur.length ? cur[i + 1] : this.zeros[level]));
      layers.push(next);
    }
    return layers;
  }
  root() {
    return this.leaves.length === 0 ? this.zeros[this.depth] : this.layers()[this.depth][0];
  }
  path(index) {
    const layers = this.layers();
    const pathElements = [];
    const pathIndices = [];
    let idx = index;
    for (let level = 0; level < this.depth; level++) {
      const sibling = idx ^ 1;
      const layer = layers[level];
      pathElements.push(sibling < layer.length ? layer[sibling] : this.zeros[level]);
      pathIndices.push(idx & 1);
      idx >>= 1;
    }
    return { pathElements, pathIndices };
  }
}

// ------------------------------------------------------------------ circuit input

/**
 * Input for spend_v2: two notes of one (kind, asset, sub) owned by (sk, origin).
 * notes: [{amount, blinding, index}] (index undefined for a dummy, which must have amount 0).
 * `over` replaces any computed signal (negative tests).
 */
export function spendInput({
  sk, origin, tree, kind, asset, sub, notes, outAmount, changeBlinding, mintBlinding, revealOrigin, extHash, over = {},
}) {
  if (notes.length !== 2) throw new Error('exactly two input notes (use a dummy)');
  const pk = pkOf(sk);
  const inAmount = [];
  const inBlinding = [];
  const pathElements = [];
  const pathIndices = [];
  const nullifiers = [];
  const commitments = [];
  for (const n of notes) {
    const c = commitmentOf({ kind, asset, sub, amount: n.amount, ownerBlind: ownerBlindOf(innerOf(pk, n.blinding), origin) });
    commitments.push(c);
    nullifiers.push(nullifierOf(sk, c));
    inAmount.push(BigInt(n.amount));
    inBlinding.push(BigInt(n.blinding));
    if (n.index === undefined) {
      pathElements.push(Array(tree.depth).fill(0n));
      pathIndices.push(Array(tree.depth).fill(0));
    } else {
      const p = tree.path(n.index);
      pathElements.push(p.pathElements);
      pathIndices.push(p.pathIndices);
    }
  }
  const changeAmount = inAmount[0] + inAmount[1] - BigInt(outAmount);
  const changeOwnerBlind = ownerBlindOf(innerOf(pk, changeBlinding), origin);
  const changeCommitment = commitmentOf({ kind, asset, sub, amount: ((changeAmount % FIELD) + FIELD) % FIELD, ownerBlind: changeOwnerBlind });
  const mintOwnerBlind = ownerBlindOf(innerOf(pk, mintBlinding), origin);
  const input = {
    root: tree.root(),
    nullifier1: nullifiers[0],
    nullifier2: nullifiers[1],
    changeCommitment,
    kind: BigInt(kind),
    asset: BigInt(asset),
    sub: BigInt(sub),
    outAmount: ((BigInt(outAmount) % FIELD) + FIELD) % FIELD,
    extDataHash: BigInt(extHash),
    mintOwnerBlind,
    revealOrigin: BigInt(revealOrigin),
    originOut: BigInt(revealOrigin) * origin,
    sk: BigInt(sk),
    origin,
    inAmount,
    inBlinding,
    pathElements,
    pathIndices,
    changeBlinding: BigInt(changeBlinding),
    mintBlinding: BigInt(mintBlinding),
    ...over,
  };
  return { input, changeAmount, changeCommitment, mintOwnerBlind, commitments, nullifiers };
}

export const PUBLIC_ORDER = [
  'root', 'nullifier1', 'nullifier2', 'changeCommitment', 'kind', 'asset', 'sub', 'outAmount', 'extDataHash',
  'mintOwnerBlind', 'revealOrigin', 'originOut',
];

export function stringify(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(stringify);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stringify(x)]));
  return v;
}

export async function prove(input, wasm = WASM, zkey = ZKEY) {
  return snarkjs.groth16.fullProve(stringify(input), wasm, zkey);
}

export async function verify(publicSignals, proof, vkey = loadVkey()) {
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

/** Witness for `input` (throws on a failed `===`/assert in the witness generator). */
export async function witness(input, wasm = WASM) {
  const out = { type: 'mem' };
  await snarkjs.wtns.calculate(stringify(input), wasm, out);
  return snarkjs.wtns.exportJson(out);
}

// ------------------------------------------------------------------ on-chain proof format (§5)

/** snarkjs proof -> A(negated, 64) || B(128, c1||c0 per coordinate) || C(64), big-endian (spikes/solana-zk/native). */
export function proofTo256(proof) {
  const ax = BigInt(proof.pi_a[0]);
  const ay = BigInt(proof.pi_a[1]);
  const negY = ay === 0n ? 0n : BASE_FIELD - (ay % BASE_FIELD);
  return concat(
    bigIntToBe(ax), bigIntToBe(negY),
    bigIntToBe(proof.pi_b[0][1]), bigIntToBe(proof.pi_b[0][0]), bigIntToBe(proof.pi_b[1][1]), bigIntToBe(proof.pi_b[1][0]),
    bigIntToBe(proof.pi_c[0]), bigIntToBe(proof.pi_c[1]),
  );
}

/** Inverse of proofTo256 (un-negates A), for checking the encoding with snarkjs. */
export function proofFrom256(bytes) {
  const w = (i) => beToBigInt(bytes.subarray(i * 32, i * 32 + 32));
  const ay = w(1);
  return {
    pi_a: [w(0).toString(), (ay === 0n ? 0n : BASE_FIELD - ay).toString(), '1'],
    pi_b: [[w(3).toString(), w(2).toString()], [w(5).toString(), w(4).toString()], ['1', '0']],
    pi_c: [w(6).toString(), w(7).toString(), '1'],
    protocol: 'groth16',
    curve: 'bn128',
  };
}

// ---- 128-byte on-chain proof (ARCHITECTURE §12): A negated, compressed G1 (32) || B compressed G2 (64) ||
// C compressed G1 (32). Reference encoder: ffjavascript's own point compression (the snarkjs curve), independent of
// the SDK's BigInt implementation; vkgen/tests/fixtures.rs decompresses with groth16-solana (arkworks) and verifies.
async function bn128() {
  const { getCurveFromName } = await import('../node_modules/snarkjs/src/curves.js');
  return getCurveFromName('bn128');
}
const words = (bytes) => Array.from({ length: bytes.length / 32 }, (_, i) => beToBigInt(bytes.subarray(i * 32, i * 32 + 32)));

/** 256-byte uncompressed proof -> 128-byte compressed proof. */
export async function proof256To128(p256) {
  const curve = await bn128();
  const [ax, ay, bx1, bx0, by1, by0, cx, cy] = words(p256);
  const g1 = (x, y) => {
    const out = new Uint8Array(32);
    curve.G1.toRprCompressed(out, 0, curve.G1.fromObject([x, y, 1n]));
    return out;
  };
  const g2 = new Uint8Array(64);
  curve.G2.toRprCompressed(g2, 0, curve.G2.fromObject([[bx0, bx1], [by0, by1], [1n, 0n]]));
  return concat(g1(ax, ay), g2, g1(cx, cy));
}

/** 128-byte compressed proof -> 256-byte uncompressed proof. */
export async function proof128To256(p128) {
  const curve = await bn128();
  const a = curve.G1.toObject(curve.G1.fromRprCompressed(p128, 0));
  const b = curve.G2.toObject(curve.G2.fromRprCompressed(p128, 32));
  const c = curve.G1.toObject(curve.G1.fromRprCompressed(p128, 96));
  return concat(
    bigIntToBe(a[0]), bigIntToBe(a[1]),
    bigIntToBe(b[0][1]), bigIntToBe(b[0][0]), bigIntToBe(b[1][1]), bigIntToBe(b[1][0]),
    bigIntToBe(c[0]), bigIntToBe(c[1]),
  );
}

export const proofTo128 = async (proof) => proof256To128(proofTo256(proof));

export const publicInputsHex = (publicSignals) => publicSignals.map((s) => hex(bigIntToBe(s)));

export async function terminateCurve() {
  if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
}
