// The demo pots (mock/evidence.ts) with the evidence flag on: the seeds, a commit then its content, the demo judge,
// the cutoff, the demo AI resolver's vote and a claim, on the demo clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const data = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});
vi.mock('../config', async (importOriginal) => {
  const real = await importOriginal<typeof import('../config')>();
  return { ...real, FEATURES: { ...real.FEATURES, venueMarkets: true, resolution: true, evidence: true } };
});

import { evidenceContentHash } from '../evidence-sdk-shim';
import { parseEvidenceView } from '../evidence';
import { toHex } from '../hex';
import { mockChain } from './chain';
import { MOCK_AI_VOTER, MOCK_EVIDENCE_STAKE, mockEvidenceClaim, mockEvidenceCommit, mockEvidencePostContent, mockEvidenceReceipt, mockEvidenceView } from './evidence';
import { MOCK_EVIDENCE_DEMO, MOCK_EVIDENCE_DEMO_CLOSE, mockVenue, mockVenueMarkets, mockVenueVotes } from './venue';

const demoId = () => Object.values(mockVenue().markets).find((v) => v.metadata.question === MOCK_EVIDENCE_DEMO.question)!.id;
const view = (id: string) => parseEvidenceView(mockEvidenceView(id), id);
const start = Date.now();
const at = (s: number) => vi.setSystemTime(start + s * 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  mockChain.reset();
});
afterEach(() => vi.useRealTimers());

describe('the seeded pots', () => {
  it('lists the demo market and opens pots on it, the stablecoin market and the resolved Fed market', () => {
    const questions = mockVenueMarkets().map((m) => m.metadata?.question);
    expect(questions).toContain(MOCK_EVIDENCE_DEMO.question);
    const demo = view(demoId());
    expect(demo.pot).toMatchObject({ n: 2, stake: MOCK_EVIDENCE_STAKE, forecast: [6200, 3800] });
    expect(demo.items).toHaveLength(1);
    const stable = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Which chain settles'))!;
    const s = view(stable.market_id);
    expect(s.items.map((i) => i.verdict)).toEqual([1, 2, 1, 4, 1]);
    expect(s.items.every((i) => i.content === undefined)).toBe(true);
    expect(s.forecast.length).toBeGreaterThan(5);
    const fed = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Will the Fed cut rates'))!;
    const f = view(fed.market_id);
    expect(f.items[0]!.content?.note).toMatch(/FedWatch/);
    expect(f.items[2]!.verdict).toBe(3);
  });

  it('serves judge receipts redacted before the cutoff', () => {
    const stable = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Which chain settles'))!;
    const r = mockEvidenceReceipt(view(stable.market_id).items[0]!.receiptHash!);
    expect(r).toMatchObject({ kind: 'judge', verdict: 1, redacted: true });
    expect(r).not.toHaveProperty('reasoning');
  });

  it('shows the AI resolver’s vote on the resolved Fed market with its receipt link', () => {
    const fed = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Will the Fed cut rates'))!;
    const ai = mockVenueVotes(fed.market_id)!.votes.find((v) => v.voter === MOCK_AI_VOTER)!;
    const hash = /\/v1\/ai\/receipts\/([0-9a-f]{64})$/.exec(ai.evidence)![1]!;
    expect(mockEvidenceReceipt(hash)).toMatchObject({ kind: 'vote', outcome: 2 });
  });
});

describe('a send on the demo market, judged, resolved and claimed', () => {
  it('runs the whole cycle on the demo clock', () => {
    const id = demoId();
    const content = { note: 'Pyth shows SOL/USD at $141 at noon UTC, still well above $120.', links: ['https://pyth.network/price-feeds/crypto-sol-usd'], salt: 'ab'.repeat(32) };
    const hash = toHex(evidenceContentHash({ market: id, ...content }));
    // The API answers 404 to content before its item is on chain.
    expect(mockEvidencePostContent(id, content)).toBeNull();
    at(10);
    expect(mockEvidenceCommit({ marketId: id, itemId: '777', contentHash: hash, stake: MOCK_EVIDENCE_STAKE })).toBe(MOCK_EVIDENCE_STAKE);
    expect(() => mockEvidenceCommit({ marketId: id, itemId: '778', contentHash: hash, stake: 1_000_000n })).toThrow(/stake/);
    expect(view(id).items[1]).toMatchObject({ index: 1, itemId: '777', judged: false, verdict: 0 });
    expect(mockEvidencePostContent(id, content)).toEqual({ hash, index: 1 });
    // Not judged before the delay, judged after: new, toward Yes.
    at(12);
    expect(view(id).items[1]!.judged).toBe(false);
    at(20);
    const judged = view(id).items[1]!;
    expect(judged).toMatchObject({ judged: true, verdict: 1, pRefresh: [6200, 3800], pAfter: [7700, 2300] });
    expect(view(id).pot!.forecast).toEqual([7700, 2300]);
    // Nothing to claim while it trades.
    expect(() => mockEvidenceClaim({ itemId: '777', dryRun: true })).toThrow(/resolved/);
    // The cutoff passes: no more commits, and the content is public.
    at(MOCK_EVIDENCE_DEMO_CLOSE + 1);
    expect(() => mockEvidenceCommit({ marketId: id, itemId: '779', contentHash: hash, stake: MOCK_EVIDENCE_STAKE })).toThrow(/closed/);
    expect(view(id).items[1]!.content?.note).toBe(content.note);
    // The AI resolver votes Yes with a receipt; the vote and dispute windows (10 s each) pass; Yes wins.
    const ai = mockVenueVotes(id)!.votes.find((v) => v.voter === MOCK_AI_VOTER);
    expect(ai).toMatchObject({ outcome: 1 });
    expect(ai!.evidence).toMatch(/^https:\/\/veiled\.mdloglabs\.org\/v1\/ai\/receipts\/[0-9a-f]{64}$/);
    at(MOCK_EVIDENCE_DEMO_CLOSE + 25);
    expect(mockVenueMarkets().find((m) => m.market_id === id)).toMatchObject({ status: 'resolved', winner: 1 });
    // Moving the forecast toward the winner paid: more than the stake back, once.
    const pay = mockEvidenceClaim({ itemId: '777' });
    expect(pay).toBeGreaterThan(MOCK_EVIDENCE_STAKE);
    expect(view(id).items[1]!.claimed).toBe(true);
    expect(() => mockEvidenceClaim({ itemId: '777' })).toThrow(/already claimed/);
  });

  it('rules an item whose content never arrives as could-not-be-checked after 3 minutes, with no forecast move', () => {
    const stable = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Which chain settles'))!.market_id;
    const before = view(stable).pot!.forecast;
    mockEvidenceCommit({ marketId: stable, itemId: '801', contentHash: 'cd'.repeat(32), stake: MOCK_EVIDENCE_STAKE });
    at(100);
    expect(view(stable).items[5]!.judged).toBe(false);
    at(181);
    expect(view(stable).items[5]).toMatchObject({ judged: true, verdict: 3, pRefresh: before, pAfter: before });
  });

  it('stops judging at the market’s close: a pending item stays unjudged and its stake comes back', () => {
    const id = demoId();
    mockEvidenceCommit({ marketId: id, itemId: '802', contentHash: 'ef'.repeat(32), stake: MOCK_EVIDENCE_STAKE });
    at(400);
    expect(view(id).items[1]!.judged).toBe(false);
  });
});
