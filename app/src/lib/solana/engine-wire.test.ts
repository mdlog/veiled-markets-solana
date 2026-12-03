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
