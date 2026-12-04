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
import { stat } from 'node:fs/promises';
import path from 'node:path';

const DIST = path.resolve(process.env.WEB_DIST ?? 'web/dist');
const API = new URL(process.env.API_URL ?? 'http://127.0.0.1:8796');
// The AI create helper (services/resolver), served under /ai on the same origin when AI_URL is set.
const AI = process.env.AI_URL ? new URL(process.env.AI_URL) : null;
// UPSTREAM_URL, when set, takes /v1/* and /ai/* as they are to another Veiled web origin (http or https), in place of
// API_URL and AI_URL: an old host keeps its domain working while the services run elsewhere (deploy/railway).
const UPSTREAM = process.env.UPSTREAM_URL ? new URL(process.env.UPSTREAM_URL) : null;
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
  '.txt': 'text/plain; charset=utf-8',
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

// Behind Cloudflare the visitor is CF-Connecting-IP. On a host whose own edge proxy sits in front (Railway), set
// TRUST_X_REAL_IP=1 so a request that did not come through Cloudflare is counted by the edge's X-Real-IP rather than
// by the edge's own address.
const TRUST_X_REAL_IP = process.env.TRUST_X_REAL_IP === '1';
const first = (h) => (Array.isArray(h) ? h[0] : h) || '';

function clientIp(req) {
  return first(req.headers['cf-connecting-ip']) || (TRUST_X_REAL_IP && first(req.headers['x-real-ip'])) || req.socket.remoteAddress || '';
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
