// Evidence pots on venue markets (EVIDENCE-DESIGN): the pot, the AI forecast path and the items from
// GET /v1/evidence/:marketId, private sends and claims through the engine (actions 16–17, kind-7 notes), and what an
// item can pay. In demo mode (?source=mock) the same reads and writes go to the demo pots (mock/evidence.ts).
//
// The settled order of a send: the client computes the content hash itself (canonical JSON, design §5), commits it on
// chain (EVIDENCE_COMMIT), and only once the commit is confirmed posts the content to the API, which accepts it only for
// an item already on chain with that hash. Content the API has not taken is kept in this browser and sent again on the
// next visit; past 3 minutes the judge rules it "unverifiable" and the stake comes back.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { QuoteResponse } from '@veiled/sdk/api/types';
import { evidenceClaimPayout, evidenceContentHash, evidenceItemAddress, evidenceItemPayout, evidencePotAddress } from '@veiled/sdk/venue/evidence';
import { quote } from './api';
import { AI_VOTER, API_URL } from './config';
import { getEngine } from './engine';
import { DataError } from './errors';
import { toHex } from './hex';
import { isMockData } from './mode';
import { mockChain } from './mock/chain';
import { MOCK_AI_VOTER, mockEvidencePostContent, mockEvidenceQuote, mockEvidenceReceipt, mockEvidenceTick, mockEvidenceView } from './mock/evidence';
import { noteKeys, refreshNotes, type PrivateStep } from './private';
import { listVenueMarkets, readVenueVotes } from './venue';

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

export const EVIDENCE_NOTE_MAX = 2000;
export const EVIDENCE_LINKS_MAX = 2;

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
  1: 'The judge found dated, checkable information that the earlier evidence did not have, and moved its forecast.',
  2: 'An earlier item already said this, so the forecast did not move.',
  3: 'The judge could not confirm it: the claim has no date, its links do not back it, or its content never reached the judge. The forecast did not move.',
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
        answer: {
          verdict: number;
          pRefresh: number[];
          pAfter: number[];
          duplicateOf: number | null;
          contentStatus: string;
          refresh: { reasoning: string };
          item: { reasoning: string } | null;
        };
        revealAt: number;
      };
    };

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
    answer: { outcome: number; confidence: number; reasoning: string };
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
  content?: EvidenceContent;
  /** The API took the content. */
  posted?: boolean;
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
/** This browser's own content for an item it sent, if it still has it. */
export const ownEvidence = (itemId: string): EvidenceContent | null => stored()[itemId]?.content ?? null;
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

const stepOf = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : 'syncing';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST the content; the API answers 404 until it has indexed the item, so a few tries. */
async function postContent(marketId: string, content: EvidenceContent, hash: string, tries = 8): Promise<{ hash: string; index: number } | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const out = isMockData()
        ? mockEvidencePostContent(marketId, content)
        : await (async () => {
            const res = await fetch(`${API_URL}/v1/evidence/${marketId}/content`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ note: content.note, links: content.links, salt: content.salt }),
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

/** Content this browser committed on a market whose upload has not gone through yet, sent again. Returns how many went. */
export async function flushEvidenceContent(marketId: string): Promise<number> {
  let sent = 0;
  for (const [itemId, s] of Object.entries(stored())) {
    if (s.marketId !== marketId || s.posted || !s.content || !s.hash) continue;
    const out = await postContent(marketId, s.content, s.hash, 1).catch(() => null);
    if (out) {
      store(itemId, { marketId, posted: true });
      sent++;
    }
  }
  return sent;
}

export interface SentEvidence {
  /** The item's place in the pot's queue (-1 when the API has not indexed it yet). */
  index: number;
  tx: string;
  itemId: string;
  /** False when the API did not take the content yet; this browser sends it again on the next visit. */
  contentSent: boolean;
}

/**
 * Sends a piece of evidence on a venue market's pot, privately: the stake (and the relayer fee) come from the private
 * balance, the wallet signs nothing. The hash is committed on chain first; the content goes to the API after.
 */
export async function sendEvidence(p: { marketId: string; note: string; links: string[]; onStep?: (s: PrivateStep) => void }): Promise<SentEvidence> {
  const note = p.note.trim();
  const links = p.links.map((l) => l.trim()).filter(Boolean);
  const bad = checkEvidenceInput({ note, links });
  if (bad) throw new DataError('unknown', bad);
  invalidateEvidence(p.marketId);
  const { pot } = await readEvidence(p.marketId);
  if (!pot) throw new DataError('not-found', 'This market has no evidence pot.');
  if (!evidenceOpen(pot)) throw new DataError('market-expired', 'Sending evidence for this market has closed.', 'The pot stopped taking evidence at its cutoff. Nothing was spent.');
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const content: EvidenceContent = { note, links, salt };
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
  rememberEvidence(r.itemId, p.marketId, { hash, content });
  // Only now, with the item on chain, does the content leave this browser.
  const posted = await postContent(p.marketId, content, hash).catch(() => null);
  if (posted) rememberEvidence(r.itemId, p.marketId, { posted: true });
  invalidateEvidence(p.marketId);
  void refreshNotes(false).catch(() => undefined);
  p.onStep?.('done');
  return { index: posted?.index ?? -1, tx: r.signature, itemId: r.itemId, contentSent: !!posted };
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
