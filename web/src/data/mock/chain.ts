/**
 * An in-browser stand-in for the Veiled program + indexer + relayer, used until workstreams B and C are deployed.
 *
 * It holds only what the real chain would make public: tree leaves with opaque memos, spent nullifiers, public pool
 * deposits and withdrawals, pool trades and pool positions. No key or plaintext note is ever stored here. It is
 * persisted to localStorage so a second tab (or the same wallet after a reload) recovers its notes by trial
 * decryption, exactly as it would against the real indexer (PRD F2).
 */
import type { PoolState, PublicPoolEvent, PublicTrade, TreeLeaf } from '../types'

const STORAGE_KEY = 'veiled:mock-chain:v2'

export interface MockChainState {
  version: 2
  leaves: TreeLeaf[]
  nullifiers: string[]
  poolEvents: PublicPoolEvent[]
  trades: (PublicTrade & { market: string })[]
  /** Extra pool position per market from private trades made in this browser (on top of the seeded position). */
  poolPositions: Record<string, { yes: number; no: number }>
  /** Pool state after mock trades, per market address. */
  pools: Record<string, PoolState>
  depositorWindows: Record<string, { start: number; amount: number }>
  tvlDelta: number
  slot: number
  /** Roots after each insert, newest last (the program accepts the last 128). */
  roots: string[]
  /** Demo controls: markets resolved by the "admin multisig" in this browser (1 YES, 2 NO). */
  resolutions: Record<string, 1 | 2>
  /** Demo controls: the "guardian" paused deposits. */
  depositsPaused: boolean
  /** Markets registered with the demo program in this browser (the relayer pays registration). */
  registered: Record<string, true>
}

const empty = (): MockChainState => ({
  version: 2,
  leaves: [],
  nullifiers: [],
  poolEvents: [],
  trades: [],
  poolPositions: {},
  pools: {},
  depositorWindows: {},
  tvlDelta: 0,
  slot: 312_000_000,
  roots: [],
  resolutions: {},
  depositsPaused: false,
  registered: {},
})

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

let state: MockChainState = load()
const listeners = new Set<() => void>()

function load(): MockChainState {
  const s = storage()
  if (!s) return empty()
  try {
    const raw = s.getItem(STORAGE_KEY)
    if (!raw) return empty()
    const parsed = JSON.parse(raw) as MockChainState
    return parsed.version === 2 ? { ...empty(), ...parsed } : empty()
  } catch {
    return empty()
  }
}

function save() {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage full or blocked: the session still works in memory.
  }
  for (const l of listeners) l()
}

// Another tab wrote the chain: pick it up (that is how a second browser "sees" the same pool).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      state = load()
      for (const l of listeners) l()
    }
  })
}

export const mockChain = {
  get(): Readonly<MockChainState> {
    return state
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  update(fn: (s: MockChainState) => void) {
    fn(state)
    // A new top-level object on every change, so React's external-store readers re-render.
    state = { ...state, slot: state.slot + 3 }
    save()
  },
  reset() {
    state = empty()
    save()
  },
}
