/** Tree leaves from whichever chain the private engine uses: the demo pool in this browser, or the indexer. */
import { currentPrivateMode } from '@/private/current-mode'
import { mockChain } from './mock/chain'
import { poolGateway } from './index'
import type { TreeLeaf } from './types'

/** Every leaf of every tree (F-02: trees roll over; a leaf is identified by (tree, index)). */
export async function allTreeLeaves(): Promise<TreeLeaf[]> {
  if ((await currentPrivateMode()) === 'mock') return mockChain.get().leaves
  return poolGateway.allLeaves()
}

/** The leaf at (tree, index); tree 0 for a receipt made before trees rolled over. */
export async function treeLeafAt(index: number, tree = 0): Promise<TreeLeaf | null> {
  if ((await currentPrivateMode()) === 'mock') {
    return mockChain.get().leaves.find((l) => (l.tree ?? 0) === tree && l.index === index) ?? null
  }
  const page = await poolGateway.treeLeaves(index, tree)
  return page.find((l) => l.index === index && (l.tree ?? 0) === tree) ?? null
}
