// Shared test fixtures: circuits/fixtures/v2.json (all its notes are in tree 0) as the indexer would serve it, and a
// second tree built from fresh deposits for the rollover cases.
import { readFileSync } from 'node:fs';
import { hexToBytes } from '../src/bytes.js';
import type { VerificationKey } from '../src/prover.js';
import { deriveKeys, origin } from '../src/notes.js';
import { IncrementalTree } from '../src/tree.js';
import { type SpendingKeys, type TreeLeaf, prepareDeposit } from '../src/wallet.js';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

export interface Fx {
  placeholders: {
    programId: { hex: string }; cluster: number; market: { hex: string }; marketId: string;
    feeRecipientTokenAccount: { hex: string; base58: string }; validUntil: string;
  };
  wallets: Record<'alice' | 'bob', { pubkey: { base58: string; hex: string }; signatureHex: string }>;
  deposits: { wallet: 'alice' | 'bob'; amount: string; blinding: string; inner: string; commitment: string; memoHex: string; index: number; tree: number }[];
  transacts: Record<string, {
    nf1: string; nf2: string;
    args: { new_memo: string; change_memo: string; tree_id: number };
    minted: { assumedAmount: string } | null;
    insert: { index: number; left: string; right: string; tree: number } | null;
  }>;
  tree: { id: number; leaves: string[] };
}

export const fx = JSON.parse(read('../../../circuits/fixtures/v2.json')) as Fx;
export const vk = JSON.parse(read('../../../circuits/build/verification_key.json')) as VerificationKey;
export const WASM = new URL('../../../circuits/build/spend_v2.wasm', import.meta.url).pathname;
export const ZKEY = new URL('../../../circuits/build/spend_v2_final.zkey', import.meta.url).pathname;

/** Tree 0 as the indexer would serve it: every leaf with its memo and minted amount. */
export function chainLeaves(): TreeLeaf[] {
  const leaves: TreeLeaf[] = fx.tree.leaves.map((c, index) => ({ tree: 0, index, commitment: BigInt(c), memo: new Uint8Array(0) }));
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

export const spentNullifiers = (): bigint[] => Object.values(fx.transacts).flatMap((t) => [BigInt(t.nf1), BigInt(t.nf2)]);

export function keysFor(name: 'alice' | 'bob'): SpendingKeys {
  const w = fx.wallets[name];
  return { ...deriveKeys(hexToBytes(w.signatureHex)), origin: origin(w.pubkey.base58) };
}

/** Tree 1 (opened after tree 0 filled up): deposits of `amounts` by `who`, each with its zero filler leaf. */
export function secondTree(who: 'alice' | 'bob', amounts: bigint[]): TreeLeaf[] {
  const keys = keysFor(who);
  return amounts.flatMap((amount, i) => {
    const d = prepareDeposit(keys, amount);
    return [
      { tree: 1, index: 2 * i, commitment: d.commitment, memo: d.memo },
      { tree: 1, index: 2 * i + 1, commitment: 0n, memo: new Uint8Array(0) },
    ];
  });
}

export const treeOf = (leaves: readonly TreeLeaf[], id: number): IncrementalTree =>
  IncrementalTree.fromLeaves(leaves.filter((l) => l.tree === id).map((l) => l.commitment), { id });

/** A clock inside the fixtures' submit window: validUntil - 600. */
export const FIXTURE_NOW = BigInt(fx.placeholders.validUntil) - 600n;

/** The request fields every planTransact call in these tests shares. */
export const common = (keys: SpendingKeys, tree: IncrementalTree) => ({
  keys,
  tree,
  programId: hexToBytes(fx.placeholders.programId.hex),
  cluster: fx.placeholders.cluster,
  feeRecipient: hexToBytes(fx.placeholders.feeRecipientTokenAccount.hex),
  maxFee: 500_000n,
  now: FIXTURE_NOW,
});
