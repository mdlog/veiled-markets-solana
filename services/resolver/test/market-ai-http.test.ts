// Copied from backend/src/market-ai-http.test.ts (pre-hackathon NEAR code; converted from node:test to vitest).
// The market endpoints on the AI resolver service: /check-source (and /draft, /review in stage 2). Real HTTP on an
// ephemeral port, stubbed dependencies.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'vitest';
import { ModelFailure, ModelRefusal } from '../src/market-ai.js';
import { marketAiRoutes, type RouteDeps } from '../src/market-ai-http.js';
import { RateLimiter } from '../src/rate-limit.js';
import type { SourceCheck } from '../src/source-check.js';

const APP = 'https://veiledmarkets.xyz';
const okCheck = (url: string): SourceCheck => ({ ok: true, url, chars: 500, excerpt: 'text', message: 'fine' });

function deps(over: Partial<RouteDeps> = {}): RouteDeps {
  return {
    checkSource: async url => okCheck(url),
    origins: [APP, 'http://localhost:3100'],
    checkLimiter: new RateLimiter({ perClient: 30, clientWindowMs: 60_000 }),
    aiLimiter: new RateLimiter({ perClient: 10, clientWindowMs: 3_600_000, globalPerUtcDay: 150 }),
    ...over,
  };
}

async function start(d: RouteDeps) {
  const routes = marketAiRoutes(d);
  const server = http.createServer((req, res) => {
    routes(req, res).then(handled => {
      if (!handled) {
        res.writeHead(404);
        res.end('not mine');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const request = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
        let text = '';
        res.on('data', c => (text += c));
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

const q = (url: string) => `/check-source?url=${encodeURIComponent(url)}`;

test('GET /check-source answers with the check result and echoes an allowed origin', async () => {
  const s = await start(deps());
  try {
    const r = await s.request('GET', q('https://example.com/a'), { origin: APP });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), okCheck('https://example.com/a'));
    assert.equal(r.headers['access-control-allow-origin'], APP);
    assert.equal(r.headers['cache-control'], 'no-store');
  } finally {
    await s.close();
  }
});

test('an unknown origin gets no CORS header', async () => {
  const s = await start(deps());
  try {
    const r = await s.request('GET', q('https://example.com/a'), { origin: 'https://evil.example' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  } finally {
    await s.close();
  }
});

test('OPTIONS answers 204 with the allowed methods', async () => {
  const s = await start(deps());
  try {
    const r = await s.request('OPTIONS', '/draft', { origin: APP, 'access-control-request-method': 'POST' });
    assert.equal(r.status, 204);
    assert.equal(r.headers['access-control-allow-origin'], APP);
    assert.equal(r.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
    assert.equal(r.headers['access-control-allow-headers'], 'content-type');
  } finally {
    await s.close();
  }
});

test('the per-client limit answers 429', async () => {
  const s = await start(deps({ checkLimiter: new RateLimiter({ perClient: 1, clientWindowMs: 60_000 }) }));
  try {
    assert.equal((await s.request('GET', q('https://example.com/1'))).status, 200);
    assert.equal((await s.request('GET', q('https://example.com/2'))).status, 429);
  } finally {
    await s.close();
  }
});

test('a URL checked twice within 60 s is fetched once', async () => {
  let calls = 0;
  const s = await start(deps({ checkSource: async url => (calls++, okCheck(url)) }));
  try {
    await s.request('GET', q('https://example.com/same'));
    await s.request('GET', q(' https://example.com/same '));
    assert.equal(calls, 1);
  } finally {
    await s.close();
  }
});

test('a failed check is reused for 5 s only, a passed one for 60 s', async () => {
  let t = 1_000_000;
  let calls = 0;
  const failed = (url: string): SourceCheck => ({ ok: false, url, problem: 'fetch_failed', message: 'The source did not answer in time.' });
  const s = await start(deps({ now: () => t, checkSource: async url => (calls++, url.includes('down') ? failed(url) : okCheck(url)) }));
  try {
    await s.request('GET', q('https://example.com/down'));
    t += 4_000;
    await s.request('GET', q('https://example.com/down'));
    assert.equal(calls, 1, 'reused within 5 s');
    t += 2_000;
    await s.request('GET', q('https://example.com/down'));
    assert.equal(calls, 2, 'checked again after 5 s');

    await s.request('GET', q('https://example.com/up'));
    t += 59_000;
    await s.request('GET', q('https://example.com/up'));
    assert.equal(calls, 3, 'a passed check is reused for 60 s');
  } finally {
    await s.close();
  }
});

test('a fifth check in flight answers 429', async () => {
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const s = await start(deps({ checkSource: async url => (started++, await gate, okCheck(url)) }));
  const from = (i: number) => ({ 'x-forwarded-for': `203.0.113.${i}` });
  try {
    const first = [1, 2, 3, 4].map(i => s.request('GET', q(`https://example.com/${i}`), from(i)));
    while (started < 4) await new Promise(r => setTimeout(r, 5));
    const fifth = await s.request('GET', q('https://example.com/5'), from(5));
    assert.equal(fifth.status, 429);
    release();
    assert.deepEqual((await Promise.all(first)).map(r => r.status), [200, 200, 200, 200]);
  } finally {
    await s.close();
  }
}, 5000);

test('one client gets at most 2 checks in flight; another client still gets one', async () => {
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  const s = await start(deps({ checkSource: async url => (started++, await gate, okCheck(url)) }));
  const a = { 'x-forwarded-for': '203.0.113.7' };
  const b = { 'x-forwarded-for': '198.51.100.9' };
  try {
    const mine = [1, 2].map(i => s.request('GET', q(`https://example.com/a${i}`), a));
    while (started < 2) await new Promise(r => setTimeout(r, 5));
    const third = await s.request('GET', q(`https://example.com/a3`), a);
    assert.equal(third.status, 429);
    assert.match(JSON.parse(third.body).error, /earlier checks/);
    const other = s.request('GET', q('https://example.com/b1'), b);
    while (started < 3) await new Promise(r => setTimeout(r, 5));
    release();
    assert.deepEqual((await Promise.all([...mine, other])).map(r => r.status), [200, 200, 200]);
  } finally {
    await s.close();
  }
}, 5000);

test('POST /draft answers 503 when AI drafting is not set up', async () => {
  const s = await start(deps());
  try {
    const r = await s.request('POST', '/draft', { 'content-type': 'application/json' }, JSON.stringify({ idea: 'Will it rain?' }));
    assert.equal(r.status, 503);
    assert.equal(JSON.parse(r.body).error, 'AI drafting is not set up');
  } finally {
    await s.close();
  }
});

test('a body over 64 KB answers 413', async () => {
  const s = await start(deps({ draft: async () => ({}) }));
  try {
    const r = await s.request('POST', '/draft', { 'content-type': 'application/json' }, JSON.stringify({ idea: 'x'.repeat(70_000) }));
    assert.equal(r.status, 413);
    assert.equal(JSON.parse(r.body).error, 'The request is larger than 64 KB.');
  } finally {
    await s.close();
  }
});

test('a review with the most open markets the duplicate check takes reaches the handler', async () => {
  let reviewed = 0;
  const s = await start(deps({ review: async () => (reviewed++, { ready: true }) }));
  try {
    const existing = Array.from({ length: 80 }, (_, i) => ({ id: String(1_000_000_000 + i), question: `Will market ${i} ${'resolve with a long question '.repeat(20)}`.slice(0, 500) }));
    const body = JSON.stringify({ ...REVIEW, existing });
    assert.ok(body.length > 40_000);
    const r = await s.request('POST', '/review', JSON_HEADERS, body);
    assert.equal(r.status, 200);
    assert.equal(reviewed, 1);
  } finally {
    await s.close();
  }
});

const JSON_HEADERS = { 'content-type': 'application/json' };
const IDEA = JSON.stringify({ idea: 'Will ETH be above 4000 dollars next Friday at noon UTC?' });
const REVIEW = {
  question: 'Will ETH trade above $4,000 at 12:00 UTC on Friday, 20 November 2026?',
  rules: 'This market will resolve to "Yes" if the opening price … Otherwise, this market will resolve to "No."',
  source: 'https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=60&start=1795176000&end=1795176600',
  closes_at: '2026-11-20T12:00:00.000Z',
  resolution_deadline_at: '2026-11-27T12:00:00.000Z',
};

test('a model refusal answers 422, a model failure 502 and anything else 500, by error class', async () => {
  const cases: [Error, number, string][] = [
    [new ModelRefusal('policy text from the API'), 422, 'The model declined this request.'],
    [new ModelFailure('Anthropic API: 529 Overloaded'), 502, 'The AI service failed; try again.'],
    [Object.assign(new Error('a stray status'), { status: 418 }), 500, 'Internal error.'],
  ];
  for (const [error, status, message] of cases) {
    const s = await start(deps({ review: async () => { throw error; } }));
    try {
      const r = await s.request('POST', '/review', JSON_HEADERS, JSON.stringify(REVIEW));
      assert.equal(r.status, status, error.message);
      assert.equal(JSON.parse(r.body).error, message);
    } finally {
      await s.close();
    }
  }
});

test('POST /draft and /review get the parsed body and answer with the handler result', async () => {
  const seen: unknown[] = [];
  const s = await start(deps({
    draft: async input => (seen.push(input), { draft: 'yes' }),
    review: async input => (seen.push(input), { ready: true }),
  }));
  try {
    const d = await s.request('POST', '/draft', JSON_HEADERS, JSON.stringify({ idea: '  ETH above 4000 next Friday?  ', category: 3 }));
    assert.equal(d.status, 200);
    assert.deepEqual(JSON.parse(d.body), { draft: 'yes' });
    const r = await s.request('POST', '/review', JSON_HEADERS, JSON.stringify({ ...REVIEW, closes_at: '2026-11-20T19:00:00+07:00' }));
    assert.equal(r.status, 200);
    assert.deepEqual(seen, [{ idea: 'ETH above 4000 next Friday?', category: 3 }, REVIEW]);
  } finally {
    await s.close();
  }
});

test('a bad /draft or /review body answers 400 without spending an AI call', async () => {
  let calls = 0;
  const s = await start(deps({
    draft: async () => (calls++, {}),
    review: async () => (calls++, {}),
    aiLimiter: new RateLimiter({ perClient: 1, clientWindowMs: 3_600_000, globalPerUtcDay: 150 }),
  }));
  try {
    for (const [path, body] of [['/draft', '{}'], ['/draft', JSON.stringify({ idea: 'ETH above 4000?', category: 12 })], ['/review', '{}']]) {
      const r = await s.request('POST', path, JSON_HEADERS, body);
      assert.equal(r.status, 400, `${path} ${body}`);
      assert.ok(JSON.parse(r.body).error.length > 10);
    }
    assert.equal(calls, 0);
    assert.equal((await s.request('POST', '/draft', JSON_HEADERS, IDEA)).status, 200, 'the one AI call of the hour is still there');
    const over = await s.request('POST', '/review', JSON_HEADERS, JSON.stringify(REVIEW));
    assert.equal(over.status, 429);
    assert.equal(JSON.parse(over.body).scope, 'client');
    assert.equal(calls, 1);
  } finally {
    await s.close();
  }
});

const FORECAST = {
  question: 'Will the Rhine at Kaub read below 85 cm at 12:00 UTC on 7 December 2026?',
  outcomes: ['Yes', 'No'],
  rules: 'Resolves Yes if gauge KAUB reads below 85 cm at 12:00 UTC on 7 December 2026, else No.',
  source: 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/measurements.json?start=P2D',
  closes_at: '2026-12-07T06:00:00Z',
  resolution_deadline_at: '2026-12-08T06:00:00Z',
};

test('POST /forecast gets the parsed market and answers with the forecast; a bad body costs no AI call; then 429', async () => {
  const seen: unknown[] = [];
  const s = await start(deps({
    forecast: async input => (seen.push(input), { bps: [6000, 4000] }),
    aiLimiter: new RateLimiter({ perClient: 1, clientWindowMs: 3_600_000, globalPerUtcDay: 150 }),
  }));
  try {
    for (const body of ['{}', JSON.stringify({ ...FORECAST, outcomes: ['Yes'] }), JSON.stringify({ ...FORECAST, closes_at: 'soon' })]) {
      const r = await s.request('POST', '/forecast', JSON_HEADERS, body);
      assert.equal(r.status, 400, body);
    }
    assert.equal(seen.length, 0);
    const ok = await s.request('POST', '/forecast', { ...JSON_HEADERS, origin: APP }, JSON.stringify(FORECAST));
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { bps: [6000, 4000] });
    assert.equal(ok.headers['access-control-allow-origin'], APP);
    assert.deepEqual(seen, [{
      id: 'new', question: FORECAST.question, outcomes: FORECAST.outcomes, rules: FORECAST.rules, source: FORECAST.source,
      closeTs: Date.parse(FORECAST.closes_at) / 1000, resolutionDeadline: Date.parse(FORECAST.resolution_deadline_at) / 1000,
    }]);
    const over = await s.request('POST', '/forecast', JSON_HEADERS, JSON.stringify(FORECAST));
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers['retry-after']) > 0);
  } finally {
    await s.close();
  }
});

test('POST /forecast answers 503 when AI is not set up, and GET is refused', async () => {
  const s = await start(deps());
  try {
    assert.equal((await s.request('POST', '/forecast', JSON_HEADERS, JSON.stringify(FORECAST))).status, 503);
    assert.equal((await s.request('GET', '/forecast')).status, 405);
  } finally {
    await s.close();
  }
});

test('other paths are not handled', async () => {
  const s = await start(deps());
  try {
    const r = await s.request('GET', '/health');
    assert.equal(r.status, 404);
    assert.equal(r.body, 'not mine');
  } finally {
    await s.close();
  }
});
