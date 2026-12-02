// Answers the Aleo explorer REST calls the older readers make (`…/latest/height` and
// `…/program/<program>/mapping/<name>/<key>`), from the Solana services API and the SDK, in the same Leo text shape.
//
// NEAR-origin: src/lib/near/aleo-rest.ts (which mapped the same calls onto NEAR contract views). The readers across
// the UI fetch those URLs and parse Leo literals out of the answer, so the shim keeps them working unchanged.
// Nothing is ever sent to an Aleo API: this app has no Aleo endpoint at all.
//
// What exists on this deployment:
//   - /latest/height: floor(unix seconds / 4), the tick the NEAR pages count in (NEAR-PORT §2.3);
//   - governance_values, protocol_treasury, program_credits: from /v1/config;
//   - markets / amm_pools / market_fees / ... : from the pm-AMM market list.
// Venue-only mappings (vote_tallies, market_dispute_state, turbo_*, parlay) answer null (absent), as the NEAR shim's
// unserved mappings did.

import { readConfig, marketSummary, type ApiMarket } from './api';
import { TOKEN } from './config';

const u8 = (v: number | string) => `${v}u8`;
const u64 = (v: number | string | bigint) => `${v}u64`;
const u128 = (v: number | string | bigint) => `${v}u128`;
const fieldOf = (id: string) => (/^\d+$/.test(id) ? `${id}field` : id);
const struct = (entries: Array<[string, string]>) => `{\n${entries.map(([k, v]) => `  ${k}: ${v}`).join(',\n')}\n}`;

/** The market a mapping key names: a pm-AMM market address, or a decimal market id. */
async function marketOf(key: string): Promise<ApiMarket | null> {
  const k = key.replace(/field$/, '');
  if (!/^\d{1,19}$/.test(k) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(k)) return null;
  return marketSummary(k).catch(() => null);
}

function marketStruct(m: ApiMarket): string {
  return struct([
    ['id', fieldOf(m.market_id)],
    ['creator', m.authority],
    ['resolver', m.authority],
    ['question_hash', fieldOf(m.market_id)],
    ['category', u8(0)],
    ['num_outcomes', u8(2)],
    ['deadline', u64(Math.floor(m.end_ts / 4))],
    ['resolution_deadline', u64(Math.floor(m.end_ts / 4))],
    ['status', u8(m.resolved ? 3 : 1)],
    ['created_at', u64(Math.floor(m.start_ts / 4))],
    ['token_type', u8(TOKEN.USDCX)],
    ['parlay_leg', String(false)],
  ]);
}

function poolStruct(m: ApiMarket): string {
  return struct([
    ['market_id', fieldOf(m.market_id)],
    ['reserve_1', u128(0)],
    ['reserve_2', u128(0)],
    ['reserve_3', u128(0)],
    ['reserve_4', u128(0)],
    ['total_liquidity', u128(m.liquidity)],
    ['total_lp_shares', u128(m.liquidity)],
    ['total_volume', u128(0)],
    ['total_trades', u64(0)],
  ]);
}

async function governanceValue(key: string): Promise<string | null> {
  const g = await readConfig().catch(() => null);
  if (!g) return null;
  switch (key) {
    case '1field': return u128(0);
    case '2field': return u128(0);
    case '3field': return u128(0);
    case '4field': return u128(0);
    case '5field': return u128(0);
    case '6field': return u128(g.depositsPaused ? 1 : 0);
    default: return null;
  }
}

async function marketMapping(name: string, key: string): Promise<string | null> {
  switch (name) {
    case 'governance_values': return governanceValue(key);
    case 'protocol_treasury': {
      // The fee pot is not a public mapping on Solana: fees go to Treasury USDC (F-01), whose balance only the chain knows.
      void key;
      return null;
    }
    case 'program_credits': return key === '0u8' ? u128(0) : null;
  }
  const m = await marketOf(key);
  if (!m) return null;
  switch (name) {
    case 'markets': return marketStruct(m);
    case 'amm_pools': return poolStruct(m);
    case 'market_fees': return struct([['market_id', fieldOf(m.market_id)], ['protocol_fees', u128(0)], ['creator_fees', u128(0)]]);
    default: return null;
  }
}

/** The Leo literal a mapping holds, or null when the key is absent. */
export async function aleoMappingValue(program: string, name: string, key: string): Promise<string | null> {
  void program;
  return marketMapping(name, key);
}

/** The tick the NEAR pages count in: unix seconds / 4. */
export async function aleoHeight(): Promise<number> {
  return Math.floor(Date.now() / 1000 / 4);
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

/** Answers one Aleo REST path in the Leo text the readers parse. */
export async function answerAleoRest(path: string): Promise<Response> {
  try {
    if (/^\/latest\/height\/?$/.test(path)) return json(await aleoHeight());
    const m = path.match(/^\/program\/([^/]+)\/mapping\/([^/]+)\/([^/?#]+)\/?$/);
    if (m) {
      const [program, name, key] = m.slice(1).map(decodeURIComponent);
      return json(await aleoMappingValue(program, name, key));
    }
    return json(null, 404);
  } catch (e) {
    return json(String((e as Error)?.message ?? e), 503);
  }
}

/** The hosts whose paths the shim answers (the Aleo explorer endpoints the old readers hard-code). */
const ALEO_HOSTS = new Set(['api.explorer.provable.com', 'api.provable.com', 'api.explorer.aleo.org', 'explorer.provable.com', 'testnet.explorer.provable.com']);

/** The API path of an Aleo REST URL (without /v1/testnet), or null for every other request. */
function aleoPath(url: URL): string | null {
  if (!ALEO_HOSTS.has(url.host)) return null;
  return url.pathname.replace(/^\/v\d+/, '').replace(/^\/(testnet|mainnet|canary)(?=\/)/, '');
}

/** Routes Aleo explorer GETs to Solana answers. Idempotent. */
export function installAleoRestShim(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __veiledAleoRest?: boolean };
  if (w.__veiledAleoRest) return;
  w.__veiledAleoRest = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method === 'GET') {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let url: URL | null = null;
      try {
        url = new URL(href, window.location.href);
      } catch {
        url = null;
      }
      const path = url && aleoPath(url);
      if (path) return answerAleoRest(path);
    }
    return original(input, init);
  };
}
