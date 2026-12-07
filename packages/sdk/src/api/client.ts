// Typed HTTP client for services/api (ARCHITECTURE.md §8, §9 `api`). No dependencies: global fetch (browsers,
// Node >= 18). Every method maps to one endpoint; errors surface as ApiClientError with the server's code.
import type {
  ActionName,
  AdminGlobalAltResponse, AdminListMarketResponse, AdminVenueAltResponse,
  ClusterName,
  ConfigResponse,
  HealthResponse,
  MarketDetailResponse,
  MarketsResponse,
  MarketStatus,
  NullifiersResponse,
  ParlayLegsResponse,
  ParlayPoolResponse,
  ParlayQuoteResponse,
  ParlayTicketResponse,
  QuoteResponse,
  RadarMarketResponse,
  RegisterMarketResponse,
  RelayerFeesResponse,
  RadarWalletResponse,
  RelayRequest,
  RelayResponse,
  ScreenResponse,
  TreeLeaf,
  TreeResponse,
  TreeRootResponse,
  TurboFeedsResponse,
  TurboRound,
  TurboRoundsResponse,
  TurboRoundStatus,
  VenueHistoryResponse,
  VenueLaunch,
  VenueLaunchProposeRequest,
  VenueLaunchProposeResponse,
  VenueLaunchesResponse,
  VenueLaunchStatus,
  VenueMarketDetailResponse,
  VenueMarketsResponse,
  VenueMetadata,
  VenueMetadataPostResponse,
  VenueMetadataResponse,
  VenuePhase,
  VenueQuoteAction,
  VenueQuoteResponse,
  VenueStatus,
  VenueTradesResponse,
  VenueActivityResponse,
  VenueVoterResponse,
  VenueVotesResponse,
  PoolActivityResponse,
  WalletBalancesResponse,
} from './types.js';

export interface ApiClientOptions {
  /** Service base URL, e.g. https://api.example.com (no trailing /v1). */
  baseUrl: string;
  /** Per-request timeout (ms). Default 30 s; relays wait for confirmation, so give them at least 60 s. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Extra headers (e.g. Authorization for the admin endpoint). */
  headers?: Record<string, string>;
}

/** A non-2xx response: `code` is the server's machine-readable code (`invalid_proof`, `fee_too_low`, ...). */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Seconds, from Retry-After on 429/503. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }

  /** Worth retrying later with the same request (rate limits, RPC trouble, relayer busy). */
  get retryable(): boolean {
    return this.status === 429 || this.status === 502 || this.status === 503;
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

export class VeiledApi {
  private readonly base: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly opts: ApiClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.fetchFn = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  }

  private async request<T>(method: 'GET' | 'POST', path: string, query?: Query, body?: unknown, timeoutMs?: number): Promise<T> {
    const qs = query
      ? Object.entries(query)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join('&')
      : '';
    const url = `${this.base}${path}${qs ? `?${qs}` : ''}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...this.opts.headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs ?? this.opts.timeoutMs ?? 30_000),
      });
    } catch (e) {
      const timeout = (e as Error).name === 'TimeoutError';
      throw new ApiClientError(0, timeout ? 'timeout' : 'network_error', timeout ? `${method} ${path} timed out` : `${method} ${path} failed: ${(e as Error).message}`);
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error;
      const ra = Number(res.headers.get('retry-after'));
      throw new ApiClientError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? (text.slice(0, 200) || res.statusText), err?.details, Number.isFinite(ra) && ra > 0 ? ra : undefined);
    }
    return json as T;
  }

  // ---- configuration and status ----

  config(): Promise<ConfigResponse> {
    return this.request('GET', '/v1/config');
  }

  health(): Promise<HealthResponse> {
    return this.request('GET', '/v1/health');
  }

  // ---- screening ----

  /** Attestation for `address` (A1/A3); throws ApiClientError 403 `screening_refused` for a refused address. */
  screen(address: string): Promise<ScreenResponse> {
    return this.request('GET', '/v1/screen', { address });
  }

  // ---- relayer ----

  /**
   * Relayer quote. `side`: 1 YES / 2 NO for pm-AMM actions; the outcome 1..4 for mkt_buy, mkt_sell, mkt_redeem,
   * mkt_refund; the LP class for lp_withdraw (0 regular, 1 founder: the creator's LP, which also takes the unpaid
   * creator fee); 1 UP / 2 DOWN for turbo_bet and turbo_claim (`market` is then the TurboRound).
   */
  quote(q: {
    action: ActionName;
    amount: bigint | string;
    market?: string;
    side?: number;
    slippageBps?: number;
    recipient?: string;
    /** parlay_buy: the slip, in order. */
    legs?: readonly { marketId: bigint | string; outcome: number }[];
  }): Promise<QuoteResponse> {
    return this.request('GET', '/v1/quote', {
      action: q.action,
      amount: q.amount.toString(),
      market: q.market,
      side: q.side,
      slippage_bps: q.slippageBps,
      recipient: q.recipient,
      legs: q.legs ? legsParam(q.legs) : undefined,
    });
  }

  /** Each action's relayer fee now (no market, no amount): the minimum an amount must exceed. */
  relayerFees(): Promise<RelayerFeesResponse> {
    return this.request('GET', '/v1/relayer/fees');
  }

  /** Submits a proven action. Idempotent on (nf1, nf2): resubmitting returns the first signature. */
  relay(req: RelayRequest, timeoutMs = 90_000): Promise<RelayResponse> {
    return this.request('POST', '/v1/relay', undefined, req, timeoutMs);
  }

  // ---- tree and nullifiers (wallet sync) ----

  /** Leaves of one tree (default: the active tree). Indexes restart at 0 in every tree. */
  tree(from = 0, limit?: number, tree?: number): Promise<TreeResponse> {
    return this.request('GET', '/v1/tree', { from, limit, tree });
  }

  /** Root, size and recent roots of one tree (default: the active one), with the active tree's id. */
  treeRoot(tree?: number): Promise<TreeRootResponse> {
    return this.request('GET', '/v1/tree/root', { tree });
  }

  nullifiers(from = 0, limit?: number): Promise<NullifiersResponse> {
    return this.request('GET', '/v1/nullifiers', { from, limit });
  }

  /** Every leaf of one tree (default: the active one) from `from` to its current end, paging through /v1/tree. */
  async allLeaves(from = 0, pageSize = 5000, tree?: number): Promise<TreeLeaf[]> {
    const out: TreeLeaf[] = [];
    let next = from;
    for (;;) {
      const page = await this.tree(next, pageSize, tree);
      out.push(...page.leaves);
      if (page.complete || page.leaves.length === 0) return out;
      next = page.next;
    }
  }

  /**
   * Every leaf of every tree, oldest tree first (§12 F-02: notes in closed trees stay spendable, so a wallet scans
   * them all). Feed it to toWalletLeaves, then TreeSet.fromLeaves.
   */
  async allTrees(pageSize = 5000): Promise<TreeLeaf[]> {
    const { active_tree } = await this.treeRoot();
    const out: TreeLeaf[] = [];
    for (let t = 0; t <= active_tree; t++) out.push(...(await this.allLeaves(0, pageSize, t)));
    return out;
  }

  /**
   * Every spent nullifier from sequence `from` (hex), paging through /v1/nullifiers; `spentBy` pairs each with the
   * signature of the transaction that spent it (a wallet's history reads what each of its transactions spent).
   */
  async allNullifiers(from = 0, pageSize = 20_000): Promise<{ nullifiers: string[]; next: number; spentBy: { nullifier: string; signature: string }[] }> {
    const out: string[] = [];
    const spentBy: { nullifier: string; signature: string }[] = [];
    let next = from;
    for (;;) {
      const page = await this.nullifiers(next, pageSize);
      for (const n of page.nullifiers) {
        out.push(n.nullifier);
        spentBy.push({ nullifier: n.nullifier, signature: n.signature });
      }
      if (page.nullifiers.length < pageSize) return { nullifiers: out, next: page.next, spentBy };
      next = page.next;
    }
  }

  // ---- markets and Radar ----

  /** pm-AMM markets: listed ones first; `marketId` finds one by its pm-AMM id. Every match unless `limit` is given. */
  markets(
    f: {
      cluster?: ClusterName; status?: MarketStatus; collateral?: string; registered?: boolean; listed?: boolean; marketId?: bigint | string; q?: string;
      offset?: number; limit?: number;
    } = {},
  ): Promise<MarketsResponse> {
    const { marketId, ...rest } = f;
    return this.request('GET', '/v1/markets', { ...rest, market_id: marketId?.toString() });
  }

  market(address: string, cluster?: ClusterName): Promise<MarketDetailResponse> {
    return this.request('GET', `/v1/markets/${encodeURIComponent(address)}`, { cluster });
  }

  /**
   * Has the relayer register `address` with Veiled (it pays; no wallet signs). Call before the first private trade
   * on a market with `registered: false`. Idempotent: an already registered market returns `idempotent: true`.
   */
  registerMarket(address: string, timeoutMs = 90_000): Promise<RegisterMarketResponse> {
    return this.request('POST', `/v1/markets/${encodeURIComponent(address)}/register`, undefined, undefined, timeoutMs);
  }

  radarMarket(address: string, cluster?: ClusterName): Promise<RadarMarketResponse> {
    return this.request('GET', `/v1/radar/market/${encodeURIComponent(address)}`, { cluster });
  }

  radarWallet(address: string, cluster?: ClusterName): Promise<RadarWalletResponse> {
    return this.request('GET', `/v1/radar/wallet/${encodeURIComponent(address)}`, { cluster });
  }

  // ---- venue (NEAR-PORT §2.2) ----

  /** Venue markets; `q` searches the question, description and outcome labels. */
  venueMarkets(f: { status?: VenueStatus; phase?: VenuePhase; category?: number; listed?: boolean; include_hidden?: boolean; q?: string; offset?: number; limit?: number } = {}): Promise<VenueMarketsResponse> {
    return this.request('GET', '/v1/venue/markets', f);
  }

  /** Votes, dispute, committee and the bonds a vote or a dispute costs now. */
  venueVotes(idOrAddress: string | bigint): Promise<VenueVotesResponse> {
    return this.request('GET', `/v1/venue/markets/${encodeURIComponent(idOrAddress.toString())}/votes`);
  }

  /** Outcome prices after each indexed trade or LP change (oldest first, the newest `limit`). */
  venueHistory(idOrAddress: string | bigint, f: { limit?: number; fromSlot?: number } = {}): Promise<VenueHistoryResponse> {
    return this.request('GET', `/v1/venue/markets/${encodeURIComponent(idOrAddress.toString())}/history`, { limit: f.limit, from_slot: f.fromSlot });
  }

  /** A market's trades and LP changes, newest first; `before` is the previous page's `next`. */
  venueTrades(idOrAddress: string | bigint, f: { limit?: number; before?: string } = {}): Promise<VenueTradesResponse> {
    return this.request('GET', `/v1/venue/markets/${encodeURIComponent(idOrAddress.toString())}/trades`, { limit: f.limit, before: f.before });
  }

  /** The newest buys and sells across every venue market, newest first (relayed: no wallet). */
  venueActivity(f: { limit?: number } = {}): Promise<VenueActivityResponse> {
    return this.request('GET', '/v1/venue/activity', { limit: f.limit });
  }

  /** A wallet's votes, disputes and committee votes, each bond with what it can do now. */
  venueVoter(voter: string, f: { limit?: number } = {}): Promise<VenueVoterResponse> {
    return this.request('GET', '/v1/venue/votes', { voter, limit: f.limit });
  }

  /** Turbo rounds, newest first (per-side aggregates only). */
  venueRounds(f: { symbol?: string; status?: TurboRoundStatus; offset?: number; limit?: number } = {}): Promise<TurboRoundsResponse> {
    return this.request('GET', '/v1/venue/rounds', f);
  }

  /** One turbo round by its PDA (base58) or its 64-hex round id. */
  venueRound(idOrAddress: string): Promise<TurboRound> {
    return this.request('GET', `/v1/venue/rounds/${encodeURIComponent(idOrAddress)}`);
  }

  /** The configured turbo feeds with their latest on-chain price (Pyth or Chainlink) and oracle. */
  turboFeeds(): Promise<TurboFeedsResponse> {
    return this.request('GET', '/v1/venue/turbo/feeds');
  }

  // ---- parlays (actions 14–15) ----

  /** The parlay house pool (ParlayGlobals): enabled, pool, exposure, fees, limits, ticket counts. 503 before init. */
  parlayPool(): Promise<ParlayPoolResponse> {
    return this.request('GET', '/v1/venue/parlay');
  }

  /** Approved, ACTIVE and open leg markets with their cap, depth, odds per outcome and largest payout. */
  parlayLegs(f: { offset?: number; limit?: number } = {}): Promise<ParlayLegsResponse> {
    return this.request('GET', '/v1/venue/parlay/legs', f);
  }

  /** A slip priced as PARLAY_BUY prices it now, with the program's refusal for a stake it would not accept. */
  parlayQuote(q: { legs: readonly { marketId: bigint | string; outcome: number }[]; stake: bigint | string; minPayout?: bigint | string; slippageBps?: number }): Promise<ParlayQuoteResponse> {
    return this.request('GET', '/v1/venue/parlay/quote', {
      legs: legsParam(q.legs),
      stake: q.stake.toString(),
      min_payout: q.minPayout?.toString(),
      slippage_bps: q.slippageBps,
    });
  }

  /** One ticket by its PDA (base58) or its 64-hex ticket id, with what a claim would pay now. */
  parlayTicket(idOrAddress: string): Promise<ParlayTicketResponse> {
    return this.request('GET', `/v1/venue/parlay/tickets/${encodeURIComponent(idOrAddress)}`);
  }

  /** The pool's deposits of the last day and month: counts, distinct depositors, times and amounts (public data). */
  poolActivity(): Promise<PoolActivityResponse> {
    return this.request('GET', '/v1/pool/activity');
  }

  /** SOL and the cluster's USDC of a wallet, read by the server (cached 10 s). */
  walletBalances(address: string): Promise<WalletBalancesResponse> {
    return this.request('GET', `/v1/wallet/${encodeURIComponent(address)}/balances`);
  }

  /** Listed crowd-seeded launches, newest first (only those whose text is stored; never a hidden one). */
  venueLaunches(f: { status?: VenueLaunchStatus; offset?: number; limit?: number } = {}): Promise<VenueLaunchesResponse> {
    return this.request('GET', '/v1/venue/launches', f);
  }

  /** One launch by its PDA (base58) or its decimal market id, read live from chain. */
  venueLaunch(idOrAddress: string | bigint): Promise<VenueLaunch> {
    return this.request('GET', `/v1/venue/launches/${encodeURIComponent(idOrAddress.toString())}`);
  }

  /**
   * Proposes a crowd-seeded launch of a stored Yes/No text: the API's relayer signs and pays `propose_launch`, so no
   * wallet is named. Every refusal (`metadata_unknown`, `metadata_not_checked`, `launch_not_binary`, `market_hidden`,
   * `market_exists`, `launch_exists`, `bad_launch_times`, `bad_create_times`, `bad_launch_threshold`, `venue_paused`,
   * the rate limits) comes before anything is sent.
   */
  proposeLaunch(req: VenueLaunchProposeRequest, timeoutMs = 90_000): Promise<VenueLaunchProposeResponse> {
    return this.request('POST', '/v1/venue/launches', undefined, req, timeoutMs);
  }

  /** One venue market by its PDA (base58) or its decimal market id, read live from chain. */
  venueMarket(idOrAddress: string | bigint): Promise<VenueMarketDetailResponse> {
    return this.request('GET', `/v1/venue/markets/${encodeURIComponent(idOrAddress.toString())}`);
  }

  /**
   * The venue's answer on the live market (no relayer fee; see `quote` with a mkt_* / lp_* action for that). `side`:
   * lp_withdraw's LP class (0 regular, the default; 1 founder).
   */
  venueQuote(q: { market: string; action: VenueQuoteAction; amount: bigint | string; outcome?: number; side?: number; slippageBps?: number }): Promise<VenueQuoteResponse> {
    return this.request('GET', '/v1/venue/quote', {
      market: q.market,
      action: q.action,
      amount: q.amount.toString(),
      outcome: q.outcome,
      side: q.side,
      slippage_bps: q.slippageBps,
    });
  }

  /**
   * Stores a market's metadata before MKT_CREATE (the relayer refuses a create whose hash it does not know). The
   * returned `hash` equals the SDK's `metadataHash(metadata)`. Idempotent. Where the server enforces the market
   * standards (docs/solana/MARKET-STANDARDS.md), a new text is checked by a model first: 422
   * `breaks_market_standards` (details.violated: `{id, title, why}[]`) or 503 `standards_unavailable`, nothing stored
   * either way; hence the longer default timeout.
   */
  postVenueMetadata(metadata: VenueMetadata, timeoutMs = 60_000): Promise<VenueMetadataPostResponse> {
    return this.request('POST', '/v1/venue/metadata', undefined, metadata, timeoutMs);
  }

  venueMetadata(hash: string): Promise<VenueMetadataResponse> {
    return this.request('GET', `/v1/venue/metadata/${encodeURIComponent(hash)}`);
  }

  // ---- operator ----

  /** Pauses or resumes the relayer (needs `headers: { authorization: 'Bearer <ADMIN_TOKEN>' }`). */
  setRelayerPaused(paused: boolean): Promise<{ paused: boolean }> {
    return this.request('POST', '/v1/admin/relayer/pause', undefined, { paused });
  }

  /**
   * The unsigned `set_market_listed` transaction for the admin to sign and send (§12 F-05: external markets are
   * registered unlisted). Needs the Bearer ADMIN_TOKEN header; the server never holds the admin key.
   */
  adminListMarket(market: string, listed = true): Promise<AdminListMarketResponse> {
    return this.request('POST', `/v1/admin/markets/${encodeURIComponent(market)}/list`, undefined, { listed });
  }

  /** Operator: the relayer's global lookup table, created (relayer-paid) if missing. Needs the admin Bearer token. */
  adminGlobalAlt(): Promise<AdminGlobalAltResponse> {
    return this.request('POST', '/v1/admin/alts/global', undefined, {});
  }

  /** Operator: the venue entries (venue program, VenueConfig, vault) in the relayer's lookup table. Admin Bearer token. */
  adminVenueAlt(): Promise<AdminVenueAltResponse> {
    return this.request('POST', '/v1/admin/alts/venue', undefined, {});
  }
}

/** `market_id:outcome,…` for the parlay query parameters. */
function legsParam(legs: readonly { marketId: bigint | string; outcome: number }[]): string {
  return legs.map((l) => `${l.marketId.toString()}:${l.outcome}`).join(',');
}
