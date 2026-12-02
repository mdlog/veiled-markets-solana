// ============================================================================
// WALLET BRIDGE
// ============================================================================
// Syncs the wallet provider's state (lib/solana/wallet-react, Wallet Standard) → useWalletStore (Zustand).
// This allows all existing components to keep using useWalletStore
// while the actual wallet connection is managed by the provider.
//
// NEAR-origin: the NEAR/Aleo bridge also derived an AES key from a wallet signature to sync bets to Supabase and
// polled the Shield extension for account changes. On Solana (NEAR-PORT §4.2) there is no Supabase key derivation:
// the wallet signs one message only, the vault's unlock message (lib/solana/vault.tsx), and Wallet Standard reports
// account changes through the provider itself.
// ============================================================================

import { useEffect, useRef } from 'react'
import { useWallet } from '@/lib/solana/wallet-react'
import { useWalletStore, useBetsStore } from '@/lib/store'
import { EMPTY_BALANCE, type WalletType } from '@/lib/solana/wallet'
import { devWarn } from '../lib/logger'

/** The store's wallet kind for an adapter name (one kind of wallet: a Solana wallet). */
function walletTypeOf(name: string): WalletType {
  const lower = name.toLowerCase()
  if (lower.includes('phantom')) return 'phantom'
  if (lower.includes('solflare')) return 'solflare'
  if (lower.includes('backpack')) return 'backpack'
  if (lower.includes('metamask')) return 'metamask'
  return 'solana'
}

export function WalletBridge() {
  const { connected, connecting, address, wallet } = useWallet()
  const prevConnected = useRef(false)
  const prevAddress = useRef<string | null>(null)

  useEffect(() => {
    const store = useWalletStore.getState()

    if (connected && address) {
      const isAccountSwitch = prevConnected.current && prevAddress.current !== null && prevAddress.current !== address
      if (isAccountSwitch) devWarn('[WalletBridge] Account switched:', prevAddress.current?.slice(0, 8), '→', address.slice(0, 8))

      useWalletStore.setState({
        wallet: {
          connected: true,
          connecting: false,
          address,
          network: 'devnet',
          balance: isAccountSwitch ? EMPTY_BALANCE : store.wallet.balance,
          walletType: walletTypeOf(wallet?.adapter?.name ?? ''),
          isDemoMode: false,
          encryptionKey: null,
        },
        error: null,
        balanceStatus: isAccountSwitch ? 'idle' : store.balanceStatus,
        balanceError: null,
        lastBalanceRefreshAt: isAccountSwitch ? null : store.lastBalanceRefreshAt,
      })

      // Init on first connection OR account switch: balances and the bets this browser recorded for the address.
      if (!prevConnected.current || isAccountSwitch) {
        useWalletStore.getState().refreshBalance()
        useBetsStore.getState().loadBetsForAddress(address)
      }

      prevConnected.current = true
      prevAddress.current = address
    } else if (connecting) {
      useWalletStore.setState({ wallet: { ...store.wallet, connecting: true } })
    } else if (!connected && prevConnected.current) {
      useWalletStore.setState({
        wallet: {
          connected: false,
          connecting: false,
          address: null,
          network: 'devnet',
          balance: EMPTY_BALANCE,
          walletType: null,
          isDemoMode: false,
          encryptionKey: null,
        },
        error: null,
        balanceStatus: 'idle',
        balanceError: null,
        lastBalanceRefreshAt: null,
      })
      prevConnected.current = false
      prevAddress.current = null
    }
  }, [connected, connecting, address, wallet])

  // Auto-refresh balance periodically while connected
  useEffect(() => {
    if (!connected || !address) return
    const interval = setInterval(() => {
      useWalletStore.getState().refreshBalance()
    }, 30_000) // Every 30 seconds
    return () => clearInterval(interval)
  }, [connected, address])

  return null // Bridge component renders nothing
}
