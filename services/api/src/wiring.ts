// Builds every component from Config: storage, RPC, market indexes (primary + read-only mainnet), Radar, screening,
// the Veiled program view, the indexer and the relayer. server.ts starts them; tests build pieces directly.
import { existsSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import { fileURLToPath } from 'node:url';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp, type AppDeps, type ClusterView } from './app.js';
import { WalletBalances } from './chain/balances.js';
import { makeConnection, rpcStatus } from './chain/rpc.js';
import { DEFAULT_VEILED_PROGRAM_ID, type Config } from './config.js';
import { Repository } from './db/repository.js';
import { Indexer } from './indexer/indexer.js';
import { SwapHistory } from './markets/history.js';
import { MarketIndex } from './markets/market-index.js';
import { Radar } from './markets/radar.js';
import { AltManager } from './relayer/alt.js';
import { RelayService } from './relayer/relayer.js';
import { PYTH_SOL_USD_FEED_ID, PythSolUsd } from './relayer/sol-price.js';
import { TxSender } from './relayer/sender.js';
import { ScreeningSigner } from './screening/attestation.js';
import { DenylistProvider, RangeProvider, ScreeningService } from './screening/screening.js';
import { PM_AMM_USDC, decidesAtSeconds, type ClusterName } from './sdk.js';
import { ProofVerifier } from './veiled/ext.js';
import { VeiledProgram } from './veiled/program.js';
import { VeiledState } from './veiled/state.js';
import { VENUE_STATUS, VenueProgram } from './venue/program.js';
import { VenueState } from './venue/state.js';
import { HermesStream, pythFeedIds } from './venue/hermes.js';
import { EvidenceService, EvidenceState } from './venue/evidence.js';
import { HttpStandardsChecker } from './venue/standards.js';

export const VERSION = '0.1.0';
const DEFAULT_VK = fileURLToPath(new URL('../../../circuits/build/verification_key.json', import.meta.url));

export interface Service {
  app: Awaited<ReturnType<typeof buildApp>>;
  deps: AppDeps;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export async function createService(cfg: Config, opts: { vkPath?: string } = {}): Promise<Service> {
  const repo = await Repository.open(cfg.databaseUrl);
  const conn = makeConnection(cfg.rpcUrl, cfg.rpcWsUrl);

  const program = cfg.veiledProgramId ? VeiledProgram.load(cfg.veiledProgramId, cfg.veiledIdlPath) : undefined;
  const state = program ? new VeiledState(program, conn) : undefined;
  // NEAR-PORT §2.1: the venue (private actions 5–13 CPI into it). Off when VENUE_PROGRAM_ID=none.
  const venueProgram = cfg.venueProgramId ? new VenueProgram(new PublicKey(cfg.venueProgramId)) : undefined;
  const venueState = venueProgram ? new VenueState(venueProgram, conn, { marketsMs: cfg.venue.refreshSec * 1000, accountMs: cfg.venue.accountCacheMs }) : undefined;
  const venue = venueProgram && venueState ? { program: venueProgram, state: venueState } : undefined;
  // Evidence pots (EVIDENCE-DESIGN §5) live on the venue program: on with it.
  // The board settles an item once its market is final: the winner when resolved, 0 when cancelled.
  const outcomes = venueState
    ? async () => {
        const out = new Map<string, number>();
        for (const m of (await venueState.getMarkets()).values()) {
          if (m.status === VENUE_STATUS.RESOLVED && m.winner > 0) out.set(m.id.toString(), m.winner);
          else if (m.status === VENUE_STATUS.CANCELLED) out.set(m.id.toString(), 0);
        }
        return out;
      }
    : undefined;
  const evidence = venueProgram ? new EvidenceService({ state: new EvidenceState(venueProgram.programId, conn), repo, ...(outcomes ? { outcomes } : {}) }) : undefined;

  const signer = cfg.screening.secretKey ? new ScreeningSigner(cfg.screening.secretKey) : undefined;
  const provider = cfg.screening.range ? new RangeProvider(cfg.screening.range) : new DenylistProvider(cfg.screening.denylist);
  const screening = new ScreeningService(provider, signer, {
    ttlSec: cfg.screening.ttlSec,
    cluster: cfg.clusterCode,
    programId: new PublicKey(cfg.veiledProgramId ?? DEFAULT_VEILED_PROGRAM_ID),
  });

  // Placeholder logger until the app exists (components log through the app logger once built).
  const deps = {} as AppDeps;
  const log = () => (deps as { app?: { log: FastifyBaseLogger } }).app?.log;
  const proxyLog = new Proxy({} as FastifyBaseLogger, {
    get: (_t, k) => {
      const l = log() as unknown as Record<string, unknown> | undefined;
      const v = l?.[k as string];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(l) : () => undefined;
    },
  });

  const clusters: Partial<Record<ClusterName, ClusterView>> = {};
  const authority = program?.authorityPda.toBase58();
  const primaryIndex = new MarketIndex({
    cluster: cfg.cluster,
    rpc: conn,
    usdcMint: cfg.usdcMint,
    repo,
    registrations: state,
    log: proxyLog,
    refreshSec: cfg.markets.refreshSec,
  });
  clusters[cfg.cluster] = {
    index: primaryIndex,
    radar: new Radar({ index: primaryIndex, rpc: conn, veiledAuthority: authority, cacheSec: cfg.markets.radarCacheSec }),
    history: new SwapHistory({ cluster: cfg.cluster, rpc: conn, repo, maxTx: cfg.markets.historyMaxTx, log: proxyLog }),
  };
  if (cfg.cluster !== 'mainnet' && cfg.mainnetRpcUrl) {
    // Read-only: real public positions on mainnet. No relayer, no indexer, no transactions.
    const mconn = makeConnection(cfg.mainnetRpcUrl);
    const mindex = new MarketIndex({ cluster: 'mainnet', rpc: mconn, usdcMint: PM_AMM_USDC.mainnet, repo, log: proxyLog, refreshSec: Math.max(cfg.markets.refreshSec, 60) });
    clusters.mainnet = {
      index: mindex,
      radar: new Radar({ index: mindex, rpc: mconn, veiledAuthority: authority, cacheSec: cfg.markets.radarCacheSec }),
      history: new SwapHistory({ cluster: 'mainnet', rpc: mconn, repo, maxTx: cfg.markets.historyMaxTx, log: proxyLog }),
    };
  }

  // The live turbo price (Pyth Hermes), for display, when the venue is on and a Pyth API key is set: the enabled Pyth
  // feeds only (never a Chainlink feed's id). With RELAYER_SOL_USD=pyth the relayer prices its fees at Hermes's SOL/USD
  // first, so that id is streamed too, whichever oracle the SOL turbo feed reads.
  const livePrices =
    venueState && cfg.pyth.apiKey
      ? new HermesStream({
          url: cfg.pyth.hermesUrl,
          apiKey: cfg.pyth.apiKey,
          feedIds: async () => pythFeedIds(await venueState.getFeeds(), cfg.relayer.enabled && cfg.relayer.solUsd === 'pyth' ? [PYTH_SOL_USD_FEED_ID] : []),
          log: proxyLog,
        })
      : undefined;

  let relayer: RelayService | undefined;
  let indexer: Indexer | undefined;
  if (program && state && cfg.relayer.enabled && cfg.relayer.keypair) {
    const payer = cfg.relayer.keypair;
    const sender = new TxSender(conn, payer, { priorityMicroLamports: cfg.relayer.priorityMicroLamports, confirmTimeoutSec: cfg.relayer.confirmTimeoutSec });
    const vkPath = opts.vkPath ?? cfg.vkPath ?? DEFAULT_VK;
    relayer = new RelayService({
      program,
      state,
      rpc: conn,
      repo,
      payer,
      sender,
      alts: new AltManager({ rpc: conn, repo, payer, sender, log: proxyLog }),
      screening,
      verifier: existsSync(vkPath) ? ProofVerifier.fromFile(vkPath) : undefined,
      readMarket: (m) => primaryIndex.fetch(m, true),
      venue: venue
        ? {
            ...venue,
            hidden: cfg.venue.hidden,
            metadataOutcomes: async (hash) => {
              const row = await repo.getVenueMetadata(hash);
              return row ? (JSON.parse(row.body) as { outcomeLabels: unknown[] }).outcomeLabels.length : null;
            },
            metadataDecidesAt: async (hash) => {
              const row = await repo.getVenueMetadata(hash);
              return row ? decidesAtSeconds((JSON.parse(row.body) as { decidesAt?: unknown }).decidesAt) : null;
            },
            ...(cfg.marketStandards === 'enforce'
              ? { metadataChecked: async (hash: string) => ((await repo.getVenueMetadata(hash))?.standardsCheckedAt ?? null) !== null }
              : {}),
          }
        : undefined,
      log: proxyLog,
      clusterCode: cfg.clusterCode,
      fees: {
        solUsd: cfg.relayer.solUsd === 'pyth' ? cfg.relayer.solUsdPyth.fallbackUsd : cfg.relayer.solUsd,
        marginBps: cfg.relayer.feeMarginBps,
        priorityMicroLamports: cfg.relayer.priorityMicroLamports,
        cuLimit: cfg.relayer.cuLimit,
        minFee: cfg.relayer.minFee,
      },
      // RELAYER_SOL_USD=pyth: Pyth's SOL/USD now (Hermes first, the on-chain account else), never 0.
      solUsd:
        cfg.relayer.solUsd === 'pyth'
          ? new PythSolUsd({
              rpc: conn,
              account: cfg.relayer.solUsdPyth.account,
              live: livePrices,
              fallbackUsd: cfg.relayer.solUsdPyth.fallbackUsd,
              maxAgeSec: cfg.relayer.solUsdPyth.maxAgeSec,
              cacheSec: cfg.relayer.solUsdPyth.cacheSec,
              log: proxyLog,
            })
          : undefined,
      minValiditySec: cfg.relayer.minValiditySec,
      marketEndMarginSec: cfg.relayer.marketEndMarginSec,
      maxInflight: cfg.relayer.maxInflight,
      refuseSol: cfg.relayer.refuseSol,
      alertSol: cfg.relayer.alertSol,
      ataCreatesPerHour: cfg.relayer.ataCreatesPerHour,
      registrationsPerHour: cfg.relayer.registrationsPerHour,
      sellGuardBps: cfg.relayer.sellGuardBps,
      nullifierPer10Min: cfg.rate.nullifierPer10Min,
      paused: cfg.relayer.paused,
      alertWebhookUrl: cfg.relayer.alertWebhookUrl,
      onSent: (sig) => indexer?.notify(sig),
    });
  }
  // Venue events change markets and VenueConfig: drop the cached views.
  const onVenueEvents = (names: string[]) => {
    if (!names.length) return;
    venueState?.invalidateMarkets();
    if (names.includes('ConfigChanged')) venueState?.invalidateConfig();
  };
  let venueIndexer: Indexer | undefined;
  if (program && cfg.indexer.enabled) {
    indexer = new Indexer({
      program,
      rpc: conn,
      repo,
      log: proxyLog,
      pollSec: cfg.indexer.pollSec,
      finalizeSec: cfg.indexer.finalizeSec,
      venueProgramId: venueProgram?.programId.toBase58(),
      onApplied: ({ registered, events, venueEvents }) => {
        onVenueEvents(venueEvents);
        if (events.includes('Leaves') || events.includes('Deposited')) state?.invalidateTree();
        if (events.includes('ConfigChanged') || events.includes('TreeAdvanced')) state?.invalidateConfig();
        if (events.includes('TreeAdvanced')) state?.invalidateTree();
        if (events.includes('Settled') || events.includes('ConfigChanged')) state?.invalidateRecords();
        if (!registered.length) return;
        state?.invalidateRecords();
        for (const m of registered) {
          // Extend the lookup table now so the market's first private trade does not wait for it.
          relayer?.prepareMarket(m).catch((e) => proxyLog.warn({ market: m, err: (e as Error).message }, 'could not extend lookup table'));
        }
      },
    });
    if (venueProgram) {
      // The venue's own transactions (admin, close, resolve, cancel); a `veiled` transact that CPIs into it shows under
      // both addresses and is stored once (txs is keyed by signature).
      venueIndexer = new Indexer({
        program,
        rpc: conn,
        repo,
        log: proxyLog,
        pollSec: cfg.indexer.pollSec,
        finalizeSec: cfg.indexer.finalizeSec,
        address: venueProgram.programId,
        cursorPrefix: 'venue',
        venueProgramId: venueProgram.programId.toBase58(),
        // A venue-only transaction holds no Leaves/Settled event of `veiled`; its venue events still refresh caches.
        subscribe: false,
        onApplied: ({ venueEvents }) => onVenueEvents(venueEvents),
      });
    }
  }

  Object.assign(deps, {
    config: cfg,
    repo,
    clusters,
    screening,
    program,
    state,
    relayer,
    indexer,
    venue,
    venueIndexer,
    evidence,
    livePrices,
    // The resolver's standards check, with the shared internal token: the metadata POST uses it under
    // MARKET_STANDARDS=enforce, the backfill route in either mode (backfill first, then enforce).
    standards: cfg.evidence.internalToken ? new HttpStandardsChecker(cfg.aiResolverUrl, cfg.evidence.internalToken) : undefined,
    rpcStatus: () => rpcStatus(conn),
    // The cluster's USDC (mUSDC on devnet): the Veiled Config's mint once deployed equals cfg.usdcMint.
    balances: new WalletBalances(conn, new PublicKey(cfg.usdcMint), { ttlMs: 10_000 }),
    latestBlockhash: () => conn.getLatestBlockhash('confirmed'),
    version: VERSION,
  } satisfies AppDeps);
  const app = await buildApp(deps);
  (deps as { app?: unknown }).app = app;

  return {
    app,
    deps,
    async start() {
      for (const c of Object.values(clusters)) c?.index.start();
      indexer?.start();
      venueIndexer?.start();
      livePrices?.start();
      if (relayer) {
        await relayer.balanceSol().catch(() => undefined);
        relayer.startTreeWatch(cfg.relayer.treeCheckSec);
        const stale = await repo.staleRelays(60_000);
        for (const r of stale) {
          // Outcome unknown after a restart: mark failed unless the chain shows it (the indexer will record it).
          await repo.updateRelay(r.id, { status: r.signature ? 'sent' : 'failed', error: 'interrupted by restart' });
        }
      }
      app.log.info(
        {
          program: program?.programId.toBase58() ?? null,
          idl: program?.idlSource ?? null,
          proofCheck: relayer?.opts.verifier ? (relayer.opts.verifier.setup ?? 'on') : 'off',
          venue: venueProgram?.programId.toBase58() ?? null,
          livePrice: livePrices ? 'pyth hermes' : 'off',
          relayerSolUsd: relayer ? cfg.relayer.solUsd : null,
          marketStandards: cfg.marketStandards,
          clusters: Object.keys(clusters),
        },
        'service started',
      );
    },
    async stop() {
      for (const c of Object.values(clusters)) c?.index.stop();
      relayer?.stopTreeWatch();
      await livePrices?.stop();
      await indexer?.stop();
      await venueIndexer?.stop();
      await app.close();
      await repo.close();
    },
  };
}
