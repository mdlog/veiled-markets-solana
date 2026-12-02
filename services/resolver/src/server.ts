// The standalone resolver service: a plain node:http server built on the copied market-ai-http.ts routes.
// Endpoints: GET /check-source?url=…, POST /draft, POST /review (same shapes as on NEAR), plus GET /health.
// Without MARKET_AI_API_KEY, /draft and /review answer 503, as on NEAR.
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { anthropicModel } from './anthropic-model.js';
import { draftMarket, reviewMarket } from './market-ai.js';
import { marketAiRoutes, type RouteDeps } from './market-ai-http.js';
import { RateLimiter } from './rate-limit.js';
import { checkSource } from './source-check.js';
import { readSource } from './source-reader.js';

export interface ResolverConfig {
  host: string;
  port: number;
  origins: string[];
  /** AI calls allowed per client per hour (NEAR value). */
  aiPerHour: number;
  /** AI calls allowed across all clients per UTC day (NEAR value). */
  aiDailyCap: number;
  apiKey: string | undefined;
  model: string;
  baseURL: string | undefined;
}

export const DEFAULT_PORT = 18791;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_CHECK_PER_MIN = 30;const DEFAULT_AI_PER_HOUR = 10;
const DEFAULT_AI_DAILY_CAP = 150;

function num(env: string | undefined, fallback: number): number {
  if (env === undefined || env.trim() === '') return fallback;
  const n = Number(env);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Reads the service config from the environment (defaults match the NEAR service). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ResolverConfig {
  const apiKey = env.MARKET_AI_API_KEY?.trim() || undefined;
  return {
    host: env.HOST?.trim() || DEFAULT_HOST,
    port: num(env.PORT, DEFAULT_PORT),
    origins: (env.MARKET_AI_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean),
    aiPerHour: num(env.MARKET_AI_CLIENT_PER_HOUR, DEFAULT_AI_PER_HOUR),
    aiDailyCap: num(env.MARKET_AI_DAILY_CAP, DEFAULT_AI_DAILY_CAP),
    apiKey,
    model: env.MARKET_AI_MODEL?.trim() || DEFAULT_MODEL,
    baseURL: env.MARKET_AI_BASE_URL?.trim() || undefined,
  };
}

/** Route dependencies with no overrides: the real source reader and, when a key is set, the real model call. */
export function buildDeps(cfg: ResolverConfig): RouteDeps {
  const check = (url: string) => checkSource(url);
  const model = cfg.apiKey
    ? anthropicModel({ apiKey: cfg.apiKey, model: cfg.model, baseURL: cfg.baseURL })
    : undefined;
  return {
    checkSource: check,
    draft: model ? (input) => draftMarket(input, { model, check, now: () => new Date() }) : undefined,
    review: model
      ? (input) => reviewMarket(input, { model, read: async (url) => (await readSource(url)).sourceText, now: () => new Date() })
      : undefined,
    origins: cfg.origins,
    checkLimiter: new RateLimiter({ perClient: DEFAULT_CHECK_PER_MIN, clientWindowMs: 60_000 }),
    aiLimiter: new RateLimiter({ perClient: cfg.aiPerHour, clientWindowMs: 3_600_000, globalPerUtcDay: cfg.aiDailyCap }),
  };
}

function corsHeaders(origin: string | undefined, origins: string[]): Record<string, string> {
  return origin && origins.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
}

/**
 * The request listener. `over` replaces pieces of the route dependencies (tests stub the source check so no
 * network is touched).
 */
export function createHandler(cfg: ResolverConfig, over: Partial<RouteDeps> = {}): (req: IncomingMessage, res: ServerResponse) => void {
  const routes = marketAiRoutes({ ...buildDeps(cfg), ...over });
  const ai = cfg.apiKey !== undefined;
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/health') {
      const cors = corsHeaders(req.headers.origin, cfg.origins);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-max-age': '600' });
        res.end();
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json', ...cors });
        res.end(JSON.stringify({ error: 'Use GET.' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors });
      // `drafting` keeps the app's market-ai-client.ts draftingAvailable() working unchanged: it reads `drafting`
      // and treats anything but 'off' as set up.
      res.end(JSON.stringify({ ok: true, ai, drafting: ai ? cfg.model : 'off' }));
      return;
    }
    void routes(req, res).then((handled) => {
      if (!handled && !res.headersSent) {
        res.writeHead(404, { 'content-type': 'application/json', ...corsHeaders(req.headers.origin, cfg.origins) });
        res.end(JSON.stringify({ error: 'Not found.' }));
      }
    }).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal error.' }));
      }
    });
  };
}

// Listening is a side effect of running this module directly (`node dist/server.js`), not of importing it:
// the tests import createHandler and loadConfig without opening a port.
import { pathToFileURL } from 'node:url';

const launchedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (launchedDirectly) {
  const cfg = loadConfig();
  const server = http.createServer(createHandler(cfg));
  server.listen(cfg.port, cfg.host, () => {
    console.log(`veiled resolver on http://${cfg.host}:${cfg.port} (ai ${cfg.apiKey ? `on (${cfg.model})` : 'off'})`);
  });
}
