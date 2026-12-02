/**
 * Domain types the web app consumes. They mirror the services HTTP API in docs/solana/ARCHITECTURE.md section 8
 * (CONTRACT). Amounts are integers in 6-decimal base units (micro-USDC, outcome-token base units) unless the field
 * name says otherwise. Prices are YES probabilities in [0, 1]. Times are unix seconds.
 *
 * Fields marked "web expects" are not spelled out in ARCHITECTURE section 8; they are what this app needs, proposed to
 * workstream C. Every one of them is optional so the app degrades if the API omits it.
 */

import type { Cluster } from '@/config'
import type { Side } from '@/lib/format'

export type { Side }

/** GET /v1/config */
export interface ApiConfig {
  programId: string
  cluster: Cluster
  usdcMint: string
  pmAmmProgram: string
  /** Minimum relayer fee per private action, micro-USDC. */
  minFee: number
  /** Per-deposit cap, micro-USDC (A2). */
  maxDeposit: number
  /** Per-wallet cap over 24 h, micro-USDC (A2). */
  walletCap24h: number
  /** Total value cap, micro-USDC (A2). */
  tvlCap: number
  tvl: number
  depositsPaused: boolean
  /** Token account the relayer's fee goes to; bound into every proof as fee_recipient (must match /v1/config). */
  relayerFeeAccount: string
  alts: string[]
  /** The Veiled program's Config account exists on this cluster. */
  deployed: boolean
  /** The relayer is enabled and not paused: private actions can be sent. */
  relayerEnabled: boolean
  /** Cluster code bound into extDataHash and attestations (1 devnet, 2 mainnet, 3 localnet). */
  clusterCode?: number
  /** web expects: the Authority PDA that owns the pool's token accounts, so Radar can label it "Veiled pool". */
  authority?: string
  /** web expects: the relayer's fee-payer address (shown as the signer of private trades). */
  relayer?: string
  /** web expects: phase-2 ceremony status for the Trust page. */
  ceremony?: CeremonyStatus
  /** web expects: authorities whose markets are "Curated by Veiled". */
  curatedAuthorities?: string[]
}

export interface CeremonyStatus {
  state: 'single-contributor' | 'in-progress' | 'complete'
  contributors: number
  beacon?: string
  transcriptUrl?: string
}

/** pm-AMM pool state, already converted from I80F48 to numbers (base units). Enough to quote locally. */
export interface PoolState {
  lZero: number
  reserveYes: number
  reserveNo: number
  lastAccrualTs: number
}

export type MarketStatus = 'live' | 'closing' | 'expired' | 'resolved'

/** GET /v1/markets (item) */
export interface Market {
  /** Market account address (pm-AMM PDA). */
  address: string
  /** pm-AMM market_id (u64) as a decimal string. Notes reference markets by this id. */
  marketId: string
  name: string
  authority: string
  yesMint: string
  noMint: string
  startTs: number
  endTs: number
  /** YES price now, after time decay. 1 or 0 once resolved. */
  price: number
  /** Pool value V(P) = L_eff · φ(Φ⁻¹(P)), micro-USDC. */
  liquidity: number
  resolved: boolean
  /** 0 unresolved, 1 YES, 2 NO */
  winningSide: 0 | 1 | 2
  curated: boolean
  /** Registered with the Veiled program (has a MarketRecord). Unregistered markets register on first private trade. */
  registered: boolean
  /** web expects: 24 h volume, micro-USDC. */
  volume24h?: number
  /** web expects: written resolution source for curated markets. */
  resolutionSource?: string
  /** Collateral is the cluster's USDC and the market is live: Veiled can trade it. Absent means yes. */
  tradable?: boolean
  pool?: PoolState
}

export interface PricePoint {
  t: number
  price: number
}

/** A public pm-AMM swap in this market. `trader` is the wallet that signed, or the Veiled pool. */
export interface PublicTrade {
  signature: string
  t: number
  side: Side
  direction: 'buy' | 'sell'
  /** USDC leg, micro-USDC. */
  usdc: number
  shares: number
  /** Wallet that owned the tokens. For private trades this is the Veiled authority. */
  trader: string
  /** Fee payer / signer. For private trades this is the relayer. */
  signer: string
  veiled: boolean
  /** A trade of the in-browser demo pool, not on chain. */
  simulated?: boolean
}

/** GET /v1/markets/:market */
export interface MarketDetail extends Market {
  history: PricePoint[]
  trades: PublicTrade[]
}

export type QuoteAction = 'buy' | 'sell'

/** GET /v1/quote?market=&action=&amount=&side= */
export interface Quote {
  market: string
  action: QuoteAction
  side: Side
  /** Input amount: micro-USDC for buys, share base units for sells. */
  amountIn: number
  /** Expected output after the pm-AMM 2% fee: shares for buys, micro-USDC for sells. */
  out: number
  /** pm-AMM fee on the USDC leg, micro-USDC. */
  poolFee: number
  /** Veiled relayer fee, micro-USDC: what the proof binds as `fee`. It covers the network costs below. */
  relayerFee: number
  /** Rent for the two nullifier accounts this action creates (lamports, not recovered); the relayer pays it. */
  networkRentLamports: number
  /** Transaction fees (signatures and priority) the relayer pays, lamports, when the source says. */
  networkTxLamports?: number
  /** The part of relayerFee that repays rent and transaction fees, micro-USDC, when the source says. */
  networkFee?: number
  /** Relaying creates a token account (its rent is in networkRentLamports). */
  createsTokenAccount?: boolean
  /** Account the fee is paid to (must equal the config's relayerFeeAccount). */
  feeRecipient?: string
  /** Suggested min_output at the requested slippage, when the source computes it. */
  minOutput?: number
  /** Priced in this browser from the market's curve (no relayer to ask). */
  local?: boolean
  avgPrice: number
  priceAfter: number
  /** Price impact relative to the current price, as a fraction. */
  impact: number
}

export type HolderLabel = 'veiled-pool' | 'creator' | 'dao' | 'amm'

/** GET /v1/radar/market/:market */
export interface RadarHolder {
  owner: string
  /** Set by the source when it knows: the Veiled pool, the market creator, the pm-AMM DAO, the AMM's own accounts. */
  label?: HolderLabel
  yes: number
  no: number
  /** web expects: last time this wallet traded the market. */
  lastActive?: number
  /** Holdings of the in-browser demo pool, not on chain. */
  simulated?: boolean
}

export interface RadarMarket {
  market: string
  holders: RadarHolder[]
  /** Holders read from chain at this time. */
  readAt: number
  /** Source could not read every holder (rate limit); list is partial. */
  partial?: boolean
}

export interface RadarPosition {
  market: string
  marketId: string
  name: string
  side: Side
  amount: number
  price: number
  /** Value at the current price, micro-USDC. */
  value: number
  /** Market state when the source knows it (live, expired, resolved). */
  status?: string
}

/** Public Veiled pool events tied to a wallet: deposits and withdrawals are public by design (PRD section 6). */
export interface PublicPoolEvent {
  kind: 'deposit' | 'withdraw'
  wallet: string
  amount: number
  t: number
  signature: string
  /** An event of the in-browser demo pool, not on chain. */
  simulated?: boolean
}

/** GET /v1/radar/wallet/:wallet */
export interface RadarWallet {
  wallet: string
  positions: RadarPosition[]
  /** Outcome tokens held in markets the source does not list (resolved or other collateral). */
  unrecognised: number
  poolEvents: PublicPoolEvent[]
  readAt: number
}

/** GET /v1/health */
export interface Health {
  indexerLagSlots: number
  relayerBalanceSol: number
  lastRelayAt: number | null
  rpc: 'ok' | 'degraded' | 'down'
}

/** GET /v1/tree?from= (item) */
export interface TreeLeaf {
  index: number
  /** 32-byte commitment, hex. */
  commitment: string
  /** Opaque memo, base64 (≤ 96 bytes). Empty for the zero leaf of a pair. */
  memo: string
  /** For leaves the program minted (shares after BUY, USDC after SELL/REDEEM): the amount, public. */
  mintedAmount: number
  /** 0 deposit, 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW */
  action: number
  market: string | null
  side: number
  slot: number
  /** web expects: block time, for history. */
  t?: number
  /** web expects: the two nullifiers spent by the transaction that inserted this pair (for history and cost basis). */
  nullifiers?: string[]
  /** Transaction that inserted the leaf (joins leaves to /v1/nullifiers). */
  signature?: string
}

/** GET /v1/tree/root */
export interface TreeRoot {
  root: string
  nextIndex: number
}

/** GET /v1/screen?address= */
export interface ScreenAttestation {
  address: string
  expiresAt: number
  /** ed25519 signature, base64 */
  signature: string
}

/** POST /v1/relay */
export interface RelayRequest {
  nf1: string
  nf2: string
  args: Record<string, string | number>
  market?: string
}

export interface RelayResult {
  signature: string
}

/** Errors the data layer raises carry a code the UI maps to a plain-language message and a next step. */
export type DataErrorCode =
  | 'rate-limited'
  | 'network'
  | 'not-found'
  | 'screening-refused'
  | 'deposits-paused'
  | 'cap-exceeded'
  | 'market-expired'
  | 'market-delisted'
  | 'slippage'
  | 'stale-root'
  | 'relayer-down'
  | 'relayer-refused'
  | 'market-not-registered'
  | 'insufficient-balance'
  | 'note-fragmented'
  | 'proof-failed'
  | 'wallet-declined'
  | 'wallet-missing-feature'
  | 'unknown'

export class DataError extends Error {
  readonly code: DataErrorCode
  readonly detail?: string
  constructor(code: DataErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'DataError'
    this.code = code
    this.detail = detail
  }
}
