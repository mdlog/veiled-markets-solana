// Evidence pots on venue markets (EVIDENCE-DESIGN): the pot, the AI forecast path and the items from
// GET /v1/evidence/:marketId, private sends and claims through the engine (actions 16–17, kind-7 notes), and what an
// item can pay. In demo mode (?source=mock) the same reads and writes go to the demo pots (mock/evidence.ts).
//
// The settled order of a send: the client computes the content hash itself (canonical JSON, design §5), commits it on
// chain (EVIDENCE_COMMIT), and only once the commit is confirmed posts the content to the API, which accepts it only for
// an item already on chain with that hash. Content the API has not taken is kept in this browser and sent again on the
// next visit; past 3 minutes the judge rules it "unverifiable" and the stake comes back.
import { useCallback, useEffect, useRef, useState } from 'react';
import { quote, readConfig } from './api';
import { AI_VOTER, API_URL } from './config';
import { getEngine } from './engine';
import { DataError } from './errors';
import { evidenceContentHash, evidenceDeltas, evidencePayout, evidencePotAddress } from './evidence-sdk-shim';
import { toHex } from './hex';
import { isMockData } from './mode';
import { mockChain } from './mock/chain';
import { MOCK_AI_VOTER, mockEvidencePostContent, mockEvidenceReceipt, mockEvidenceTick, mockEvidenceView } from './mock/evidence';
import { mockConfig } from './mock/source';
import { noteKeys, refreshNotes, type PrivateStep } from './private';
import { listVenueMarkets, readVenueVotes } from './venue';

// ------------------------------------------------------------------ the API's shapes, read

/** 0 waiting for the judge; 1 new, 2 duplicate, 3 unverifiable, 4 irrelevant (design §3.3). */
export type EvidenceVerdict = 0 | 1 | 2 | 3 | 4;

export interface EvidencePot {
  marketId: string;
  /** Outcomes, 2..4. */
  n: number;
  /** What one item puts at risk, micro-USDC. */
  stake: bigint;
  /** The most the pot pays beyond the stakes, micro-USDC. */
  subsidy: bigint;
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
}

export interface EvidenceContent {
  note: string;
  links: string[];
  salt: string;
}

export interface EvidenceItem {
  index: number;
  itemId: string;
  /** Hex, 32 bytes. */
  contentHash: string;
  /** Unix seconds. */
  committedAt: number;
  tx: string;
  verdict: EvidenceVerdict;
  judged: boolean;
  /** The forecast from public information as of judging, and once the item was read (bps); null until judged. */
  pRefresh: number[] | null;
  pAfter: number[] | null;
  receiptHash: string | null;
  claimed: boolean;
  /** Published at the cutoff. */
  content?: EvidenceContent;
}

export interface ForecastPoint {
  /** Unix seconds. */
  t: number;
  /** bps per outcome. */
  p: number[];
  source: 'open' | 'refresh' | 'item';
  index?: number;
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

type Raw = Record<string, unknown>;
const pick = (o: Raw, ...keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined) return o[k];
  return undefined;
};
const num = (x: unknown, d = 0): number => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? Number(x) : d);
const big = (x: unknown): bigint => {
  try {
    return typeof x === 'bigint' ? x : typeof x === 'number' ? BigInt(Math.trunc(x)) : typeof x === 'string' && /^-?\d+$/.test(x) ? BigInt(x) : 0n;
  } catch {
    return 0n;
  }
};
const str = (x: unknown): string => (typeof x === 'string' ? x : typeof x === 'number' || typeof x === 'bigint' ? String(x) : '');
const secs = (t: unknown): number => {
  const v = num(t);
  return v > 1e12 ? Math.floor(v / 1000) : v;
};
const bpsList = (x: unknown, n: number): number[] | null => (Array.isArray(x) ? x.slice(0, n).map((v) => num(v)) : null);

/** The API's GET /v1/evidence/:marketId body, read tolerantly (numbers or strings, camelCase or snake_case). */
export function parseEvidenceView(raw: unknown, marketId: string): EvidenceView {
  const body = (raw ?? {}) as Raw;
  const p = body.pot as Raw | null | undefined;
  const n = p ? Math.min(4, Math.max(2, num(p.n, Array.isArray(p.forecast) ? (p.forecast as unknown[]).filter((v) => num(v) > 0).length : 2))) : 2;
  const pot: EvidencePot | null = p
    ? {
        marketId: str(pick(p, 'marketId', 'market_id')) || marketId,
        n,
        stake: big(p.stake),
        subsidy: big(p.subsidy),
        cutoff: secs(p.cutoff),
        items: num(p.items),
        judged: num(p.judged),
        forecast: bpsList(p.forecast, n) ?? Array.from({ length: n }, () => Math.floor(10_000 / n)),
        pos: Array.from({ length: n }, (_, i) => big((p.pos as unknown[] | undefined)?.[i])),
        neg: Array.from({ length: n }, (_, i) => big((p.neg as unknown[] | undefined)?.[i])),
        claimed: num(p.claimed),
        closed: p.closed === true,
      }
    : null;
  const forecast: ForecastPoint[] = (Array.isArray(body.forecast) ? (body.forecast as Raw[]) : []).map((f) => ({
    t: secs(f.t),
    p: bpsList(f.p, n) ?? [],
    source: (f.source === 'refresh' || f.source === 'item' ? f.source : 'open') as ForecastPoint['source'],
    ...(f.index !== undefined && f.index !== null ? { index: num(f.index) } : {}),
  }));
  const items: EvidenceItem[] = (Array.isArray(body.items) ? (body.items as Raw[]) : []).map((it) => {
    const content = it.content as Raw | null | undefined;
    const verdict = num(it.verdict);
    return {
      index: num(it.index),
      itemId: str(pick(it, 'itemId', 'item_id')),
      contentHash: str(pick(it, 'contentHash', 'content_hash')).toLowerCase(),
      committedAt: secs(pick(it, 'committedAt', 'committed_at')),
      tx: str(pick(it, 'tx', 'signature')),
      verdict: (verdict >= 0 && verdict <= 4 ? verdict : 0) as EvidenceVerdict,
      judged: it.judged === true,
      pRefresh: bpsList(pick(it, 'pRefresh', 'p_refresh'), n),
      pAfter: bpsList(pick(it, 'pAfter', 'p_after'), n),
      receiptHash: str(pick(it, 'receiptHash', 'receipt_hash')) || null,
      claimed: it.claimed === true,
      ...(content && typeof content.note === 'string'
        ? { content: { note: content.note, links: Array.isArray(content.links) ? (content.links as unknown[]).map(str) : [], salt: str(content.salt) } }
        : {}),
    };
  });
  items.sort((a, b) => a.index - b.index);
  forecast.sort((a, b) => a.t - b.t);
  return { pot, forecast, items };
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
  if (isMockData()) return Promise.resolve(parseEvidenceView(mockEvidenceView(marketId), marketId));
  const hit = views.get(marketId);
  if (hit && Date.now() - hit.at < 5_000) return hit.value;
  const value = getJson(`/v1/evidence/${marketId}`).then((raw) => parseEvidenceView(raw ?? { pot: null, forecast: [], items: [] }, marketId));
  views.set(marketId, { at: Date.now(), value });
  value.catch(() => views.delete(marketId));
  return value;
}

/** Forget cached pots (after a send or a claim). */
export function invalidateEvidence(marketId?: string): void {
  if (marketId) views.delete(marketId);
  else views.clear();
}

/** A judge receipt: verdict and numbers before the cutoff, the full receipt after (GET /v1/evidence/receipts/:hash). */
export const evidenceReceiptUrl = (hash: string): string => `${API_URL}/v1/evidence/receipts/${hash}`;
/** A vote receipt of the AI resolver (GET /v1/ai/receipts/:hash). */
export const aiReceiptUrl = (hash: string): string => `${API_URL}/v1/ai/receipts/${hash}`;

export async function readEvidenceReceipt(hash: string): Promise<unknown> {
  if (isMockData()) return mockEvidenceReceipt(hash);
  return getJson(`/v1/evidence/receipts/${hash}`);
}

/** A vote receipt of the AI resolver: its JSON (mock: the demo AI's), or null when the API has none. */
export async function readAiReceipt(hash: string): Promise<unknown> {
  if (isMockData()) return mockEvidenceReceipt(hash);
  return getJson(`/v1/ai/receipts/${hash}`);
}

export interface AiReceiptSummary {
  /** 0..1, when the receipt gives it. */
  confidence: number | null;
  reasoning: string | null;
  sources: string[];
}

/** What a vote receipt says, read tolerantly (top-level fields, or under `answer`). */
export function aiReceiptSummary(raw: unknown): AiReceiptSummary {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const a = r.answer && typeof r.answer === 'object' ? (r.answer as Record<string, unknown>) : {};
  const c = Number(r.confidence ?? a.confidence);
  const why = r.reasoning ?? a.reasoning;
  const src = r.sources ?? a.sources;
  return {
    confidence: Number.isFinite(c) && c >= 0 && c <= 1 ? c : null,
    reasoning: typeof why === 'string' && why.trim() ? why.trim() : null,
    sources: Array.isArray(src) ? src.filter((x): x is string => typeof x === 'string') : [],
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
  return v ? { outcome: v.outcome, bond: big(v.bond), evidence: v.evidence, receiptHash: aiReceiptHashOf(v.evidence), signature: v.signature, at: v.block_time } : null;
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

/** What the item pays for each possible winner (slot o − 1), as the pot stands now. Unjudged or refused: the stake. */
export function itemPayouts(item: EvidenceItem, pot: EvidencePot): bigint[] {
  const out: bigint[] = [];
  const deltas = item.judged && item.pRefresh && item.pAfter ? evidenceDeltas(item.pRefresh, item.pAfter) : null;
  for (let o = 0; o < pot.n; o++) {
    const d = deltas?.[o] ?? 0n;
    out.push(evidencePayout(pot.stake, d, pot.subsidy, pot.pos[o] ?? 0n, pot.neg[o] ?? 0n));
  }
  return out;
}

export type EvidenceDue =
  /** Trading or waiting for the result: what each outcome would pay if it won now. */
  | { state: 'open' | 'waiting'; perOutcome: bigint[] }
  /** Resolved for this item, or cancelled (the stake back): the payout and what arrives after the relayer fee. */
  | { state: 'claim' | 'refund'; pay: bigint; receive: bigint }
  /** The payout does not exceed the relayer fee: the pool would refuse the claim (AmountTooSmall). */
  | { state: 'lost'; pay: bigint }
  | { state: 'claimed' };

/** Where an item stands for its owner, given the market's status and winner and the relayer fee a claim costs. */
export function evidenceDue(item: EvidenceItem, pot: EvidencePot, market: { status: string; winner: number | null }, fee: bigint): EvidenceDue {
  if (item.claimed) return { state: 'claimed' };
  if (market.status === 'cancelled') {
    const pay = pot.stake;
    return pay > fee ? { state: 'refund', pay, receive: pay - fee } : { state: 'lost', pay };
  }
  if (market.status === 'resolved' && market.winner) {
    const pay = itemPayouts(item, pot)[market.winner - 1] ?? pot.stake;
    return pay > fee ? { state: 'claim', pay, receive: pay - fee } : { state: 'lost', pay };
  }
  return { state: market.status === 'active' ? 'open' : 'waiting', perOutcome: itemPayouts(item, pot) };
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
  const candidates = known ? [known] : (await listVenueMarkets().catch(() => [])).map((m) => m.market_id);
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

/**
 * The relayer fee a send costs: its quote for `evidence_commit` (it covers the new item account's rent), else the
 * config's minimum fee when the relayer gives no quote yet. Shown next to the stake before anything is proved.
 */
export async function readEvidenceFee(marketId: string, stake: bigint): Promise<bigint> {
  if (isMockData()) return BigInt(mockConfig().minFee);
  try {
    const q = await quote({ action: 'evidence_commit' as 'parlay_buy', amount: stake, market: evidencePotAddress(BigInt(marketId)).toBase58() });
    return BigInt(q.relayer_fee);
  } catch {
    const cfg = await readConfig();
    return BigInt(cfg.minFee);
  }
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
 * relayer fee arrives in the private balance. A lost item is refused here, before any proof.
 */
export async function claimEvidence(note: { asset: bigint }, opts: { fee?: bigint; onStep?: (s: PrivateStep) => void } = {}): Promise<{ tx: string; amount: bigint }> {
  const itemId = note.asset.toString();
  const found = await findEvidenceItem(itemId);
  if (!found?.view.pot) throw new DataError('not-found', 'This evidence is not on this cluster.');
  const markets = await listVenueMarkets().catch(() => []);
  const m = markets.find((x) => x.market_id === found.marketId);
  if (!m) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  const due = evidenceDue(found.item, found.view.pot, { status: m.status, winner: m.winner }, opts.fee ?? 0n);
  if (due.state === 'claimed') throw new DataError('relayer-refused', 'This evidence was already claimed.');
  if (due.state === 'lost') throw new DataError('relayer-refused', 'This evidence lost its stake, so there is nothing to claim.', 'Nothing was spent.');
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
  return { tx: r.signature, amount: due.pay - r.fee };
}
