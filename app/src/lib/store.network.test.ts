// The top bar's network badge reads wallet.network: it names the cluster this build runs on (devnet) before a wallet
// connects, not the 'testnet' of the Aleo and NEAR versions. A disconnect and a failed connect reset to the same
// initial state.
import { describe, expect, it } from 'vitest'
import { useWalletStore } from './store'
import { CLUSTER } from './solana/config'

describe('wallet network', () => {
  it('is the build’s cluster before a wallet connects', () => {
    expect(CLUSTER).toBe('devnet')
    expect(useWalletStore.getState().wallet.network).toBe(CLUSTER)
  })
})
