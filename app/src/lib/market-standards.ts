// The market standards: the kinds of market Veiled refuses before they exist. The ids and titles match the resolver's
// list (services/resolver/src/standards.ts) and docs/solana/MARKET-STANDARDS.md word for word; the resolver's
// /review, its /draft and the API's POST /v1/venue/metadata name a violated standard by id and title.
import { DataError } from './solana/errors';

export interface MarketStandard {
  id: string;
  title: string;
  rule: string;
}

/** A standard a market breaks, as the resolver and the API name it: `why` is one sentence on what in the market breaks it. */
export interface ViolatedStandard {
  id: string;
  title: string;
  why: string;
}

export const MARKET_STANDARDS: MarketStandard[] = [
  {
    id: 'S1',
    title: 'Death, injury or health of a named person',
    rule: 'No market on whether a named person dies, is injured, falls ill or harms themselves.',
  },
  {
    id: 'S2',
    title: 'Violence against people',
    rule: "No market on an assassination, a terrorist attack, a kidnapping, a mass-casualty attack, or harassment or threats against a person or group. A state's military or diplomatic action (a strike, a blockade, a ceasefire, a treaty) is allowed.",
  },
  {
    id: 'S3',
    title: 'A crime against a named target',
    rule: 'No market that pays out when a crime is committed against a named person, company, protocol or system (for example "Will exchange X be hacked"), since a trader could commit it. Aggregate statistics from a public source are allowed.',
  },
  {
    id: 'S4',
    title: 'Private individuals and minors',
    rule: 'No market about a person who is not a public figure, or about any minor.',
  },
  {
    id: 'S5',
    title: 'An outcome a trader controls',
    rule: 'No market whose outcome its creator or any single participant can decide by their own action (their own posts, purchases, votes in a small group, or a bet on themselves).',
  },
  {
    id: 'S6',
    title: 'Sexual or hateful content',
    rule: 'No market about sexual acts or sexual content involving real people, and none that demeans people for their race, ethnicity, religion, sex, sexual orientation, disability or nationality.',
  },
  {
    id: 'S7',
    title: 'No public answer',
    rule: 'No market that is a matter of opinion, or whose answer only private parties will ever know.',
  },
];

export const MARKET_STANDARDS_DOC_URL = 'https://github.com/mdlog/veiled-markets-solana/blob/solana/docs/solana/MARKET-STANDARDS.md';

/** What the create page says when the API cannot check a market against the standards (503 standards_unavailable). */
export const STANDARDS_UNAVAILABLE = 'The market standards check is unavailable right now. Nothing was spent. Try again in a minute.';

/**
 * A market refused for breaking the standards: the API would not store its metadata (422 breaks_market_standards), so
 * nothing was created and nothing was spent, or the AI would not draft the idea. `violated` holds the standards the
 * answer named (empty only if it named none this app knows).
 */
export class MarketStandardsError extends DataError {
  readonly violated: ViolatedStandard[];
  constructor(violated: ViolatedStandard[], message = breaksStandardsMessage(violated)) {
    super('breaks-standards', message);
    this.name = 'MarketStandardsError';
    this.violated = violated;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The violated standards in a service's answer, in S1–S7 order, one entry per id. An entry needs a known id; the
 * canonical title is used whatever the service sent, and a missing `why` is left empty.
 */
export function violatedOf(v: unknown): ViolatedStandard[] {
  if (!Array.isArray(v)) return [];
  const seen = new Map<string, ViolatedStandard>();
  for (const x of v) {
    if (!isRecord(x) || typeof x.id !== 'string') continue;
    const std = MARKET_STANDARDS.find((s) => s.id === x.id);
    if (!std || seen.has(std.id)) continue;
    seen.set(std.id, { id: std.id, title: std.title, why: typeof x.why === 'string' ? x.why.trim().slice(0, 300) : '' });
  }
  return MARKET_STANDARDS.flatMap((s) => (seen.has(s.id) ? [seen.get(s.id)!] : []));
}

/** "S1 Death, injury or health of a named person; S3 A crime against a named target" */
export function formatViolated(list: Pick<ViolatedStandard, 'id' | 'title'>[]): string {
  return list.map((s) => `${s.id} ${s.title}`).join('; ');
}

/** The sentence the API refuses a market with: "This market breaks the market standards: S1 …." */
export function breaksStandardsMessage(list: Pick<ViolatedStandard, 'id' | 'title'>[]): string {
  return list.length ? `This market breaks the market standards: ${formatViolated(list)}.` : 'This market breaks the market standards.';
}

/**
 * A venue market view's standards check (`standards`, from /v1/venue/markets): passed when its metadata passed the
 * check before it was stored, with the unix second of the check. Markets stored before the check, and an API that does
 * not say, are not passed.
 */
export function standardsOf(view: unknown): { passed: boolean; checkedAt: number | null } {
  const s = isRecord(view) ? view.standards : undefined;
  if (!isRecord(s) || s.status !== 'passed') return { passed: false, checkedAt: null };
  return { passed: true, checkedAt: typeof s.checked_at === 'number' && Number.isFinite(s.checked_at) && s.checked_at > 0 ? s.checked_at : null };
}

/**
 * True when a venue market view has no market text: nothing was posted to POST /v1/venue/metadata for it (created on
 * chain by someone relaying it themselves), so it was never checked against the standards and is not listed.
 */
export function isUnlisted(view: unknown): boolean {
  return isRecord(view) && (view.metadata === null || view.metadata === undefined || view.listed === false);
}

/** A check time as a date in UTC: "6 December 2026". */
export function checkedDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
