// What the AI judge (evidence-judge.ts) and the AI voter (ai-voter.ts) share (EVIDENCE-DESIGN §5): the chain reads
// they need beyond the turbo keeper's (accounts by memcmp), the API (content, receipts, market metadata, the evidence
// view) and the resolver's decisions (POST /internal/judge, /internal/vote-decision), each behind an interface so the
// loops run against fakes in tests; the HTTP clients; the venue Market fields they read; and receipts.
//
// A receipt is the exact UTF-8 JSON whose sha256 goes on chain (judge_evidence's receipt_hash; the vote's evidence
// link). It is posted to the API before the transaction that carries its hash, so the hash always resolves.
import { createHash } from 'node:crypto';
import type { PublicKey } from '@solana/web3.js';
import type { AccountData } from './chain.js';
import { decidesAtSeconds, type EvidenceFile } from './sdk.js';
import type { Venue } from './venue.js';

// ---------------------------------------------------------------- chain

export interface EvidenceChain {
  /** Accounts in the order asked; null for a missing account. */
  getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]>;
  /** Accounts of `programId` whose data holds `bytes` at `offset`, for every filter. */
  findAccounts(programId: PublicKey, filters: Array<{ offset: number; bytes: Uint8Array }>): Promise<Array<{ pubkey: PublicKey; account: AccountData }>>;
}

/** The venue Market fields the agent reads (Market account, venue IDL). */
export interface MarketBrief {
  id: bigint;
  n: number;
  status: number;
  closeTs: number;
  resolutionDeadline: number;
  votingDeadline: number;
  /** 0 until the votes are counted. */
  disputeDeadline: number;
  metadataHash: string;
}

/** Market status (constants.rs STATUS_*). */
export const MARKET_STATUS = { ACTIVE: 1, CLOSED: 2, RESOLVED: 3, CANCELLED: 4, PENDING_RESOLUTION: 5, PENDING_FINALIZATION: 6, DISPUTED: 7 } as const;

type Raw = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === 'number' ? v : Number((v as { toString(): string }).toString()));

export function decodeMarket(venue: Venue, data: Uint8Array): MarketBrief {
  const raw = venue.coder.accounts.decode<Raw>('Market', Buffer.from(data));
  return {
    id: BigInt((raw.id as { toString(): string }).toString()),
    n: num(raw.n),
    status: num(raw.status),
    closeTs: num(raw.close_ts),
    resolutionDeadline: num(raw.resolution_deadline),
    votingDeadline: num(raw.voting_deadline),
    disputeDeadline: num(raw.dispute_deadline),
    metadataHash: Buffer.from(raw.metadata_hash as number[]).toString('hex'),
  };
}

// ---------------------------------------------------------------- API

/** An attached file as the internal content route serves it: its manifest entry and its bytes (base64). */
export interface ApiContentFile extends EvidenceFile {
  data: string;
}

export interface ApiContent {
  note: string;
  links: string[];
  salt: string;
  /**
   * The item's attached files, when it has any: each one's manifest entry (committed in the hash) and its bytes. The
   * judge checks every byte against the manifest and the manifest against the hash before it reads any of it.
   */
  files?: ApiContentFile[];
  /**
   * For an item its sender signed with a handle: sha256(key ‖ salt), so the hash can be checked. The API never sends the
   * key, and the judge never sees who sent the item.
   */
  blind?: string;
  /**
   * For an item that declares a model: sha256 of the declaration (so the hash can be checked). The API never sends the
   * declaration itself, and the judge never sees what the sender says it ran.
   */
  declared?: string;
}

/** The market body behind `Market.metadata_hash` (GET /v1/venue/metadata/:hash). */
export interface MarketMetadata {
  question: string;
  outcomeLabels: string[];
  description?: string;
  resolutionSource?: string;
  /**
   * The earliest moment the result can be final, ISO 8601 UTC to the second (SDK `decidesAtSeconds`); part of the
   * hashed document. Absent on a market created before 7 Dec 2026.
   */
  decidesAt?: string;
}

/** An item's content as GET /v1/evidence/:marketId reveals it from the cutoff: files by manifest and URL, no bytes. */
export interface RevealedContent {
  note: string;
  links: string[];
  files?: Array<{ name: string; type: string; bytes?: number; sha256: string; url?: string }>;
}

/** The part of GET /v1/evidence/:marketId the voter reads (content appears once the cutoff passed). */
export interface ApiEvidenceView {
  pot: { cutoff: number } | null;
  items: Array<{ index: number; verdict: number; judged: boolean; receiptHash?: string | null; content?: RevealedContent }>;
  /** The forecast after every move, oldest first (bps over the n outcomes, and when: Unix seconds). The judge reads the last one's time. */
  forecast?: Array<{ t: number; p: number[] }>;
}

export interface ReceiptPost {
  hash: string;
  kind: 'evidence' | 'vote';
  marketId: string;
  revealAt: number;
  body: string;
}

export interface EvidenceApi {
  /** GET /internal/evidence/:marketId/content/:hash; null when none was posted. */
  content(marketId: string, hash: string): Promise<ApiContent | null>;
  /** GET /internal/receipts/:hash: a judge receipt's body whole (before the cutoff too); null when none is stored. */
  judgeReceipt(hash: string): Promise<Record<string, unknown> | null>;
  /** POST /internal/receipts; throws unless stored (created or already there). */
  postReceipt(r: ReceiptPost): Promise<void>;
  evidence(marketId: string): Promise<ApiEvidenceView>;
  /** The ids of the venue markets the API lists (GET /v1/venue/markets: listed markets only, test markets left out). */
  listedMarkets(): Promise<string[]>;
  /** null when no metadata was posted under this hash. */
  metadata(hash: string): Promise<MarketMetadata | null>;
}

// ---------------------------------------------------------------- AI (services/resolver/src/evidence-ai.ts)

export interface AiMarket {
  id: string;
  question: string;
  outcomes: string[];
  rules: string;
  source: string | null;
  closeTs: number;
  resolutionDeadline?: number;
  /** The metadata's decidesAt in Unix seconds: the resolver answers 0 before it without reading anything. */
  decidesAt?: number;
}
/** A file named to the resolver: an earlier item's or a vote's evidence's (no bytes). */
export interface AiFile {
  name: string;
  type: string;
  sha256: string;
}
export interface AiNote {
  index: number;
  note: string;
  links: string[];
  /** Absent when the item has no files. */
  files?: AiFile[];
}
/** The item to judge: its files carry their bytes (base64). */
export interface AiItem extends AiNote {
  files?: Array<AiFile & { data: string }>;
}
export interface JudgeInput {
  market: AiMarket;
  earlier: AiNote[];
  item: AiItem | null;
  now: string;
  /**
   * The pot's forecast on chain before this item (bps over the n outcomes), from its second judgement on. The house
   * starts from it and keeps it exactly unless it names what changed, so an item is never scored against a baseline
   * that moved by itself. Absent on the first judgement: the pot then holds its opening split, not a forecast.
   */
  forecast?: number[];
  /** When that forecast was posted (ISO), when the API's forecast path shows it. */
  forecastAt?: string;
  /** What the house said the market's source showed when `forecast` was posted (the last judgement's `house.sourceNow`). */
  sourceThen?: string;
  /** Accepted earlier items left out of `earlier` (older than the newest MAX_AI_NOTES). */
  earlierOmitted?: number;
  /** The resolver judges the item as it stands, even when a linked page could not be fetched for now. */
  lastTry?: boolean;
}
export interface SourceRead {
  url: string;
  sha256: string | null;
  fetchedAt: string;
  error?: string;
  /** The characters of the page's text, and how many of them the judge was shown. */
  chars?: number;
  shown?: number;
  /** The page is longer than the 1 MB the resolver reads: `chars` counts what was read. */
  truncated?: boolean;
}
export interface JudgeDecision {
  model: string;
  pRefresh: number[];
  pAfter: number[];
  verdict: number;
  duplicateOf: number | null;
  refresh: { reasoning: string };
  item: { reasoning: string } | null;
  promptSha256: string[];
  sources: SourceRead[];
  /**
   * The item's files, each with whether the model read it (false: a PDF or an image the model API refused, so the
   * resolver asked without it). A resolver from before attached files leaves it out.
   */
  files?: Array<AiFile & { read: boolean }>;
  /** How the forecast before the item was reached: the forecast on chain it started from, and what changed, if anything. */
  house?: { from?: number[]; changed: boolean; sourceNow?: string; whatChanged?: string };
  /** The read of the market's resolution source that both calls were shown. */
  marketSource?: SourceRead;
  /** The item's claim as the judge stated it before its verdict. */
  claim?: string;
  /** For a "new" verdict: the characters of a linked page that hold the claim (the resolver found them in that page). */
  support?: { url: string; quote: string };
  /** The answer was "new" but no linked page held the characters it gave: the resolver made it "unverifiable". */
  unsupported?: boolean;
  /** The answer was "new" but its support stands in the market's own resolution source: the resolver made it a duplicate. */
  ofSource?: boolean;
  /** What the answer said the claim tells beyond the market's source and the earlier items. */
  adds?: string;
  /** The answer was "new" but said itself that the claim adds nothing: the resolver made it a duplicate. */
  addsNothing?: boolean;
  /** The model declined to read the item: the resolver judged it "unverifiable". */
  declined?: boolean;
}
/**
 * No judgement: a page the item links to could not be fetched for a reason that may pass (a timeout, HTTP 429, a 5xx).
 * Nobody was asked. The judge comes back, and on its last try sends `lastTry`.
 */
export interface JudgeUnread {
  model: string;
  unread: true;
  held: string;
  sources: SourceRead[];
}
export interface VoteInput {
  market: AiMarket;
  evidence: Array<AiNote & { verdict: number }>;
  now: string;
  /** Within LAST_CALL_SEC of the resolution deadline: the reading is told there is no later chance (ai-voter.ts). */
  lastCall?: boolean;
}
export interface VoteDecision {
  model: string;
  /** 1..n, or 0: the reading does not settle the market, or the resolver held its outcome (`held`). */
  outcome: number;
  confidence: number;
  reasoning: string;
  /** The deciding figure as the answer put it. */
  sourceShows?: string;
  /** The characters of the source text the answer rests on; the resolver found them in the text it read. */
  quote?: string;
  /** From when the result is final under the rules, as the answer gave it (ISO 8601 UTC, or "none"). */
  finalAt?: string;
  /** Why the resolver did not let the answer's outcome through (its time has not passed, its quote is not in the source). */
  held?: string;
  /** True when the source was fetched and could not be read: no reading was made (`held` says why) and nobody was asked. */
  unread?: true;
  promptSha256: string[];
  sources: SourceRead[];
}

/**
 * A vote receipt's answer: the outcome, and what it rests on when the resolver gave it (what the source shows, the
 * quote the resolver found in the source text, and from when the result is final).
 */
export function voteAnswer(d: VoteDecision): Record<string, unknown> {
  return {
    outcome: d.outcome, confidence: d.confidence, reasoning: d.reasoning,
    ...(d.sourceShows !== undefined ? { sourceShows: d.sourceShows } : {}),
    ...(d.quote !== undefined ? { quote: d.quote } : {}),
    ...(d.finalAt !== undefined ? { finalAt: d.finalAt } : {}),
  };
}

export interface EvidenceAi {
  judge(input: JudgeInput): Promise<JudgeDecision | JudgeUnread>;
  voteDecision(input: VoteInput): Promise<VoteDecision>;
}

export function aiMarket(m: MarketBrief, meta: MarketMetadata): AiMarket {
  return {
    id: m.id.toString(),
    question: meta.question,
    outcomes: meta.outcomeLabels.slice(0, m.n),
    rules: meta.description ?? '',
    source: meta.resolutionSource?.trim() || null,
    closeTs: m.closeTs,
    resolutionDeadline: m.resolutionDeadline,
    ...(decidesAtOf(meta) !== null ? { decidesAt: decidesAtOf(meta)! } : {}),
  };
}

/** The metadata's `decidesAt` in Unix seconds (the earliest moment the result can be final), or null without one. */
export const decidesAtOf = (meta: MarketMetadata): number | null => decidesAtSeconds(meta.decidesAt);

/** A file as the resolver names it: the manifest's name, type and sha256 (never the bytes, nor the URL). */
export const aiFile = (f: { name: string; type: string; sha256: string }): AiFile => ({ name: f.name, type: f.type, sha256: f.sha256 });

/**
 * The resolver reads the last 40 earlier items, or the last 40 entries of a vote's evidence (evidence-ai.ts
 * MAX_EARLIER); the loops send no more, which keeps each request within the resolver's body limit.
 */
export const MAX_AI_NOTES = 40;

// ---------------------------------------------------------------- receipts

/** The receipt body (keys in this order) and its hash: sha256 over the UTF-8 JSON. */
export function receipt(body: Record<string, unknown>): { body: string; hash: string; bytes: Uint8Array } {
  const text = JSON.stringify(body);
  const bytes = new Uint8Array(createHash('sha256').update(text, 'utf8').digest());
  return { body: text, hash: Buffer.from(bytes).toString('hex'), bytes };
}

// ---------------------------------------------------------------- HTTP clients

const TIMEOUT_MS = 15_000;
/** The judge's two model calls and its link reads can take a while. */
// A judgement reads up to two pages and the market's source (15 s each at most), then asks the model two to four times.
const AI_TIMEOUT_MS = 300_000;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

type Fetch = typeof fetch;

async function call(f: Fetch, url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/** Error text from a JSON error body (`{error}` or `{message}`), never the request. */
const why = (status: number, body: unknown) => {
  const b = body as { error?: unknown; message?: unknown } | null;
  const msg = typeof b?.message === 'string' ? b.message : typeof b?.error === 'string' ? b.error : '';
  return `HTTP ${status}${msg ? `: ${msg.slice(0, 200)}` : ''}`;
};

/** The Veiled API (VEILED_API_URL): the internal routes carry `x-evidence-token`. */
export class HttpEvidenceApi implements EvidenceApi {
  private readonly base: string;
  constructor(baseUrl: string, private readonly token: string, private readonly f: Fetch = fetch) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  async content(marketId: string, hash: string): Promise<ApiContent | null> {
    const r = await call(this.f, `${this.base}/internal/evidence/${marketId}/content/${hash}`, { headers: { 'x-evidence-token': this.token } }, TIMEOUT_MS);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    const b = r.body as ApiContent;
    return {
      note: b.note, links: b.links, salt: b.salt, ...(typeof b.blind === 'string' ? { blind: b.blind } : {}),
      ...(typeof b.declared === 'string' ? { declared: b.declared } : {}),
      // Passed on as served: evidence-judge.ts checks every file before reading it.
      ...(b.files !== undefined ? { files: b.files } : {}),
    };
  }

  async postReceipt(rec: ReceiptPost): Promise<void> {
    const r = await call(this.f, `${this.base}/internal/receipts`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-evidence-token': this.token }, body: JSON.stringify(rec),
    }, TIMEOUT_MS);
    if (r.status !== 200 && r.status !== 201) throw new HttpError(r.status, why(r.status, r.body));
  }

  async judgeReceipt(hash: string): Promise<Record<string, unknown> | null> {
    const r = await call(this.f, `${this.base}/internal/receipts/${hash}`, { headers: { 'x-evidence-token': this.token } }, TIMEOUT_MS);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    const body = (r.body as { receipt?: unknown }).receipt;
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  }

  async evidence(marketId: string): Promise<ApiEvidenceView> {
    const r = await call(this.f, `${this.base}/v1/evidence/${marketId}`, {}, TIMEOUT_MS);
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    return r.body as ApiEvidenceView;
  }

  async listedMarkets(): Promise<string[]> {
    const r = await call(this.f, `${this.base}/v1/venue/markets?limit=200`, {}, TIMEOUT_MS);
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    const list = (r.body as { markets?: Array<{ market_id?: unknown; listed?: unknown }> }).markets ?? [];
    return list.filter((m) => m.listed !== false && typeof m.market_id === 'string').map((m) => m.market_id as string);
  }

  async metadata(hash: string): Promise<MarketMetadata | null> {
    const r = await call(this.f, `${this.base}/v1/venue/metadata/${hash}`, {}, TIMEOUT_MS);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    return (r.body as { metadata: MarketMetadata }).metadata;
  }
}

/** The resolver (AI_RESOLVER_URL): its internal routes carry `x-internal-token`. */
export class HttpEvidenceAi implements EvidenceAi {
  private readonly base: string;
  constructor(baseUrl: string, private readonly token: string, private readonly f: Fetch = fetch) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await call(this.f, `${this.base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': this.token }, body: JSON.stringify(body),
    }, AI_TIMEOUT_MS);
    if (r.status !== 200) throw new HttpError(r.status, why(r.status, r.body));
    return r.body as T;
  }

  judge(input: JudgeInput): Promise<JudgeDecision | JudgeUnread> {
    return this.post('/internal/judge', input);
  }

  voteDecision(input: VoteInput): Promise<VoteDecision> {
    return this.post('/internal/vote-decision', input);
  }

  /** The team voters' reading (team-voter.ts): the market and its source only. */
  teamVoteDecision(input: { market: AiMarket; now: string; lastCall?: boolean }): Promise<VoteDecision> {
    return this.post('/internal/team-vote-decision', input);
  }
}
