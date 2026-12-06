// The domain types the UI reads, adapted from the services API's wire format.
//
// NEAR-origin: web/src/data/types.ts (the same types on Solana). Amounts are integers in 6-decimal base units
// (micro-USDC, outcome-token base units) unless a field name says otherwise; prices are YES probabilities in [0, 1];
// times are unix seconds. `DataError` and `VenueUnavailableError` live in ./errors.

export type Side = 'yes' | 'no';

export interface CeremonyStatus {
  state: 'single-contributor' | 'in-progress' | 'complete';
  contributors: number;
  beacon?: string;
  transcriptUrl?: string;
}

/** pm-AMM pool state, already converted from I80F48 to numbers (base units). Enough to quote locally. */
export interface PoolState {
  lZero: number;
  reserveYes: number;
  reserveNo: number;
  lastAccrualTs: number;
}

export type MarketStatus = 'live' | 'closing' | 'expired' | 'resolved';

/** One pm-AMM market, as the app shows it. */
export interface Market {
  address: string;
  /** pm-AMM market_id (u64) as a decimal string. Notes reference markets by this id. */
  marketId: string;
  name: string;
  authority: string;
  yesMint: string;
  noMint: string;
  startTs: number;
  endTs: number;
  price: number;
  liquidity: number;
  resolved: boolean;
  /** 0 unresolved, 1 YES, 2 NO */
  winningSide: 0 | 1 | 2;
  curated: boolean;
  registered: boolean;
  listed?: boolean;
  demoListed?: boolean;
  vaultLiquidity?: number;
  maxBuy?: number;
  tradable?: boolean;
  pool?: PoolState;
}

export interface PricePoint {
  t: number;
  price: number;
}

/** A public pm-AMM swap in this market. `trader` is the wallet that signed, or the Veiled pool. */
export interface PublicTrade {
  signature: string;
  t: number;
  side: Side;
  direction: 'buy' | 'sell';
  usdc: number;
  shares: number;
  trader: string;
  signer: string;
  veiled: boolean;
  simulated?: boolean;
}

export interface MarketDetail extends Market {
  history: PricePoint[];
  trades: PublicTrade[];
}

export type QuoteAction = 'buy' | 'sell';

export interface Quote {
  market: string;
  action: QuoteAction;
  side: Side;
  amountIn: number;
  out: number;
  poolFee: number;
  relayerFee: number;
  networkRentLamports: number;
  networkTxLamports?: number;
  networkFee?: number;
  createsTokenAccount?: boolean;
  feeRecipient?: string;
  minOutput?: number;
  local?: boolean;
  maxFee?: number;
  listed?: boolean | null;
  buyCap?: number;
  avgPrice: number;
  priceAfter: number;
  impact: number;
}

export type HolderLabel = 'veiled-pool' | 'creator' | 'dao' | 'amm';

export interface RadarHolder {
  owner: string;
  label?: HolderLabel;
  yes: number;
  no: number;
  lastActive?: number;
  simulated?: boolean;
}

export interface RadarMarket {
  market: string;
  holders: RadarHolder[];
  readAt: number;
  partial?: boolean;
}

export interface RadarPosition {
  market: string;
  marketId: string;
  name: string;
  side: Side;
  amount: number;
  price: number;
  value: number;
  status?: string;
}

/** Public Veiled pool events tied to a wallet: deposits and withdrawals are public by design (PRD §6). */
export interface PublicPoolEvent {
  kind: 'deposit' | 'withdraw';
  wallet: string;
  amount: number;
  t: number;
  signature: string;
  simulated?: boolean;
}

export interface RadarWallet {
  wallet: string;
  positions: RadarPosition[];
  unrecognised: number;
  poolEvents: PublicPoolEvent[];
  readAt: number;
}

export interface Health {
  indexerLagSlots: number;
  relayerBalanceSol: number;
  lastRelayAt: number | null;
  rpc: 'ok' | 'degraded' | 'down';
}

/** One tree leaf from the indexer (trees roll over when full, ARCHITECTURE §12 F-02). */
export interface TreeLeaf {
  tree?: number;
  index: number;
  /** 32-byte commitment, hex. */
  commitment: string;
  /** Opaque memo, base64 (≤ 96 bytes). Empty for the zero leaf of a pair. */
  memo: string;
  /** For leaves the program minted: the amount, public. */
  mintedAmount: number;
  /** 0 deposit, 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW */
  action: number;
  market: string | null;
  side: number;
  slot: number;
  /** Unix seconds (not ms) of the block the leaf's transaction landed in; absent when unknown. */
  t?: number;
  nullifiers?: string[];
  signature?: string;
}

export interface TreeRoot {
  root: string;
  nextIndex: number;
}

export interface ScreenAttestation {
  address: string;
  expiresAt: number;
  /** ed25519 signature, base64 */
  signature: string;
  signer?: string;
  cluster?: number;
  /** The 89-byte signed message, hex. */
  message?: string;
}

/** A timelocked Config change the admin proposed (§12 F-04). */
export interface ScheduledChange {
  eta: number;
  minFee?: number;
  maxFee?: number;
  screeningSigner?: string;
  attestationMaxTtl?: number;
}

/** POST /v1/relay */
export interface RelayRequest {
  nf1: string;
  nf2: string;
  args: Record<string, string | number>;
  market?: string;
}

export interface RelayResult {
  signature: string;
}
