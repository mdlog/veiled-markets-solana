#!/usr/bin/env node
// Serves the built web app (web/dist) and proxies /v1/* to the services API, on one origin.
// Zero dependencies (Node ≥ 20). Meant to sit behind a Cloudflare Tunnel on 127.0.0.1.
//
//   WEB_DIST=web/dist API_URL=http://127.0.0.1:8796 HOST=127.0.0.1 PORT=8797 node scripts/deploy/serve-web.mjs
//
// Client IP: the tunnel connects from localhost, so the visitor's address arrives in CF-Connecting-IP. It is passed
// to the API as X-Forwarded-For (the API trusts 127.0.0.1 via TRUSTED_PROXIES) for per-IP rate limits.
//
// Link cards: a GET or HEAD of /market/:id, /launch/:id or /turbo/:symbol gets index.html with its title, description,
// og:title, og:description, og:url, twitter:title and twitter:description set from the public market, launch or round
// (read from the API this server proxies to; a page waits 1.5 s at most, and a card is kept 60 s), so a link posted on
// X or Telegram shows its question and odds. The image stays the site's og.png. Any failure serves index.html
// unchanged. LINK_PREVIEWS=0 turns this off; PUBLIC_ORIGIN (default https://veiledmarkets.xyz) is the origin og:url
// names. Tests: node --test scripts/deploy/serve-web.test.mjs
import http from 'node:http';
import https from 'node:https';
import { createReadStream, realpathSync } from 'node:fs';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.resolve(process.env.WEB_DIST ?? 'web/dist');
const API = new URL(process.env.API_URL ?? 'http://127.0.0.1:8796');
// The AI create helper (services/resolver), served under /ai on the same origin when AI_URL is set.
const AI = process.env.AI_URL ? new URL(process.env.AI_URL) : null;
// UPSTREAM_URL, when set, takes /v1/* and /ai/* as they are to another Veiled web origin (http or https), in place of
// API_URL and AI_URL: an old host keeps its domain working while the services run elsewhere (deploy/railway).
const UPSTREAM = process.env.UPSTREAM_URL ? new URL(process.env.UPSTREAM_URL) : null;
// REDIRECT_ORIGIN, when set, sends every page and file request (not /v1 or /ai) there with a 308 and the same path: an
// old domain moves its visitors to the new one while API clients and links to /v1 keep working through UPSTREAM_URL.
const REDIRECT = process.env.REDIRECT_ORIGIN ? new URL(process.env.REDIRECT_ORIGIN).origin : null;
const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 8797);
const MAX_BODY = 256 * 1024; // relay bodies are a few KB
// POST /v1/evidence/:marketId/content carries up to two attached files of 1 MiB as base64: the API's own limit for
// that route (3.5 MiB) applies, not this one.
const MAX_EVIDENCE_CONTENT_BODY = 3.5 * 1024 * 1024;
const EVIDENCE_CONTENT_PATH = /^\/v1\/evidence\/[^/?#]+\/content\/?(?:\?|$)/;
const PUBLIC_ORIGIN = new URL(process.env.PUBLIC_ORIGIN ?? 'https://veiledmarkets.xyz').origin;
const LINK_PREVIEWS = process.env.LINK_PREVIEWS !== '0';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zkey': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8', // robots.txt
  '.xml': 'application/xml; charset=utf-8', // sitemap.xml
  '.md': 'text/markdown; charset=utf-8', // skill.md, which agents read as text
  '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin-allow-popups',
};

function cacheControl(rel) {
  if (rel.startsWith('assets/')) return 'public, max-age=31536000, immutable'; // content-hashed by Vite
  if (rel.startsWith('zk/')) return 'public, max-age=3600'; // replaced in place after the ceremony
  if (rel.endsWith('.html')) return 'no-cache';
  return 'public, max-age=300';
}

// Who the client is, for the API's and the AI resolver's per-client limits (passed on as X-Forwarded-For).
// - Behind a Cloudflare Tunnel (the default), this server is reachable only through Cloudflare, so CF-Connecting-IP
//   is the visitor.
// - Behind an edge proxy that is itself reachable from anywhere (Railway; set TRUST_X_REAL_IP=1), CF-Connecting-IP is
//   whatever the sender wrote. The edge's X-Real-IP is the connecting address (the edge replaces a client's own, tested
//   4 Dec 2026), so CF-Connecting-IP is believed only when that address is Cloudflare's: the request came through a
//   proxied Cloudflare record. Cloudflare's ranges: https://www.cloudflare.com/ips (4 Dec 2026).
const TRUST_X_REAL_IP = process.env.TRUST_X_REAL_IP === '1';
const first = (h) => (Array.isArray(h) ? h[0] : h) || '';
const CLOUDFLARE = new BlockList();
for (const c of [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
]) {
  const [net, bits] = c.split('/');
  CLOUDFLARE.addSubnet(net, Number(bits), net.includes(':') ? 'ipv6' : 'ipv4');
}
export function isCloudflare(ip) {
  const a = String(ip).trim().replace(/^::ffff:/i, '');
  if (isIPv4(a)) return CLOUDFLARE.check(a, 'ipv4');
  if (isIPv6(a)) return CLOUDFLARE.check(a, 'ipv6');
  return false;
}

export function clientIp(req, trustXRealIp = TRUST_X_REAL_IP) {
  const cf = first(req.headers['cf-connecting-ip']).trim();
  if (!trustXRealIp) return cf || req.socket?.remoteAddress || '';
  const edge = first(req.headers['x-real-ip']).trim() || req.socket?.remoteAddress || '';
  return cf && isCloudflare(edge) ? cf : edge;
}

/** The largest request body passed on for `method` and `url`. */
export function maxBody(method, url) {
  return method === 'POST' && EVIDENCE_CONTENT_PATH.test(url ?? '') ? MAX_EVIDENCE_CONTENT_BODY : MAX_BODY;
}

function proxy(req, res, target = API, upstreamPath = req.url) {
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.connection;
  headers['x-forwarded-for'] = clientIp(req);
  headers['x-forwarded-proto'] = 'https';
  const client = target.protocol === 'https:' ? https : http;
  const upstream = client.request(
    { protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path: upstreamPath, headers, timeout: 60_000 },
    (up) => {
      res.writeHead(up.statusCode ?? 502, { ...up.headers, ...SECURITY_HEADERS });
      up.pipe(res);
    },
  );
  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', ...SECURITY_HEADERS });
    res.end(JSON.stringify({ error: { code: 'api_unavailable', message: 'The Veiled API is not reachable right now.' } }));
  });
  let size = 0;
  const limit = maxBody(req.method, req.url);
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > limit) {
      upstream.destroy();
      if (!res.headersSent) res.writeHead(413, { 'content-type': 'application/json', ...SECURITY_HEADERS });
      res.end(JSON.stringify({ error: { code: 'body_too_large', message: 'Request body too large.' } }));
      req.destroy();
    }
  });
  req.pipe(upstream);
}

async function sendFile(res, file, rel, method) {
  const ext = path.extname(file).toLowerCase();
  const st = await stat(file);
  res.writeHead(200, {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'content-length': st.size,
    'cache-control': cacheControl(rel),
    ...SECURITY_HEADERS,
  });
  if (method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

// The SPA fallback (index.html for a client-side route) goes through `sendIndex`, which may set the page's link card.
async function serveStatic(req, res, dist, sendIndex) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', ...SECURITY_HEADERS });
    return res.end();
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400, SECURITY_HEADERS);
    return res.end();
  }
  const rel = path.posix.normalize(pathname).replace(/^\/+/, '');
  const file = path.join(dist, rel);
  if (file !== dist && !file.startsWith(dist + path.sep)) {
    res.writeHead(403, SECURITY_HEADERS);
    return res.end();
  }
  try {
    const st = await stat(file);
    if (st.isFile()) return await sendFile(res, file, rel, req.method);
  } catch {
    /* fall through */
  }
  // Unknown asset-like paths are 404s; everything else is a client-side route (SPA fallback).
  if (/\.[a-z0-9]+$/i.test(rel) && !rel.endsWith('.html')) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    return res.end('Not found');
  }
  return sendIndex(req, res, pathname);
}

// ---- link cards (X, Telegram, Discord, Slack) ----
//
// A market, launch or turbo page is one SPA route, so every link shows index.html's site-wide card. For those routes the
// page's head is set from the public view the app itself reads: the question, the odds or the status. Only public
// fields of the API's views are used (no wallet, position or balance is ever in them), and every value is HTML-escaped.
// A market whose text did not pass the market standards (the ones the API hides from its lists) keeps the plain page.

const PREVIEW_TIMEOUT_MS = 1500; // the longest a page waits for its card
const PREVIEW_FETCH_MS = 5000; // the longest a read may take to fill the cache for the next request
const PREVIEW_TTL_MS = 60_000;
const PREVIEW_CACHE_MAX = 500;
const SITE = 'Veiled Markets';
const ID = '([0-9]{1,20}|[1-9A-HJ-NP-Za-km-z]{32,44})'; // a decimal id or a base58 account address
const PREVIEW_ROUTES = [
  { kind: 'market', re: new RegExp(`^/market/${ID}/?$`) },
  { kind: 'launch', re: new RegExp(`^/launch/${ID}/?$`) },
  { kind: 'turbo', re: /^\/turbo\/([A-Za-z0-9]{1,16})\/?$/ },
];
const TURBO_NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', DOGE: 'Dogecoin', XRP: 'XRP', BNB: 'BNB', ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', DOT: 'Polkadot' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The page a path asks a card for ({ kind, key }), or null for every other path. */
export function previewTarget(pathname) {
  for (const r of PREVIEW_ROUTES) {
    const m = r.re.exec(pathname);
    if (m) return { kind: r.kind, key: r.kind === 'turbo' ? m[1].toUpperCase() : m[1] };
  }
  return null;
}

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** One line of plain text: control characters dropped, whitespace collapsed, cut at a word with … past `max`. */
function clean(s, max) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  if ([...t].length <= max) return t;
  const cut = [...t].slice(0, max - 1).join('');
  const word = cut.replace(/\s+\S*$/, '');
  return `${(word.length >= max / 2 ? word : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

const pct = (p) => (typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1 ? `${(p * 100).toFixed(1)}%` : null);
const bpsPct = (b) => (Number.isInteger(b) && b >= 0 && b <= 10_000 ? `${(b / 100).toFixed(1)}%` : null);
function when(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const d = new Date(ts * 1000);
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hm} UTC`;
}
function usdc(micro) {
  try {
    const n = Number(BigInt(micro)) / 1e6;
    return `${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} USDC`;
  } catch {
    return null;
  }
}
const labelsOf = (md, n = 2) => {
  const l = Array.isArray(md?.outcomeLabels) ? md.outcomeLabels.filter((x) => typeof x === 'string' && x.trim()) : [];
  return l.length >= 2 ? l.map((x) => clean(x, 64)) : n === 2 ? ['Yes', 'No'] : Array.from({ length: n }, (_, i) => `Outcome ${i + 1}`);
};

/** A venue market's card (GET /v1/venue/markets/:id), or null when it has no listed, checked question. */
export function marketCard(m, origin = PUBLIC_ORIGIN) {
  const md = m?.metadata;
  if (!m || m.listed !== true || typeof md?.question !== 'string' || !md.question.trim() || !/^\d+$/.test(String(m.market_id))) return null;
  if (m.standards && m.standards.status !== 'passed') return null;
  const question = clean(md.question, 300);
  const labels = labelsOf(md, Array.isArray(m.prices) ? m.prices.length : 2);
  const parts = labels.map((l, i) => (pct(m.prices?.[i]) ? `${l} ${pct(m.prices[i])}` : null));
  const odds = parts.every(Boolean) ? parts.join(' · ') : null;
  const phase = m.phase ?? (m.status === 'active' ? 'trading' : m.status);
  let status;
  if (phase === 'resolved') status = Number.isInteger(m.winner) && labels[m.winner - 1] ? `Resolved: ${labels[m.winner - 1]}.` : 'Resolved.';
  else if (phase === 'cancelled') status = 'Cancelled.';
  else if (phase === 'trading') status = [odds ? `${odds}.` : null, when(m.close_ts) ? `Trading closes ${when(m.close_ts)}.` : null].filter(Boolean).join(' ');
  else status = odds ? `Trading closed at ${odds}; the outcome is being resolved.` : 'Trading closed; the outcome is being resolved.';
  return {
    title: question,
    description: `${status} A private prediction market on Solana devnet: the odds are public, who holds each position is not.`.trim(),
    url: `${origin}/market/${m.market_id}`,
  };
}

/** A launch's card (GET /v1/venue/launches/:id), or null when it is not listed. */
export function launchCard(l, origin = PUBLIC_ORIGIN, now = Math.floor(Date.now() / 1000)) {
  const md = l?.metadata;
  if (!l || l.listed !== true || typeof md?.question !== 'string' || !md.question.trim() || !/^\d+$/.test(String(l.market_id))) return null;
  const question = clean(md.question, 300);
  const [yes, no] = labelsOf(md);
  const y = bpsPct(l.open_yes_bps);
  const odds = y ? `${yes} ${y} · ${no} ${bpsPct(10_000 - l.open_yes_bps)}` : null;
  const funded = Number.isInteger(l.progress_bps) ? `${Math.floor(Math.min(10_000, Math.max(0, l.progress_bps)) / 100)}% funded` : null;
  let status;
  if (l.status === 'graduated') status = odds ? `A crowd-seeded launch that opened its market at ${odds}.` : 'A crowd-seeded launch that opened its market.';
  else if (l.status === 'cancelled') status = 'A crowd-seeded launch, cancelled before it opened. Every pledge can be withdrawn in full.';
  else if (l.status === 'expired' || (l.status === 'funding' && Number.isFinite(l.funding_deadline) && now >= l.funding_deadline)) {
    status = 'A crowd-seeded launch whose funding closed before it opened. Every pledge can be withdrawn in full.';
  } else {
    const of = usdc(l.threshold);
    status = [
      `A crowd-seeded launch${funded ? `, ${funded}${of ? ` of ${of}` : ''}` : ''}.`,
      odds ? `Opens at ${odds}.` : 'No pledges yet.',
      when(l.funding_deadline) ? `Funding closes ${when(l.funding_deadline)}.` : null,
    ].filter(Boolean).join(' ');
  }
  return { title: question, description: `${status} Pledges are private, on Solana devnet.`, url: `${origin}/launch/${l.market_id}` };
}

/** A turbo symbol's card from its newest rounds (GET /v1/venue/rounds?symbol=), or null when it has none. */
export function turboCard(body, symbol, origin = PUBLIC_ORIGIN, now = Math.floor(Date.now() / 1000)) {
  const rounds = Array.isArray(body?.rounds) ? body.rounds.filter((r) => r && r.symbol === symbol) : [];
  if (!rounds.length) return null;
  const r = rounds.find((x) => x.status === 'active' && x.open_ts <= now && now < x.close_ts) ?? rounds[0];
  const minutes = Math.round((r.close_ts - r.open_ts) / 60);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const name = TURBO_NAMES[symbol] ? `${TURBO_NAMES[symbol]} (${symbol})` : symbol;
  return {
    title: `${name} up or down in ${minutes} minutes`,
    description: `Rolling ${minutes}-minute rounds on ${symbol}/USD, opened and settled on chain from the Pyth price. A new round opens every ${minutes} minutes. Bets are private, on Solana devnet.`,
    url: `${origin}/turbo/${symbol}`,
  };
}

/** index.html with its title, description, og:* and twitter:* text set to `card` (og:image and twitter:card stay). */
export function applyCard(html, card) {
  const title = `${clean(card.title, 180)} | ${SITE}`;
  const ogTitle = clean(card.title, 200);
  const description = clean(card.description, 300);
  const setMeta = (doc, attr, key, value) => {
    const tag = `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`;
    const re = new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${key.replace(/[.:]/g, '\\$&')}["'][^>]*>`, 'i');
    // A function replacement: a "$1" or "$&" in a question is text, not a pattern.
    if (re.test(doc)) return doc.replace(re, () => tag);
    return doc.replace(/<\/head>/i, () => `  ${tag}\n</head>`);
  };
  let out = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
  out = setMeta(out, 'name', 'description', description);
  out = setMeta(out, 'property', 'og:title', ogTitle);
  out = setMeta(out, 'property', 'og:description', description);
  out = setMeta(out, 'property', 'og:url', card.url);
  out = setMeta(out, 'name', 'twitter:title', ogTitle);
  out = setMeta(out, 'name', 'twitter:description', description);
  return out;
}

const API_PATHS = {
  market: (key) => `/v1/venue/markets/${key}`,
  launch: (key) => `/v1/venue/launches/${key}`,
  turbo: (key) => `/v1/venue/rounds?symbol=${encodeURIComponent(key)}&limit=3`,
};

/**
 * Reads cards from the API, keeps each (and each "none") for `ttlMs`, and asks once for concurrent requests of the same
 * page. A page waits `timeoutMs` at most and is served plain after that; the read itself goes on for up to `fetchMs`
 * and fills the cache for the next request. An API error, or a read past `fetchMs`, is not kept: the next request asks
 * again.
 */
export function createPreviews({ base, origin = PUBLIC_ORIGIN, timeoutMs = PREVIEW_TIMEOUT_MS, fetchMs = PREVIEW_FETCH_MS, ttlMs = PREVIEW_TTL_MS, max = PREVIEW_CACHE_MAX, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map(); // `${kind}:${key}` → { at, card }
  const pending = new Map();
  async function read(t, headers) {
    const res = await fetchImpl(new URL(API_PATHS[t.kind](t.key), base), {
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(Math.max(timeoutMs, fetchMs)),
      redirect: 'error',
    });
    if (res.status === 404 || res.status === 400) {
      await res.body?.cancel().catch(() => undefined);
      return { card: null }; // no such market, launch or symbol: kept like a card
    }
    if (!res.ok) throw new Error(`api ${res.status}`);
    const body = JSON.parse(await res.text());
    if (t.kind === 'turbo') return { card: turboCard(body, t.key, origin) };
    return { card: t.kind === 'launch' ? launchCard(body, origin) : marketCard(body, origin) };
  }
  return {
    /** The card for a page, or null (none, or the API did not answer in time). Never throws. */
    async card(t, headers = {}) {
      const k = `${t.kind}:${t.key}`;
      const hit = cache.get(k);
      if (hit && now() - hit.at < ttlMs) return hit.card;
      if (hit) cache.delete(k);
      let p = pending.get(k);
      if (!p) {
        p = read(t, headers)
          .then(({ card }) => {
            cache.set(k, { at: now(), card });
            while (cache.size > max) cache.delete(cache.keys().next().value);
            return card;
          })
          .catch(() => null)
          .finally(() => pending.delete(k));
        pending.set(k, p);
      }
      let timer;
      const late = new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs, null);
        timer.unref?.();
      });
      return Promise.race([p, late]).finally(() => clearTimeout(timer));
    },
    get size() {
      return cache.size;
    },
  };
}

/** The web server. Every option defaults to this process's environment (see the top of this file). */
export function createWebServer({
  dist = DIST,
  api = API,
  ai = AI,
  upstream = UPSTREAM,
  redirect = REDIRECT,
  linkPreviews = LINK_PREVIEWS,
  previews = linkPreviews ? createPreviews({ base: upstream ?? api }) : null,
} = {}) {
  const indexFile = path.join(dist, 'index.html');
  async function sendIndex(req, res, pathname) {
    const target = previews ? previewTarget(pathname) : null;
    if (target) {
      const card = await previews.card(target, { 'x-forwarded-for': clientIp(req), 'x-forwarded-proto': 'https' });
      if (card) {
        let html = null;
        try {
          html = applyCard(await readFile(indexFile, 'utf8'), card);
        } catch {
          /* the plain file below */
        }
        if (html !== null) {
          res.writeHead(200, {
            'content-type': TYPES['.html'],
            'content-length': Buffer.byteLength(html),
            'cache-control': cacheControl('index.html'),
            ...SECURITY_HEADERS,
          });
          return res.end(req.method === 'HEAD' ? undefined : html);
        }
      }
    }
    return sendFile(res, indexFile, 'index.html', req.method);
  }

  const server = http.createServer((req, res) => {
    const isApi = req.url === '/v1' || req.url?.startsWith('/v1/') || req.url?.startsWith('/v1?');
    if (upstream && (isApi || req.url?.startsWith('/ai/'))) return proxy(req, res, upstream);
    if (isApi) return proxy(req, res, api);
    if (redirect && !req.url?.startsWith('/ai/')) {
      res.writeHead(308, { location: redirect + (req.url?.startsWith('/') ? req.url : '/'), ...SECURITY_HEADERS });
      return res.end();
    }
    if (ai && req.url?.startsWith('/ai/')) return proxy(req, res, ai, req.url.slice(3));
    serveStatic(req, res, dist, sendIndex).catch(() => {
      if (!res.headersSent) res.writeHead(500, SECURITY_HEADERS);
      res.end();
    });
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 90_000;
  return server;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  createWebServer().listen(PORT, HOST, () => {
    console.log(`veiled web on http://${HOST}:${PORT} (dist ${DIST}, ${UPSTREAM ? `upstream ${UPSTREAM.origin}` : `api ${API.origin}${AI ? `, ai ${AI.origin}` : ''}`}${LINK_PREVIEWS ? ', link cards' : ''})`);
  });
}
