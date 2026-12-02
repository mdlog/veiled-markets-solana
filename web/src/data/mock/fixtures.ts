/**
 * Typed fixtures for the mock data source. Deterministic (seeded PRNG) so tests and screenshots are stable, and built
 * from real pm-AMM curve states so quotes, depth and price impact are the real math, not invented numbers.
 *
 * Times are relative to the moment the module loads, so markets stay live whenever the app runs.
 */
import { demoRelayerFee } from '../fees'
import { capitalPhi, phiInv } from '@pm-amm/sdk/math'
import { poolFromPrice } from '../pmamm-math'
import { CONSTANTS } from '@/config'
import { encodeBase58 } from '@/lib/base58'
import type { ApiConfig, Market, PoolState, PricePoint, PublicTrade, RadarHolder } from '../types'

export function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A valid-looking Solana address (32 random bytes, base58) from a seed. */
export function seededAddress(seed: number): string {
  const r = mulberry32(seed * 7919 + 17)
  const bytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) bytes[i] = Math.floor(r() * 256)
  return encodeBase58(bytes)
}

export function seededSignature(seed: number): string {
  const r = mulberry32(seed * 104729 + 3)
  const bytes = new Uint8Array(64)
  for (let i = 0; i < 64; i++) bytes[i] = Math.floor(r() * 256)
  return encodeBase58(bytes)
}

const NOW = Math.floor(Date.now() / 1000)
const DAY = 86_400
const HOUR = 3_600

export const MOCK_ADDRESSES = {
  program: CONSTANTS.veiledProgram,
  authority: CONSTANTS.veiledPdas.authority,
  relayer: seededAddress(1003),
  externalCreator: seededAddress(1005),
  /** A wallet anyone would recognise on a leaderboard: the Radar dossier example. */
  knownTrader: seededAddress(2024),
  /** On the mock deny list: screening refuses it (A1 demo). */
  flagged: seededAddress(666),
} as const

export const MOCK_CONFIG: ApiConfig = {
  programId: MOCK_ADDRESSES.program,
  cluster: 'devnet',
  usdcMint: '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ',
  pmAmmProgram: 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y',
  minFee: demoRelayerFee().fee,
  maxDeposit: 10_000_000_000,
  walletCap24h: 25_000_000_000,
  tvlCap: 1_000_000_000_000,
  tvl: 184_250_000_000,
  minDeposit: 1_000_000,
  maxFee: 1_000_000,
  maxBuyBps: 1_000,
  treasuryUsdc: CONSTANTS.veiledPdas.treasuryUsdc,
  configTimelockSec: 600,
  activeTree: 0,
  depositsPaused: false,
  deployed: true,
  relayerEnabled: true,
  clusterCode: 1,
  // F-01: fees go only to Treasury USDC.
  relayerFeeAccount: CONSTANTS.veiledPdas.treasuryUsdc,
  alts: [seededAddress(1006)],
  authority: MOCK_ADDRESSES.authority,
  relayer: MOCK_ADDRESSES.relayer,
  ceremony: { state: 'single-contributor', contributors: 1, transcriptUrl: 'circuits/build/MANIFEST.json' },
  curatedAuthorities: [MOCK_ADDRESSES.authority],
}

/** pm-AMM pool state for a target YES price and pool value (see pmamm-math). */
export const poolFor = (price: number, value: number, endTs: number, now = NOW): PoolState => poolFromPrice(price, value, endTs, now)

interface MarketSeed {
  id: string
  name: string
  price: number
  /** pool value in USDC */
  value: number
  endsIn: number
  startedAgo: number
  curated: boolean
  registered: boolean
  /** An external market the admin vetted and listed for private buys (curated markets are always listed). */
  listed?: boolean
  vol: number
  source?: string
  resolved?: 1 | 2
}

const SEEDS: MarketSeed[] = [
  {
    id: '880011',
    name: 'Will SOL close above $250 on 31 Dec 2026?',
    price: 0.38,
    value: 48_200,
    endsIn: 29 * DAY + 5 * HOUR,
    startedAgo: 12 * DAY,
    curated: true,
    registered: true,
    vol: 21_480,
    source: 'Pyth SOL/USD daily close at 00:00 UTC on 1 Jan 2027 (pyth.network/price-feeds/crypto-sol-usd)',
  },
  {
    id: '880012',
    name: 'Will the Fed cut rates at the 16 Dec FOMC meeting?',
    price: 0.71,
    value: 63_900,
    endsIn: 14 * DAY + 2 * HOUR,
    startedAgo: 20 * DAY,
    curated: true,
    registered: true,
    vol: 38_120,
    source: 'Federal Reserve statement, federalreserve.gov, 16 Dec 2026 19:00 UTC',
  },
  {
    id: '880013',
    name: 'Firedancer above 25% of Solana stake by 31 Dec?',
    price: 0.22,
    value: 19_400,
    endsIn: 29 * DAY,
    startedAgo: 9 * DAY,
    curated: true,
    registered: true,
    vol: 6_210,
    source: 'Validator client share reported by solanabeach.io on 31 Dec 2026 23:59 UTC',
  },
  {
    id: '211420126205125',
    name: 'MSFT above $500 at the 4 Dec close?',
    price: 0.57,
    value: 12_300,
    endsIn: 2 * DAY + 7 * HOUR,
    startedAgo: 5 * DAY,
    curated: false,
    registered: true,
    listed: true,
    vol: 4_870,
  },
  {
    id: '230666231655948',
    name: 'Will BTC close above $90,000 on 5 Dec 2026?',
    price: 0.64,
    value: 27_800,
    endsIn: 3 * DAY + 2 * HOUR,
    startedAgo: 6 * DAY,
    curated: false,
    registered: true,
    listed: true,
    vol: 15_330,
  },
  {
    id: '72494482995772',
    name: 'US BTC ETFs net inflow positive this week?',
    price: 0.46,
    value: 9_100,
    endsIn: 1 * DAY + 3 * HOUR,
    startedAgo: 4 * DAY,
    curated: true,
    registered: false,
    vol: 2_940,
  },
  {
    id: '34670044014448',
    name: 'Florian Wirtz scores for Liverpool before 1 Jan?',
    price: 0.53,
    value: 7_650,
    endsIn: 27 * DAY,
    startedAgo: 15 * DAY,
    curated: false,
    registered: false,
    vol: 1_880,
  },
  {
    id: '176256636155084',
    name: 'US unemployment rate above 4.1% in the November report?',
    price: 0.29,
    value: 14_900,
    endsIn: 3 * DAY + 1 * HOUR,
    startedAgo: 10 * DAY,
    curated: false,
    registered: true,
    vol: 5_410,
  },
  {
    id: '169701158240344174',
    name: 'Will 1 USD buy at least 0.7651 GBP on Fri 4 Dec?',
    price: 0.81,
    value: 5_200,
    endsIn: 2 * DAY,
    startedAgo: 3 * DAY,
    curated: false,
    registered: false,
    vol: 990,
  },
  {
    id: '101427471786799',
    name: 'Will SOL pass $300 in the next 7 days?',
    price: 0.09,
    value: 22_100,
    endsIn: 6 * DAY + 4 * HOUR,
    startedAgo: 1 * DAY,
    curated: false,
    registered: true,
    listed: true,
    vol: 9_760,
  },
  {
    id: '880009',
    name: 'Will ETH close above $4,000 on 1 Dec 2026?',
    price: 0.12,
    value: 0,
    endsIn: -1 * DAY,
    startedAgo: 14 * DAY,
    curated: true,
    registered: true,
    vol: 0,
    source: 'Pyth ETH/USD daily close at 00:00 UTC on 2 Dec 2026',
  },
  {
    id: '880007',
    name: 'Solana Breakpoint 2026 attendance above 10,000?',
    price: 1,
    value: 0,
    endsIn: -12 * DAY,
    startedAgo: 60 * DAY,
    curated: true,
    registered: true,
    vol: 0,
    resolved: 1,
    source: 'Solana Foundation attendance announcement, solana.com/breakpoint',
  },
]

function buildMarket(s: MarketSeed, i: number): Market {
  const endTs = NOW + s.endsIn
  const resolved = !!s.resolved
  const pool = resolved ? undefined : poolFor(s.price, s.value * 1_000_000, endTs)
  return {
    address: seededAddress(5000 + i),
    marketId: s.id,
    name: s.name,
    authority: s.curated ? MOCK_ADDRESSES.authority : seededAddress(6000 + i),
    yesMint: seededAddress(7000 + i),
    noMint: seededAddress(8000 + i),
    startTs: NOW - s.startedAgo,
    endTs,
    price: s.price,
    liquidity: resolved || s.endsIn < 0 ? 0 : s.value * 1_000_000,
    resolved,
    winningSide: s.resolved ?? 0,
    curated: s.curated,
    registered: s.registered,
    listed: s.curated || s.listed === true,
    volume24h: s.vol * 1_000_000,
    ...(s.source ? { resolutionSource: s.source } : {}),
    ...(pool ? { pool } : {}),
  }
}

export const MOCK_MARKETS: Market[] = SEEDS.map(buildMarket)

/** A random walk that ends exactly at the market's current price; hourly points over the market's life (≤ 14 d). */
export function priceHistory(m: Market): PricePoint[] {
  const r = mulberry32(Number(BigInt(m.marketId) % 100_000n) + 11)
  const end = Math.min(m.endTs, NOW)
  const start = Math.max(m.startTs, end - 14 * DAY)
  const n = Math.max(2, Math.floor((end - start) / HOUR))
  const raw: number[] = [0]
  for (let i = 1; i < n; i++) raw.push((raw[i - 1] ?? 0) + (r() - 0.5) * 0.09)
  const target = phiInv(Math.min(0.99, Math.max(0.01, m.resolved ? (m.winningSide === 1 ? 0.97 : 0.03) : m.price)))
  const shift = target - (raw[n - 1] ?? 0)
  return raw.map((z, i) => ({
    t: start + Math.round(((end - start) * i) / (n - 1)),
    price: capitalPhi(z + shift * (0.35 + (0.65 * i) / (n - 1))),
  }))
}

/** Public holders of a market: what anyone can read from chain. */
export function holdersFor(m: Market, index: number): RadarHolder[] {
  const r = mulberry32(index * 31 + 5)
  const rows: RadarHolder[] = []
  const count = 9 + Math.floor(r() * 6)
  for (let i = 0; i < count; i++) {
    const whale = i === 0
    const size = Math.round((whale ? 2_400 + r() * 3_000 : 40 + r() * 900) * 1_000_000)
    const leansYes = r() < m.price + (whale ? 0.15 : 0)
    const owner = i === 1 && index % 2 === 0 ? MOCK_ADDRESSES.knownTrader : seededAddress(9000 + index * 50 + i)
    rows.push({
      owner,
      yes: leansYes ? size : Math.round(size * r() * 0.1),
      no: leansYes ? Math.round(size * r() * 0.08) : size,
      lastActive: NOW - Math.floor(r() * 6 * DAY),
    })
  }
  if (!m.curated) {
    rows.push({ owner: m.authority, label: 'creator', yes: Math.round(120e6 * r()), no: Math.round(110e6 * r()) })
  }
  return rows
}

/** Private trades other users already made through Veiled, aggregated as the pool position (public as one row). */
export function seededPoolPosition(m: Market, index: number): { yes: number; no: number } {
  if (!m.registered) return { yes: 0, no: 0 }
  const r = mulberry32(index * 97 + 1)
  return { yes: Math.round((300 + r() * 2_200) * 1e6), no: Math.round((120 + r() * 900) * 1e6) }
}

/** Recent public swaps in a market; some are Veiled pool trades signed by the relayer. */
export function tradesFor(m: Market, index: number): PublicTrade[] {
  const r = mulberry32(index * 13 + 2)
  const out: PublicTrade[] = []
  const end = Math.min(m.endTs, NOW)
  for (let i = 0; i < 14; i++) {
    const veiled = m.registered && r() < 0.35
    const side = r() < 0.55 ? 'yes' : 'no'
    const direction = r() < 0.72 ? 'buy' : 'sell'
    const usdc = Math.round((5 + r() * 420) * 1e6)
    const p = side === 'yes' ? m.price : 1 - m.price
    const trader = veiled ? MOCK_ADDRESSES.authority : seededAddress(9000 + index * 50 + Math.floor(r() * 9))
    out.push({
      signature: seededSignature(index * 1000 + i),
      t: end - Math.floor(i * (1.5 + r() * 5) * HOUR),
      side,
      direction,
      usdc,
      shares: Math.round(usdc / Math.max(0.03, Math.min(0.97, p))),
      trader,
      signer: veiled ? MOCK_ADDRESSES.relayer : trader,
      veiled,
    })
  }
  return out
}
