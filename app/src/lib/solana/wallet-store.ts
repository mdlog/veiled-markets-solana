// Wallet state outside React's tree, so the pages render before the wallet adapter (and @solana/web3.js) loads.
//
// NEAR-origin: web/src/wallet/store.ts (the store, unchanged in shape) and src/lib/near/near-wallet.ts (the NEAR
// Connect session this replaces). The Solana adapter is Wallet Standard: any installed wallet registers itself, and
// this store mirrors what it reports, so the pages can read the address, connect, sign a message or send a deposit
// without importing the adapter.
import { useSyncExternalStore } from 'react';
import type { Transaction } from '@solana/web3.js';
import { DataError } from './errors';

export type WalletReadyState = 'Installed' | 'NotDetected' | 'Loadable' | 'Unsupported';

export interface WalletInfo {
  name: string;
  icon: string;
  readyState: WalletReadyState;
  url: string;
}

export interface WalletState {
  /** the adapter has loaded and reported the wallets in this browser */
  ready: boolean;
  wallets: WalletInfo[];
  selected: string | null;
  publicKey: string | null;
  connecting: boolean;
  canSignMessage: boolean;
  /** The wallet can sign and send a transaction (only deposits need it; trades are never signed by the wallet). */
  canSendTransaction: boolean;
  error: string | null;
}

export interface WalletActions {
  select(name: string | null): void;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
  /** Signs and sends through the wallet; resolves with the signature (base58). */
  sendTransaction(tx: Transaction): Promise<string>;
}

let state: WalletState = {
  ready: false,
  wallets: [],
  selected: null,
  publicKey: null,
  connecting: false,
  canSignMessage: false,
  canSendTransaction: false,
  error: null,
};
const listeners = new Set<() => void>();
let actions: WalletActions | null = null;
let loadRequested = false;
const loadListeners = new Set<() => void>();

export const walletStore = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  set(patch: Partial<WalletState>) {
    const next = { ...state, ...patch };
    if (Object.entries(patch).every(([k, v]) => state[k as keyof WalletState] === v)) return;
    state = next;
    listeners.forEach((l) => l());
  },
  registerActions(a: WalletActions | null) {
    actions = a;
  },
  /** Ask the shell to mount the bridge now (a click on Connect does not wait for idle time). */
  requestLoad() {
    if (loadRequested) return;
    loadRequested = true;
    loadListeners.forEach((l) => l());
  },
  onLoadRequest(fn: () => void) {
    loadListeners.add(fn);
    if (loadRequested) fn();
    return () => loadListeners.delete(fn);
  },
};

function waitFor(pred: (s: WalletState) => boolean, ms: number): Promise<WalletState> {
  return new Promise((resolve, reject) => {
    if (pred(state)) return resolve(state);
    const timer = setTimeout(() => {
      off();
      reject(new DataError('wallet-declined', 'The wallet did not respond.', 'Open your wallet and try again.'));
    }, ms);
    const off = walletStore.subscribe(() => {
      if (pred(state)) {
        clearTimeout(timer);
        off();
        resolve(state);
      }
    });
  });
}

async function ready(): Promise<WalletActions> {
  walletStore.requestLoad();
  if (!actions) await waitFor((s) => s.ready, 15_000);
  if (!actions) throw new DataError('unknown', 'The wallet connector did not load.', 'Reload the page.');
  return actions;
}

/** Select a wallet and connect; resolves with the public key, rejects if the user declines. */
export async function connectWallet(name: string): Promise<string> {
  const a = await ready();
  walletStore.set({ error: null });
  if (state.selected !== name) a.select(name);
  else await a.connect();
  const s = await waitFor((x) => !!x.publicKey || (!!x.error && !x.connecting), 120_000);
  if (!s.publicKey) throw new DataError('wallet-declined', s.error ?? 'The wallet did not connect.', 'Try again.');
  return s.publicKey;
}

export async function disconnectWallet(): Promise<void> {
  const a = await ready();
  await a.disconnect();
}

export async function signMessage(message: Uint8Array): Promise<Uint8Array> {
  const a = await ready();
  if (!state.publicKey) throw new DataError('wallet-declined', 'Connect a wallet first.');
  if (!state.canSignMessage) {
    throw new DataError(
      'wallet-missing-feature',
      'This wallet cannot sign messages, which Veiled needs to unlock your balance.',
      'Use Phantom, Solflare, Backpack or MetaMask.',
    );
  }
  try {
    return await a.signMessage(message);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new DataError('wallet-declined', 'You declined the signature, so nothing was unlocked.', msg);
  }
}

/** The deposit transaction: the one transaction Veiled ever asks the wallet to sign. */
export async function sendWalletTransaction(tx: Transaction, what = 'deposit'): Promise<string> {
  const a = await ready();
  if (!state.publicKey) throw new DataError('wallet-declined', 'Connect a wallet first.');
  if (!state.canSendTransaction) {
    throw new DataError('wallet-missing-feature', `This wallet cannot send transactions, which a ${what} needs.`, 'Use Phantom, Solflare, Backpack or MetaMask.');
  }
  try {
    return await a.sendTransaction(tx);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/reject|declin|denied|cancel/i.test(msg)) throw new DataError('wallet-declined', `You declined the ${what}, so nothing moved.`, msg);
    throw new DataError('unknown', `The wallet could not send the ${what}. Nothing moved.`, msg);
  }
}

export function useWallet(): WalletState {
  return useSyncExternalStore(walletStore.subscribe, walletStore.get, walletStore.get);
}

/** The connected wallet's address (base58), or null. The Solana counterpart of NEAR's account id. */
export const currentAccountId = async (): Promise<string | null> => walletStore.get().publicKey;

/** Watching for a wallet change: the store's subscription (a Solana wallet can switch accounts in place). */
export function watchAccount(cb: (accountId: string | null) => void): () => void {
  cb(walletStore.get().publicKey);
  let last = walletStore.get().publicKey;
  return walletStore.subscribe(() => {
    const next = walletStore.get().publicKey;
    if (next === last) return;
    last = next;
    cb(next);
  });
}

/** Wallets the dialog always offers, with install links when they are not in this browser. */
export const KNOWN_WALLETS: { name: string; url: string }[] = [
  { name: 'Phantom', url: 'https://phantom.com/download' },
  { name: 'Solflare', url: 'https://solflare.com/download' },
  { name: 'Backpack', url: 'https://backpack.app/download' },
  { name: 'MetaMask', url: 'https://metamask.io/download' },
];
