// The build refuses VITE_* variables named like credentials: Vite would put them in the browser's JavaScript.
import { describe, expect, it } from 'vitest'
import { secretEnvError, secretLikeViteEnv } from './build-env-guard'

describe('secretLikeViteEnv', () => {
  it('passes the variables production sets today', () => {
    expect(
      secretLikeViteEnv({
        VITE_API_URL: '',
        VITE_RPC_URL: 'https://api.devnet.solana.com',
        VITE_FEATURES: 'venueMarkets,turbo',
        VITE_AI_RESOLVER_URL: '/ai',
        VITE_AI_VOTER: '2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ',
      }),
    ).toEqual([])
  })

  it('names every set variable that looks like a credential, and only those', () => {
    expect(
      secretLikeViteEnv({
        VITE_PINATA_JWT: 'x',
        VITE_DEV_PRIVATE_KEY: 'x',
        VITE_CHAINLINK_API_SECRET: 'x',
        VITE_NEAR_SUPABASE_ANON_KEY: 'x',
        VITE_ADMIN_TOKEN: 'x',
        VITE_WALLET_MNEMONIC: 'x',
        VITE_DEV_VIEW_KEY: '  ',
        VITE_AI_VOTER_PUBKEY: 'x',
        HELIUS_API_KEY: 'x',
      }),
    ).toEqual(['VITE_ADMIN_TOKEN', 'VITE_CHAINLINK_API_SECRET', 'VITE_DEV_PRIVATE_KEY', 'VITE_NEAR_SUPABASE_ANON_KEY', 'VITE_PINATA_JWT', 'VITE_WALLET_MNEMONIC'])
  })

  it('says which variables to unset without showing their values', () => {
    const msg = secretEnvError(['VITE_PINATA_JWT'])
    expect(msg).toContain('VITE_PINATA_JWT is set')
    expect(msg).not.toContain('undefined')
  })
})
