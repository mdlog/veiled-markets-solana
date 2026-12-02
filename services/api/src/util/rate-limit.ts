// Sliding-window rate limits, in memory only (nothing about a client is persisted). Adapted from
// backend/src/relay-guards.ts (RateLimiter, clientIp) of the NEAR relayer.

/**
 * The address to rate-limit by. `X-Forwarded-For` is a list each proxy appends to, and its left end is whatever the
 * client chose to send, so only the entries added by proxies we run behind are trusted: with `trustedProxies`
 * proxies in front, the client's address is that many entries from the right.
 */
export function clientIp(forwardedFor: string | string[] | undefined, remoteAddress: string | undefined, trustedProxies: number): string {
  const hops = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (trustedProxies > 0 && hops.length >= trustedProxies) return hops[hops.length - trustedProxies];
  return remoteAddress ?? '?';
}

export type LimitResult = { ok: true } | { ok: false; scope: 'client' | 'global'; retryAfterSec: number };

/** `perClient` events per window for one key; `global` for all keys together (Infinity = no global cap). */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();
  private all: number[] = [];

  constructor(
    private readonly perClient: number,
    private readonly windowMs: number,
    private readonly global = Infinity,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records the event when allowed; a refused event uses up nothing. */
  take(key: string): LimitResult {
    const t = this.now();
    const fresh = (times: number[]) => times.filter((x) => t - x < this.windowMs);
    const mine = fresh(this.hits.get(key) ?? []);
    if (this.global !== Infinity) this.all = fresh(this.all);
    if (mine.length >= this.perClient) {
      this.hits.set(key, mine);
      return { ok: false, scope: 'client', retryAfterSec: Math.max(1, Math.ceil((mine[0] + this.windowMs - t) / 1000)) };
    }
    if (this.all.length >= this.global) {
      return { ok: false, scope: 'global', retryAfterSec: Math.max(1, Math.ceil((this.all[0] + this.windowMs - t) / 1000)) };
    }
    mine.push(t);
    if (this.global !== Infinity) this.all.push(t);
    this.hits.set(key, mine);
    if (this.hits.size > 10_000) this.forgetIdle(t);
    return { ok: true };
  }

  private forgetIdle(t: number) {
    for (const [key, times] of this.hits) if (!times.some((x) => t - x < this.windowMs)) this.hits.delete(key);
  }
}
