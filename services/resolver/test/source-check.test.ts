// Copied from backend/src/source-check.test.ts (pre-hackathon NEAR code; converted from node:test to vitest).
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { checkSource, MIN_TEXT_CHARS } from '../src/source-check.js';
import { SourceFetchError } from '../src/source-reader.js';

const now = new Date('2026-11-14T01:00:30Z');
const START = 1794531600; // the Coinbase probe minute for `now`
const page = (status: number, body: string) => async (url: URL) => ({ final: url, status, body: Buffer.from(body) });

test('refuses text that is not a URL', async () => {
  const r = await checkSource('CoinGecko API', { now, fetch: page(200, 'x') });
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'not_a_url');
});

test('a page with 6 characters of text fails as too_little_text', async () => {
  const r = await checkSource('https://www.spacex.com/launches/', { now, fetch: page(200, '<script>x()</script>Hello!') });
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'too_little_text');
  assert.equal(r.chars, 6);
  assert.match(r.message, /6 characters/);
  assert.match(r.message, /JavaScript/);
});

test('a page with 200 characters passes', async () => {
  const r = await checkSource('  https://example.com/table  ', { now, fetch: page(200, `<p>${'a'.repeat(MIN_TEXT_CHARS)}</p>`) });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'https://example.com/table');
  assert.equal(r.chars, 200);
  assert.equal(r.excerpt, 'a'.repeat(200));
  assert.equal(r.problem, undefined);
});

test('a readable page whose newest date is long past passes with a warning: it may never be updated', async () => {
  const template = `{"datum":"2022-11-08T13:25:00Z","slovenija":{"prc":0.4646},"pad":"${'x'.repeat(MIN_TEXT_CHARS)}"}`;
  const r = await checkSource('https://www.dvk-rs.si/fileadmin/user_upload/udelezba_ZIURS.json', { now, fetch: page(200, template) });
  assert.equal(r.ok, true);
  assert.equal(r.newest_date, '2022-11-08');
  assert.match(r.message, /newest date is 2022-11-08, \d+ days ago/);
  assert.match(r.message, /the address the publisher updates for this event/);
  const fresh = await checkSource('https://example.com/table', { now, fetch: page(200, `<p>updated 2026-11-13 ${'a'.repeat(MIN_TEXT_CHARS)}</p>`) });
  assert.equal(fresh.newest_date, undefined);
  assert.doesNotMatch(fresh.message, /newest date/);
});

test('HTTP 403 fails as http_error', async () => {
  const r = await checkSource('https://stooq.com/q/d/?s=nvda.us', { now, fetch: page(403, 'Access denied'.repeat(30)) });
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'http_error');
  assert.match(r.message, /403/);
});

test('a catalog URL is checked with its probe', async () => {
  const asked: string[] = [];
  const fetch = async (url: URL) => {
    asked.push(url.toString());
    return { final: url, status: 200, body: Buffer.from(JSON.stringify([[START + 60, 1, 2, 1.5, 1.7, 9]])) };
  };
  const r = await checkSource('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=1795185000&end=1795185600', { now, fetch });
  const probe = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${START}&end=${START + 600}`;
  assert.deepEqual(asked, [probe]);
  assert.equal(r.ok, true);
  assert.equal(r.checked_with, probe);
});

test('a catalog probe with the wrong shape fails as unexpected_shape', async () => {
  const r = await checkSource('https://api.frankfurter.dev/v1/2026-11-20?from=USD&to=XYZ', { now, fetch: page(200, '{"message":"not found"}') });
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'unexpected_shape');
});

test('fetch errors keep their problem', async () => {
  const fetch = async () => {
    throw new SourceFetchError('private_address', 'the source resolves to a private address');
  };
  const r = await checkSource('https://intranet.example.com/', { now, fetch });
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'private_address');
  assert.match(r.message, /private address/);
});
