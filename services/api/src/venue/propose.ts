// POST /v1/venue/launches (LAUNCH-DESIGN §1 step 1, §5): the request body, parsed strictly before anything is read
// from chain, and the explorer link of the answer. The relayer's checks and the send are RelayService.proposeLaunch.
import type { LaunchProposal } from '../relayer/relayer.js';
import type { ClusterName } from '../sdk.js';
import { unhex } from '../util/bytes.js';
import { ApiError, badRequest } from '../util/errors.js';
import type { LimitResult } from '../util/rate-limit.js';
import { parseHashHex } from './metadata.js';

const FIELDS = ['metadata_hash', 'close_ts', 'resolution_deadline', 'funding_deadline', 'threshold'] as const;
const U64_MAX = (1n << 64n) - 1n;

/** A Unix time in seconds: a non-negative safe integer (the program's i64; the bounds are checked against the clock). */
function seconds(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw badRequest('bad_input', `${field} must be a Unix time in seconds (an integer)`, { field });
  return v;
}

/** Micro-USDC: a decimal string (or a safe integer) of a u64. */
function microUsdc(v: unknown, field: string): bigint {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof s !== 'string' || !/^\d{1,20}$/.test(s)) throw badRequest('bad_input', `${field} must be micro-USDC as a decimal string`, { field });
  const n = BigInt(s);
  if (n > U64_MAX) throw badRequest('bad_input', `${field} must fit a u64`, { field });
  return n;
}

/**
 * `{ metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold }`: the hash as 64 hex (the stored text's,
 * `POST /v1/venue/metadata`'s `hash`), times in Unix seconds, the threshold in micro-USDC. Unknown fields are refused,
 * so a misspelt one is not silently ignored.
 */
export function parseLaunchProposal(body: unknown): LaunchProposal {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('bad_input', `the body must be a JSON object with ${FIELDS.join(', ')}`);
  }
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).find((k) => !(FIELDS as readonly string[]).includes(k));
  if (unknown !== undefined) throw badRequest('bad_input', `unknown field ${unknown}: the body takes ${FIELDS.join(', ')}`, { field: unknown });
  return {
    metadataHash: unhex(parseHashHex(b.metadata_hash, 'metadata_hash')),
    closeTs: seconds(b.close_ts, 'close_ts'),
    resolutionDeadline: seconds(b.resolution_deadline, 'resolution_deadline'),
    fundingDeadline: seconds(b.funding_deadline, 'funding_deadline'),
    threshold: microUsdc(b.threshold, 'threshold'),
  };
}

/** A transaction on the Solana explorer, for the cluster this server serves. */
export function explorerTx(signature: string, cluster: ClusterName): string {
  const q = cluster === 'mainnet' ? '' : cluster === 'devnet' ? '?cluster=devnet' : '?cluster=custom';
  return `https://explorer.solana.com/tx/${signature}${q}`;
}

/**
 * The proposal budget refused (taken only once a proposal passed every check): this client's hourly limit
 * (`launch_rate_limited`) or every client's daily one (`launch_budget_exhausted`). Nothing was sent.
 */
export const launchRateLimited = (r: Extract<LimitResult, { ok: false }>) =>
  new ApiError(
    429,
    r.scope === 'global' ? 'launch_budget_exhausted' : 'launch_rate_limited',
    r.scope === 'global'
      ? `the relayer has proposed as many launches as it does in a day; nothing was sent, retry in ${r.retryAfterSec}s`
      : `too many launches proposed from this client; nothing was sent, retry in ${r.retryAfterSec}s`,
    { retry_after_sec: r.retryAfterSec, scope: r.scope },
    { 'retry-after': String(r.retryAfterSec) },
  );
