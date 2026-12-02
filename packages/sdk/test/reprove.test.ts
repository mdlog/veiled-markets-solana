// Re-proving on UnknownRoot (§12 F-03): rebasePlan keeps the spend and only moves the root; proveAndSubmit retries
// against the latest root of the same tree, resends when the root has not moved, and stops at maxAttempts.
import { afterAll, describe, expect, it } from 'vitest';
import { bytesToHex, randomField } from '../src/bytes.js';
import { ACTION } from '../src/constants.js';
import { proveSpend, terminateProver, verifySpendProof } from '../src/prover.js';
import { IncrementalTree } from '../src/tree.js';
import {
  PlanExpiredError, type TransactArgs, type TransactPlan, UnknownRootError, isUnknownRootError, planTransact,
  proveAndSubmit, rebasePlan, scanNotes,
} from '../src/wallet.js';
import { WASM, ZKEY, chainLeaves, common, fx, keysFor, spentNullifiers, vk } from './helpers.js';

afterAll(async () => {
  await terminateProver();
});

const alice = keysFor('alice');
const leaves0 = fx.tree.leaves.map(BigInt);
const tree0 = () => IncrementalTree.fromLeaves(leaves0, { id: 0 });
/** Tree 0 after `pairs` more inserts by other users. */
const grown = (pairs: number) => {
  const t = tree0();
  for (let i = 0; i < pairs; i++) t.insertPair(randomField(), randomField());
  return t;
};

function withdrawPlan(): TransactPlan {
  const notes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
  return planTransact({
    ...common(alice, tree0()), notes: [notes.find((n) => n.index === 9)!], action: ACTION.WITHDRAW, side: 0,
    market: null, marketId: null, outAmount: 5_000_000n, fee: 100_000n, minOutput: 0n, recipient: fx.wallets.alice.pubkey.base58,
  });
}

const unknownRoot = () => Object.assign(new Error('root is not one of the recent tree roots'), { status: 400, code: 'unknown_root' });
const fakeProve = async () => ({ proof128: new Uint8Array(128).fill(7) });

describe('rebasePlan', () => {
  it('same notes, nullifiers, change, mint, memos and ext; new root and paths', () => {
    const plan = withdrawPlan();
    const later = grown(3);
    const next = rebasePlan(plan, later);
    expect(next.built.inputs.root).toBe(later.root());
    expect(next.built.inputs.root).not.toBe(plan.built.inputs.root);
    expect(bytesToHex(next.args.root)).not.toBe(bytesToHex(plan.args.root));
    expect([next.nf1, next.nf2]).toEqual([plan.nf1, plan.nf2]);
    expect(next.built.changeCommitment).toBe(plan.built.changeCommitment);
    expect(next.built.mintOwnerBlind).toBe(plan.built.mintOwnerBlind);
    expect(next.extDataHash).toBe(plan.extDataHash);
    expect(next.args.changeMemo).toEqual(plan.args.changeMemo);
    expect(next.args.treeId).toBe(0);
    expect(next.built.inputs.inBlinding).toEqual(plan.built.inputs.inBlinding); // the dummy too: same nullifier2
  });

  it('only takes plans from planTransact / rebasePlan, and only the same tree', () => {
    const plan = withdrawPlan();
    expect(() => rebasePlan({ ...plan }, grown(1))).toThrow(/returned by planTransact/);
    expect(() => rebasePlan(JSON.parse(JSON.stringify(plan, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))) as TransactPlan, grown(1))).toThrow(/returned by planTransact/);
    expect(() => rebasePlan(plan, IncrementalTree.fromLeaves(leaves0, { id: 1 }))).toThrow(/not the plan's tree 0/);
    expect(() => rebasePlan(plan, new IncrementalTree({ id: 0 }))).toThrow(/is not in the tree/);
    expect(() => rebasePlan(rebasePlan(plan, grown(1)), grown(2))).not.toThrow();
  });
});

describe('isUnknownRootError', () => {
  it('recognises the relayer, a relayed simulation and an Anchor error', () => {
    expect(isUnknownRootError(unknownRoot())).toBe(true);
    expect(isUnknownRootError({
      status: 422, code: 'simulation_failed', message: 'UnknownRoot (6003): Root is not one of the recent roots (notes are not spent)',
    })).toBe(true);
    expect(isUnknownRootError({
      code: 'simulation_failed', message: 'custom program error 6003',
      details: { program_error: 6003, logs: ['Program log: AnchorError occurred. Error Code: UnknownRoot. Error Number: 6003.'] },
    })).toBe(true);
    expect(isUnknownRootError({ error: { errorCode: { code: 'UnknownRoot', number: 6003 } } })).toBe(true);
    expect(isUnknownRootError({ logs: ['Error Code: UnknownRoot'] })).toBe(true);
  });

  it('ignores everything else', () => {
    for (const e of [null, undefined, 'UnknownRoot', new Error('boom'), { code: 'invalid_proof' }, { code: 'simulation_failed', message: 'NullifierUsed' }]) {
      expect(isUnknownRootError(e)).toBe(false);
    }
  });
});

describe('proveAndSubmit', () => {
  it('re-proves against the latest root after UnknownRoot; the new proof verifies', async () => {
    const plan = withdrawPlan();
    const later = grown(2);
    const sent: TransactArgs[] = [];
    const retries: boolean[] = [];
    const res = await proveAndSubmit(plan, {
      prove: (inputs) => proveSpend(inputs, { wasmUrl: WASM, zkeyUrl: ZKEY }),
      latestTree: async (id) => {
        expect(id).toBe(0);
        return later;
      },
      submit: async (args, p) => {
        sent.push(args);
        if (sent.length === 1) throw unknownRoot();
        expect(await verifySpendProof(vk, p.built.publicSignals.map(String), args.proof)).toBe(true);
        return 'signature';
      },
      onRetry: (e) => retries.push(e.reproved),
    });
    expect(res).toMatchObject({ result: 'signature', attempts: 2, proofs: 2 });
    expect(retries).toEqual([true]);
    expect(bytesToHex(sent[1]!.root)).not.toBe(bytesToHex(sent[0]!.root));
    expect(res.plan.built.inputs.root).toBe(later.root());
    expect(sent[1]!.changeCommitment).toEqual(sent[0]!.changeCommitment);
    expect(res.plan.nf1).toEqual(plan.nf1);
  });

  it('resends the same proof (no re-proof) when the latest root it can see is the rejected one', async () => {
    const plan = withdrawPlan();
    let calls = 0;
    const res = await proveAndSubmit(plan, {
      prove: fakeProve,
      latestTree: async () => tree0(),
      submit: async () => {
        if (++calls === 1) throw unknownRoot();
        return 'ok';
      },
      retryDelayMs: 0,
    });
    expect(res).toMatchObject({ result: 'ok', attempts: 2, proofs: 1 });
  });

  it('stops after maxAttempts with UnknownRootError; other errors are thrown at once', async () => {
    const plan = withdrawPlan();
    let pairs = 0;
    const failing = proveAndSubmit(plan, {
      prove: fakeProve,
      latestTree: async () => grown(++pairs),
      submit: async () => {
        throw unknownRoot();
      },
      maxAttempts: 3,
    });
    await expect(failing).rejects.toBeInstanceOf(UnknownRootError);
    await expect(failing).rejects.toMatchObject({ attempts: 3 });
    expect(pairs).toBe(2);

    let fetched = false;
    await expect(proveAndSubmit(plan, {
      prove: fakeProve,
      latestTree: async () => {
        fetched = true;
        return tree0();
      },
      submit: async () => {
        throw Object.assign(new Error('nullifier already used'), { code: 'nullifier_used' });
      },
    })).rejects.toMatchObject({ code: 'nullifier_used' });
    expect(fetched).toBe(false);
  });

  it('does not retry a plan past its validUntil, and refuses a plan it did not make', async () => {
    const plan = withdrawPlan();
    await expect(proveAndSubmit(plan, {
      prove: fakeProve,
      latestTree: async () => grown(1),
      submit: async () => {
        throw unknownRoot();
      },
      now: () => plan.args.validUntil,
    })).rejects.toBeInstanceOf(PlanExpiredError);
    await expect(proveAndSubmit({ ...plan }, { prove: fakeProve, latestTree: async () => tree0(), submit: async () => 'x' }))
      .rejects.toThrow(/returned by planTransact/);
    await expect(proveAndSubmit(plan, { prove: fakeProve, latestTree: async () => tree0(), submit: async () => 'x', maxAttempts: 0 }))
      .rejects.toThrow(/maxAttempts/);
  });
});
