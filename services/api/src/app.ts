// HTTP API (ARCHITECTURE.md §8). Built from injected dependencies so tests run it against fakes.
// Privacy: the relayer sees client IPs by necessity; it never logs or stores them. Request logs carry the route
// pattern (not the URL, which may hold a wallet address), status and latency only.
import { timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify';
import { PublicKey, Transaction } from '@solana/web3.js';
import type { Config } from './config.js';
import type { Repository } from './db/repository.js';
import type { Indexer } from './indexer/indexer.js';
import type { SwapHistory } from './markets/history.js';
import type { MarketIndex } from './markets/market-index.js';
import { NotAMarket, type Radar } from './markets/radar.js';
import { MAX_DEPOSITS, MONTH_S, poolActivity } from './pool/activity.js';
import type { RelayService } from './relayer/relayer.js';
import { parseRelayBody } from './relayer/request.js';
import type { RpcStatus } from './chain/rpc.js';
import type { WalletBalances } from './chain/balances.js';
import { ProviderUnavailable, ScreeningRefused, type ScreeningService } from './screening/screening.js';
import type {
  AdminGlobalAltResponse, AdminListMarketResponse, AdminVenueAltResponse,
  ClusterName,
  ConfigResponse,
  HealthResponse,
  MarketDetailResponse,
  MarketsResponse,
  NullifiersResponse,
  ParlayLegsResponse,
  ParlayPoolResponse,
  ParlayQuoteResponse,
  ParlayTicketResponse,
  PricePoint,
  RelayerFeesResponse,
  ScreenResponse,
  TreeResponse,
  TreeRootResponse,
  TurboFeedsResponse,
  TurboRound,
  TurboRoundsResponse,
  VenueHistoryResponse,
  VenueLaunch,
  VenueLaunchesResponse,
  VenueLaunchProposeResponse,
  VenueMarketDetailResponse,
  VenueMarketsResponse,
  VenueMetadataPostResponse,
  VenueMetadataResponse,
  VenueQuoteResponse,
  VenueSettings,
  VenueTradesResponse,
  VenueActivityResponse,
  VenueVoterResponse,
  VenueVotesResponse,
  PoolActivityResponse,
  WalletBalancesResponse,
} from './sdk.js';
import { launchMath } from './sdk.js';
import { ApiError, badRequest, notFound, tooMany, unavailable } from './util/errors.js';
import { decodePubkey, decodeU64, hex, InputError, isPubkey } from './util/bytes.js';
import { clientIp, SlidingWindowLimiter } from './util/rate-limit.js';
import { MAX_VALID_FOR, TREE_CAPACITY, type VeiledProgram } from './veiled/program.js';
import type { VeiledState } from './veiled/state.js';
import { canonicalMetadata, parseHashHex } from './venue/metadata.js';
import { checkVenueMarket, requireGlobals } from './relayer/venue.js';
import { VENUE_ALT_KEY } from './relayer/relayer.js';
import { requiredDisputeBond, requiredVoteBond, VENUE_ACTION, VENUE_STATUS, type VenueConfigInfo, type VenueMarket, type VenueProgram } from './venue/program.js';
import { checkClaim, checkSlip, legOpen, PARLAY_ERRORS } from './venue/parlay.js';
import { oracleOf } from './venue/oracle.js';
import { quoteVenue, VENUE_QUOTE_ACTIONS, VenueQuoteError, withSlippage, type VenueQuoteAction } from './venue/quote.js';
import type { VenueLaunchAccount, VenueState } from './venue/state.js';
import type { LivePrices } from './venue/hermes.js';
import { EVIDENCE_LIMITS, evidenceFileHeaders, parseHash, parseMarketId, type EvidenceService } from './venue/evidence.js';
import { explorerTx, launchRateLimited, parseLaunchProposal } from './venue/propose.js';
import {
  breaksStandards, StandardsBudget, standardsInput, standardsRateLimited, standardsUnavailable, StandardsUnavailable, type StandardsChecker,
  type StandardsInput, type StandardsVerdict, type StandardViolation,
} from './venue/standards.js';
import {
  LAUNCH_STATUS_FILTERS, launchOpeningPrices, launchRef, launchView,
  marketRef, metadataMatches, parlayLegView, parseActivityCursor, VENUE_PHASES, venueActivityView, venuePhase, venueRecentTradeView, venueSettingsView, voterView, parlayPoolView, parlayTicketView, parseSlip, ROUND_STATUS_FILTERS, roundRef, ticketRef,
  turboFeedView, turboRoundView, VENUE_STATUS_FILTERS, venueChange, venueDetail, venuePricePoint, venueQuoteView, venueResolution,
  venueSummary,
} from './venue/view.js';

export interface ClusterView {
  index: MarketIndex;
  radar: Radar;
  history?: SwapHistory;
}

export interface AppDeps {
  config: Config;
  repo: Repository;
  clusters: Partial<Record<ClusterName, ClusterView>>;
  screening: ScreeningService;
  program?: VeiledProgram;
  state?: VeiledState;
  relayer?: RelayService;
  indexer?: Indexer;
  /** The venue program (NEAR-PORT §2.1): /v1/venue/* and actions 5–13. Absent = venue off. */
  venue?: { program: VenueProgram; state: VenueState };
  /** The venue program's indexer (its own transactions: admin, close, resolve, cancel). */
  venueIndexer?: Indexer;
  rpcStatus: () => Promise<RpcStatus>;
  /** GET /v1/wallet/:address/balances (SOL and the cluster's USDC through the server's RPC). Absent = 503. */
  balances?: WalletBalances;
  /** Recent blockhash for unsigned admin transactions (POST /v1/admin/markets/:market/list). */
  latestBlockhash?: () => Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  version: string;
  startedAt?: number;
  /** Evidence pots (EVIDENCE-DESIGN §5): /v1/evidence/*, /v1/ai/receipts/*, /internal/*. Absent = 503. */
  evidence?: EvidenceService;
  /** The live Pyth price of each Pyth turbo feed (Pyth Hermes, venue/hermes.ts). Absent = the on-chain price only. */
  livePrices?: LivePrices;
  /**
   * The resolver's market standards check (venue/standards.ts), built when the internal token is configured. The
   * metadata POST needs it under MARKET_STANDARDS=enforce (absent = 503 `standards_unavailable`); the backfill route
   * needs it in either mode.
   */
  standards?: StandardsChecker;
  /** Log destination (tests capture logs to check that no IP or wallet address is written). Default stdout. */
  logStream?: { write(line: string): void };
}

const ACTIONS = new Set([
  'buy', 'sell', 'redeem', 'withdraw', 'mkt_buy', 'mkt_sell', 'mkt_redeem', 'mkt_refund', 'lp_add', 'lp_withdraw', 'mkt_create', 'turbo_bet', 'turbo_claim',
  'parlay_buy', 'parlay_claim', 'evidence_commit', 'evidence_claim',
]);
const METADATA_PATH = '/v1/venue/metadata';
/** GET lists the launches; POST proposes one (the relayer signs and pays propose_launch). */
const LAUNCHES_PATH = '/v1/venue/launches';
/** The relay action (5–10) of each venue quote action. */
const VENUE_RELAY_ACTION: Record<VenueQuoteAction, number> = { buy: 5, sell: 6, redeem: 7, refund: 8, lp_add: 9, lp_withdraw: 10 };

const REGISTER_PATH = /^\/v1\/markets\/[^/]+\/register\/?$/;
/** POST /v1/evidence/:marketId/content and POST /v1/evidence/handles: their own per-IP limit per hour. */
const EVIDENCE_CONTENT_PATH = /^\/v1\/evidence\/(?:[^/]+\/content|handles)\/?$/;

/** POST /internal/venue/standards/backfill (operator tooling: scripts/devnet/venue-standards.mts reads it). */
export interface StandardsBackfillResponse {
  /** Texts the resolver checked in this call (passed + violated). */
  checked: number;
  /** Recorded as passed (`standards_checked_at` = checked_at, unix seconds). */
  passed: { hash: string; market_id: string; checked_at: number }[];
  /** Break a standard: left unchecked and stored, for the operator to hide (VENUE_HIDDEN_MARKETS). */
  violated: { hash: string; market_id: string; market_pda: string; question: string; violated: StandardViolation[] }[];
  /** Unchecked texts after `after` whose market is hidden already: not sent to the resolver. */
  hidden_skipped: number;
  /** Unchecked, not hidden texts after `next` still to check. */
  remaining: number;
  /** The `after` of the next call (null when nothing remains). */
  next: string | null;
  /** Set when the batch stopped early because the resolver could not answer. */
  stopped: 'standards_unavailable' | null;
}

/** §12 F-02: health turns degraded and the relayer alerts from this fill of the active tree. */
export const TREE_ALARM_FILL = 0.75;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config: cfg, repo } = deps;
  const startedAt = deps.startedAt ?? Date.now();
  const app = Fastify({
    logger: {
      level: cfg.logLevel,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', '*.secretKey', '*.apiKey'], remove: true },
      serializers: {
        req: (r: { method?: string; routeOptions?: { url?: string } }) => ({ method: r.method, route: r.routeOptions?.url ?? 'unknown' }),
        res: (r: { statusCode?: number }) => ({ statusCode: r.statusCode }),
      },
    },
    // Fastify's own per-request lines carry the URL (it can hold a wallet address): replaced by the onResponse hook.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 16 * 1024,
    trustProxy: false,
    genReqId: () => Math.random().toString(36).slice(2, 10),
  });

  await app.register(cors, { origin: cfg.corsOrigins === '*' ? true : cfg.corsOrigins, methods: ['GET', 'POST'] });

  const enforceStandards = cfg.marketStandards === 'enforce';
  if (enforceStandards && !cfg.evidence.internalToken) {
    // Fails closed: every new market text is refused until the token is configured.
    app.log.warn('MARKET_STANDARDS=enforce without EVIDENCE_INTERNAL_TOKEN_FILE: POST /v1/venue/metadata answers 503 standards_unavailable for new markets');
  }

  const readLimit = new SlidingWindowLimiter(cfg.rate.readPerMin, 60_000);
  const screenLimit = new SlidingWindowLimiter(cfg.rate.screenPerMin, 60_000);
  const relayLimit = new SlidingWindowLimiter(cfg.rate.relayPerMin, 60_000, cfg.rate.relayGlobalPerMin);
  const registerLimit = new SlidingWindowLimiter(cfg.rate.registerPerMin, 60_000);
  const metadataLimit = new SlidingWindowLimiter(cfg.rate.metadataPerMin, 60_000);
  const evidenceLimit = new SlidingWindowLimiter(cfg.rate.evidencePerHour, 3_600_000);
  // POST /v1/venue/launches: every request takes RATE_REGISTER_PER_MIN, like a registration (the relayer pays both);
  // a proposal that passed every check also takes this client's hourly and everyone's daily budget, just before it is
  // sent (a refused one uses up neither).
  const launchLimit = new SlidingWindowLimiter(cfg.rate.registerPerMin, 60_000);
  const launchBudget = new StandardsBudget(cfg.rate.launchProposePerHour, Math.max(1, cfg.relayer.launchProposalsPerDay));
  // Metadata POSTs that reach the model (enforce only): its own budget, below the resolver's shared one.
  const standardsBudget = new StandardsBudget(cfg.rate.standardsPerIpHour, cfg.rate.standardsDailyCap);
  const isRegister = (path: string) => REGISTER_PATH.test(path);
  const ipOf = (req: FastifyRequest) => clientIp(req.headers['x-forwarded-for'], req.socket.remoteAddress, cfg.trustedProxies);

  app.addHook('onRequest', async (req) => {
    const ip = ipOf(req);
    // Decoded as the router decodes it: `/v1/venue/%6detadata` reaches the metadata route and must take its limit.
    const raw = req.url.split('?')[0];
    let path = raw;
    try {
      path = decodeURIComponent(raw);
    } catch {
      // Malformed escapes: the router answers 400; the raw path takes the read limit.
    }
    const limiter =
      path === '/v1/relay'
        ? relayLimit
        : path === '/v1/screen'
          ? screenLimit
          : req.method === 'POST' && isRegister(path)
            ? registerLimit
            : req.method === 'POST' && (path === METADATA_PATH || path === `${METADATA_PATH}/`)
              ? metadataLimit
              : req.method === 'POST' && (path === LAUNCHES_PATH || path === `${LAUNCHES_PATH}/`)
                ? launchLimit
              : req.method === 'POST' && EVIDENCE_CONTENT_PATH.test(path)
                ? evidenceLimit
                : readLimit;
    const r = limiter.take(ip);
    if (!r.ok) throw tooMany(r.scope === 'global' ? 'rate_limited_global' : 'rate_limited', r.retryAfterSec);
  });

  app.addHook('onResponse', async (req, reply) => {
    req.log.info({ route: req.routeOptions?.url ?? 'unmatched', method: req.method, status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, 'request');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      if (err.headers) reply.headers(err.headers);
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
    }
    if (err instanceof InputError) return reply.status(400).send({ error: { code: 'bad_input', message: err.message, details: { field: err.field } } });
    const e = err as { statusCode?: number; validation?: unknown; code?: string; message: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: e.code?.toLowerCase() ?? 'bad_request', message: e.message } });
    }
    if (/\b429\b|Too Many Requests/i.test(e.message)) {
      req.log.warn('upstream RPC rate limited');
      return reply.status(503).header('retry-after', '5').send({ error: { code: 'rpc_rate_limited', message: 'the Solana RPC is rate limiting this server, retry shortly' } });
    }
    if (/^failed to get|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(e.message)) {
      req.log.warn({ err: e.message.slice(0, 200) }, 'upstream RPC error');
      return reply.status(502).send({ error: { code: 'rpc_error', message: 'the Solana RPC request failed, retry shortly' } });
    }
    req.log.error({ err: e.message }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'internal', message: 'internal error' } });
  });

  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'no such endpoint' } }));

  const q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;
  const intParam = (v: string | undefined, name: string, def: number, min: number, max: number) => {
    if (v === undefined || v === '') return def;
    if (!/^\d+$/.test(v)) throw badRequest('bad_input', `${name} must be a non-negative integer`);
    return Math.min(max, Math.max(min, Number(v)));
  };
  const clusterOf = (req: FastifyRequest): { name: ClusterName; view: ClusterView } => {
    const name = (q(req).cluster ?? cfg.cluster) as ClusterName;
    const view = deps.clusters[name];
    if (!view) throw badRequest('unknown_cluster', `cluster ${name} is not served here (configured: ${Object.keys(deps.clusters).join(', ')})`);
    return { name, view };
  };
  /** `true` / `1` or `false` / `0`; absent = no filter. */
  const boolParam = (v: string | undefined, name: string): boolean | undefined => {
    if (v === undefined || v === '') return undefined;
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    throw badRequest('bad_input', `${name} must be true or false`);
  };
  const pubkeyParam = (v: unknown, name: string) => {
    if (!isPubkey(v)) throw badRequest('bad_input', `${name} must be a base58 public key`);
    return v;
  };

  const requireAdmin = (req: FastifyRequest) => {
    const token = cfg.adminToken;
    const auth = String(req.headers.authorization ?? '');
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token || given.length !== token.length || !timingSafeEqual(Buffer.from(given), Buffer.from(token))) {
      throw new ApiError(401, 'unauthorized', 'admin token required');
    }
  };

  /** Active tree id: on-chain Config when available, else the highest tree the indexer has seen. */
  const activeTreeId = async (): Promise<number> => {
    const onchain = deps.state ? await deps.state.getConfig().catch(() => null) : null;
    if (onchain) return onchain.activeTree;
    return (await repo.maxTree().catch(() => null)) ?? 0;
  };

  const treeParam = async (v: string | undefined, active: number): Promise<number> => {
    if (v === undefined || v === '') return active;
    const t = intParam(v, 'tree', 0, 0, 0xffff_ffff);
    if (t > active) throw notFound('unknown_tree', `tree ${t} does not exist yet (the active tree is ${active})`);
    return t;
  };

  /** Fill of a tree (on-chain when readable, else the index). */
  const treeFill = async (id: number): Promise<{ nextIndex: number; capacity: number }> => {
    const t = deps.state ? await deps.state.getTree(false, id).catch(() => null) : null;
    if (t) return { nextIndex: t.nextIndex, capacity: t.capacity };
    return { nextIndex: await repo.contiguousLeafCount(id).catch(() => 0), capacity: TREE_CAPACITY };
  };

  let treeAlarmed = false;

  // ---- health ----

  app.get('/v1/health', async (_req, reply) => {
    const [rpc, dbOk] = await Promise.all([deps.rpcStatus(), repo.ping()]);
    const primary = deps.clusters[cfg.cluster];
    const idx = deps.indexer;
    const relayer = deps.relayer;
    let balance: number | null = null;
    if (relayer) balance = await relayer.balanceSol().catch(() => null);
    const nowSec = Math.floor(Date.now() / 1000);
    const marketsAge = primary?.index.updatedAt ? nowSec - primary.index.updatedAt : null;
    const lag = idx?.lag() ?? null;
    const lastSlots = await repo.lastIndexedSlot().catch(() => ({ confirmed: null, finalized: null }));
    const lastRelay = relayer?.lastRelay ?? (await repo.lastRelay().then((r) => (r ? { at: Math.floor(r.updatedAt / 1000), signature: r.signature, status: r.status } : null)));
    const lowBalance = balance !== null && balance < cfg.relayer.alertSol;
    let tree: HealthResponse['tree'] = null;
    if (deps.state) {
      const onchain = await deps.state.getConfig().catch(() => null);
      const t = onchain ? await deps.state.getTree(false).catch(() => null) : null;
      if (onchain && t) {
        const fill = t.nextIndex / t.capacity;
        tree = { active: onchain.activeTree, next_index: t.nextIndex, capacity: t.capacity, fill: round6(fill), alarm: fill >= TREE_ALARM_FILL };
        if (tree.alarm && !treeAlarmed) {
          app.log.error({ tree: tree.active, fill: tree.fill }, 'ALERT active tree is 75 % full: the relayer rolls over in the last 131,072 leaves, keep it funded (~0.47 SOL)');
        }
        treeAlarmed = tree.alarm;
      }
    }
    const body: HealthResponse = {
      status: 'ok',
      version: deps.version,
      cluster: cfg.cluster,
      uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
      rpc: { ok: rpc.ok, latency_ms: rpc.latencyMs, slot: rpc.slot, ...(rpc.error ? { error: rpc.error } : {}) },
      db: { ok: dbOk },
      indexer: {
        enabled: !!idx,
        lag_slots: lag,
        last_slot: lastSlots.confirmed,
        finalized_slot: lastSlots.finalized,
        last_event_at: await repo.lastEventAt().then((t) => (t ? Math.floor(t / 1000) : null)).catch(() => null),
        leaves: await repo.leafCount().catch(() => 0),
      },
      relayer: {
        enabled: !!relayer,
        paused: relayer?.paused ?? false,
        fee_payer: relayer?.feePayer.toBase58() ?? null,
        balance_sol: balance,
        low_balance: lowBalance,
        last_relay: lastRelay ?? null,
      },
      markets: { count: primary?.index.size ?? 0, updated_at: primary?.index.updatedAt ?? null, age_sec: marketsAge },
      screening: { signer: deps.screening.signer?.publicKey.toBase58() ?? null, provider: deps.screening.provider.name },
      tree,
    };
    if (!dbOk || !rpc.ok) body.status = 'down';
    else if (
      lowBalance ||
      !!tree?.alarm ||
      (lag !== null && lag > 150) ||
      !!idx?.lastError ||
      marketsAge === null ||
      marketsAge > cfg.markets.refreshSec * 3
    ) {
      body.status = 'degraded';
    }
    return reply.status(body.status === 'down' ? 503 : 200).send(body);
  });

  // ---- config ----

  app.get('/v1/config', async (): Promise<ConfigResponse> => {
    const p = deps.program;
    const onchain = deps.state ? await deps.state.getConfig().catch(() => null) : null;
    const relayer = deps.relayer;
    const usdcMint = onchain?.usdcMint ?? cfg.usdcMint;
    const tvl = onchain && deps.state ? await deps.state.getPoolBalance().catch(() => null) : null;
    const venueCfg = deps.venue ? await deps.venue.state.getConfig().catch(() => null) : null;
    return {
      cluster: cfg.cluster,
      cluster_code: cfg.clusterCode,
      program_id: p?.programId.toBase58() ?? null,
      deployed: !!onchain,
      pmamm_program: onchain?.pmammProgram ?? 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y',
      usdc_mint: usdcMint,
      dao_usdc: onchain?.daoUsdc ?? null,
      screening_signer: onchain?.screeningSigner ?? deps.screening.signer?.publicKey.toBase58() ?? null,
      pdas: p
        ? {
            config: p.configPda.toBase58(),
            tree: (onchain ? p.activeTreeAddress(onchain) : p.treeAddress(0)).toBase58(),
            authority: onchain?.authority ?? p.authorityPda.toBase58(),
            pool_usdc: onchain?.poolUsdc ?? p.poolUsdcPda.toBase58(),
            treasury_usdc: onchain?.treasuryUsdc ?? p.treasuryUsdcPda.toBase58(),
          }
        : null,
      active_tree: onchain?.activeTree ?? 0,
      fees: {
        min_fee: onchain ? onchain.minFee.toString() : null,
        max_fee: onchain ? (relayer ? relayer.maxFee(onchain) : (onchain.maxFee ?? null))?.toString() ?? null : null,
      },
      caps: onchain
        ? {
            max_deposit: (onchain.maxDeposit ?? 0n).toString(),
            wallet_cap_24h: (onchain.walletCap24h ?? 0n).toString(),
            tvl_cap: (onchain.tvlCap ?? 0n).toString(),
            // §12 F-06: the cap measures the Pool USDC balance (Config.tvl is gone).
            tvl: (tvl ?? onchain.tvl ?? 0n).toString(),
            min_deposit: onchain.minDeposit?.toString() ?? null,
            max_buy_bps: onchain.maxBuyBps,
          }
        : null,
      deposits_paused: onchain ? onchain.depositsPaused : null,
      // §12 F-04: the change waiting out its timelock, public before it can apply (the app's Trust page shows it).
      pending_change: onchain?.pending
        ? {
            eta: onchain.pending.eta,
            min_fee: onchain.pending.minFee?.toString() ?? null,
            max_fee: onchain.pending.maxFee?.toString() ?? null,
            screening_signer: onchain.pending.screeningSigner,
            attestation_max_ttl: onchain.pending.attestationMaxTtl,
          }
        : null,
      max_valid_for: p?.constant('MAX_VALID_FOR') ?? MAX_VALID_FOR,
      relayer: {
        enabled: !!relayer,
        paused: relayer?.paused ?? false,
        fee_payer: relayer?.feePayer.toBase58() ?? null,
        // §12 F-01: Treasury USDC; the operator is reimbursed from Treasury off-chain.
        fee_account: p ? new PublicKey(onchain?.treasuryUsdc ?? p.treasuryUsdcPda).toBase58() : null,
        min_fee: cfg.relayer.minFee.toString(),
      },
      alts: relayer ? await relayer.opts.alts.addresses() : [],
      venue_program: deps.venue?.program.programId.toBase58() ?? null,
      venue_config: deps.venue?.program.configPda.toBase58() ?? null,
      venue_vault: deps.venue?.program.vaultPda.toBase58() ?? null,
      venue_alt: deps.venue ? ((await repo.getMarketAlt(VENUE_ALT_KEY).catch(() => null))?.alt ?? null) : null,
      venue_deployed: !!venueCfg,
      venue: venueCfg ? await venueSettings(venueCfg) : null,
    };
  });

  /** `/v1/config` `venue`: VenueConfig with the committee, the parlay pool and the feed count (all display reads). */
  async function venueSettings(vcfg: VenueConfigInfo): Promise<VenueSettings | null> {
    const v = deps.venue;
    if (!v) return null;
    const [committee, globals, feeds] = await Promise.all([
      v.state.getCommittee().catch(() => null),
      v.state.getParlayGlobals().then((g) => (g.read.kind === 'globals' ? g.read.globals : null)).catch(() => null),
      v.state.getFeeds().then((f) => f.length).catch(() => 0),
    ]);
    return venueSettingsView(vcfg, committee, globals, feeds);
  }

  // ---- screening (A1/A3) ----

  app.get('/v1/screen', async (req): Promise<ScreenResponse> => {
    const address = decodePubkey('address', q(req).address);
    if (!deps.screening.enabled) throw unavailable('screening_disabled', 'screening is not configured on this server');
    try {
      const onchain = deps.state ? await deps.state.getConfig().catch(() => null) : null;
      const a = await deps.screening.attest(address, onchain?.attestationMaxTtl);
      return {
        address: address.toBase58(),
        expires_at: a.expiresAt,
        signature: hex(a.signature),
        signer: a.signer.toBase58(),
        cluster: a.cluster,
        message: hex(a.message),
      };
    } catch (e) {
      if (e instanceof ScreeningRefused) {
        throw new ApiError(403, 'screening_refused', 'this address did not pass screening', { reason: e.decision.reason, provider: e.decision.provider });
      }
      if (e instanceof ProviderUnavailable) {
        req.log.warn({ err: e.message }, 'screening provider unavailable');
        throw unavailable('screening_unavailable', 'screening is temporarily unavailable, try again later');
      }
      throw e;
    }
  });

  // ---- relayer ----

  app.post('/v1/relay', async (req) => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    return deps.relayer.relay(parseRelayBody(req.body, { proofBytes: deps.program?.proofBytes }));
  });

  // Relayer-paid registration (ARCHITECTURE §12), on the primary cluster only. The request log carries the route
  // pattern, not the market, and no IP.
  app.post('/v1/markets/:market/register', async (req) => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    const market = pubkeyParam((req.params as { market: string }).market, 'market');
    return deps.relayer.registerMarket(market);
  });

  // Each action's fee now, for forms that must stop an amount the fee would swallow before anything is proved.
  app.get('/v1/relayer/fees', async (): Promise<RelayerFeesResponse> => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    return deps.relayer.feeTable();
  });

  app.get('/v1/quote', async (req) => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    const p = q(req);
    const action = p.action ?? '';
    if (!ACTIONS.has(action)) throw badRequest('bad_action', `action must be one of ${[...ACTIONS].join(', ')}`);
    const amount = decodeU64('amount', p.amount);
    if (amount === 0n) throw badRequest('bad_amount', 'amount must be > 0');
    const side = p.side === undefined || p.side === '' ? undefined : intParam(p.side, 'side', 0, 0, 255);
    if (p.market !== undefined) pubkeyParam(p.market, 'market');
    if (p.recipient !== undefined) pubkeyParam(p.recipient, 'recipient');
    if (p.legs !== undefined && action !== 'parlay_buy') throw badRequest('bad_input', 'legs is only for parlay_buy');
    return deps.relayer.quote({
      action: action as Parameters<RelayService['quote']>[0]['action'],
      market: p.market,
      side,
      amount,
      slippageBps: intParam(p.slippage_bps, 'slippage_bps', 100, 0, 5_000),
      recipient: p.recipient,
      ...(p.legs !== undefined ? { legs: parseSlip(p.legs) } : {}),
    });
  });

  // ---- tree + nullifiers (indexer) ----

  // §12 F-02: one tree per id; `?tree=` picks it (default: the active tree). Leaf indexes restart at 0 per tree.
  // `block_time` (unix seconds, null when the RPC gave none) is the block time of the leaf's transaction, so a wallet
  // can show when each of its notes was made. It changes nothing for privacy: every leaf already names its slot and
  // signature, and anyone can read a slot's time from the chain; the leaf stays as unlinkable to a wallet as before.
  app.get('/v1/tree', async (req): Promise<TreeResponse> => {
    const from = intParam(q(req).from, 'from', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(q(req).limit, 'limit', 1000, 1, 5000);
    const tree = await treeParam(q(req).tree, await activeTreeId());
    const rows = await repo.leaves(from, limit, tree);
    const total = await repo.contiguousLeafCount(tree);
    const next = from + rows.length;
    return {
      tree,
      from,
      leaves: rows.map((l) => ({
        tree: l.tree,
        index: l.index,
        commitment: l.commitment,
        memo: l.memo,
        minted_amount: l.mintedAmount,
        action: l.action,
        market: l.market,
        side: l.side,
        slot: l.slot,
        signature: l.signature,
        block_time: l.blockTime,
        finalized: l.finalized,
      })),
      next,
      complete: next >= total,
    };
  });

  app.get('/v1/tree/root', async (req): Promise<TreeRootResponse> => {
    const active = await activeTreeId();
    const tree = await treeParam(q(req).tree, active);
    const latest = await repo.latestRoot(tree);
    const contiguous = await repo.contiguousLeafCount(tree);
    const nextIndex = latest ? Math.min(latest.leafCount, contiguous) : 0;
    const { capacity } = await treeFill(tree);
    return {
      tree,
      active_tree: active,
      root: latest?.root ?? null,
      next_index: nextIndex,
      capacity,
      fill: round6(nextIndex / capacity),
      slot: latest?.slot ?? null,
      recent_roots: await repo.recentRoots(128, tree),
    };
  });

  app.get('/v1/nullifiers', async (req): Promise<NullifiersResponse> => {
    const from = intParam(q(req).from, 'from', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(q(req).limit, 'limit', 5000, 1, 20_000);
    const rows = await repo.nullifiersFrom(from, limit);
    return { from, nullifiers: rows, next: rows.length ? rows[rows.length - 1].seq + 1 : from };
  });

  // How busy the pool's public side is: the deposits and distinct depositors of the last day and month (pool/activity.ts),
  // which the app's deposit dialog shows. Public chain data only, cached 30 s; neither the request nor the answer names
  // a wallet.
  let activity: { at: number; value: PoolActivityResponse } | null = null;
  app.get('/v1/pool/activity', async (): Promise<PoolActivityResponse> => {
    const now = Math.floor(Date.now() / 1000);
    if (activity && now - activity.at < 30) return activity.value;
    const value = poolActivity(await repo.poolDeposits(now - MONTH_S, MAX_DEPOSITS), now);
    activity = { at: now, value };
    return value;
  });

  // ---- markets ----

  app.get('/v1/markets', async (req): Promise<MarketsResponse> => {
    const { name, view } = clusterOf(req);
    await view.index.ready().catch(() => undefined);
    if (view.index.updatedAt === null) throw unavailable('markets_unavailable', 'the market index has not loaded yet');
    const p = q(req);
    if (p.status && !['live', 'expired', 'resolved'].includes(p.status)) throw badRequest('bad_status', 'status must be live, expired or resolved');
    if (p.market_id !== undefined && !/^\d{1,20}$/.test(p.market_id)) throw badRequest('bad_input', 'market_id must be a decimal pm-AMM market id');
    const all = view.index.list({
      status: p.status,
      collateral: p.collateral ? pubkeyParam(p.collateral, 'collateral') : undefined,
      registered: boolParam(p.registered, 'registered'),
      listed: boolParam(p.listed, 'listed'),
      marketId: p.market_id === undefined ? undefined : BigInt(p.market_id).toString(),
      q: p.q?.slice(0, 64),
    });
    const offset = intParam(p.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    // Default: every match (the app reads the whole list); a page when `limit` is given.
    const limit = intParam(p.limit, 'limit', all.length || 1, 1, 10_000);
    return { cluster: name, updated_at: view.index.updatedAt, count: all.length, offset, limit, markets: all.slice(offset, offset + limit) };
  });

  app.get('/v1/markets/:market', async (req): Promise<MarketDetailResponse> => {
    const { name, view } = clusterOf(req);
    const market = pubkeyParam((req.params as { market: string }).market, 'market');
    const m = await view.index.fetch(market, true);
    if (!m) throw notFound('not_a_market', 'not a pm-AMM market on this cluster');
    if (view.history) {
      // Fresh swaps when the RPC answers quickly; otherwise serve what is stored.
      await Promise.race([view.history.sync(market).catch(() => undefined), new Promise((r) => setTimeout(r, 4_000))]);
    }
    const swaps = await repo.swaps(name, market, 200);
    const snaps = await repo.priceSnapshots(name, market, 0);
    const history: PricePoint[] = [
      ...snaps.map((s) => ({ ts: s.ts, price_yes: s.priceYes, source: 'snapshot' as const })),
      ...swaps
        .filter((w) => w.priceYes !== null && w.blockTime !== null)
        .map((w) => ({ ts: w.blockTime!, price_yes: w.priceYes!, source: 'swap' as const, signature: w.signature })),
    ].sort((a, b) => a.ts - b.ts);
    return {
      cluster: name,
      market: view.index.summarize(m),
      history,
      swaps: swaps.slice(0, 50).map((w) => ({
        signature: w.signature,
        slot: w.slot,
        ts: w.blockTime,
        trader: w.trader,
        direction: w.direction,
        amount_in: w.amountIn,
        amount_out: w.amountOut,
        price_yes_est: w.priceYes,
      })),
    };
  });

  // ---- radar ----

  app.get('/v1/radar/market/:market', async (req) => {
    const { view } = clusterOf(req);
    const market = pubkeyParam((req.params as { market: string }).market, 'market');
    try {
      return await view.radar.market(market);
    } catch (e) {
      if (e instanceof NotAMarket) throw notFound('not_a_market', 'not a pm-AMM market on this cluster');
      throw e;
    }
  });

  app.get('/v1/radar/wallet/:wallet', async (req) => {
    const { view } = clusterOf(req);
    const wallet = pubkeyParam((req.params as { wallet: string }).wallet, 'wallet');
    await view.index.ready().catch(() => undefined);
    return view.radar.wallet(wallet);
  });

  // ---- venue (NEAR-PORT §2.2, I-4) ----

  const venueOf = () => {
    if (!deps.venue) throw unavailable('venue_disabled', 'the venue is not enabled on this server');
    return deps.venue;
  };
  const marginSec = cfg.relayer.marketEndMarginSec;

  app.get('/v1/venue/markets', async (req): Promise<VenueMarketsResponse> => {
    const v = venueOf();
    const p = q(req);
    if (p.status !== undefined && !VENUE_STATUS_FILTERS.has(p.status)) {
      throw badRequest('bad_input', `status must be one of ${[...VENUE_STATUS_FILTERS].join(', ')}`);
    }
    if (p.phase !== undefined && !(VENUE_PHASES as readonly string[]).includes(p.phase)) {
      throw badRequest('bad_input', `phase must be one of ${VENUE_PHASES.join(', ')}`);
    }
    const category = p.category === undefined || p.category === '' ? undefined : intParam(p.category, 'category', 0, 0, 255);
    if (p.listed !== undefined && p.listed !== 'true' && p.listed !== 'false') throw badRequest('bad_input', 'listed must be true or false');
    if (p.include_hidden !== undefined && p.include_hidden !== 'true' && p.include_hidden !== 'false') throw badRequest('bad_input', 'include_hidden must be true or false');
    const text = p.q === undefined || p.q.trim() === '' ? undefined : p.q.trim().toLowerCase().slice(0, 64);
    const offset = intParam(p.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const cfgRead = v.state.getConfig().catch(() => null);
    const live = [...(await v.state.getMarkets()).values()];
    const now = Math.floor(Date.now() / 1000);
    const [meta, idx, stats, vcfg] = await Promise.all([
      repo.venueMetadataFor(live.map((m) => m.metadataHash)),
      repo.venueStates(live.map((m) => m.address)),
      repo.venueTradeStatsFor(live.map((m) => m.address)),
      cfgRead,
    ]);
    let all = live
      .map((m) => venueSummary(m, meta.get(m.metadataHash), stats.get(m.address)?.volume, { cfg: vcfg, idx: idx.get(m.address), now }))
      .sort((a, b) => b.created_at - a.created_at || (BigInt(b.market_id) > BigInt(a.market_id) ? 1 : -1));
    if (p.status) all = all.filter((m) => m.status === p.status);
    if (p.phase) all = all.filter((m) => m.phase === p.phase);
    if (category !== undefined) all = all.filter((m) => m.metadata?.category === category);
    if (p.include_hidden !== 'true' && cfg.venue.hidden.size) all = all.filter((m) => !cfg.venue.hidden.has(m.market_id));
    if (p.listed) all = all.filter((m) => m.listed === (p.listed === 'true'));
    if (text) all = all.filter((m) => metadataMatches(m.metadata, text));
    return { updated_at: now, count: all.length, offset, limit, markets: all.slice(offset, offset + limit) };
  });

  app.get('/v1/venue/markets/:id', async (req): Promise<VenueMarketDetailResponse> => {
    const v = venueOf();
    const address = marketRef((req.params as { id: string }).id, v.program, 'id');
    // VenueConfig is asked for with the market, so both go out in one batched read.
    const cfgRead = v.state.getConfig().catch(() => null);
    const read = await v.state.readMarket(address, 'view');
    if (read.kind === 'missing') throw notFound('market_not_found', 'no venue market at this address');
    if (read.kind === 'foreign') throw notFound('not_a_venue_market', `this account is not a venue market (${read.reason})`);
    const m = read.market;
    const [cfgv, meta, trades, idx, stats] = await Promise.all([
      cfgRead,
      repo.getVenueMetadata(m.metadataHash),
      repo.venueTrades(m.address, 20),
      repo.venueStates([m.address]),
      repo.venueTradeStatsFor([m.address]),
    ]);
    const state = idx.get(m.address) ?? null;
    return venueDetail(m, cfgv, meta, trades, stats.get(m.address)?.volume, { now: Math.floor(Date.now() / 1000), marginSec, idx: state });
  });

  /** A live venue market by path id (PDA or decimal id), or 404 with the existing codes. */
  const liveMarket = async (v: NonNullable<AppDeps['venue']>, id: string) => {
    const read = await v.state.readMarket(marketRef(id, v.program, 'id'), 'view');
    if (read.kind === 'missing') throw notFound('market_not_found', 'no venue market at this address');
    if (read.kind === 'foreign') throw notFound('not_a_venue_market', `this account is not a venue market (${read.reason})`);
    return read.market;
  };

  // Votes, dispute and committee of one market: the live account and config for the state and the bonds required now,
  // the index for who voted (votes are public: each is signed by the voter's wallet).
  app.get('/v1/venue/markets/:id/votes', async (req): Promise<VenueVotesResponse> => {
    const v = venueOf();
    // VenueConfig and the committee are asked for with the market: one batched read.
    const cfgRead = v.state.getConfig().catch(() => null);
    const committeeRead = v.state.getCommittee().catch(() => null);
    const m = await liveMarket(v, (req.params as { id: string }).id);
    const now = Math.floor(Date.now() / 1000);
    const [vcfg, live, indexedSet, idx, votes, disputes, cvotes, changes, claims] = await Promise.all([
      cfgRead,
      committeeRead,
      repo.latestCommitteeSet(),
      repo.venueStates([m.address]),
      repo.venueVotes(m.address, 255),
      repo.venueDisputes(m.address, 10),
      repo.venueCommitteeVotes(m.address, 64),
      repo.venueChanges(m.address, 100),
      repo.venueBondClaims(m.address, 300),
    ]);
    const res = venueResolution(m, vcfg, idx.get(m.address), now);
    // The committee account is authoritative; the last indexed CommitteeSet stands in when it cannot be read.
    const committee = live ?? indexedSet;
    // The program's stage rules (votes.rs), after it moves the market with the clock (`settle` runs first): a vote in
    // the closed or voting phase before the resolution deadline; a dispute in the dispute window.
    const phase = venuePhase(m, vcfg, now);
    const voteOpen = !!vcfg && (phase === 'closed' || phase === 'voting') && now <= m.resolutionDeadline && m.totalVoters < 255;
    const disputeBond = vcfg ? requiredDisputeBond(m, vcfg) : null;
    const disputeOpen = phase === 'dispute_window' && !m.disputer && now <= m.disputeDeadline && (disputeBond ?? 0n) > 0n;
    const d = disputes[disputes.length - 1];
    return {
      market: m.address,
      market_id: m.id.toString(),
      n: m.n,
      resolution: res,
      phase,
      required_vote_bond: vcfg ? requiredVoteBond(m, vcfg).toString() : null,
      required_dispute_bond: disputeBond === null ? null : disputeBond.toString(),
      vote_open: voteOpen,
      dispute_open: disputeOpen,
      min_voters: vcfg?.minVoters ?? null,
      votes: votes.map((x) => ({
        voter: x.voter, outcome: x.outcome, bond: x.bond, first: x.first, evidence: x.evidence, signature: x.signature, slot: x.slot, block_time: x.blockTime,
      })),
      dispute: d
        ? { disputer: d.disputer, original_outcome: d.originalOutcome, proposed_outcome: d.proposedOutcome, bond: d.bond, disputed_at: d.disputedAt, signature: d.signature }
        : null,
      committee: {
        members: committee?.members ?? null,
        quorum: committee?.quorum ?? null,
        votes: cvotes.map((c) => ({ member: c.member, outcome: c.outcome, signature: c.signature, slot: c.slot, block_time: c.blockTime })),
        outcome: res.committee_outcome,
        deadline: res.committee_deadline,
      },
      bond_claims: claims,
      timeline: changes.map(venueChange),
    };
  });

  // The chart: outcome prices after the creation and after every indexed trade or LP change.
  // A market's trades and LP changes, newest first. Every one was relayed: the rows name no wallet, and the route
  // never joins them to anything that does.
  app.get('/v1/venue/markets/:id/trades', async (req): Promise<VenueTradesResponse> => {
    const v = venueOf();
    const address = marketRef((req.params as { id: string }).id, v.program, 'id');
    const p = q(req);
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const before = parseActivityCursor(p.before);
    const market = address.toBase58();
    if (!(await repo.venueStates([market])).has(market)) {
      // Not indexed (yet): the market must still exist to answer an empty page.
      const read = await v.state.readMarket(address, 'view');
      if (read.kind === 'missing') throw notFound('market_not_found', 'no venue market at this address');
      if (read.kind === 'foreign') throw notFound('not_a_venue_market', `this account is not a venue market (${read.reason})`);
    }
    const rows = await repo.venueActivity(market, { limit, before });
    const last = rows.length === limit ? rows[rows.length - 1] : undefined;
    return { market, trades: rows.map(venueActivityView), next: last ? `${last.slot}:${last.signature}:${last.ord}` : null };
  });

  // The newest buys and sells across every venue market, newest first (the dashboard's activity). Relayed, as on each
  // market's trades route: no row names a wallet.
  app.get('/v1/venue/activity', async (req): Promise<VenueActivityResponse> => {
    venueOf();
    const limit = intParam(q(req).limit, 'limit', 20, 1, 100);
    return { trades: (await repo.venueRecentTrades(limit)).map(venueRecentTradeView) };
  });

  // A wallet's votes, disputes and committee votes: public, wallet-signed resolution actions (nothing about trades,
  // LP, turbo bets or parlays, which are relayed and carry no wallet).
  app.get('/v1/venue/votes', async (req): Promise<VenueVoterResponse> => {
    const v = venueOf();
    const p = q(req);
    const voter = pubkeyParam(p.voter, 'voter');
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const now = Math.floor(Date.now() / 1000);
    const [votes, disputes, committee] = await Promise.all([
      repo.venueVotesBy(voter, limit),
      repo.venueDisputesBy(voter, limit),
      repo.venueCommitteeVotesBy(voter, limit),
    ]);
    const markets = [...new Set([...votes, ...disputes, ...committee].map((r) => r.market))];
    const voterKey = new PublicKey(voter);
    const votePdas = votes.map((r) => v.program.votePda(new PublicKey(r.market), voterKey));
    // Display reads, batched: VenueConfig (to move each market with the clock), every market, every Vote PDA.
    const [vcfg, reads, pdas, claims] = await Promise.all([
      v.state.getConfig().catch(() => null),
      v.state.viewMarkets(markets.map((m) => new PublicKey(m))),
      v.state.viewAccounts(votePdas),
      repo.venueBondClaimsBy(voter, markets, 2 * limit),
    ]);
    const byMarket = new Map<string, VenueMarket | null>(markets.map((m, i) => {
      const r = reads[i];
      return [m, r && r.kind === 'market' ? r.market : null];
    }));
    // The Vote PDA is closed when its bond is claimed (an account of another owner there is not a vote: unknown).
    const votePdaOpen = new Map<string, boolean | null>(votes.map((r, i) => {
      const info = pdas[i] ?? null;
      return [r.market, info === null ? false : info.owner.equals(v.program.programId) ? true : null];
    }));
    return voterView(voter, { votes, disputes, committee, claims }, { markets: byMarket, votePdaOpen }, vcfg, now);
  });

  app.get('/v1/venue/markets/:id/history', async (req): Promise<VenueHistoryResponse> => {
    const v = venueOf();
    const address = marketRef((req.params as { id: string }).id, v.program, 'id');
    const limit = intParam(q(req).limit, 'limit', 500, 1, 2_000);
    const fromSlot = intParam(q(req).from_slot, 'from_slot', 0, 0, Number.MAX_SAFE_INTEGER);
    const idx = (await repo.venueStates([address.toBase58()])).get(address.toBase58());
    let n: number | null = idx?.n ?? null;
    if (n === null) {
      // Not indexed (yet): the market must still exist to answer an empty history.
      const read = await v.state.readMarket(address, 'view');
      if (read.kind === 'missing') throw notFound('market_not_found', 'no venue market at this address');
      if (read.kind === 'foreign') throw notFound('not_a_venue_market', `this account is not a venue market (${read.reason})`);
      n = read.market.n;
    }
    const points = (await repo.venuePrices(address.toBase58(), { fromSlot, limit })).map(venuePricePoint);
    // A market that graduated from a launch opened at its pledged odds, not at the even split the indexer writes for a
    // creation: its 'create' point is the graduation's (§8 risk 2). Read only for a market with a 'create' point.
    const born = points.findIndex((p) => p.source === 'create');
    if (born >= 0 && n === 2) {
      const read = await v.state.readMarket(address, 'view');
      if (read.kind === 'market' && (read.market.launchLpRate[0] !== 0n || read.market.launchLpRate[1] !== 0n)) {
        const l = await v.state.readLaunch(v.program.launchPda(read.market.id), 'view');
        if (l.kind === 'launch' && l.launch.status === launchMath.LAUNCH_GRADUATED) {
          const bps = launchOpeningPrices(l.launch);
          points[born] = { ...points[born]!, prices: bps.map((b) => b / 10_000) };
        }
      }
    }
    return { market: address.toBase58(), n, points };
  });

  // ---- crowd-seeded launches (LAUNCH-DESIGN §5): the list, one launch, and the proposal the relayer signs ----

  /** The view of each launch; `marketExists` says whether its Market PDA already holds an account. */
  const launchViews = async (v: NonNullable<AppDeps['venue']>, launches: VenueLaunchAccount[], marketExists: (pda: PublicKey) => boolean | null) => {
    const now = Math.floor(Date.now() / 1000);
    const [meta, vcfg] = await Promise.all([repo.venueMetadataFor(launches.map((l) => hex(l.metadataHash))), v.state.getConfig().catch(() => null)]);
    return launches.map((l) => {
      const marketPda = v.program.marketPda(l.marketId);
      return launchView(l, meta.get(hex(l.metadataHash)), {
        now,
        paused: vcfg?.paused ?? 0,
        marketPda,
        marketExists: marketExists(marketPda),
        enforce: enforceStandards,
        hidden: cfg.venue.hidden.has(l.marketId.toString()),
      });
    });
  };

  app.get('/v1/venue/launches', async (req): Promise<VenueLaunchesResponse> => {
    const v = venueOf();
    const p = q(req);
    const status = p.status === undefined || p.status === '' ? undefined : p.status;
    if (status !== undefined && !(LAUNCH_STATUS_FILTERS as readonly string[]).includes(status)) {
      throw badRequest('bad_input', `status must be one of ${LAUNCH_STATUS_FILTERS.join(', ')}`);
    }
    const offset = intParam(p.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const [launches, markets] = await Promise.all([v.state.getLaunches(), v.state.getMarkets().catch(() => null)]);
    const views = await launchViews(v, [...launches.values()], (pda) => (markets ? markets.has(pda.toBase58()) : null));
    // Only listed launches: a text stored here (and passed, where enforced), never a hidden market id.
    let all = views.filter((l) => l.listed).sort((a, b) => b.created_at - a.created_at || (BigInt(b.market_id) > BigInt(a.market_id) ? 1 : -1));
    if (status) all = all.filter((l) => l.status === status);
    return { updated_at: Math.floor(Date.now() / 1000), count: all.length, offset, limit, launches: all.slice(offset, offset + limit) };
  });

  app.get('/v1/venue/launches/:id', async (req): Promise<VenueLaunch> => {
    const v = venueOf();
    const address = launchRef((req.params as { id: string }).id, v.program);
    const read = await v.state.readLaunch(address, 'view');
    if (read.kind === 'missing') throw notFound('launch_not_found', 'no launch at this address');
    if (read.kind === 'foreign') throw notFound('not_a_launch', `this account is not a launch (${read.reason})`);
    const market = await v.state.readMarket(v.program.marketPda(read.launch.marketId), 'view');
    const [view] = await launchViews(v, [read.launch], () => market.kind !== 'missing');
    return view!;
  });

  // Propose a launch (LAUNCH-DESIGN §1 step 1, §5): a stored Yes/No text, with its funding terms. The relayer signs and
  // pays `propose_launch`, so the proposer's wallet never appears; the API sees the client's IP, as for any request, and
  // logs only the route pattern. Every refusal comes before anything is sent (RelayService.proposeLaunch); a proposal
  // that passed them takes RATE_LAUNCH_PROPOSE_PER_HOUR from this client and RELAYER_LAUNCH_PROPOSALS_PER_DAY from all
  // (0 = proposals off). The answer names the launch; GET /v1/venue/launches/:id serves it at once (the cache is
  // dropped on send). 201 once confirmed, 202 when sent but not confirmed in time.
  app.post(LAUNCHES_PATH, async (req, reply): Promise<VenueLaunchProposeResponse> => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    venueOf();
    if (cfg.relayer.launchProposalsPerDay === 0) throw unavailable('launch_proposals_disabled', 'launch proposals are turned off on this server');
    const proposal = parseLaunchProposal(req.body);
    const ip = ipOf(req);
    const r = await deps.relayer.proposeLaunch(proposal, {
      budget: () => {
        const b = launchBudget.take(ip);
        if (!b.ok) throw launchRateLimited(b);
      },
    });
    reply.status(r.status === 'confirmed' ? 201 : 202);
    return { ...r, explorer: explorerTx(r.signature, cfg.cluster) };
  });

  // ---- turbo rounds (NEAR-PORT §2.2, actions 12–13) ----

  app.get('/v1/venue/rounds', async (req): Promise<TurboRoundsResponse> => {
    const v = venueOf();
    const p = q(req);
    const symbol = p.symbol === undefined || p.symbol === '' ? undefined : p.symbol;
    if (symbol !== undefined && !/^[\x21-\x7e]{1,16}$/.test(symbol)) throw badRequest('bad_input', 'symbol must be 1–16 printable ASCII characters');
    if (p.status !== undefined && p.status !== '' && !(p.status in ROUND_STATUS_FILTERS)) {
      throw badRequest('bad_input', `status must be one of ${Object.keys(ROUND_STATUS_FILTERS).join(', ')}`);
    }
    const status = p.status ? ROUND_STATUS_FILTERS[p.status] : undefined;
    const offset = intParam(p.offset, 'offset', 0, 0, 10_000);
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const now = Math.floor(Date.now() / 1000);
    // Live accounts are authoritative; the index adds closed rounds and keeps the order. A round the indexer has not
    // stored yet still shows from its account.
    const [live, page] = await Promise.all([v.state.getRounds(), repo.venueRounds({ symbol, status, offset: 0, limit: offset + limit })]);
    const seen = new Set(page.rounds.map((r) => r.round));
    const fresh = [...live.values()].filter((r) => !seen.has(r.address) && (symbol === undefined || r.symbol === symbol) && (status === undefined || r.status === status));
    const views: TurboRound[] = [
      ...page.rounds.map((r) => turboRoundView(live.get(r.round) ?? null, r, now, marginSec)),
      ...fresh.map((r) => turboRoundView(r, null, now, marginSec)),
    ]
      .filter((r) => p.status === undefined || p.status === '' || r.status === p.status)
      .sort((a, b) => b.open_ts - a.open_ts || (a.round < b.round ? -1 : 1));
    return { updated_at: now, count: page.total + fresh.length, offset, limit, rounds: views.slice(offset, offset + limit) };
  });

  app.get('/v1/venue/rounds/:id', async (req): Promise<TurboRound> => {
    const v = venueOf();
    const address = roundRef((req.params as { id: string }).id, v.program);
    const [read, idx] = await Promise.all([v.state.readRound(address, 'view'), repo.venueRound(address.toBase58())]);
    if (read.kind === 'foreign') throw notFound('not_a_turbo_round', `this account is not a turbo round (${read.reason})`);
    const live = read.kind === 'round' ? read.round : null;
    if (!live && !idx) throw notFound('round_not_found', 'no turbo round at this address (on chain or indexed)');
    return turboRoundView(live, idx, Math.floor(Date.now() / 1000), marginSec);
  });

  app.get('/v1/venue/turbo/feeds', async (): Promise<TurboFeedsResponse> => {
    const v = venueOf();
    const feeds = await v.state.getFeeds();
    const now = Math.floor(Date.now() / 1000);
    // Each price account is read by its owner (Pyth or Chainlink); Chainlink ones on a ~1 s cache. Hermes's live price
    // is for Pyth feeds only.
    const oracles = feeds.map((f) => oracleOf(f.feedId, f.priceAccount));
    const prices = await Promise.all(feeds.map((f, i) => v.state.getPrice(f.priceAccount, oracles[i])));
    return {
      updated_at: now,
      feeds: feeds.map((f, i) => turboFeedView(f, prices[i]!, now, oracles[i] === 'pyth' ? (deps.livePrices?.latest(f.feedId, now) ?? null) : null)),
    };
  });

  // ---- parlays (actions 14–15): read from chain, never from the index ----

  app.get('/v1/venue/parlay', async (): Promise<ParlayPoolResponse> => {
    const v = venueOf();
    const [{ slot, read }, vcfg] = await Promise.all([v.state.getParlayGlobals(), v.state.getConfig().catch(() => null)]);
    return parlayPoolView(requireGlobals(read), vcfg, slot, Math.floor(Date.now() / 1000));
  });

  app.get('/v1/venue/parlay/legs', async (req): Promise<ParlayLegsResponse> => {
    const v = venueOf();
    const p = q(req);
    const offset = intParam(p.offset, 'offset', 0, 0, 10_000);
    const limit = intParam(p.limit, 'limit', 50, 1, 200);
    const now = Math.floor(Date.now() / 1000);
    const [{ read }, legs] = await Promise.all([v.state.getParlayGlobals(), v.state.getParlayLegs()]);
    const g = requireGlobals(read);
    // Approved, ACTIVE and open (with the relayer's margin before close, as a buy needs), soonest close first.
    const open = legs.markets
      .filter((m) => m.parlayLeg && legOpen(m, now, marginSec))
      .sort((a, b) => a.closeTs - b.closeTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = open.slice(offset, offset + limit);
    const meta = await repo.venueMetadataFor(page.map((m) => m.metadataHash));
    return {
      updated_at: now,
      slot: legs.slot,
      count: open.length,
      offset,
      limit,
      legs: page.map((m) => parlayLegView(m, g, legs.slot, meta.get(m.metadataHash))),
    };
  });

  app.get('/v1/venue/parlay/quote', async (req): Promise<ParlayQuoteResponse> => {
    const v = venueOf();
    const p = q(req);
    const slip = parseSlip(p.legs);
    const stake = decodeU64('stake', p.stake);
    const minPayout = p.min_payout === undefined || p.min_payout === '' ? 0n : decodeU64('min_payout', p.min_payout);
    const slippageBps = intParam(p.slippage_bps, 'slippage_bps', 100, 0, 5_000);
    const now = Math.floor(Date.now() / 1000);
    // Read now, never cached: VenueConfig, then the pool and every leg in one call at one slot (K-1 prices the legs on
    // that slot's snapshot). Both go out in the same batch.
    const [vcfg, read] = await Promise.all([v.state.getConfig(true), v.state.readSlip(slip.map((l) => v.program.marketPda(l.marketId)))]);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    const g = requireGlobals(read.globals);
    const legs = slip.map((l, i) => {
      const r = read.legs[i]!;
      return { ...l, market: r.kind === 'market' ? r.market : null };
    });
    const c = checkSlip({ cfg: vcfg, g, legs, stake, minPayout, now, slot: read.slot, marginSec });
    const qt = c.quote;
    // The relayer's fee for parlay_buy now (with the Ticket's rent): the note to spend is stake + fee.
    const fee = deps.relayer ? await deps.relayer.venueRelayFee(VENUE_ACTION.PARLAY_BUY).then((r) => r.fee).catch(() => null) : null;
    return {
      ok: c.refusal === null,
      refusal: c.refusal,
      refusal_code: c.refusal ? PARLAY_ERRORS[c.refusal]![0] : null,
      refusal_leg: c.leg,
      stake: stake.toString(),
      legs: slip.map((l, i) => {
        const pl = qt?.legs[i];
        return {
          market_id: l.marketId.toString(),
          market: v.program.marketPda(l.marketId).toBase58(),
          outcome: l.outcome,
          odds_bps: pl ? pl.oddsBps.toString() : null,
          depth: pl ? pl.depth.toString() : null,
          cap_bps: pl ? pl.capBps : null,
          max_payout: pl ? pl.maxPayout.toString() : null,
          exposure: pl ? pl.exposure.toString() : null,
          exposure_room: pl && pl.exposureRoom !== null ? pl.exposureRoom.toString() : null,
        };
      }),
      combined_odds_bps: qt ? qt.combinedOddsBps.toString() : null,
      payout: qt ? qt.payout.toString() : null,
      fee_bps: g.feeBps,
      fee_if_won: qt ? qt.feeIfWon.toString() : null,
      net_if_won: qt ? qt.netIfWon.toString() : null,
      max_stake: qt ? qt.maxStake.toString() : null,
      leg_margin_bps: g.legMarginBps,
      min_payout: qt ? withSlippage(qt.payout, slippageBps).toString() : null,
      slippage_bps: slippageBps,
      relayer_fee: fee === null ? null : fee.toString(),
      out_amount: fee === null ? null : (stake + fee).toString(),
      pool: g.pool.toString(),
      exposure: g.exposure.toString(),
      slot: read.slot,
      read_at: now,
    };
  });

  app.get('/v1/venue/parlay/tickets/:address', async (req): Promise<ParlayTicketResponse> => {
    const v = venueOf();
    const address = ticketRef((req.params as { address: string }).address, v.program);
    const read = await v.state.readTicket(address, 'view');
    if (read.kind === 'missing') throw notFound('ticket_not_found', 'no parlay ticket at this address (a finished ticket may be closed)');
    if (read.kind === 'foreign') throw notFound('not_a_parlay_ticket', `this account is not a parlay ticket (${read.reason})`);
    const t = read.ticket;
    const vcfg = await v.state.getConfig();
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    // Every leg settled on read with the venue's state machine, as a claim settles it on use.
    const legs = await v.state.readSlip(t.legs.map((l) => v.program.marketPda(l.marketId)), null, 'view');
    const now = Math.floor(Date.now() / 1000);
    const c = checkClaim(t, legs.legs.map((r) => (r.kind === 'market' ? r.market : null)), vcfg, now);
    return parlayTicketView(t, c, v.program, now);
  });

  // ---- wallet ----

  // SOL and the cluster's USDC of one wallet through the server's RPC (cached 10 s), so browsers do not hit the
  // public devnet RPC. Per-IP limited like every read; the address is never logged.
  app.get('/v1/wallet/:address/balances', async (req): Promise<WalletBalancesResponse> => {
    if (!deps.balances) throw unavailable('balances_disabled', 'wallet balances are not enabled on this server');
    const owner = decodePubkey('address', (req.params as { address: string }).address);
    const b = await deps.balances.get(owner);
    return { address: b.address, sol: b.lamports.toString(), usdc: b.usdc.toString(), usdc_mint: b.mint, usdc_account: b.usdcAccounts > 0, read_at: b.readAt };
  });

  app.get('/v1/venue/quote', async (req): Promise<VenueQuoteResponse> => {
    const v = venueOf();
    const p = q(req);
    const action = (p.action ?? '') as VenueQuoteAction;
    if (!VENUE_QUOTE_ACTIONS.includes(action)) throw badRequest('bad_action', `action must be one of ${VENUE_QUOTE_ACTIONS.join(', ')}`);
    const address = marketRef(p.market, v.program);
    const amount = decodeU64('amount', p.amount);
    if (amount === 0n) throw badRequest('bad_amount', 'amount must be > 0');
    const outcome = p.outcome === undefined || p.outcome === '' ? null : intParam(p.outcome, 'outcome', 0, 0, 255);
    // lp_withdraw: the LP class of the notes (0 regular, 1 founder: the creator's LP, which alone earns the creator fee).
    const lpClass = p.side === undefined || p.side === '' ? 0 : intParam(p.side, 'side', 0, 0, 255);
    const slippageBps = intParam(p.slippage_bps, 'slippage_bps', 100, 0, 5_000);
    // Quotes read VenueConfig and the Market now (never the cache, never the indexer), in one batch.
    const [vcfg, read] = await Promise.all([v.state.getConfig(true), v.state.readMarket(address)]);
    if (!vcfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');
    if (read.kind === 'missing') throw notFound('market_not_found', 'no venue market at this address');
    if (read.kind === 'foreign') throw notFound('not_a_venue_market', `this account is not a venue market (${read.reason})`);
    try {
      const lp = action === 'lp_add' || action === 'lp_withdraw';
      const now = Math.floor(Date.now() / 1000);
      // What the relayer would refuse anyway (pauses, a trade at or past close_ts) is refused here with the same code.
      checkVenueMarket(vcfg, read.market, VENUE_RELAY_ACTION[action], now, marginSec);
      const r = quoteVenue(read.market, vcfg, { action, outcome: lp ? null : outcome, amountIn: amount, now, lpClass });
      return venueQuoteView(read.market.address, r, slippageBps);
    } catch (e) {
      if (e instanceof VenueQuoteError) throw badRequest(e.code, e.message, e.details);
      throw e;
    }
  });

  /** The resolver's standards check, or 503 when this server has no internal token to ask it with. */
  const standardsChecker = (): StandardsChecker => {
    if (!cfg.evidence.internalToken || !deps.standards) throw standardsUnavailable('the market standards check is not configured on this server; nothing was stored');
    return deps.standards;
  };
  /** One market text through the resolver's standards check; anything but a verdict is 503 (fails closed). */
  const checkStandards = async (input: StandardsInput): Promise<StandardsVerdict> => {
    const checker = standardsChecker();
    try {
      return await checker.check(input);
    } catch (e) {
      if (!(e instanceof StandardsUnavailable)) throw e;
      app.log.warn({ err: e.message }, 'market standards check unavailable');
      throw standardsUnavailable(undefined, e.retryAfterSec);
    }
  };

  // The body of a market's metadata (only its hash is on chain). Per-IP limited like the other writes.
  // MARKET_STANDARDS=enforce (docs/solana/MARKET-STANDARDS.md): a new text is checked by the resolver first, a model
  // call with its own budget (MARKET_STANDARDS_PER_IP_HOUR, MARKET_STANDARDS_DAILY_CAP: 429 standards_rate_limited
  // before any call). One that breaks a standard is refused (422 breaks_market_standards), and one that cannot be
  // checked too (503 standards_unavailable): nothing is stored either way, so no market is listed with it. A text
  // stored already is answered as before, without a call and without using the budget.
  app.post(METADATA_PATH, { bodyLimit: 8 * 1024 }, async (req, reply): Promise<VenueMetadataPostResponse> => {
    const v = venueOf();
    const c = canonicalMetadata(req.body, (id) => v.program.marketPda(id));
    let verdict: StandardsVerdict | null = null;
    if (enforceStandards && !(await repo.getVenueMetadata(c.hashHex))) {
      standardsChecker();
      const budget = standardsBudget.take(ipOf(req));
      if (!budget.ok) throw standardsRateLimited(budget);
      verdict = await checkStandards(standardsInput(c.doc));
      if (verdict.violated.length) throw breaksStandards(verdict.violated);
    }
    const created = await repo.putVenueMetadata({
      hash: c.hashHex,
      marketId: c.marketId.toString(),
      market: c.marketPda.toBase58(),
      body: c.body,
      category: c.doc.category,
      ...(verdict ? { standardsCheckedAt: verdict.checkedAt, standardsModel: verdict.model } : {}),
    });
    reply.status(created ? 201 : 200);
    return { hash: c.hashHex, market_id: c.marketId.toString(), market_pda: c.marketPda.toBase58(), created, bytes: c.bytes };
  });

  app.get(`${METADATA_PATH}/:hash`, async (req): Promise<VenueMetadataResponse> => {
    venueOf();
    const hash = parseHashHex((req.params as { hash: string }).hash);
    const row = await repo.getVenueMetadata(hash);
    if (!row) throw notFound('metadata_not_found', 'no metadata was posted under this hash');
    return { hash: row.hash, market_id: row.marketId, market_pda: row.market, metadata: JSON.parse(row.body), created_at: row.createdAt };
  });

  // ---- evidence pots (EVIDENCE-DESIGN §5) ----

  const evidenceOf = () => {
    if (!deps.evidence) throw unavailable('evidence_disabled', 'evidence pots are not enabled on this server');
    return deps.evidence;
  };
  /** The internal routes (the AI judge and voter): the x-evidence-token header, compared in constant time. */
  const requireEvidenceToken = (req: FastifyRequest) => {
    const token = cfg.evidence.internalToken;
    if (!token) throw unavailable('evidence_internal_disabled', 'EVIDENCE_INTERNAL_TOKEN_FILE is not configured on this server');
    const given = String(req.headers['x-evidence-token'] ?? '');
    if (given.length !== token.length || !timingSafeEqual(Buffer.from(given), Buffer.from(token))) {
      throw new ApiError(401, 'unauthorized', 'x-evidence-token required');
    }
  };

  // The pot, its forecast path and items, read from chain; content (with its salt) only once now ≥ cutoff.
  app.get('/v1/evidence/:marketId', async (req) => evidenceOf().view(parseMarketId((req.params as { marketId: string }).marketId)));

  // Content after its commit: accepted only for an item of that market already on chain with that hash. Its own body
  // limit (3.5 MiB): up to two attached files of 1 MiB come base64 in the body.
  app.post('/v1/evidence/:marketId/content', { bodyLimit: EVIDENCE_LIMITS.CONTENT_BODY_BYTES }, async (req, reply) => {
    const ev = evidenceOf();
    const r = await ev.postContent(parseMarketId((req.params as { marketId: string }).marketId), req.body);
    reply.status(r.created ? 201 : 200);
    return { hash: r.hash, index: r.index };
  });

  // An attached file, from its pot's cutoff (404 file_not_found before it, whether or not the file exists): the bytes
  // under the stored type, with headers that keep a browser from running or sniffing them.
  app.get('/v1/evidence/:marketId/files/:sha256', async (req, reply) => {
    const p = req.params as { marketId: string; sha256: string };
    const f = await evidenceOf().file(parseMarketId(p.marketId), parseHash(p.sha256, 'sha256'));
    reply.headers(evidenceFileHeaders(f));
    return reply.send(Buffer.from(f.data));
  });

  // Evidence handles (optional): a name for an ed25519 key that signs items, first come and never changed.
  app.post('/v1/evidence/handles', async (req, reply) => {
    const r = await evidenceOf().registerHandle(req.body);
    reply.status(r.created ? 201 : 200);
    return { name: r.name, key: r.key };
  });
  app.get('/v1/evidence/handles/:name', async (req) => evidenceOf().handle((req.params as { name: string }).name));

  // The handles' record: revealed signed items, their verdicts and what settled items earned (cached 60 s).
  app.get('/v1/evidence/board', async () => evidenceOf().board());

  // Judge receipts: verdict and numbers until the pot's cutoff, whole after.
  app.get('/v1/evidence/receipts/:hash', async (req) => evidenceOf().receipt(parseHash((req.params as { hash: string }).hash), 'evidence'));

  // The AI resolver's vote receipts (written after close, never redacted): the link a vote's evidence string holds.
  app.get('/v1/ai/receipts/:hash', async (req) => evidenceOf().receipt(parseHash((req.params as { hash: string }).hash), 'vote'));

  app.get('/internal/evidence/:marketId/content/:hash', async (req) => {
    const ev = evidenceOf();
    requireEvidenceToken(req);
    const p = req.params as { marketId: string; hash: string };
    return ev.internalContent(parseMarketId(p.marketId), parseHash(p.hash));
  });

  // A judge receipt whole, before the cutoff too (the judge's own, read back after a restart).
  app.get('/internal/receipts/:hash', async (req) => {
    const ev = evidenceOf();
    requireEvidenceToken(req);
    return ev.internalReceipt(parseHash((req.params as { hash: string }).hash));
  });

  app.post('/internal/receipts', { bodyLimit: 80 * 1024 }, async (req, reply) => {
    const ev = evidenceOf();
    requireEvidenceToken(req);
    const r = await ev.putReceipt(req.body);
    reply.status(r.created ? 201 : 200);
    return r;
  });

  // Market standards backfill (operator; x-evidence-token): checks up to `limit` (default 10, at most 50) stored texts
  // never checked, in hash order after `after`, and records the passes. A text that breaks a standard is not deleted: it
  // is returned so the operator can hide its market (VENUE_HIDDEN_MARKETS) and have the admin cancel it; markets hidden
  // already are skipped. The batch stops at the first resolver failure; what was checked before it stays recorded, and
  // `next` resumes after it. Works with MARKET_STANDARDS=off too, so the stored texts can be checked before enforcing.
  app.post('/internal/venue/standards/backfill', async (req): Promise<StandardsBackfillResponse> => {
    requireEvidenceToken(req);
    const body = (req.body ?? {}) as { limit?: unknown; after?: unknown };
    if (typeof body !== 'object' || Array.isArray(body)) throw badRequest('bad_input', 'body must be {"limit"?: 1..50, "after"?: hash}');
    const limit = body.limit ?? 10;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) throw badRequest('bad_input', 'limit must be an integer from 1 to 50');
    const after = body.after === undefined || body.after === null ? '' : parseHashHex(body.after, 'after');
    if (!deps.standards) throw standardsUnavailable('the market standards check is not configured on this server');
    const unchecked = (await repo.uncheckedVenueMetadata()).filter((r) => r.hash > after);
    const hidden = unchecked.filter((r) => cfg.venue.hidden.has(r.marketId)).length;
    const todo = unchecked.filter((r) => !cfg.venue.hidden.has(r.marketId));
    const passed: StandardsBackfillResponse['passed'] = [];
    const violated: StandardsBackfillResponse['violated'] = [];
    let last = after;
    let failed = false;
    for (const r of todo.slice(0, limit)) {
      const doc = JSON.parse(r.body) as VenueMetadataResponse['metadata'];
      let verdict: StandardsVerdict;
      try {
        verdict = await checkStandards(standardsInput(doc));
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'standards_unavailable') throw e;
        failed = true;
        break;
      }
      if (verdict.violated.length) {
        violated.push({ hash: r.hash, market_id: r.marketId, market_pda: r.market, question: doc.question, violated: verdict.violated });
      } else {
        await repo.markVenueMetadataChecked(r.hash, verdict.checkedAt, verdict.model);
        passed.push({ hash: r.hash, market_id: r.marketId, checked_at: verdict.checkedAt });
      }
      last = r.hash;
    }
    if (failed && !passed.length && !violated.length) throw standardsUnavailable('the market standards check is unavailable right now; nothing was checked, try again shortly');
    const remaining = todo.filter((r) => r.hash > last).length;
    req.log.info({ passed: passed.length, violated: violated.length, remaining }, 'market standards backfill');
    return {
      checked: passed.length + violated.length,
      passed,
      violated,
      hidden_skipped: hidden,
      remaining,
      next: remaining ? last || null : null,
      stopped: failed ? 'standards_unavailable' : null,
    };
  });

  // ---- operator ----

  app.post('/v1/admin/relayer/pause', async (req) => {
    requireAdmin(req);
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    const body = req.body as { paused?: unknown } | undefined;
    if (typeof body?.paused !== 'boolean') throw badRequest('bad_input', 'body must be {"paused": true|false}');
    deps.relayer.paused = body.paused;
    req.log.warn({ paused: body.paused }, 'relayer pause toggled by operator');
    return { paused: deps.relayer.paused };
  });

  // Deployment bootstrap: the relayer creates (pays for, owns) the global lookup table, or returns the existing one.
  app.post('/v1/admin/alts/global', async (req): Promise<AdminGlobalAltResponse> => {
    requireAdmin(req);
    const relayer = deps.relayer;
    if (!relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    const t = await relayer.prepareGlobal();
    if (!t) throw unavailable('not_initialized', 'the Veiled program is not initialized');
    req.log.info({ alt: t.address, entries: t.entries }, 'global lookup table ready');
    return { address: t.address, entries: t.entries, tables: await relayer.opts.alts.addresses() };
  });

  // Deployment bootstrap for the venue: its program, VenueConfig and vault in the relayer's lookup table.
  app.post('/v1/admin/alts/venue', async (req): Promise<AdminVenueAltResponse> => {
    requireAdmin(req);
    const relayer = deps.relayer;
    if (!relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    venueOf();
    const t = await relayer.prepareVenue();
    if (!t) throw unavailable('not_initialized', 'the Veiled program is not initialized');
    req.log.info({ alt: t.address, entries: t.entries }, 'venue lookup table ready');
    return { address: t.address, entries: t.entries, tables: await relayer.opts.alts.addresses() };
  });

  // §12 F-05: external markets register unlisted. This prepares `set_market_listed` for Config.admin (a multisig on
  // mainnet) to sign; the server never holds the admin key and returns the transaction unsigned.
  app.post('/v1/admin/markets/:market/list', async (req): Promise<AdminListMarketResponse> => {
    requireAdmin(req);
    const p = deps.program;
    if (!p || !deps.state || !deps.latestBlockhash) throw unavailable('program_unavailable', 'the Veiled program is not configured on this server');
    if (!p.instructionAccounts('set_market_listed')) throw unavailable('not_supported', 'this program version has no set_market_listed');
    const market = decodePubkey('market', (req.params as { market: string }).market);
    const body = (req.body ?? {}) as { listed?: unknown };
    if (body.listed !== undefined && typeof body.listed !== 'boolean') throw badRequest('bad_input', 'body must be {"listed": true|false}');
    const listed = body.listed ?? true;
    const onchain = await deps.state.getConfig(true);
    if (!onchain) throw unavailable('not_initialized', 'the Veiled program is not initialized');
    const rec = await deps.state.getRecord(market);
    if (!rec) throw notFound('market_not_registered', 'market is not registered with Veiled');
    const admin = new PublicKey(onchain.admin);
    const record = p.marketRecordPda(market);
    const ix = p.buildInstruction('set_market_listed', { admin, config: p.configPda, record }, { listed });
    const { blockhash, lastValidBlockHeight } = await deps.latestBlockhash();
    const tx = new Transaction({ feePayer: admin, blockhash, lastValidBlockHeight }).add(ix);
    req.log.warn({ listed }, 'prepared set_market_listed for the admin');
    return {
      market: market.toBase58(),
      record: record.toBase58(),
      listed,
      admin: admin.toBase58(),
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
      recent_blockhash: blockhash,
      last_valid_block_height: lastValidBlockHeight,
    };
  });

  return app;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
