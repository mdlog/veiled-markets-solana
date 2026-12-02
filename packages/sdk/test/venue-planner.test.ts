// planTransact for venue actions 5-11 (§2.2): spent/minted note kinds, amount rules, side semantics,
// reveal_origin = 0 and recipient = default; actions 12-15 reject with UnsupportedAction.
import { describe, expect, it } from 'vitest';
import { ACTION, KIND } from '../src/constants.js';
import { commitment, ownerBlindFor } from '../src/notes.js';
import { IncrementalTree } from '../src/tree.js';
import { type OwnedNote, UnsupportedAction, planTransact, scanNotes } from '../src/wallet.js';
import { FIXTURE_NOW, chainLeaves, common, fx, keysFor, spentNullifiers } from './helpers.js';
import { marketPda } from '../src/venue/ids.js';

const alice = keysFor('alice');
const MARKET_ID = 424_242n;
const market = marketPda(MARKET_ID);

/** A note of any kind that really sits in its own one-leaf tree, so planTransact can build its path. */
function craftedNote(kind: number, asset: bigint, sub: number, amount: bigint): { note: OwnedNote; tree: IncrementalTree } {
  const blinding = 987_654_321n;
  const c = commitment({ kind, asset, sub, amount, ownerBlind: ownerBlindFor(alice.pk, blinding, alice.origin) });
  const tree = IncrementalTree.fromLeaves([c, 0n], { id: 0 });
  return {
    tree,
    note: { tree: 0, index: 0, commitment: c, kind, asset, sub, amount, blinding, nullifier: 1n, status: 'unspent', minted: false },
  };
}

const usdcNotes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
const usdcTree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });

function plan(action: number, side: number, notes: readonly OwnedNote[], tree: IncrementalTree, extra: { outAmount?: bigint; minOutput?: bigint } = {}) {
  return planTransact({
    ...common(alice, tree), notes, action, side, market, marketId: MARKET_ID,
    outAmount: extra.outAmount ?? 1_000_000n, fee: 100_000n, minOutput: extra.minOutput ?? 0n, recipient: null,
    now: FIXTURE_NOW,
  });
}

describe('venue planner (actions 5-11)', () => {
  it('MKT_BUY spends USDC (1) and mints venue shares (6) with side = outcome', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 1_000_000n).slice(0, 1);
    const p = plan(ACTION.MKT_BUY, 3, inputs, usdcTree, { minOutput: 500n });
    expect(p.mint).toMatchObject({ kind: KIND.VENUE_SHARES, asset: MARKET_ID, sub: 3 });
    expect(p.change).toMatchObject({ kind: KIND.USDC });
    expect(p.args).toMatchObject({ action: 5, side: 3, revealOrigin: 0, minOutput: 500n });
    expect(p.args.recipient.every((b) => b === 0)).toBe(true);
    expect(p.args.originOut.every((b) => b === 0)).toBe(true);
    expect(p.ext.market).toBe(market);
  });

  it('MKT_SELL spends venue shares and mints USDC; min proceeds must exceed the fee', () => {
    const { note, tree } = craftedNote(KIND.VENUE_SHARES, MARKET_ID, 2, 5_000_000n);
    const p = plan(ACTION.MKT_SELL, 2, [note], tree, { minOutput: 200_000n });
    expect(p.mint).toMatchObject({ kind: KIND.USDC, asset: 1n, sub: 0 });
    expect(p.change).toMatchObject({ kind: KIND.VENUE_SHARES, sub: 2 });
    expect(() => plan(ACTION.MKT_SELL, 2, [note], tree, { minOutput: 100_000n })).toThrow(/minimum proceeds/);
    expect(() => plan(ACTION.MKT_SELL, 2, [note], tree, { outAmount: 0n, minOutput: 200_000n })).toThrow(/must be positive/);
  });

  it('MKT_REDEEM / MKT_REFUND spend venue shares, mint USDC, and bind min_output = 0', () => {
    for (const action of [ACTION.MKT_REDEEM, ACTION.MKT_REFUND]) {
      const { note, tree } = craftedNote(KIND.VENUE_SHARES, MARKET_ID, 4, 5_000_000n);
      const p = plan(action, 4, [note], tree);
      expect(p.mint).toMatchObject({ kind: KIND.USDC });
      expect(p.args.minOutput).toBe(0n);
      expect(() => plan(action, 4, [note], tree, { minOutput: 1n })).toThrow(/must be 0/);
    }
  });

  it('LP_ADD spends USDC and mints an LP note (3) with side 0', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 1_000_000n).slice(0, 1);
    const p = plan(ACTION.LP_ADD, 0, inputs, usdcTree, { minOutput: 900n });
    expect(p.mint).toMatchObject({ kind: KIND.LP, asset: MARKET_ID, sub: 0 });
    expect(() => plan(ACTION.LP_ADD, 1, inputs, usdcTree)).toThrow(/side must be 0/);
  });

  it('LP_WITHDRAW spends the LP note and mints USDC', () => {
    const { note, tree } = craftedNote(KIND.LP, MARKET_ID, 0, 5_000_000n);
    const p = plan(ACTION.LP_WITHDRAW, 0, [note], tree, { minOutput: 400_000n });
    expect(p.mint).toMatchObject({ kind: KIND.USDC });
    expect(p.change).toMatchObject({ kind: KIND.LP });
  });

  it('MKT_CREATE spends USDC and mints the creator LP note; side is the outcome count (2..4)', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 1_000_000n).slice(0, 1);
    const p = plan(ACTION.MKT_CREATE, 3, inputs, usdcTree, { minOutput: 900n });
    expect(p.mint).toMatchObject({ kind: KIND.LP, asset: MARKET_ID, sub: 0 });
    expect(p.args.side).toBe(3);
    expect(() => plan(ACTION.MKT_CREATE, 1, inputs, usdcTree)).toThrow(/number of outcomes/);
    expect(() => plan(ACTION.MKT_CREATE, 5, inputs, usdcTree)).toThrow(/number of outcomes/);
  });

  it('venue outcomes are 1..4, and a wrong note class is refused', () => {
    const { note, tree } = craftedNote(KIND.VENUE_SHARES, MARKET_ID, 2, 5_000_000n);
    expect(() => plan(ACTION.MKT_SELL, 5, [note], tree, { minOutput: 200_000n })).toThrow(/outcome \(1\.\.4\)/);
    expect(() => plan(ACTION.MKT_SELL, 2, [{ ...note, kind: KIND.SHARES }], tree, { minOutput: 200_000n })).toThrow(/is not a 6:/);
  });

  it('actions 12-15 (turbo, parlay) reject with the typed UnsupportedAction error', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1).slice(0, 1);
    for (const action of [ACTION.TURBO_BET, ACTION.TURBO_CLAIM, ACTION.PARLAY_BUY, ACTION.PARLAY_CLAIM]) {
      try {
        plan(action, 1, inputs, usdcTree);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(UnsupportedAction);
        expect((e as UnsupportedAction).code).toBe('UnsupportedAction');
        expect((e as UnsupportedAction).action).toBe(action);
      }
    }
    expect(() => plan(99, 1, inputs, usdcTree)).toThrow(/unknown action 99/);
  });
});
