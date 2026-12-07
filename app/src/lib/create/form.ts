// The create page's form state: what a saved draft may hold, how a template's instant becomes the form's local date
// and time fields, and which fields an AI review covers. Every new market is Yes/No.
import { MAX_METADATA, type MarketMetadata } from '../solana/chain';
import type { MarketDraft, MarketReview, ReviewRequest, SourceCheck } from './market-ai-client';
import type { ViolatedStandard } from '../market-standards';
import type { VenueMetadata } from '@veiled/sdk/api/types';

export type MarketOrigin = 'manual' | 'template' | 'ai';

/** The contract's categories, in the order the page shows them. */
export const CATEGORIES = [
  { id: 1, name: 'Politics', emoji: '🏛' },
  { id: 3, name: 'Crypto', emoji: '₿' },
  { id: 2, name: 'Sports', emoji: '⚽' },
  { id: 6, name: 'Macro', emoji: '📈' },
  { id: 5, name: 'AI & Tech', emoji: '🤖' },
  { id: 4, name: 'Culture', emoji: '🎭' },
  { id: 8, name: 'Climate', emoji: '🌍' },
  { id: 7, name: 'Science', emoji: '🔬' },
];

export interface MarketFormData {
  question: string;
  description: string;
  category: number;
  initialLiquidity: string;
  deadlineDate: string;
  deadlineTime: string;
  resolutionDeadlineDate: string;
  resolutionDeadlineTime: string;
  /**
   * "Result known from": the earliest moment the result can be final and shown by the source (the metadata's
   * decidesAt), in local date and time like the deadlines. Both empty: the moment trading closes.
   */
  decidesDate: string;
  decidesTime: string;
  resolutionSource: string;
  tokenType: 'NEAR' | 'USDCX' | 'USAD';
  thumbnailUrl: string;
  /** How the text was written: by hand, by a template (then read-only until "Edit the text"), or drafted by AI. */
  origin: MarketOrigin;
  /** The template's own text, to tell whether it is still unedited. */
  templateText: { question: string; description: string; resolutionSource: string } | null;
  /** Venue markets: 2 to 4 outcome labels, outcome 1 first (unset: Yes/No). */
  outcomes?: string[];
}

export const initialFormData: MarketFormData = {
  question: '',
  description: '',
  category: 3,
  initialLiquidity: '10',
  deadlineDate: '',
  deadlineTime: '23:59',
  resolutionDeadlineDate: '',
  resolutionDeadlineTime: '23:59',
  decidesDate: '',
  decidesTime: '',
  resolutionSource: '',
  tokenType: 'NEAR',
  thumbnailUrl: '',
  origin: 'manual',
  templateText: null,
};

/** The outcomes every new market stores: outcome 1 is Yes, outcome 2 is No. */
export const METADATA_OUTCOMES = ['Yes', 'No'];

/** The form's outcome labels: always Yes/No. The venue program takes 2 to 4 outcomes; the app creates Yes/No markets
 *  only, whatever an older saved draft holds. */
export function outcomesOf(_f: Pick<MarketFormData, 'outcomes'>): string[] {
  return METADATA_OUTCOMES;
}

/** Why a venue market's outcome labels would be refused (Yes and No: 2 distinct labels of 1..64 characters), or null. */
export function outcomesError(labels: string[]): string | null {
  if (labels.length !== 2) return 'A market has two outcomes, Yes and No.';
  if (labels.some((l) => l.length === 0)) return 'Name every outcome.';
  if (labels.some((l) => l.length > 64)) return 'Keep each outcome to 64 characters.';
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return 'Each outcome needs a different name.';
  return null;
}

const localInstant = (date: string, time: string): Date | null => {
  const d = new Date(`${date}T${time}`);
  return date && time && Number.isFinite(d.getTime()) ? d : null;
};

/** The least time between "Result known from" and the resolution deadline: room for the votes (the API's rule). */
export const DECIDE_MIN_GAP_MS = 3 * 3_600_000;

/**
 * When the result can be final at the earliest: the form's "Result known from", or the moment trading closes when
 * the form gives none. Null until there is a time to go by.
 */
export function decidesInstant(f: Pick<MarketFormData, 'deadlineDate' | 'deadlineTime' | 'decidesDate' | 'decidesTime'>): Date | null {
  if (f.decidesDate || f.decidesTime) return localInstant(f.decidesDate, f.decidesTime);
  return localInstant(f.deadlineDate, f.deadlineTime);
}

/** The metadata's `decidesAt`: that instant in UTC to the second ("2026-12-07T12:00:00Z"), or null. */
export function decidesAtOf(f: Pick<MarketFormData, 'deadlineDate' | 'deadlineTime' | 'decidesDate' | 'decidesTime'>): string | null {
  const d = decidesInstant(f);
  return d ? `${d.toISOString().slice(0, 19)}Z` : null;
}

/** Why "Result known from" cannot stand with the two deadlines, or null. */
export function decidesError(f: MarketFormData): string | null {
  if (!f.decidesDate && !f.decidesTime) return null;
  const decides = localInstant(f.decidesDate, f.decidesTime);
  if (!decides) return 'Set both the date and the time of "Result known from", or clear both to use the betting deadline.';
  const closes = localInstant(f.deadlineDate, f.deadlineTime);
  const deadline = localInstant(f.resolutionDeadlineDate, f.resolutionDeadlineTime);
  if (closes && decides < closes) return 'The result cannot be known before trading closes: set "Result known from" to the betting deadline or later.';
  if (deadline && deadline.getTime() - decides.getTime() < DECIDE_MIN_GAP_MS) {
    return 'The resolution deadline must be at least 3 hours after "Result known from", so the votes have room.';
  }
  return null;
}

/** The metadata a venue market is created with (POST /v1/venue/metadata, then MKT_CREATE binds its hash). */
export function venueMetadataOf(f: MarketFormData): VenueMetadata {
  const image = f.thumbnailUrl.trim();
  const decidesAt = decidesAtOf(f);
  return {
    question: f.question.trim(),
    outcomeLabels: outcomesOf(f),
    description: f.description.trim(),
    category: f.category,
    resolutionSource: f.resolutionSource.trim(),
    ...(/^(https|ipfs):\/\//.test(image) && image.length <= 512 ? { imageUrl: image } : {}),
    ...(decidesAt ? { decidesAt } : {}),
  };
}

/** The metadata the page stores with the market: what the size meter measures and the source check covered. */
export function storedMetadata(f: MarketFormData): MarketMetadata {
  return {
    question: f.question.trim(),
    description: f.description.trim() || undefined,
    resolutionSource: f.resolutionSource.trim() || undefined,
    outcomeLabels: outcomesOf(f),
    thumbnailUrl: f.thumbnailUrl || undefined,
  };
}

/** The rules a hand-written market starts from, in the same shape the templates use. */
export const RULES_PATTERN =
  'This market will resolve to "Yes" if … . Otherwise, this market will resolve to "No."\n\nFor the purposes of this market:\n- ';

export const DRAFT_KEY = 'veiled_create_market_draft';

const ORIGINS: MarketOrigin[] = ['manual', 'template', 'ai'];
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

/** A saved draft in today's shape: outcome fields dropped, USAD turned into NEAR, new fields filled. */
export function normalizeDraft(raw: unknown): MarketFormData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const i = initialFormData;
  const category = typeof r.category === 'number' && Number.isInteger(r.category) && r.category >= 1 && r.category <= 8 ? r.category : i.category;
  const tokenType = r.tokenType === 'USDCX' ? 'USDCX' : 'NEAR';
  const t = r.templateText as Record<string, unknown> | null | undefined;
  const templateText =
    t && typeof t === 'object' && typeof t.question === 'string' && typeof t.description === 'string' && typeof t.resolutionSource === 'string'
      ? { question: t.question, description: t.description, resolutionSource: t.resolutionSource }
      : null;
  let origin: MarketOrigin = ORIGINS.includes(r.origin as MarketOrigin) ? (r.origin as MarketOrigin) : 'manual';
  if (origin === 'template' && !templateText) origin = 'manual';
  return {
    question: str(r.question, i.question),
    description: str(r.description, i.description),
    category,
    initialLiquidity: str(r.initialLiquidity, i.initialLiquidity),
    deadlineDate: str(r.deadlineDate, i.deadlineDate),
    deadlineTime: str(r.deadlineTime, i.deadlineTime),
    resolutionDeadlineDate: str(r.resolutionDeadlineDate, i.resolutionDeadlineDate),
    resolutionDeadlineTime: str(r.resolutionDeadlineTime, i.resolutionDeadlineTime),
    decidesDate: str(r.decidesDate, i.decidesDate),
    decidesTime: str(r.decidesTime, i.decidesTime),
    resolutionSource: str(r.resolutionSource, i.resolutionSource),
    tokenType,
    thumbnailUrl: str(r.thumbnailUrl, i.thumbnailUrl),
    origin,
    templateText: origin === 'template' ? templateText : null,
    ...(Array.isArray(r.outcomes) && r.outcomes.length >= 2 && r.outcomes.length <= 4 && r.outcomes.every((o) => typeof o === 'string')
      ? { outcomes: r.outcomes as string[] }
      : {}),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** An instant as the form's date and time inputs hold it: in the browser's own zone, to the minute. */
export function toLocalFields(d: Date): { date: string; time: string } {
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** An AI draft as form fields: its text, its category, and its UTC instants in the form's local date and time. */
export function draftToForm(d: MarketDraft): Partial<MarketFormData> {
  const closes = toLocalFields(new Date(d.closes_at));
  const resolves = toLocalFields(new Date(d.resolution_deadline_at));
  const decidesMs = d.decides_at ? Date.parse(d.decides_at) : NaN;
  // The form holds whole minutes: up to the next one, never back, so no vote comes before the time the draft named.
  const decides = Number.isNaN(decidesMs) ? { date: '', time: '' } : toLocalFields(new Date(Math.ceil(decidesMs / 60_000) * 60_000));
  return {
    question: d.question,
    description: d.rules,
    resolutionSource: d.source,
    category: d.category,
    deadlineDate: closes.date,
    deadlineTime: closes.time,
    resolutionDeadlineDate: resolves.date,
    resolutionDeadlineTime: resolves.time,
    decidesDate: decides.date,
    decidesTime: decides.time,
    origin: 'ai',
    templateText: null,
  };
}

/** What POST /review gets for the form: trimmed text and both local times as UTC instants; null until both are set. */
export function reviewRequestOf(f: MarketFormData): ReviewRequest | null {
  const instant = (date: string, time: string) => localInstant(date, time)?.toISOString() ?? null;
  const closes = instant(f.deadlineDate, f.deadlineTime);
  const resolves = instant(f.resolutionDeadlineDate, f.resolutionDeadlineTime);
  if (!closes || !resolves) return null;
  const decides = decidesInstant(f);
  return {
    question: f.question.trim(),
    rules: f.description.trim(),
    source: f.resolutionSource.trim(),
    closes_at: closes,
    ...(decides ? { decides_at: decides.toISOString() } : {}),
    resolution_deadline_at: resolves,
  };
}

/** True while a template's question, rules and source are exactly as the template wrote them. */
export function isTemplateUnedited(f: MarketFormData): boolean {
  const t = f.templateText;
  return f.origin === 'template' && t !== null &&
    f.question === t.question && f.description === t.description && f.resolutionSource === t.resolutionSource;
}

/**
 * Why the market cannot be published as it stands, or null. Create asks again even after step 2 passed: a thumbnail
 * upload that finishes later can make the stored text longer, and encodeMetadata would then cut the rules. `review` is
 * reviewBlocker's answer for the review step.
 */
export function publishBlocker(s: { metaBytes: number; check: SourceCheck | null; review: string | null }): string | null {
  if (s.metaBytes > MAX_METADATA) {
    return `The question, rules, source and thumbnail now take ${s.metaBytes.toLocaleString('en-US')} bytes; a market stores at most ${MAX_METADATA.toLocaleString('en-US')}. Go back to step 2 and shorten the rules.`;
  }
  if (!s.check?.ok) return 'The resolution source has not passed the check. Go back to step 2.';
  return s.review;
}

/**
 * The review step's AI review: a result for one version of the market (its reviewFingerprint), or a fall back to the
 * creator's tick for the version the AI could not review (not set up, over a limit, failed or declined).
 */
export type ReviewState =
  | { fingerprint: string; review: MarketReview }
  | { fallback: true; fingerprint: string; message: string }
  | null;

/** True when the AI could not review this version of the market, so the creator's tick stands in for its review. */
export function reviewFellBack(state: ReviewState, fingerprint: string): boolean {
  return state !== null && 'fallback' in state && state.fingerprint === fingerprint;
}

/**
 * What the review step holds after a run of the AI review fails. A review of exactly this market stays: the AI already
 * judged it, and a later limit, timeout or network error must not stand in for that verdict. Otherwise the creator
 * falls back to the tick, for this version of the market only.
 */
export function afterReviewFailure(state: ReviewState, fingerprint: string, message: string): ReviewState {
  if (state !== null && 'review' in state && state.fingerprint === fingerprint) return state;
  return { fallback: true, fingerprint, message };
}

/** The market standards the AI review found this version of the market breaking (none without a review of it). */
export function reviewViolations(state: ReviewState, fingerprint: string): ViolatedStandard[] {
  return state !== null && 'review' in state && state.fingerprint === fingerprint ? state.review.standards_violated ?? [] : [];
}

/**
 * What the review step still needs before Create, or null. A market the AI review found breaking a market standard
 * is blocked whatever else holds: no template, tick or fall back opens it. An unedited template needs nothing: its
 * source was checked with a past date. Any other market needs a ready AI review of exactly its current text, source
 * and times, or the creator's tick when the AI could not review this version.
 */
export function reviewBlocker(s: { templateLocked: boolean; aiEnabled: boolean; state: ReviewState; fingerprint: string; confirmed: boolean }): string | null {
  const violated = reviewViolations(s.state, s.fingerprint);
  if (violated.length) return `This market breaks the market standards (${violated.map((v) => v.id).join(', ')}). Change what it asks, then run the AI review again.`;
  if (s.templateLocked) return null;
  const state = s.state;
  if (!s.aiEnabled || reviewFellBack(state, s.fingerprint)) {
    return s.confirmed ? null : 'Tick the box above once the deciding value shows in the source text.';
  }
  if (state === null || 'fallback' in state) return 'Run the AI review. Create opens when every score is 7 or more.';
  if (state.fingerprint !== s.fingerprint) return 'The market changed after the AI review. Run the review again.';
  if (!state.review.ready) return 'Every AI review score must be 7 or more. Fix what the review says, then run it again.';
  return null;
}

/** What an AI review or the creator's tick covers: the text, the source, both deadlines and "Result known from". */
export function reviewFingerprint(f: MarketFormData): string {
  return JSON.stringify([
    f.question,
    f.description,
    f.resolutionSource,
    f.deadlineDate,
    f.deadlineTime,
    f.resolutionDeadlineDate,
    f.resolutionDeadlineTime,
    f.decidesDate,
    f.decidesTime,
  ]);
}
