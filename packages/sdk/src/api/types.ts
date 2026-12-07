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
  /**
   * The change `propose_config` scheduled (Config.pending_eta and Config.pending, §12 F-04): `apply_config` may apply
   * it from `eta`. Null when nothing is pending or before deployment. Optional: an older server does not send it.
   */
  pending_change?: PendingConfigChange | null;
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
  /** Address lookup tables the relayer uses (global + per-market extensions; the venue table included). */
  alts: string[];
  // Venue fields (NEAR-PORT §2.1): always sent by this server version; optional so a client also reads an older one.
  /** The venue program (private actions 5–11). Null when the venue is disabled on this server. */
  venue_program?: string | null;
  /** Its VenueConfig PDA (`["venue"]`) and USDC vault (`["vault"]`). */
  venue_config?: string | null;
  venue_vault?: string | null;
  /** The lookup table holding the venue entries (venue program, VenueConfig, vault); null until it is prepared. */
  venue_alt?: string | null;
  /** True once VenueConfig exists on chain. */
  venue_deployed?: boolean;
  /** The venue's settings, read from VenueConfig (cached); null before it is initialized or when the venue is off. */
  venue?: VenueSettings | null;
}

/** A timelocked Config change waiting out its delay. Each value is the new one; null = that value does not change. */
export interface PendingConfigChange {
  /** Unix seconds from which the admin may apply it. */
  eta: number;
  /** Micro-USDC. */
  min_fee: string | null;
  max_fee: string | null;
  screening_signer: string | null;
  /** Seconds. */
  attestation_max_ttl: number | null;
}

/** `/v1/config` `venue`: what the app shows about how venue markets trade and resolve. */
export interface VenueSettings {
  /** Trade fees, bps of the USDC traded. */
  fees: { protocol_bps: number; creator_bps: number; lp_bps: number };
  /** Smallest trade and smallest initial liquidity, micro-USDC. */
  min_trade: string;
  min_liquidity: string;
  /**
   * What every new market pays into its own fee pot out of the create amount, micro-USDC (0 = none): a create spends
   * liquidity + creation_fee, and half the pot (`resolver_reward_bps`) later pays the voters who resolve it.
   */
  creation_fee: string;
  /** Largest buy, bps of the market's reserves. */
  max_buy_bps: number;
  /**
   * MKT_CREATE bounds, seconds: close_ts − now in [min_delay_sec, max_delay_sec]; resolution deadline − close_ts in
   * [min_resolution_delay_sec (2 × vote window + dispute window), max_resolution_delay_sec].
   */
  close_time: { min_delay_sec: number; max_delay_sec: number; min_resolution_delay_sec: number; max_resolution_delay_sec: number };
  resolution: {
    /** The flat vote bond, micro-USDC; a vote bonds max(vote_bond, ceil(collateral × bond_floor_bps / 10 000)). */
    vote_bond: string;
    bond_floor_bps: number;
    /** A dispute bonds this × the market's total bonded. */
    dispute_bond_multiplier: number;
    /**
     * Seconds: the vote window (from the first vote) and the dispute window (after the count). `committee_window_sec`
     * is `disputed_timeout`: how long a dispute waits before it goes to the committee, and then the committee's time
     * to decide before the market is cancelled.
     */
    vote_window_sec: number;
    dispute_window_sec: number;
    committee_window_sec: number;
    /** Votes needed for a count. */
    min_voters: number;
    /** Share of the market's protocol fees set aside at resolution for the winning bonds, shared by bond, bps. */
    resolver_reward_bps: number;
    /** Seconds after a resolution in which only winners claim (refunds wait). */
    winner_claim_priority_sec: number;
  };
  /** The resolution committee (the Committee account), members included: a committee page needs no market. Null before one is set. */
  committee: { size: number; quorum: number; members: string[] } | null;
  /** `VenueConfig.paused` and its bits. Exits (redeem, refund, LP withdraw, claims) are never paused. */
  paused: { bits: number; trading: boolean; create: boolean; lp_add: boolean; turbo: boolean; parlay: boolean };
  /** The parlay pool's switch and limits, null before `init_parlay`. */
  parlay: {
    enabled: boolean;
    min_stake: string;
    max_payout: string;
    fee_bps: number;
    default_leg_cap_bps: number;
    max_combined_odds_bps: string;
    min_legs: number;
    max_legs: number;
    /** The house margin per leg: each leg is sold at `odds × (10,000 − leg_margin_bps) / 10,000` (0 = fair odds). */
    leg_margin_bps: number;
    /** The open tickets on one leg market may pay at most this share of its depth together (0 = no aggregate cap). */
    leg_exposure_cap_bps: number;
  } | null;
  /** How many TurboFeed accounts exist (enabled or not). */
  turbo_feeds: number;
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
  /**
   * 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW (pm-AMM); venue: 5 MKT_BUY, 6 MKT_SELL, 7 MKT_REDEEM, 8 MKT_REFUND, 9 LP_ADD,
   * 10 LP_WITHDRAW, 11 MKT_CREATE.
   */
  action: number;
  /** 1 YES, 2 NO; 0 for WITHDRAW. Venue: the outcome 1..n (5–8), 0 (9, 10), the outcome count n = 2..4 (11). */
  side: number;
  /** MKT_CREATE: packCreateTimes(close_ts, resolution_deadline); MKT_REDEEM and MKT_REFUND: 0. */
  min_output: string;
  fee: string;
  mint_owner_blind: string;
  reveal_origin: number;
  origin_out: string;
  /** Unix seconds (number or decimal string). */
  valid_until: number | string;
  /** base58; the system program id (all ones) unless WITHDRAW, or MKT_CREATE (the 32-byte metadata hash). */
  recipient: string;
  new_memo: string;
  change_memo: string;
}

export interface RelayRequest {
  nf1: string;
  nf2: string;
  args: RelayArgs;
  /**
   * pm-AMM market (required for BUY/SELL/REDEEM), or the venue account: the Market PDA (5–10; for 11 the new market's
   * PDA), the TurboRound (12–13), the Ticket PDA (14: `plan.parlay.ticket`; 15: the ticket claimed).
   */
  market?: string;
  /** PARLAY_BUY only: the leg Market PDAs in slip order (`plan.parlay.remaining` without its first entry, the globals). */
  legs?: string[];
  /**
   * EVIDENCE_COMMIT / EVIDENCE_CLAIM only (16–17): the venue market id of the item's pot, a decimal string
   * (`plan.evidence.marketId`). The relayer cannot derive it from the item address; `market` is the EvidenceItem PDA.
   */
  evidence_market_id?: string;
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
  | 'turbo_bet' | 'turbo_claim' | 'parlay_buy' | 'parlay_claim'
  | 'evidence_commit' | 'evidence_claim';

/**
 * evidence_commit / evidence_claim quotes: the pot and item the quote was priced on (micro-USDC, Unix seconds).
 * evidence_commit quotes `market` = the EvidencePot with `amount` = the stake; its `amount` is the out_amount to prove
 * (stake + relayer_fee) and `expected_output` the stake. evidence_claim quotes `market` = the EvidenceItem with
 * `amount` = its stake; `expected_output` is the payout less the relayer fee.
 */
export interface EvidenceQuoteInfo {
  /** The pot's venue market id (decimal): the relay body's `evidence_market_id`. */
  market_id: string;
  /** The EvidencePot address. */
  pot: string;
  /** evidence_claim: the EvidenceItem quoted; evidence_commit: null (the item is the PDA of the market id and nf1). */
  item: string | null;
  /** The pot's stake: a commit pays exactly this; a claim spends a note of it. */
  stake: string;
  /** Commits are taken while now < cutoff. */
  cutoff: number;
  /** evidence_commit: the relayer creates the item account (its rent is in the fee). */
  creates_item_account: boolean;
  /** evidence_claim: what the venue pays before the relayer fee, and the winner it is paid on (0 = cancelled). */
  payout: string | null;
  winner: number | null;
  /**
   * evidence_claim before the market is final: true, this is the item's advance (design §3.5; `amount` = the advance,
   * paid now); the claim pays the rest once it is final. Absent from relayers older than the advance.
   */
  advance?: boolean;
  /** evidence_claim: the advance the item already took ("0" when none); its note holds the stake less it. */
  prepaid?: string | null;
}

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
  /** pm-AMM's 2% swap fee on the USDC leg (micro-USDC). Separate from relayer_fee. '0' for venue actions. */
  pmamm_fee: string;
  /**
   * Venue actions (mkt_*, lp_*): the venue's own fees in this quote (protocol + creator on a buy; + LP on a sell),
   * micro-USDC, already out of expected_output. Absent for actions 1–4.
   */
  venue_fee?: string;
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
  /** SOL/USD the relayer priced the lamports at: Pyth's (RELAYER_SOL_USD=pyth) or a fixed price; 0 = floors only. */
  sol_usd: number;
  /** True when relaying creates a token account (creator or recipient USDC account); its rent is included above. */
  creates_token_account: boolean;
  /** mkt_create: the relayer pays the new Market account's rent (included in network_rent_lamports and the fee). */
  creates_market_account?: boolean;
  /** parlay_buy: the relayer pays the new Ticket account's rent (included in network_rent_lamports and the fee). */
  creates_ticket_account?: boolean;
  /** evidence_commit / evidence_claim: the pot and item quoted. */
  evidence?: EvidenceQuoteInfo;
  /** Venue actions: the compute-unit limit the relayer requests (it sizes the priority fee in relayer_fee). */
  cu_limit?: number;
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

/** One action's row in GET /v1/relayer/fees (micro-USDC as decimal strings). */
export interface RelayerActionFee {
  /** The fee a quote would charge now, capped at max_fee: an amount must exceed it (out_amount > fee). */
  fee: string;
  /** Rent + transaction fees priced at `sol_usd`, before the margin. */
  network_cost_usdc: string;
  /** Rent the action locks for good: 2 nullifier PDAs, plus the Market, Ticket or evidence item it creates. */
  rent_lamports: string;
  tx_fee_lamports: string;
  /** `create_fee_above_max` when the account the action creates costs more than max_fee: the relayer refuses it. */
  refused: string | null;
}

/**
 * GET /v1/relayer/fees: what each private action costs now, without a market or an amount, for forms that must stop
 * an amount the fee would swallow. Assumes no token account is created (a quote adds that rent when one is).
 */
export interface RelayerFeesResponse {
  sol_usd: number;
  /** `pyth` (the on-chain account), `hermes`, `fixed` (a numeric RELAYER_SOL_USD), `last` or `fallback`. */
  sol_usd_source: 'fixed' | 'hermes' | 'pyth' | 'last' | 'fallback';
  /** Pyth's publish time of the price (unix seconds); null for a fixed price or the fallback. */
  sol_usd_publish_time: number | null;
  margin_bps: number;
  /** The floor every fee respects (the larger of the operator's and the on-chain min_fee). */
  min_fee: string;
  /** The program's fee ceiling; null before deployment. */
  max_fee: string | null;
  /** By action name (buy, sell, redeem, withdraw, and the venue actions when the venue is on). */
  actions: Record<string, RelayerActionFee>;
}

// ---- venue (NEAR-PORT §2.2, I-4): /v1/venue/* ----

export type VenueStatus = 'active' | 'closed' | 'resolved' | 'cancelled' | 'pending_resolution' | 'pending_finalization' | 'disputed';

/**
 * Where a venue market is now: its stored status moved with the clock as the program's state machine would move it
 * on the next call (`advance`). trading: open for trades. closed: trading over, awaiting the first vote. voting: a
 * vote window (or one reopened short of the quorum). dispute_window: the vote is counted and may be disputed.
 * disputed: a dispute (or a tied vote) not yet with the committee. committee: with the committee. resolved,
 * cancelled: final.
 */
export type VenuePhase = 'trading' | 'closed' | 'voting' | 'dispute_window' | 'disputed' | 'committee' | 'resolved' | 'cancelled';

/**
 * A venue market's metadata (POST /v1/venue/metadata). The market id is the low 63 bits of sha256 of its canonical
 * JSON (SDK `metadataBytes`: keys sorted, no whitespace, UTF-8), so a client computes the same hash with
 * `metadataHash(doc)` before posting. Strings are trimmed and carry no control characters (`\n` allowed in
 * `description`); unknown keys are refused.
 */
export interface VenueMetadata {
  /** 1..300 characters. */
  question: string;
  /** 2..4 distinct labels (1..64 characters each), one per outcome, in outcome order (outcome 1 first). */
  outcomeLabels: string[];
  /** 0..2000 characters. */
  description: string;
  /** 1 Politics, 2 Sports, 3 Crypto, 4 Culture, 5 AI & Tech, 6 Macro, 7 Science, 8 Climate. */
  category: number;
  /** How the market resolves (1..500 characters): a URL or a written source. */
  resolutionSource: string;
  /** https:// or ipfs:// (≤ 512). Clients should not fetch it on a viewer's behalf (R-13: keyword thumbnails only). */
  imageUrl?: string;
  /**
   * The earliest moment the result can be final under the rules and shown by the source, as ISO 8601 UTC to the second
   * ("2026-12-07T12:00:00Z", SDK `decidesAtSeconds`): never before the market's close, and at least 3 hours before its
   * resolution deadline. The hosted AI resolver and the team voters cast no vote before it. Part of the hashed
   * document, so the market's `metadata_hash` binds it. Absent on markets created before 7 Dec 2026.
   */
  decidesAt?: string;
}

export interface VenueMetadataPostResponse {
  /** sha256 of the canonical bytes, 64 hex: MKT_CREATE's `recipient`. */
  hash: string;
  /** assetIdFromHash(hash), decimal. */
  market_id: string;
  /** The Market PDA MKT_CREATE creates (its `market`). */
  market_pda: string;
  /** False when this metadata was already stored (an idempotent re-POST). */
  created: boolean;
  /** Size of the canonical bytes. */
  bytes: number;
}

export interface VenueMetadataResponse {
  hash: string;
  market_id: string;
  market_pda: string;
  metadata: VenueMetadata;
  /** Unix ms when it was first posted. */
  created_at: number;
}

export interface VenueMarketSummary {
  /** The Market PDA. */
  market: string;
  market_id: string;
  /** Outcomes, 2..4. */
  n: number;
  status: VenueStatus;
  /** 1..n once resolved, else null. */
  winner: number | null;
  /** False when no metadata was posted for its hash: only on-chain data is shown ("unlisted"). */
  listed: boolean;
  metadata_hash: string;
  metadata: VenueMetadata | null;
  /** Price of each outcome (0..1), from the program's `prices_bps` (SDK math twin). */
  prices: number[];
  /** FPMM reserves per outcome (n entries), raw units. */
  reserves: string[];
  /** LP units outstanding. */
  total_lp: string;
  /** USDC the market holds for traders, LPs and refunds (`market_credits`), micro-USDC. */
  collateral: string;
  close_ts: number;
  resolution_deadline: number;
  created_at: number;
  /** Null until resolved. */
  resolved_at: number | null;
  /** On-chain trade counter. */
  trades: string;
  /** USDC volume of the indexed trades (buys in, sells released), micro-USDC. */
  volume: string;
  /** The resolution state (votes, dispute, committee). Sent by this server version; absent from an older one. */
  resolution?: VenueResolution;
  /** Where the market is now (the stored status moved with the clock). Sent by this server version. */
  phase?: VenuePhase;
  /** Whether its text passed the market standards check (docs/solana/MARKET-STANDARDS.md). Sent by this server version. */
  standards?: VenueMarketStandards;
}

/**
 * The market standards check of a venue market's text. `passed`: the resolver found no standard broken when the text
 * was posted (or when the operator's backfill checked it). `unchecked`: never checked (posted before the check was on,
 * or no text posted). The API never stores a new text that breaks a standard.
 */
export interface VenueMarketStandards {
  status: 'passed' | 'unchecked';
  /** Unix seconds of the check; null when unchecked. */
  checked_at: number | null;
}

/**
 * A venue market's resolution state, from the live Market account (and the index for what the account does not keep:
 * the cancel reason). The program moves a market with the clock only when someone touches it, so `status` is the
 * stored one; `trading_ended` and the deadlines tell what the clock already allows.
 */
export interface VenueResolution {
  status: VenueStatus;
  /** Trading is over: the status left ACTIVE, or close_ts passed. */
  trading_ended: boolean;
  /** Trading was closed before close_ts (admin or trading closer). */
  closed_early: boolean;
  /** The trading closer may still close this market early. */
  early_close_allowed: boolean;
  close_ts: number;
  resolution_deadline: number;
  /** Set by the first vote; null before. */
  voting_deadline: number | null;
  dispute_deadline: number | null;
  /** Bonded micro-USDC per outcome (n entries): the vote tally. */
  tallies: string[];
  total_voters: number;
  total_bonded: string;
  /** The counted vote's outcome once the vote was counted (null before, or on a tie). */
  voted_outcome: number | null;
  /** The vote was counted with a tie at the top: it went to the committee (R-5). */
  tie: boolean;
  dispute: { disputer: string; proposed_outcome: number; bond: string; disputed_at: number } | null;
  /** With the committee since `escalated_at`; it must decide by `committee_deadline` or the market is cancelled. */
  escalated_at: number | null;
  committee_deadline: number | null;
  /** The committee's decided outcome (null until its quorum agrees). */
  committee_outcome: number | null;
  resolved_by: 'admin' | 'votes' | 'committee' | 'dispute' | null;
  /** From the indexed Cancelled event (null when not cancelled or not indexed). */
  cancel_reason: 'admin' | 'resolution_deadline' | 'committee_timeout' | null;
  /**
   * The account's bond bookkeeping, micro-USDC. `bond_pool`: the bonds the vault holds for this market (votes and the
   * dispute, less what claims paid; after a resolution also the losing bonds until the winners claim their share).
   */
  bond_pool: string;
  /**
   * The resolver reward still owed, set aside from the protocol fees at resolution: 0 before. Every winning bond's claim
   * takes `floor(resolver_reward × bond / (winning stake − win_claimed))` of it (the last claim takes the rest), so it
   * reaches 0 when the whole winning stake has claimed; each claim's event carries what it paid.
   */
  resolver_reward: string;
  /** Winning stake already claimed; when it reaches the whole winning stake, the dust in `bond_pool` goes to the fees. */
  win_claimed: string;
  /** The disputer claimed the dispute bond (a dispute that lost is never claimed). */
  dispute_claimed: boolean;
}

export interface VenueMarketsResponse {
  updated_at: number;
  /** Markets matching the filters (before paging). */
  count: number;
  offset: number;
  limit: number;
  markets: VenueMarketSummary[];
}

/**
 * A crowd-seeded launch (docs/solana/LAUNCH-DESIGN.md): `funding` until its funding deadline, then `expired` unless it
 * graduated into its market first or the admin cancelled it.
 */
export type VenueLaunchStatus = 'funding' | 'graduated' | 'expired' | 'cancelled';

/** Why `graduate_launch` would refuse now, in the program's order (`market_exists`: an MKT_CREATE of the same text). */
export type VenueLaunchBlock = 'not_funding' | 'funding_closed' | 'paused' | 'below_threshold' | 'side_below_min' | 'market_exists';

/** One launch, from the live Launch account and its posted metadata. Pledges are aggregates: no single pledge is shown. */
export interface VenueLaunch {
  /** The Launch PDA `["launch", market_id]`. */
  address: string;
  /** The id its market gets (the metadata hash's), decimal. */
  market_id: string;
  /** The Market PDA its graduation creates (an account only once graduated). */
  market: string;
  status: VenueLaunchStatus;
  /** Metadata stored (and, where the market standards are enforced, passed), and the market not hidden. */
  listed: boolean;
  metadata_hash: string;
  /** The question: a Yes/No market (`outcomeLabels`, if any, are the stored text's). Null when never posted. */
  metadata: VenueMetadata | null;
  standards: VenueMarketStandards;
  /** Gross micro-USDC pledged on Yes, on No, and both. */
  pledged_yes: string;
  pledged_no: string;
  pledged: string;
  /** Gross micro-USDC the pledges must reach to graduate. */
  threshold: string;
  /** pledged / threshold in basis points, capped at 10,000. */
  progress_bps: number;
  /** The implied opening Yes odds, `pledged_yes · 10⁴ / pledged`; null before any pledge. */
  open_yes_bps: number | null;
  /** Pledges so far (withdrawals do not lower it). */
  pledge_count: number;
  close_ts: number;
  resolution_deadline: number;
  /** Pledges and graduation stop here. */
  funding_deadline: number;
  created_at: number;
  /** Null until graduated. */
  graduated_at: number | null;
  /** 5 % of each side, booked at graduation (micro-USDC); 0 before. */
  launch_fee: string;
  /** Who paid `propose_launch` (the API's relayer when proposed through it). */
  proposer: string;
  /** Anyone may call `graduate_launch` now. */
  can_graduate: boolean;
  /** Why not (null when it can). */
  graduate_reason: VenueLaunchBlock | null;
  /** below_threshold: micro-USDC still to pledge on either side; side_below_min: on `graduate_side`. Else null. */
  graduate_needed: string | null;
  graduate_side: 1 | 2 | null;
  /** Once graduated: the market's path on this API (`/v1/venue/markets/<market>`); null before. */
  market_url: string | null;
}

export interface VenueLaunchesResponse {
  updated_at: number;
  /** Launches matching the filter (before paging). */
  count: number;
  offset: number;
  limit: number;
  launches: VenueLaunch[];
}

// ---- POST /v1/venue/launches ----
/**
 * A crowd-seeded launch of a stored Yes/No text (LAUNCH-DESIGN §1 step 1), proposed by the API's relayer: it signs and
 * pays `propose_launch` (the Launch's rent), so the proposer's wallet never appears. The text is posted to
 * `POST /v1/venue/metadata` first (and passes the market standards where they are enforced). Times are Unix seconds.
 */
export interface VenueLaunchProposeRequest {
  /** The stored metadata's hash (64 hex): `POST /v1/venue/metadata`'s `hash`. */
  metadata_hash: string;
  /** When trading closes: at least 1 hour after `funding_deadline`, at most 366 days from now. */
  close_ts: number;
  /** Two vote windows plus a dispute window to 90 days after `close_ts`. */
  resolution_deadline: number;
  /** Pledges and graduation stop here: 1 hour (plus the API's land margin, 120 s) to 14 days from now. */
  funding_deadline: number;
  /** Gross micro-USDC the pledges must reach, decimal: at least 100 USDC and 20 × the venue's creation fee. */
  threshold: string;
}

export interface VenueLaunchProposeResponse {
  /** The `propose_launch` transaction, signed and paid by the relayer. */
  signature: string;
  /** The transaction on the Solana explorer, for this cluster. */
  explorer: string;
  /** The id its market gets (the metadata hash's), decimal: `/launch/<market_id>` in the app. */
  market_id: string;
  /** The Launch PDA `["launch", market_id]`. */
  launch: string;
  /** The Market PDA its graduation creates. */
  market: string;
  /** 'sent' = submitted but not confirmed in time; `GET /v1/venue/launches/:id` shows it once it lands. */
  status: 'confirmed' | 'sent';
  slot?: number;
}

export interface VenueTrade {
  signature: string;
  outcome: number;
  direction: 'buy' | 'sell';
  /** Buy: USDC in; sell: USDC released before fees. */
  usdc: string;
  shares: string;
  fees: { protocol: string; creator: string; lp: string };
  reserves_after: string[];
  slot: number;
  block_time: number | null;
}

export interface VenueMarketDetailResponse extends VenueMarketSummary {
  outcome_collateral: string[];
  outcome_shares: string[];
  trader_collateral: string;
  /** Fee pots accrued on the market, micro-USDC. */
  fees: { protocol: string; creator: string; lp: string };
  /**
   * The founder LP tranche: `founder_lp` = the creator's LP units still out (MKT_CREATE's kind-3 notes, sub 1), the only
   * units the creator fee pays; `creator_paid` = the creator fee already paid to their withdrawals. `founder_lp` is "0"
   * on a market created before the tranche (its creator fee goes to every LP unit). Sent by this server version.
   */
  founder_lp?: string;
  creator_paid?: string;
  refunds_owed: string;
  voting_deadline: number | null;
  dispute_deadline: number | null;
  /** Status ACTIVE and before close_ts: buy, sell and LP add are open (the relayer's rule). */
  trading_open: boolean;
  /** Largest buy (USDC into the venue) the market takes now (`max_buy_bps` of its reserves); null when not trading. */
  max_buy: string | null;
  /** The venue parameters that price and bound this market (null before the venue is initialized). */
  venue: {
    protocol_fee_bps: number;
    creator_fee_bps: number;
    lp_fee_bps: number;
    min_trade: string;
    min_liquidity: string;
    max_buy_bps: number;
    paused: { trading: boolean; create: boolean; lp_add: boolean; turbo?: boolean };
    winner_claim_priority: number;
  } | null;
  recent_trades: VenueTrade[];
}

// ---- GET /v1/venue/markets/:id/votes ----
export interface VenueVote {
  voter: string;
  outcome: number;
  /** Micro-USDC bonded. */
  bond: string;
  /** The first bond on this outcome (a record only: every winning bond shares the resolver reward by bond). */
  first: boolean;
  /** A link to the voter's reasoning (≤ 300 bytes). */
  evidence: string;
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueMarketChange {
  /** TradingClosed, EarlyCloseSet, VotesCounted, Escalated, CommitteeDecided, Resolved or Cancelled. */
  event: string;
  /** The winner, counted or decided outcome, when the event sets one. */
  outcome: number | null;
  /** Resolved: 1 admin, 2 votes, 3 committee, 4 dispute. Cancelled: 1 admin, 2 deadline, 3 committee timeout. Escalated: 1 manual, 2 dispute timeout, 3 tie. EarlyCloseSet: 1 allowed. */
  code: number | null;
  actor: string | null;
  at_ts: number | null;
  deadline: number | null;
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueVotesResponse {
  market: string;
  market_id: string;
  n: number;
  resolution: VenueResolution;
  /** The bond a vote costs now: max(vote_bond, ceil(collateral × bond_floor_bps / 10 000)), micro-USDC. */
  required_vote_bond: string | null;
  /** The bond a dispute costs now: dispute_bond_multiplier × total_bonded, micro-USDC. */
  required_dispute_bond: string | null;
  /** Where the market is now (`phase` of the market list). */
  phase?: VenuePhase;
  /** A vote is accepted now (phase closed or voting, before the resolution deadline, fewer than 255 voters). */
  vote_open: boolean;
  dispute_open: boolean;
  min_voters: number | null;
  /** The indexed bonded votes, in chain order. */
  votes: VenueVote[];
  dispute: { disputer: string; original_outcome: number; proposed_outcome: number; bond: string; disputed_at: number; signature: string } | null;
  committee: {
    /** The current committee (the Committee account, else the last indexed CommitteeSet), null before one is set. */
    members: string[] | null;
    quorum: number | null;
    votes: { member: string; outcome: number; signature: string; slot: number; block_time: number | null }[];
    outcome: number | null;
    deadline: number | null;
  };
  /** Bonds claimed after the resolution (kind 1 vote, 2 dispute). */
  bond_claims: { claimant: string; kind: number; outcome: number; bond: string; paid: string; signature: string; slot: number }[];
  /** The market's state changes in chain order. */
  timeline: VenueMarketChange[];
}

// ---- GET /v1/venue/markets/:id/trades ----
/**
 * One trade or LP change on a venue market. The actions are relayed, so a row names no wallet; the signature's fee
 * payer is the relayer.
 */
export interface VenueActivity {
  kind: 'buy' | 'sell' | 'lp_add' | 'lp_withdraw';
  /** The outcome traded; null for LP. */
  outcome: number | null;
  /** Buy: USDC in; sell: USDC released before fees; LP: USDC added or withdrawn. Micro-USDC. */
  usdc: string;
  /** Shares bought or sold; null for LP. */
  shares: string | null;
  /** LP units minted or burned, and the market's LP total after; null for trades. */
  lp: string | null;
  total_lp: string | null;
  /** Trade fees; null for LP. */
  fees: { protocol: string; creator: string; lp: string } | null;
  /** Reserves per outcome after the row. */
  reserves_after: string[];
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueTradesResponse {
  market: string;
  /** Newest first. */
  trades: VenueActivity[];
  /** Pass as `before` for the next (older) page; null on the last page. */
  next: string | null;
}

// ---- GET /v1/venue/activity (additive: the newest trades across every venue market) ----

/** A buy or a sell on a venue market. Relayed: it names no wallet. */
export interface VenueRecentTrade {
  /** The market PDA, and its decimal id (null if the market row is not indexed yet). */
  market: string;
  market_id: string | null;
  kind: 'buy' | 'sell';
  /** The outcome traded, 1..n. */
  outcome: number;
  /** Buy: USDC in; sell: USDC released before fees. Micro-USDC. */
  usdc: string;
  shares: string;
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueActivityResponse {
  /** Newest first. */
  trades: VenueRecentTrade[];
}

// ---- GET /v1/venue/votes?voter= ----
/**
 * What a bond can do now, on the market moved with the clock: locked (not final yet), claimable (a claim pays it back,
 * with its share when it won), claimed, slashed (it backed the losing side; a vote's claim then only returns the
 * Vote account's rent). Null for committee votes (no bond).
 */
export type VenueBondState = 'locked' | 'claimable' | 'claimed' | 'slashed' | 'unknown';

export interface VenueVoterMarket {
  market: string;
  market_id: string | null;
  phase: VenuePhase | null;
  winner: number | null;
}

export interface VenueVoterVote extends VenueVoterMarket {
  outcome: number;
  bond: string;
  first: boolean;
  evidence: string;
  /** The bond's state now; `paid` once claimed (from the indexed BondClaimed). */
  claim: { state: VenueBondState; paid: string | null; signature: string | null };
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueVoterDispute extends VenueVoterMarket {
  original_outcome: number;
  proposed_outcome: number;
  bond: string;
  disputed_at: number;
  claim: { state: VenueBondState; paid: string | null; signature: string | null };
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueVoterCommitteeVote extends VenueVoterMarket {
  outcome: number;
  signature: string;
  slot: number;
  block_time: number | null;
}

export interface VenueVoterResponse {
  voter: string;
  /** Newest first, at most `limit` of each. */
  votes: VenueVoterVote[];
  disputes: VenueVoterDispute[];
  committee_votes: VenueVoterCommitteeVote[];
  read_at: number;
}

// ---- GET /v1/venue/markets/:id/history ----
export interface VenuePricePoint {
  /** Block time (unix s); null when the cluster had none. */
  ts: number | null;
  slot: number;
  /** Price of each outcome (0..1) after the event. */
  prices: number[];
  source: 'create' | 'trade' | 'liquidity';
}

export interface VenueHistoryResponse {
  market: string;
  n: number;
  /** Oldest first: the newest `limit` points. */
  points: VenuePricePoint[];
}

// ---- turbo rounds: GET /v1/venue/rounds, /v1/venue/rounds/:id, /v1/venue/turbo/feeds ----
export type TurboRoundStatus = 'active' | 'resolved' | 'cancelled';

/** A Pyth price: `price × 10^expo` (`value` is that product as an exact decimal string). */
export interface TurboPrice {
  price: string;
  conf: string;
  expo: number;
  value: string;
  publish_time: number;
}

/**
 * One turbo round, aggregated per side only: bets carry no identity, and nothing here links one bet or claim to
 * another (no signatures, no amounts per bet or claim).
 */
export interface TurboRound {
  /** The TurboRound PDA (TURBO_BET / TURBO_CLAIM's `market`). */
  round: string;
  /** 64 hex: sha256(symbol ‖ open_ts i64 LE). */
  round_id: string;
  /** The kind-4 note asset id (low 63 bits of round_id), decimal. */
  asset_id: string;
  symbol: string;
  price_account: string;
  /** Pyth: the Pyth feed id; Chainlink: the price account's own 32 bytes (64 hex). */
  feed_id: string;
  /**
   * The oracle the round opened and settles on (copied from its feed at open): 'chainlink' iff `feed_id` is the 32
   * bytes of `price_account`, else 'pyth'. Absent from an API older than Chainlink support: read it as 'pyth'.
   */
  oracle?: TurboOracle;
  status: TurboRoundStatus;
  /** Once settled: 'up' only on a strictly higher close; a tie is 'down'. */
  winner: 'up' | 'down' | null;
  open_ts: number;
  close_ts: number;
  /** Bets are refused from this second on (a fifth of the round before close_ts). */
  betting_deadline: number;
  /** The round can be settled from close_ts until close_ts + close_window, then only cancelled. */
  close_window: number;
  betting_open: boolean;
  open_price: TurboPrice;
  close_price: TurboPrice | null;
  /** Net stakes per side, micro-USDC. */
  pools: { up: string; down: string };
  /** Number of bets per side. */
  bets: { up: number; down: number };
  /** The round's 0.5 % bet fees (live account, or the final pot once closed); null when unknown. */
  fee_pot: string | null;
  /** Payout per unit of winning stake (payout_pool / winning_stake); null before settlement or on a cancel. */
  payout_ratio: number | null;
  /** Stake claimed per side and USDC paid out (live account only; null once the round account is closed). */
  claimed: { up: string; down: string } | null;
  paid_out: string | null;
  /** The round account was closed (what it held went to Treasury after the claim timeout). */
  closed: boolean;
  /** Read from the chain now (else from the index only). */
  live: boolean;
}

export interface TurboRoundsResponse {
  updated_at: number;
  count: number;
  offset: number;
  limit: number;
  rounds: TurboRound[];
}

/**
 * A turbo feed's oracle, chosen on chain by the owner of its price account: Pyth (a `PriceUpdateV2` of the receiver
 * rec5EKMG…) or Chainlink Data Feeds (a `Transmissions` account of the store HEvSKofv…, which devnet updates about
 * every 3 s). A Chainlink feed's `feed_id` is its price account's own 32 bytes.
 */
export type TurboOracle = 'pyth' | 'chainlink';

/** Why a turbo feed has no `price`: no account, an owner that is neither oracle, or bytes of another layout. */
export type TurboPriceError = 'missing' | 'unknown_oracle' | 'unparsable';

export interface TurboFeed {
  /** The TurboFeed PDA (`["feed", symbol]`). */
  feed: string;
  symbol: string;
  price_account: string;
  /** Pyth: the Pyth feed id; Chainlink: the price account's own 32 bytes (64 hex). */
  feed_id: string;
  /** 'chainlink' iff `feed_id` is the 32 bytes of `price_account`. Absent from an older API: read it as 'pyth'. */
  oracle?: TurboOracle;
  /** Seconds a round runs. */
  duration: number;
  close_window: number;
  enabled: boolean;
  /**
   * The latest price in the feed's on-chain account, what rounds open and settle on (Pyth: cached up to 5 s;
   * Chainlink: up to 1 s); null with `price_error` when unreadable. Chainlink: `conf` is "0", `expo` is −decimals and
   * `verification` is null (Pyth: 'full' or 'partial'; the venue only opens and settles on 'full').
   */
  price: (TurboPrice & { age_sec: number; verification: 'full' | 'partial' | null }) | null;
  price_error: TurboPriceError | null;
  /**
   * Pyth feeds only: the same feed's live price from Pyth Hermes (about once a second), for display: rounds open and
   * settle on `price`, the on-chain account, which devnet updates about every 30–60 s. Null or absent when the server
   * has no Hermes access (no API key), the stream is stale, or the feed is a Chainlink one (its `price` is already
   * about 3 s fresh).
   */
  live?: (TurboPrice & { age_sec: number; source: 'pyth_hermes' }) | null;
}

export interface TurboFeedsResponse {
  updated_at: number;
  feeds: TurboFeed[];
}

// ---- GET /v1/pool/activity ----
/** The pool's deposits in one window: how many, and from how many distinct wallets. */
export interface PoolActivityWindow {
  /** The window's length in seconds; it ends at `as_of`. */
  window_s: number;
  deposits: number;
  depositors: number;
}

/**
 * How busy the pool's public side is. A deposit hides only among other deposits, so the app shows this before one:
 * few wallets depositing, or an amount nobody else uses, make a private action easy to trace back to its deposit.
 * All of it is public chain data (the `Deposited` events); the request names no wallet.
 */
export interface PoolActivityResponse {
  /** Unix seconds of the read (answers are cached 30 s). */
  as_of: number;
  /** The last 24 hours, with the block time (unix seconds) of each deposit, newest first (at most 500). */
  day: PoolActivityWindow & { times: number[] };
  /** The last 30 days (the newest 5,000 deposits), by amount in micro-USDC, the most used first (at most 100). */
  month: PoolActivityWindow & { amounts: { amount: string; deposits: number; depositors: number }[] };
}

// ---- GET /v1/wallet/:address/balances ----
export interface WalletBalancesResponse {
  address: string;
  /** Lamports. */
  sol: string;
  /** The cluster's USDC (mUSDC on devnet), raw units (6 decimals), over all the wallet's token accounts of the mint. */
  usdc: string;
  usdc_mint: string;
  /** False when the wallet has no token account for the mint yet. */
  usdc_account: boolean;
  /** When the server read it (answers are cached 10 s). */
  read_at: number;
}

// ---- parlays (actions 14–15): GET /v1/venue/parlay, /legs, /quote, /tickets/:address ----

export type ParlayStatus = 'active' | 'won' | 'lost' | 'cancelled';
export type ParlayLegState = 'pending' | 'won' | 'lost' | 'cancelled';

/** GET /v1/venue/parlay: the house pool (ParlayGlobals), read from chain (cached a few seconds). Amounts in micro-USDC. */
export interface ParlayPoolResponse {
  /** The ParlayGlobals PDA (`["parlay"]` of the venue). */
  address: string;
  /** Buys are accepted while true (claims never stop). */
  enabled: boolean;
  /** VenueConfig's PAUSE_PARLAY bit: buys are paused by the guardian. */
  paused: boolean;
  /** USDC backing the open tickets (funding, plus stakes, less payouts). */
  pool: string;
  /** What the open tickets could still cost the pool. */
  exposure: string;
  /** Win fees held for the Treasury (not pool capital). */
  fees: string;
  /** `ceil(exposure × 1.1)`: what the pool must keep. */
  reserved: string;
  /** `pool − reserved` (0 when below): the headroom new tickets share. */
  headroom: string;
  min_stake: string;
  max_payout: string;
  /** Win fee on a won ticket's payout (fixed per ticket at buy). */
  fee_bps: number;
  /** A leg's payout cap in bps of its depth, for markets without their own. */
  default_leg_cap_bps: number;
  max_combined_odds_bps: string;
  min_legs: number;
  max_legs: number;
  /** The house margin per leg, bps of its fair odds (0 = fair odds). */
  leg_margin_bps: number;
  /** The aggregate cap per leg market: what all its open tickets may pay together, bps of its depth (0 = none). */
  leg_exposure_cap_bps: number;
  /** Tickets bought, and those not settled yet. */
  tickets: string;
  active_tickets: string;
  /** The slot the account was read at. */
  slot: number;
  read_at: number;
}

export interface ParlayLegOutcome {
  outcome: number;
  /** The odds a ticket gets, in bps of the stake: the K-1 fair odds less the house margin (25,000 = 2.5×). */
  odds_bps: string;
  /** The fair odds on the K-1 pricing reserves, before the margin. */
  fair_odds_bps: string;
  /** A buy may back it: fair odds above 1× and at most 100×, and still above 1× after the margin. */
  eligible: boolean;
}

/** One approved, ACTIVE and open market a slip may use. */
export interface ParlayLeg {
  market_id: string;
  market: string;
  n: number;
  close_ts: number;
  /** The cap that applies: the market's own, or the pool default (`own_cap` false). */
  cap_bps: number;
  own_cap: boolean;
  /** `n × min(reserves)` of the pricing reserves. */
  depth: string;
  /** The largest payout one ticket with this leg may have: `depth × cap_bps / 10,000`. */
  max_payout: string;
  /** What the open tickets with this leg pay together (`Market.parlay_exposure`). */
  exposure: string;
  /** What one more ticket with this leg may pay under the aggregate cap; null when the pool has none. */
  exposure_room: string | null;
  outcomes: ParlayLegOutcome[];
  /** The reserves legs are priced on at `slot` (K-1: the slot's first-trade snapshot when the market traded in it). */
  reserves: string[];
  metadata: VenueMetadata | null;
}

export interface ParlayLegsResponse {
  updated_at: number;
  /** The slot the markets were read at (odds are K-1 for this slot). */
  slot: number;
  count: number;
  offset: number;
  limit: number;
  legs: ParlayLeg[];
}

export interface ParlayQuoteLeg {
  market_id: string;
  /** The Market PDA of the id. */
  market: string;
  outcome: number;
  /** Null when the slip does not price (see `refusal`). */
  odds_bps: string | null;
  depth: string | null;
  cap_bps: number | null;
  max_payout: string | null;
  /** What the open tickets on this market pay together, and what this ticket may add under the aggregate cap (null: none). */
  exposure: string | null;
  exposure_room: string | null;
}

/**
 * GET /v1/venue/parlay/quote: the slip priced as PARLAY_BUY prices it now (the pool and legs read from chain in one
 * call, K-1 for that slot). `refusal` is the program's error name a buy of `stake` would fail with now (null = it would
 * be accepted); the numbers are present whenever the legs price.
 */
export interface ParlayQuoteResponse {
  ok: boolean;
  /** The venue error name (ParlayMinStake, ParlayLegOdds, …) and the relayer's code for it. */
  refusal: string | null;
  refusal_code: string | null;
  /** The leg (0-based) a refusal is about, when it is about one. */
  refusal_leg: number | null;
  stake: string;
  legs: ParlayQuoteLeg[];
  combined_odds_bps: string | null;
  /** `stake × combined / 10,000`: the ticket note's amount, paid less the win fee if every leg wins. */
  payout: string | null;
  fee_bps: number;
  fee_if_won: string | null;
  net_if_won: string | null;
  /** The largest stake the pool, max_payout, the leg caps and the aggregate caps accept now. */
  max_stake: string | null;
  /** The house margin each leg's `odds_bps` already carries. */
  leg_margin_bps: number;
  /** `payout` less `slippage_bps`: a min_output (minimum payout) to bind. */
  min_payout: string | null;
  slippage_bps: number;
  /** The relayer fee for parlay_buy now, and the note amount to spend (`stake + relayer_fee`); null without a relayer. */
  relayer_fee: string | null;
  out_amount: string | null;
  pool: string;
  exposure: string;
  slot: number;
  read_at: number;
}

export interface ParlayTicketLeg {
  market_id: string;
  market: string;
  outcome: number;
  /** The odds the leg was bought at. */
  odds_bps: string;
  /** The leg market's status as a claim would settle it now (null when the market could not be read). */
  market_status: VenueStatus | null;
  /** 1..n once its market is resolved, else 0. */
  winner: number;
  state: ParlayLegState;
}

/**
 * GET /v1/venue/parlay/tickets/:address: one ticket read from chain, with what a claim would pay now (every leg
 * settled on read, as PARLAY_CLAIM settles it on use). A ticket carries no owner: its kind-5 note is the claim right.
 */
export interface ParlayTicketResponse {
  address: string;
  ticket_id: string;
  /** The kind-5 note's asset. */
  asset_id: string;
  n: number;
  legs: ParlayTicketLeg[];
  stake: string;
  payout: string;
  combined_odds_bps: string;
  fee_bps: number;
  /** As stored. */
  status: ParlayStatus;
  /** After settling every leg now (what a claim or `settle_ticket` would write). */
  settled_status: ParlayStatus;
  claimed: boolean;
  created_ts: number;
  created_slot: number;
  /** 0 until settled. */
  settled_ts: number;
  claim: {
    /** A claim spending the whole note (out_amount = payout) would pay now. */
    claimable: boolean;
    /** USDC the venue pays (before the relayer fee), and the win fee it keeps. */
    paid: string | null;
    fee: string | null;
    /** The program error a claim would fail with now (TicketLost, ParlayNotFinal, ParlayAlreadyClaimed), and its code. */
    refusal: string | null;
    refusal_code: string | null;
  };
  read_at: number;
}

export type VenueQuoteAction = 'buy' | 'sell' | 'redeem' | 'refund' | 'lp_add' | 'lp_withdraw';

/**
 * GET /v1/venue/quote: what the venue does with `amount_in` on the live Market account (no relayer fee: ask
 * /v1/quote with action mkt_* or lp_* for the relayed figures).
 */
export interface VenueQuoteResponse {
  market: string;
  action: VenueQuoteAction;
  outcome: number | null;
  /** What enters the venue: USDC (buy, lp_add), shares (sell, redeem, refund) or LP units (lp_withdraw). */
  amount_in: string;
  /** What comes out: shares (buy), LP units (lp_add), or USDC after the venue's fees (the others). */
  out: string;
  /** sell: USDC released before the venue's fees (min_output binds this); null otherwise. */
  gross: string | null;
  /** Suggested min_output at slippage_bps ('0' for redeem and refund, which do not move with the price). */
  min_output: string;
  slippage_bps: number;
  fees: { protocol: string; creator: string; lp: string };
  prices_before: number[];
  prices_after: number[];
  avg_price: number | null;
}

// ---- POST /v1/admin/alts/venue (Bearer ADMIN_TOKEN) ----
export interface AdminVenueAltResponse {
  address: string;
  entries: number;
  tables: string[];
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
  /**
   * Unix seconds of the block the leaf's transaction landed in; null when the RPC gave none. Absent from APIs older
   * than this field (treat it as unknown). Public chain data: anyone can read a slot's time.
   */
  block_time?: number | null;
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
  /** Markets matching the filters (before paging). */
  count: number;
  /** The page served (sent by this server version). */
  offset?: number;
  limit?: number;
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
