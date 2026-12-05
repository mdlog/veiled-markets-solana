// wallet: finding notes across trees, TreeSet, selection (one tree per proof, splits), planning (tree id, fee cap,
// valid_until window) end to end (plan -> prove -> verify), disclosure receipts, and the Web Worker client protocol.
import { afterAll, describe, expect, it } from 'vitest';
import { bytesToHex, fieldToHex, hexToBytes } from '../src/bytes.js';
import { ACTION, DEFAULT_VALID_FOR, KIND, MAX_FEE_CEILING, MAX_VALID_FOR } from '../src/constants.js';
import { extDataHash } from '../src/ext.js';
import { decryptMemo } from '../src/memo.js';
import { proveSpend, terminateProver, verifySpendProof } from '../src/prover.js';
import {
  type ProverRequest, type ProverResponse, type WorkerLike, createWorkerProver, deserializeInputs, serializeInputs,
} from '../src/spend.js';
import { IncrementalTree, TreeSet } from '../src/tree.js';
import {
  InsufficientBalanceError, type OwnedNote, balances, exportViewingKey, importViewingKey, noteReceipt, planTransact,
  scanNotes, selectInputs, selectNotes, verifyNoteReceipt, withProof,
} from '../src/wallet.js';
import {
  FIXTURE_NOW, WASM, ZKEY, chainLeaves, common, fx, keysFor, secondTree, spentNullifiers, treeOf, vk,
} from './helpers.js';

afterAll(async () => {
  await terminateProver();
});

describe('scanNotes', () => {
  const leaves = chainLeaves();

  it("finds exactly Alice's notes, with minted amounts and spent status", () => {
    const notes = scanNotes(keysFor('alice'), leaves, { spent: spentNullifiers() });
    const view = notes.map((n) => [n.tree, n.index, n.kind, n.amount, n.status, n.minted]);
    expect(view).toEqual([
      [0, 0, 1, 100_000_000n, 'spent', false], //   D1, spent by BUY
      [0, 4, 1, 25_000_000n, 'spent', false], //    D3, spent by WITHDRAW
      [0, 6, 1, 60_000_000n, 'spent', false], //    BUY change, spent by WITHDRAW
      [0, 7, 2, 70_000_000n, 'spent', true], //     BUY shares, spent by SELL
      [0, 8, 2, 40_000_000n, 'spent', false], //    SELL change, spent by REDEEM
      [0, 9, 1, 14_000_000n, 'unspent', true], //   SELL proceeds
      [0, 10, 2, 0n, 'unspent', false], //          REDEEM change (zero)
      [0, 11, 1, 39_950_000n, 'unspent', true], //  REDEEM proceeds
      [0, 12, 1, 15_000_000n, 'unspent', false], // WITHDRAW change
    ]);
    expect(notes[3]!.asset).toBe(BigInt(fx.placeholders.marketId));
    expect(balances(notes).get('1:1:0')).toBe(68_950_000n);
  });

  it("finds Bob's notes only with Bob's keys", () => {
    const notes = scanNotes(keysFor('bob'), leaves, { spent: spentNullifiers().map(fieldToHex) });
    expect(notes.map((n) => [n.index, n.amount, n.status])).toEqual([
      [2, 50_000_000n, 'spent'],
      [14, 0n, 'unspent'],
    ]);
  });

  it('with a viewing key: same notes, status unknown, no nullifiers', () => {
    const view = importViewingKey(JSON.parse(JSON.stringify(exportViewingKey(keysFor('alice')))));
    const notes = scanNotes(view, leaves);
    expect(notes).toHaveLength(9);
    expect(notes.every((n) => n.status === 'unknown' && n.nullifier === null)).toBe(true);
  });

  it('ignores a memo that opens but does not rebuild its leaf (e.g. copied to another leaf)', () => {
    const copy = leaves.map((l) => ({ ...l }));
    copy[1]!.memo = copy[0]!.memo; // Alice's D1 memo on a zero leaf
    expect(scanNotes(keysFor('alice'), copy).map((n) => n.index)).not.toContain(1);
  });

  it('a spent predicate works as well as a set', () => {
    const set = new Set(spentNullifiers());
    const a = scanNotes(keysFor('alice'), leaves, { spent: (nf) => set.has(nf) });
    const b = scanNotes(keysFor('alice'), leaves, { spent: set });
    expect(a).toEqual(b);
  });

  it('scans several trees at once and orders notes by (tree, index)', () => {
    const t1 = secondTree('alice', [30_000_000n, 7_000_000n]);
    const mixed = [...t1, ...leaves].reverse();
    const notes = scanNotes(keysFor('alice'), mixed, { spent: spentNullifiers() });
    expect(notes.map((n) => `${n.tree}:${n.index}`)).toEqual(['0:0', '0:4', '0:6', '0:7', '0:8', '0:9', '0:10', '0:11', '0:12', '1:0', '1:2']);
    expect(notes.filter((n) => n.tree === 1).map((n) => n.amount)).toEqual([30_000_000n, 7_000_000n]);
    expect(scanNotes(keysFor('bob'), mixed).every((n) => n.tree === 0)).toBe(true);
  });

  it('refuses a leaf without a tree id', () => {
    const bad = [{ ...leaves[0]!, tree: undefined as unknown as number }];
    expect(() => scanNotes(keysFor('alice'), bad)).toThrow(/tree id/);
  });
});

describe('TreeSet and tree ids', () => {
  it('rebuilds each tree from mixed leaves; roots match a per-tree IncrementalTree', () => {
    const t1 = secondTree('bob', [1_000_000n, 2_000_000n, 3_000_000n]);
    const set = TreeSet.fromLeaves([...t1, ...chainLeaves()].sort(() => 0.5 - Math.random()));
    expect(set.ids()).toEqual([0, 1]);
    expect(set.get(0).root()).toBe(IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 }).root());
    expect(set.get(1).root()).toBe(treeOf(t1, 1).root());
    expect(set.get(1).id).toBe(1);
    expect(() => set.get(2)).toThrow(/not in this set/);
  });

  it('refuses a gap (a partial page would give a wrong root) and a missing id', () => {
    const t0 = chainLeaves().filter((l) => l.index !== 3);
    expect(() => TreeSet.fromLeaves(t0)).toThrow(/tree 0: leaf 3 is missing/);
    expect(() => IncrementalTree.fromLeaves([1n, 2n], undefined as never)).toThrow(/tree id/);
    expect(() => new IncrementalTree({ id: -1 })).toThrow(/tree id/);
  });
});

describe('selectInputs / selectNotes', () => {
  const note = (tree: number, index: number, amount: bigint, extra: Partial<OwnedNote> = {}): OwnedNote => ({
    tree, index, commitment: 0n, kind: 1, asset: 1n, sub: 0, amount, blinding: 1n, nullifier: 0n, status: 'unspent', minted: false, ...extra,
  });
  const notes = [
    note(0, 0, 5n), note(0, 2, 30n), note(0, 4, 10n), note(0, 6, 99n, { status: 'spent' }), note(0, 8, 50n, { asset: 2n }),
    note(0, 10, 0n), note(1, 0, 25n), note(1, 2, 8n),
  ];
  const usdc = { kind: 1, asset: 1n, sub: 0 };
  const ids = (ns: readonly OwnedNote[]) => ns.map((n) => `${n.tree}:${n.index}`);

  it('one action: the smallest single note that covers, from any tree', () => {
    const s = selectInputs(notes, usdc, 8n);
    expect(s.status).toBe('ready');
    if (s.status === 'ready') expect([s.tree, ids(s.notes)]).toEqual([1, ['1:2']]);
    expect(ids(selectNotes(notes, usdc, 26n)!)).toEqual(['0:2']);
  });

  it('one action: a covering pair is always from one tree', () => {
    const s = selectInputs(notes, usdc, 40n);
    expect(s.status === 'ready' && ids(s.notes)).toEqual(['0:2', '0:4']);
    // 30 (tree 0) + 25 (tree 1) would cover 55, but one proof has one root: no single action can.
    expect(selectNotes(notes, usdc, 41n)).toBeNull();
  });

  it('split across trees: parts of one tree each, adding up to the amount', () => {
    const s = selectInputs(notes, usdc, 50n);
    expect(s.status).toBe('split');
    if (s.status !== 'split') return;
    expect(s.reason).toBe('several-trees');
    expect(s.parts.map((p) => [p.tree, ids(p.notes), p.amount])).toEqual([[0, ['0:2', '0:4'], 40n], [1, ['1:0'], 10n]]);
    for (const p of s.parts) {
      expect(new Set(p.notes.map((n) => n.tree)).size).toBe(1);
      expect(p.amount <= p.notes.reduce((a, n) => a + n.amount, 0n)).toBe(true);
    }
  });

  it('split within one tree when two notes are not enough', () => {
    const s = selectInputs(notes.filter((n) => n.tree === 0), usdc, 44n);
    expect(s.status === 'split' && [s.reason, s.parts.map((p) => [ids(p.notes), p.amount])]).toEqual([
      'more-than-two-notes', [[['0:2', '0:4'], 40n], [['0:0'], 4n]],
    ]);
  });

  it('never uses spent, zero or other-class notes, and reports the shortfall', () => {
    expect(selectInputs(notes, usdc, 79n)).toEqual({ status: 'insufficient', available: 78n, shortfall: 1n });
    expect(() => selectNotes(notes, usdc, 79n)).toThrow(InsufficientBalanceError);
  });
});

describe('planTransact', () => {
  const alice = keysFor('alice');
  const tree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });
  const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
  const base = common(alice, tree);
  const usdc = { kind: 1, asset: 1n, sub: 0 };

  it('plans, proves and verifies a WITHDRAW of two notes to the origin wallet (128-byte proof)', async () => {
    const inputs = selectNotes(notes, usdc, 50_000_000n)!;
    expect(inputs.map((n) => n.index)).toEqual([11, 12]);
    const plan = planTransact({
      ...base, notes: inputs, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 50_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    });
    expect(plan.args.treeId).toBe(0);
    expect(plan.args.revealOrigin).toBe(1);
    expect(bytesToHex(plan.args.originOut)).toBe(fieldToHex(alice.origin));
    expect(bytesToHex(plan.args.recipient)).toBe(fx.wallets.alice.pubkey.hex);
    expect(plan.args.newMemo.length).toBe(0);
    expect(plan.extDataHash).toBe(extDataHash(plan.ext));
    expect(plan.ext.feeRecipient).toEqual(hexToBytes(fx.placeholders.feeRecipientTokenAccount.hex));
    expect(plan.change.amount).toBe(39_950_000n + 15_000_000n - 50_000_000n);
    expect(decryptMemo(alice.memoKey, plan.args.changeMemo)).toMatchObject({ kind: 1, amount: plan.change.amount, blinding: plan.change.blinding });
    const proof = await proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY });
    expect(await verifySpendProof(vk, proof.publicSignals, proof.proof128)).toBe(true);
    const args = withProof(plan, proof.proof128);
    expect(args.proof.length).toBe(128);
    expect(withProof(plan, proof.proof256).proof).toEqual(proof.proof128);
    expect(() => withProof(plan, new Uint8Array(100))).toThrow(/128-byte/);
    expect(bytesToHex(plan.nf1)).toBe(fieldToHex(inputs[0]!.nullifier!));
  });

  it('plans a BUY: shares mint class, memo amount 0, market bound, no reveal', () => {
    const inputs = selectNotes(notes, usdc, 10_000_000n)!;
    const plan = planTransact({
      ...base, notes: inputs, action: ACTION.BUY, side: 2, market: hexToBytes(fx.placeholders.market.hex),
      marketId: BigInt(fx.placeholders.marketId), outAmount: 10_000_000n, fee: 100_000n, minOutput: 1n, recipient: null,
    });
    expect(plan.mint).toMatchObject({ kind: KIND.SHARES, asset: BigInt(fx.placeholders.marketId), sub: 2 });
    expect(decryptMemo(alice.memoKey, plan.args.newMemo)).toMatchObject({ kind: 2, sub: 2, amount: 0n, blinding: plan.mint!.blinding });
    expect(plan.args.revealOrigin).toBe(0);
    expect(plan.args.originOut.every((b) => b === 0)).toBe(true);
    expect(plan.args.recipient.every((b) => b === 0)).toBe(true);
    expect(plan.built.inputs.kind).toBe(1n);
  });

  it('refuses a withdrawal to another wallet, a wrong class, and a fee that eats the amount', () => {
    const one = selectNotes(notes, usdc, 1_000_000n)!;
    const w = {
      ...base, notes: one, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 1_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    expect(() => planTransact({ ...w, recipient: fx.wallets.bob.pubkey.base58 })).toThrow(/origin/);
    expect(() => planTransact({ ...w, fee: 1_000_000n, maxFee: 1_000_000n })).toThrow(/exceed the fee/);
    expect(() =>
      planTransact({ ...w, action: ACTION.SELL, side: 1, market: hexToBytes(fx.placeholders.market.hex), marketId: 7n, minOutput: 200_000n }),
    ).toThrow(/is not a 2:7:1 note/);
  });

  it('applies the SELL amount rule: shares > 0 and minimum proceeds above the fee (§12)', () => {
    const one = selectNotes(notes, usdc, 1_000_000n)!;
    const sell = {
      ...base, notes: one, action: ACTION.SELL, side: 1, market: hexToBytes(fx.placeholders.market.hex), marketId: 7n,
      outAmount: 1_000_000n, fee: 100_000n, minOutput: 200_000n, recipient: null,
    };
    expect(() => planTransact({ ...sell, outAmount: 0n })).toThrow(/must be positive/);
    expect(() => planTransact({ ...sell, minOutput: 100_000n })).toThrow(/minimum proceeds/);
    expect(() => planTransact({ ...sell, outAmount: 50_000n })).toThrow(/is not a 2:7:1 note/);
  });

  it('caps the fee at maxFee (from /v1/config) and maxFee at MAX_FEE_CEILING (§12 F-01)', () => {
    const one = selectNotes(notes, usdc, 5_000_000n)!;
    const w = {
      ...base, notes: one, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 5_000_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    expect(planTransact({ ...w, fee: 500_000n, maxFee: 500_000n }).args.fee).toBe(500_000n);
    expect(() => planTransact({ ...w, fee: 500_001n, maxFee: 500_000n })).toThrow(/above the program's max_fee/);
    expect(() => planTransact({ ...w, fee: 100_000n, maxFee: MAX_FEE_CEILING + 1n })).toThrow(/maxFee/);
    expect(() => planTransact({ ...w, fee: -1n })).toThrow(/negative/);
  });

  it('names the side a WITHDRAW takes (0) when given an outcome, and the sides BUY/SELL/REDEEM take', () => {
    const one = selectNotes(notes, usdc, 5_000_000n)!;
    const w = {
      ...base, notes: one, action: ACTION.WITHDRAW, side: 1, market: null, marketId: null,
      outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    expect(() => planTransact(w)).toThrow('side must be 0 for WITHDRAW (got 1): a withdrawal takes no outcome');
    expect(() => planTransact({ ...w, side: 2 })).not.toThrow(/YES|NO/);
    expect(() => planTransact({ ...w, action: ACTION.BUY, side: 0, recipient: null, market: fx.wallets.alice.pubkey.base58, marketId: 1n }))
      .toThrow('side must be 1 (YES) or 2 (NO) for BUY, SELL and REDEEM (got 0)');
  });

  it('valid_until: defaults to now + 600, at most now + 3600, never in the past (§12 I-07)', () => {
    const one = selectNotes(notes, usdc, 5_000_000n)!;
    const w = {
      ...base, notes: one, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    const now = FIXTURE_NOW;
    const p = planTransact(w);
    expect(p.args.validUntil).toBe(now + DEFAULT_VALID_FOR);
    expect(p.ext.validUntil).toBe(now + DEFAULT_VALID_FOR);
    expect(planTransact({ ...w, validUntil: now + MAX_VALID_FOR }).args.validUntil).toBe(now + 3600n);
    expect(() => planTransact({ ...w, validUntil: now + MAX_VALID_FOR + 1n })).toThrow(/at most 3600 s/);
    expect(() => planTransact({ ...w, validUntil: now })).toThrow(/future/);
    // without `now` it uses the local clock
    const { now: _drop, ...noClock } = w;
    const t0 = BigInt(Math.floor(Date.now() / 1000));
    const live = planTransact(noClock).args.validUntil - t0;
    expect(live >= 599n && live <= 601n).toBe(true);
  });

  it('one proof, one tree: notes of another tree are refused, and tree 1 proves with treeId 1', async () => {
    const t1 = secondTree('alice', [30_000_000n, 7_000_000n]);
    const all = scanNotes(alice, [...chainLeaves(), ...t1], { spent: spentNullifiers() });
    const n1 = all.filter((n) => n.tree === 1);
    const n0 = all.find((n) => n.tree === 0 && n.index === 12)!;
    const w = {
      ...base, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    expect(() => planTransact({ ...w, notes: [n1[0]!] })).toThrow(/is not in tree 0/);
    expect(() => planTransact({ ...w, tree: treeOf(t1, 1), notes: [n1[0]!, n0] })).toThrow(/is not in tree 1/);
    const plan = planTransact({ ...w, tree: treeOf(t1, 1), notes: n1 });
    expect(plan.args.treeId).toBe(1);
    expect(plan.built.inputs.root).toBe(treeOf(t1, 1).root());
    const proof = await proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY });
    expect(await verifySpendProof(vk, proof.publicSignals, proof.proof128)).toBe(true);
  });
});

describe('disclosure receipts', () => {
  const alice = keysFor('alice');
  const leaves = chainLeaves();
  const notes = scanNotes(alice, leaves);

  it('a receipt names (tree, index), verifies against the leaf and names the origin wallet', () => {
    const n = notes.find((x) => x.index === 12)!;
    const r = noteReceipt(alice, fx.wallets.alice.pubkey.base58, n);
    expect([r.tree, r.index]).toEqual([0, 12]);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(verifyNoteReceipt(r, leaves[12]!.commitment)).toBe(true);
    expect(verifyNoteReceipt({ ...r, amount: (n.amount + 1n).toString() }, leaves[12]!.commitment)).toBe(false);
    expect(verifyNoteReceipt({ ...r, wallet: fx.wallets.bob.pubkey.hex }, leaves[12]!.commitment)).toBe(false);
    expect(verifyNoteReceipt(r, leaves[11]!.commitment)).toBe(false);
  });

  it('refuses to issue a receipt naming another wallet', () => {
    expect(() => noteReceipt(alice, fx.wallets.bob.pubkey.base58, notes[0]!)).toThrow(/origin/);
  });
});

describe('createWorkerProver', () => {
  /** In-process stand-in for `new Worker(prover-worker)`: same message protocol, same serialization. */
  function fakeWorker(): WorkerLike {
    const listeners: { message: ((e: { data: ProverResponse }) => void)[]; error: ((e: { message?: string }) => void)[] } = { message: [], error: [] };
    const emit = (data: ProverResponse) => {
      const copy = structuredClone(data);
      for (const l of listeners.message) l({ data: copy });
    };
    return {
      postMessage(req: ProverRequest) {
        const r = structuredClone(req);
        void proveSpend(deserializeInputs(r.inputs), {
          wasmUrl: r.wasmUrl, zkeyUrl: r.zkeyUrl, onProgress: (progress) => emit({ id: r.id, type: 'progress', progress }),
        }).then(
          ({ proof, publicSignals }) => emit({ id: r.id, type: 'result', proof, publicSignals }),
          (err: unknown) => emit({ id: r.id, type: 'error', message: String(err) }),
        );
      },
      addEventListener(type: 'message' | 'error', l: never) {
        (listeners[type] as unknown[]).push(l);
      },
      terminate() {},
    } as WorkerLike;
  }

  it('round-trips inputs and returns a verifying 128-byte proof with progress', async () => {
    const alice = keysFor('alice');
    const tree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });
    const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
    const plan = planTransact({
      ...common(alice, tree), notes: [notes.find((n) => n.index === 9)!], action: ACTION.WITHDRAW, side: 0, market: null,
      marketId: null, outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: hexToBytes(fx.wallets.alice.pubkey.hex),
    });
    expect(deserializeInputs(JSON.parse(JSON.stringify(serializeInputs(plan.built.inputs))))).toEqual(plan.built.inputs);
    const prover = createWorkerProver(fakeWorker());
    const fractions: number[] = [];
    const res = await prover.proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY, onProgress: (p) => fractions.push(p.fraction) });
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.every((f, i) => i === 0 || f >= (fractions[i - 1] ?? 0))).toBe(true);
    expect(res.proof128.length).toBe(128);
    expect(await verifySpendProof(vk, res.publicSignals, res.proof128)).toBe(true);
  });
});
