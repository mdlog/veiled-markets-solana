// Entry point: `node dist/main.js`. Reads the config, the keypair (by path, never printed), connects to the RPC with
// the request budget and 429 backoff, then runs discovery every minute and a tick every 2 s, and serves /health on
// 127.0.0.1. SIGINT/SIGTERM stop the loops, wait (bounded) for in-flight sends, and exit.
import http from 'node:http';
import { Keypair } from '@solana/web3.js';
import { RpcChain } from './chain.js';
import { ConfigError, type KeeperConfig, loadConfig, readKeypair } from './config.js';
import { healthHandler } from './health.js';
import { Keeper } from './keeper.js';
import { jsonLogger, parseLevel } from './log.js';
import { RequestBudget, createConnection } from './rpc.js';
import { RpcSender, errorNames } from './sender.js';
import { VENUE_IDL, Venue } from './venue.js';

const TICK_MS = 2_000;
const DISCOVERY_MS = 60_000;
const SHUTDOWN_GRACE_MS = 15_000;

async function main(): Promise<void> {
  const boot = jsonLogger({ level: parseLevel(process.env.LOG_LEVEL) });
  let cfg: KeeperConfig;
  let payer: Keypair;
  try {
    cfg = loadConfig();
    payer = cfg.keypairPath ? readKeypair(cfg.keypairPath, (m) => boot.warn(m)) : Keypair.generate();
  } catch (e) {
    boot.error('keeper cannot start', { error: e instanceof ConfigError ? e.message : `unexpected: ${(e as Error).message}` });
    process.exit(2);
  }
  const log = jsonLogger({ level: cfg.logLevel });
  // Libraries (web3.js's websocket client) print with console.*: keep every line of the log JSON.
  const text = (args: unknown[]) => args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  console.log = (...a: unknown[]) => log.info('library', { text: text(a) });
  console.info = console.log;
  console.warn = (...a: unknown[]) => log.warn('library', { text: text(a) });
  console.error = (...a: unknown[]) => log.warn('library', { text: text(a) });
  process.on('uncaughtException', (e) => {
    log.error('uncaught exception', { error: e.message, stack: e.stack });
    process.exit(1);
  });
  if (!cfg.keypairPath) log.warn('dry run without KEEPER_KEYPAIR_PATH: a throwaway key signs nothing; simulations will report an unfunded payer');

  const budget = new RequestBudget(cfg.rpcRequestsPer10s);
  let rateLimited = 0;
  const conn = createConnection({ rpcUrl: cfg.rpcUrl, wsUrl: cfg.wsUrl, budget, log, onRateLimited: () => rateLimited++ });
  const venue = new Venue(cfg.programId);
  const sender = new RpcSender(conn, payer, {
    priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
    dryRun: cfg.dryRun,
    log,
    errorNames: errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> }),
  });
  const keeper = new Keeper({ chain: new RpcChain(conn), sender, venue, log, symbols: cfg.symbols, dryRun: cfg.dryRun });
  // The RPC URL may carry an API key in its query: only the host is logged or served.
  const rpcHost = new URL(cfg.rpcUrl).host;
  log.info('keeper starting', {
    keeper: payer.publicKey, program: cfg.programId, rpc: rpcHost, dryRun: cfg.dryRun, symbols: cfg.symbols,
    priorityFeeMicroLamports: cfg.priorityFeeMicroLamports, rpcRequestsPer10s: cfg.rpcRequestsPer10s, port: cfg.port,
  });

  const server = http.createServer(healthHandler(() => ({
    ...keeper.health(),
    rpc: { host: rpcHost, requestsLast10s: budget.used(), budgetPer10s: budget.max, rateLimited },
  })));
  server.on('error', (e) => {
    log.error('health server failed', { error: e.message, port: cfg.port });
    process.exit(1);
  });
  server.listen(cfg.port, cfg.host, () => log.info('health on', { url: `http://${cfg.host}:${cfg.port}/health` }));

  await keeper.discover();
  await keeper.tick();
  const tick = setInterval(() => {
    keeper.tick().catch((e: unknown) => log.error('tick failed', { error: (e as Error).message }));
  }, TICK_MS);
  const discover = setInterval(() => {
    keeper.discover().catch((e: unknown) => log.error('discovery failed', { error: (e as Error).message }));
  }, DISCOVERY_MS);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('keeper stopping', { signal });
    clearInterval(tick);
    clearInterval(discover);
    keeper.stop();
    server.close();
    const grace = new Promise<void>((r) => setTimeout(r, SHUTDOWN_GRACE_MS).unref());
    void Promise.race([keeper.idle(), grace]).then(() => {
      log.info('keeper stopped', { counts: keeper.counts });
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: e instanceof Error ? e.message : String(e) }));
}

void main();
