// The one transport for Solana JSON-RPC reads (and the pm-AMM account reader built on it).
//
// NEAR-origin: src/lib/near/rpc.ts (view/cachedView with a short shared cache) and web/src/data/rpc/pmamm.ts (the
// pm-AMM Market account decoder). On Solana a "view" is an RPC call or an API read; the cache and the error types
// keep the names the pages import.

export class RpcError extends Error {
  constructor(message: string, readonly terminal = false) {
    super(message);
    this.name = 'RpcError';
  }
}

/** A call the chain or API executed but rejected (the Solana counterpart of a NEAR view error). */
export class ViewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ViewError';
  }
}

type Entry = { at: number; value: Promise<unknown> };
const cache = new Map<string, Entry>();

/** `read` with a TTL (default 3 s): concurrent and recent identical calls share one request. */
export function cachedView<T>(key: string, ttlMs: number, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = read();
  cache.set(key, { at: now, value });
  value.catch(() => cache.delete(key));
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
}

/** Forget cached reads (after a write, so the next read is fresh). */
export function invalidateViews(prefix?: string): void {
  if (!prefix) return cache.clear();
  for (const k of [...cache.keys()]) if (k.includes(prefix)) cache.delete(k);
}

// ------------------------------------------------------------------ the pm-AMM account reader

import { i80f48ToNumber } from '@pm-amm/sdk/math';
import { PMAMM_DAO, PMAMM_PROGRAM, SPL_TOKEN } from './config';
import { encodeBase58 } from './base58';
import { fromBase64 } from './hex';
import { DataError } from './errors';
import type { HolderLabel, Market, PoolState, RadarHolder } from './types';
import { poolNow, poolValue } from './pmamm-math';

/** Anchor discriminator of the `Market` account. */
export const MARKET_DISCRIMINATOR = Uint8Array.from([219, 190, 213, 55, 0, 227, 198, 154]);

/** Byte offsets in the Market account (8-byte discriminator first). */
export const MARKET_LAYOUT = {
  authority: 8,
  marketId: 40,
  collateralMint: 48,
  yesMint: 80,
  noMint: 112,
  vault: 144,
  startTs: 176,
  endTs: 184,
  lZero: 192,
  reserveYes: 208,
  reserveNo: 224,
  lastAccrualTs: 240,
  resolved: 312,
  winningSide: 313,
  name: 315,
  nameLength: 64,
  minSize: 413,
} as const;

export interface RpcOptions {
  url: string;
  fetchImpl?: typeof fetch;
  /** Retries on HTTP 429 / RPC 429 with exponential backoff. */
  retries?: number;
}

let rpcId = 0;

/** A JSON-RPC call to the Solana node, retried on rate limits. */
export async function rpc<T>(opts: RpcOptions, method: string, params: unknown[]): Promise<T> {
  const f = opts.fetchImpl ?? fetch;
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f(opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      });
    } catch (e) {
      throw new DataError('network', 'Could not reach the Solana RPC.', String(e));
    }
    const limited = res.status === 429;
    let body: { result?: T; error?: { code: number; message: string } } | undefined;
    if (!limited) {
      try {
        body = (await res.json()) as typeof body;
      } catch {
        throw new DataError('network', `The Solana RPC answered ${res.status} without JSON.`);
      }
    }
    if (limited || body?.error?.code === 429) {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * 2 ** attempt + Math.random() * 300));
        continue;
      }
      throw new DataError('rate-limited', 'The public Solana RPC is rate-limiting this browser.', method);
    }
    if (body?.error) throw new DataError('network', `RPC error: ${body.error.message}`, method);
    return body?.result as T;
  }
}

function readU64(v: DataView, o: number): bigint {
  return v.getBigUint64(o, true);
}
function readI64(v: DataView, o: number): number {
  return Number(v.getBigInt64(o, true));
}
function readU128(v: DataView, o: number): bigint {
  return v.getBigUint64(o, true) | (v.getBigUint64(o + 8, true) << 64n);
}
function pubkeyAt(bytes: Uint8Array, o: number): string {
  return encodeBase58(bytes.subarray(o, o + 32));
}

export interface DecodedMarket {
  authority: string;
  marketId: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  startTs: number;
  endTs: number;
  pool: PoolState;
  resolved: boolean;
  winningSide: 0 | 1 | 2;
  name: string;
}

export function decodeMarket(bytes: Uint8Array): DecodedMarket {
  const L = MARKET_LAYOUT;
  if (bytes.length < L.minSize) throw new Error(`Market account too short: ${bytes.length}`);
  for (let i = 0; i < 8; i++) if (bytes[i] !== MARKET_DISCRIMINATOR[i]) throw new Error('Not a pm-AMM Market account');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameBytes = bytes.subarray(L.name, L.name + L.nameLength);
  const end = nameBytes.indexOf(0);
  const name = new TextDecoder().decode(end === -1 ? nameBytes : nameBytes.subarray(0, end)).trim();
  const ws = bytes[L.winningSide] ?? 0;
  return {
    authority: pubkeyAt(bytes, L.authority),
    marketId: readU64(v, L.marketId).toString(),
    collateralMint: pubkeyAt(bytes, L.collateralMint),
    yesMint: pubkeyAt(bytes, L.yesMint),
    noMint: pubkeyAt(bytes, L.noMint),
    vault: pubkeyAt(bytes, L.vault),
    startTs: readI64(v, L.startTs),
    endTs: readI64(v, L.endTs),
    pool: {
      lZero: i80f48ToNumber(readU128(v, L.lZero)),
      reserveYes: i80f48ToNumber(readU128(v, L.reserveYes)),
      reserveNo: i80f48ToNumber(readU128(v, L.reserveNo)),
      lastAccrualTs: readI64(v, L.lastAccrualTs),
    },
    resolved: bytes[L.resolved] === 1,
    winningSide: ws === 1 ? 1 : ws === 2 ? 2 : 0,
    name,
  };
}

/** Is this a name worth showing? Filters machine-generated test markets with no readable text. */
export function isReadableName(name: string): boolean {
  if (name.length < 6) return false;
  const letters = name.replace(/[^A-Za-z]/g, '').length;
  return letters / name.length > 0.4 && /\s/.test(name);
}

export interface ToMarketContext {
  address: string;
  nowSec: number;
  curatedAuthorities: string[];
  veiledAuthority?: string;
  registered?: (address: string) => boolean;
}

export function toMarket(d: DecodedMarket, ctx: ToMarketContext): Market {
  const winner = d.winningSide;
  let price = 0.5;
  let liquidity = 0;
  if (winner === 1) price = 1;
  else if (winner === 2) price = 0;
  else {
    const s = poolNow(d.pool, d.endTs, ctx.nowSec);
    price = s.price;
    liquidity = Math.round(poolValue(s));
  }
  const curated = ctx.curatedAuthorities.includes(d.authority) || (!!ctx.veiledAuthority && d.authority === ctx.veiledAuthority);
  return {
    address: ctx.address,
    marketId: d.marketId,
    name: d.name,
    authority: d.authority,
    yesMint: d.yesMint,
    noMint: d.noMint,
    startTs: d.startTs,
    endTs: d.endTs,
    price,
    liquidity,
    resolved: d.resolved,
    winningSide: winner,
    curated,
    registered: ctx.registered?.(ctx.address) ?? false,
    pool: d.pool,
  };
}

type ProgramAccount = { pubkey: string; account: { data: [string, string] } };

/** Every unresolved pm-AMM market with the cluster's collateral, in one call. */
export async function fetchMarketAccounts(opts: RpcOptions, collateralMint: string): Promise<{ address: string; decoded: DecodedMarket }[]> {
  const accounts = await rpc<ProgramAccount[]>(opts, 'getProgramAccounts', [
    PMAMM_PROGRAM,
    {
      encoding: 'base64',
      filters: [
        { memcmp: { offset: 0, bytes: encodeBase58(MARKET_DISCRIMINATOR) } },
        { memcmp: { offset: MARKET_LAYOUT.resolved, bytes: '1' } }, // base58 "1" = one 0x00 byte: unresolved
        { memcmp: { offset: MARKET_LAYOUT.collateralMint, bytes: collateralMint } },
      ],
    },
  ]);
  const out: { address: string; decoded: DecodedMarket }[] = [];
  for (const a of accounts ?? []) {
    try {
      out.push({ address: a.pubkey, decoded: decodeMarket(fromBase64(a.account.data[0])) });
    } catch {
      // Skip accounts that do not decode (layout drift); they are not shown rather than shown wrong.
    }
  }
  return out;
}

export async function fetchMarketAccount(opts: RpcOptions, address: string): Promise<DecodedMarket | null> {
  const r = await rpc<{ value: { data: [string, string] } | null }>(opts, 'getAccountInfo', [address, { encoding: 'base64' }]);
  if (!r?.value) return null;
  return decodeMarket(fromBase64(r.value.data[0]));
}

type ParsedTokenAccount = {
  pubkey: string;
  account: { data: { parsed: { info: { owner: string; mint: string; tokenAmount: { amount: string } } } } };
};

/** Every token account of `mint` with a non-zero balance, by owner. */
export async function fetchMintHolders(opts: RpcOptions, mint: string): Promise<Map<string, number>> {
  const accounts = await rpc<ParsedTokenAccount[]>(opts, 'getProgramAccounts', [
    SPL_TOKEN,
    { encoding: 'jsonParsed', filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }] },
  ]);
  const byOwner = new Map<string, number>();
  for (const a of accounts ?? []) {
    const info = a.account.data.parsed.info;
    const amt = Number(info.tokenAmount.amount);
    if (amt > 0) byOwner.set(info.owner, (byOwner.get(info.owner) ?? 0) + amt);
  }
  return byOwner;
}

export interface HolderContext {
  marketAddress: string;
  authority: string;
  vault: string;
  veiledAuthority?: string;
}

export function labelFor(owner: string, ctx: HolderContext): HolderLabel | undefined {
  if (ctx.veiledAuthority && owner === ctx.veiledAuthority) return 'veiled-pool';
  if (owner === ctx.marketAddress || owner === ctx.vault) return 'amm';
  if (owner === PMAMM_DAO) return 'dao';
  if (owner === ctx.authority) return 'creator';
  return undefined;
}

/** Merge YES and NO holder maps into one list, sorted by total size. */
export function mergeHolders(yes: Map<string, number>, no: Map<string, number>, ctx: HolderContext): RadarHolder[] {
  const owners = new Set([...yes.keys(), ...no.keys()]);
  const rows: RadarHolder[] = [];
  for (const owner of owners) {
    const label = labelFor(owner, ctx);
    rows.push({ owner, yes: yes.get(owner) ?? 0, no: no.get(owner) ?? 0, ...(label ? { label } : {}) });
  }
  return rows.sort((a, b) => b.yes + b.no - (a.yes + a.no));
}

/** Outcome-token balances of a wallet: mint -> amount. */
export async function fetchWalletTokenBalances(opts: RpcOptions, wallet: string): Promise<Map<string, number>> {
  const r = await rpc<{ value: ParsedTokenAccount[] }>(opts, 'getTokenAccountsByOwner', [
    wallet,
    { programId: SPL_TOKEN },
    { encoding: 'jsonParsed' },
  ]);
  const out = new Map<string, number>();
  for (const a of r?.value ?? []) {
    const info = a.account.data.parsed.info;
    const amt = Number(info.tokenAmount.amount);
    if (amt > 0) out.set(info.mint, (out.get(info.mint) ?? 0) + amt);
  }
  return out;
}
