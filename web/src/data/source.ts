import type { DataSourceKind } from '@/config'
import type {
  ApiConfig,
  Health,
  Market,
  MarketDetail,
  Quote,
  QuoteAction,
  RadarMarket,
  RadarWallet,
  RelayRequest,
  RelayResult,
  ScreenAttestation,
  Side,
  TreeLeaf,
  TreeRoot,
} from './types'

export interface QuoteParams {
  market: string
  action: QuoteAction
  side: Side
  /** micro-USDC for buys, share base units for sells */
  amount: number
  slippageBps?: number
  /** The market as the page has it; lets a source price the trade locally when no relayer is running. */
  marketData?: Market
}

/** Public data: everything in the record. Implemented by the mock, the RPC reader and the services API. */
export interface PublicDataSource {
  readonly kind: DataSourceKind
  config(): Promise<ApiConfig>
  markets(): Promise<Market[]>
  market(address: string): Promise<MarketDetail>
  quote(params: QuoteParams): Promise<Quote>
  radarMarket(address: string): Promise<RadarMarket>
  radarWallet(wallet: string): Promise<RadarWallet>
  health(): Promise<Health>
}

/** The pool's own services, used by the private engine: tree, screening, relay (ARCHITECTURE section 8). */
export interface PoolGateway {
  treeLeaves(from: number): Promise<TreeLeaf[]>
  /** Every leaf from `from` on, following the indexer's pages. */
  allLeaves(from?: number): Promise<TreeLeaf[]>
  /** Every spent nullifier (32-byte hex), for local note scanning. */
  spentNullifiers(): Promise<Set<string>>
  treeRoot(): Promise<TreeRoot & { recentRoots: string[] }>
  screen(address: string): Promise<ScreenAttestation>
  relay(req: RelayRequest): Promise<RelayResult>
}
