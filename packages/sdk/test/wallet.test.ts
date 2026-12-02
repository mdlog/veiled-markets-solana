// wallet: finding notes from the fixture chain state, selection, planning a new action end to end (plan -> prove
// -> verify), disclosure receipts, and the Web Worker client protocol.
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { bytesToHex, fieldToHex, hexToBytes } from '../src/bytes.js';
import { ACTION, KIND } from '../src/constants.js';
import { extDataHash } from '../src/ext.js';
import { decryptMemo } from '../src/memo.js';
import { deriveKeys, origin } from '../src/notes.js';
import { proveSpend, terminateProver, verifySpendProof, type VerificationKey } from '../src/prover.js';
import {
  type ProverRequest, type ProverResponse, type WorkerLike, createWorkerProver, deserializeInputs,
} from '../src/spend.js';
import { IncrementalTree } from '../src/tree.js';
import {
  InsufficientBalanceError, type OwnedNote, type SpendingKeys, type TreeLeaf, balances, exportViewingKey,
  importViewingKey, noteReceipt, planTransact, prepareDeposit, scanNotes, selectNotes, verifyNoteReceipt, withProof,
} from '../src/wallet.js';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
interface Fx {
  placeholders: { programId: { hex: string }; cluster: number; market: { hex: string }; marketId: string; feeRecipientTokenAccount: { hex: string }; validUntil: string };
  wallets: Record<'alice' | 'bob', { pubkey: { base58: string; hex: string }; signatureHex: string }>;
  deposits: { index: number; commitment: string; memoHex: string }[];
  transacts: Record<string, {
    nf1: string; nf2: string;
    args: { new_memo: string; change_memo: string };
    minted: { assumedAmount: string } | null;
    insert: { index: number; left: string; right: string } | null;
  }>;
  tree: { leaves: string[] };
}
const fx = JSON.parse(read('../../../circuits/fixtures/v2.json')) as Fx;
const vk = JSON.parse(read('../../../circuits/build/verification_key.json')) as VerificationKey;
const WASM = new URL('../../../circuits/build/spend_v2.wasm', import.meta.url).pathname;
const ZKEY = new URL('../../../circuits/build/spend_v2_final.zkey', import.meta.url).pathname;

/** The chain as the indexer would serve it: every leaf with its memo and minted amount. */
function chainLeaves(): TreeLeaf[] {
  const leaves: TreeLeaf[] = fx.tree.leaves.map((c, index) => ({ index, commitment: BigInt(c), memo: new Uint8Array(0) }));
  for (const d of fx.deposits) leaves[d.index]!.memo = hexToBytes(d.memoHex);
  for (const t of Object.values(fx.transacts)) {
    if (!t.insert) continue;
    leaves[t.insert.index]!.memo = hexToBytes(t.args.change_memo);
    const right = leaves[t.insert.index + 1]!;
    right.memo = hexToBytes(t.args.new_memo);
    right.mintedAmount = t.minted ? BigInt(t.minted.assumedAmount) : null;
  }
  return leaves;
}
const spentNullifiers = () => Object.values(fx.transacts).flatMap((t) => [BigInt(t.nf1), BigInt(t.nf2)]);

function keysFor(name: 'alice' | 'bob'): SpendingKeys {
  const w = fx.wallets[name];
  return { ...deriveKeys(hexToBytes(w.signatureHex)), origin: origin(w.pubkey.base58) };
}

afterAll(async () => {
  await terminateProver();
});

describe('scanNotes', () => {
  const leaves = chainLeaves();

  it("finds exactly Alice's notes, with minted amounts and spent status", () => {
    const notes = scanNotes(keysFor('alice'), leaves, { spent: spentNullifiers() });
    const view = notes.map((n) => [n.index, n.kind, n.amount, n.status, n.minted]);
    expect(view).toEqual([
      [0, 1, 100_000_000n, 'spent', false], //   D1, spent by BUY
      [4, 1, 25_000_000n, 'spent', false], //    D3, spent by WITHDRAW
      [6, 1, 60_000_000n, 'spent', false], //    BUY change, spent by WITHDRAW
      [7, 2, 70_000_000n, 'spent', true], //     BUY shares, spent by SELL
      [8, 2, 40_000_000n, 'spent', false], //    SELL change, spent by REDEEM
      [9, 1, 14_000_000n, 'unspent', true], //   SELL proceeds
      [10, 2, 0n, 'unspent', false], //          REDEEM change (zero)
      [11, 1, 39_950_000n, 'unspent', true], //  REDEEM proceeds
      [12, 1, 15_000_000n, 'unspent', false], // WITHDRAW change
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
});

describe('prepareDeposit', () => {
  it('reproduces the fixture deposit (inner, memo, commitment) and the memo scans back', () => {
    interface Dep { wallet: 'alice' | 'bob'; amount: string; blinding: string; inner: string; commitment: string; memoHex: string; index: number }
    const deps = (fx as unknown as { deposits: Dep[] }).deposits;
    for (const d of deps) {
      const k = keysFor(d.wallet);
      const plan = prepareDeposit(k, BigInt(d.amount), { blinding: BigInt(d.blinding), iv: hexToBytes(d.memoHex).slice(0, 12) });
      expect(plan.inner.toString()).toBe(d.inner);
      expect(bytesToHex(plan.memo)).toBe(d.memoHex);
      expect(plan.commitment.toString()).toBe(d.commitment);
      const found = scanNotes(k, [{ index: d.index, commitment: plan.commitment, memo: plan.memo }]);
      expect(found.map((n) => n.amount)).toEqual([BigInt(d.amount)]);
    }
    expect(() => prepareDeposit(keysFor('alice'), 0n)).toThrow(/positive/);
  });
});

describe('selectNotes', () => {
  const note = (index: number, amount: bigint, extra: Partial<OwnedNote> = {}): OwnedNote => ({
    index, commitment: 0n, kind: 1, asset: 1n, sub: 0, amount, blinding: 1n, nullifier: 0n, status: 'unspent', minted: false, ...extra,
  });
  const notes = [note(0, 5n), note(2, 30n), note(4, 10n), note(6, 99n, { status: 'spent' }), note(8, 50n, { asset: 2n }), note(10, 0n)];
  const usdc = { kind: 1, asset: 1n, sub: 0 };

  it('prefers the smallest single note that covers the amount', () => {
    expect(selectNotes(notes, usdc, 8n)!.map((n) => n.index)).toEqual([4]);
  });
  it('falls back to the two largest', () => {
    expect(selectNotes(notes, usdc, 40n)!.map((n) => n.index)).toEqual([2, 4]);
  });
  it('asks for a merge when two notes are not enough', () => {
    expect(selectNotes(notes, usdc, 45n)).toBeNull();
  });
  it('never uses spent, zero or other-class notes, and reports the shortfall', () => {
    expect(() => selectNotes(notes, usdc, 46n)).toThrow(InsufficientBalanceError);
  });
});

describe('planTransact', () => {
  const alice = keysFor('alice');
  const tree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt));
  const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
  const common = {
    keys: alice,
    tree,
    programId: hexToBytes(fx.placeholders.programId.hex),
    cluster: fx.placeholders.cluster,
    feeRecipient: hexToBytes(fx.placeholders.feeRecipientTokenAccount.hex),
    validUntil: BigInt(fx.placeholders.validUntil),
  };

  it('plans, proves and verifies a WITHDRAW of two notes to the origin wallet', async () => {
    const inputs = selectNotes(notes, { kind: 1, asset: 1n, sub: 0 }, 50_000_000n)!;
    expect(inputs.map((n) => n.index)).toEqual([11, 12]);
    const plan = planTransact({
      ...common, notes: inputs, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 50_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    });
    expect(plan.args.revealOrigin).toBe(1);
    expect(bytesToHex(plan.args.originOut)).toBe(fieldToHex(alice.origin));
    expect(bytesToHex(plan.args.recipient)).toBe(fx.wallets.alice.pubkey.hex);
    expect(plan.args.newMemo.length).toBe(0);
    expect(plan.extDataHash).toBe(extDataHash(plan.ext));
    expect(plan.change.amount).toBe(39_950_000n + 15_000_000n - 50_000_000n);
    // the change memo opens to the change note
    expect(decryptMemo(alice.memoKey, plan.args.changeMemo)).toMatchObject({ kind: 1, amount: plan.change.amount, blinding: plan.change.blinding });
    const proof = await proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY });
    expect(await verifySpendProof(vk, proof.publicSignals, proof.proof256)).toBe(true);
    const args = withProof(plan, proof.proof256);
    expect(args.proof.length).toBe(256);
    expect(bytesToHex(plan.nf1)).toBe(fieldToHex(inputs[0]!.nullifier!));
  });

  it('plans a BUY: shares mint class, memo amount 0, market bound, no reveal', () => {
    const inputs = selectNotes(notes, { kind: 1, asset: 1n, sub: 0 }, 10_000_000n)!;
    const plan = planTransact({
      ...common, notes: inputs, action: ACTION.BUY, side: 2, market: hexToBytes(fx.placeholders.market.hex),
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
    const usdc = selectNotes(notes, { kind: 1, asset: 1n, sub: 0 }, 1_000_000n)!;
    const base = {
      ...common, notes: usdc, action: ACTION.WITHDRAW, side: 0, market: null, marketId: null,
      outAmount: 1_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
    };
    expect(() => planTransact({ ...base, recipient: fx.wallets.bob.pubkey.base58 })).toThrow(/origin/);
    expect(() => planTransact({ ...base, fee: 1_000_000n })).toThrow(/exceed the fee/);
    expect(() =>
      planTransact({ ...base, action: ACTION.SELL, side: 1, market: hexToBytes(fx.placeholders.market.hex), marketId: 7n, minOutput: 200_000n }),
    ).toThrow(/is not a 2:7:1 note/);
  });

  it('applies the SELL amount rule: shares > 0 and minimum proceeds above the fee (§12)', () => {
    const usdc = selectNotes(notes, { kind: 1, asset: 1n, sub: 0 }, 1_000_000n)!;
    const sell = {
      ...common, notes: usdc, action: ACTION.SELL, side: 1, market: hexToBytes(fx.placeholders.market.hex), marketId: 7n,
      outAmount: 1_000_000n, fee: 100_000n, minOutput: 200_000n, recipient: null,
    };
    expect(() => planTransact({ ...sell, outAmount: 0n })).toThrow(/must be positive/);
    expect(() => planTransact({ ...sell, minOutput: 100_000n })).toThrow(/minimum proceeds/);
    // Shares at or below the fee are allowed for SELL (different units); the class check fires next.
    expect(() => planTransact({ ...sell, outAmount: 50_000n })).toThrow(/is not a 2:7:1 note/);
  });
});

describe('disclosure receipts', () => {
  const alice = keysFor('alice');
  const leaves = chainLeaves();
  const notes = scanNotes(alice, leaves);

  it('a receipt verifies against the leaf and names the origin wallet', () => {
    const n = notes.find((x) => x.index === 12)!;
    const r = noteReceipt(alice, fx.wallets.alice.pubkey.base58, n);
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

  it('round-trips inputs and returns a verifying 256-byte proof with progress', async () => {
    const alice = keysFor('alice');
    const tree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt));
    const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
    const plan = planTransact({
      keys: alice, tree, notes: [notes.find((n) => n.index === 9)!], action: ACTION.WITHDRAW, side: 0, market: null,
      marketId: null, outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: hexToBytes(fx.wallets.alice.pubkey.hex),
      programId: hexToBytes(fx.placeholders.programId.hex), cluster: fx.placeholders.cluster,
      feeRecipient: hexToBytes(fx.placeholders.feeRecipientTokenAccount.hex), validUntil: BigInt(fx.placeholders.validUntil),
    });
    expect(deserializeInputs(JSON.parse(JSON.stringify((await import('../src/spend.js')).serializeInputs(plan.built.inputs))))).toEqual(plan.built.inputs);
    const prover = createWorkerProver(fakeWorker());
    const fractions: number[] = [];
    const res = await prover.proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY, onProgress: (p) => fractions.push(p.fraction) });
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.every((f, i) => i === 0 || f >= (fractions[i - 1] ?? 0))).toBe(true);
    expect(await verifySpendProof(vk, res.publicSignals, res.proof256)).toBe(true);
  });
});
