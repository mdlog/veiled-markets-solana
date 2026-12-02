// HTTP contract of services/api (ARCHITECTURE.md §8). Shared by the server (type-only import) and the client.
//
// Encoding rules (all endpoints):
// - u64 amounts are decimal strings (JSON numbers lose precision above 2^53); times are unix seconds (number).
// - 32-byte field elements (commitments, roots, nullifiers, blinds, origins) are 64-char lowercase hex, big-endian,
//   no 0x prefix in responses. Requests accept the same, or `0x`-prefixed hex, or standard base64.
// - Variable byte strings (memos, proof) are lowercase hex in responses; requests accept bare hex (even length), `0x` hex
//   or standard base64 (a string of hex digits only is read as hex).
// - Pubkeys are base58.

export type ClusterName = 'devnet' | 'mainnet' | 'localnet';

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// ---- GET /v1/config ----
export interface ConfigResponse {
  cluster: ClusterName;
  /** Cluster tag bound in attestations and extDataHash: 1 devnet, 2 mainnet, 3 localnet. */
  cluster_code: number;
  program_id: string | null;
  /** True once the Config account exists on chain. */
  deployed: boolean;
  pmamm_program: string;
  usdc_mint: string;
  dao_usdc: string | null;
  screening_signer: string | null;
  pdas: { config: string; tree: string; authority: string; pool_usdc: string; treasury_usdc: string } | null;
  /** On-chain Config values (null until deployed). */
  fees: { min_fee: string | null };
  caps: { max_deposit: string; wallet_cap_24h: string; tvl_cap: string; tvl: string } | null;
  deposits_paused: boolean | null;
  relayer: {
    enabled: boolean;
    paused: boolean;
    fee_payer: string | null;
    /** Token account the proof must bind as fee recipient (§6 fee_recipient_token_account). */
    fee_account: string | null;
    /** Floor the relayer charges on top of the on-chain min_fee (micro-USDC). */
    min_fee: string;
  };
  /** Address lookup tables the relayer uses (global + per-market extensions). */
  alts: string[];
}

// ---- GET /v1/screen?address= ----
export interface ScreenResponse {
  address: string;
  /** Unix seconds; the program rejects the attestation after this. */
  expires_at: number;
  /** Ed25519 signature (hex, 64 bytes) over `message`. */
  signature: string;
  /** Additive fields so a client can build the Ed25519 instruction without re-deriving anything. */
  signer: string;
  cluster: number;
  /** `"veiled-screen-v1" || address(32) || expires_at i64 LE || cluster u8`, hex. */
  message: string;
}

// ---- POST /v1/relay ----
export interface RelayArgs {
  /** 256 bytes: A(negated, 64) || B(128) || C(64), big-endian. */
  proof: string;
  root: string;
  change_commitment: string;
  out_amount: string;
  /** 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW. */
  action: number;
  /** 1 YES, 2 NO; 0 for WITHDRAW. */
  side: number;
  min_output: string;
  fee: string;
  mint_owner_blind: string;
  reveal_origin: number;
  origin_out: string;
  /** Unix seconds (number or decimal string). */
  valid_until: number | string;
  /** base58; the system program id (all ones) unless WITHDRAW. */
  recipient: string;
  new_memo: string;
  change_memo: string;
}

export interface RelayRequest {
  nf1: string;
  nf2: string;
  args: RelayArgs;
  /** pm-AMM market (required for BUY/SELL/REDEEM). */
  market?: string;
}

export interface RelayResponse {
  signature: string;
  status: 'confirmed' | 'sent';
  /** True when this (nf1, nf2) pair was already relayed and the earlier result is returned. */
  idempotent: boolean;
  slot?: number;
}

// ---- POST /v1/markets/:market/register ----
/**
 * Relayer-paid registration of a pm-AMM market with Veiled (ARCHITECTURE §12): no user wallet signs it, so none is
 * linked to the market. Call it before the first private trade on a market whose `registered` flag is false.
 */
export interface RegisterMarketResponse {
  market: string;
  /** The MarketRecord PDA. */
  record: string;
  /** Registration transaction; null when the market was already registered. */
  signature: string | null;
  /** 'sent' = submitted but not confirmed in time; check `registered` on /v1/markets/:market. */
  status: 'confirmed' | 'sent';
  /** True when the market was already registered (or another request registered it concurrently). */
  idempotent: boolean;
  /** Lookup table holding the market's accounts (null if extending it failed; the first relay retries). */
  lookup_table: string | null;
  slot?: number;
}

// ---- GET /v1/quote ----
export type ActionName = 'buy' | 'sell' | 'redeem' | 'withdraw';

export interface QuoteResponse {
  action: ActionName;
  market: string | null;
  side: number | null;
  /** The note amount the proof releases (out_amount), raw units. */
  amount: string;
  /** What the minted note will hold (shares for buy, micro-USDC otherwise), net of every fee. */
  expected_output: string;
  /** Suggested min_output for the proof at `slippage_bps` (pm-AMM swap output; 0 for redeem/withdraw). */
  min_output: string;
  slippage_bps: number;
  /** Fee the relayer requires (micro-USDC), to bind as `fee`. It covers the network costs below plus the margin. */
  relayer_fee: string;
  /** pm-AMM's 2% swap fee on the USDC leg (micro-USDC). Separate from relayer_fee. */
  pmamm_fee: string;
  /**
   * Fee split for the UI (ARCHITECTURE §12). Rent the action locks for good (lamports, paid by the relayer):
   * 2 nullifier PDAs, plus a token account when the relayer has to create one.
   */
  network_rent_lamports: string;
  /** Transaction fees (signatures + priority), lamports, paid by the relayer. */
  network_fee_lamports: string;
  /** Rent + transaction fees priced at `sol_usd` (micro-USDC): the part of relayer_fee that is network cost. */
  network_cost_usdc: string;
  /** relayer_fee − network_cost_usdc: the relayer's margin and fee floors (micro-USDC). */
  relayer_margin_usdc: string;
  /** SOL price the relayer used (0 = it charges only its fee floors, as on devnet). */
  sol_usd: number;
  /** True when relaying creates a token account (creator or recipient USDC account); its rent is included above. */
  creates_token_account: boolean;
  price_before: number | null;
  price_after: number | null;
  avg_price: number | null;
  fee_recipient: string | null;
  /** Latest valid_until the relayer accepts comfortably (now + 10 min). */
  valid_until_suggested: number;
}

// ---- GET /v1/tree, /v1/tree/root ----
export interface TreeLeaf {
  index: number;
  commitment: string;
  /** Encrypted memo (hex), '' for the zero filler leaf. */
  memo: string;
  /** Amount of a note minted by the program (right leaf of BUY/SELL/REDEEM); null otherwise. */
  minted_amount: string | null;
  /** 0 deposit, 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW. */
  action: number;
  market: string | null;
  side: number | null;
  slot: number;
  signature: string;
  finalized: boolean;
}

export interface TreeResponse {
  from: number;
  leaves: TreeLeaf[];
  /** Index after the last leaf returned; pass it as `from` for the next page. */
  next: number;
  /** True when `next` equals the indexed tree size (no more leaves right now). */
  complete: boolean;
}

export interface TreeRootResponse {
  root: string | null;
  next_index: number;
  slot: number | null;
  /** The last roots the program accepts (newest first, up to 128). */
  recent_roots: string[];
}

// ---- GET /v1/nullifiers?from= (additive: spent set for local wallet scanning) ----
export interface NullifiersResponse {
  from: number;
  nullifiers: { seq: number; nullifier: string; slot: number; signature: string }[];
  next: number;
}

// ---- GET /v1/markets, /v1/markets/:market ----
export type MarketStatus = 'live' | 'expired' | 'resolved';

export interface MarketSummary {
  address: string;
  market_id: string;
  name: string;
  authority: string;
  collateral_mint: string;
  yes_mint: string;
  no_mint: string;
  vault: string;
  start_ts: number;
  end_ts: number;
  status: MarketStatus;
  resolved: boolean;
  /** 0 unresolved, 1 YES, 2 NO. */
  winning_side: number;
  price_yes: number;
  price_no: number;
  /** Collateral held by the market vault (raw micro-USDC), null if not fetched. */
  liquidity: string | null;
  /** Curve pool value V = L_eff·φ(Φ⁻¹(P)) in micro-USDC (0 once closed). */
  pool_value: number;
  seconds_left: number;
  group: string | null;
  /** Collateral is the cluster's USDC and the market is live: Veiled can trade it. */
  tradable: boolean;
  /** A Veiled MarketRecord exists. */
  registered: boolean;
  curated: boolean;
  listed: boolean;
}

export interface MarketsResponse {
  cluster: ClusterName;
  updated_at: number | null;
  count: number;
  markets: MarketSummary[];
}

export interface PricePoint {
  ts: number;
  price_yes: number;
  source: 'swap' | 'snapshot';
  signature?: string;
}

export interface SwapRecord {
  signature: string;
  slot: number;
  ts: number | null;
  trader: string;
  direction: string;
  amount_in: string;
  amount_out: string;
  /** YES price implied by the fill (fee-adjusted average price of the trade). */
  price_yes_est: number | null;
}

export interface MarketDetailResponse {
  cluster: ClusterName;
  market: MarketSummary;
  history: PricePoint[];
  swaps: SwapRecord[];
}

// ---- GET /v1/radar/market/:market, /v1/radar/wallet/:wallet ----
export type HolderLabel = 'veiled_pool' | 'market_creator' | 'pm_amm_dao';

export interface RadarHolder {
  owner: string;
  label: HolderLabel | null;
  side: 1 | 2;
  amount: string;
  /** Mark-to-market value at the current price (USDC, float, display only). */
  value_usdc: number;
  /** Share of that side's circulating supply (0..1). */
  share: number;
}

export interface RadarMarketResponse {
  cluster: ClusterName;
  market: string;
  name: string;
  price_yes: number;
  holders: RadarHolder[];
  totals: { yes: string; no: string; holders: number; veiled_pool: { yes: string; no: string } };
  updated_at: number;
}

export interface RadarPosition {
  market: string;
  name: string;
  side: 1 | 2;
  amount: string;
  price: number;
  value_usdc: number;
  status: MarketStatus;
  token_account: string;
}

export interface RadarWalletResponse {
  cluster: ClusterName;
  wallet: string;
  label: HolderLabel | null;
  positions: RadarPosition[];
  total_value_usdc: number;
  updated_at: number;
}

// ---- GET /v1/health ----
export interface HealthResponse {
  status: 'ok' | 'degraded' | 'down';
  version: string;
  cluster: ClusterName;
  uptime_sec: number;
  rpc: { ok: boolean; latency_ms: number | null; slot: number | null; error?: string };
  db: { ok: boolean };
  indexer: {
    enabled: boolean;
    lag_slots: number | null;
    last_slot: number | null;
    finalized_slot: number | null;
    last_event_at: number | null;
    leaves: number;
  };
  relayer: {
    enabled: boolean;
    paused: boolean;
    fee_payer: string | null;
    balance_sol: number | null;
    low_balance: boolean;
    last_relay: { at: number; signature: string | null; status: string } | null;
  };
  markets: { count: number; updated_at: number | null; age_sec: number | null };
  screening: { signer: string | null; provider: 'range' | 'denylist' };
}
