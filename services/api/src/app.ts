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
import type { RelayService } from './relayer/relayer.js';
import { parseRelayBody } from './relayer/request.js';
import type { RpcStatus } from './chain/rpc.js';
import { ProviderUnavailable, ScreeningRefused, type ScreeningService } from './screening/screening.js';
import type {
  AdminGlobalAltResponse, AdminListMarketResponse,
  ClusterName,
  ConfigResponse,
  HealthResponse,
  MarketDetailResponse,
  MarketsResponse,
  NullifiersResponse,
  PricePoint,
  ScreenResponse,
  TreeResponse,
  TreeRootResponse,
} from './sdk.js';
import { ApiError, badRequest, notFound, tooMany, unavailable } from './util/errors.js';
import { decodePubkey, decodeU64, hex, InputError, isPubkey } from './util/bytes.js';
import { clientIp, SlidingWindowLimiter } from './util/rate-limit.js';
import { MAX_VALID_FOR, TREE_CAPACITY, type VeiledProgram } from './veiled/program.js';
import type { VeiledState } from './veiled/state.js';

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
  rpcStatus: () => Promise<RpcStatus>;
  /** Recent blockhash for unsigned admin transactions (POST /v1/admin/markets/:market/list). */
  latestBlockhash?: () => Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  version: string;
  startedAt?: number;
  /** Log destination (tests capture logs to check that no IP or wallet address is written). Default stdout. */
  logStream?: { write(line: string): void };
}

const ACTIONS = new Set(['buy', 'sell', 'redeem', 'withdraw']);

const REGISTER_PATH = /^\/v1\/markets\/[^/]+\/register\/?$/;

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

  const readLimit = new SlidingWindowLimiter(cfg.rate.readPerMin, 60_000);
  const screenLimit = new SlidingWindowLimiter(cfg.rate.screenPerMin, 60_000);
  const relayLimit = new SlidingWindowLimiter(cfg.rate.relayPerMin, 60_000, cfg.rate.relayGlobalPerMin);
  const registerLimit = new SlidingWindowLimiter(cfg.rate.registerPerMin, 60_000);
  const isRegister = (path: string) => REGISTER_PATH.test(path);
  const ipOf = (req: FastifyRequest) => clientIp(req.headers['x-forwarded-for'], req.socket.remoteAddress, cfg.trustedProxies);

  app.addHook('onRequest', async (req) => {
    const ip = ipOf(req);
    const path = req.url.split('?')[0];
    const limiter =
      path === '/v1/relay' ? relayLimit : path === '/v1/screen' ? screenLimit : req.method === 'POST' && isRegister(path) ? registerLimit : readLimit;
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
    };
  });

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

  app.get('/v1/quote', async (req) => {
    if (!deps.relayer) throw unavailable('relayer_disabled', 'the relayer is not enabled on this server');
    const p = q(req);
    const action = p.action ?? '';
    if (!ACTIONS.has(action)) throw badRequest('bad_action', 'action must be buy, sell, redeem or withdraw');
    const amount = decodeU64('amount', p.amount);
    if (amount === 0n) throw badRequest('bad_amount', 'amount must be > 0');
    const side = p.side === undefined ? undefined : Number(p.side);
    if (p.market !== undefined) pubkeyParam(p.market, 'market');
    if (p.recipient !== undefined) pubkeyParam(p.recipient, 'recipient');
    return deps.relayer.quote({
      action: action as 'buy' | 'sell' | 'redeem' | 'withdraw',
      market: p.market,
      side,
      amount,
      slippageBps: intParam(p.slippage_bps, 'slippage_bps', 100, 0, 5_000),
      recipient: p.recipient,
    });
  });

  // ---- tree + nullifiers (indexer) ----

  // §12 F-02: one tree per id; `?tree=` picks it (default: the active tree). Leaf indexes restart at 0 per tree.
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

  // ---- markets ----

  app.get('/v1/markets', async (req): Promise<MarketsResponse> => {
    const { name, view } = clusterOf(req);
    await view.index.ready().catch(() => undefined);
    if (view.index.updatedAt === null) throw unavailable('markets_unavailable', 'the market index has not loaded yet');
    const p = q(req);
    if (p.status && !['live', 'expired', 'resolved'].includes(p.status)) throw badRequest('bad_status', 'status must be live, expired or resolved');
    const all = view.index.list({
      status: p.status,
      collateral: p.collateral ? pubkeyParam(p.collateral, 'collateral') : undefined,
      registered: p.registered === undefined ? undefined : p.registered === 'true' || p.registered === '1',
      q: p.q?.slice(0, 64),
    });
    const offset = intParam(p.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(p.limit, 'limit', all.length || 1, 1, 10_000);
    return { cluster: name, updated_at: view.index.updatedAt, count: all.length, markets: all.slice(offset, offset + limit) };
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
