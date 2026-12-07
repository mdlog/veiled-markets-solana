// Entry point: `node dist/main.js`. Reads the config, the keypair (by path, never printed), connects to the RPC with
// the request budget and 429 backoff, then runs discovery every minute and a tick every 2 s, and serves /health on
// 127.0.0.1. SIGINT/SIGTERM stop the loops, wait (bounded) for in-flight sends, and exit.
// With AI_AGENT=1 it also runs the AI judge (evidence-judge.ts, every 20 s) and the AI voter (ai-voter.ts, every
// minute), signed by the AI key (AI_JUDGE_KEYPAIR), asking the resolver (AI_RESOLVER_URL) and storing receipts in the
// API (VEILED_API_URL), both with the token in AI_INTERNAL_TOKEN_FILE.
// With TEAM_VOTER_KEYPAIRS (and AI_AGENT=1) it also runs the team voters (team-voter.ts, every 2 minutes): the team's
// voter keys bring closed real-event markets to the quorum when their own reading agrees with the AI vote.
// Unless KEEPER_GRADUATE=0 it also runs the launch graduation crank (launches.ts, every KEEPER_GRADUATE_EVERY_S),
// signed and paid by the keeper key.
// With POT_OPENER_KEYPAIR (the venue admin's key; on devnet only, since that key is also the upgrade authority) it also
// runs the evidence pot opener (pot-opener.ts, every POT_EVERY_S): a pot on every new listed market.
import http from 'node:http';
import { Keypair } from '@solana/web3.js';
import { VoterState, claimBondsDue, voteDue } from './ai-voter.js';
import { RpcChain } from './chain.js';
import { ConfigError, type KeeperConfig, loadConfig, readKeypair, readTokenFile } from './config.js';
import { HttpEvidenceAi, HttpEvidenceApi } from './evidence-agent.js';
import { JudgeState, judgeNext } from './evidence-judge.js';
import { healthHandler } from './health.js';
import { Keeper } from './keeper.js';
import { createGraduator, withGraduation } from './launches.js';
import { PotOpener, fetchListedMarkets } from './pot-opener.js';
import { jsonLogger, parseLevel } from './log.js';
import { RequestBudget, createConnection } from './rpc.js';
import { RpcSender, errorNames } from './sender.js';
import { TeamState, teamRound } from './team-voter.js';
import { VENUE_IDL, Venue } from './venue.js';

const TICK_MS = 2_000;
const DISCOVERY_MS = 60_000;
const SHUTDOWN_GRACE_MS = 15_000;
const JUDGE_MS = 20_000;
const VOTER_MS = 60_000;
const TEAM_MS = 120_000;
/** Items judged back to back in one judge round (each is two model calls and a transaction). */
const JUDGE_PER_ROUND = 3;

async function main(): Promise<void> {
  const boot = jsonLogger({ level: parseLevel(process.env.LOG_LEVEL) });
  let cfg: KeeperConfig;
  let payer: Keypair;
  let aiKey: Keypair | undefined;
  let aiToken: string | undefined;
  let teamKeys: Keypair[] = [];
  let potKey: Keypair | undefined;
  try {
    cfg = loadConfig();
    payer = cfg.keypairPath ? readKeypair(cfg.keypairPath, (m) => boot.warn(m)) : Keypair.generate();
    if (cfg.ai.enabled) {
      aiKey = readKeypair(cfg.ai.judgeKeypairPath, (m) => boot.warn(m), 'AI_JUDGE_KEYPAIR');
      aiToken = readTokenFile(cfg.ai.tokenFile, 'AI_INTERNAL_TOKEN_FILE');
      teamKeys = cfg.ai.teamVoterKeypairPaths.map((p) => readKeypair(p, (m) => boot.warn(m), 'TEAM_VOTER_KEYPAIRS'));
      const all = [aiKey, payer, ...teamKeys].map((k) => k.publicKey.toBase58());
      if (new Set(all).size !== all.length) throw new ConfigError('a team voter key is the AI key, the keeper key or another team key');
    }
    if (cfg.pots.enabled) potKey = readKeypair(cfg.pots.keypairPath, (m) => boot.warn(m), 'POT_OPENER_KEYPAIR');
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
  const chain = new RpcChain(conn);
  const keeper = new Keeper({ chain, sender, venue, log, symbols: cfg.symbols, dryRun: cfg.dryRun });
  const graduator = createGraduator(cfg.graduate, { chain, sender, venue, log });

  // ---- the AI judge and voter (AI_AGENT=1) ----
  const judgeState = new JudgeState();
  const voterState = new VoterState();
  const inflight = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>) => {
    inflight.add(p);
    void p.finally(() => inflight.delete(p));
  };
  let judgeRound: (() => Promise<void>) | undefined;
  let voterRound: (() => Promise<void>) | undefined;
  let teamTurn: (() => Promise<void>) | undefined;
  const teamState = new TeamState();
  if (cfg.ai.enabled && aiKey && aiToken) {
    const aiSender = new RpcSender(conn, aiKey, {
      priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
      dryRun: cfg.dryRun,
      log,
      errorNames: errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> }),
    });
    const api = new HttpEvidenceApi(cfg.ai.apiUrl, aiToken);
    const ai = new HttpEvidenceAi(cfg.ai.resolverUrl, aiToken);
    let judging = false;
    let voting = false;
    judgeRound = async () => {
      if (judging) return;
      judging = true;
      try {
        for (let i = 0; i < JUDGE_PER_ROUND; i++) {
          const r = await judgeNext({ chain, sender: aiSender, programId: cfg.programId, api, ai, log, state: judgeState });
          if (r !== 'judged') break;
        }
      } finally {
        judging = false;
      }
    };
    if (teamKeys.length) {
      const teamSenders = teamKeys.map((k) => new RpcSender(conn, k, {
        priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
        dryRun: cfg.dryRun,
        log,
        errorNames: errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> }),
      }));
      const aiVoter = aiKey.publicKey;
      let teaming = false;
      teamTurn = async () => {
        if (teaming) return;
        teaming = true;
        try {
          await teamRound({ chain, venue, api, ai, log, state: teamState, voters: teamSenders, aiVoter });
        } finally {
          teaming = false;
        }
      };
    }
    voterRound = async () => {
      if (voting) return;
      voting = true;
      try {
        const vd = { chain, sender: aiSender, venue, api, ai, log, state: voterState };
        await voteDue(vd);
        // Then its bonds back on the markets that are final.
        await claimBondsDue(vd).catch((e: unknown) => log.warn('AI bond claims failed', { error: (e as Error).message }));
      } finally {
        voting = false;
      }
    };
  }
  // ---- the evidence pot opener (POT_OPENER_KEYPAIR) ----
  let opener: PotOpener | undefined;
  if (cfg.pots.enabled && potKey) {
    const p = cfg.pots;
    opener = new PotOpener({
      markets: () => fetchListedMarkets(p.apiUrl),
      chain,
      sender: new RpcSender(conn, potKey, {
        priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
        dryRun: cfg.dryRun,
        log,
        errorNames: errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> }),
      }),
      venue,
      log,
      everySec: p.everySec,
      terms: {
        stake: p.stake, subsidy: p.subsidy, judge: p.judge, minWindowSec: p.minWindowSec, perRound: p.perRound, perDay: p.perDay,
        reserve: p.reserve, minLamports: p.minLamports,
      },
    });
  }
  // The RPC URL may carry an API key in its query: only the host is logged or served.
  const rpcHost = new URL(cfg.rpcUrl).host;
  log.info('keeper starting', {
    keeper: payer.publicKey, program: cfg.programId, rpc: rpcHost, dryRun: cfg.dryRun, symbols: cfg.symbols,
    priorityFeeMicroLamports: cfg.priorityFeeMicroLamports, rpcRequestsPer10s: cfg.rpcRequestsPer10s, port: cfg.port,
    graduate: graduator ? { everySec: cfg.graduate.everySec } : false,
    aiAgent: aiKey ? { key: aiKey.publicKey, api: new URL(cfg.ai.enabled ? cfg.ai.apiUrl : 'http://x').host, resolver: new URL(cfg.ai.enabled ? cfg.ai.resolverUrl : 'http://x').host } : false,
    teamVoters: teamTurn ? teamKeys.map((k) => k.publicKey) : false,
    potOpener: opener && potKey && cfg.pots.enabled
      ? { key: potKey.publicKey, everySec: cfg.pots.everySec, subsidy: cfg.pots.subsidy.toString(), perDay: cfg.pots.perDay }
      : false,
  });

  const server = http.createServer(healthHandler(() => ({
    ...withGraduation(keeper.health(), graduator?.health() ?? null),
    rpc: { host: rpcHost, requestsLast10s: budget.used(), budgetPer10s: budget.max, rateLimited },
    ai: aiKey ? { key: aiKey.publicKey.toBase58(), judge: judgeState.counts, voter: voterState.counts } : { enabled: false },
    team: teamTurn
      ? { voters: teamKeys.map((k) => k.publicKey.toBase58()), counts: teamState.counts, disagreements: teamState.disagreements }
      : { enabled: false },
    pots: opener && potKey ? { key: potKey.publicKey.toBase58(), ...opener.health() } : { enabled: false },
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
  const timers: NodeJS.Timeout[] = [];
  if (judgeRound && voterRound) {
    const runJudge = judgeRound;
    const runVoter = voterRound;
    const judgeTick = () => track(runJudge().catch((e: unknown) => log.error('AI judge round failed', { error: (e as Error).message })));
    const voterTick = () => track(runVoter().catch((e: unknown) => log.error('AI voter round failed', { error: (e as Error).message })));
    judgeTick();
    voterTick();
    timers.push(setInterval(judgeTick, JUDGE_MS), setInterval(voterTick, VOTER_MS));
  }
  if (teamTurn) {
    const runTeam = teamTurn;
    const teamTick = () => track(runTeam().catch((e: unknown) => log.error('team voter round failed', { error: (e as Error).message })));
    teamTick();
    timers.push(setInterval(teamTick, TEAM_MS));
  }
  if (opener && cfg.pots.enabled) {
    const o = opener;
    let opening = false;
    const potTick = () => {
      if (opening) return;
      opening = true;
      track(o.round()
        .catch((e: unknown) => log.error('pot round failed', { error: (e as Error).message }))
        .finally(() => { opening = false; }));
    };
    potTick();
    timers.push(setInterval(potTick, cfg.pots.everySec * 1_000));
  }
  if (graduator) {
    const graduateTick = () => track(graduator.round().catch((e: unknown) => log.error('launch round failed', { error: (e as Error).message })));
    graduateTick();
    timers.push(setInterval(graduateTick, cfg.graduate.everySec * 1_000));
  }

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('keeper stopping', { signal });
    clearInterval(tick);
    clearInterval(discover);
    for (const t of timers) clearInterval(t);
    keeper.stop();
    graduator?.stop();
    server.close();
    const grace = new Promise<void>((r) => setTimeout(r, SHUTDOWN_GRACE_MS).unref());
    void Promise.race([Promise.all([keeper.idle(), ...inflight]), grace]).then(() => {
      log.info('keeper stopped', { counts: keeper.counts, launches: graduator?.counts, ai: aiKey ? { judge: judgeState.counts, voter: voterState.counts } : undefined });
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: e instanceof Error ? e.message : String(e) }));
}

void main();
