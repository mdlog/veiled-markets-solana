// The pool's tree root, from the indexer (GET /v1/tree/root): the newest root and the next leaf index.
//
// NEAR-origin: the get_tree_info view the NEAR landing page read through lib/near/rpc.

import { createApi } from './api';
import { isMockData } from './mode';
import { mockChain, treeLeaves } from './mock/chain';

const api = createApi();

export interface TreeRootView {
  root: string;
  nextIndex: number;
  tree: number;
  activeTree: number;
}

/** The active tree's current root and next index (the demo pool's, with ?source=mock). */
export async function treeRoot(tree?: number): Promise<TreeRootView> {
  if (isMockData()) {
    const s = mockChain.get();
    const t = tree ?? s.activeTree;
    const roots = s.roots[t] ?? [];
    return { root: roots[roots.length - 1] ?? '', nextIndex: treeLeaves(s, t).length, tree: t, activeTree: s.activeTree };
  }
  const r = await api.treeRoot(tree);
  return { root: r.root ?? '', nextIndex: r.next_index, tree: r.tree ?? 0, activeTree: r.active_tree ?? 0 };
}
