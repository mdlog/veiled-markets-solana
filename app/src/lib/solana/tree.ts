// Tree leaves from whichever chain the private engine uses: the demo pool in this browser, or the indexer.
//
// NEAR-origin: web/src/data/tree.ts, with the app's data mode and API.
import { currentPrivateMode } from './mode';
import { mockChain } from './mock/chain';
import { adaptLeaf, createApi } from './api';
import type { TreeLeaf } from './types';

const api = createApi();

/** Every leaf of every tree (F-02: trees roll over; a leaf is identified by (tree, index)). */
export async function allTreeLeaves(): Promise<TreeLeaf[]> {
  if ((await currentPrivateMode()) === 'mock') return mockChain.get().leaves;
  const leaves = await api.allTrees();
  return leaves.map((l) => adaptLeaf(l));
}

/** The leaf at (tree, index); tree 0 for a receipt made before trees rolled over. */
export async function treeLeafAt(index: number, tree = 0): Promise<TreeLeaf | null> {
  if ((await currentPrivateMode()) === 'mock') {
    return mockChain.get().leaves.find((l) => (l.tree ?? 0) === tree && l.index === index) ?? null;
  }
  const page = await api.tree(index, undefined, tree);
  const leaf = page.leaves.find((l) => l.index === index && (l.tree ?? tree) === tree);
  if (!leaf) return null;
  return { ...adaptLeaf(leaf, tree), tree };
}
