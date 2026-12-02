// The wallet provider and hook the pages already use, backed by the Solana Wallet Standard adapter.
//
// NEAR-origin: src/lib/near/compat/wallet-react.tsx (which stood in for @provablehq/aleo-wallet-adaptor-react over
// NEAR Connect). This file keeps that context's shape: `address` is the wallet's base58 public key, `signMessage`
// signs the unlock message, and `executeTransaction` runs an Aleo-shaped call through the executor.
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { signMessage as sign, walletStore } from './wallet-store';
import { executeAleoCall, type AleoCall } from './executor';
import { diagnoseTransaction } from './market-extras';
import { unavailable } from './venue-unavailable';

export interface CompatWallet {
  adapter: { name: string; readyState: string };
}

export interface WalletContextValue {
  address: string | null;
  publicKey: string | null;
  connected: boolean;
  connecting: boolean;
  disconnecting: boolean;
  wallet: CompatWallet | null;
  wallets: CompatWallet[];
  network: string;
  select: (name?: string) => void;
  selectWallet: (name?: string) => void;
  connect: (...args: unknown[]) => Promise<void>;
  disconnect: () => Promise<void>;
  /** The wallet's signature over a message (the private-balance key comes from it). */
  signMessage: (message: string | Uint8Array) => Promise<string>;
  executeTransaction: (call: AleoCall) => Promise<{ transactionId: string }>;
  transactionStatus: (id: string) => Promise<{ status: string; transactionId: string }>;
  /** This account's private notes for a program id, as the record objects the pages parse. */
  requestRecords: (program: string, plaintext?: boolean) => Promise<unknown[]>;
  requestRecordPlaintexts: (program: string) => Promise<unknown[]>;
  decrypt: (text: string) => Promise<string>;
}

const Ctx = createContext<WalletContextValue | null>(null);

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The connected wallet's ed25519 signature over the message, as hex (the NEAR context returned a string too). */
async function walletSignature(message: string | Uint8Array): Promise<string> {
  const bytes = typeof message === 'string' ? new TextEncoder().encode(message) : message;
  return hex(await sign(bytes));
}

/** The cluster's answer for a signature (the NEAR context asked its RPC the same question). */
async function signatureStatus(id: string): Promise<{ status: string; transactionId: string }> {
  const d = await diagnoseTransaction(id);
  const status = d.status === 'accepted' ? 'Finalized' : d.status === 'rejected' ? 'Failed' : 'Pending';
  return { status, transactionId: id };
}

const AdapterBridge = lazy(() => import('./wallet-bridge'));

/**
 * Mounts the Solana wallet adapter (./wallet-bridge) after first paint, or at once when someone reaches for Connect
 * (walletStore.requestLoad). Copied from WalletRoot in web/src/components/AppShell.tsx.
 */
function AdapterRoot() {
  const [load, setLoad] = useState(false);
  useEffect(() => {
    const off = walletStore.onLoadRequest(() => setLoad(true));
    // Not in the first second: evaluating the adapter (web3.js) is a long task that would hold back the page's
    // largest paint on slow devices. Reaching for Connect loads it at once.
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const id = window.setTimeout(() => (ric ? ric(() => setLoad(true), { timeout: 3000 }) : setLoad(true)), 1200);
    return () => {
      off();
      clearTimeout(id);
    };
  }, []);
  return load ? (
    <Suspense fallback={null}>
      <AdapterBridge />
    </Suspense>
  ) : null;
}

/** The provider: it mirrors the wallet store, and mounts the adapter that fills it (AdapterRoot). */
export function AleoWalletProvider({ children }: { children?: ReactNode } & Record<string, unknown>) {
  const [state, setState] = useState(walletStore.get);
  useEffect(() => {
    const off = walletStore.subscribe(() => setState(walletStore.get()));
    return () => {
      off();
    };
  }, []);
  const address = state.publicKey;

  const value = useMemo<WalletContextValue>(
    () => ({
      address,
      publicKey: address,
      connected: !!address,
      connecting: state.connecting || !state.ready,
      disconnecting: false,
      wallet: state.selected ? { adapter: { name: state.selected, readyState: 'Installed' } } : null,
      wallets: state.wallets.map((w) => ({ adapter: { name: w.name, readyState: w.readyState } })),
      network: 'devnet',
      select: (name?: string) => {
        walletStore.requestLoad();
        if (name) void import('./wallet-store').then((m) => m.connectWallet(name)).catch(() => undefined);
      },
      selectWallet: (name?: string) => {
        if (name) void import('./wallet-store').then((m) => m.connectWallet(name)).catch(() => undefined);
      },
      connect: async () => {
        walletStore.requestLoad();
      },
      disconnect: async () => (await import('./wallet-store')).disconnectWallet(),
      signMessage: walletSignature,
      executeTransaction: async (call) => ({ transactionId: (await executeAleoCall(call)).transactionId }),
      transactionStatus: signatureStatus,
      // Private notes are read by the vault (lib/solana/private.ts), not by the wallet: a Solana wallet holds no
      // records. The venue panels that asked the Aleo wallet for records are behind their FEATURES flags.
      requestRecords: unavailable<WalletContextValue['requestRecords']>('wallet records (notes are read by the vault)'),
      requestRecordPlaintexts: unavailable<WalletContextValue['requestRecordPlaintexts']>('wallet records (notes are read by the vault)'),
      decrypt: unavailable<WalletContextValue['decrypt']>('wallet record decryption (notes are read by the vault)'),
    }),
    [address, state],
  );

  return (
    <Ctx.Provider value={value}>
      <AdapterRoot />
      {children}
    </Ctx.Provider>
  );
}

export function useWallet(): WalletContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWallet must be used inside <AleoWalletProvider>');
  return v;
}

/** Sign the unlock message through the connected wallet (used by the vault seam). */
export const signUnlockMessage = (message: Uint8Array) => sign(message);
