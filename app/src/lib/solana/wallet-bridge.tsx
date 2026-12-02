// The Solana wallet adapter, loaded after first paint. Wallet Standard wallets (Phantom, Solflare, Backpack, MetaMask
// and any other) register themselves; no wallet-specific adapters are bundled. State is mirrored into ./wallet-store.
//
// NEAR-origin: web/src/wallet/bridge.tsx (moved here unchanged but for its imports).
import { WalletProvider, useWallet as useAdapterWallet } from '@solana/wallet-adapter-react';
import { WalletReadyState, type WalletName } from '@solana/wallet-adapter-base';
import { Connection } from '@solana/web3.js';
import { useEffect, useMemo } from 'react';
import { RPC_URL } from './config';
import { KNOWN_WALLETS, walletStore, type WalletInfo } from './wallet-store';

let connection: Connection | null = null;
const rpcConnection = () => (connection ??= new Connection(RPC_URL, 'confirmed'));

function Sync() {
  const w = useAdapterWallet();
  const wallets = useMemo<WalletInfo[]>(
    () =>
      w.wallets.map((x) => ({
        name: x.adapter.name,
        icon: x.adapter.icon,
        url: KNOWN_WALLETS.find((k) => k.name === x.adapter.name)?.url ?? x.adapter.url,
        readyState:
          x.readyState === WalletReadyState.Installed
            ? 'Installed'
            : x.readyState === WalletReadyState.Loadable
              ? 'Loadable'
              : x.readyState === WalletReadyState.NotDetected
                ? 'NotDetected'
                : 'Unsupported',
      })),
    [w.wallets],
  );
  const publicKey = w.publicKey?.toBase58() ?? null;

  useEffect(() => {
    walletStore.set({
      ready: true,
      wallets,
      selected: w.wallet?.adapter.name ?? null,
      publicKey: w.connected ? publicKey : null,
      connecting: w.connecting,
      canSignMessage: !!w.signMessage,
      canSendTransaction: w.connected && !!w.sendTransaction,
    });
  }, [wallets, w.wallet, publicKey, w.connected, w.connecting, w.signMessage, w.sendTransaction]);

  useEffect(() => {
    walletStore.registerActions({
      select: (name) => w.select(name as WalletName | null),
      connect: () => w.connect(),
      disconnect: () => w.disconnect(),
      signMessage: async (m) => {
        if (!w.signMessage) throw new Error('signMessage not supported');
        return w.signMessage(m);
      },
      sendTransaction: (tx) => w.sendTransaction(tx, rpcConnection(), { preflightCommitment: 'confirmed' }),
    });
  }, [w]);

  return null;
}

export default function WalletBridge() {
  return (
    <WalletProvider
      wallets={[]}
      autoConnect
      localStorageKey="veiled:wallet"
      onError={(e) => walletStore.set({ error: e.message || e.name, connecting: false })}
    >
      <Sync />
    </WalletProvider>
  );
}
