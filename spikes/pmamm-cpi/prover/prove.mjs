#!/usr/bin/env node
// Proves one spend of the unchanged NEAR circuit (spend.circom) against a tree given as its leaf list, with an
// externally computed extDataHash (the Solana program's binding, computed by the Rust harness). Mirrors
// near/circuits/lib/notes.mjs. One JSON request on stdin, one JSON result on stdout:
//   {"sk":"..","leaves":[".."],"kind":1,"asset":"1","sub":0,
//    "notes":[{"amount":"..","blinding":"..","index":0},{"amount":"0","blinding":".."}],
//    "out_amount":"..","change_blinding":"..","ext_data_hash":".."}
//   -> {"proof":{a,b,c},"public":{root,..,ext_data_hash},"change_amount":"..","change_commitment":".."}
import { buildPoseidon } from 'circomlibjs';
import * as snarkjs from 'snarkjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ZK = process.env.VEILED_ZK_DIR ?? path.join(here, '../../../frontend/public/zk');
const WASM = path.join(ZK, 'spend.wasm');
const ZKEY = path.join(ZK, 'spend_final.zkey');
const DEPTH = 20;

const P = await buildPoseidon();
const H = (...xs) => P.F.toObject(P(xs.map((x) => BigInt(x))));
const ownerBlind = (sk, b) => H(H(sk), b);
const commit = (kind, asset, sub, amount, ob) => H(kind, asset, sub, amount, ob);

function layers(leaves, zeros) {
  const ls = [leaves.slice()];
  for (let level = 0; level < DEPTH; level++) {
    const cur = ls[level];
    const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(H(cur[i], i + 1 < cur.length ? cur[i + 1] : zeros[level]));
    ls.push(next);
  }
  return ls;
}

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const sk = BigInt(req.sk);
const leaves = req.leaves.map(BigInt);
const zeros = [0n];
for (let i = 0; i < DEPTH; i++) zeros.push(H(zeros[i], zeros[i]));
const L = leaves.length ? layers(leaves, zeros) : null;
const root = L ? L[DEPTH][0] : zeros[DEPTH];

const inAmount = [], inBlinding = [], pathElements = [], pathIndices = [], nullifiers = [];
for (const n of req.notes) {
  const amount = BigInt(n.amount), blinding = BigInt(n.blinding);
  const c = commit(req.kind, req.asset, req.sub, amount, ownerBlind(sk, blinding));
  nullifiers.push(H(sk, c));
  inAmount.push(amount);
  inBlinding.push(blinding);
  if (n.index === undefined || n.index === null) {
    pathElements.push(Array(DEPTH).fill(0n));
    pathIndices.push(Array(DEPTH).fill(0));
  } else {
    if (L[0][n.index] !== c) throw new Error(`note at ${n.index} does not match the leaf`);
    const pe = [], pi = [];
    let idx = n.index;
    for (let level = 0; level < DEPTH; level++) {
      const s = idx ^ 1;
      pe.push(s < L[level].length ? L[level][s] : zeros[level]);
      pi.push(idx & 1);
      idx >>= 1;
    }
    pathElements.push(pe);
    pathIndices.push(pi);
  }
}
const changeAmount = inAmount[0] + inAmount[1] - BigInt(req.out_amount);
const changeCommitment = commit(req.kind, req.asset, req.sub, changeAmount, ownerBlind(sk, BigInt(req.change_blinding)));
const input = {
  root, nullifier1: nullifiers[0], nullifier2: nullifiers[1], changeCommitment,
  kind: BigInt(req.kind), asset: BigInt(req.asset), sub: BigInt(req.sub), outAmount: BigInt(req.out_amount),
  extDataHash: BigInt(req.ext_data_hash),
  sk, inAmount, inBlinding, pathElements, pathIndices, changeBlinding: BigInt(req.change_blinding),
};
const str = (v) => (typeof v === 'bigint' ? v.toString() : Array.isArray(v) ? v.map(str) : v);
const { proof, publicSignals } = await snarkjs.groth16.fullProve(
  Object.fromEntries(Object.entries(input).map(([k, v]) => [k, str(v)])), WASM, ZKEY,
);
const [r, nf1, nf2, change, kind, asset, sub, out, ext] = publicSignals;
process.stdout.write(JSON.stringify({
  proof: {
    a: [proof.pi_a[0], proof.pi_a[1]],
    b: [[proof.pi_b[0][0], proof.pi_b[0][1]], [proof.pi_b[1][0], proof.pi_b[1][1]]],
    c: [proof.pi_c[0], proof.pi_c[1]],
  },
  public: { root: r, nullifier1: nf1, nullifier2: nf2, change_commitment: change, kind, asset, sub, out_amount: out, ext_data_hash: ext },
  change_amount: changeAmount.toString(),
  change_commitment: changeCommitment.toString(),
}));
if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
process.exit(0);
