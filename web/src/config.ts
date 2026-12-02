/** Runtime configuration, read once from Vite env. See .env.example. */

export type DataSourceKind = 'mock' | 'chain' | 'api'
/** auto: the real engine once the program is deployed and the relayer is on, else the in-browser demo pool. */
export type PrivateEngineKind = 'auto' | 'mock' | 'sdk'
export type Cluster = 'devnet' | 'mainnet' | 'localnet'

const env = import.meta.env

function pick<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value ?? '') ? (value as T) : fallback
}

/** A query string override (?source=chain) helps demos and tests without a rebuild. */
function queryOverride(name: string): string | undefined {
  if (typeof window === 'undefined') return undefined
  return new URLSearchParams(window.location.search).get(name) ?? undefined
}

const list = (s: string | undefined) =>
  (s ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

/** Real devnet examples from the services index (2 Dec 2026); only used with live data on devnet. */
const DEVNET_EXAMPLES = { heroMarket: 'EYuVxtd7rrMbx1yhWhMtnn8NaAdT5zbK7MfDash4EuZN', sampleWallet: '7Da24CpktL9Cp4st1iQ3U4ZKHgsRYXXEJx5oGbgFWP1Z' }

const dataSource = pick<DataSourceKind>(queryOverride('source') ?? env.VITE_DATA_SOURCE, ['mock', 'chain', 'api'], 'api')
const cluster = pick<Cluster>(env.VITE_CLUSTER, ['devnet', 'mainnet', 'localnet'], 'devnet')
/** The devnet examples mean nothing on the demo data or another cluster. */
const examples = dataSource !== 'mock' && cluster === 'devnet' ? DEVNET_EXAMPLES : { heroMarket: '', sampleWallet: '' }

export const config = {
  dataSource,
  privateEngine: pick<PrivateEngineKind>(queryOverride('engine') ?? env.VITE_PRIVATE_ENGINE, ['auto', 'mock', 'sdk'], 'auto'),
  cluster,
  rpcUrl: env.VITE_RPC_URL || 'https://api.devnet.solana.com',
  apiUrl: (env.VITE_API_URL || 'http://localhost:8787').replace(/\/$/, ''),
  /** The Veiled Authority PDA owns the pool's token accounts: Radar labels it "Veiled pool". */
  veiledAuthority: env.VITE_VEILED_AUTHORITY || 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW',
  /** Where the browser prover fetches spend_v2.wasm and spend_v2_final.zkey (copied from circuits/build). */
  zkBaseUrl: (env.VITE_ZK_BASE_URL || '/zk/').replace(/\/?$/, '/'),
  curatedAuthorities: list(env.VITE_CURATED_AUTHORITIES),
  /**
   * Market the Landing teaser and Radar open on: one whose holders make the point (devnet default: HRG NBA NYK@CHI,
   * where one wallet holds 2.1B YES in plain sight). Empty: the first live market.
   */
  heroMarket: env.VITE_RADAR_HERO_MARKET ?? examples.heroMarket,
  /** A wallet Radar offers as an example dossier (devnet default: that market's top holder). */
  sampleWallet: env.VITE_RADAR_SAMPLE_WALLET ?? examples.sampleWallet,
} as const

/** Constants from docs/solana/ARCHITECTURE.md section 2 (CONTRACT). */
export const CONSTANTS = {
  /** Veiled program and its PDAs (seeds in ARCHITECTURE section 5.1); tests/unit/constants.test.ts re-derives them. */
  veiledProgram: 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i',
  veiledPdas: {
    authority: 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW',
    config: '2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm',
    tree: 'DDPfa7EykxEfEAHWF4hthM2iby9cwsfM3XTbBMu2vJ7R',
    poolUsdc: '6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU',
    treasuryUsdc: 'CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85',
  },
  /** Trusted setup level of the shipped proving key (circuits/build/MANIFEST.json). */
  setupLevel: 'single-contributor' as 'local-insecure' | 'single-contributor' | 'ceremony',
  pmAmmProgram: 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y',
  devnetUsdcMint: '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ',
  splToken: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  pmAmmDao: '4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph',
  /** pm-AMM swap fee on the USDC leg, split DAO / creator. */
  swapFeeBps: 200,
  usdcDecimals: 6,
} as const

