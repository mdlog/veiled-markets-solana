// The demo evidence pots (?source=mock): what GET /v1/evidence/:marketId, the content and receipt routes, the evidence
// quotes, the AI judge and the AI resolver do on devnet, simulated in this browser with the program's own maths (design
// §3; @veiled/sdk/venue/evidence) and served in the API's exact shapes (services/api venue/evidence.ts). Stored inside
// the demo chain (mock/chain.ts), so "Reset demo pool" clears it.
//
// Seeded (with the `evidence` flag on): a pot on the stablecoin market with judged items and the forecast path, the
// resolved Fed market's pot with its content revealed, and the short demo market's pot (mock/venue.ts
// MOCK_EVIDENCE_DEMO). The demo judge reads a new item a few seconds after its content arrives and moves the forecast;
// an item whose content never arrives is ruled "could not be checked" after 3 minutes, as on devnet. The demo AI
// resolver votes on a pot's market once its trading has closed, with a receipt link in the vote's evidence.
import type { QuoteResponse } from '@veiled/sdk/api/types';
import {
  EVIDENCE_LIMITS, evidenceAdvanceDue, evidenceClaimPayout, evidenceContentHash, evidenceDeltas, evidenceFileManifest, evidenceItemAddress,
  evidencePotAddress, type EvidenceFile,
} from '@veiled/sdk/venue/evidence';
import { FEATURES } from '../config';
import { DataError } from '../errors';
import type { EvidenceViewWire } from '../evidence';
import { base64ToBytes } from '../evidence-files';
import { toHex } from '../hex';
import { mockChain } from './chain';
import { AI_RECEIPT_BASE, MOCK_AI_VOTER, fedVoteReceipt, judgeReceiptBody, receiptHash, voteReceiptBody } from './ai-voter';
import { seededAddress, seededSignature } from './fixtures';
import { mockConfig } from './source';
import { MOCK_EVIDENCE_DEMO, mockPhase, mockVenue, mockVenuePublic, mockVenueSummary } from './venue';

export { MOCK_AI_VOTER };

/** Devnet defaults (EVIDENCE-PLAN Global Constraints): 5 USDC per item, 50 USDC of subsidy. */
export const MOCK_EVIDENCE_STAKE = 5_000_000n;
export const MOCK_EVIDENCE_SUBSIDY = 50_000_000n;
/** The demo judge reads an item this long after its content arrived (seconds). */
export const MOCK_JUDGE_DELAY = 4;
/** Content that has not arrived this long after its commit is ruled "could not be checked" (design §3.4). */
const UNVERIFIABLE_AFTER = 180;
const HOUR = 3_600;
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
/** The demo judge's key and the pot's funder. */
const MOCK_JUDGE = seededAddress(5401);
const MOCK_FUNDER = seededAddress(5402);
/** A slot for a Unix time on the demo cluster (about 2.5 slots a second). */
const slotOf = (t: number) => Math.max(0, Math.floor((t - 1_600_000_000) * 2.5));
/** A demo transaction signature, fixed for a given seed text. */
const sigOf = (seed: string) => seededSignature(parseInt(receiptHash(seed).slice(0, 8), 16));

/** One point of the forecast path, as GET /v1/evidence/:marketId serves it (t: Unix seconds). */
interface PathPoint {
  t: number | null;
  p: number[];
  source: 'open' | 'refresh' | 'item';
  index?: number;
  tx: string;
}

interface MockPot {
  marketId: string;
  n: number;
  cutoff: number;
  openedAt: number;
  forecast: number[];
  pos: string[];
  neg: string[];
  items: number;
  judged: number;
  claimed: number;
  /** What the claims paid out of the pot so far (micro-USDC, decimal). */
  paid?: string;
  closed: boolean;
  /** What the demo judge leans toward when it reads new evidence, and what the demo AI votes. */
  truth: number;
  path: PathPoint[];
}

interface MockItem {
  marketId: string;
  index: number;
  itemId: string;
  contentHash: string;
  committedAt: number;
  /** The commit transaction (null until the demo relayer has its signature). */
  tx: string | null;
  verdict: number;
  judged: boolean;
  pRefresh: number[] | null;
  pAfter: number[] | null;
  receiptHash: string | null;
  claimed: boolean;
  /** The advance taken (micro-USDC, decimal; design §3.5). */
  prepaid?: string;
  /** Attached files by their manifest only: the demo keeps their bytes in this tab's memory (mockEvidenceFileHref). */
  content?: { note: string; links: string[]; salt: string; files?: EvidenceFile[] };
  /** When the content arrived (the judge reads it MOCK_JUDGE_DELAY later). */
  contentAt?: number;
}

/** A receipt as the API stores it (POST /internal/receipts): judge receipts stay redacted until `revealAt`. */
interface StoredReceipt {
  kind: 'evidence' | 'vote';
  marketId: string;
  revealAt: number;
  body: Record<string, unknown>;
}

export interface MockEvidenceState {
  pots: Record<string, MockPot>;
  items: MockItem[];
  receipts: Record<string, StoredReceipt>;
}

// ------------------------------------------------------------------ seeds

const venueByQuestion = (prefix: string) => Object.values(mockVenue().markets).find((v) => v.metadata.question.startsWith(prefix)) ?? null;

/** pos/neg of a pot from its judged items (design §3.3). */
function tally(n: number, items: MockItem[]): { pos: string[]; neg: string[] } {
  const pos = Array.from({ length: n }, () => 0n);
  const neg = Array.from({ length: n }, () => 0n);
  for (const it of items) {
    if (!it.judged || !it.pRefresh || !it.pAfter) continue;
    evidenceDeltas(it.pRefresh, it.pAfter).forEach((d, o) => {
      if (d > 0n) pos[o] = (pos[o] ?? 0n) + d;
      else neg[o] = (neg[o] ?? 0n) - d;
    });
  }
  return { pos: pos.map(String), neg: neg.map(String) };
}

/** The judge's receipt of an item, stored as the agent loop posts it (revealed at the pot's cutoff). */
function storeJudgeReceipt(s: MockEvidenceState, pot: Pick<MockPot, 'marketId' | 'cutoff'>, it: MockItem, at: number, reasoning: string, duplicateOf: number | null = null): string {
  const body = judgeReceiptBody({
    market: pot.marketId,
    index: it.index,
    verdict: it.verdict,
    pRefresh: it.pRefresh ?? [],
    pAfter: it.pAfter ?? [],
    duplicateOf,
    contentStatus: it.content ? 'ok' : 'missing',
    sources: it.content?.links ?? [],
    refreshReasoning: 'Read the resolution source again before this item.',
    itemReasoning: it.content ? reasoning : null,
    at,
    revealAt: pot.cutoff,
  });
  const hash = receiptHash(body);
  s.receipts[hash] = { kind: 'evidence', marketId: pot.marketId, revealAt: pot.cutoff, body };
  return hash;
}

/** A judgement on the forecast path, as the API's forecastPath draws it: its p_refresh when it differs, then p_after. */
function pushJudgement(path: PathPoint[], it: Pick<MockItem, 'index' | 'pRefresh' | 'pAfter'>, t: number, tx: string): void {
  const last = path[path.length - 1];
  const before = it.pRefresh ?? [];
  if (!last || last.p.length !== before.length || last.p.some((x, i) => x !== before[i])) path.push({ t, p: before, source: 'refresh', index: it.index, tx });
  path.push({ t, p: it.pAfter ?? before, source: 'item', index: it.index, tx });
}

type SeedItem = { at: number; verdict: number; before: number[]; after: number[]; note?: string; links?: string[]; reasoning: string; duplicateOf?: number };

function seedPot(state: MockEvidenceState, question: string, o: { n: number; cutoff: number; openedAt: number; p0: number[]; truth: number; refresh?: { t: number; p: number[] }[]; items: SeedItem[]; seed: number }) {
  const v = venueByQuestion(question);
  if (!v || state.pots[v.id]) return;
  const items: MockItem[] = o.items.map((s, index) => {
    const content = s.note ? { note: s.note, links: s.links ?? [], salt: toHex(new Uint8Array(32).fill(o.seed + index)) } : undefined;
    const it: MockItem = {
      marketId: v.id,
      index,
      itemId: String(BigInt(o.seed) * 1_000_003n + BigInt(index) * 7_919n + 1_000_000_007n),
      contentHash: content ? toHex(evidenceContentHash({ market: v.id, ...content })) : receiptHash({ seed: o.seed, index }),
      committedAt: s.at,
      tx: seededSignature(o.seed * 50 + index),
      verdict: s.verdict,
      judged: true,
      pRefresh: s.before,
      pAfter: s.after,
      receiptHash: null,
      claimed: false,
      ...(content ? { content, contentAt: s.at + 20 } : {}),
    };
    it.receiptHash = storeJudgeReceipt(state, { marketId: v.id, cutoff: o.cutoff }, it, s.at + 60, s.reasoning, s.duplicateOf ?? null);
    return it;
  });
  // The chain's order: the open, the judge's refreshes, and each judgement a minute after its commit.
  const rows = [
    ...(o.refresh ?? []).map((r, k) => ({ t: r.t, refresh: r.p, k })),
    ...items.map((it) => ({ t: it.committedAt + 60, item: it })),
  ].sort((a, b) => a.t - b.t);
  const path: PathPoint[] = [{ t: o.openedAt, p: o.p0, source: 'open', tx: seededSignature(o.seed * 50 + 49) }];
  for (const r of rows) {
    if ('item' in r && r.item) pushJudgement(path, r.item, r.t, seededSignature(o.seed * 50 + 25 + r.item.index));
    else if ('refresh' in r && r.refresh) path.push({ t: r.t, p: r.refresh, source: 'refresh', tx: seededSignature(o.seed * 50 + 40 + r.k) });
  }
  state.pots[v.id] = {
    marketId: v.id,
    n: o.n,
    cutoff: o.cutoff,
    openedAt: o.openedAt,
    forecast: path[path.length - 1]?.p ?? o.p0,
    ...tally(o.n, items),
    items: items.length,
    judged: items.length,
    claimed: 0,
    paid: '0',
    closed: false,
    truth: o.truth,
    path,
  };
  state.items.push(...items);
}

function seeded(): MockEvidenceState {
  const state: MockEvidenceState = { pots: {}, items: [], receipts: {} };
  if (!FEATURES.evidence) return state;
  const at = now();
  const stable = venueByQuestion('Which chain settles the most stablecoin volume');
  if (stable) {
    const t0 = at - 3 * DAY;
    seedPot(state, 'Which chain settles the most stablecoin volume', {
      n: 3, cutoff: stable.m.closeTs - HOUR, openedAt: t0, p0: [4000, 3500, 2500], truth: 1, seed: 11,
      refresh: [{ t: t0 + 20 * HOUR, p: [4600, 3100, 2300] }],
      items: [
        { at: t0 + 5 * HOUR, verdict: 1, before: [4000, 3500, 2500], after: [4800, 3000, 2200], note: 'Visa Onchain Analytics shows Solana’s adjusted stablecoin volume above Ethereum’s for 1–7 December.', links: ['https://visaonchainanalytics.com/'], reasoning: 'A first-hand figure for this month, from the resolution source itself.' },
        { at: t0 + 26 * HOUR, verdict: 2, before: [4600, 3100, 2300], after: [4600, 3100, 2300], note: 'Solana passed Ethereum in stablecoin volume in early December.', links: [], reasoning: 'Says what item 0 already showed.', duplicateOf: 0 },
        { at: t0 + 40 * HOUR, verdict: 1, before: [4600, 3100, 2300], after: [4300, 2900, 2800], note: 'Tron’s USDT transfer volume is up 18% month on month in the first ten days of December, per Tronscan.', links: ['https://tronscan.org/#/data/stats'], reasoning: 'New and checkable; it narrows the gap for Tron.' },
        { at: t0 + 55 * HOUR, verdict: 4, before: [4300, 2900, 2800], after: [4300, 2900, 2800], note: 'Bitcoin ETFs took in $1.2B last week.', links: [], reasoning: 'About Bitcoin ETF flows, not stablecoin transfers.' },
        { at: t0 + 66 * HOUR, verdict: 1, before: [4300, 2900, 2800], after: [4000, 3400, 2600], note: 'A large USDC treasury move on Ethereum (2.1B) on 9 December counts as adjusted volume on the source.', links: ['https://etherscan.io/'], reasoning: 'One large transfer the source counts; it helps Ethereum for the month.' },
      ],
    });
  }
  const fed = venueByQuestion('Will the Fed cut rates');
  if (fed) {
    // The vote the demo venue seeds (mock/venue.ts seedVotes), with the receipt its evidence link names.
    const voted = fedVoteReceipt(fed.id, fed.m.votingDeadline - 600);
    state.receipts[voted.hash] = { kind: 'vote', marketId: fed.id, revealAt: voted.body.revealAt, body: voted.body };
    const t0 = fed.m.closeTs - 2 * DAY;
    seedPot(state, 'Will the Fed cut rates', {
      n: 2, cutoff: fed.m.closeTs, openedAt: t0, p0: [5000, 5000], truth: 2, seed: 23,
      items: [
        { at: t0 + 3 * HOUR, verdict: 1, before: [5000, 5000], after: [3800, 6200], note: 'CME FedWatch puts a December cut at 22% after the November jobs report.', links: ['https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool.html'], reasoning: 'Market-implied odds from a public tool, after new data.' },
        { at: t0 + 20 * HOUR, verdict: 1, before: [3800, 6200], after: [3000, 7000], note: 'A Fed governor said on 3 December that policy is “well positioned” and the committee can wait.', links: ['https://www.federalreserve.gov/newsevents/speeches.htm'], reasoning: 'A voting member’s own words, days before the meeting.' },
        { at: t0 + 30 * HOUR, verdict: 3, before: [3000, 7000], after: [3000, 7000], reasoning: 'The content never arrived, so nothing could be checked. The stake comes back.' },
      ],
    });
  }
  const demo = venueByQuestion(MOCK_EVIDENCE_DEMO.question);
  if (demo) {
    seedPot(state, MOCK_EVIDENCE_DEMO.question, {
      n: 2, cutoff: demo.m.closeTs, openedAt: at - 20 * 60, p0: [5000, 5000], truth: 1, seed: 31,
      items: [
        { at: at - 10 * 60, verdict: 1, before: [5000, 5000], after: [6200, 3800], note: 'Pyth shows SOL/USD at $138 this morning, well above $120.', links: ['https://pyth.network/price-feeds/crypto-sol-usd'], reasoning: 'A live price from the resolution source.' },
      ],
    });
  }
  return state;
}

// ------------------------------------------------------------------ storage (inside the demo chain)

let SEED: MockEvidenceState | null = null;

export function mockEvidence(): MockEvidenceState {
  const raw = (mockChain.get() as { evidence?: MockEvidenceState }).evidence;
  if (raw) return structuredClone(raw);
  SEED ??= seeded();
  return structuredClone(SEED);
}

function updateEvidence<T>(fn: (s: MockEvidenceState) => T): T {
  const s = mockEvidence();
  const out = fn(s);
  mockChain.update((c) => {
    (c as { evidence?: MockEvidenceState }).evidence = s;
  });
  return out;
}

// ------------------------------------------------------------------ the demo judge and the demo AI resolver

/** Moves a forecast `step` bps toward `truth`, taking it from the other outcomes in proportion; sums stay 10,000. */
function toward(p: number[], truth: number, step: number): number[] {
  const t = truth - 1;
  const cur = p[t] ?? 0;
  const next = Math.min(9500, cur + step);
  const restBefore = 10_000 - cur;
  const restAfter = 10_000 - next;
  const out = p.map((x, i) => (i === t ? next : restBefore > 0 ? Math.floor((x * restAfter) / restBefore) : 0));
  const diff = 10_000 - out.reduce((s, x) => s + x, 0);
  const j = out.findIndex((_, i) => i !== t);
  if (j >= 0) out[j] = (out[j] ?? 0) + diff;
  return out;
}

/** The judge and the voter, run lazily on every read: what devnet's keeper loops would have done by now. */
export function mockEvidenceTick(at = now()): void {
  const s = mockEvidence();
  let changed = false;
  for (const pot of Object.values(s.pots)) {
    const v = mockVenue().markets[pot.marketId];
    if (!v) continue;
    const close = v.m.closeTs;
    // Judge: strictly in commit order, before the market's close.
    for (const it of s.items.filter((x) => x.marketId === pot.marketId && !x.judged).sort((a, b) => a.index - b.index)) {
      if (at >= close) break;
      const ready = it.content ? at - (it.contentAt ?? it.committedAt) >= MOCK_JUDGE_DELAY : at - it.committedAt >= UNVERIFIABLE_AFTER;
      if (!ready) break;
      const before = pot.forecast.slice();
      const fresh = !!it.content && (it.content.links.length > 0 || (it.content.files?.length ?? 0) > 0 || it.content.note.length >= 20);
      it.verdict = !it.content ? 3 : fresh ? 1 : 4;
      it.pRefresh = before;
      it.pAfter = it.verdict === 1 ? toward(before, pot.truth, 1500) : before;
      it.judged = true;
      const why = it.verdict === 1 ? 'New and checkable; it moves the forecast.' : it.verdict === 3 ? 'The content never arrived, so nothing could be checked.' : 'Too thin to say anything about this market.';
      it.receiptHash = storeJudgeReceipt(s, pot, it, at, why);
      pot.forecast = it.pAfter;
      pot.judged += 1;
      pushJudgement(pot.path, it, at, sigOf(`judge:${it.itemId}`));
      Object.assign(pot, tally(pot.n, s.items.filter((x) => x.marketId === pot.marketId)));
      changed = true;
    }
  }
  if (changed) {
    mockChain.update((c) => {
      (c as { evidence?: MockEvidenceState }).evidence = s;
    });
  }
  // The AI resolver: one vote per pot's market, once trading closed, within the resolution deadline.
  for (const pot of Object.values(s.pots)) {
    const state = mockVenue();
    const v = state.markets[pot.marketId];
    if (!v || at < v.m.closeTs || at > v.m.resolutionDeadline) continue;
    if (state.votes[`${v.pda}:${MOCK_AI_VOTER}`]) continue;
    const phase = mockPhase(v.m, at);
    if (phase !== 'trading' && phase !== 'closed' && phase !== 'voting') continue;
    const body = voteReceiptBody({
      market: pot.marketId,
      outcome: pot.truth,
      confidence: 0.94,
      reasoning: 'The resolution source settles it, and the judged evidence points the same way.',
      sources: [v.metadata.resolutionSource].filter((u) => /^https:\/\//.test(u)),
      at,
    });
    const hash = receiptHash(body);
    try {
      mockVenuePublic(v.pda, MOCK_AI_VOTER, { name: 'vote_outcome', outcome: pot.truth, evidence: `${AI_RECEIPT_BASE}${hash}` });
      updateEvidence((e) => {
        e.receipts[hash] = { kind: 'vote', marketId: pot.marketId, revealAt: at, body };
      });
    } catch {
      // the market moved past voting meanwhile: the AI does not vote
    }
  }
}

// ------------------------------------------------------------------ the API's routes

/** An item's credit per outcome (×1e8), as the chain stores it: zero until judged. */
const deltaOf = (it: Pick<MockItem, 'judged' | 'pRefresh' | 'pAfter'>, n: number): bigint[] =>
  it.judged && it.pRefresh && it.pAfter ? evidenceDeltas(it.pRefresh, it.pAfter, n) : Array.from({ length: n }, () => 0n);

/** GET /v1/evidence/:marketId, in the API's shape: the pot, its forecast path and items; content and salt only from the cutoff. */
export function mockEvidenceView(marketId: string): EvidenceViewWire {
  if (!FEATURES.evidence) return { pot: null, forecast: [], items: [] };
  mockEvidenceTick();
  const s = mockEvidence();
  const pot = s.pots[marketId];
  if (!pot) return { pot: null, forecast: [], items: [] };
  const n = pot.n;
  const revealed = now() >= pot.cutoff;
  return {
    pot: {
      address: evidencePotAddress(BigInt(pot.marketId)).toBase58(),
      marketId: pot.marketId,
      n,
      judge: MOCK_JUDGE,
      funder: MOCK_FUNDER,
      stake: String(MOCK_EVIDENCE_STAKE),
      subsidy: String(MOCK_EVIDENCE_SUBSIDY),
      balance: String(MOCK_EVIDENCE_SUBSIDY + MOCK_EVIDENCE_STAKE * BigInt(pot.items) - BigInt(pot.paid ?? '0')),
      cutoff: pot.cutoff,
      items: pot.items,
      judged: pot.judged,
      forecast: pot.forecast.slice(0, n),
      pos: pot.pos.slice(0, n),
      neg: pot.neg.slice(0, n),
      claimed: pot.claimed,
      closed: pot.closed,
      revealed,
    },
    forecast: pot.path,
    items: s.items
      .filter((x) => x.marketId === marketId)
      .sort((a, b) => a.index - b.index)
      .map((x) => ({
        index: x.index,
        itemId: x.itemId,
        address: evidenceItemAddress(BigInt(x.itemId)).toBase58(),
        contentHash: x.contentHash,
        committedAt: x.committedAt,
        committedSlot: slotOf(x.committedAt),
        tx: x.tx,
        stake: String(MOCK_EVIDENCE_STAKE),
        verdict: x.verdict,
        judged: x.judged,
        pRefresh: x.judged ? x.pRefresh : null,
        pAfter: x.judged ? x.pAfter : null,
        delta: deltaOf(x, n).map(String),
        receiptHash: x.judged ? x.receiptHash : null,
        claimed: x.claimed,
        prepaid: x.prepaid ?? '0',
        advance: String(advanceOf(x, n)),
        ...(revealed && x.content
          ? {
              content: x.content.files?.length
                ? { ...x.content, files: x.content.files.map((f) => ({ ...f, url: `/v1/evidence/${marketId}/files/${f.sha256}` })) }
                : x.content,
            }
          : {}),
      })),
  };
}

/** The bytes of the files posted in this tab, by sha256, and the object URLs the demo opens them at. */
const fileBytes = new Map<string, { type: string; data: Uint8Array }>();
const fileHrefs = new Map<string, string>();

/** Where the demo opens a published file: this tab's copy of its bytes, or null once the tab no longer has them. */
export function mockEvidenceFileHref(sha256: string): string | null {
  const hit = fileHrefs.get(sha256);
  if (hit) return hit;
  const f = fileBytes.get(sha256);
  if (!f || typeof URL.createObjectURL !== 'function') return null;
  const href = URL.createObjectURL(new Blob([f.data as BlobPart], { type: f.type }));
  fileHrefs.set(sha256, href);
  return href;
}

/**
 * POST /v1/evidence/:marketId/content, with its body as the app sends it: taken only for an item of that market with
 * that hash (null = the API's 404). Each file is decoded and checked as the API does (evidenceFileManifest; its type
 * must be the posted one), and the hash is checked with the manifest included.
 */
export function mockEvidencePostContent(
  marketId: string,
  c: { note: string; links: string[]; salt: string; files?: { name: string; type: string; data: string }[] },
): { hash: string; index: number } | null {
  const posted = c.files ?? [];
  if (
    c.note.length > EVIDENCE_LIMITS.NOTE_CHARS || c.links.length > EVIDENCE_LIMITS.LINKS || c.links.some((l) => !/^https:\/\//.test(l))
    || !/^[0-9a-f]{64}$/.test(c.salt) || posted.length > EVIDENCE_LIMITS.FILES
  ) {
    throw new DataError('unknown', 'The API refused this content (a note up to 6,000 characters, up to two https links and up to two files).');
  }
  const decoded = posted.map((f) => {
    try {
      const data = base64ToBytes(f.data);
      const m = evidenceFileManifest(f.name, data);
      if (m.type !== f.type) throw new Error('type');
      return { m, data };
    } catch {
      throw new DataError('unknown', `The API refused the file "${f.name}".`);
    }
  });
  const files = decoded.map((d) => d.m);
  const content = { note: c.note, links: c.links, salt: c.salt, ...(files.length ? { files } : {}) };
  const hash = toHex(evidenceContentHash({ market: marketId, ...content }));
  return updateEvidence((s) => {
    const it = s.items.find((x) => x.marketId === marketId && x.contentHash === hash);
    if (!it) return null;
    if (!it.content) {
      it.content = content;
      it.contentAt = now();
    }
    for (const d of decoded) fileBytes.set(d.m.sha256, { type: d.m.type, data: d.data });
    return { hash, index: it.index };
  });
}

/**
 * GET /v1/evidence/receipts/:hash or /v1/ai/receipts/:hash, in the API's shape: a judge receipt before its reveal time
 * (the pot's cutoff) is the verdict and the numbers only; after it, and for a vote, the whole receipt under `receipt`.
 */
export function mockEvidenceReceipt(hash: string): Record<string, unknown> | null {
  const r = mockEvidence().receipts[hash];
  if (!r) return null;
  const head = { hash, kind: r.kind, marketId: r.marketId, revealAt: r.revealAt };
  if (r.kind === 'evidence' && now() < r.revealAt) {
    const a = (r.body.answer ?? {}) as Record<string, unknown>;
    return {
      ...head,
      redacted: true,
      index: typeof r.body.index === 'number' ? r.body.index : null,
      verdict: a.verdict ?? null,
      pRefresh: a.pRefresh ?? null,
      pAfter: a.pAfter ?? null,
      duplicateOf: a.duplicateOf ?? null,
    };
  }
  return { ...head, redacted: false, receipt: r.body };
}

// ------------------------------------------------------------------ the program's side of actions 16 and 17

/** EVIDENCE_COMMIT on the demo venue: the item at the end of the queue. Returns the stake the kind-7 note holds. */
export function mockEvidenceCommit(p: { marketId: string; itemId: string; contentHash: string; stake: bigint; dryRun?: boolean }): bigint {
  const s = mockEvidence();
  const pot = s.pots[p.marketId];
  if (!pot) throw new DataError('relayer-refused', 'This market has no evidence pot.', 'EvidencePotNotFound. Nothing was spent.');
  const at = now();
  if (pot.closed || at >= pot.cutoff) throw new DataError('market-expired', 'Sending evidence for this market has closed.', 'EvidenceCutoffPassed. Nothing was spent.');
  if (p.stake !== MOCK_EVIDENCE_STAKE) throw new DataError('relayer-refused', 'The stake must be the pot’s stake.', 'EvidenceWrongStake. Nothing was spent.');
  if (s.items.some((x) => x.itemId === p.itemId)) throw new DataError('relayer-refused', 'This evidence item already exists.', 'AccountAlreadyInUse. Nothing was spent.');
  if (p.dryRun) return p.stake;
  updateEvidence((e) => {
    const q = e.pots[p.marketId]!;
    e.items.push({
      marketId: p.marketId,
      index: q.items,
      itemId: p.itemId,
      contentHash: p.contentHash,
      committedAt: at,
      tx: null,
      verdict: 0,
      judged: false,
      pRefresh: null,
      pAfter: null,
      receiptHash: null,
      claimed: false,
    });
    q.items += 1;
  });
  return p.stake;
}

/** The commit's transaction, once the demo relayer has a signature for it. */
export function mockEvidenceSetTx(itemId: string, tx: string): void {
  updateEvidence((e) => {
    const it = e.items.find((x) => x.itemId === itemId);
    if (it) it.tx = tx;
  });
}

/** The winner a claim pays on: the resolved outcome, 0 for a cancelled market; null while the market is not final. */
function finalWinner(marketId: string): number | null {
  const v = mockVenue().markets[marketId];
  if (!v) return null;
  const m = mockVenueSummary(v);
  if (m.status === 'cancelled') return 0;
  return m.status === 'resolved' && m.winner ? m.winner : null;
}

/** The advance an item can take while its market is not final (design §3.5; the SDK's evidenceAdvanceDue). */
const advanceOf = (it: MockItem, n: number): bigint =>
  evidenceAdvanceDue({ stake: MOCK_EVIDENCE_STAKE, judged: it.judged, verdict: it.verdict, delta: deltaOf(it, n), prepaid: BigInt(it.prepaid ?? '0'), claimed: it.claimed });

/** What the demo item's note still holds: the stake less its advance. */
export const mockEvidenceRest = (itemId: string): bigint => {
  const it = mockEvidence().items.find((x) => x.itemId === itemId);
  return MOCK_EVIDENCE_STAKE - BigInt(it?.prepaid ?? '0');
};

/**
 * EVIDENCE_CLAIM on the demo venue once its market is final: the item's payout (design §3.3) less the advance it took
 * (evidenceClaimPayout).
 */
export function mockEvidenceClaim(p: { itemId: string; dryRun?: boolean }): bigint {
  const s = mockEvidence();
  const it = s.items.find((x) => x.itemId === p.itemId);
  if (!it) throw new DataError('not-found', 'This evidence item is not on this cluster.');
  if (it.claimed) throw new DataError('relayer-refused', 'This evidence was already claimed.', 'EvidenceAlreadyClaimed. Nothing was spent.');
  const pot = s.pots[it.marketId];
  if (!pot || !mockVenue().markets[it.marketId]) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  const winner = finalWinner(it.marketId);
  if (winner === null) throw new DataError('market-expired', 'You can claim once the market is resolved.', 'market_not_final. Nothing was spent.');
  const pay = evidenceClaimPayout(
    { subsidy: MOCK_EVIDENCE_SUBSIDY, pos: pot.pos.map(BigInt), neg: pot.neg.map(BigInt) },
    { stake: MOCK_EVIDENCE_STAKE, judged: it.judged, delta: deltaOf(it, pot.n), prepaid: BigInt(it.prepaid ?? '0') },
    winner,
  );
  if (p.dryRun) return pay;
  updateEvidence((e) => {
    const x = e.items.find((y) => y.itemId === p.itemId)!;
    x.claimed = true;
    const q = e.pots[x.marketId]!;
    q.claimed += 1;
    q.paid = String(BigInt(q.paid ?? '0') + pay);
  });
  return pay;
}

/**
 * The demo venue's advance (design §3.5): EVIDENCE_CLAIM of exactly the item's advance before its market is final, paid
 * from the pot now; the claim pays the rest. Refused as the program refuses it.
 */
export function mockEvidenceAdvance(p: { itemId: string; dryRun?: boolean }): bigint {
  const s = mockEvidence();
  const it = s.items.find((x) => x.itemId === p.itemId);
  if (!it) throw new DataError('not-found', 'This evidence item is not on this cluster.');
  if (it.claimed) throw new DataError('relayer-refused', 'This evidence was already claimed.', 'EvidenceAlreadyClaimed. Nothing was spent.');
  const pot = s.pots[it.marketId];
  if (!pot || !mockVenue().markets[it.marketId]) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  if (finalWinner(it.marketId) !== null) throw new DataError('relayer-refused', 'The market has a result: claim this evidence instead.', 'evidence_wrong_stake. Nothing was spent.');
  if (BigInt(it.prepaid ?? '0') > 0n) throw new DataError('relayer-refused', 'This evidence already took its advance.', 'evidence_advance_taken. Nothing was spent.');
  const amount = advanceOf(it, pot.n);
  if (amount === 0n) throw new DataError('relayer-refused', 'Only evidence judged "new information" takes an advance.', 'evidence_no_advance. Nothing was spent.');
  if (p.dryRun) return amount;
  updateEvidence((e) => {
    const x = e.items.find((y) => y.itemId === p.itemId)!;
    x.prepaid = String(amount);
    const q = e.pots[x.marketId]!;
    q.paid = String(BigInt(q.paid ?? '0') + amount);
  });
  return amount;
}

// ------------------------------------------------------------------ GET /v1/quote for actions 16 and 17

/**
 * The demo relayer's quote for an evidence action (services/api venue/quote.ts). evidence_commit: `market` = the
 * EvidencePot, `amount` = the stake; it answers `amount` = stake + fee (the out_amount to prove) and `expected_output`
 * = the stake. evidence_claim: `market` = the EvidenceItem, `amount` = its stake; `expected_output` = payout − fee.
 */
export function mockEvidenceQuote(q: { action: 'evidence_commit' | 'evidence_claim'; amount: bigint; market: string }): QuoteResponse {
  const cfg = mockConfig();
  const fee = BigInt(cfg.minFee);
  const s = mockEvidence();
  const base = {
    action: q.action,
    market: q.market,
    side: null,
    min_output: '0',
    slippage_bps: 0,
    relayer_fee: String(fee),
    pmamm_fee: '0',
    network_rent_lamports: '0',
    network_fee_lamports: '0',
    network_cost_usdc: '0',
    relayer_margin_usdc: String(fee),
    sol_usd: 0,
    creates_token_account: false,
    price_before: null,
    price_after: null,
    avg_price: null,
    fee_recipient: cfg.relayerFeeAccount,
    valid_until_suggested: now() + 600,
    max_fee: String(cfg.maxFee),
    listed: null,
    buy_cap: null,
  };
  if (q.action === 'evidence_commit') {
    const pot = Object.values(s.pots).find((x) => evidencePotAddress(BigInt(x.marketId)).toBase58() === q.market);
    if (!pot) throw new DataError('not-found', 'This market has no evidence pot.', 'evidence_pot_not_found');
    if (pot.closed || now() >= pot.cutoff) throw new DataError('market-expired', 'Sending evidence for this market has closed.', 'evidence_cutoff_passed. Nothing was spent.');
    if (q.amount !== MOCK_EVIDENCE_STAKE) throw new DataError('relayer-refused', 'The stake must be the pot’s stake.', 'evidence_wrong_stake. Nothing was spent.');
    return {
      ...base,
      amount: String(MOCK_EVIDENCE_STAKE + fee),
      expected_output: String(MOCK_EVIDENCE_STAKE),
      evidence: { market_id: pot.marketId, pot: q.market, item: null, stake: String(MOCK_EVIDENCE_STAKE), cutoff: pot.cutoff, creates_item_account: true, payout: null, winner: null },
    };
  }
  const it = s.items.find((x) => evidenceItemAddress(BigInt(x.itemId)).toBase58() === q.market);
  if (!it) throw new DataError('not-found', 'This evidence item is not on this cluster.', 'evidence_item_not_found');
  const pot = s.pots[it.marketId]!;
  if (it.claimed) throw new DataError('relayer-refused', 'This evidence was already claimed.', 'evidence_already_claimed. Nothing was spent.');
  const rest = mockEvidenceRest(it.itemId);
  const final = finalWinner(it.marketId) !== null;
  // Before the result, the whole rest of the note waits; any other amount asks for the advance (exactly it).
  if (!final && q.amount === rest) throw new DataError('market-expired', 'You can claim once the market is resolved.', 'market_not_final. Nothing was spent.');
  const advance = !final;
  if (final && q.amount !== rest) throw new DataError('relayer-refused', 'A claim spends what the note still holds: the stake less any advance.', 'evidence_wrong_stake. Nothing was spent.');
  const pay = advance ? mockEvidenceAdvance({ itemId: it.itemId, dryRun: true }) : mockEvidenceClaim({ itemId: it.itemId, dryRun: true });
  if (advance && q.amount !== pay) throw new DataError('relayer-refused', 'An advance spends exactly the item’s advance.', 'evidence_wrong_advance. Nothing was spent.');
  if (pay === 0n) throw new DataError('relayer-refused', 'This evidence lost its stake, so there is nothing to claim.', 'evidence_lost. Nothing was spent.');
  if (pay <= fee) throw new DataError('relayer-refused', 'This would pay no more than the relayer fee, so there is nothing to claim.', 'proceeds_below_fee. Nothing was spent.');
  return {
    ...base,
    amount: String(q.amount),
    expected_output: String(pay - fee),
    evidence: {
      market_id: it.marketId,
      pot: evidencePotAddress(BigInt(it.marketId)).toBase58(),
      item: q.market,
      stake: String(MOCK_EVIDENCE_STAKE),
      cutoff: pot.cutoff,
      creates_item_account: false,
      payout: String(pay),
      winner: finalWinner(it.marketId),
      advance,
      prepaid: it.prepaid ?? '0',
    },
  };
}
