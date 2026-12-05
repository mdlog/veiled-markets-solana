// spend_v2 circuit tests (ARCHITECTURE §4): valid spends, wrong origin, transfer attempts, reveal mismatch, dummy
// inputs, ranges, plus R1CS-level checks that every public signal is constrained by the rest of the witness.
//
// Two kinds of negative test:
//  - "cannot be proven": the honest witness generator refuses (a `===`/range/tree check fails), so no proof exists
//    for that statement with that witness;
//  - "R1CS rejects": a valid witness with one signal changed fails `snarkjs wtns check` against the compiled R1CS,
//    i.e. the constraint is really in the constraint system, not only an assert in the witness generator.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as snarkjs from 'snarkjs';
import {
  ACTION, CLUSTER, FIELD, KIND, MerkleTree, PUBLIC_ORDER, commitmentOf, deriveKeys, extDataHash, innerOf, KEY_MESSAGE,
  loadVkey, nullifierOf, originOf, ownerBlindOf, pkOf, poseidon, initPoseidon, prove, proofFrom256, proofTo256,
  sha256, spendInput, stringify, terminateCurve, testWallet, verify, witness, WASM,
} from '../lib/v2.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const circuits = path.join(here, '..');
// The compiled R1CS is cached between runs: CIRCUITS_CACHE (scripts/env.sh sets the maintainer's build cache), else
// a folder under the OS temp dir, so a fresh clone or CI needs nothing but circom on PATH.
const CACHE = process.env.CIRCUITS_CACHE ?? path.join(os.tmpdir(), 'veiled-circuits-build');
const R1CS = path.join(CACHE, 'spend_v2.r1cs');

let vkey;
let alice;
let bob;
let tree;
let ext;
let tmp;
const notes = {};

function wallet(label) {
  const w = testWallet(label);
  const keys = deriveKeys(w.signMessage(KEY_MESSAGE));
  return { ...w, ...keys, origin: originOf(w.pubkey) };
}

function addNote(name, w, { kind = KIND.USDC, asset = 1n, sub = 0n, amount, blinding }) {
  const c = commitmentOf({ kind, asset, sub, amount, ownerBlind: ownerBlindOf(innerOf(w.pk, blinding), w.origin) });
  const index = tree.insertPair(c, 0n);
  notes[name] = { w, kind, asset, sub, amount, blinding, index, commitment: c };
}

/** Input for spending `names` (null = dummy) as wallet `w`; `opt` overrides spendInput parameters. */
function input(w, names, outAmount, opt = {}) {
  const ns = names.map((n, i) => (n ? notes[n] : null));
  const first = ns.find(Boolean) ?? { kind: KIND.USDC, asset: 1n, sub: 0n };
  return spendInput({
    sk: w.sk,
    origin: w.origin,
    tree,
    kind: first.kind,
    asset: first.asset,
    sub: first.sub,
    notes: ns.map((n, i) => (n ? { amount: n.amount, blinding: n.blinding, index: n.index } : { amount: 0n, blinding: 900n + BigInt(i) })),
    outAmount,
    changeBlinding: 501n,
    mintBlinding: 502n,
    revealOrigin: 0,
    extHash: ext,
    ...opt,
  });
}

const provable = async (inp) => {
  const { proof, publicSignals } = await prove(inp);
  return verify(publicSignals, proof, vkey);
};
const refused = (inp) => assert.rejects(witness(inp));

before(async () => {
  await initPoseidon();
  vkey = loadVkey();
  alice = wallet('test-alice');
  bob = wallet('test-bob');
  tree = new MerkleTree();
  addNote('a', alice, { amount: 2_000_000n, blinding: 11n });
  addNote('b', alice, { amount: 3_000_000n, blinding: 22n });
  addNote('c', bob, { amount: 1_000_000n, blinding: 33n });
  addNote('s', alice, { kind: KIND.SHARES, asset: 7n, sub: 1n, amount: 5_000_000n, blinding: 44n });
  addNote('huge', alice, { amount: 1n << 128n, blinding: 55n }); // out of range on purpose
  ext = extDataHash({
    programId: sha256('test:program'), cluster: CLUSTER.localnet, action: ACTION.WITHDRAW, side: 0,
    market: new Uint8Array(32), minOutput: 0n, fee: 1n, feeRecipient: sha256('test:fee'), recipient: alice.pubkey,
    validUntil: 2_000_000_000n, newMemo: new Uint8Array(0), changeMemo: new Uint8Array(79),
  });
  tmp = mkdtempSync(path.join(os.tmpdir(), 'spend-v2-test-'));
  if (!existsSync(R1CS)) {
    mkdirSync(CACHE, { recursive: true });
    execFileSync('circom', ['spend_v2.circom', '--O2', '--r1cs', '-l', 'node_modules', '-o', CACHE], { cwd: circuits });
  }
});

after(async () => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  await terminateCurve();
});

// ------------------------------------------------------------------ reference values

test('poseidon matches the circomlib reference vector', () => {
  assert.equal(poseidon(1n, 2n), 0x115cc0f5e7d690413df64c6b9662e9cf2a3617f2743245519e19607a4417189an);
});

test('note scheme: origin binds the wallet, inner/ownerBlind nest as specified', () => {
  assert.notEqual(alice.origin, bob.origin);
  const inner = poseidon(pkOf(alice.sk), 11n);
  assert.equal(notes.a.commitment, poseidon(1n, 1n, 0n, 2_000_000n, poseidon(inner, alice.origin)));
  // same pk + blinding under another origin is another note
  assert.notEqual(ownerBlindOf(inner, alice.origin), ownerBlindOf(inner, bob.origin));
});

// ------------------------------------------------------------------ valid spends

test('one real note plus a dummy proves and verifies (BUY shape, no reveal)', async () => {
  const { input: inp, changeAmount } = input(alice, ['a', null], 1_500_000n);
  assert.equal(changeAmount, 500_000n);
  const { proof, publicSignals } = await prove(inp);
  assert.ok(await verify(publicSignals, proof, vkey));
  assert.deepEqual(publicSignals, PUBLIC_ORDER.map((k) => inp[k].toString()), 'public signal order (§4)');
  assert.equal(inp.originOut, 0n);
  // the program's 256-byte format round-trips to a proof snarkjs accepts
  const p256 = proofTo256(proof);
  assert.equal(p256.length, 256);
  assert.ok(await verify(publicSignals, proofFrom256(p256), vkey));
});

test('two notes cover more than either; WITHDRAW reveals exactly the origin', async () => {
  const { input: inp, changeAmount } = input(alice, ['a', 'b'], 4_000_000n, { revealOrigin: 1 });
  assert.equal(changeAmount, 1_000_000n);
  assert.equal(inp.originOut, alice.origin);
  assert.ok(await provable(inp));
});

test('spending all of a note leaves a zero change note', async () => {
  const { input: inp, changeAmount } = input(alice, ['b', null], 3_000_000n, { revealOrigin: 1 });
  assert.equal(changeAmount, 0n);
  assert.ok(await provable(inp));
});

test('a shares note (kind 2, market asset, side) spends like a balance note', async () => {
  const { input: inp } = input(alice, ['s', null], 2_000_000n);
  assert.equal(inp.kind, 2n);
  assert.equal(inp.asset, 7n);
  assert.ok(await provable(inp));
});

test('the dummy may come first', async () => {
  assert.ok(await provable(input(alice, [null, 'a'], 1n).input));
});

test('a dummy may carry any path (it is not checked)', async () => {
  const { input: inp } = input(alice, ['a', null], 1n);
  inp.pathElements[1] = Array(20).fill(12345n);
  inp.pathIndices[1] = Array(20).fill(1);
  assert.ok(await provable(inp));
});

test('two dummies prove only a zero-value spend (outAmount 0); the program must refuse out_amount <= fee', async () => {
  assert.ok(await provable(input(alice, [null, null], 0n).input));
  await refused(input(alice, [null, null], 1n).input);
});

test('the same note twice proves with equal nullifiers (the program rejects nf1 == nf2)', () => {
  const { input: inp } = input(alice, ['a', 'a'], 1n);
  assert.equal(inp.nullifier1, inp.nullifier2);
});

// ------------------------------------------------------------------ wrong origin

test('notes cannot be spent under another origin', async () => {
  await refused(input(alice, ['a', null], 1n, { origin: bob.origin }).input);
});

test('notes of two wallets cannot be combined in one spend', async () => {
  await refused(input(alice, ['a', 'c'], 1n).input);
  await refused(input(bob, ['a', 'c'], 1n).input);
});

test('another wallet cannot spend a note (wrong sk)', async () => {
  await refused(input(bob, ['a', null], 1n, { origin: alice.origin }).input);
});

test('WITHDRAW cannot reveal another wallet as origin', async () => {
  await refused(input(alice, ['a', null], 1n, { revealOrigin: 1, over: { originOut: bob.origin } }).input);
});

// ------------------------------------------------------------------ transfer attempts (B1)

test('the minted note cannot be given to another pk or origin', async () => {
  const toBob = ownerBlindOf(innerOf(bob.pk, 502n), bob.origin);
  await refused(input(alice, ['a', null], 1n, { over: { mintOwnerBlind: toBob } }).input);
  const otherPk = ownerBlindOf(innerOf(bob.pk, 502n), alice.origin);
  await refused(input(alice, ['a', null], 1n, { over: { mintOwnerBlind: otherPk } }).input);
  const otherOrigin = ownerBlindOf(innerOf(alice.pk, 502n), bob.origin);
  await refused(input(alice, ['a', null], 1n, { over: { mintOwnerBlind: otherOrigin } }).input);
});

test('the change note cannot be given to another pk or origin', async () => {
  const change = (pk, origin) => commitmentOf({ kind: 1n, asset: 1n, sub: 0n, amount: 1_999_999n, ownerBlind: ownerBlindOf(innerOf(pk, 501n), origin) });
  await refused(input(alice, ['a', null], 1n, { over: { changeCommitment: change(bob.pk, bob.origin) } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { changeCommitment: change(bob.pk, alice.origin) } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { changeCommitment: change(alice.pk, bob.origin) } }).input);
  // and the honest change commitment is accepted
  assert.equal(input(alice, ['a', null], 1n).input.changeCommitment, change(alice.pk, alice.origin));
});

test('the change keeps the class of the spent notes', async () => {
  const shares = commitmentOf({ kind: 2n, asset: 7n, sub: 1n, amount: 1_999_999n, ownerBlind: ownerBlindOf(innerOf(alice.pk, 501n), alice.origin) });
  await refused(input(alice, ['a', null], 1n, { over: { changeCommitment: shares } }).input);
});

// ------------------------------------------------------------------ reveal mismatch

test('revealOrigin = 1 with originOut = 0 is refused', async () => {
  await refused(input(alice, ['a', null], 1n, { revealOrigin: 1, over: { originOut: 0n } }).input);
});

test('revealOrigin = 0 with originOut = origin is refused', async () => {
  await refused(input(alice, ['a', null], 1n, { revealOrigin: 0, over: { originOut: alice.origin } }).input);
});

test('revealOrigin must be boolean', async () => {
  await refused(input(alice, ['a', null], 1n, { over: { revealOrigin: 2n, originOut: (2n * alice.origin) % FIELD } }).input);
});

// ------------------------------------------------------------------ dummy and tree

test('a "dummy" with a non-zero amount must be in the tree', async () => {
  const { input: inp } = input(alice, ['a', null], 1n);
  inp.inAmount[1] = 1n; // claims value without a leaf
  await refused(inp);
});

test('a note that is not in the tree cannot be spent', async () => {
  const { input: inp } = input(alice, ['a', null], 1n);
  inp.inBlinding[0] = 12n; // a different note at a's index
  await refused(inp);
});

test('a wrong root, nullifier or class is refused', async () => {
  await refused(input(alice, ['a', null], 1n, { over: { root: 1n } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { nullifier1: nullifierOf(alice.sk, notes.b.commitment) } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { nullifier2: 7n } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { kind: 2n } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { asset: 2n } }).input);
  await refused(input(alice, ['a', null], 1n, { over: { sub: 1n } }).input);
});

test('path indices must be bits', async () => {
  const { input: inp } = input(alice, ['a', null], 1n);
  inp.pathIndices[0] = inp.pathIndices[0].map((b, i) => (i === 0 ? 2 : b));
  await refused(inp);
});

// ------------------------------------------------------------------ ranges

test('outAmount above the inputs is refused (no field wrap-around)', async () => {
  await refused(input(alice, ['a', 'b'], 5_000_001n).input);
});

test('a negative outAmount (r - 1) is refused', async () => {
  await refused(input(alice, ['a', null], FIELD - 1n).input);
});

test('an input amount of 2^128 is refused even when it is in the tree', async () => {
  await refused(input(alice, ['huge', null], 1n).input);
});

test('outAmount of 2^128 is refused', async () => {
  await refused(input(alice, ['huge', 'a'], 1n << 128n).input);
});

// ------------------------------------------------------------------ R1CS level

async function wtnsFile(inp, mutate) {
  const mem = { type: 'mem' };
  await snarkjs.wtns.calculate(stringify(inp), WASM, mem);
  const w = await snarkjs.wtns.exportJson(mem);
  mutate?.(w);
  const binfile = await import(pathToFileURL(path.join(circuits, 'node_modules/@iden3/binfileutils/src/binfileutils.js')).href);
  const wtnsUtils = await import(pathToFileURL(path.join(circuits, 'node_modules/snarkjs/src/wtns_utils.js')).href);
  const file = path.join(tmp, `w${Math.random().toString(16).slice(2)}.wtns`);
  const fd = await binfile.createBinFile(file, 'wtns', 2, 2);
  await wtnsUtils.write(fd, w, FIELD);
  await fd.close();
  return file;
}

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

test('R1CS: an honest witness satisfies every constraint', async () => {
  const file = await wtnsFile(input(alice, ['a', 'b'], 4_000_000n, { revealOrigin: 1 }).input);
  assert.equal(await snarkjs.wtns.check(R1CS, file, quiet), true);
});

test('R1CS: every one of the 12 public signals is constrained (changing any one breaks the witness)', async () => {
  const inp = input(alice, ['a', 'b'], 4_000_000n, { revealOrigin: 1 }).input;
  for (let k = 0; k < 12; k++) {
    const file = await wtnsFile(inp, (w) => {
      w[1 + k] = (w[1 + k] + 1n) % FIELD; // witness[0] = 1, then the public signals in order
    });
    assert.equal(await snarkjs.wtns.check(R1CS, file, quiet), false, `public signal ${PUBLIC_ORDER[k]}`);
  }
});

test('R1CS: originOut cannot be set to the origin when revealOrigin = 0', async () => {
  const inp = input(alice, ['a', null], 1n).input;
  const file = await wtnsFile(inp, (w) => {
    w[1 + PUBLIC_ORDER.indexOf('originOut')] = alice.origin;
  });
  assert.equal(await snarkjs.wtns.check(R1CS, file, quiet), false);
});

test('R1CS: mintOwnerBlind cannot be replaced by another owner field', async () => {
  const inp = input(alice, ['a', null], 1n).input;
  const file = await wtnsFile(inp, (w) => {
    w[1 + PUBLIC_ORDER.indexOf('mintOwnerBlind')] = ownerBlindOf(innerOf(bob.pk, 1n), bob.origin);
  });
  assert.equal(await snarkjs.wtns.check(R1CS, file, quiet), false);
});
