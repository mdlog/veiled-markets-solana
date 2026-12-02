/**
 * The vault: the unlocked private session. Keys come from one wallet signature, live in a ref (memory only, never in
 * React state, storage or the network) and are wiped on lock, disconnect or account change.
 */
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { NoteReceipt, ViewingKeyExport } from '@veiled/sdk/wallet'
import { mockChain } from '@/data/mock/chain'
import type { Market, Side } from '@/data/types'
import { explainError, type Explained } from '@/lib/errors'
import { signMessage, useWallet } from '@/wallet/store'
import type { ActionResult, OnStep, OwnedNote, PrivateSnapshot, TradeInput } from './engine'
import type { VaultKeys } from './keys'

export type VaultStatus = 'no-wallet' | 'locked' | 'unlocking' | 'syncing' | 'ready' | 'error'

export interface VaultContext {
  status: VaultStatus
  wallet: string | null
  keyId: string | null
  snapshot: PrivateSnapshot | null
  error: Explained | null
  unlock(): Promise<void>
  lock(): void
  refresh(): Promise<void>
  deposit(amount: bigint, on: OnStep): Promise<ActionResult>
  trade(t: Omit<TradeInput, 'keys' | 'wallet' | 'snapshot'>, on: OnStep): Promise<ActionResult>
  redeem(a: { market: Market; side: Side; fee: bigint }, on: OnStep): Promise<ActionResult>
  withdraw(a: { amount: bigint; fee: bigint }, on: OnStep): Promise<ActionResult>
  receipt(note: OwnedNote): Promise<NoteReceipt>
  viewingKey(): Promise<ViewingKeyExport>
}

const Ctx = createContext<VaultContext | null>(null)
const runtime = () => import('./runtime')

export function VaultProvider({ children }: { children: ReactNode }) {
  const { publicKey } = useWallet()
  const qc = useQueryClient()
  const keys = useRef<VaultKeys | null>(null)
  const [status, setStatus] = useState<VaultStatus>(publicKey ? 'locked' : 'no-wallet')
  const [snapshot, setSnapshot] = useState<PrivateSnapshot | null>(null)
  const [keyId, setKeyId] = useState<string | null>(null)
  const [error, setError] = useState<Explained | null>(null)

  const lock = useCallback(() => {
    const k = keys.current
    keys.current = null
    if (k) void runtime().then((r) => r.wipe(k))
    setSnapshot(null)
    setKeyId(null)
    setError(null)
  }, [])

  // A different wallet (or none) never sees the previous wallet's session.
  useEffect(() => {
    lock()
    setStatus(publicKey ? 'locked' : 'no-wallet')
  }, [publicKey, lock])

  useEffect(() => () => lock(), [lock])

  const sync = useCallback(async () => {
    const k = keys.current
    if (!k) return
    const engine = await (await runtime()).getEngine()
    const snap = await engine.sync(k, k.wallet)
    if (keys.current === k) setSnapshot(snap)
  }, [])

  const refresh = useCallback(async () => {
    if (!keys.current) return
    try {
      await sync()
      setError(null)
    } catch (e) {
      setError(explainError(e))
    }
  }, [sync])

  const unlock = useCallback(async () => {
    if (!publicKey) return
    setStatus('unlocking')
    setError(null)
    try {
      const rt = await runtime()
      const message = rt.unlockMessageBytes()
      const sig = await signMessage(message)
      // First unlock of this wallet in this session: a second signature proves the wallet is deterministic (F2).
      const second = rt.needsDeterminismCheck(publicKey) ? await signMessage(message) : undefined
      const k = await rt.unlockKeys(publicKey, sig, second)
      sig.fill(0)
      second?.fill(0)
      keys.current = k
      setKeyId(k.keyId)
      setStatus('syncing')
      await sync()
      setStatus('ready')
    } catch (e) {
      lock()
      setError(explainError(e))
      setStatus('error')
    }
  }, [publicKey, sync, lock])

  // Demo pool: another tab (or this one) changed it; rescan. (It never changes when the real engine runs.)
  useEffect(() => {
    return mockChain.subscribe(() => {
      void refresh()
      void qc.invalidateQueries()
    })
  }, [refresh, qc])

  const run = useCallback(
    async <T,>(fn: (k: VaultKeys, snap: PrivateSnapshot) => Promise<T>): Promise<T> => {
      const k = keys.current
      if (!k || !snapshot) throw new Error('Unlock first.')
      try {
        return await fn(k, snapshot)
      } finally {
        await refresh()
        void qc.invalidateQueries()
      }
    },
    [snapshot, refresh, qc],
  )

  const value = useMemo<VaultContext>(
    () => ({
      status,
      wallet: publicKey,
      keyId,
      snapshot,
      error,
      unlock,
      lock: () => {
        lock()
        setStatus(publicKey ? 'locked' : 'no-wallet')
      },
      refresh,
      deposit: (amount, on) =>
        run(async (k) => (await (await runtime()).getEngine()).deposit({ keys: k, wallet: k.wallet, amount }, on)),
      trade: (t, on) =>
        run(async (k, snap) =>
          (await (await runtime()).getEngine()).trade({ ...t, keys: k, wallet: k.wallet, snapshot: snap }, on),
        ),
      redeem: (a, on) =>
        run(async (k, snap) =>
          (await (await runtime()).getEngine()).redeem({ ...a, keys: k, wallet: k.wallet, snapshot: snap }, on),
        ),
      withdraw: (a, on) =>
        run(async (k, snap) =>
          (await (await runtime()).getEngine()).withdraw({ ...a, keys: k, wallet: k.wallet, snapshot: snap }, on),
        ),
      receipt: async (note) => {
        const k = keys.current
        if (!k) throw new Error('Unlock first.')
        return (await runtime()).receiptFor(k, note)
      },
      viewingKey: async () => {
        const k = keys.current
        if (!k) throw new Error('Unlock first.')
        return (await runtime()).viewingKeyFor(k)
      },
    }),
    [status, publicKey, keyId, snapshot, error, unlock, lock, refresh, run],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useVault(): VaultContext {
  const v = useContext(Ctx)
  if (!v) throw new Error('useVault outside VaultProvider')
  return v
}
