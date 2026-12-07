// The demo AI resolver (?source=mock): its voting key, and the receipt bodies the demo judge and the demo AI write, in
// the API's shapes (services/api venue/evidence.ts: POST /internal/receipts, served by GET /v1/evidence/receipts/:hash
// and GET /v1/ai/receipts/:hash). Shared by the demo venue (the seeded vote on the resolved Fed market) and the demo
// pots (mock/evidence.ts, the votes it casts live). On devnet the key is VITE_AI_VOTER and services/keeper votes; the
// demo uses the same key when it is set.
import { sha256 } from '@noble/hashes/sha256';
import { AI_VOTER } from '../config';
import { seededAddress } from './fixtures';

export const MOCK_AI_VOTER = AI_VOTER || seededAddress(5301);

/** Where a vote's evidence string points: the API's vote receipts (GET /v1/ai/receipts/:hash). */
export const AI_RECEIPT_BASE = 'https://veiledmarkets.xyz/v1/ai/receipts/';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** A receipt's hash: sha256 of its JSON, as the agent loop keys the receipts it posts. */
export const receiptHash = (r: unknown): string => hex(sha256(new TextEncoder().encode(JSON.stringify(r))));

/** A source the model read: its URL, the sha256 of what it fetched (null when the fetch failed), and when (ISO). */
export interface ReceiptSource {
  url: string;
  sha256: string | null;
  fetchedAt: string;
  error?: string;
}

const PROMPT = (s: string) => [hex(sha256(new TextEncoder().encode(`demo prompt: ${s}`)))];
const sourcesOf = (urls: readonly string[], at: number): ReceiptSource[] =>
  urls.map((url) => ({ url, sha256: hex(sha256(new TextEncoder().encode(`${url}@${at}`))), fetchedAt: new Date(at * 1000).toISOString() }));

/** A judge receipt body (`receipt` of GET /v1/evidence/receipts/:hash once its pot's cutoff passed). */
export function judgeReceiptBody(o: {
  market: string;
  index: number;
  verdict: number;
  pRefresh: number[];
  pAfter: number[];
  duplicateOf?: number | null;
  contentStatus: 'ok' | 'missing';
  sources: readonly string[];
  refreshReasoning: string;
  itemReasoning: string | null;
  at: number;
  revealAt: number;
}) {
  return {
    v: 1 as const,
    kind: 'evidence' as const,
    market: o.market,
    index: o.index,
    model: 'demo',
    promptSha256: PROMPT('judge'),
    sources: sourcesOf(o.sources, o.at),
    answer: {
      verdict: o.verdict,
      pRefresh: o.pRefresh,
      pAfter: o.pAfter,
      duplicateOf: o.duplicateOf ?? null,
      contentStatus: o.contentStatus,
      refresh: { reasoning: o.refreshReasoning },
      item: o.itemReasoning === null ? null : { reasoning: o.itemReasoning },
    },
    revealAt: o.revealAt,
  };
}

/** A vote receipt body (`receipt` of GET /v1/ai/receipts/:hash). */
/** What a demo vote rests on, as a live receipt gives it since 7 Dec 2026 (the quote, the final time, two readings). */
export interface MockVoteBasis {
  sourceShows: string;
  quote: string;
  /** ISO 8601 UTC. */
  finalAt: string;
}

export function voteReceiptBody(o: {
  market: string; outcome: number; confidence: number; reasoning: string; sources: readonly string[]; at: number; basis?: MockVoteBasis;
}) {
  return {
    v: 1 as const,
    kind: 'vote' as const,
    market: o.market,
    model: 'demo',
    promptSha256: PROMPT('vote'),
    sources: sourcesOf(o.sources, o.at),
    answer: { outcome: o.outcome, confidence: o.confidence, reasoning: o.reasoning, ...(o.basis ?? {}) },
    // The keeper casts on a second reading ten minutes after the first.
    ...(o.basis ? { firstReading: { at: o.at - 600, outcome: o.outcome, sources: sourcesOf(o.sources, o.at - 600) } } : {}),
    revealAt: o.at,
  };
}

/** The AI's vote receipt on the seeded, resolved Fed market (outcome 2, No), written when it voted. */
export function fedVoteReceipt(marketId: string, at: number) {
  const body = voteReceiptBody({
    market: marketId,
    outcome: 2,
    confidence: 0.97,
    reasoning: 'The FOMC statement of 9 December 2026 keeps the target range unchanged. Both evidence items pointed the same way.',
    sources: ['https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', 'https://www.federalreserve.gov/newsevents/pressreleases.htm'],
    at,
    basis: {
      sourceShows: 'FOMC statement: the target range is unchanged.',
      quote: 'the Committee decided to maintain the target range for the federal funds rate',
      // The statement came out two hours before the vote, on the hour.
      finalAt: new Date(Math.floor((at - 7_200) / 3_600) * 3_600_000).toISOString(),
    },
  });
  return { hash: receiptHash(body), body };
}
