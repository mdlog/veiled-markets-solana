// Link cards in serve-web.mjs: /market/:id, /launch/:id and /turbo/:symbol get index.html with the page's question and
// odds in the title, description, og:* and twitter:* tags, read from a fake API on an ephemeral port. Any failure (an
// unknown id, a timeout, an API error) serves index.html unchanged; other paths behave as before.
//
//   node --test scripts/deploy/serve-web.test.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyCard, createPreviews, createWebServer, launchCard, marketCard, maxBody, previewTarget } from './serve-web.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The app's own index.html, so the tags are found in the markup the build ships.
const dist = mkdtempSync(path.join(tmpdir(), 'serve-web-test-'));
copyFileSync(path.join(here, '../../app/index.html'), path.join(dist, 'index.html'));
writeFileSync(path.join(dist, 'robots.txt'), 'User-agent: *\n');
const INDEX = readFileSync(path.join(dist, 'index.html'), 'utf8');

const MARKET = {
  market: '97nbrwFrM53bnQ9KLBrSaRk8gJN8CCaZwMHrTCTrwtZd',
  market_id: '5434802403434267666',
  n: 2,
  status: 'active',
  winner: null,
  listed: true,
  metadata: {
    category: 3,
    description: 'Resolves Yes if the close of Coinbase Exchange ETH-USD daily candle for 7 December 2026 is 1,350.00 or more.',
    outcomeLabels: ['Yes', 'No'],
    question: 'Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?',
    resolutionSource: 'https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400',
  },
  prices: [0.4761, 0.5238],
  close_ts: 1796601600,
  phase: 'trading',
  standards: { status: 'passed', checked_at: 1796517103 },
  trading_open: true,
  recent_trades: [],
};
const LAUNCH = {
  address: '2ytpQLUWztDBovWaRqzmKbiNZcK4yeQmb2cotqbugwHg',
  market_id: '1808403917719493186',
  status: 'funding',
  listed: true,
  metadata: { ...MARKET.metadata, question: 'Will SOL-USD close at or above $60 on Coinbase on Saturday 12 December 2026 (UTC)?' },
  standards: { status: 'passed', checked_at: 1796521141 },
  pledged_yes: '40000000',
  pledged_no: '25000000',
  pledged: '65000000',
  threshold: '100000000',
  progress_bps: 6500,
  open_yes_bps: 6153,
  pledge_count: 2,
  close_ts: 1797033600,
  funding_deadline: 4102444800, // 2100: still funding whenever this runs
  proposer: 'DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r',
};
const ROUNDS = {
  rounds: [
    { round: '66dQk2pH7ricM7eKxES6XrM9wv6Lj7ssA6z1JbUYyKrc', symbol: 'SOL', status: 'active', open_ts: 1796521200, close_ts: 1796521500, open_price: { value: '58.26178374' } },
  ],
};
const INJECTED = '</title><script>alert(1)</script> "quoted" & \'single\' <b>bold</b>?';

// ---- the fake API: one handler per path, every hit counted ----
const hits = new Map();
const routes = new Map([
  ['/v1/venue/markets/5434802403434267666', (res) => json(res, 200, MARKET)],
  ['/v1/venue/markets/111', (res) => json(res, 200, { ...MARKET, market_id: '111', metadata: { ...MARKET.metadata, question: INJECTED } })],
  ['/v1/venue/markets/222', (res) => json(res, 200, { ...MARKET, market_id: '222', standards: { status: 'unchecked', checked_at: null } })],
  ['/v1/venue/markets/333', (res) => json(res, 200, MARKET)],
  ['/v1/venue/markets/444', (res) => setTimeout(() => json(res, 200, { ...MARKET, market_id: '444' }), 50)],
  ['/v1/venue/markets/500', (res) => json(res, 500, { error: { code: 'internal' } })],
  ['/v1/venue/markets/777', (res) => setTimeout(() => json(res, 200, MARKET), 3000).unref()],
  ['/v1/venue/markets/776', (res) => setTimeout(() => json(res, 200, MARKET), 3000).unref()],
  ['/v1/venue/markets/888', (res) => setTimeout(() => json(res, 200, { ...MARKET, market_id: '888' }), 600).unref()],
  ['/v1/venue/launches/1808403917719493186', (res) => json(res, 200, LAUNCH)],
  ['/v1/venue/rounds?symbol=SOL&limit=3', (res) => json(res, 200, ROUNDS)],
  ['/v1/venue/rounds?symbol=NOPE&limit=3', (res) => json(res, 200, { rounds: [] })],
  ['/v1/health', (res) => json(res, 200, { ok: true })],
]);
function json(res, status, body) {
  if (res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
const api = http.createServer((req, res) => {
  hits.set(req.url, (hits.get(req.url) ?? 0) + 1);
  const h = routes.get(req.url);
  if (h) return h(res);
  json(res, 404, { error: { code: 'market_not_found', message: 'no venue market at this address' } });
});
const hitsOf = (p) => hits.get(p) ?? 0;

let web;
let base;
let apiUrl;
before(async () => {
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  apiUrl = new URL(`http://127.0.0.1:${api.address().port}`);
  web = createWebServer({ dist, api: apiUrl, ai: null, upstream: null, redirect: null, previews: createPreviews({ base: apiUrl, timeoutMs: 300, fetchMs: 1000 }) });
  web.listen(0, '127.0.0.1');
  await once(web, 'listening');
  base = `http://127.0.0.1:${web.address().port}`;
});
after(() => {
  web.closeAllConnections();
  web.close();
  api.closeAllConnections();
  api.close();
  for (const f of ['index.html', 'robots.txt']) unlinkSync(path.join(dist, f));
  rmdirSync(dist);
});

const get = async (p, init) => {
  const res = await fetch(base + p, init);
  return { res, html: await res.text() };
};
/** The content of a <meta name|property="key"> tag, unescaped only for the test's comparisons. */
const meta = (html, key) => {
  const m = new RegExp(`<meta\\b[^>]*(?:name|property)="${key.replace(/[.:]/g, '\\$&')}"[^>]*content="([^"]*)"`).exec(html);
  return m ? m[1] : null;
};
const title = (html) => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];

describe('link cards', () => {
  it('a market page: the question, the odds and the canonical URL; the image stays the site card', async () => {
    const { res, html } = await get('/market/5434802403434267666');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(html));
    const q = 'Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?';
    assert.equal(title(html), `${q} | Veiled Markets`); // "$1" stays text (a function replacement)
    assert.equal(meta(html, 'og:title'), q);
    assert.equal(meta(html, 'twitter:title'), q);
    const d = meta(html, 'og:description');
    assert.match(d, /^Yes 47\.6% · No 52\.4%\. Trading closes 7 Dec 2026, 00:00 UTC\. A private prediction market on Solana devnet/);
    assert.equal(meta(html, 'description'), d);
    assert.equal(meta(html, 'twitter:description'), d);
    assert.equal(meta(html, 'og:url'), 'https://veiledmarkets.xyz/market/5434802403434267666');
    assert.equal(meta(html, 'og:image'), 'https://veiledmarkets.xyz/og.png');
    assert.equal(meta(html, 'twitter:image'), 'https://veiledmarkets.xyz/og.png');
    assert.equal(meta(html, 'twitter:card'), 'summary_large_image');
    assert.equal(html.match(/<title>/g).length, 1);
    assert.equal(html.match(/property="og:url"/g).length, 1);
    // Everything else in the page is as built.
    const rest = (doc) => doc.replace(/<title>[\s\S]*?<\/title>|<meta\b[^>]*>/g, '').replace(/\s+/g, ' ');
    assert.equal(rest(html), rest(INDEX));
  });

  it('a launch page: its opening odds, how far it is funded and when funding closes', async () => {
    const { res, html } = await get('/launch/1808403917719493186');
    assert.equal(res.status, 200);
    const q = 'Will SOL-USD close at or above $60 on Coinbase on Saturday 12 December 2026 (UTC)?';
    assert.equal(meta(html, 'og:title'), q);
    assert.equal(
      meta(html, 'og:description'),
      'A crowd-seeded launch, 65% funded of 100 USDC. Opens at Yes 61.5% · No 38.5%. Funding closes 1 Jan 2100, 00:00 UTC. Pledges are private, on Solana devnet.',
    );
    assert.equal(meta(html, 'og:url'), 'https://veiledmarkets.xyz/launch/1808403917719493186');
    assert.ok(!html.includes(LAUNCH.proposer), 'the proposer is not on the card');
  });

  it('a turbo page: the symbol and the round window, the symbol in capitals', async () => {
    const { html } = await get('/turbo/sol');
    assert.equal(meta(html, 'og:title'), 'Solana (SOL) up or down in 5 minutes');
    assert.equal(title(html), 'Solana (SOL) up or down in 5 minutes | Veiled Markets');
    assert.match(meta(html, 'og:description'), /^Rolling 5-minute rounds on SOL\/USD/);
    assert.equal(meta(html, 'og:url'), 'https://veiledmarkets.xyz/turbo/SOL');
  });

  it('an unknown id, a symbol with no rounds, or an unchecked market text: the plain page', async () => {
    assert.equal((await get('/market/999')).html, INDEX);
    assert.equal(hitsOf('/v1/venue/markets/999'), 1);
    assert.equal((await get('/turbo/NOPE')).html, INDEX);
    assert.equal((await get('/market/222')).html, INDEX);
  });

  it('an API that does not answer in time: the plain page, without waiting for it', async () => {
    const t0 = Date.now();
    const { res, html } = await get('/market/777');
    assert.equal(res.status, 200);
    assert.equal(html, INDEX);
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  });

  it('a read past its limit is dropped and not kept: the next request asks again', async () => {
    assert.equal((await get('/market/776')).html, INDEX);
    assert.equal((await get('/market/776')).html, INDEX); // the same read, still under way: not asked twice
    assert.equal(hitsOf('/v1/venue/markets/776'), 1);
    await new Promise((r) => setTimeout(r, 800)); // past fetchMs: that read was aborted
    assert.equal((await get('/market/776')).html, INDEX);
    assert.equal(hitsOf('/v1/venue/markets/776'), 2);
  });

  it('a slow answer still fills the cache: the page after it has the card', async () => {
    assert.equal((await get('/market/888')).html, INDEX); // served plain after 300 ms
    await new Promise((r) => setTimeout(r, 500)); // the read lands at 600 ms
    const { html } = await get('/market/888');
    assert.equal(meta(html, 'og:url'), 'https://veiledmarkets.xyz/market/888');
    assert.equal(hitsOf('/v1/venue/markets/888'), 1);
  });

  it('an API error: the plain page, and the next request asks again (errors are not cached)', async () => {
    assert.equal((await get('/market/500')).html, INDEX);
    assert.equal((await get('/market/500')).html, INDEX);
    assert.equal(hitsOf('/v1/venue/markets/500'), 2);
  });

  it('HTML in a question is escaped: no tag, no broken attribute', async () => {
    const { html } = await get('/market/111');
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('<b>bold</b>'));
    assert.equal(html.match(/<title>/g).length, 1);
    assert.equal(html.match(/<\/title>/g).length, 1);
    const esc = '&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &quot;quoted&quot; &amp; &#39;single&#39; &lt;b&gt;bold&lt;/b&gt;?';
    assert.equal(meta(html, 'og:title'), esc);
    assert.equal(title(html), `${esc} | Veiled Markets`);
  });

  it('a card is kept for a minute: a second request does not ask the API', async () => {
    const a = await get('/market/333');
    const b = await get('/market/333');
    assert.equal(a.html, b.html);
    assert.equal(hitsOf('/v1/venue/markets/333'), 1);
    // A "none" is kept as well.
    await get('/market/998');
    await get('/market/998');
    assert.equal(hitsOf('/v1/venue/markets/998'), 1);
  });

  it('concurrent requests for one page ask the API once', async () => {
    const pages = await Promise.all([1, 2, 3, 4].map(() => get('/market/444')));
    assert.ok(pages.every((p) => meta(p.html, 'og:url') === 'https://veiledmarkets.xyz/market/444'));
    assert.equal(hitsOf('/v1/venue/markets/444'), 1);
  });

  it('HEAD: the same headers as GET, no body', async () => {
    const g = await get('/market/5434802403434267666');
    const h = await fetch(`${base}/market/5434802403434267666`, { method: 'HEAD' });
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('content-length'), g.res.headers.get('content-length'));
    assert.equal(await h.text(), '');
  });

  it('other paths and methods behave as before', async () => {
    assert.equal((await get('/dashboard')).html, INDEX);
    assert.equal((await get('/market/not-an-id')).html, INDEX);
    assert.equal((await get('/market/5434802403434267666/extra')).html, INDEX);
    assert.equal((await get('/robots.txt')).html, 'User-agent: *\n');
    assert.equal((await get('/missing.js')).res.status, 404);
    const post = await fetch(`${base}/market/5434802403434267666`, { method: 'POST', body: 'x' });
    assert.equal(post.status, 405);
    assert.equal(hitsOf('/v1/venue/markets/not-an-id'), 0);
    const health = await get('/v1/health');
    assert.equal(health.res.status, 200);
    assert.deepEqual(JSON.parse(health.html), { ok: true });
  });

  it('with link cards off, every page is the plain index.html', async () => {
    const off = createWebServer({ dist, api: apiUrl, ai: null, upstream: null, redirect: null, linkPreviews: false });
    off.listen(0, '127.0.0.1');
    await once(off, 'listening');
    try {
      const before = hitsOf('/v1/venue/markets/5434802403434267666');
      const html = await (await fetch(`http://127.0.0.1:${off.address().port}/market/5434802403434267666`)).text();
      assert.equal(html, INDEX);
      assert.equal(hitsOf('/v1/venue/markets/5434802403434267666'), before);
    } finally {
      off.closeAllConnections();
      off.close();
    }
  });
});

describe('cache expiry', () => {
  it('asks again once the minute is over', async () => {
    let clock = 1_000_000;
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(JSON.stringify(MARKET), { status: 200 });
    };
    const p = createPreviews({ base: 'http://api.test', fetchImpl, now: () => clock });
    const t = { kind: 'market', key: '5434802403434267666' };
    assert.equal((await p.card(t)).url, 'https://veiledmarkets.xyz/market/5434802403434267666');
    clock += 59_000;
    await p.card(t);
    assert.equal(calls, 1);
    clock += 2_000;
    await p.card(t);
    assert.equal(calls, 2);
  });

  it('keeps at most `max` pages, dropping the oldest', async () => {
    const fetchImpl = async () => new Response('{}', { status: 404 });
    const p = createPreviews({ base: 'http://api.test', fetchImpl, max: 3 });
    for (const k of ['1', '2', '3', '4', '5']) await p.card({ kind: 'market', key: k });
    assert.equal(p.size, 3);
  });
});

describe('cards', () => {
  it('routes: decimal ids and base58 addresses, turbo symbols in capitals; nothing else', () => {
    assert.deepEqual(previewTarget('/market/5434802403434267666'), { kind: 'market', key: '5434802403434267666' });
    assert.deepEqual(previewTarget('/market/97nbrwFrM53bnQ9KLBrSaRk8gJN8CCaZwMHrTCTrwtZd/'), { kind: 'market', key: '97nbrwFrM53bnQ9KLBrSaRk8gJN8CCaZwMHrTCTrwtZd' });
    assert.deepEqual(previewTarget('/launch/1808403917719493186'), { kind: 'launch', key: '1808403917719493186' });
    assert.deepEqual(previewTarget('/turbo/btc'), { kind: 'turbo', key: 'BTC' });
    for (const p of ['/', '/dashboard', '/market/', '/market/12a', '/market/../v1/x', '/turbo/so-l', '/launch/1/2', '/verify/turbo/123']) {
      assert.equal(previewTarget(p), null, p);
    }
  });

  it('a resolved, a cancelled and a closed market say so', () => {
    assert.match(marketCard({ ...MARKET, phase: 'resolved', winner: 2 }).description, /^Resolved: No\./);
    assert.match(marketCard({ ...MARKET, phase: 'cancelled' }).description, /^Cancelled\./);
    assert.match(marketCard({ ...MARKET, phase: 'voting' }).description, /^Trading closed at Yes 47\.6% · No 52\.4%; the outcome is being resolved\./);
  });

  it('no card without a listed question', () => {
    assert.equal(marketCard({ ...MARKET, listed: false }), null);
    assert.equal(marketCard({ ...MARKET, metadata: null }), null);
    assert.equal(launchCard({ ...LAUNCH, listed: false }), null);
  });

  it('a launch with no pledges, one that opened, one past its deadline', () => {
    assert.match(launchCard({ ...LAUNCH, open_yes_bps: null, progress_bps: 0 }).description, /^A crowd-seeded launch, 0% funded of 100 USDC\. No pledges yet\./);
    assert.match(launchCard({ ...LAUNCH, status: 'graduated', open_yes_bps: 4761 }).description, /^A crowd-seeded launch that opened its market at Yes 47\.6% · No 52\.4%\./);
    assert.match(launchCard({ ...LAUNCH, funding_deadline: 100 }).description, /funding closed before it opened/);
  });

  it('a very long question is cut at a word in the title tag', () => {
    const long = `Will ${'very '.repeat(80)}long question resolve Yes?`;
    const html = applyCard(INDEX, { title: long, description: 'd', url: 'https://veiledmarkets.xyz/market/1' });
    const t = title(html);
    assert.ok([...t].length <= 200, t);
    assert.match(t, /^Will very very .* very… \| Veiled Markets$/);
    assert.ok([...meta(html, 'og:title')].length <= 200);
  });
});

describe('request body limits', () => {
  it('passes up to 3.5 MiB to the evidence content POST and 256 KiB to everything else', () => {
    assert.equal(maxBody('POST', '/v1/evidence/6900538206191021275/content'), 3.5 * 1024 * 1024);
    assert.equal(maxBody('POST', '/v1/evidence/6900538206191021275/content?x=1'), 3.5 * 1024 * 1024);
    assert.equal(maxBody('POST', '/v1/relay'), 256 * 1024);
    assert.equal(maxBody('POST', '/v1/evidence/handles'), 256 * 1024);
    assert.equal(maxBody('POST', '/v1/evidence/1/content/extra'), 256 * 1024);
    assert.equal(maxBody('GET', '/v1/evidence/1/content'), 256 * 1024);
  });
});
