// The SOL/USD price the fee policy prices lamports at (RELAYER_SOL_USD, fees.ts). A number is used as is (0 = charge
// only the floors). `pyth` reads Pyth's SOL/USD: the Hermes stream's price when it runs (PYTH_API_KEY) and carries the
// SOL feed (it streams the enabled turbo feeds), else the on-chain PriceUpdateV2 account, the sponsored push feed the
// turbo rounds read (the same address on devnet and mainnet; devnet updates it about every 30 s).
//
// A read is kept `cacheSec` (60 s). A price older than `maxAgeSec`, or a source that does not answer, falls back to
// the last good price, then to RELAYER_SOL_USD_FALLBACK: never to 0, which would charge the floors and leave the
// relayer paying the nullifier rent.
//
// The fee is bound in the proof, so a client proves with the fee quoted a minute earlier. A relay is checked against
// the lowest price quoted within `graceSec` (600 s, the quote's `valid_until_suggested`): a refresh between quote and
// relay does not turn a fair proof into `fee_too_low`, and the 20 % margin absorbs a 10-minute move.
import { PublicKey, type Connection } from '@solana/web3.js';
import type { LivePrices } from '../venue/hermes.js';
import { PYTH_RECEIVER } from '../venue/program.js';
import { parsePriceUpdate } from '../venue/pyth.js';

/** Pyth's SOL/USD push feed account (shard 0), read by the turbo rounds too. */
export const PYTH_SOL_USD_ACCOUNT = '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE';
export const PYTH_SOL_USD_FEED_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';

/** Where a price came from: a fixed RELAYER_SOL_USD, Hermes, the on-chain account, the last good read, or the fallback. */
export type SolUsdSource = 'fixed' | 'hermes' | 'pyth' | 'last' | 'fallback';

export interface SolUsdReading {
  usd: number;
  source: SolUsdSource;
  /** The Pyth publish time of the price (unix seconds); null for a fixed price or the fallback. */
  publishTime: number | null;
}

export interface SolUsdPrice {
  /** The price a quote uses now. */
  current(): Promise<SolUsdReading>;
  /** The price a relay's fee is checked at: the lowest one quoted within the grace window, or the current one. */
  relayFloor(): Promise<number>;
}

export class FixedSolUsd implements SolUsdPrice {
  constructor(private readonly usd: number) {}

  async current(): Promise<SolUsdReading> {
    return { usd: this.usd, source: 'fixed', publishTime: null };
  }

  async relayFloor(): Promise<number> {
    return this.usd;
  }
}

interface Log {
  warn(o: object, msg: string): void;
  info(o: object, msg: string): void;
}

export interface PythSolUsdOptions {
  rpc: Pick<Connection, 'getAccountInfo'>;
  /** The PriceUpdateV2 account (default PYTH_SOL_USD_ACCOUNT). */
  account?: string;
  /** Hermes's stream (wiring's HermesStream), used first when it holds a fresh SOL price. */
  live?: LivePrices;
  /** Used when no Pyth price was ever read (RELAYER_SOL_USD_FALLBACK, > 0). */
  fallbackUsd: number;
  /** How long a fresh read is kept (default 60 s). */
  cacheSec?: number;
  /** A Pyth price published longer ago than this is stale (default 300 s). */
  maxAgeSec?: number;
  /** How far back a relay may be priced (default 600 s). */
  graceSec?: number;
  /** The on-chain read gives up after this long (default 5 s). */
  timeoutMs?: number;
  /** Clock in milliseconds (tests). */
  now?: () => number;
  log?: Log;
}

/** A Pyth price as a number: `price × 10^expo`, or null when it is not a positive finite price. */
export function pythUsd(price: bigint, expo: number): number | null {
  const usd = Number(price) * 10 ** expo;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

export class PythSolUsd implements SolUsdPrice {
  private readonly account: PublicKey;
  private cached: { at: number; reading: SolUsdReading } | null = null;
  private last: { usd: number; publishTime: number } | null = null;
  /** Prices quoted within the grace window (ms, usd), oldest first. */
  private served: { at: number; usd: number }[] = [];
  private inflight: Promise<SolUsdReading> | null = null;
  private degraded = false;

  constructor(private readonly o: PythSolUsdOptions) {
    if (!(o.fallbackUsd > 0)) throw new Error('the SOL/USD fallback must be above 0');
    this.account = new PublicKey(o.account ?? PYTH_SOL_USD_ACCOUNT);
  }

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  async current(): Promise<SolUsdReading> {
    const c = this.cached;
    // A fallback is retried sooner than a fresh price is refreshed.
    const ttl = (c && (c.reading.source === 'last' || c.reading.source === 'fallback') ? Math.min(this.o.cacheSec ?? 60, 10) : (this.o.cacheSec ?? 60)) * 1000;
    if (c && this.now() - c.at < ttl) return c.reading;
    this.inflight ??= this.refresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async relayFloor(): Promise<number> {
    const cur = (await this.current()).usd;
    const since = this.now() - (this.o.graceSec ?? 600) * 1000;
    return this.served.reduce((min, s) => (s.at >= since && s.usd < min ? s.usd : min), cur);
  }

  private async refresh(): Promise<SolUsdReading> {
    const at = this.now();
    const nowSec = Math.floor(at / 1000);
    let reading: SolUsdReading | null = null;
    let why = 'stale';
    try {
      reading = this.fromHermes(nowSec) ?? (await this.fromChain(nowSec));
    } catch (e) {
      why = (e as Error).message;
    }
    if (reading) {
      this.last = { usd: reading.usd, publishTime: reading.publishTime! };
      if (this.degraded) this.o.log?.info({ sol_usd: reading.usd, source: reading.source }, 'relayer SOL/USD price is back');
      this.degraded = false;
    } else {
      reading = this.last
        ? { usd: this.last.usd, source: 'last', publishTime: this.last.publishTime }
        : { usd: this.o.fallbackUsd, source: 'fallback', publishTime: null };
      if (!this.degraded) this.o.log?.warn({ reason: why, sol_usd: reading.usd, source: reading.source }, 'relayer SOL/USD price unavailable: pricing fees at the last good price or the fallback');
      this.degraded = true;
    }
    this.cached = { at, reading };
    const since = at - (this.o.graceSec ?? 600) * 1000;
    this.served = this.served.filter((s) => s.at >= since);
    this.served.push({ at, usd: reading.usd });
    return reading;
  }

  private fromHermes(nowSec: number): SolUsdReading | null {
    const p = this.o.live?.latest(PYTH_SOL_USD_FEED_ID, nowSec);
    if (!p || nowSec - p.publishTime > (this.o.maxAgeSec ?? 300)) return null;
    const usd = pythUsd(p.price, p.expo);
    return usd === null ? null : { usd, source: 'hermes', publishTime: p.publishTime };
  }

  private async fromChain(nowSec: number): Promise<SolUsdReading | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the Pyth account read timed out')), this.o.timeoutMs ?? 5_000);
    });
    let info: Awaited<ReturnType<PythSolUsdOptions['rpc']['getAccountInfo']>>;
    try {
      info = await Promise.race([this.o.rpc.getAccountInfo(this.account, 'confirmed'), timeout]);
    } finally {
      clearTimeout(timer);
    }
    if (!info) throw new Error('the Pyth SOL/USD account does not exist on this cluster');
    if (info.owner.toBase58() !== PYTH_RECEIVER) throw new Error('the SOL/USD account is not owned by the Pyth receiver');
    const p = parsePriceUpdate(Uint8Array.from(info.data));
    // A misconfigured account must not price fees at another asset.
    if (p.feedId !== PYTH_SOL_USD_FEED_ID) throw new Error(`the account holds feed ${p.feedId}, not SOL/USD`);
    if (nowSec - p.publishTime > (this.o.maxAgeSec ?? 300)) return null;
    const usd = pythUsd(p.price, p.expo);
    return usd === null ? null : { usd, source: 'pyth', publishTime: p.publishTime };
  }
}
