// Review I-02: nullifier = P(sk, commitment), so a blinding reused with the same amount gives the same commitment and
// the same nullifier, and one of the two notes can never be spent. Every blinding (deposit, change, minted note,
// dummy input) and every memo IV must come from the CSPRNG, and no public API may take one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bigIntToBytes, bytesToHex, fieldFromBytes, hexToBytes } from '../src/bytes.js';
import { ACTION } from '../src/constants.js';
import { commitment, nullifier, ownerBlindFor } from '../src/notes.js';
import { buildSpendInputs } from '../src/spend.js';
import { IncrementalTree } from '../src/tree.js';
import { type TransactRequest, planTransact, prepareDeposit, rebasePlan, scanNotes } from '../src/wallet.js';
import { chainLeaves, common, fx, keysFor, spentNullifiers } from './helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const alice = keysFor('alice');
const tree = () => IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });
const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
const note9 = notes.find((n) => n.index === 9)!;
const buyRequest = (): TransactRequest => ({
  ...common(alice, tree()), notes: [note9], action: ACTION.BUY, side: 1, market: hexToBytes(fx.placeholders.market.hex),
  marketId: BigInt(fx.placeholders.marketId), outAmount: 5_000_000n, fee: 100_000n, minOutput: 1n, recipient: null,
});

/** Records every buffer the CSPRNG fills (the real one keeps filling it). */
function recordRandomness(): Uint8Array[] {
  const seen: Uint8Array[] = [];
  const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
    const r = real(a as unknown as Uint8Array);
    seen.push(Uint8Array.from(r));
    return a;
  });
  return seen;
}

describe('I-02: blindings come from the CSPRNG', () => {
  it('prepareDeposit: blinding and IV are exactly what getRandomValues returned (fixture deposits reproduced)', () => {
    for (const d of fx.deposits) {
      // 64 bytes whose value mod r is the fixture blinding, then the fixture memo IV.
      const queue = [Uint8Array.from([...new Uint8Array(32), ...bigIntToBytes(BigInt(d.blinding), 32)]), hexToBytes(d.memoHex).slice(0, 12)];
      const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
        const next = queue.shift();
        const buf = a as unknown as Uint8Array;
        if (!next || next.length !== buf.length) throw new Error('unexpected randomness request');
        buf.set(next);
        return a;
      });
      const plan = prepareDeposit(keysFor(d.wallet), BigInt(d.amount));
      expect(spy).toHaveBeenCalledTimes(2);
      expect(queue).toHaveLength(0);
      expect(plan.blinding.toString()).toBe(d.blinding);
      expect(plan.inner.toString()).toBe(d.inner);
      expect(bytesToHex(plan.memo)).toBe(d.memoHex);
      expect(plan.commitment.toString()).toBe(d.commitment);
      vi.restoreAllMocks();
    }
  });

  it('planTransact: change, mint and dummy blindings and both memo IVs are all CSPRNG output', () => {
    const seen = recordRandomness();
    const plan = planTransact(buyRequest());
    const fields = seen.filter((b) => b.length === 64).map(fieldFromBytes);
    const ivs = seen.filter((b) => b.length === 12).map(bytesToHex);
    expect(fields).toHaveLength(3);
    expect(fields).toContain(plan.change.blinding);
    expect(fields).toContain(plan.mint!.blinding);
    expect(fields).toContain(plan.built.inputs.inBlinding[1]); // the dummy input
    expect(ivs).toEqual([bytesToHex(plan.args.changeMemo.slice(0, 12)), bytesToHex(plan.args.newMemo.slice(0, 12))]);
  });

  it('without a secure random source nothing is created (no Math.random fallback)', () => {
    vi.stubGlobal('crypto', undefined);
    expect(() => prepareDeposit(alice, 1_000_000n)).toThrow(/no secure random source/);
    expect(() => planTransact(buyRequest())).toThrow(/no secure random source/);
  });
});

describe('I-02: no API reuses a blinding', () => {
  it('a reused blinding would collide: same amount + blinding = same commitment = same nullifier', () => {
    const ob = ownerBlindFor(alice.pk, 42n, alice.origin);
    const c1 = commitment({ kind: 1, asset: 1n, sub: 0, amount: 5n, ownerBlind: ob });
    const c2 = commitment({ kind: 1, asset: 1n, sub: 0, amount: 5n, ownerBlind: ob });
    expect(nullifier(alice.sk, c1)).toBe(nullifier(alice.sk, c2));
  });

  it('300 deposits of the same amount: 300 different blindings and commitments', () => {
    const plans = Array.from({ length: 300 }, () => prepareDeposit(alice, 1_000_000n));
    expect(new Set(plans.map((p) => p.blinding)).size).toBe(300);
    expect(new Set(plans.map((p) => p.commitment)).size).toBe(300);
    expect(new Set(plans.map((p) => bytesToHex(p.memo.slice(0, 12)))).size).toBe(300);
  });

  it('the same action planned 20 times: fresh change and mint blindings every time, never equal to each other', () => {
    const plans = Array.from({ length: 20 }, () => planTransact(buyRequest()));
    const change = plans.map((p) => p.change.blinding);
    const mint = plans.map((p) => p.mint!.blinding);
    expect(new Set([...change, ...mint]).size).toBe(40);
    expect(new Set(plans.map((p) => p.built.changeCommitment)).size).toBe(20);
    expect(new Set(plans.map((p) => p.built.mintOwnerBlind)).size).toBe(20);
  });

  it('blinding options are gone: passing one anyway (old call sites) has no effect', () => {
    // @ts-expect-error prepareDeposit takes no options (blinding, iv) any more
    const d = prepareDeposit(alice, 1_000_000n, { blinding: 42n, iv: new Uint8Array(12) });
    expect(d.blinding).not.toBe(42n);
    expect(bytesToHex(d.memo.slice(0, 12))).not.toBe('00'.repeat(12));

    const req = { ...buyRequest(), testing: { changeBlinding: 42n, mintBlinding: 43n, changeIv: new Uint8Array(12), mintIv: new Uint8Array(12) } };
    const p = planTransact(req);
    expect([p.change.blinding, p.mint!.blinding]).not.toContain(42n);
    expect(p.change.blinding).not.toBe(43n);

    const built = buildSpendInputs({
      sk: alice.sk, origin: alice.origin, tree: tree(), kind: 1, asset: 1n, sub: 0,
      notes: [{ amount: note9.amount, blinding: note9.blinding, index: note9.index }], outAmount: 1n, revealOrigin: false, extDataHash: 1n,
      // @ts-expect-error buildSpendInputs takes no change blinding
      changeBlinding: 42n,
    });
    expect(built.changeBlinding).not.toBe(42n);
  });

  it('re-proving reuses blindings only for the same nullifiers, and only for plans the planner made', () => {
    const plan = planTransact(buyRequest());
    const later = tree();
    later.insertPair(5n, 6n);
    const next = rebasePlan(plan, later);
    expect([next.nf1, next.nf2, next.change.blinding]).toEqual([plan.nf1, plan.nf2, plan.change.blinding]);
    const forged = { ...plan, change: { ...plan.change, blinding: 42n } };
    expect(() => rebasePlan(forged, later)).toThrow(/blindings cannot be supplied/);
  });
});
