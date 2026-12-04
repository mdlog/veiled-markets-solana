// New tests for the Solana port: server wiring. GET /health answers the configured state, CORS behaves like the
// copied routes, and POST /draft and POST /review answer 503 when no key is set. The source check is stubbed: no
// network in these tests.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'vitest';
import { createHandler, loadConfig, type ResolverConfig } from '../src/server.js';
import type { RouteDeps } from '../src/market-ai-http.js';
import type { SourceCheck } from '../src/source-check.js';

const APP = 'https://veiledmarkets.xyz';

function cfg(over: Partial<ResolverConfig> = {}): ResolverConfig {
  return { ...loadConfig({} as NodeJS.ProcessEnv), origins: [APP], ...over };
}

async function start(c: ResolverConfig, over: Partial<RouteDeps> = {}) {
  const server = http.createServer(createHandler(c, over));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const request = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
      });
      req.on('error', reject);
      req.end(body);
    });
  const close = () => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  return { request, close };
}

const okCheck = (url: string): SourceCheck => ({ ok: true, url, chars: 500, excerpt: 'text', message: 'fine' });

test('loadConfig defaults to the NEAR values and parses the env', () => {
  const d = loadConfig({} as NodeJS.ProcessEnv);
  assert.equal(d.port, 18791);
  assert.equal(d.host, '127.0.0.1');
  assert.deepEqual(d.origins, []);
  assert.equal(d.aiPerHour, 10);
  assert.equal(d.aiDailyCap, 150);
  assert.equal(d.model, 'claude-sonnet-5-5');
  assert.equal(d.apiKey, undefined);
  assert.equal(d.baseURL, undefined);

  const e = loadConfig({
    PORT: '9000', HOST: '0.0.0.0', MARKET_AI_ORIGINS: 'https://a.example, https://b.example ',
    MARKET_AI_CLIENT_PER_HOUR: '5', MARKET_AI_DAILY_CAP: '50',
    MARKET_AI_API_KEY: 'k', MARKET_AI_MODEL: 'muse-test', MARKET_AI_BASE_URL: 'https://api.meta.ai',
  } as NodeJS.ProcessEnv);
  assert.equal(e.port, 9000);
  assert.equal(e.host, '0.0.0.0');
  assert.deepEqual(e.origins, ['https://a.example', 'https://b.example']);
  assert.equal(e.aiPerHour, 5);
  assert.equal(e.aiDailyCap, 50);
  assert.equal(e.apiKey, 'k');
  assert.equal(e.model, 'muse-test');
  assert.equal(e.baseURL, 'https://api.meta.ai');

  const bad = loadConfig({ PORT: 'soon', MARKET_AI_CLIENT_PER_HOUR: '-1' } as NodeJS.ProcessEnv);
  assert.equal(bad.port, 18791);
  assert.equal(bad.aiPerHour, 10);
});

test('GET /health answers ok and whether AI is configured', async () => {
  const off = await start(cfg());
  try {
    const r = await off.request('GET', '/health');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, ai: false, drafting: 'off' });
  } finally {
    await off.close();
  }

  const on = await start(cfg({ apiKey: 'k', model: 'muse-test' }));
  try {
    const r = await on.request('GET', '/health');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, ai: true, drafting: 'muse-test' });
  } finally {
    await on.close();
  }
});

test('/health echoes an allowed origin and refuses other methods', async () => {
  const s = await start(cfg());
  try {
    const ok = await s.request('GET', '/health', { origin: APP });
    assert.equal(ok.headers['access-control-allow-origin'], APP);
    const evil = await s.request('GET', '/health', { origin: 'https://evil.example' });
    assert.equal(evil.headers['access-control-allow-origin'], undefined);
    assert.equal(evil.status, 200);
    const post = await s.request('POST', '/health', {}, '{}');
    assert.equal(post.status, 405);
  } finally {
    await s.close();
  }
});

test('the server echoes CORS on /check-source and 404s unknown paths as JSON', async () => {
  const s = await start(cfg(), { checkSource: async url => okCheck(url) });
  try {
    const r = await s.request('GET', `/check-source?url=${encodeURIComponent('https://example.com/a')}`, { origin: APP });
    assert.equal(r.status, 200);
    assert.equal(r.headers['access-control-allow-origin'], APP);
    assert.deepEqual(JSON.parse(r.body), okCheck('https://example.com/a'));
    const missing = await s.request('GET', '/nope');
    assert.equal(missing.status, 404);
    assert.equal(JSON.parse(missing.body).error, 'Not found.');
  } finally {
    await s.close();
  }
});

test('POST /draft and /review answer 503 without a key, and run with one', async () => {
  const off = await start(cfg());
  try {
    for (const path of ['/draft', '/review']) {
      const r = await off.request('POST', path, { 'content-type': 'application/json' }, '{}');
      assert.equal(r.status, 503, path);
      assert.equal(JSON.parse(r.body).error, 'AI drafting is not set up');
    }
  } finally {
    await off.close();
  }

  const on = await start(cfg({ apiKey: 'k' }), {
    draft: async () => ({ draft: 'yes' }),
    review: async () => ({ ready: true }),
  });
  try {
    const idea = JSON.stringify({ idea: 'Will ETH be above 4000 dollars next Friday at noon UTC?' });
    const d = await on.request('POST', '/draft', { 'content-type': 'application/json' }, idea);
    assert.equal(d.status, 200);
    assert.deepEqual(JSON.parse(d.body), { draft: 'yes' });
  } finally {
    await on.close();
  }
});
