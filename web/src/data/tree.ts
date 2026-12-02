/** Tree leaves from whichever chain the private engine uses: the demo pool in this browser, or the indexer. */
import { currentPrivateMode } from '@/private/current-mode'
import { mockChain } from './mock/chain'
import { poolGateway } from './index'
import type { TreeLeaf } from './types'

export async function allTreeLeaves(): Promise<TreeLeaf[]> {
  if ((await currentPrivateMode()) === 'mock') return mockChain.get().leaves
  return poolGateway.allLeaves(0)
}

export async function treeLeafAt(index: number): Promise<TreeLeaf | null> {
  if ((await currentPrivateMode()) === 'mock') return mockChain.get().leaves[index] ?? null
  const page = await poolGateway.treeLeaves(index)
  return page.find((l) => l.index === index) ?? null
}
