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
  /** `tree` is the active tree (inserts go there; §12 F-02 rollover). */
  pdas: { config: string; tree: string; authority: string; pool_usdc: string; treasury_usdc: string } | null;
  /** Id of the active tree (0 until the first rollover). */
  active_tree: number;
  /**
   * On-chain Config values (null until deployed). `max_fee` is the program's ceiling (§12 F-01): planTransact needs
   * it, and the relayer never asks more.
   */
  fees: { min_fee: string | null; max_fee: string | null };
  /**
   * `tvl` is the Pool USDC balance (what the TVL cap measures, §12 F-06). `max_buy_bps`: a BUY swaps at most this
   * share of the market vault (§12 F-05). Null fields: not on this program version.
   */
  caps: { max_deposit: string; wallet_cap_24h: string; tvl_cap: string; tvl: string; min_deposit: string | null; max_buy_bps: number | null } | null;
  deposits_paused: boolean | null;
  /** Longest valid_until − now the program accepts (§12 I-07: 3600 s). */
  max_valid_for: number;
  relayer: {
    enabled: boolean;
    paused: boolean;
    fee_payer: string | null;
    /**
     * Token account the proof must bind as fee recipient: Treasury USDC, the `["treasury"]` PDA (§12 F-01). Fees go to
     * the protocol; the admin reimburses the relayer operator from Treasury.
     */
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
  /** `"veiled-screen-v1" || program_id(32) || address(32) || expires_at i64 LE || cluster u8` (89 bytes), hex. */
  message: string;
}

// ---- POST /v1/relay ----
export interface RelayArgs {
  /**
   * 128 bytes (§12 compressed proof): A negated, B, C as compressed points (32 + 64 + 32), big-endian. A program
   * built before the change takes the 256-byte uncompressed form; the relayer checks the length its IDL declares.
   */
  proof: string;
  root: string;
  /** u32: the tree `root` belongs to (both spent notes are in it). Default 0. */
  tree_id?: number;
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
export type ActionName =
  | 'buy' | 'sell' | 'redeem' | 'withdraw'
  | 'mkt_buy' | 'mkt_sell' | 'mkt_redeem' | 'mkt_refund' | 'lp_add' | 'lp_withdraw' | 'mkt_create'
  | 'turbo_bet' | 'turbo_claim' | 'parlay_buy' | 'parlay_claim';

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
  /** valid_until to bind (now + 10 min); the program refuses more than now + max_valid_for. */
  valid_until_suggested: number;
  /** The program's fee ceiling (micro-USDC); relayer_fee never exceeds it. Null before deployment. */
  max_fee: string | null;
  /** Market actions: whether new BUYs are allowed (null for withdraw or an unregistered market). */
  listed: boolean | null;
  /** BUY: the largest swap (out_amount − fee, micro-USDC) the program accepts now; null when uncapped or not a BUY. */
  buy_cap: string | null;
}

// ---- GET /v1/tree, /v1/tree/root ----
export interface TreeLeaf {
  /** Tree id (u32). Leaf indexes restart at 0 in every tree. */
  tree: number;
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
  tree: number;
  from: number;
  leaves: TreeLeaf[];
  /** Index after the last leaf returned; pass it as `from` for the next page. */
  next: number;
  /** True when `next` equals the indexed tree size (no more leaves right now). */
  complete: boolean;
}

export interface TreeRootResponse {
  /** The tree described (default: the active one). */
  tree: number;
  active_tree: number;
  root: string | null;
  next_index: number;
  /** Leaves the tree holds (2^20). */
  capacity: number;
  /** next_index / capacity. */
  fill: number;
  slot: number | null;
  /** The newest roots the program accepts for this tree (newest first, up to 128 of its ring). */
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
  /** New BUYs allowed: curated markets, and external ones the admin listed after vetting (§12 F-05). */
  listed: boolean;
  /** Largest BUY swap (micro-USDC) the program accepts now: max_buy_bps × liquidity / 10_000; null if uncapped. */
  buy_cap: string | null;
}

// ---- POST /v1/admin/alts/global (Bearer ADMIN_TOKEN) ----
/** The relayer's global address lookup table (created and paid by the relayer on first call). */
export interface AdminGlobalAltResponse {
  address: string;
  /** Addresses the table holds. */
  entries: number;
  /** Every table the relayer manages (global first). */
  tables: string[];
}

// ---- POST /v1/admin/markets/:market/list (Bearer ADMIN_TOKEN) ----
/**
 * An unsigned `set_market_listed` transaction for the admin (multisig) to sign and send. The server never holds the
 * admin key.
 */
export interface AdminListMarketResponse {
  market: string;
  record: string;
  listed: boolean;
  /** Config.admin: the fee payer and only signer. */
  admin: string;
  /** Serialized legacy transaction (base64), unsigned. */
  transaction: string;
  recent_blockhash: string;
  last_valid_block_height: number;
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
  /** Active tree fill; `alarm` from 75 % (rollover is allowed in the last 131,072 leaves and done by the relayer). */
  tree: { active: number; next_index: number; capacity: number; fill: number; alarm: boolean } | null;
  screening: { signer: string | null; provider: 'range' | 'denylist' };
}
