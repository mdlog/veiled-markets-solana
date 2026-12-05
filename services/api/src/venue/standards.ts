// Market standards (docs/solana/MARKET-STANDARDS.md): the kinds of market Veiled will not list. With
// MARKET_STANDARDS=enforce the metadata POST asks the resolver's POST /internal/standards (the model call) before it
// stores a new market's text, and the relayer creates only markets whose text passed. The program does not enforce
// any of this: anyone can still create an unlisted market by relaying it themselves.
import type { VenueMetadata } from '../sdk.js';
import { ApiError } from '../util/errors.js';
import { SlidingWindowLimiter, type LimitResult } from '../util/rate-limit.js';

export interface StandardViolation {
  /** S1..S7. */
  id: string;
  /** The canonical title. */
  title: string;
  /** One sentence naming what in the market breaks it. */
  why: string;
}

export interface StandardsInput {
  question: string;
  rules: string;
  source: string;
  outcomes: string[];
}

export interface StandardsVerdict {
  /** Empty = passed. */
  violated: StandardViolation[];
  model: string;
  /** Unix seconds. */
  checkedAt: number;
}

export interface StandardsChecker {
  /** Throws StandardsUnavailable when no verdict could be had (fails closed). */
  check(input: StandardsInput): Promise<StandardsVerdict>;
}

/** The resolver could not answer: unreachable, timed out, 4xx/5xx, or an answer that is not a verdict. */
export class StandardsUnavailable extends Error {
  constructor(
    message: string,
    /** From the resolver's Retry-After (its 429). */
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

/** A model call: generous, but bounded so a stuck resolver does not hold a request open. */
export const STANDARDS_TIMEOUT_MS = 45_000;

/** What the resolver reads of a document: its question, rules (the description), source and outcome labels. */
export function standardsInput(doc: VenueMetadata): StandardsInput {
  return { question: doc.question, rules: doc.description, source: doc.resolutionSource, outcomes: [...doc.outcomeLabels] };
}

/** "This market breaks the market standards: S1 Death, …; S3 A crime …." */
export function violationMessage(violated: readonly StandardViolation[]): string {
  return `This market breaks the market standards: ${violated.map((v) => `${v.id} ${v.title}`).join('; ')}.`;
}

/** 422 `breaks_market_standards`: nothing was stored. */
export const breaksStandards = (violated: StandardViolation[]) =>
  new ApiError(422, 'breaks_market_standards', violationMessage(violated), { violated });

/** 503 `standards_unavailable`: nothing was stored (fails closed). */
export const standardsUnavailable = (
  message = 'the market standards check is unavailable right now; nothing was stored, try again shortly',
  retryAfterSec?: number,
) =>
  new ApiError(503, 'standards_unavailable', message, retryAfterSec ? { retry_after_sec: retryAfterSec } : undefined,
    retryAfterSec ? { 'retry-after': String(retryAfterSec) } : undefined);

/** 429 `standards_rate_limited`: the check budget (StandardsBudget) is used up; nothing was sent or stored. */
export const standardsRateLimited = (r: Extract<LimitResult, { ok: false }>) =>
  new ApiError(
    429,
    'standards_rate_limited',
    r.scope === 'global'
      ? `the market standards checks for today are used up; nothing was stored, retry in ${r.retryAfterSec}s`
      : `too many new markets checked from this client; nothing was stored, retry in ${r.retryAfterSec}s`,
    { retry_after_sec: r.retryAfterSec, scope: r.scope },
    { 'retry-after': String(r.retryAfterSec) },
  );

/**
 * The budget of metadata POSTs that reach the model: `perClientHour` per client IP (sliding hour) and `dailyCap` for
 * all clients per UTC day. The resolver's internal budget is shared with the keeper's AI judge, so new markets must
 * not use it up. In memory only, like the other limits; a refused POST uses up nothing.
 */
export class StandardsBudget {
  private readonly clients: SlidingWindowLimiter;
  private day = '';
  private used = 0;

  constructor(
    perClientHour: number,
    private readonly dailyCap: number,
    private readonly now: () => number = Date.now,
  ) {
    this.clients = new SlidingWindowLimiter(perClientHour, 3_600_000, Infinity, now);
  }

  take(ip: string): LimitResult {
    const t = this.now();
    const today = new Date(t).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used = 0;
    }
    if (this.used >= this.dailyCap) {
      return { ok: false, scope: 'global', retryAfterSec: Math.max(1, Math.ceil((Date.parse(`${today}T00:00:00Z`) + 86_400_000 - t) / 1000)) };
    }
    const r = this.clients.take(ip);
    if (r.ok) this.used++;
    return r;
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** The resolver's 200 body as a verdict; anything else is unavailable (never a pass by default). */
export function parseVerdict(body: unknown, nowSec: number): StandardsVerdict {
  const b = body as { ok?: unknown; violated?: unknown; model?: unknown; checked_at?: unknown } | null;
  if (!b || typeof b !== 'object' || !Array.isArray(b.violated)) throw new StandardsUnavailable('resolver: no verdict in the answer');
  const violated: StandardViolation[] = [];
  for (const v of b.violated as unknown[]) {
    const x = v as { id?: unknown; title?: unknown; why?: unknown } | null;
    const id = str(x?.id, 8);
    if (!id) throw new StandardsUnavailable('resolver: a violation without an id');
    violated.push({ id, title: str(x?.title, 120) ?? id, why: str(x?.why, 300) ?? '' });
  }
  // A listed violation wins over `ok`; an empty list passes only with ok === true.
  if (!violated.length && b.ok !== true) throw new StandardsUnavailable('resolver: ok is not true and nothing is listed');
  const at = typeof b.checked_at === 'string' ? Date.parse(b.checked_at) : NaN;
  return { violated, model: str(b.model, 100) ?? 'unknown', checkedAt: Number.isFinite(at) ? Math.floor(at / 1000) : nowSec };
}

/** POST {AI_RESOLVER_URL}/internal/standards with `x-internal-token` (the api's evidence internal token). */
export class HttpStandardsChecker implements StandardsChecker {
  private readonly base: string;
  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly opts: { fetch?: typeof fetch; timeoutMs?: number; now?: () => number } = {},
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  async check(input: StandardsInput): Promise<StandardsVerdict> {
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(`${this.base}/internal/standards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': this.token },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? STANDARDS_TIMEOUT_MS),
      });
    } catch (e) {
      throw new StandardsUnavailable(`resolver: ${(e as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable'}`);
    }
    // 401 (token mismatch), 429 (its budget), 502 (model failure), 503 (no key or token): all fail closed.
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      const ra = Number(res.headers.get('retry-after'));
      throw new StandardsUnavailable(`resolver: HTTP ${res.status}`, res.status === 429 && Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : undefined);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new StandardsUnavailable('resolver: invalid JSON');
    }
    return parseVerdict(body, Math.floor((this.opts.now?.() ?? Date.now()) / 1000));
  }
}
