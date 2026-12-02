// planTransact for venue actions 5-13 (§2.2): spent/minted note kinds, amount rules, side semantics,
// reveal_origin = 0 and recipient = default; actions 14-15 (parlay) reject with UnsupportedAction.
import { describe, expect, it } from 'vitest';
import { ACTION, KIND } from '../src/constants.js';
import { commitment, ownerBlindFor } from '../src/notes.js';
import { IncrementalTree } from '../src/tree.js';
import { type OwnedNote, UnsupportedAction, planTransact, scanNotes } from '../src/wallet.js';
import { FIXTURE_NOW, chainLeaves, common, fx, keysFor, spentNullifiers } from './helpers.js';
import { assetIdFromHash, marketIdFromMetadata, marketPda, metadataHash, packCreateTimes, roundId, turboRoundPda, unpackCreateTimes } from '../src/venue/ids.js';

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

  it('MKT_CREATE binds the metadata hash (recipient), n (side) and the packed times (min_output)', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 1_000_000n).slice(0, 1);
    const metadata = '{"question":"Will SOL close above $200 on 2026-12-31?"}';
    const hash = metadataHash(metadata);
    const id = marketIdFromMetadata(metadata);
    // The program's test vector (solana/tests venue_transact.rs f3_sdk_market_id_vectors).
    expect(id).toBe(4547231551194787608n);
    const closeTs = FIXTURE_NOW + 86_400n;
    const deadline = closeTs + 7n * 86_400n;
    const create = (side: number, extra: Partial<{ minOutput: bigint; marketId: bigint; hash: Uint8Array; closeTs: bigint }> = {}) =>
      planTransact({
        ...common(alice, usdcTree), notes: inputs, action: ACTION.MKT_CREATE, side,
        market: marketPda(extra.marketId ?? id), marketId: extra.marketId ?? id,
        outAmount: 1_000_000n, fee: 100_000n, minOutput: extra.minOutput ?? 0n, recipient: null, now: FIXTURE_NOW,
        create: { metadataHash: extra.hash ?? hash, closeTs: extra.closeTs ?? closeTs, resolutionDeadline: deadline },
      });
    const p = create(3);
    expect(p.mint).toMatchObject({ kind: KIND.LP, asset: id, sub: 0 });
    expect(p.args.side).toBe(3);
    expect(Array.from(p.args.recipient)).toEqual(Array.from(hash));
    expect(p.args.minOutput).toBe(packCreateTimes(closeTs, deadline));
    expect(unpackCreateTimes(p.args.minOutput)).toEqual({ closeTs, resolutionDeadline: deadline });
    expect(p.ext.minOutput).toBe(p.args.minOutput);
    // The ext hash binds them: a different hash or time gives a different extDataHash.
    const other = metadataHash('another market');
    expect(create(3, { hash: other, marketId: assetIdFromHash(other) }).extDataHash).not.toBe(p.extDataHash);
    expect(create(3, { closeTs: closeTs + 1n }).extDataHash).not.toBe(p.extDataHash);
    // Refusals.
    expect(() => create(1)).toThrow(/number of outcomes/);
    expect(() => create(5)).toThrow(/number of outcomes/);
    expect(() => create(3, { minOutput: 900n })).toThrow(/minOutput must be 0/);
    expect(() => create(3, { marketId: id + 1n })).toThrow(/id of the metadata hash/);
    expect(() => create(3, { hash: new Uint8Array(32) })).toThrow(/non-zero/);
    expect(() => create(3, { closeTs: FIXTURE_NOW })).toThrow(/future/);
    expect(() => plan(ACTION.MKT_CREATE, 3, inputs, usdcTree)).toThrow(/needs `create`/);
  });

  it('venue outcomes are 1..4, and a wrong note class is refused', () => {
    const { note, tree } = craftedNote(KIND.VENUE_SHARES, MARKET_ID, 2, 5_000_000n);
    expect(() => plan(ACTION.MKT_SELL, 5, [note], tree, { minOutput: 200_000n })).toThrow(/outcome \(1\.\.4\)/);
    expect(() => plan(ACTION.MKT_SELL, 2, [{ ...note, kind: KIND.SHARES }], tree, { minOutput: 200_000n })).toThrow(/is not a 6:/);
  });

  it('TURBO_BET spends USDC and mints a kind-4 stake note (4, round asset id, side)', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 1_000_000n).slice(0, 1);
    const rid = roundId('SOL', 1_900_000_200n);
    const asset = assetIdFromHash(rid);
    // The program's vector (solana/tests turbo_round.rs open_reads_the_baseline_on_chain).
    expect(asset).toBe(8_487_241_409_830_436_291n);
    const bet = (side: number, extra: Partial<{ outAmount: bigint; minOutput: bigint; marketId: bigint; market: ReturnType<typeof turboRoundPda>; round: { symbol: string; openTs: bigint } }> = {}) =>
      planTransact({
        ...common(alice, usdcTree), notes: inputs, action: ACTION.TURBO_BET, side,
        market: extra.market ?? turboRoundPda(rid), marketId: extra.marketId ?? asset,
        outAmount: extra.outAmount ?? 1_000_000n, fee: 100_000n, minOutput: extra.minOutput ?? 0n, recipient: null,
        now: FIXTURE_NOW, round: 'round' in extra ? extra.round : { symbol: 'SOL', openTs: 1_900_000_200n },
      });
    for (const side of [1, 2]) {
      const p = bet(side);
      expect(p.mint).toMatchObject({ kind: KIND.TURBO, asset, sub: side });
      expect(p.change).toMatchObject({ kind: KIND.USDC });
      expect(p.args).toMatchObject({ action: 12, side, revealOrigin: 0, minOutput: 0n });
      expect(p.args.recipient.every((b) => b === 0)).toBe(true);
    }
    // The venue's minimum bet is what is left after the relayer fee.
    expect(bet(1, { outAmount: 101_000n }).mint).toMatchObject({ kind: KIND.TURBO });
    expect(() => bet(1, { outAmount: 100_999n })).toThrow(/minimum bet/);
    expect(() => bet(0)).toThrow(/UP\) or 2 \(DOWN/);
    expect(() => bet(3)).toThrow(/UP\) or 2 \(DOWN/);
    expect(() => bet(1, { minOutput: 1n })).toThrow(/minOutput must be 0/);
    // The round, when given, pins the asset id and the account.
    expect(() => bet(1, { marketId: asset + 1n })).toThrow(/asset id of the round/);
    expect(() => bet(1, { market: turboRoundPda(roundId('SOL', 1_900_000_500n)) })).toThrow(/turbo round PDA/);
    expect(bet(1, { round: undefined }).mint).toMatchObject({ kind: KIND.TURBO, asset });
    expect(() => planTransact({
      ...common(alice, usdcTree), notes: inputs, action: ACTION.MKT_BUY, side: 1, market, marketId: MARKET_ID,
      outAmount: 1_000_000n, fee: 100_000n, minOutput: 0n, recipient: null, now: FIXTURE_NOW, round: { symbol: 'SOL', openTs: 1n },
    })).toThrow(/only for TURBO/);
  });

  it('TURBO_CLAIM spends the stake note of its side and mints USDC', () => {
    const rid = roundId('BTC', 1_900_000_200n);
    const asset = assetIdFromHash(rid);
    expect(asset).toBe(7_205_750_803_393_471_461n);
    const { note, tree } = craftedNote(KIND.TURBO, asset, 2, 5_000_000n);
    const claim = (side: number, notes: readonly OwnedNote[], extra: Partial<{ outAmount: bigint; minOutput: bigint }> = {}) =>
      planTransact({
        ...common(alice, tree), notes, action: ACTION.TURBO_CLAIM, side, market: turboRoundPda(rid), marketId: asset,
        outAmount: extra.outAmount ?? 2_000_000n, fee: 100_000n, minOutput: extra.minOutput ?? 0n, recipient: null,
        now: FIXTURE_NOW, round: { symbol: 'BTC', openTs: 1_900_000_200n },
      });
    const p = claim(2, [note]);
    expect(p.mint).toMatchObject({ kind: KIND.USDC, asset: 1n, sub: 0 });
    expect(p.change).toMatchObject({ kind: KIND.TURBO, asset, sub: 2, amount: 3_000_000n });
    expect(p.args).toMatchObject({ action: 13, side: 2, minOutput: 0n, outAmount: 2_000_000n });
    // The stake is not USDC: a claim below the fee is planned (the payout may exceed it); the program checks it.
    expect(claim(2, [note], { outAmount: 1n }).args.outAmount).toBe(1n);
    expect(() => claim(2, [note], { outAmount: 0n })).toThrow(/must be positive/);
    expect(() => claim(2, [note], { minOutput: 1n })).toThrow(/minOutput must be 0/);
    // A DOWN note is not an UP note; a USDC note is not a stake note.
    expect(() => claim(1, [note])).toThrow(/is not a 4:/);
    const usdc = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent').slice(0, 1);
    expect(() => claim(2, usdc)).toThrow(/is not a 4:/);
  });

  it('actions 14-15 (parlay) reject with the typed UnsupportedAction error', () => {
    const inputs = usdcNotes.filter((n) => n.kind === 1).slice(0, 1);
    for (const action of [ACTION.PARLAY_BUY, ACTION.PARLAY_CLAIM]) {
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
