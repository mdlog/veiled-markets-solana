// The standalone resolver service: a plain node:http server built on the copied market-ai-http.ts routes.
// Endpoints: GET /check-source?url=…, POST /draft, POST /review (same shapes as on NEAR), POST /forecast, plus GET /health.
// Without MARKET_AI_API_KEY, /draft and /review answer 503, as on NEAR.
// POST /internal/judge and /internal/vote-decision (evidence-ai.ts) serve the keeper's AI judge and voter, and
// POST /internal/standards (standards-ai.ts) the API's market standards check; they need the x-internal-token header
// (AI_INTERNAL_TOKEN_FILE), share one limiter, and answer 503 without a token or without a key.
import { readFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { anthropicModel } from './anthropic-model.js';
import { evidenceRoutes, openingForecast, type ReadSource } from './evidence-ai.js';
import { draftMarket, reviewMarket, type ModelCall } from './market-ai.js';
import { marketAiRoutes, type RouteDeps } from './market-ai-http.js';
import { RateLimiter } from './rate-limit.js';
import { checkSource } from './source-check.js';
import { readSource } from './source-reader.js';
import { standardsRoutes } from './standards-ai.js';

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
  /** The x-internal-token of /internal/* (from the file AI_INTERNAL_TOKEN_FILE names); absent = they answer 503. */
  internalToken?: string;
  /** /internal/* requests per hour, and per UTC day, across all callers (each judge request is 1–2 model calls). */
  internalPerHour: number;
  internalDailyCap: number;
}

export const DEFAULT_PORT = 18791;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const DEFAULT_CHECK_PER_MIN = 30;const DEFAULT_AI_PER_HOUR = 10;
const DEFAULT_AI_DAILY_CAP = 150;
const DEFAULT_INTERNAL_PER_HOUR = 60;
const DEFAULT_INTERNAL_DAILY_CAP = 400;

/** A token from a file: trimmed, at least 16 characters, no whitespace. Errors name the variable, never the token. */
function readTokenFile(path: string | undefined, name: string): string | undefined {
  if (!path?.trim()) return undefined;
  let raw: string;
  try {
    raw = readFileSync(path.trim(), 'utf8');
  } catch {
    throw new Error(`${name}: the file cannot be read`);
  }
  const token = raw.trim();
  if (token.length < 16 || /\s/.test(token)) throw new Error(`${name}: the file must hold one token of at least 16 characters`);
  return token;
}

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
    internalToken: readTokenFile(env.AI_INTERNAL_TOKEN_FILE, 'AI_INTERNAL_TOKEN_FILE'),
    internalPerHour: num(env.AI_INTERNAL_PER_HOUR, DEFAULT_INTERNAL_PER_HOUR),
    internalDailyCap: num(env.AI_INTERNAL_DAILY_CAP, DEFAULT_INTERNAL_DAILY_CAP),
  };
}

/** Test seams beyond the public routes': the evidence model and source reader (no network in tests). */
export interface HandlerOverrides extends Partial<RouteDeps> {
  evidenceModel?: ModelCall;
  readSource?: ReadSource;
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
    forecast: model ? (input) => openingForecast(input, { model, modelName: cfg.model, read: (url) => readSource(url), now: () => new Date() }) : undefined,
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
export function createHandler(cfg: ResolverConfig, over: HandlerOverrides = {}): (req: IncomingMessage, res: ServerResponse) => void {
  const { evidenceModel, readSource: readOver, ...routeOver } = over;
  const routes = marketAiRoutes({ ...buildDeps(cfg), ...routeOver });
  const ai = cfg.apiKey !== undefined;
  const model = evidenceModel ?? (cfg.apiKey ? anthropicModel({ apiKey: cfg.apiKey, model: cfg.model, baseURL: cfg.baseURL }) : undefined);
  const internalLimiter = new RateLimiter({ perClient: cfg.internalPerHour, clientWindowMs: 3_600_000, globalPerUtcDay: cfg.internalDailyCap });
  const evidence = evidenceRoutes({
    token: cfg.internalToken,
    ai: model && ai ? { model, read: readOver ?? ((url) => readSource(url)), modelName: cfg.model } : undefined,
    limiter: internalLimiter,
  });
  const standards = standardsRoutes({
    token: cfg.internalToken,
    ai: model && ai ? { model, modelName: cfg.model } : undefined,
    limiter: internalLimiter,
  });
  const internal = async (req: IncomingMessage, res: ServerResponse) => (await evidence(req, res)) || standards(req, res);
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
    if (url.pathname.startsWith('/internal/')) {
      void internal(req, res).then((handled) => {
        if (!handled && !res.headersSent) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found.' }));
        }
      }).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal error.' }));
        }
      });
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
    console.log(`veiled resolver on http://${cfg.host}:${cfg.port} (ai ${cfg.apiKey ? `on (${cfg.model})` : 'off'}, internal routes ${cfg.internalToken ? 'on' : 'off'})`);
  });
}
