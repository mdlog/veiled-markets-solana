// GET /health over a real loopback socket (port 0), served from a keeper on the fake chain.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PublicKey } from '@solana/web3.js';
import { afterEach, expect, test } from 'vitest';
import { healthHandler } from '../src/health.js';
import { Keeper } from '../src/keeper.js';
import { memoryLogger } from '../src/log.js';
import { Venue } from '../src/venue.js';
import { FakeChain, FakeClock } from './helpers/fake-chain.js';
import { SOL_FEED_ID, SOL_PRICE_ACCOUNT } from './helpers/pyth.js';

const B0 = 1_800_000_000;
let server: http.Server | null = null;

afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>((r) => server!.close(() => r()));
  server = null;
});

async function serve(handler: http.RequestListener) {
  server = http.createServer(handler);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return (method: string, path: string) =>
    new Promise<{ status: number; body: string; type: string | undefined }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, type: res.headers['content-type'] }));
      });
      req.on('error', reject);
      req.end();
    });
}

test('GET /health: per-feed age, last opened round and status; counts; balance', async () => {
  const venue = new Venue(new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'));
  // 7 s past the boundary, on an update published at it (a round opens on an update at or after its boundary).
  const clock = new FakeClock(B0 + 7);
  const chain = new FakeChain(venue, clock);
  await chain.putConfig();
  await chain.putFeed({ symbol: 'SOL', priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID });
  chain.setPrice(SOL_PRICE_ACCOUNT, { feedId: SOL_FEED_ID, publishTime: B0 });
  const keeper = new Keeper({ chain, sender: chain, venue, clock, log: memoryLogger() });
  await keeper.discover();
  await keeper.tick();
  await keeper.idle();

  const get = await serve(healthHandler(() => keeper.health()));
  const r = await get('GET', '/health');
  expect(r.status).toBe(200);
  expect(r.type).toBe('application/json');
  const h = JSON.parse(r.body);
  expect(h).toMatchObject({
    ok: true,
    warnings: [],
    dryRun: false,
    keeper: chain.payer.toBase58(),
    program: '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos',
    paused: false,
    balance: { lamports: 2_000_000_000, sol: 2, low: false, warning: null },
    counts: { opened: 1, settled: 0, cancelled: 0, closed: 0, failed: 0, skipped: 0 },
    rounds: { tracked: 1, active: 1, awaitingSettle: 0, awaitingClaims: 0, stuck: [] },
  });
  expect(h.feeds).toEqual([
    {
      symbol: 'SOL', oracle: 'pyth', status: 'ok', priceAccount: SOL_PRICE_ACCOUNT, duration: 300, closeWindow: 60, lastUpdateAge: 7,
      lastPublishTime: B0, verification: 'full', price: '72.20847169', error: null, lastOpenError: null,
      lastOpenedRound: { openTs: B0, round: venue.roundAddress('SOL', B0).toBase58(), signature: 'sig-1', by: 'keeper' },
      boundary: { openTs: B0, state: 'opened', attempts: 1, waiting: null },
    },
  ]);
});

test('only GET /health is served', async () => {
  const get = await serve(healthHandler(() => {
    throw new Error('not reached');
  }));
  expect((await get('POST', '/health')).status).toBe(405);
  expect((await get('GET', '/')).status).toBe(404);
  expect((await get('GET', '/healthz')).status).toBe(404);
});
