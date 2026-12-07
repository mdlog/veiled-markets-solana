// Entry point of the evidence pot opener: `node dist/pot-opener.js`. Its own process, apart from the hosted keeper
// (main.ts), because it signs with the venue admin's key (POT_OPENER_KEYPAIR, read by path, never printed), which on
// devnet is also the program's upgrade authority: it runs where that key already lives (scripts/devnet/run-pot-opener.sh).
// Every POT_EVERY_S it opens the due pots (pot-opener.ts); SIGINT/SIGTERM wait for a round in flight, then exit.
// With KEEPER_DRY_RUN=1 it simulates each open once and sends nothing (no key needed: a throwaway key simulates, so the
// simulations report it is not the admin).
import { Keypair } from '@solana/web3.js';
import { RpcChain } from './chain.js';
import { ConfigError, type PotOpenerConfig, loadPotOpenerConfig, readKeypair } from './config.js';
import { jsonLogger, parseLevel } from './log.js';
import { PotOpener, fetchListedMarkets } from './pot-opener.js';
import { RequestBudget, createConnection } from './rpc.js';
import { RpcSender, errorNames } from './sender.js';
import { VENUE_IDL, Venue } from './venue.js';

const SHUTDOWN_GRACE_MS = 30_000;

async function main(): Promise<void> {
  const boot = jsonLogger({ level: parseLevel(process.env.LOG_LEVEL) });
  let cfg: PotOpenerConfig;
  let admin: Keypair;
  try {
    cfg = loadPotOpenerConfig();
    admin = cfg.keypairPath ? readKeypair(cfg.keypairPath, (m) => boot.warn(m), 'POT_OPENER_KEYPAIR') : Keypair.generate();
  } catch (e) {
    boot.error('pot opener cannot start', { error: e instanceof ConfigError ? e.message : `unexpected: ${(e as Error).message}` });
    process.exit(2);
  }
  const log = jsonLogger({ level: cfg.logLevel });
  const text = (args: unknown[]) => args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  console.log = (...a: unknown[]) => log.info('library', { text: text(a) });
  console.info = console.log;
  console.warn = (...a: unknown[]) => log.warn('library', { text: text(a) });
  console.error = (...a: unknown[]) => log.warn('library', { text: text(a) });

  const budget = new RequestBudget(cfg.rpcRequestsPer10s);
  const conn = createConnection({ rpcUrl: cfg.rpcUrl, budget, log });
  const venue = new Venue(cfg.programId);
  const sender = new RpcSender(conn, admin, {
    priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
    dryRun: cfg.dryRun,
    log,
    errorNames: errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> }),
  });
  const opener = new PotOpener({
    markets: () => fetchListedMarkets(cfg.apiUrl),
    chain: new RpcChain(conn),
    sender,
    venue,
    log,
    everySec: cfg.everySec,
    terms: {
      stake: cfg.stake, subsidy: cfg.subsidy, judge: cfg.judge, minWindowSec: cfg.minWindowSec, perRound: cfg.perRound,
      perDay: cfg.perDay, reserve: cfg.reserve, minLamports: cfg.minLamports,
    },
  });
  log.info('pot opener starting', {
    admin: admin.publicKey, program: cfg.programId, rpc: new URL(cfg.rpcUrl).host, api: new URL(cfg.apiUrl).host, dryRun: cfg.dryRun,
    everySec: cfg.everySec, judge: cfg.judge, stake: cfg.stake.toString(), subsidy: cfg.subsidy.toString(),
    minWindowHours: cfg.minWindowSec / 3_600, perRound: cfg.perRound, perDay: cfg.perDay, reserve: cfg.reserve.toString(),
  });

  let running: Promise<unknown> | null = null;
  const turn = () => {
    if (running) return;
    running = opener.round()
      .then((markets) => log.debug('pot round', { ...opener.health(), openedNow: markets }))
      .catch((e: unknown) => log.error('pot round failed', { error: (e as Error).message }))
      .finally(() => { running = null; });
  };
  turn();
  const timer = setInterval(turn, cfg.everySec * 1_000);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    log.info('pot opener stopping', { signal });
    const grace = new Promise<void>((r) => setTimeout(r, SHUTDOWN_GRACE_MS).unref());
    void Promise.race([running ?? Promise.resolve(), grace]).then(() => {
      log.info('pot opener stopped', { opened: opener.health().opened, failed: opener.health().failed });
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: e instanceof Error ? e.message : String(e) }));
}

void main();
