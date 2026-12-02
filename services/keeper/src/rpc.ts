// RPC manners for the public devnet endpoint (100 requests per 10 s per IP, shared with the API service and the
// web app on the same host): every HTTP request first takes a slot from a sliding-window budget, and a 429 (or a
// 502/503/504, or a network error) is retried with capped exponential backoff, honouring Retry-After, a bounded
// number of times. web3.js's own 429 retry is disabled so the two never stack.
import { Connection, type ConnectionConfig } from '@solana/web3.js';
import type { Logger } from './log.js';

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** At most `max` requests in any `windowMs` (sliding window). */
export class RequestBudget {
  private stamps: number[] = [];

  constructor(
    readonly max: number,
    readonly windowMs = 10_000,
    private readonly clock: () => number = () => Date.now(),
    private readonly sleep: Sleep = realSleep,
  ) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('budget must be a positive integer');
  }

  /** Waits until a request may go, then records it. */
  async take(): Promise<void> {
    for (;;) {
      const now = this.clock();
      while (this.stamps.length && this.stamps[0]! <= now - this.windowMs) this.stamps.shift();
      if (this.stamps.length < this.max) {
        this.stamps.push(now);
        return;
      }
      await this.sleep(this.stamps[0]! + this.windowMs - now + 1);
    }
  }

  /** Requests in the current window (for /health). */
  used(): number {
    const now = this.clock();
    return this.stamps.filter((t) => t > now - this.windowMs).length;
  }
}

export interface PoliteFetchOptions {
  budget: RequestBudget;
  fetchImpl?: typeof fetch;
  sleep?: Sleep;
  /** Retries after the first attempt. */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  log?: Logger;
  /** Counts every 429 seen (for /health). */
  onRateLimited?: () => void;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);

function retryAfterMs(res: Response): number {
  const v = res.headers.get('retry-after');
  if (!v) return 0;
  const s = Number(v);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1_000, 30_000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 0), 30_000) : 0;
}

/** A fetch for web3.js's Connection with the budget and a bounded backoff on 429 / 5xx gateway errors. */
export function politeFetch(o: PoliteFetchOptions): typeof fetch {
  const fetchImpl = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? realSleep;
  const maxRetries = o.maxRetries ?? 6;
  const base = o.baseDelayMs ?? 500;
  const cap = o.maxDelayMs ?? 8_000;
  const backoff = (attempt: number) => Math.min(base * 2 ** attempt, cap);
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    for (let attempt = 0; ; attempt++) {
      await o.budget.take();
      let res: Response;
      try {
        res = await fetchImpl(input, init);
      } catch (e) {
        if (attempt >= maxRetries) throw e;
        o.log?.warn('rpc request failed, retrying', { attempt: attempt + 1, error: (e as Error).message });
        await sleep(backoff(attempt));
        continue;
      }
      if (!RETRY_STATUS.has(res.status) || attempt >= maxRetries) return res;
      if (res.status === 429) o.onRateLimited?.();
      const wait = Math.max(retryAfterMs(res), backoff(attempt));
      o.log?.warn('rpc throttled, backing off', { status: res.status, attempt: attempt + 1, waitMs: wait });
      // Drain the body so the connection can be reused.
      await res.arrayBuffer().catch(() => undefined);
      await sleep(wait);
    }
  }) as typeof fetch;
}

export function createConnection(p: { rpcUrl: string; wsUrl?: string | undefined; budget: RequestBudget; log?: Logger; onRateLimited?: () => void }): Connection {
  return new Connection(p.rpcUrl, {
    commitment: 'confirmed',
    wsEndpoint: p.wsUrl,
    disableRetryOnRateLimit: true,
    confirmTransactionInitialTimeout: 60_000,
    fetch: politeFetch({ budget: p.budget, log: p.log, onRateLimited: p.onRateLimited }) as unknown as NonNullable<ConnectionConfig['fetch']>,
  });
}
