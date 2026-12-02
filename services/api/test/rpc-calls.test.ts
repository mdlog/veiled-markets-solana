// RPC calls per page (wave 4): the venue reads of one /v1/venue/markets page, one market page (detail, votes,
// history and quote, loaded together as the app does) and one /v1/venue/rounds page, counted on a fake RPC behind a
// VenueState with the production cache settings. Each page is loaded cold (new VenueState), then again at once (warm).
//
// Before the account cache (wave 3 code, same fake chain):
//   markets      cold getProgramAccounts 1 + getAccountInfo 1   warm 0
//   market page  cold getAccountInfo 6                          warm getAccountInfo 4
//   rounds       cold getProgramAccounts 1                      warm 0
// After: the market page's reads go out as one getMultipleAccounts call; warm, only the quote reads (fresh).
//
// The pm-AMM market index is measured too: one refresh of 315 markets.
import { readFileSync } from 'node:fs';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MarketIndex } from '../src/markets/market-index.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { decodeMarket, PM_AMM_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../src/sdk.js';
import { VenueState } from '../src/venue/state.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import { makeVenueEnv, marketFields, roundFields, venueProgram, type VenueEnv, type VenueRpc } from './helpers/venue-env.js';

const T = Math.floor(Date.now() / 1000);

type Counts = Record<string, number>;

/** An RPC object with a counter per method. */
function counting<R extends object>(rpc: R): { rpc: R; counts: Counts; reset(): void } {
  const counts: Counts = {};
  const wrapped = Object.fromEntries(
    Object.entries(rpc as unknown as Record<string, (...a: unknown[]) => unknown>).map(([name, fn]) => [
      name,
      (...a: unknown[]) => {
        counts[name] = (counts[name] ?? 0) + 1;
        return fn(...a);
      },
    ]),
  ) as unknown as R;
  return {
    rpc: wrapped,
    counts,
    reset: () => {
      for (const k of Object.keys(counts)) delete counts[k];
    },
  };
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setup(): Promise<{ env: VenueEnv; c: ReturnType<typeof counting<VenueRpc>>; get: (url: string) => Promise<{ statusCode: number }> }> {
  const env = await makeVenueEnv({ now: () => T });
  // 20 markets and three live rounds.
  for (let i = 0; i < 20; i++) await env.setMarket(marketFields({ id: 5_000n + BigInt(i), createdAt: T - 3_600 - i, closeTs: T + 86_400, resolutionDeadline: T + 10 * 86_400 }));
  for (const sym of ['SOL', 'BTC', 'ETH']) await env.setRound(roundFields({ symbol: sym, openTs: T - 60 }));
  const c = counting(env.venueRpc);
  // Production cache settings (the constructor's defaults).
  const state = new VenueState(venueProgram, c.rpc);
  const cfg = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', RATE_READ_PER_MIN: '1000' });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const deps: AppDeps = {
    config: cfg,
    repo: env.repo,
    clusters: {},
    screening,
    program,
    state: env.svc.opts.state,
    venue: { program: venueProgram, state },
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'test',
  };
  app = await buildApp(deps);
  const a = app;
  return { env, c, get: (url: string) => a.inject({ method: 'GET', url }) };
}

const ID = 5_003n;
const marketPage = (get: (u: string) => Promise<{ statusCode: number }>) =>
  Promise.all([
    get(`/v1/venue/markets/${ID}`),
    get(`/v1/venue/markets/${ID}/votes`),
    get(`/v1/venue/markets/${ID}/history`),
    get(`/v1/venue/quote?market=${ID}&action=buy&outcome=1&amount=1000000`),
  ]);

const report: Record<string, { cold: Counts; warm: Counts }> = {};
const snap = (c: Counts) => ({ ...c });

describe('RPC calls per page', () => {
  it('one /v1/venue/markets page: the market list and VenueConfig (2 calls cold, none warm)', async () => {
    const { c, get } = await setup();
    expect((await get('/v1/venue/markets')).statusCode).toBe(200);
    const cold = snap(c.counts);
    c.reset();
    expect((await get('/v1/venue/markets')).statusCode).toBe(200);
    report.markets = { cold, warm: snap(c.counts) };
    expect(report.markets).toEqual({ cold: { getProgramAccounts: 1, getMultipleAccountsInfoAndContext: 1 }, warm: {} });
  });

  it('one market page: detail, votes, history and quote together (1 call cold; warm, the quote reads now)', async () => {
    const { c, get } = await setup();
    for (const r of await marketPage(get)) expect(r.statusCode).toBe(200);
    const cold = snap(c.counts);
    c.reset();
    for (const r of await marketPage(get)) expect(r.statusCode).toBe(200);
    report.market_page = { cold, warm: snap(c.counts) };
    expect(report.market_page).toEqual({ cold: { getMultipleAccountsInfoAndContext: 1 }, warm: { getMultipleAccountsInfoAndContext: 1 } });
    // Never getAccountInfo: every single-account read goes through the batched cache.
    c.reset();
    expect((await get(`/v1/venue/quote?market=${ID}&action=buy&outcome=1&amount=1000000`)).statusCode).toBe(200);
    expect(c.counts).toEqual({ getMultipleAccountsInfoAndContext: 1 });
  });

  it('one /v1/venue/rounds page (1 call cold, none warm)', async () => {
    const { c, get } = await setup();
    expect((await get('/v1/venue/rounds')).statusCode).toBe(200);
    const cold = snap(c.counts);
    c.reset();
    expect((await get('/v1/venue/rounds')).statusCode).toBe(200);
    report.rounds = { cold, warm: snap(c.counts) };
    expect(report.rounds).toEqual({ cold: { getProgramAccounts: 1 }, warm: {} });
    console.info(`RPC calls per page: ${JSON.stringify(report)}`);
  });
});

// ---- the pm-AMM market index: one refresh of 315 markets ----

const rec = JSON.parse(readFileSync(new URL('./fixtures/pmamm-markets.json', import.meta.url), 'utf8')) as { accounts: { address: string; dataBase64: string }[] };
const LIVE = rec.accounts.map((a) => ({ address: a.address, data: Buffer.from(a.dataBase64, 'base64') })).find((a) => a.address.startsWith('8zHWRg'))!;
const liveMarket = decodeMarket(LIVE.address, LIVE.data);

describe('pm-AMM market index: RPC calls per refresh', () => {
  it('one getProgramAccounts for every market, then vault balances of the live ones in calls of 100', async () => {
    // 315 copies of a recorded live market at distinct addresses.
    const markets = Array.from({ length: 315 }, () => ({ pubkey: Keypair.generate().publicKey, data: LIVE.data }));
    const rpc = {
      getProgramAccounts: async (pid: PublicKey) =>
        pid.toBase58() === PM_AMM_PROGRAM_ID ? markets.map((m) => ({ pubkey: m.pubkey, account: { data: m.data, owner: pid, lamports: 1, executable: false } })) : [],
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        expect(keys.length).toBeLessThanOrEqual(100);
        return keys.map(() => {
          const d = Buffer.alloc(165);
          d.writeBigUInt64LE(10_000_000n, 64);
          return { data: d, owner: new PublicKey(TOKEN_PROGRAM_ID), lamports: 1, executable: false };
        });
      },
      getAccountInfo: async () => null,
    };
    const c = counting(rpc);
    const live = new MarketIndex({ cluster: 'localnet', rpc: c.rpc as never, usdcMint: liveMarket.collateralMint, refreshSec: 3_600, now: () => liveMarket.lastAccrualTs });
    await live.refresh();
    expect(live.list()).toHaveLength(315);
    expect(c.counts).toEqual({ getProgramAccounts: 1, getMultipleAccountsInfo: 4 });
    // Once they have ended, only the list is read.
    c.reset();
    const ended = new MarketIndex({ cluster: 'localnet', rpc: c.rpc as never, usdcMint: liveMarket.collateralMint, refreshSec: 3_600, now: () => liveMarket.endTs + 1 });
    await ended.refresh();
    expect(c.counts).toEqual({ getProgramAccounts: 1 });
  });
});
