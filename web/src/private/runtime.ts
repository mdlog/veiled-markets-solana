/**
 * Everything heavy on the private side (Poseidon, AES-GCM, the SDK planner, the engine), loaded on demand when the
 * user unlocks, so public pages never download it.
 */
import { exportViewingKey, noteReceipt, type NoteReceipt, type ViewingKeyExport } from '@veiled/sdk/wallet'
import { marketAddressById } from '@/data/market-registry'
import { mockMarkets } from '@/data/mock/source'
import { currentPrivateMode } from './current-mode'
import type { OwnedNote, PrivateEngine } from './engine'
import { type VaultKeys, needsDeterminismCheck, unlockKeys, unlockMessageBytes, wipe } from './keys'
import { MockEngine } from './mock-engine'

export { needsDeterminismCheck, unlockKeys, unlockMessageBytes, wipe }

const engines: { mock?: PrivateEngine; sdk?: PrivateEngine } = {}

/** The engine for the current mode: the real one once the program and relayer are live, else the demo pool. */
export async function getEngine(): Promise<PrivateEngine> {
  const mode = await currentPrivateMode()
  if (mode === 'sdk') {
    if (!engines.sdk) {
      const { SdkEngine } = await import('./sdk-engine')
      engines.sdk = new SdkEngine()
    }
    return engines.sdk
  }
  engines.mock ??= new MockEngine(
    undefined,
    (id) => marketAddressById(id) ?? mockMarkets().find((m) => m.marketId === id)?.address ?? null,
  )
  return engines.mock
}

/** A receipt names the note's tree (trees roll over, F-02); the SDK adds it, and older SDK builds get it here. */
export function receiptFor(keys: VaultKeys, note: OwnedNote): NoteReceipt & { tree: number } {
  const r = noteReceipt(keys, keys.wallet, note) as NoteReceipt & { tree?: number }
  return { ...r, tree: r.tree ?? note.tree }
}

export function viewingKeyFor(keys: VaultKeys): ViewingKeyExport {
  return exportViewingKey(keys)
}
