// The demo evidence pots (?source=mock): what GET /v1/evidence/:marketId, the content and receipt routes, the AI judge
// and the AI resolver do on devnet, simulated in this browser with the program's own maths (design §3; the SDK twin
// in evidence-sdk-shim.ts). Stored inside the demo chain (mock/chain.ts), so "Reset demo pool" clears it.
//
// Seeded (with the `evidence` flag on): a pot on the stablecoin market with judged items and the forecast path, the
// resolved Fed market's pot with its content revealed, and the short demo market's pot (mock/venue.ts
// MOCK_EVIDENCE_DEMO). The demo judge reads a new item a few seconds after its content arrives and moves the forecast;
// an item whose content never arrives is ruled "could not be checked" after 3 minutes, as on devnet. The demo AI
// resolver votes on a pot's market once its trading has closed, with a receipt link in the vote's evidence.
import { FEATURES } from '../config';
import { DataError } from '../errors';
import { evidenceContentHash, evidenceDeltas, evidencePayout } from '../evidence-sdk-shim';
import { toHex } from '../hex';
import { mockChain } from './chain';
import { AI_RECEIPT_BASE, FED_AI_RECEIPT, FED_AI_RECEIPT_HASH, MOCK_AI_VOTER, receiptHash } from './ai-voter';
import { seededSignature } from './fixtures';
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
  closed: boolean;
  /** What the demo judge leans toward when it reads new evidence, and what the demo AI votes. */
  truth: number;
  path: { t: number; p: number[]; source: 'open' | 'refresh' | 'item'; index?: number }[];
}

interface MockItem {
  marketId: string;
  index: number;
  itemId: string;
  contentHash: string;
  committedAt: number;
  tx: string;
  verdict: number;
  judged: boolean;
  pRefresh: number[] | null;
  pAfter: number[] | null;
  receiptHash: string | null;
  claimed: boolean;
  content?: { note: string; links: string[]; salt: string };
  /** When the content arrived (the judge reads it MOCK_JUDGE_DELAY later). */
  contentAt?: number;
}

export interface MockEvidenceState {
  pots: Record<string, MockPot>;
  items: MockItem[];
  receipts: Record<string, Record<string, unknown>>;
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

const judgeReceipt = (marketId: string, it: Pick<MockItem, 'index' | 'verdict' | 'pRefresh' | 'pAfter'>, sources: string[], reasoning: string) => ({
  v: 1,
  kind: 'judge',
  market: marketId,
  index: it.index,
  verdict: it.verdict,
  p_refresh: it.pRefresh,
  p_after: it.pAfter,
  sources,
  reasoning,
  model: 'demo',
});

type SeedItem = { at: number; verdict: number; before: number[]; after: number[]; note?: string; links?: string[]; reasoning: string };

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
    const r = judgeReceipt(v.id, it, content?.links ?? [], s.reasoning);
    it.receiptHash = receiptHash(r);
    state.receipts[it.receiptHash] = r;
    return it;
  });
  const path: MockPot['path'] = [{ t: o.openedAt, p: o.p0, source: 'open' }];
  for (const it of items) path.push({ t: it.committedAt + 60, p: it.pAfter ?? o.p0, source: 'item', index: it.index });
  for (const r of o.refresh ?? []) path.push({ t: r.t, p: r.p, source: 'refresh' });
  path.sort((a, b) => a.t - b.t);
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
    closed: false,
    truth: o.truth,
    path,
  };
  state.items.push(...items);
}

function seeded(): MockEvidenceState {
  const state: MockEvidenceState = { pots: {}, items: [], receipts: { [FED_AI_RECEIPT_HASH]: FED_AI_RECEIPT } };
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
        { at: t0 + 26 * HOUR, verdict: 2, before: [4600, 3100, 2300], after: [4600, 3100, 2300], note: 'Solana passed Ethereum in stablecoin volume in early December.', links: [], reasoning: 'Says what item 0 already showed.' },
        { at: t0 + 40 * HOUR, verdict: 1, before: [4600, 3100, 2300], after: [4300, 2900, 2800], note: 'Tron’s USDT transfer volume is up 18% month on month in the first ten days of December, per Tronscan.', links: ['https://tronscan.org/#/data/stats'], reasoning: 'New and checkable; it narrows the gap for Tron.' },
        { at: t0 + 55 * HOUR, verdict: 4, before: [4300, 2900, 2800], after: [4300, 2900, 2800], note: 'Bitcoin ETFs took in $1.2B last week.', links: [], reasoning: 'About Bitcoin ETF flows, not stablecoin transfers.' },
        { at: t0 + 66 * HOUR, verdict: 1, before: [4300, 2900, 2800], after: [4000, 3400, 2600], note: 'A large USDC treasury move on Ethereum (2.1B) on 9 December counts as adjusted volume on the source.', links: ['https://etherscan.io/'], reasoning: 'One large transfer the source counts; it helps Ethereum for the month.' },
      ],
    });
  }
  const fed = venueByQuestion('Will the Fed cut rates');
  if (fed) {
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
      const fresh = !!it.content && (it.content.links.length > 0 || it.content.note.length >= 20);
      it.verdict = !it.content ? 3 : fresh ? 1 : 4;
      it.pRefresh = before;
      it.pAfter = it.verdict === 1 ? toward(before, pot.truth, 1500) : before;
      it.judged = true;
      const r = judgeReceipt(pot.marketId, it, it.content?.links ?? [], it.verdict === 1 ? 'New and checkable; it moves the forecast.' : it.verdict === 3 ? 'The content never arrived, so nothing could be checked.' : 'Too thin to say anything about this market.');
      it.receiptHash = receiptHash(r);
      s.receipts[it.receiptHash] = r;
      pot.forecast = it.pAfter;
      pot.judged += 1;
      pot.path.push({ t: at, p: it.pAfter, source: 'item', index: it.index });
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
    const receipt = {
      v: 1,
      kind: 'vote',
      question: v.metadata.question,
      outcome: pot.truth,
      outcome_label: v.metadata.outcomeLabels[pot.truth - 1] ?? `Outcome ${pot.truth}`,
      confidence: 0.94,
      sources: [v.metadata.resolutionSource],
      evidence_read: s.items.filter((x) => x.marketId === pot.marketId && x.verdict === 1).map((x) => x.index),
      reasoning: 'The resolution source settles it, and the judged evidence points the same way.',
      model: 'demo',
      at,
    };
    const hash = receiptHash(receipt);
    try {
      mockVenuePublic(v.pda, MOCK_AI_VOTER, { name: 'vote_outcome', outcome: pot.truth, evidence: `${AI_RECEIPT_BASE}${hash}` });
      updateEvidence((e) => {
        e.receipts[hash] = receipt;
      });
    } catch {
      // the market moved past voting meanwhile: the AI does not vote
    }
  }
}

// ------------------------------------------------------------------ the API's routes

/** GET /v1/evidence/:marketId: the pot, its forecast path and items; content and salt only from the cutoff. */
export function mockEvidenceView(marketId: string): unknown {
  if (!FEATURES.evidence) return { pot: null, forecast: [], items: [] };
  mockEvidenceTick();
  const s = mockEvidence();
  const pot = s.pots[marketId];
  if (!pot) return { pot: null, forecast: [], items: [] };
  const revealed = now() >= pot.cutoff;
  return {
    pot: {
      market_id: pot.marketId,
      n: pot.n,
      judge: 'AIjudge1111111111111111111111111111111111111',
      stake: String(MOCK_EVIDENCE_STAKE),
      subsidy: String(MOCK_EVIDENCE_SUBSIDY),
      cutoff: pot.cutoff,
      items: pot.items,
      judged: pot.judged,
      forecast: [...pot.forecast, 0, 0, 0, 0].slice(0, 4),
      pos: [...pot.pos, '0', '0', '0', '0'].slice(0, 4),
      neg: [...pot.neg, '0', '0', '0', '0'].slice(0, 4),
      claimed: pot.claimed,
      closed: pot.closed,
    },
    forecast: pot.path,
    items: s.items
      .filter((x) => x.marketId === marketId)
      .sort((a, b) => a.index - b.index)
      .map((x) => ({
        index: x.index,
        itemId: x.itemId,
        contentHash: x.contentHash,
        committedAt: x.committedAt,
        tx: x.tx,
        verdict: x.verdict,
        judged: x.judged,
        pRefresh: x.pRefresh,
        pAfter: x.pAfter,
        receiptHash: x.receiptHash,
        claimed: x.claimed,
        ...(revealed && x.content ? { content: x.content } : {}),
      })),
  };
}

/** POST /v1/evidence/:marketId/content: taken only for an item of that market with that hash (null = the API's 404). */
export function mockEvidencePostContent(marketId: string, c: { note: string; links: string[]; salt: string }): { hash: string; index: number } | null {
  if (c.note.length > 2000 || c.links.length > 2 || c.links.some((l) => !/^https:\/\//.test(l)) || !/^[0-9a-f]{64}$/.test(c.salt)) {
    throw new DataError('unknown', 'The API refused this content (a note up to 2,000 characters, up to two https links).');
  }
  const hash = toHex(evidenceContentHash({ market: marketId, ...c }));
  return updateEvidence((s) => {
    const it = s.items.find((x) => x.marketId === marketId && x.contentHash === hash);
    if (!it) return null;
    if (!it.content) {
      it.content = { note: c.note, links: c.links, salt: c.salt };
      it.contentAt = now();
    }
    return { hash, index: it.index };
  });
}

/** GET /v1/evidence/receipts/:hash (a judge receipt: verdict and numbers only before its pot's cutoff) or /v1/ai/receipts/:hash. */
export function mockEvidenceReceipt(hash: string): Record<string, unknown> | null {
  const s = mockEvidence();
  const r = s.receipts[hash];
  if (!r) return null;
  if (r.kind === 'judge') {
    const pot = s.pots[String(r.market)];
    if (pot && now() < pot.cutoff) return { v: r.v, kind: r.kind, market: r.market, index: r.index, verdict: r.verdict, p_refresh: r.p_refresh, p_after: r.p_after, redacted: true };
  }
  return r;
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
      tx: '',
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

/** EVIDENCE_CLAIM on the demo venue: the item's payout (design §3.3), once its market is final. */
export function mockEvidenceClaim(p: { itemId: string; dryRun?: boolean }): bigint {
  const s = mockEvidence();
  const it = s.items.find((x) => x.itemId === p.itemId);
  if (!it) throw new DataError('not-found', 'This evidence item is not on this cluster.');
  if (it.claimed) throw new DataError('relayer-refused', 'This evidence was already claimed.', 'EvidenceAlreadyClaimed. Nothing was spent.');
  const pot = s.pots[it.marketId];
  const v = mockVenue().markets[it.marketId];
  if (!pot || !v) throw new DataError('not-found', 'The market of this evidence is not on this cluster.');
  const m = mockVenueSummary(v);
  let pay: bigint;
  if (m.status === 'cancelled') pay = MOCK_EVIDENCE_STAKE;
  else if (m.status === 'resolved' && m.winner) {
    const w = m.winner - 1;
    const delta = it.judged && it.pRefresh && it.pAfter ? (evidenceDeltas(it.pRefresh, it.pAfter)[w] ?? 0n) : 0n;
    pay = evidencePayout(MOCK_EVIDENCE_STAKE, delta, MOCK_EVIDENCE_SUBSIDY, BigInt(pot.pos[w] ?? '0'), BigInt(pot.neg[w] ?? '0'));
  } else throw new DataError('market-expired', 'You can claim once the market is resolved.', 'EvidenceNotFinal. Nothing was spent.');
  if (p.dryRun) return pay;
  updateEvidence((e) => {
    const x = e.items.find((y) => y.itemId === p.itemId)!;
    x.claimed = true;
    e.pots[x.marketId]!.claimed += 1;
  });
  return pay;
}
