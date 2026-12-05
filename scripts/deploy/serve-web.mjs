#!/usr/bin/env node
// Serves the built web app (web/dist) and proxies /v1/* to the services API, on one origin.
// Zero dependencies (Node ≥ 20). Meant to sit behind a Cloudflare Tunnel on 127.0.0.1.
//
//   WEB_DIST=web/dist API_URL=http://127.0.0.1:8796 HOST=127.0.0.1 PORT=8797 node scripts/deploy/serve-web.mjs
//
// Client IP: the tunnel connects from localhost, so the visitor's address arrives in CF-Connecting-IP. It is passed
// to the API as X-Forwarded-For (the API trusts 127.0.0.1 via TRUSTED_PROXIES) for per-IP rate limits.
import http from 'node:http';
import https from 'node:https';
import { createReadStream } from 'node:fs';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { stat } from 'node:fs/promises';
import path from 'node:path';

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
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY) {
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

async function serveStatic(req, res) {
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
  const file = path.join(DIST, rel);
  if (file !== DIST && !file.startsWith(DIST + path.sep)) {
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
  return sendFile(res, path.join(DIST, 'index.html'), 'index.html', req.method);
}

const server = http.createServer((req, res) => {
  const isApi = req.url === '/v1' || req.url?.startsWith('/v1/') || req.url?.startsWith('/v1?');
  if (UPSTREAM && (isApi || req.url?.startsWith('/ai/'))) return proxy(req, res, UPSTREAM);
  if (isApi) return proxy(req, res);
  if (REDIRECT && !req.url?.startsWith('/ai/')) {
    res.writeHead(308, { location: REDIRECT + (req.url?.startsWith('/') ? req.url : '/'), ...SECURITY_HEADERS });
    return res.end();
  }
  if (AI && req.url?.startsWith('/ai/')) return proxy(req, res, AI, req.url.slice(3));
  serveStatic(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500, SECURITY_HEADERS);
    res.end();
  });
});
server.headersTimeout = 20_000;
server.requestTimeout = 90_000;
server.listen(PORT, HOST, () => {
  console.log(`veiled web on http://${HOST}:${PORT} (dist ${DIST}, ${UPSTREAM ? `upstream ${UPSTREAM.origin}` : `api ${API.origin}${AI ? `, ai ${AI.origin}` : ''}`})`);
});
