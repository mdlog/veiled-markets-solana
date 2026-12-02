// Tree leaves from whichever chain the private engine uses: the demo pool in this browser, or the indexer.
//
// NEAR-origin: web/src/data/tree.ts, with the app's data mode and API.
import { currentPrivateMode } from './mode';
import { mockChain } from './mock/chain';
import { createApi } from './api';
import type { TreeLeaf } from './types';

const api = createApi();

/** Every leaf of every tree (F-02: trees roll over; a leaf is identified by (tree, index)). */
export async function allTreeLeaves(): Promise<TreeLeaf[]> {
  if ((await currentPrivateMode()) === 'mock') return mockChain.get().leaves;
  const leaves = await api.allTrees();
  return leaves.map((l) => ({
    tree: l.tree ?? 0,
    index: l.index,
    commitment: l.commitment,
    memo: l.memo ?? '',
    mintedAmount: Number(l.minted_amount ?? 0),
    action: l.action,
    market: l.market,
    side: l.side ?? 0,
    slot: l.slot,
  }));
}

/** The leaf at (tree, index); tree 0 for a receipt made before trees rolled over. */
export async function treeLeafAt(index: number, tree = 0): Promise<TreeLeaf | null> {
  if ((await currentPrivateMode()) === 'mock') {
    return mockChain.get().leaves.find((l) => (l.tree ?? 0) === tree && l.index === index) ?? null;
  }
  const page = await api.tree(index, undefined, tree);
  const leaf = page.leaves.find((l) => l.index === index && (l.tree ?? tree) === tree);
  if (!leaf) return null;
  return {
    tree,
    index: leaf.index,
    commitment: leaf.commitment,
    memo: leaf.memo ?? '',
    mintedAmount: Number(leaf.minted_amount ?? 0),
    action: leaf.action,
    market: leaf.market,
    side: leaf.side ?? 0,
    slot: leaf.slot,
    ...(leaf.signature ? { signature: leaf.signature } : {}),
  };
}
