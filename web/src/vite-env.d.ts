/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DATA_SOURCE?: 'mock' | 'chain' | 'api'
  readonly VITE_PRIVATE_ENGINE?: 'mock' | 'sdk'
  readonly VITE_CLUSTER?: 'devnet' | 'mainnet' | 'localnet'
  readonly VITE_RPC_URL?: string
  readonly VITE_API_URL?: string
  readonly VITE_VEILED_AUTHORITY?: string
  readonly VITE_CURATED_AUTHORITIES?: string
  readonly VITE_ZK_BASE_URL?: string
  readonly VITE_RADAR_HERO_MARKET?: string
  readonly VITE_RADAR_SAMPLE_WALLET?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
