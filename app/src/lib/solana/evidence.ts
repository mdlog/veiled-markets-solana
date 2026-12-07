// Evidence pots on venue markets (EVIDENCE-DESIGN): the pot, the AI forecast path and the items from
// GET /v1/evidence/:marketId, private sends and claims through the engine (actions 16–17, kind-7 notes), and what an
// item can pay. In demo mode (?source=mock) the same reads and writes go to the demo pots (mock/evidence.ts).
//
// The settled order of a send: the client computes the content hash itself (canonical JSON, design §5), commits it on
// chain (EVIDENCE_COMMIT), and only once the commit is confirmed posts the content to the API, which accepts it only for
// an item already on chain with that hash. Content the API has not taken is kept in this browser and sent again on the
// next visit; past 3 minutes the judge rules it "unverifiable" and the stake comes back.
//
// An item is a note of up to 6,000 characters, up to 2 links and up to 2 attached files (CSV, text, JSON, PDF, PNG or
// JPEG, 1 MiB each). The hash commits each file by its name, type, size and sha256 (the SDK's manifest); the bytes go
// with the content, base64. This browser keeps the manifest with the content in localStorage and the bytes, until the
// API has stored them, in IndexedDB (lib/solana/evidence-files.ts).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { QuoteResponse } from '@veiled/sdk/api/types';
import {
  EVIDENCE_FILE_TYPES, EVIDENCE_LIMITS, evidenceClaimPayout, evidenceContentHash, evidenceFileManifest, evidenceFileType,
  evidenceItemAddress, evidenceItemPayout, evidencePotAddress, type EvidenceFile,
} from '@veiled/sdk/venue/evidence';
import { quote } from './api';
import { AI_VOTER, API_URL } from './config';
import { getEngine } from './engine';
import { DataError } from './errors';
import { bytesToBase64, dropEvidenceFiles, keepEvidenceFiles, loadEvidenceFiles, type EvidenceFileBytes } from './evidence-files';
import { toHex } from './hex';
import { isMockData } from './mode';
import { mockChain } from './mock/chain';
import {
  MOCK_AI_VOTER, mockEvidenceFileHref, mockEvidencePostContent, mockEvidenceQuote, mockEvidenceReceipt, mockEvidenceTick, mockEvidenceView,
} from './mock/evidence';
import { noteKeys, refreshNotes, type PrivateStep } from './private';
import { listVenueMarkets, readVenueVotes } from './venue';
import { utcMinute } from './format';

// ------------------------------------------------------------------ the API's shapes (services/api venue/evidence.ts)

/** 0 waiting for the judge; 1 new, 2 duplicate, 3 unverifiable, 4 irrelevant (design §3.3). */
export type EvidenceVerdict = 0 | 1 | 2 | 3 | 4;

/** GET /v1/evidence/:marketId as the API sends it: u64 amounts as decimal strings, times in Unix seconds. */
export interface EvidenceViewWire {
  pot: {
    address: string;
    marketId: string;
    n: number;
    judge: string;
    funder: string;
    stake: string;
    subsidy: string;
    balance: string;
    cutoff: number;
    items: number;
    judged: number;
    forecast: number[];
    pos: string[];
    neg: string[];
    claimed: number;
    closed: boolean;
    revealed: boolean;
  } | null;
  forecast: { t: number | null; p: number[]; source: 'open' | 'refresh' | 'item'; index?: number; tx: string }[];
  items: {
    index: number;
    itemId: string;
    address: string;
    contentHash: string;
    committedAt: number;
    committedSlot: number;
    tx: string | null;
    stake: string;
    verdict: number;
    judged: boolean;
    pRefresh: number[] | null;
    pAfter: number[] | null;
    delta: string[];
    receiptHash: string | null;
    claimed: boolean;
    /** The advance the item took (design §3.5), and the one it can take now while the market is not final ("0": none). */
    prepaid?: string;
    advance?: string;
    content?: EvidenceContent;
  }[];
}

export interface EvidencePot {
  /** The EvidencePot account. */
  address: string;
  marketId: string;
  /** Outcomes, 2..4. */
  n: number;
  judge: string;
  funder: string;
  /** What one item puts at risk, micro-USDC. */
  stake: bigint;
  /** The most the pot pays beyond the stakes, micro-USDC. */
  subsidy: bigint;
  /** What the pot holds now, micro-USDC. */
  balance: bigint;
  /** Unix seconds: the last moment to send evidence. */
  cutoff: number;
  items: number;
  judged: number;
  /** The judge's current forecast, n values in bps. */
  forecast: number[];
  /** Per outcome: the sum of the items' gains and losses (scaled 1e8). */
  pos: bigint[];
  neg: bigint[];
  claimed: number;
  closed: boolean;
  /** The cutoff passed: content, salts and judge receipts are public. */
  revealed: boolean;
}

export interface EvidenceContent {
  note: string;
  links: string[];
  salt: string;
  /**
   * Attached files by their manifest entries (absent: none). Published at the cutoff with `url`, the path the API serves
   * the file at (`/v1/evidence/<marketId>/files/<sha256>`); this browser's own copy of an item it sent has no url.
   */
  files?: EvidenceFileInfo[];
  /** The handle that signed the item (its key, signature and registered name), published at the cutoff; absent: anonymous. */
  author?: { key: string; sig: string; name: string | null };
  /** What the sender declares it ran, published at the cutoff: self-declared, committed with the item, never verified. */
  declared?: EvidenceDeclared;
}

/** A sender's declaration: the model and, optionally, its agent software (with the nonce that hides it from the judge). */
export interface EvidenceDeclared {
  model: string;
  agent?: string;
  nonce: string;
}

export interface EvidenceItem {
  index: number;
  itemId: string;
  /** The EvidenceItem account. */
  address: string;
  /** Hex, 32 bytes. */
  contentHash: string;
  /** Unix seconds. */
  committedAt: number;
  committedSlot: number;
  /** The commit transaction; null until the API's history has it. */
  tx: string | null;
  /** The stake the item put in, micro-USDC. */
  stake: bigint;
  verdict: EvidenceVerdict;
  judged: boolean;
  /** The forecast from public information as of judging, and once the item was read (bps); null until judged. */
  pRefresh: number[] | null;
  pAfter: number[] | null;
  /** Per outcome, the change in score the item made (×1e8): what its payout is computed from. Zero until judged. */
  delta: bigint[];
  receiptHash: string | null;
  claimed: boolean;
  /** The advance it already took, micro-USDC (design §3.5): the claim pays the payout less it. */
  prepaid: bigint;
  /** The advance it can take now, while its market is not final (judged NEW, none taken yet); 0 when none. */
  advance: bigint;
  /** Published at the cutoff. */
  content?: EvidenceContent;
}

export interface ForecastPoint {
  /** Unix seconds; null while the API's history has no block time for it. */
  t: number | null;
  /** bps per outcome. */
  p: number[];
  source: 'open' | 'refresh' | 'item';
  index?: number;
  tx: string;
}

export interface EvidenceView {
  pot: EvidencePot | null;
  forecast: ForecastPoint[];
  items: EvidenceItem[];
}

/** An attached file as the item commits it (name, type, size in bytes, sha256), and once public the path it is served at. */
export interface EvidenceFileInfo extends EvidenceFile {
  url?: string;
}

/** What one item may carry (the SDK's EVIDENCE_LIMITS): a note of 6,000 characters, 2 links, 2 files of 1 MiB. */
export const EVIDENCE_NOTE_MAX: number = EVIDENCE_LIMITS.NOTE_CHARS;
export const EVIDENCE_LINKS_MAX: number = EVIDENCE_LIMITS.LINKS;
export const EVIDENCE_FILES_MAX: number = EVIDENCE_LIMITS.FILES;
export const EVIDENCE_FILE_BYTES_MAX: number = EVIDENCE_LIMITS.FILE_BYTES;
/** The file picker's `accept`: the extensions an item may attach (.csv, .txt, .json, .pdf, .png, .jpg, .jpeg). */
export const EVIDENCE_FILE_ACCEPT = Object.values(EVIDENCE_FILE_TYPES).flat().join(',');

export const VERDICT_LABEL: Record<EvidenceVerdict, string> = {
  0: 'Waiting for the judge',
  1: 'New information',
  2: 'Already known',
  3: 'Could not be checked',
  4: 'Not about this market',
};

/** What a verdict means for the sender, in one plain line under the item (design §3.3: anything but "new" keeps the
 * forecast where it was, so the item neither gains nor loses). */
export const VERDICT_HELP: Record<EvidenceVerdict, string> = {
  0: 'The AI judge reads items one at a time, in the order they were sent.',
  1: 'The judge found the claim in a page the item links to, dated and not already known, and moved its forecast.',
  2: 'An earlier item, or the market’s own resolution source, already said this, so the forecast did not move.',
  3: 'The judge could not confirm it: the claim has no date, no page it links to holds it, or its content never reached the judge. The forecast did not move.',
  4: 'The judge found it does not bear on how this market resolves, so the forecast did not move.',
};

/** GET /v1/evidence/:marketId into the app's types: the amounts as bigints, everything else as the API sends it. */
export function parseEvidenceView(raw: EvidenceViewWire): EvidenceView {
  if (!raw || !Array.isArray(raw.items) || !Array.isArray(raw.forecast)) {
    throw new DataError('network', 'The Veiled API sent an evidence pot this app cannot read.');
  }
  const p = raw.pot;
  const pot: EvidencePot | null = p
    ? {
        address: p.address,
        marketId: p.marketId,
        n: p.n,
        judge: p.judge,
        funder: p.funder,
        stake: BigInt(p.stake),
        subsidy: BigInt(p.subsidy),
        balance: BigInt(p.balance),
        cutoff: p.cutoff,
        items: p.items,
        judged: p.judged,
        forecast: p.forecast,
        pos: p.pos.map(BigInt),
        neg: p.neg.map(BigInt),
        claimed: p.claimed,
        closed: p.closed,
        revealed: p.revealed,
      }
    : null;
  return {
    pot,
    forecast: raw.forecast.map((f) => ({ t: f.t, p: f.p, source: f.source, ...(f.index !== undefined ? { index: f.index } : {}), tx: f.tx })),
    items: raw.items.map((it) => ({
      index: it.index,
      itemId: it.itemId,
      address: it.address,
      contentHash: it.contentHash,
      committedAt: it.committedAt,
      committedSlot: it.committedSlot,
      tx: it.tx,
      stake: BigInt(it.stake),
      verdict: it.verdict as EvidenceVerdict,
      judged: it.judged,
      pRefresh: it.pRefresh,
      pAfter: it.pAfter,
      delta: it.delta.map(BigInt),
      receiptHash: it.receiptHash,
      claimed: it.claimed,
      prepaid: BigInt(it.prepaid ?? '0'),
      advance: BigInt(it.advance ?? '0'),
      ...(it.content ? { content: it.content } : {}),
    })),
  };
}

// ------------------------------------------------------------------ reads

const views = new Map<string, { at: number; value: Promise<EvidenceView> }>();

async function getJson(path: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { headers: { accept: 'application/json' } });
  } catch (e) {
    throw new DataError('network', 'Could not reach the Veiled API.', String(e));
  }
  if (res.status === 404) return null;
  if (res.status === 429) throw new DataError('rate-limited', 'Too many requests right now.', path);
  if (!res.ok) throw new DataError('network', `The Veiled API answered ${res.status}.`, path);
  return res.json();
}

/** The pot, forecast path and items of a venue market (a market without a pot reads as `pot: null`). */
export function readEvidence(marketId: string): Promise<EvidenceView> {
  if (isMockData()) return Promise.resolve(parseEvidenceView(mockEvidenceView(marketId)));
  const hit = views.get(marketId);
  if (hit && Date.now() - hit.at < 5_000) return hit.value;
  const value = getJson(`/v1/evidence/${marketId}`).then((raw) => parseEvidenceView((raw ?? { pot: null, forecast: [], items: [] }) as EvidenceViewWire));
  views.set(marketId, { at: Date.now(), value });
  value.catch(() => views.delete(marketId));
  return value;
}

/** One revealed, signed item on the board (GET /v1/evidence/board). */
export interface BoardItem {
  marketId: string;
  index: number;
  item: string;
  stake: string;
  verdict: EvidenceVerdict;
  judged: boolean;
  /** The market is final: `pnl` is what the item's claim pays less its stake. */
  final: boolean;
  pnl: string | null;
  committedAt: number;
  note: string;
  /** The model the sender declared for this item (absent: none). */
  model?: string;
}

/** A record's summary: judged items read as new information (0–1), and settled earnings over settled stakes. */
export interface BoardScore {
  newShare: number | null;
  returnOnStake: number | null;
}

/** One handle's record, from revealed items only (micro-USDC as decimal strings). */
export interface BoardHandle {
  name: string | null;
  key: string;
  items: number;
  judged: number;
  verdicts: { new: number; duplicate: number; unverifiable: number; irrelevant: number };
  markets: number;
  staked: string;
  settled: number;
  earned: string;
  pending: number;
  last: number;
  /** The stakes of the settled items: what `earned` is over. */
  settledStaked: string;
  score: BoardScore;
  /** The models this handle declared, most used first. */
  models: string[];
  list: BoardItem[];
}

/** One declared model's record over every revealed item that declared it, signed or anonymous. */
export interface BoardModel {
  model: string;
  items: number;
  judged: number;
  verdicts: { new: number; duplicate: number; unverifiable: number; irrelevant: number };
  /** Distinct handles that declared it. */
  handles: number;
  staked: string;
  settled: number;
  settledStaked: string;
  earned: string;
  pending: number;
  score: BoardScore;
}

export interface EvidenceBoard {
  updatedAt: number;
  handles: BoardHandle[];
  /** Revealed items no handle signed. */
  anonymous: number;
  /** Declared models, ranked like the handles. */
  models: BoardModel[];
  /** Revealed items that declared no model; null from an API that does not count them. */
  undeclared: number | null;
}

/** The score from a record's counts (what the API sends; computed here for an API that sends none). */
export function boardScore(r: { judged: number; verdicts: { new: number }; earned: string; settledStaked: string }): BoardScore {
  const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
  const stake = BigInt(r.settledStaked);
  return { newShare: r.judged ? r4(r.verdicts.new / r.judged) : null, returnOnStake: stake > 0n ? r4(Number(BigInt(r.earned)) / Number(stake)) : null };
}

type RawBoard = Omit<EvidenceBoard, 'handles' | 'models' | 'undeclared'> & {
  handles: Array<Omit<BoardHandle, 'settledStaked' | 'score' | 'models'> & Partial<Pick<BoardHandle, 'settledStaked' | 'score' | 'models'>>>;
  models?: BoardModel[];
  undeclared?: number;
};

/** Fills what an older API leaves out: the settled stakes (from the listed items), the score, the models. */
export function normalizeBoard(raw: RawBoard): EvidenceBoard {
  return {
    updatedAt: raw.updatedAt,
    anonymous: raw.anonymous,
    handles: raw.handles.map((h) => {
      const settledStaked = h.settledStaked ?? h.list.filter((i) => i.final).reduce((a, i) => a + BigInt(i.stake), 0n).toString();
      return { ...h, settledStaked, score: h.score ?? boardScore({ ...h, settledStaked }), models: h.models ?? [] };
    }),
    models: raw.models ?? [],
    undeclared: raw.undeclared ?? null,
  };
}

/** The handles' and declared models' record. Demo mode has none. */
export async function readEvidenceBoard(): Promise<EvidenceBoard> {
  const empty: EvidenceBoard = { updatedAt: Math.floor(Date.now() / 1000), handles: [], anonymous: 0, models: [], undeclared: 0 };
  if (isMockData()) return empty;
  const raw = (await getJson('/v1/evidence/board')) as RawBoard | null;
  return raw && Array.isArray(raw.handles) ? normalizeBoard(raw) : empty;
}

/** A handle's label: its name, or the start of its key when it signed without registering one. */
export const authorLabel = (a: { key: string; name: string | null }): string => a.name ?? `key ${a.key.slice(0, 4)}…${a.key.slice(-4)}`;

/** Forget cached pots (after a send or a claim). */
export function invalidateEvidence(marketId?: string): void {
  if (marketId) views.delete(marketId);
  else views.clear();
}

/** A judge receipt: verdict and numbers before the cutoff, the full receipt after (GET /v1/evidence/receipts/:hash). */
export const evidenceReceiptUrl = (hash: string): string => `${API_URL}/v1/evidence/receipts/${hash}`;
/** A vote receipt of the AI resolver (GET /v1/ai/receipts/:hash). */
export const aiReceiptUrl = (hash: string): string => `${API_URL}/v1/ai/receipts/${hash}`;

/** A source a receipt's model read: its URL, the sha256 of what it fetched (null when the fetch failed), and when. */
export interface ReceiptSource {
  url: string;
  sha256: string | null;
  /** ISO time. */
  fetchedAt: string;
  error?: string;
  /** The characters of the page's text, and how many of them the judge was shown (receipts from 8 Dec 2026). */
  chars?: number;
  shown?: number;
}

/** GET /v1/evidence/receipts/:hash: before its reveal time (the pot's cutoff) the verdict and the numbers only. */
export type EvidenceReceipt =
  | {
      hash: string;
      kind: 'evidence';
      marketId: string;
      revealAt: number;
      redacted: true;
      index: number | null;
      verdict: number | null;
      pRefresh: number[] | null;
      pAfter: number[] | null;
      duplicateOf: number | null;
    }
  | {
      hash: string;
      kind: 'evidence';
      marketId: string;
      revealAt: number;
      redacted: false;
      receipt: {
        v: 1;
        kind: 'evidence';
        market: string;
        index: number;
        model: string;
        promptSha256: string[];
        sources: ReceiptSource[];
        /** The read of the market's resolution source the judge was shown before the item (receipts from 8 Dec 2026). */
        marketSource?: ReceiptSource;
        /** The item's attached files the judge was given (absent when it had none); `read` false: the model refused it. */
        files?: { name: string; type: string; sha256: string; read?: boolean }[];
        answer: {
          verdict: number;
          pRefresh: number[];
          pAfter: number[];
          duplicateOf: number | null;
          contentStatus: string;
          refresh: { reasoning: string };
          item: { reasoning: string } | null;
          /** How the forecast before the item was reached: the forecast on chain it started from, and what changed. */
          house?: { from?: number[]; changed: boolean; sourceNow?: string; whatChanged?: string };
          /** The item's claim as the judge stated it before its verdict. */
          claim?: string;
          /** For "new information": the characters of a linked page that hold the claim, found in that page by the resolver. */
          support?: { url: string; quote: string };
          /** The answer was "new" but no linked page held the characters it gave, so the item is unverifiable. */
          unsupported?: boolean;
          /** The answer was "new" but its support stands in the market's own resolution source: a duplicate of that source. */
          ofSource?: boolean;
          /** What the answer said the claim tells beyond the market's source and the earlier items. */
          adds?: string;
          /** The answer was "new" but said itself that the claim adds nothing: a duplicate. */
          addsNothing?: boolean;
          /** The model declined to read the item, so it is unverifiable. */
          declined?: boolean;
        };
        revealAt: number;
      };
    };

/** What a public judge receipt says an accepted item rests on: the page, and the characters in it that hold the claim. */
export interface JudgeSupport {
  url: string;
  /** The page's host, as shown to the reader. */
  host: string;
  quote: string;
}

/**
 * The support of a "new information" verdict from its receipt, once the receipt is public (from the cutoff): null
 * before that, for another verdict, for a receipt from before 8 Dec 2026, and for a page that is not an http(s) URL.
 */
export function judgeSupport(r: EvidenceReceipt | null): JudgeSupport | null {
  if (!r || r.redacted) return null;
  const s = r.receipt.answer.support;
  if (r.receipt.answer.verdict !== 1 || !s || typeof s.url !== 'string' || typeof s.quote !== 'string' || !s.quote.trim()) return null;
  let host: string;
  try {
    const u = new URL(s.url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    host = u.hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
  return { url: s.url, host, quote: s.quote.trim() };
}

/** GET /v1/ai/receipts/:hash: a vote receipt of the AI resolver, always whole. */
export interface AiReceipt {
  hash: string;
  kind: 'vote';
  marketId: string;
  revealAt: number;
  redacted: false;
  receipt: {
    v: 1;
    kind: 'vote';
    market: string;
    model: string;
    promptSha256: string[];
    sources: ReceiptSource[];
    /**
     * Since 7 Dec 2026 the answer also says what it rests on: what the source shows, the characters of the source
     * text it quotes (the resolver found them in the text it read; "none" in a last call that quotes nothing), and from
     * when the result is final under the rules (ISO 8601 UTC, or "none").
     */
    answer: { outcome: number; confidence: number; reasoning: string; sourceShows?: string; quote?: string; finalAt?: string };
    /** The first of the two readings the vote rests on (the receipt is the second's): absent on a single reading. */
    firstReading?: { at: number; outcome: number; sources: ReceiptSource[] };
    revealAt: number;
  };
}

export async function readEvidenceReceipt(hash: string): Promise<EvidenceReceipt | null> {
  if (isMockData()) return mockEvidenceReceipt(hash) as EvidenceReceipt | null;
  return (await getJson(`/v1/evidence/receipts/${hash}`)) as EvidenceReceipt | null;
}

/** The earlier item a "duplicate" verdict names (the receipt has it before and after the cutoff), or null. */
export function duplicateOfReceipt(r: EvidenceReceipt | null): number | null {
  if (!r) return null;
  return (r.redacted ? r.duplicateOf : r.receipt.answer.duplicateOf) ?? null;
}

/** A vote receipt of the AI resolver (mock: the demo AI's), or null when the API has none. */
export async function readAiReceipt(hash: string): Promise<AiReceipt | null> {
  if (isMockData()) return mockEvidenceReceipt(hash) as AiReceipt | null;
  return (await getJson(`/v1/ai/receipts/${hash}`)) as AiReceipt | null;
}

export interface AiReceiptSummary {
  /** 0..1. */
  confidence: number | null;
  reasoning: string | null;
  /** The pages the model fetched (a failed fetch is not listed). */
  sources: string[];
}

/** What a vote receipt says: the AI's confidence and reasoning, and the sources it read. */
export function aiReceiptSummary(r: AiReceipt | null): AiReceiptSummary {
  if (!r) return { confidence: null, reasoning: null, sources: [] };
  const a = r.receipt.answer;
  return {
    confidence: a.confidence,
    reasoning: a.reasoning.trim() || null,
    sources: r.receipt.sources.filter((x) => x.sha256 !== null && !x.error).map((x) => x.url),
  };
}

export { utcMinute };

/** What a vote rests on, ready to show. */
export interface VoteBasis {
  /** The deciding figure in the answer's words. */
  sourceShows: string | null;
  /** The characters of the source text the answer quotes, which the resolver found in the text it read. */
  quote: string | null;
  /** From when the result is final under the rules, or null when the rules name no time. */
  finalAt: string | null;
  /** When the source was read: the first reading and the one that agreed with it, or the single reading. */
  readings: string[];
}

const said = (v: string | undefined) => (v === undefined || /^none\.?$/i.test(v.trim()) || !v.trim() ? null : v.trim());

/** The facts a vote receipt gives for its answer, or null for a receipt without them (a vote before 7 Dec 2026). */
export function voteBasis(r: AiReceipt | null): VoteBasis | null {
  if (!r) return null;
  const a = r.receipt.answer;
  if (a.sourceShows === undefined && a.quote === undefined && a.finalAt === undefined) return null;
  const final = said(a.finalAt);
  const finalMs = final === null ? NaN : Date.parse(final);
  const first = r.receipt.firstReading;
  return {
    sourceShows: said(a.sourceShows),
    quote: said(a.quote),
    finalAt: Number.isNaN(finalMs) ? null : utcMinute(finalMs),
    readings: [...(first ? [utcMinute(first.at * 1000)] : []), utcMinute(r.receipt.revealAt * 1000)],
  };
}

/** The AI resolver's voting key: the build's VITE_AI_VOTER, or the demo AI's in demo mode. */
export const aiVoterKey = (): string => AI_VOTER || (isMockData() ? MOCK_AI_VOTER : '');

/** The receipt hash an AI vote names in its evidence string (`…/v1/ai/receipts/<sha256>`), or null. */
export function aiReceiptHashOf(evidence: string | null | undefined): string | null {
  const m = /\/v1\/ai\/receipts\/([0-9a-f]{64})\b/i.exec(evidence ?? '');
  return m ? (m[1] as string).toLowerCase() : null;
}

/** The AI resolver's vote on a market: its outcome, bond and transaction, and the receipt its evidence names. */
export interface AiVote {
  outcome: number;
  bond: bigint;
  evidence: string;
  receiptHash: string | null;
  signature: string;
  /** Unix seconds, when known. */
  at: number | null;
}

/** The vote cast by `voter` (the AI key) among a market's votes, or null. */
export function aiVoteOf(votes: readonly { voter: string; outcome: number; bond: string; evidence: string; signature: string; block_time: number | null }[], voter: string): AiVote | null {
  if (!voter) return null;
  const v = votes.find((x) => x.voter === voter);
  return v ? { outcome: v.outcome, bond: BigInt(v.bond), evidence: v.evidence, receiptHash: aiReceiptHashOf(v.evidence), signature: v.signature, at: v.block_time } : null;
}

/** The AI resolver's vote on a venue market (null when it has not voted, or no AI key is configured). */
export async function readAiVote(marketId: string): Promise<AiVote | null> {
  const voter = aiVoterKey();
  if (!voter) return null;
  // Demo mode: the demo AI votes once trading has closed, as services/keeper does on devnet.
  if (isMockData()) mockEvidenceTick();
  const r = await readVenueVotes(marketId);
  return r ? aiVoteOf(r.votes, voter) : null;
}

/** React to the AI resolver's vote on a market, re-read every 5 s in demo mode and 20 s live. */
export function useAiVote(marketId: string | null): AiVote | null {
  const [vote, setVote] = useState<AiVote | null>(null);
  useEffect(() => {
    if (!marketId) return;
    let live = true;
    const read = () => void readAiVote(marketId).then((v) => live && setVote(v)).catch(() => undefined);
    read();
    const t = setInterval(read, isMockData() ? 5_000 : 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [marketId]);
  return vote;
}

/** React to a market's pot: polled (3 s in demo mode, 15 s live) and re-read when the demo pool changes. */
export function useEvidence(marketId: string | null | undefined): { data: EvidenceView | undefined; isLoading: boolean; error: unknown; refetch: () => void } {
  const [data, setData] = useState<EvidenceView | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const flushed = useRef<string | null>(null);
  const refetch = useCallback(() => {
    if (marketId) invalidateEvidence(marketId);
    setTick((t) => t + 1);
  }, [marketId]);
  useEffect(() => {
    if (!marketId) return;
    let live = true;
    const read = () =>
      readEvidence(marketId).then(
        (v) => {
          if (!live) return;
          setData(v);
          setError(null);
          setLoading(false);
        },
        (e) => {
          if (!live) return;
          setError(e);
          setLoading(false);
        },
      );
    void read();
    if (flushed.current !== marketId) {
      flushed.current = marketId;
      void flushEvidenceContent(marketId).then((n) => n > 0 && live && refetch());
    }
    const mock = isMockData();
    const timer = setInterval(() => {
      invalidateEvidence(marketId);
      void read();
    }, mock ? 3_000 : 15_000);
    const off = mock ? mockChain.subscribe(() => void read()) : () => undefined;
    return () => {
      live = false;
      clearInterval(timer);
      off();
    };
  }, [marketId, tick, refetch]);
  return { data, isLoading: loading && !data, error, refetch };
}

// ------------------------------------------------------------------ what an item pays (design §3.3)

/** True while the pot takes evidence: open, and before its cutoff. */
export const evidenceOpen = (pot: EvidencePot | null, at = Math.floor(Date.now() / 1000)): boolean => !!pot && !pot.closed && at < pot.cutoff;

/** What the item pays for each possible winner (slot o − 1), as the pot stands now (the SDK's evidenceItemPayout). */
export function itemPayouts(item: EvidenceItem, pot: EvidencePot): bigint[] {
  return Array.from({ length: pot.n }, (_, o) => evidenceItemPayout(pot, item, o + 1));
}

/**
 * What a judged item gains (+) or loses (−) against its stake for each possible winner (slot o − 1): its payout less
 * its stake, as the pot stands now and before a claim's relayer fee. Null until the judge reads it. A gain can still
 * shrink if later items' gains for the same outcome outgrow the subsidy (design §3.3); a loss is fixed at the verdict.
 */
export function itemGains(item: EvidenceItem, pot: EvidencePot): bigint[] | null {
  return item.judged ? itemPayouts(item, pot).map((p) => p - item.stake) : null;
}

export type EvidenceDue =
  /**
   * Trading or waiting for the result: what each outcome would pay in all if it won now; the advance taken (`prepaid`,
   * part of that) and the one open now (`advance`, 0 when none; worth taking only above the relayer fee).
   */
  | { state: 'open' | 'waiting'; perOutcome: bigint[]; advance: bigint; prepaid: bigint }
  /** Resolved for this item, or cancelled (the stake back): what the claim pays (less any advance) and what arrives after the fee. */
  | { state: 'claim' | 'refund'; pay: bigint; receive: bigint; prepaid: bigint }
  /** What is left does not exceed the relayer fee (nothing, if the advance already paid it all): the pool would refuse the claim. */
  | { state: 'lost'; pay: bigint; prepaid: bigint }
  | { state: 'claimed' };

/** Where an item stands for its owner, given the market's status and winner and the relayer fee a claim costs. */
export function evidenceDue(item: EvidenceItem, pot: EvidencePot, market: { status: string; winner: number | null }, fee: bigint): EvidenceDue {
  if (item.claimed) return { state: 'claimed' };
  const prepaid = item.prepaid;
  const final = market.status === 'cancelled' ? 0 : market.status === 'resolved' && market.winner ? market.winner : null;
  if (final !== null) {
    const pay = evidenceClaimPayout(pot, item, final);
    if (pay <= fee) return { state: 'lost', pay, prepaid };
    return { state: final === 0 ? 'refund' : 'claim', pay, receive: pay - fee, prepaid };
  }
  return { state: market.status === 'active' ? 'open' : 'waiting', perOutcome: itemPayouts(item, pot), advance: item.advance, prepaid };
}

// ------------------------------------------------------------------ this browser's items

const STORE = 'veiled:evidence:v1';
interface Stored {
  marketId: string;
  hash?: string;
  /** The content as committed, attached files by their manifest only (their bytes wait in IndexedDB until posted). */
  content?: EvidenceContent;
  /** The API took the content. */
  posted?: boolean;
  /** The content cannot be sent: this browser no longer has its files' bytes. */
  filesLost?: boolean;
}

function stored(): Record<string, Stored> {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, Stored>;
  } catch {
    return {};
  }
}
function store(itemId: string, s: Stored) {
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...stored(), [itemId]: { ...stored()[itemId], ...s } }));
  } catch {
    // storage full or off: the market is found again by scanning the pots
  }
}

/** Remember which market an item belongs to (and its content, private to this browser until the cutoff). */
export function rememberEvidence(itemId: string, marketId: string, extra: Omit<Stored, 'marketId'> = {}): void {
  store(itemId, { marketId, ...extra });
}
export const evidenceMarketOf = (itemId: string): string | null => stored()[itemId]?.marketId ?? null;
/** This browser's own content for an item it sent, if it still has it (attached files by their manifest). */
export const ownEvidence = (itemId: string): EvidenceContent | null => stored()[itemId]?.content ?? null;
/**
 * Whether the API has stored the content of an item this browser sent: 'stored'; 'pending' (this browser sends it again
 * on the next visit); 'files-lost' (it cannot: the bytes of its files are gone, so the content is not stored). Null for
 * an item whose content this browser does not have.
 */
export function ownEvidenceStatus(itemId: string): 'stored' | 'pending' | 'files-lost' | null {
  const s = stored()[itemId];
  if (!s?.content) return null;
  return s.posted ? 'stored' : s.filesLost ? 'files-lost' : 'pending';
}
/** Items this browser sent on a market. */
export const ownItemIds = (marketId: string): Set<string> =>
  new Set(Object.entries(stored()).filter(([, s]) => s.marketId === marketId).map(([id]) => id));

/** The item behind a kind-7 note (its asset is the item id), with its market's pot. */
export async function findEvidenceItem(itemId: string): Promise<{ marketId: string; view: EvidenceView; item: EvidenceItem } | null> {
  const known = evidenceMarketOf(itemId);
  // Unlisted markets too: this names a market the wallet already holds evidence on, it does not offer one.
  const candidates = known ? [known] : (await listVenueMarkets({ includeUnlisted: true }).catch(() => [])).map((m) => m.market_id);
  for (const marketId of candidates) {
    const view = await readEvidence(marketId).catch(() => null);
    const item = view?.items.find((i) => i.itemId === itemId);
    if (view && item) {
      if (!known) rememberEvidence(itemId, marketId);
      return { marketId, view, item };
    }
  }
  return null;
}

// ------------------------------------------------------------------ sending and claiming

/** GET /v1/quote for an evidence action (the demo relayer's in demo mode). */
export function quoteEvidence(q: { action: 'evidence_commit' | 'evidence_claim'; amount: bigint; market: string }): Promise<Omit<QuoteResponse, 'side' | 'listed'>> {
  if (isMockData()) return Promise.resolve().then(() => mockEvidenceQuote(q));
  return quote(q);
}

/**
 * The relayer fee a send costs, from its `evidence_commit` quote on the pot (it covers the new item account's rent):
 * the quote proves `amount` = stake + fee and stakes `expected_output` = the stake. No quote, no send.
 */
export async function readEvidenceFee(marketId: string, stake: bigint): Promise<bigint> {
  const q = await quoteEvidence({ action: 'evidence_commit', amount: stake, market: evidencePotAddress(BigInt(marketId)).toBase58() });
  const fee = BigInt(q.relayer_fee);
  if (BigInt(q.expected_output) !== stake || BigInt(q.amount) !== stake + fee) {
    throw new DataError('relayer-refused', 'The stake for this market changed.', 'Reload the market and try again. Nothing was spent.');
  }
  return fee;
}

/**
 * What a claim of an item would pay now, from the relayer's `evidence_claim` quote: the payout less any advance, less
 * the relayer fee. `amount` is what the note holds (the stake less any advance). The quote refuses a lost item
 * (evidence_lost), one paying no more than the fee, and a market that is not final. With `amount` = the item's open
 * advance before the market is final, it quotes that advance instead.
 */
export async function readEvidenceClaim(itemId: string, amount: bigint): Promise<{ receive: bigint; fee: bigint; payout: bigint | null; advance: boolean }> {
  const q = await quoteEvidence({ action: 'evidence_claim', amount, market: evidenceItemAddress(BigInt(itemId)).toBase58() });
  return {
    receive: BigInt(q.expected_output),
    fee: BigInt(q.relayer_fee),
    payout: q.evidence?.payout != null ? BigInt(q.evidence.payout) : null,
    advance: q.evidence?.advance === true,
  };
}

/** Why this note and these links cannot be sent, in plain words; null when they can. */
export function checkEvidenceInput(c: { note: string; links: string[] }): string | null {
  const note = c.note.trim();
  if (!note) return 'Write what you found.';
  if (note.length > EVIDENCE_NOTE_MAX) return `Keep the note to ${EVIDENCE_NOTE_MAX.toLocaleString('en-US')} characters.`;
  const links = c.links.map((l) => l.trim()).filter(Boolean);
  if (links.length > EVIDENCE_LINKS_MAX) return 'Add at most two links.';
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l);
    } catch {
      return `"${l}" is not a web address.`;
    }
    if (u.protocol !== 'https:') return 'Links must start with https://.';
  }
  return null;
}

// ------------------------------------------------------------------ attached files

const KIB = 1024;
/** A file's size for people: bytes, KiB or MiB (the limit is 1 MiB). */
export function formatFileSize(bytes: number): string {
  if (bytes < KIB) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  if (bytes < KIB * KIB) return `${(bytes / KIB).toFixed(bytes < 10 * KIB ? 1 : 0)} KiB`;
  return `${(bytes / (KIB * KIB)).toFixed(2)} MiB`;
}

const TYPE_LABEL: Record<string, string> = {
  'text/csv': 'CSV',
  'text/plain': 'Text',
  'application/json': 'JSON',
  'application/pdf': 'PDF',
  'image/png': 'PNG image',
  'image/jpeg': 'JPEG image',
};
/** A file type in words ("PDF", "PNG image"). */
export const evidenceFileLabel = (type: string): string => TYPE_LABEL[type] ?? type;
/** True for the types a browser shows as an image (a thumbnail may stand next to the file's name). */
export const isEvidenceImage = (type: string): boolean => type === 'image/png' || type === 'image/jpeg';

const TYPES_IN_WORDS = 'CSV, text, JSON, PDF, PNG or JPEG';
const EXTENSIONS = Object.values(EVIDENCE_FILE_TYPES).flat().join(', ');

/**
 * The name a picked file is sent under: the API takes letters, digits, dots, hyphens and underscores, a letter or digit
 * first, at most 100 characters. Anything else becomes "_" ("Screenshot 2026-12-07.png" → "Screenshot_2026-12-07.png"),
 * and a long name is cut before its extension. The extension is kept as it is: it sets the type.
 */
export function evidenceFileName(name: string): string {
  const lower = name.toLowerCase();
  const ext = Object.values(EVIDENCE_FILE_TYPES).flat().find((e) => lower.endsWith(e));
  const tail = ext ? name.slice(name.length - ext.length) : '';
  let base = (ext ? name.slice(0, name.length - ext.length) : name).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '');
  if (!base) base = 'file';
  return base.slice(0, EVIDENCE_LIMITS.FILE_NAME_CHARS - tail.length) + tail;
}

/**
 * Why these picked files cannot be attached, in plain words (how many, their types, sizes and names); null when they
 * can. Their bytes are checked when they are read (readEvidenceFiles).
 */
export function checkEvidenceFileList(files: readonly { name: string; size: number }[]): string | null {
  if (files.length > EVIDENCE_FILES_MAX) return `Attach at most ${EVIDENCE_FILES_MAX} files.`;
  const names = new Set<string>();
  for (const f of files) {
    if (!evidenceFileType(f.name)) return `"${f.name}" cannot be attached: attach ${TYPES_IN_WORDS} files only (${EXTENSIONS}).`;
    if (f.size < 1) return `"${f.name}" is empty.`;
    if (f.size > EVIDENCE_FILE_BYTES_MAX) {
      // Just over the limit reads "1.00 MiB" too: then the exact count says why.
      const size = formatFileSize(f.size) === formatFileSize(EVIDENCE_FILE_BYTES_MAX) ? `${f.size.toLocaleString('en-US')} bytes` : formatFileSize(f.size);
      return `"${f.name}" is ${size}: a file can be 1 MiB at most.`;
    }
    const name = evidenceFileName(f.name).toLowerCase();
    if (names.has(name)) return `Two files are named "${evidenceFileName(f.name)}": rename one of them.`;
    names.add(name);
  }
  return null;
}

/** The SDK's refusal of a file's bytes, in plain words. */
function fileBytesProblem(name: string, e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/PDF/.test(m)) return `"${name}" is not a PDF: PDF files must start with %PDF-.`;
  if (/PNG/.test(m)) return `"${name}" is not a PNG image.`;
  if (/JPEG/.test(m)) return `"${name}" is not a JPEG image.`;
  if (/UTF-8/.test(m)) return `"${name}" is not UTF-8 text: CSV, text and JSON files must be.`;
  if (/NUL/.test(m)) return `"${name}" holds a NUL character: CSV, text and JSON files cannot.`;
  if (/JSON/.test(m)) return `"${name}" is not valid JSON.`;
  if (/bytes/.test(m)) return `"${name}" must hold 1 byte to 1 MiB.`;
  return `"${name}" cannot be attached: ${m}`;
}

/**
 * Reads picked files into what an item commits: each file's manifest entry (the SDK's evidenceFileManifest, under the
 * name evidenceFileName gives it) and its bytes. Throws, in plain words, for a file the API would refuse.
 */
export async function readEvidenceFiles(files: readonly File[]): Promise<{ manifest: EvidenceFile[]; bytes: EvidenceFileBytes[] }> {
  const listed = checkEvidenceFileList(files);
  if (listed) throw new DataError('unknown', listed, 'Nothing was spent.');
  const manifest: EvidenceFile[] = [];
  const bytes: EvidenceFileBytes[] = [];
  for (const f of files) {
    const name = evidenceFileName(f.name);
    let data: Uint8Array;
    try {
      data = new Uint8Array(await f.arrayBuffer());
    } catch {
      throw new DataError('unknown', `"${f.name}" could not be read.`, 'Pick it again. Nothing was spent.');
    }
    let entry: EvidenceFile;
    try {
      entry = evidenceFileManifest(name, data);
    } catch (e) {
      throw new DataError('unknown', fileBytesProblem(f.name, e), 'Nothing was spent.');
    }
    manifest.push(entry);
    bytes.push({ name: entry.name, type: entry.type, data });
  }
  return { manifest, bytes };
}

const FILE_PATH = /^\/v1\/evidence\/[0-9]+\/files\/[0-9a-f]{64}$/;
/**
 * Where a published file opens: the API's path for it (`${API_URL}${file.url}`), or in demo mode this tab's copy; null
 * for a file that is not public (this browser's own item before the cutoff) or a path that is not the API's.
 */
export function evidenceFileHref(file: EvidenceFileInfo): string | null {
  if (!file.url || !FILE_PATH.test(file.url)) return null;
  return isMockData() ? mockEvidenceFileHref(file.sha256) : `${API_URL}${file.url}`;
}

const stepOf = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : 'syncing';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The body of POST /v1/evidence/:marketId/content: the content, and each attached file's bytes as base64. */
export function evidenceContentBody(content: EvidenceContent, files: readonly EvidenceFileBytes[] = []): {
  note: string;
  links: string[];
  salt: string;
  files?: { name: string; type: string; data: string }[];
} {
  const body = { note: content.note, links: content.links, salt: content.salt };
  return files.length ? { ...body, files: files.map((f) => ({ name: f.name, type: f.type, data: bytesToBase64(f.data) })) } : body;
}

/** POST the content; the API answers 404 until it has indexed the item, so a few tries. */
async function postContent(
  marketId: string,
  content: EvidenceContent,
  hash: string,
  files: readonly EvidenceFileBytes[] = [],
  tries = 8,
): Promise<{ hash: string; index: number } | null> {
  const body = evidenceContentBody(content, files);
  const json = JSON.stringify(body);
  for (let i = 0; i < tries; i++) {
    try {
      const out = isMockData()
        ? mockEvidencePostContent(marketId, body)
        : await (async () => {
            const res = await fetch(`${API_URL}/v1/evidence/${marketId}/content`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: json,
            });
            if (res.status === 404) return null;
            if (!res.ok) throw new DataError(res.status === 429 ? 'rate-limited' : 'network', `The Veiled API answered ${res.status}.`);
            return (await res.json()) as { hash: string; index: number };
          })();
      if (out) {
        if (String(out.hash).toLowerCase() !== hash) throw new DataError('unknown', 'The API stored different content than this browser committed.');
        return { hash, index: Number(out.index) };
      }
    } catch (e) {
      if (e instanceof DataError && e.code === 'unknown') throw e;
    }
    if (i < tries - 1) await pause(isMockData() ? 50 : 2_000);
  }
  return null;
}

/** The kept bytes of an item's files, if they are all there and match its manifest (name, type, size and sha256). */
async function keptFiles(hash: string, manifest: readonly EvidenceFile[]): Promise<EvidenceFileBytes[] | null> {
  const kept = await loadEvidenceFiles(hash);
  if (!kept || kept.length !== manifest.length) return null;
  try {
    const ok = kept.every((f, i) => {
      const m = evidenceFileManifest(f.name, f.data);
      const want = manifest[i]!;
      return m.name === want.name && m.type === want.type && m.bytes === want.bytes && m.sha256 === want.sha256;
    });
    return ok ? kept : null;
  } catch {
    return null;
  }
}

/**
 * Content this browser committed on a market whose upload has not gone through yet, sent again. An item whose files'
 * bytes are gone (another tab without IndexedDB, cleared site data) cannot be: it is marked "content not stored" rather
 * than dropped. Returns how many items changed (sent, or found unsendable), so the caller re-reads the pot.
 */
export async function flushEvidenceContent(marketId: string): Promise<number> {
  let changed = 0;
  for (const [itemId, s] of Object.entries(stored())) {
    if (s.marketId !== marketId || s.posted || s.filesLost || !s.content || !s.hash) continue;
    const manifest = s.content.files ?? [];
    const files = manifest.length ? await keptFiles(s.hash, manifest) : [];
    if (!files) {
      store(itemId, { marketId, filesLost: true });
      changed++;
      continue;
    }
    const out = await postContent(marketId, s.content, s.hash, files, 1).catch(() => null);
    if (out) {
      store(itemId, { marketId, posted: true });
      if (manifest.length) await dropEvidenceFiles(s.hash);
      changed++;
    }
  }
  return changed;
}

export interface SentEvidence {
  /** The item's place in the pot's queue (-1 when the API has not indexed it yet). */
  index: number;
  tx: string;
  itemId: string;
  /** False when the API did not take the content yet; this browser sends it again on the next visit. */
  contentSent: boolean;
  /**
   * False when the content was not sent and its files could be kept in this tab's memory only (no IndexedDB): only this
   * tab can send them again. True otherwise.
   */
  filesKept: boolean;
}

/**
 * Sends a piece of evidence on a venue market's pot, privately: the stake (and the relayer fee) come from the private
 * balance, the wallet signs nothing. The hash is committed on chain first; the content goes to the API after. A note,
 * link or file the API would refuse is refused here, before any proof.
 */
export async function sendEvidence(p: { marketId: string; note: string; links: string[]; files?: readonly File[]; onStep?: (s: PrivateStep) => void }): Promise<SentEvidence> {
  const note = p.note.trim();
  const links = p.links.map((l) => l.trim()).filter(Boolean);
  const bad = checkEvidenceInput({ note, links });
  if (bad) throw new DataError('unknown', bad);
  const { manifest, bytes } = await readEvidenceFiles(p.files ?? []);
  invalidateEvidence(p.marketId);
  const { pot } = await readEvidence(p.marketId);
  if (!pot) throw new DataError('not-found', 'This market has no evidence pot.');
  if (!evidenceOpen(pot)) throw new DataError('market-expired', 'Sending evidence for this market has closed.', 'The pot stopped taking evidence at its cutoff. Nothing was spent.');
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const content: EvidenceContent = { note, links, salt, ...(manifest.length ? { files: manifest } : {}) };
  const hashBytes = evidenceContentHash({ market: p.marketId, ...content });
  const hash = toHex(hashBytes);
  const engine = await getEngine();
  p.onStep?.('unlocking');
  const keys = await noteKeys();
  p.onStep?.('syncing');
  const snapshot = await engine.sync(keys, keys.wallet);
  const r = await engine.evidence(
    { keys, wallet: keys.wallet, snapshot, action: 'commit', marketId: p.marketId, stake: pot.stake, contentHash: hashBytes },
    (e) => p.onStep?.(stepOf(e.step)),
  );
  // The manifest goes to localStorage with the content; the bytes wait in IndexedDB until the API has them.
  rememberEvidence(r.itemId, p.marketId, { hash, content });
  const kept = bytes.length ? await keepEvidenceFiles(hash, p.marketId, bytes) : 'saved';
  // Only now, with the item on chain, does the content leave this browser.
  const posted = await postContent(p.marketId, content, hash, bytes).catch(() => null);
  if (posted) {
    rememberEvidence(r.itemId, p.marketId, { posted: true });
    if (bytes.length) await dropEvidenceFiles(hash);
  }
  invalidateEvidence(p.marketId);
  void refreshNotes(false).catch(() => undefined);
  p.onStep?.('done');
  return { index: posted?.index ?? -1, tx: r.signature, itemId: r.itemId, contentSent: !!posted, filesKept: !!posted || kept === 'saved' };
}

/**
 * Claims an evidence note (kind 7, asset = the item id) once its market is resolved or cancelled: the payout less the
 * relayer fee arrives in the private balance (the claim quote's `expected_output`). A lost item is refused here, before
 * any proof.
 */
export async function claimEvidence(note: { asset: bigint }, opts: { fee?: bigint; onStep?: (s: PrivateStep) => void } = {}): Promise<{ tx: string; amount: bigint }> {
  const itemId = note.asset.toString();
  const found = await findEvidenceItem(itemId);
  if (!found?.view.pot) throw new DataError('not-found', 'This evidence is not on this cluster.');
  const markets = await listVenueMarkets({ includeUnlisted: true }).catch(() => []);
  const m = markets.find((x) => x.market_id === found.marketId);
  if (!m) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  const due = evidenceDue(found.item, found.view.pot, { status: m.status, winner: m.winner }, opts.fee ?? 0n);
  if (due.state === 'claimed') throw new DataError('relayer-refused', 'This evidence was already claimed.');
  if (due.state === 'lost') {
    throw new DataError(
      'relayer-refused',
      due.prepaid > 0n ? 'The advance already paid everything this evidence earned, so there is nothing left to claim.' : 'This evidence lost its stake, so there is nothing to claim.',
      'Nothing was spent.',
    );
  }
  if (due.state !== 'claim' && due.state !== 'refund') throw new DataError('market-expired', 'You can claim once the market is resolved.', 'Nothing was spent.');
  const engine = await getEngine();
  opts.onStep?.('unlocking');
  const keys = await noteKeys();
  opts.onStep?.('syncing');
  const snapshot = await engine.sync(keys, keys.wallet);
  const r = await engine.evidence({ keys, wallet: keys.wallet, snapshot, action: 'claim', marketId: found.marketId, itemId }, (e) => opts.onStep?.(stepOf(e.step)));
  invalidateEvidence(found.marketId);
  void refreshNotes(false).catch(() => undefined);
  opts.onStep?.('done');
  return { tx: r.signature, amount: r.received };
}

/**
 * Takes an item's advance (design §3.5) while its market is not final: EVIDENCE_CLAIM of exactly the advance from the
 * kind-7 note, so the advance less the relayer fee arrives in the private balance now and the note keeps the rest of
 * the stake for the claim. Only an item judged "new information" has one, once; it is refused here, before any proof,
 * when there is none or it does not exceed the fee.
 */
export async function takeEvidenceAdvance(note: { asset: bigint }, opts: { fee?: bigint; onStep?: (s: PrivateStep) => void } = {}): Promise<{ tx: string; amount: bigint }> {
  const itemId = note.asset.toString();
  const found = await findEvidenceItem(itemId);
  if (!found?.view.pot) throw new DataError('not-found', 'This evidence is not on this cluster.');
  const markets = await listVenueMarkets({ includeUnlisted: true }).catch(() => []);
  const m = markets.find((x) => x.market_id === found.marketId);
  if (!m) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  const due = evidenceDue(found.item, found.view.pot, { status: m.status, winner: m.winner }, opts.fee ?? 0n);
  if (due.state !== 'open' && due.state !== 'waiting') throw new DataError('relayer-refused', 'The market has a result: claim this evidence instead.', 'Nothing was spent.');
  if (due.advance === 0n) {
    throw new DataError(
      'relayer-refused',
      due.prepaid > 0n ? 'This evidence already took its advance. The rest comes with the claim.' : 'Only evidence judged "new information" takes an advance.',
      'Nothing was spent.',
    );
  }
  if (due.advance <= (opts.fee ?? 0n)) throw new DataError('relayer-refused', 'This advance would not cover the relayer fee.', 'Nothing was spent.');
  const engine = await getEngine();
  opts.onStep?.('unlocking');
  const keys = await noteKeys();
  opts.onStep?.('syncing');
  const snapshot = await engine.sync(keys, keys.wallet);
  const r = await engine.evidence(
    { keys, wallet: keys.wallet, snapshot, action: 'advance', marketId: found.marketId, itemId, amount: due.advance },
    (e) => opts.onStep?.(stepOf(e.step)),
  );
  invalidateEvidence(found.marketId);
  void refreshNotes(false).catch(() => undefined);
  opts.onStep?.('done');
  return { tx: r.signature, amount: r.received };
}
