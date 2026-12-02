// The vault: the unlocked private session. Keys come from one wallet signature, live in a ref (memory only, never in
// React state, storage or the network) and are wiped on lock, disconnect or account change.
//
// NEAR-origin: web/src/private/vault.tsx, with this app's wallet store and engine. The methods are the same, plus the
// pm-AMM market shape the trade panel passes.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { NoteReceipt, ViewingKeyExport } from '@veiled/sdk/wallet';
import { explainError, type Explained } from './errors';
import { signMessage, walletStore, useWallet } from './wallet-store';
import { getEngine, type ActionResult, type OnStep, type OwnedNote, type PrivateSnapshot, type TradeInput } from './engine';
import { cachedKeys, lockKeys, unlockKeys, type NoteKeys } from './private';
import { mockChain } from './mock/chain';
import { notifyNotesChanged } from './notes-store';

export type VaultStatus = 'no-wallet' | 'locked' | 'unlocking' | 'syncing' | 'ready' | 'error';

export interface VaultContext {
  status: VaultStatus;
  wallet: string | null;
  keyId: string | null;
  snapshot: PrivateSnapshot | null;
  error: Explained | null;
  unlock(): Promise<void>;
  lock(): void;
  refresh(): Promise<void>;
  deposit(amount: bigint, on: OnStep): Promise<ActionResult>;
  trade(t: Omit<TradeInput, 'keys' | 'wallet' | 'snapshot'>, on: OnStep): Promise<ActionResult>;
  redeem(a: { market: TradeInput['market']; side: 'yes' | 'no'; fee: bigint }, on: OnStep): Promise<ActionResult>;
  withdraw(a: { amount: bigint; fee: bigint }, on: OnStep): Promise<ActionResult>;
  receipt(note: OwnedNote): Promise<NoteReceipt>;
  viewingKey(): Promise<ViewingKeyExport>;
}

const Ctx = createContext<VaultContext | null>(null);

/** Holds the private session for the pages below it. */
export function VaultProvider({ children }: { children: ReactNode }) {
  const { publicKey } = useWallet();
  const keys = useRef<NoteKeys | null>(null);
  const [status, setStatus] = useState<VaultStatus>(publicKey ? 'locked' : 'no-wallet');
  const [snapshot, setSnapshot] = useState<PrivateSnapshot | null>(null);
  const [keyId, setKeyId] = useState<string | null>(null);
  const [error, setError] = useState<Explained | null>(null);
  const engine = useMemo(() => ({ sync: async (k: NoteKeys, w: string) => (await getEngine()).sync(k, w) }), []);

  const lock = useCallback(() => {
    keys.current = null;
    lockKeys();
    setSnapshot(null);
    setKeyId(null);
    setError(null);
  }, []);

  // A different wallet (or none) never sees the previous wallet's session.
  useEffect(() => {
    lock();
    setStatus(walletStore.get().publicKey ? 'locked' : 'no-wallet');
  }, [publicKey, lock]);

  useEffect(() => () => lock(), [lock]);

  const sync = useCallback(async () => {
    const k = keys.current;
    if (!k) return;
    const snap = await engine.sync(k, k.wallet);
    if (keys.current === k) setSnapshot(snap);
  }, [engine]);

  const refresh = useCallback(async () => {
    if (!keys.current) return;
    try {
      await sync();
      setError(null);
    } catch (e) {
      setError(explainError(e));
    }
  }, [sync]);

  const unlock = useCallback(async () => {
    if (!publicKey) return;
    setStatus('unlocking');
    setError(null);
    try {
      const k = await unlockKeys(publicKey, signMessage);
      keys.current = k;
      setKeyId(k.keyId);
      setStatus('syncing');
      await sync();
      setStatus('ready');
    } catch (e) {
      lock();
      setError(explainError(e));
      setStatus('error');
    }
  }, [publicKey, sync, lock]);

  // Demo pool: another tab (or this one) changed it; rescan. (It never changes when the real engine runs.)
  useEffect(
    () =>
      mockChain.subscribe(() => {
        void refresh();
      }),
    [refresh],
  );

  const run = useCallback(
    async <T,>(fn: (k: NoteKeys, snap: PrivateSnapshot) => Promise<T>): Promise<T> => {
      const k = keys.current;
      if (!k || !snapshot) throw new Error('Unlock first.');
      try {
        return await fn(k, snapshot);
      } finally {
        await refresh();
        notifyNotesChanged();
      }
    },
    [snapshot, refresh],
  );

  const value = useMemo<VaultContext>(
    () => ({
      status,
      wallet: publicKey,
      keyId,
      snapshot,
      error,
      unlock,
      lock: () => {
        lock();
        setStatus(publicKey ? 'locked' : 'no-wallet');
      },
      refresh,
      deposit: (amount, on) => run(async (k) => (await getEngine()).deposit({ keys: k, wallet: k.wallet, amount }, on)),
      trade: (t, on) => run(async (k, snap) => (await getEngine()).trade({ ...t, keys: k, wallet: k.wallet, snapshot: snap }, on)),
      redeem: (a, on) => run(async (k, snap) => (await getEngine()).redeem({ ...a, keys: k, wallet: k.wallet, snapshot: snap }, on)),
      withdraw: (a, on) => run(async (k, snap) => (await getEngine()).withdraw({ ...a, keys: k, wallet: k.wallet, snapshot: snap }, on)),
      receipt: async (note) => {
        const k = keys.current;
        if (!k) throw new Error('Unlock first.');
        const { noteReceipt } = await import('@veiled/sdk/wallet');
        return noteReceipt(k, k.wallet, note) as NoteReceipt;
      },
      viewingKey: async () => {
        const k = keys.current;
        if (!k) throw new Error('Unlock first.');
        const { exportViewingKey } = await import('@veiled/sdk/wallet');
        return exportViewingKey(k);
      },
    }),
    [status, publicKey, keyId, snapshot, error, unlock, lock, refresh, run, engine],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useVault(): VaultContext {
  const v = useContext(Ctx);
  if (!v) throw new Error('useVault outside VaultProvider');
  return v;
}

/** The keys already unlocked in this session (a panel reads them to know whether to show the unlock button). */
export const hasUnlockedKeys = () => cachedKeys() !== null;
