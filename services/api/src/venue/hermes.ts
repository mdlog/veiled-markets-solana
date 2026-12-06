// The live Pyth price of each Pyth turbo feed, from Pyth Hermes's price stream, for display only.
//
// Rounds open and settle on the feed's on-chain Pyth account (the sponsored push feed), which the network updates
// about every 30 s for SOL and every 60 s for BTC on devnet: a chart drawn from it barely moves. Hermes publishes the
// same feed about once a second. It answers only with an API key (Authorization: Bearer) since its 2026 Core upgrade,
// so this runs when PYTH_API_KEY is set; without it GET /v1/venue/turbo/feeds has no `live` price and the app shows the
// on-chain one, as before.
//
// Chainlink feeds (feed_id = the price account's own bytes) are never streamed: their id means nothing to Hermes, and
// their on-chain account already updates about every 3 s. `pythFeedIds` is the only list this stream is given.
import { isChainlinkFeed } from './chainlink.js';

export interface LivePrice {
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: number;
}

/** What GET /v1/venue/turbo/feeds reads: the latest live price of a feed, or null. */
export interface LivePrices {
  latest(feedId: string, nowSec: number): LivePrice | null;
}

interface Log {
  warn(o: object, msg: string): void;
  info(o: object, msg: string): void;
}

export interface HermesStreamOptions {
  /** Hermes base URL, e.g. https://hermes.pyth.network. */
  url: string;
  apiKey: string;
  /** The feed ids to stream (64 hex, with or without 0x), read again at each connection. */
  feedIds: () => Promise<string[]>;
  /** A price older than this is not served (default 15 s): a stalled stream falls back to the on-chain price. */
  maxAgeSec?: number;
  /** Waits before each reconnection, the last one repeating (default 1, 2, 5, 10, 30 s). */
  retryMs?: number[];
  /** A connection is renewed after this long (default 30 min), so a feed added meanwhile is picked up. */
  renewMs?: number;
  log?: Log;
  fetchImpl?: typeof fetch;
}

const normId = (id: string) => id.trim().toLowerCase().replace(/^0x/, '');

/**
 * The ids Hermes may stream: the enabled Pyth turbo feeds' (a Chainlink feed, whose feed_id is its price account's
 * bytes, is left out), plus `extra` Pyth ids (the relayer's SOL/USD), without duplicates.
 */
export function pythFeedIds(feeds: ReadonlyArray<{ feedId: string; priceAccount: string; enabled: boolean }>, extra: readonly string[] = []): string[] {
  const ids = feeds.filter((f) => f.enabled && !isChainlinkFeed(normId(f.feedId), f.priceAccount)).map((f) => normId(f.feedId));
  return [...new Set([...ids, ...extra.map(normId)])];
}

/** The prices in one Hermes stream event's `data` (its `parsed` list); anything else is skipped. */
export function parseHermesEvent(data: string): Array<{ id: string } & LivePrice> {
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return [];
  }
  const parsed = (body as { parsed?: unknown }).parsed;
  if (!Array.isArray(parsed)) return [];
  const out: Array<{ id: string } & LivePrice> = [];
  for (const u of parsed) {
    const id = (u as { id?: unknown }).id;
    const p = (u as { price?: Record<string, unknown> }).price;
    if (typeof id !== 'string' || !p) continue;
    try {
      const expo = Number(p.expo);
      const publishTime = Number(p.publish_time);
      if (!Number.isInteger(expo) || !Number.isInteger(publishTime)) continue;
      out.push({ id: normId(id), price: BigInt(p.price as string), conf: BigInt(p.conf as string), expo, publishTime });
    } catch {
      /* not a number: skip */
    }
  }
  return out;
}

export class HermesStream implements LivePrices {
  private readonly prices = new Map<string, LivePrice>();
  private readonly fetchImpl: typeof fetch;
  private abort?: AbortController;
  private stopped = false;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(private readonly o: HermesStreamOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  latest(feedId: string, nowSec: number): LivePrice | null {
    const p = this.prices.get(normId(feedId));
    if (!p) return null;
    return nowSec - p.publishTime > (this.o.maxAgeSec ?? 15) ? null : p;
  }

  start(): void {
    if (this.loop) return;
    this.stopped = false;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    this.wake?.();
    await this.loop;
    this.loop = undefined;
  }

  private async run(): Promise<void> {
    const retry = this.o.retryMs?.length ? this.o.retryMs : [1_000, 2_000, 5_000, 10_000, 30_000];
    let failures = 0;
    while (!this.stopped) {
      let received = false;
      try {
        const ids = [...new Set((await this.o.feedIds()).map(normId))].filter((x) => /^[0-9a-f]{64}$/.test(x));
        if (ids.length) {
          received = await this.stream(ids);
        }
      } catch (e) {
        if (this.stopped) break;
        // The message only: the key is in a header, never in the URL or the error.
        this.o.log?.warn({ err: (e as Error).message }, 'pyth hermes stream failed');
      }
      if (this.stopped) break;
      failures = received ? 0 : failures + 1;
      await this.sleep(received ? retry[0]! : retry[Math.min(failures - 1, retry.length - 1)]!);
    }
  }

  /** One connection, until it ends, fails or is renewed. True when it delivered at least one price. */
  private async stream(ids: string[]): Promise<boolean> {
    const base = this.o.url.replace(/\/+$/, '');
    const qs = `${ids.map((id) => `ids[]=${id}`).join('&')}&parsed=true&encoding=base64&ignore_invalid_price_ids=true`;
    const abort = new AbortController();
    this.abort = abort;
    const renew = setTimeout(() => abort.abort(), this.o.renewMs ?? 30 * 60_000);
    let received = false;
    try {
      const res = await this.fetchImpl(`${base}/v2/updates/price/stream?${qs}`, {
        headers: { authorization: `Bearer ${this.o.apiKey}`, accept: 'text/event-stream' },
        signal: abort.signal,
      });
      if (!res.ok || !res.body) throw new Error(`hermes answered ${res.status}`);
      this.o.log?.info({ feeds: ids.length }, 'pyth hermes stream connected');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let cut: number;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const ev = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const data = ev
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          for (const p of data ? parseHermesEvent(data) : []) {
            const prev = this.prices.get(p.id);
            if (!prev || p.publishTime >= prev.publishTime) {
              this.prices.set(p.id, { price: p.price, conf: p.conf, expo: p.expo, publishTime: p.publishTime });
            }
            received = true;
          }
        }
      }
      return received;
    } catch (e) {
      // A renewal or stop() aborts the read: not a failure.
      if (abort.signal.aborted) return received;
      throw e;
    } finally {
      clearTimeout(renew);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }
}
