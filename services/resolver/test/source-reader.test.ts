// Copied from backend/src/source-reader.test.ts (pre-hackathon NEAR code; converted from node:test to vitest).
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'vitest';
import {
  defaultReaderDeps,
  fetchSource,
  cutChars,
  limitLookups,
  mayReadLater,
  pinnedLookup,
  readSource,
  SOURCE_BYTES,
  wellFormed,
  SourceFetchError,
  type ReaderDeps,
} from '../src/source-reader.js';

async function serve(handler: http.RequestListener): Promise<{ port: number; close(): Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** Deps that let a test reach its own server on 127.0.0.1 under a made-up host name. */
const local = (): ReaderDeps => ({ resolveHost: async () => ['127.0.0.1'], allowAddress: ip => ip === '127.0.0.1' });

const call = (look: ReturnType<typeof pinnedLookup>, host: string, options: object) =>
  new Promise<unknown[]>(resolve => look(host, options, (...args: unknown[]) => resolve(args)));

test('pinnedLookup answers only the vetted host, in both callback forms', async () => {
  const look = pinnedLookup('example.test', ['93.184.216.34']);
  assert.deepEqual(await call(look, 'example.test', {}), [null, '93.184.216.34', 4]);
  assert.deepEqual(await call(look, 'example.test', { all: true }), [null, [{ address: '93.184.216.34', family: 4 }]]);
  const other = await call(look, 'other.test', {});
  assert.ok(other[0] instanceof Error);
});

test('fetchSource refuses a host that resolves to a private address', async () => {
  const deps: ReaderDeps = { resolveHost: async () => ['10.0.0.5'], allowAddress: defaultReaderDeps.allowAddress };
  await assert.rejects(
    fetchSource(new URL('http://intranet.test/'), deps),
    (e: unknown) => e instanceof SourceFetchError && e.problem === 'private_address',
  );
});

test('fetchSource connects to the address it vetted, without a second lookup', async () => {
  let seenHost = '';
  const srv = await serve((req, res) => {
    seenHost = String(req.headers.host);
    res.end('hello world');
  });
  try {
    let lookups = 0;
    const deps: ReaderDeps = {
      resolveHost: async () => (++lookups === 1 ? ['127.0.0.1'] : ['10.9.9.9']),
      allowAddress: ip => ip === '127.0.0.1',
    };
    const r = await fetchSource(new URL(`http://rebind.test:${srv.port}/`), deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.toString('utf8'), 'hello world');
    assert.equal(lookups, 1);
    assert.equal(seenHost, `rebind.test:${srv.port}`);
  } finally {
    await srv.close();
  }
});

test('fetchSource refuses a redirect to a disallowed URL', async () => {
  const srv = await serve((_req, res) => {
    res.writeHead(302, { location: 'http://localhost/x' });
    res.end();
  });
  try {
    await assert.rejects(
      fetchSource(new URL(`http://hop.test:${srv.port}/`), local()),
      (e: unknown) => e instanceof SourceFetchError && e.problem === 'fetch_failed' && /redirects/.test(e.message),
    );
  } finally {
    await srv.close();
  }
});

test('fetchSource refuses a redirect to an IPv6 literal that carries a private IPv4 address', async () => {
  const srv = await serve((_req, res) => {
    res.writeHead(302, { location: 'http://[::ffff:127.0.0.1]/' });
    res.end();
  });
  try {
    await assert.rejects(
      fetchSource(new URL(`http://hop.test:${srv.port}/`), local()),
      (e: unknown) => e instanceof SourceFetchError && /redirects somewhere it may not be fetched/.test(e.message),
    );
  } finally {
    await srv.close();
  }
});

test('fetchSource gives up at its deadline when DNS does not answer', async () => {
  const deps: ReaderDeps = { resolveHost: () => new Promise<string[]>(() => {}), allowAddress: () => true };
  const t0 = Date.now();
  await assert.rejects(
    fetchSource(new URL('http://slow-dns.test/'), deps, 0, Date.now() + 50),
    (e: unknown) => e instanceof SourceFetchError && e.problem === 'fetch_failed' && /in time/.test(e.message),
  );
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
}, 3000);

test('fetchSource gives up at its deadline when the server does not answer', async () => {
  const srv = await serve(() => {}); // accepts the request and never answers
  try {
    const t0 = Date.now();
    await assert.rejects(
      fetchSource(new URL(`http://stall.test:${srv.port}/`), local(), 0, Date.now() + 100),
      (e: unknown) => e instanceof SourceFetchError && e.problem === 'fetch_failed' && /in time/.test(e.message),
    );
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  } finally {
    await srv.close();
  }
}, 3000);

test('limitLookups refuses a lookup while two are still pending, even after their callers gave up', async () => {
  const pending: Array<(a: string[]) => void> = [];
  const resolveHost = limitLookups(() => new Promise<string[]>(r => pending.push(r)), 2);
  const first = resolveHost('a.test');
  const second = resolveHost('b.test');
  await assert.rejects(resolveHost('c.test'), (e: unknown) => e instanceof SourceFetchError && e.problem === 'fetch_failed');
  pending[0](['93.184.216.34']);
  assert.deepEqual(await first, ['93.184.216.34']);
  const third = resolveHost('c.test');
  pending[1](['1.1.1.1']);
  pending[2](['8.8.8.8']);
  assert.deepEqual(await Promise.all([second, third]), [['1.1.1.1'], ['8.8.8.8']]);
});

test('fetchSource stops reading at 1 MB', async () => {
  const srv = await serve((_req, res) => res.end(Buffer.alloc(1_500_000, 97)));
  try {
    const r = await fetchSource(new URL(`http://big.test:${srv.port}/`), local());
    assert.ok(r.body.length > 0 && r.body.length <= SOURCE_BYTES, `read ${r.body.length} bytes`);
    assert.equal(r.truncated, true, 'and says the page goes on');
    // readSource passes that on, so the judge is not told it saw the page's end.
    const read = await readSource('https://example.com/big', defaultReaderDeps, async (url) => ({ ...r, final: url }));
    assert.equal(read.truncated, true);
    assert.equal((await readSource('https://example.com/small', defaultReaderDeps, async (url) => ({ final: url, status: 200, body: Buffer.from('short') }))).truncated, undefined);
  } finally {
    await srv.close();
  }
  const small = await serve((_req, res) => res.end('short'));
  try {
    assert.equal((await fetchSource(new URL(`http://small.test:${small.port}/`), local())).truncated, undefined);
  } finally {
    await small.close();
  }
});

test('readSource gives the page text, and no text for HTTP 404', async () => {
  const page = async (url: URL) => ({ final: url, status: 200, body: Buffer.from('<p>Hi <b>there</b></p><script>x()</script>') });
  const ok = await readSource('https://example.com/page', defaultReaderDeps, page);
  assert.equal(ok.sourceText, 'Hi there');
  assert.equal(ok.source?.status, 200);

  const missing = async (url: URL) => ({ final: url, status: 404, body: Buffer.from('<h1>Not found</h1>') });
  const r = await readSource('https://example.com/missing', defaultReaderDeps, missing);
  assert.equal(r.sourceText, null);
  assert.equal(r.source?.error, 'HTTP 404');
});

test('readSource also gives the whole text, which the judge cuts its excerpt from', async () => {
  const long = `<p>${'row '.repeat(8_000)}END</p>`;
  const page = async (url: URL) => ({ final: url, status: 200, body: Buffer.from(long) });
  const r = await readSource('https://example.com/feed', defaultReaderDeps, page);
  assert.equal(r.sourceText?.length, 20_000);
  assert.equal(r.fullText?.length, 8_000 * 4 + 3);
  assert.ok(r.fullText!.endsWith('row END') && !r.sourceText!.includes('END'));
  const missing = async (url: URL) => ({ final: url, status: 404, body: Buffer.from('gone') });
  assert.equal((await readSource('https://example.com/missing', defaultReaderDeps, missing)).fullText, undefined);
});

test('mayReadLater: a timeout, a network error, HTTP 408, 425, 429 and 5xx may pass; a refusal will not', () => {
  const at = { url: 'https://example.com/x', fetched_at: '2026-12-07T00:00:00.000Z' };
  for (const status of [408, 425, 429, 500, 502, 503, 529]) assert.equal(mayReadLater({ ...at, status, error: `HTTP ${status}` }), true, String(status));
  for (const status of [400, 401, 403, 404, 410, 451]) assert.equal(mayReadLater({ ...at, status, error: `HTTP ${status}` }), false, String(status));
  // A read that kept only the error text is classified by it.
  assert.equal(mayReadLater({ ...at, error: 'HTTP 429' }), true);
  assert.equal(mayReadLater({ ...at, error: 'HTTP 403' }), false);
  assert.equal(mayReadLater({ ...at, error: 'the source did not answer in time (10 seconds a request, 15 in all)' }), true);
  assert.equal(mayReadLater({ ...at, error: 'the source could not be fetched (ECONNRESET)' }), true);
  assert.equal(mayReadLater({ ...at, error: 'the source resolves to a private address' }), false);
  assert.equal(mayReadLater({ ...at, error: 'the source redirects somewhere it may not be fetched' }), false);
  assert.equal(mayReadLater({ ...at, error: "the source's host nowhere.example could not be found" }), false);
  // Not a public URL at all, and a page that was read.
  assert.equal(mayReadLater(null), false);
  assert.equal(mayReadLater({ ...at, status: 200 }), false);
});

test('a lookup that failed for now is not a host that does not exist', async () => {
  const failing = (code?: string): ReaderDeps => ({
    resolveHost: async () => {
      throw Object.assign(new Error(`getaddrinfo ${code} x.test`), code ? { code } : {});
    },
    allowAddress: () => true,
  });
  for (const code of ['EAI_AGAIN', 'ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED']) {
    const r = await readSource('https://x.test/page', failing(code));
    assert.equal(r.source?.error, `the source's host x.test could not be looked up just now (${code})`);
    assert.equal(mayReadLater(r.source), true, code);
  }
  for (const code of ['ENOTFOUND', 'ENODATA', undefined]) {
    const r = await readSource('https://x.test/page', failing(code));
    assert.equal(r.source?.error, "the source's host x.test could not be found");
    assert.equal(mayReadLater(r.source), false, String(code));
  }
});

test('wellFormed replaces a surrogate half without its partner, and nothing else', () => {
  assert.equal(wellFormed('a😀b'), 'a😀b');
  assert.equal(wellFormed('a\ud83db'), 'a\ufffdb');
  assert.equal(wellFormed('a\ude00b'), 'a\ufffdb');
  assert.equal(wellFormed('\ud83d'), '\ufffd');
  assert.equal(wellFormed('\ude00\ud83d'), '\ufffd\ufffd');
  assert.equal(wellFormed('😀\ud83d😀'), '😀\ufffd😀');
  assert.equal(wellFormed(''), '');
});

test('cutChars and the 20,000 characters of a source never end inside a surrogate pair', async () => {
  assert.equal(cutChars('ab😀', 3), 'ab');
  assert.equal(cutChars('ab😀', 4), 'ab😀');
  assert.equal(cutChars('abc', 5), 'abc');
  // 19,999 letters, then emoji: character 20,000 would be half of the first one.
  const page = async (url: URL) => ({ final: url, status: 200, body: Buffer.from(`${'a'.repeat(19_999)}${'😀'.repeat(10)}`) });
  const r = await readSource('https://example.com/emoji', defaultReaderDeps, page);
  assert.equal(r.sourceText, 'a'.repeat(19_999));
  assert.equal(r.fullText!.length, 19_999 + 20);
  // A page that itself carries a lone half (an entity, a broken feed) is read with U+FFFD in its place.
  const broken = async (url: URL) => ({ final: url, status: 200, body: Buffer.from('<p>price &#xD83D; 61.2</p>') });
  const b = await readSource('https://example.com/broken', defaultReaderDeps, broken);
  assert.ok(!/[\ud800-\udfff]/.test(b.fullText!), b.fullText);
});

test('readSource gives nothing for a source that is not a URL', async () => {
  assert.deepEqual(await readSource('CoinGecko API'), { source: null, sourceText: null });
});
