/**
 * An in-browser stand-in for the Veiled program + indexer + relayer, used until workstreams B and C are deployed.
 *
 * It holds only what the real chain would make public: tree leaves with opaque memos, spent nullifiers, public pool
 * deposits and withdrawals, pool trades and pool positions. No key or plaintext note is ever stored here. It is
 * persisted to localStorage so a second tab (or the same wallet after a reload) recovers its notes by trial
 * decryption, exactly as it would against the real indexer (PRD F2).
 */
import type { PoolState, PublicPoolEvent, PublicTrade, ScheduledChange, TreeLeaf } from '../types'

// v4: leaf memos in hex, the services API's wire format (v3 kept base64 and is dropped, not migrated: demo data).
const STORAGE_KEY = 'veiled:mock-chain:v4'

/** Roots each tree keeps (ARCHITECTURE §12, F-03). */
export const ROOT_RING = 2_048

export interface MockChainState {
  version: 4
  /** Every leaf of every tree; `tree` says which, `index` is the position inside that tree. */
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
  /** Per tree: roots after each insert, newest last (the program accepts the last ROOT_RING of each tree). */
  roots: Record<string, string[]>
  /** The tree new leaves go into. Older trees are closed but their notes stay spendable (F-02 rollover). */
  activeTree: number
  /** Demo controls: markets resolved by the "admin multisig" in this browser (1 YES, 2 NO). */
  resolutions: Record<string, 1 | 2>
  /** Demo controls: the "guardian" paused deposits. */
  depositsPaused: boolean
  /** Markets registered with the demo program in this browser (the relayer pays registration). */
  registered: Record<string, true>
  /** Markets the demo "admin" listed for private buys after vetting (F-05); curated markets are listed at birth. */
  listed: Record<string, true>
  /** Demo control: other activity moves the root while the next proof is built, so it comes back UnknownRoot once. */
  staleNext: boolean
  /** The demo admin's timelocked Config change, if one is scheduled (F-04). */
  pending: ScheduledChange | null
}

const empty = (): MockChainState => ({
  version: 4,
  leaves: [],
  nullifiers: [],
  poolEvents: [],
  trades: [],
  poolPositions: {},
  pools: {},
  depositorWindows: {},
  tvlDelta: 0,
  slot: 312_000_000,
  roots: {},
  activeTree: 0,
  resolutions: {},
  depositsPaused: false,
  registered: {},
  listed: {},
  staleNext: false,
  pending: null,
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
    return parsed.version === 4 ? { ...empty(), ...parsed } : empty()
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

/** Leaves of one tree, in order. */
export function treeLeaves(s: Readonly<MockChainState>, tree: number): TreeLeaf[] {
  return s.leaves.filter((l) => (l.tree ?? 0) === tree)
}

/** Tree ids that hold leaves, plus the active one. */
export function treeIds(s: Readonly<MockChainState>): number[] {
  return [...new Set([...s.leaves.map((l) => l.tree ?? 0), s.activeTree])].sort((a, b) => a - b)
}
