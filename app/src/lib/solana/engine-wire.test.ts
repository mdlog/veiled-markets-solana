// The app against the services API's wire formats, in both directions.
// - Reading: the wallet scan reads /v1/tree leaves exactly as the API serves them, commitment and memo in hex
//   (services/api/src/indexer/parse.ts stores `hex(e.memo)`). A memo decoded any other way opens nothing, and the
//   private balance reads 0 although the deposit is in the pool.
// - Writing: the relay request carries args.recipient as the SDK planned it. MKT_CREATE puts the market's metadata
//   hash there (private, revealOrigin false); the relayer refuses a create whose recipient is zero.
import { describe, expect, it } from 'vitest';
import { deriveKeys, origin } from '@veiled/sdk/notes';
import { prepareDeposit, type TransactArgs } from '@veiled/sdk/wallet';
import { ACTION } from '@veiled/sdk/constants';
import { scanNotes, toRelayArgs } from './engine';
import type { ApiTreeLeaf } from './api';
import type { NoteKeys } from './private';
import { toHex } from './hex';

const wallet = '7i4wuhmGJJDh6Ew2tvMAv9JhxrzRws4sfLsqTjngeWnS';
const keys: NoteKeys = { ...deriveKeys(new Uint8Array(64).fill(7)), origin: origin(wallet), wallet, keyId: 'test' };

/** A deposit's two leaves as GET /v1/tree returns them: the note, then the empty right leaf. */
function depositLeaves(amount: bigint, index = 0): ApiTreeLeaf[] {
  const plan = prepareDeposit(keys, amount);
  const base = { tree: 0, mintedAmount: 0, action: 0, market: null, side: 0, slot: 1 };
  return [
    { ...base, index, commitment: plan.commitment.toString(16).padStart(64, '0'), memo: toHex(plan.memo) },
    { ...base, index: index + 1, commitment: '0'.repeat(64), memo: '' },
  ];
}

describe('scanNotes reads the API wire format', () => {
  it('finds a deposit whose memo is hex, as /v1/tree serves it', () => {
    const snap = scanNotes(keys, depositLeaves(40_000_000n), new Set());
    expect(snap.notes).toHaveLength(1);
    expect(snap.balance).toBe(40_000_000n);
  });

  it('adds up several deposits in one tree', () => {
    const snap = scanNotes(keys, [...depositLeaves(10_000_000n, 0), ...depositLeaves(5_000_000n, 2)], new Set());
    expect(snap.balance).toBe(15_000_000n);
  });

  it('ignores another wallet’s deposit', () => {
    const other: NoteKeys = { ...deriveKeys(new Uint8Array(64).fill(9)), origin: origin(wallet), wallet, keyId: 'other' };
    const snap = scanNotes(other, depositLeaves(40_000_000n), new Set());
    expect(snap.balance).toBe(0n);
  });
});

const zero = (n: number) => new Uint8Array(n);
function args(over: Partial<TransactArgs>): TransactArgs {
  return {
    proof: zero(256), root: zero(32), treeId: 0, changeCommitment: zero(32), outAmount: 1n, action: ACTION.MKT_BUY, side: 1, minOutput: 0n,
    fee: 0n, mintOwnerBlind: zero(32), revealOrigin: false, originOut: zero(32), validUntil: 0n, recipient: zero(32),
    newMemo: zero(0), changeMemo: zero(0),
    ...over,
  } as TransactArgs;
}

describe('toRelayArgs writes the recipient the SDK planned', () => {
  it('a private MKT_CREATE sends its metadata hash as the recipient', () => {
    const hash = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const wire = toRelayArgs(args({ action: ACTION.MKT_CREATE, recipient: hash }));
    expect(wire.recipient).not.toBe('11111111111111111111111111111111');
    expect(wire.recipient).toBe('4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw');
  });

  it('a private action with no recipient sends the zero key', () => {
    expect(toRelayArgs(args({})).recipient).toBe('11111111111111111111111111111111');
  });
});

// ------------------------------------------------------------------ evidence notes (kind 7, actions 16–17)

import { encryptMemo } from '@veiled/sdk/memo';
import { commitment as noteCommitment, nullifier as noteNullifier, ownerBlindFor } from '@veiled/sdk/notes';
import { randomField } from '@veiled/sdk/bytes';
import { KIND, USDC_ASSET } from '@veiled/sdk/constants';

/** One leaf pair of a private action: the change note left, the minted note right (amount from the Leaves event). */
function actionPair(index: number, action: number, market: string | null, spent: bigint[], change: { kind: number; asset: bigint; amount: bigint; sub?: number }, minted: { kind: number; asset: bigint; amount: bigint; sub?: number }): { leaves: ApiTreeLeaf[]; mintedCommitment: bigint } {
  const cb = randomField();
  const mb = randomField();
  const cc = noteCommitment({ ...change, sub: change.sub ?? 0, ownerBlind: ownerBlindFor(keys.pk, cb, keys.origin) });
  const mc = noteCommitment({ ...minted, sub: minted.sub ?? 0, ownerBlind: ownerBlindFor(keys.pk, mb, keys.origin) });
  const base = { tree: 0, action, market, side: 0, slot: 2, t: 1_700_000_000 + index };
  return {
    mintedCommitment: mc,
    leaves: [
      { ...base, index, commitment: hex64(cc), memo: toHex(encryptMemo(keys.memoKey, { ...change, sub: change.sub ?? 0, blinding: cb })), mintedAmount: 0, nullifiers: spent.map(hex64), signature: `sig${index}` },
      { ...base, index: index + 1, commitment: hex64(mc), memo: toHex(encryptMemo(keys.memoKey, { ...minted, sub: minted.sub ?? 0, amount: 0n, blinding: mb })), mintedAmount: Number(minted.amount) },
    ],
  };
}
const hex64 = (x: bigint) => x.toString(16).padStart(64, '0');

describe('scanNotes reads evidence notes (kind 7)', () => {
  const ITEM_ID = 4698460035404779765n;
  const ITEM_PDA = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';
  const deposit = depositLeaves(20_000_000n);
  const depositNf = () => {
    const snap = scanNotes(keys, deposit, new Set());
    return noteNullifier(keys.sk, snap.notes[0]!.commitment);
  };

  it('shows a committed stake as a kind-7 position on its item, and the commit in the history', () => {
    const commit = actionPair(2, 16, ITEM_PDA, [depositNf()], { kind: KIND.USDC, asset: USDC_ASSET, amount: 14_950_000n }, { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 5_000_000n });
    const snap = scanNotes(keys, [...deposit, ...commit.leaves], new Set([hex64(depositNf())]));
    expect(snap.balance).toBe(14_950_000n);
    const pos = snap.positions.find((p) => p.kind === KIND.EVIDENCE);
    expect(pos).toMatchObject({ marketId: ITEM_ID.toString(), market: ITEM_PDA, shares: 5_000_000n, kind: 7 });
    const h = snap.history.find((e) => e.kind === 'evidence_commit');
    expect(h).toMatchObject({ evidence: true, usdc: 5_050_000n, shares: 5_000_000n, marketId: ITEM_ID.toString(), market: ITEM_PDA, signature: 'sig2' });
  });

  it('records a claim as USDC paid for the stake, and the position is gone', () => {
    const commit = actionPair(2, 16, ITEM_PDA, [depositNf()], { kind: KIND.USDC, asset: USDC_ASSET, amount: 14_950_000n }, { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 5_000_000n });
    const evNf = noteNullifier(keys.sk, commit.mintedCommitment);
    const claim = actionPair(4, 17, ITEM_PDA, [evNf], { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 0n }, { kind: KIND.USDC, asset: USDC_ASSET, amount: 5_750_000n });
    const snap = scanNotes(keys, [...deposit, ...commit.leaves, ...claim.leaves], new Set([hex64(depositNf()), hex64(evNf)]));
    expect(snap.positions.filter((p) => p.kind === KIND.EVIDENCE)).toHaveLength(0);
    expect(snap.balance).toBe(14_950_000n + 5_750_000n);
    const h = snap.history.find((e) => e.kind === 'evidence_claim');
    expect(h).toMatchObject({ evidence: true, usdc: 5_750_000n, shares: 5_000_000n, marketId: ITEM_ID.toString(), market: ITEM_PDA });
  });

  it('records an advance (its change keeps the rest of the stake), then the claim of the rest (design §3.5)', () => {
    const commit = actionPair(2, 16, ITEM_PDA, [depositNf()], { kind: KIND.USDC, asset: USDC_ASSET, amount: 14_950_000n }, { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 5_000_000n });
    const evNf = noteNullifier(keys.sk, commit.mintedCommitment);
    const advance = actionPair(4, 17, ITEM_PDA, [evNf], { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 4_500_000n }, { kind: KIND.USDC, asset: USDC_ASSET, amount: 440_000n });
    const once = scanNotes(keys, [...deposit, ...commit.leaves, ...advance.leaves], new Set([hex64(depositNf()), hex64(evNf)]));
    // The rest of the stake is still the position on the item; the advance less the fee is in the balance.
    expect(once.positions.find((p) => p.kind === KIND.EVIDENCE)).toMatchObject({ marketId: ITEM_ID.toString(), shares: 4_500_000n });
    expect(once.balance).toBe(14_950_000n + 440_000n);
    expect(once.history.find((e) => e.kind === 'evidence_advance')).toMatchObject({ evidence: true, usdc: 440_000n, shares: 500_000n, marketId: ITEM_ID.toString() });
    expect(once.history.some((e) => e.kind === 'evidence_claim')).toBe(false);
    // The claim spends the rest (the change note, left leaf 4) and pays the payout less the advance.
    const restNf = noteNullifier(keys.sk, once.notes.find((n) => n.kind === KIND.EVIDENCE && n.status !== 'spent')!.commitment);
    const claim = actionPair(6, 17, ITEM_PDA, [restNf], { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 0n }, { kind: KIND.USDC, asset: USDC_ASSET, amount: 5_240_000n });
    const done = scanNotes(keys, [...deposit, ...commit.leaves, ...advance.leaves, ...claim.leaves], new Set([hex64(depositNf()), hex64(evNf), hex64(restNf)]));
    expect(done.positions.filter((p) => p.kind === KIND.EVIDENCE)).toHaveLength(0);
    expect(done.history.find((e) => e.kind === 'evidence_claim')).toMatchObject({ usdc: 5_240_000n, shares: 4_500_000n });
    expect(done.history.filter((e) => e.kind === 'evidence_advance')).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ launch pledges (kind 4 through the turbo alias)

import { launchAddresses } from './launch-notes';

describe('scanNotes tells launch pledges from turbo stakes (both kind 4, actions 12–13)', () => {
  const ID = 4_009_151_831_334_233_383n;
  const { launch, market } = launchAddresses(ID);
  const deposit = depositLeaves(20_000_000n);
  const depositNf = () => noteNullifier(keys.sk, scanNotes(keys, deposit, new Set()).notes[0]!.commitment);
  const pledge = () => actionPair(2, 12, launch, [depositNf()], { kind: KIND.USDC, asset: USDC_ASSET, amount: 10_000_000n }, { kind: KIND.TURBO, asset: ID, amount: 10_000_000n, sub: 2 });

  it('a pledge (TURBO_BET on the Launch) is a launch position and a launch entry, never a turbo one', () => {
    const p = pledge();
    const snap = scanNotes(keys, [...deposit, ...p.leaves], new Set([hex64(depositNf())]));
    expect(snap.positions.find((x) => x.kind === KIND.TURBO)).toMatchObject({ marketId: ID.toString(), market: launch, shares: 10_000_000n, outcome: 2, launch: true });
    const h = snap.history.find((e) => e.kind === 'turbo_bet');
    expect(h).toMatchObject({ launch: 'pledge', outcome: 2, marketId: ID.toString(), usdc: 10_000_000n, shares: 10_000_000n });
    expect(h?.turbo).toBeUndefined();
  });

  it('a withdrawal (TURBO_CLAIM on the Launch) and an exit (TURBO_CLAIM on the Market) are named apart', () => {
    const p = pledge();
    const nf = noteNullifier(keys.sk, p.mintedCommitment);
    const spent = new Set([hex64(depositNf()), hex64(nf)]);
    const usdcBack = { kind: KIND.USDC, asset: USDC_ASSET, amount: 9_950_000n };
    const none = { kind: KIND.TURBO, asset: ID, amount: 0n, sub: 2 };
    const out = scanNotes(keys, [...deposit, ...p.leaves, ...actionPair(4, 13, launch, [nf], none, usdcBack).leaves], spent);
    expect(out.history.find((e) => e.kind === 'turbo_claim')).toMatchObject({ launch: 'withdraw', usdc: 9_950_000n, shares: 10_000_000n });
    expect(out.positions.filter((x) => x.kind === KIND.TURBO)).toHaveLength(0);
    const exit = scanNotes(keys, [...deposit, ...p.leaves, ...actionPair(4, 13, market, [nf], none, usdcBack).leaves], spent);
    expect(exit.history.find((e) => e.kind === 'turbo_claim')).toMatchObject({ launch: 'exit' });
  });

  it('a turbo stake on its round stays a turbo position and entry', () => {
    const ROUND = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';
    const bet = actionPair(2, 12, ROUND, [depositNf()], { kind: KIND.USDC, asset: USDC_ASSET, amount: 10_000_000n }, { kind: KIND.TURBO, asset: 42n, amount: 9_950_000n, sub: 1 });
    const snap = scanNotes(keys, [...deposit, ...bet.leaves], new Set([hex64(depositNf())]));
    const pos = snap.positions.find((x) => x.kind === KIND.TURBO);
    expect(pos).toMatchObject({ market: ROUND, shares: 9_950_000n });
    expect(pos?.launch).toBeUndefined();
    expect(snap.history.find((e) => e.kind === 'turbo_bet')).toMatchObject({ turbo: true, outcome: 1 });
    expect(snap.history.find((e) => e.kind === 'turbo_bet')?.launch).toBeUndefined();
  });
});

describe('the relay request of an evidence action', () => {
  it('names the item as the venue account and the venue market id, and no legs (the relayer derives the pot and market)', async () => {
    const { evidenceRelayRequest } = await import('./engine');
    const { evidenceItemAddress } = await import('@veiled/sdk/venue/evidence');
    const marketId = 6900538206191021275n;
    const itemId = 4698460035404779765n;
    const plan = { nf1: new Uint8Array(32).fill(1), nf2: new Uint8Array(32).fill(2) };
    for (const action of [16, 17]) {
      const wire = evidenceRelayRequest(plan, args({ action }), { marketId, item: evidenceItemAddress(itemId) });
      expect(wire).toMatchObject({
        nf1: '01'.repeat(32),
        nf2: '02'.repeat(32),
        market: evidenceItemAddress(itemId).toBase58(),
        evidence_market_id: '6900538206191021275',
      });
      expect(wire).not.toHaveProperty('legs');
      expect(wire.args.action).toBe(action);
    }
  });
});

// ------------------------------------------------------------------ times (GET /v1/tree block_time)

import { adaptLeaf, adaptTree } from './api';
import type { TreeLeaf as WireTreeLeaf, TreeResponse } from '@veiled/sdk/api/types';

describe('leaf times: /v1/tree block_time becomes `t` in unix seconds', () => {
  const wireLeaf = (o: Partial<WireTreeLeaf> = {}): WireTreeLeaf => ({
    tree: 0, index: 2, commitment: 'ab'.repeat(32), memo: '0102', minted_amount: '42', action: 1, market: null, side: 1, slot: 9,
    signature: 'Sig2', finalized: true, ...o,
  });

  it('adaptLeaf keeps the block time (seconds, as relativeTime and the formatters read it) and the signature', () => {
    expect(adaptLeaf(wireLeaf({ block_time: 1_796_256_391 }))).toMatchObject({ index: 2, t: 1_796_256_391, signature: 'Sig2', mintedAmount: 42 });
  });

  it('leaves `t` out when the time is unknown: null, or an API from before the field', () => {
    expect(adaptLeaf(wireLeaf({ block_time: null }))).not.toHaveProperty('t');
    expect(adaptLeaf(wireLeaf())).not.toHaveProperty('t');
  });

  it('adaptTree reads every leaf of a page the same way', () => {
    const page = { tree: 1, from: 0, next: 2, complete: true, leaves: [wireLeaf({ tree: 1, index: 0, block_time: 1_700_000_000 }), wireLeaf({ tree: 1, index: 1, block_time: null })] } as TreeResponse;
    expect(adaptTree(page).map((l) => [l.tree, l.index, l.t])).toEqual([[1, 0, 1_700_000_000], [1, 1, undefined]]);
  });
});

describe('scanNotes dates notes, history and positions from their leaves', () => {
  const ITEM_ID = 4698460035404779765n;
  const ITEM_PDA = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';
  const deposit = depositLeaves(20_000_000n); // no time: as an older API serves it
  const depositNf = () => noteNullifier(keys.sk, scanNotes(keys, deposit, new Set()).notes[0]!.commitment);
  const stake = (index: number, amount: bigint, spent: bigint[], change: bigint) =>
    actionPair(index, 16, ITEM_PDA, spent, { kind: KIND.USDC, asset: USDC_ASSET, amount: change }, { kind: KIND.EVIDENCE, asset: ITEM_ID, amount });

  it('a history entry has its transaction\'s time and signature; one without a time keeps 0 (shown as "time unknown")', () => {
    const commit = stake(2, 5_000_000n, [depositNf()], 14_950_000n);
    const snap = scanNotes(keys, [...deposit, ...commit.leaves], new Set([hex64(depositNf())]));
    expect(snap.history.find((e) => e.kind === 'evidence_commit')).toMatchObject({ t: 1_700_000_002, signature: 'sig2' });
    expect(snap.history.find((e) => e.kind === 'deposit')?.t).toBe(0);
    // Newest first.
    expect(snap.history.map((e) => e.kind)).toEqual(['evidence_commit', 'deposit']);
  });

  it('a position is dated by its first note, and last added by a later one', () => {
    const commit = stake(2, 5_000_000n, [depositNf()], 14_950_000n);
    const usdcNf = noteNullifier(keys.sk, scanNotes(keys, [...deposit, ...commit.leaves], new Set()).notes.find((n) => n.kind === KIND.USDC && n.index === 2)!.commitment);
    const more = stake(4, 2_000_000n, [usdcNf], 12_900_000n);
    const snap = scanNotes(keys, [...deposit, ...commit.leaves, ...more.leaves], new Set([hex64(depositNf()), hex64(usdcNf)]));
    const pos = snap.positions.find((p) => p.kind === KIND.EVIDENCE);
    expect(pos).toMatchObject({ shares: 7_000_000n, times: { opened: 1_700_000_002, lastAdded: 1_700_000_004 } });
  });

  it('what is left after an advance (a new change note) still dates from the commit', () => {
    const commit = stake(2, 5_000_000n, [depositNf()], 14_950_000n);
    const evNf = noteNullifier(keys.sk, commit.mintedCommitment);
    const advance = actionPair(4, 17, ITEM_PDA, [evNf], { kind: KIND.EVIDENCE, asset: ITEM_ID, amount: 4_500_000n }, { kind: KIND.USDC, asset: USDC_ASSET, amount: 440_000n });
    const snap = scanNotes(keys, [...deposit, ...commit.leaves, ...advance.leaves], new Set([hex64(depositNf()), hex64(evNf)]));
    expect(snap.positions.find((p) => p.kind === KIND.EVIDENCE)).toMatchObject({ shares: 4_500_000n, times: { opened: 1_700_000_002, lastAdded: null } });
  });
});

// ------------------------------------------------------------------ the nullifiers each transaction spent

import { withLeafNullifiers } from './engine';

describe('withLeafNullifiers joins /v1/nullifiers to the leaves of their transaction', () => {
  it('gives each leaf the nullifiers its signature spent, in lowercase hex without 0x', () => {
    const leaf = (index: number, signature?: string, nullifiers?: string[]): ApiTreeLeaf =>
      ({ tree: 0, index, commitment: '0'.repeat(64), memo: '', mintedAmount: 0, action: 13, market: null, side: 1, slot: 1, ...(signature ? { signature } : {}), ...(nullifiers ? { nullifiers } : {}) });
    const out = withLeafNullifiers(
      [leaf(0, 'sigA'), leaf(1, 'sigA'), leaf(2, 'sigB', ['kept']), leaf(3), leaf(4, 'sigC')],
      [{ nullifier: '0xAB', signature: 'sigA' }, { nullifier: 'cd', signature: 'sigA' }, { nullifier: 'ef', signature: 'sigB' }],
    );
    expect(out.map((l) => l.nullifiers)).toEqual([['ab', 'cd'], ['ab', 'cd'], ['kept'], undefined, undefined]);
  });

  it('a turbo claim, served without nullifiers, is named by the stake it spent once joined', () => {
    const ROUND = '7gVPoDNbx1mLSt2JXo1pLwMh9X8yE3Wdc7GZh1xH6S3e';
    const deposit = depositLeaves(20_000_000n);
    const depositNf = noteNullifier(keys.sk, scanNotes(keys, deposit, new Set()).notes[0]!.commitment);
    const bet = actionPair(2, 12, ROUND, [depositNf], { kind: KIND.USDC, asset: USDC_ASSET, amount: 19_000_000n }, { kind: KIND.TURBO, asset: 42n, amount: 985_050n, sub: 1 });
    const stakeNf = noteNullifier(keys.sk, bet.mintedCommitment);
    const claim = actionPair(4, 13, ROUND, [stakeNf], { kind: KIND.TURBO, asset: 42n, amount: 0n, sub: 1 }, { kind: KIND.USDC, asset: USDC_ASSET, amount: 1_900_000n });
    // As /v1/tree serves them: no nullifiers on any leaf.
    const served = [...deposit, ...bet.leaves, ...claim.leaves].map(({ nullifiers: _n, ...l }) => l);
    const spent = new Set([hex64(depositNf), hex64(stakeNf)]);
    const bare = scanNotes(keys, served, spent).history.find((e) => e.kind === 'turbo_claim');
    expect(bare?.turbo).toBeUndefined();
    const joined = scanNotes(keys, withLeafNullifiers(served, [
      { nullifier: hex64(depositNf), signature: 'sig2' },
      { nullifier: '0x' + hex64(stakeNf).toUpperCase(), signature: 'sig4' },
    ]), spent);
    expect(joined.history.find((e) => e.kind === 'turbo_claim')).toMatchObject({ turbo: true, market: ROUND, outcome: 1, usdc: 1_900_000n, shares: 985_050n });
    // What the bet cost is known too: the deposit less the change.
    expect(joined.history.find((e) => e.kind === 'turbo_bet')).toMatchObject({ turbo: true, usdc: 1_000_000n, shares: 985_050n });
  });
});
