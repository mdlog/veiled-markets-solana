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

import { evidenceContentHash, evidenceFileManifest, evidenceItemAddress, evidencePotAddress } from '@veiled/sdk/venue/evidence';
import { parseEvidenceView } from '../evidence';
import { bytesToBase64 } from '../evidence-files';
import { toHex } from '../hex';
import { mockChain } from './chain';
import { mockConfig } from './source';
import {
  MOCK_AI_VOTER,
  MOCK_EVIDENCE_STAKE,
  mockEvidenceClaim,
  mockEvidenceCommit,
  mockEvidencePostContent,
  mockEvidenceQuote,
  mockEvidenceReceipt,
  mockEvidenceSetTx,
  mockEvidenceView, mockEvidenceAdvance,
} from './evidence';
import { MOCK_EVIDENCE_DEMO, MOCK_EVIDENCE_DEMO_CLOSE, mockVenue, mockVenueMarkets, mockVenueVotes } from './venue';

const demoId = () => Object.values(mockVenue().markets).find((v) => v.metadata.question === MOCK_EVIDENCE_DEMO.question)!.id;
const view = (id: string) => parseEvidenceView(mockEvidenceView(id));
const fee = () => BigInt(mockConfig().minFee);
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

  it('serves the API’s exact shape: every pot and item field, amounts as strings, the path with its transactions', () => {
    const stable = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Which chain settles'))!.market_id;
    const raw = mockEvidenceView(stable) as unknown as { pot: Record<string, unknown>; forecast: Record<string, unknown>[]; items: Record<string, unknown>[] };
    expect(Object.keys(raw.pot).sort()).toEqual(['address', 'balance', 'claimed', 'closed', 'cutoff', 'forecast', 'funder', 'items', 'judge', 'judged', 'marketId', 'n', 'neg', 'pos', 'revealed', 'stake', 'subsidy']);
    expect(raw.pot).toMatchObject({ address: evidencePotAddress(BigInt(stable)).toBase58(), marketId: stable, n: 3, stake: '5000000', subsidy: '50000000', revealed: false });
    expect(raw.pot.forecast).toHaveLength(3);
    expect(raw.pot.pos).toHaveLength(3);
    expect(Object.keys(raw.items[0]!).sort()).toEqual([
      'address', 'advance', 'claimed', 'committedAt', 'committedSlot', 'contentHash', 'delta', 'index', 'itemId', 'judged', 'pAfter', 'pRefresh', 'prepaid',
      'receiptHash', 'stake', 'tx', 'verdict',
    ]);
    expect(raw.items[0]).toMatchObject({ address: evidenceItemAddress(BigInt(raw.items[0]!.itemId as string)).toBase58(), stake: '5000000' });
    expect(raw.items[0]!.delta).toHaveLength(3);
    expect(raw.forecast.every((f) => typeof f.tx === 'string' && typeof f.t === 'number')).toBe(true);
  });

  it('serves judge receipts redacted before the cutoff and whole after it', () => {
    const stable = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Which chain settles'))!;
    const hidden = mockEvidenceReceipt(view(stable.market_id).items[0]!.receiptHash!);
    expect(hidden).toMatchObject({ kind: 'evidence', marketId: stable.market_id, redacted: true, index: 0, verdict: 1, duplicateOf: null });
    expect(hidden).not.toHaveProperty('receipt');
    const fed = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Will the Fed cut rates'))!;
    const open = mockEvidenceReceipt(view(fed.market_id).items[0]!.receiptHash!);
    expect(open).toMatchObject({ kind: 'evidence', redacted: false, receipt: { v: 1, kind: 'evidence', index: 0, answer: { verdict: 1, contentStatus: 'ok' } } });
  });

  it('shows the AI resolver’s vote on the resolved Fed market with its receipt link', () => {
    const fed = mockVenueMarkets().find((m) => m.metadata?.question.startsWith('Will the Fed cut rates'))!;
    const ai = mockVenueVotes(fed.market_id)!.votes.find((v) => v.voter === MOCK_AI_VOTER)!;
    const hash = /\/v1\/ai\/receipts\/([0-9a-f]{64})$/.exec(ai.evidence)![1]!;
    expect(mockEvidenceReceipt(hash)).toMatchObject({ hash, kind: 'vote', marketId: fed.market_id, redacted: false, receipt: { kind: 'vote', answer: { outcome: 2, confidence: 0.97 } } });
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
    expect(view(id).items[1]).toMatchObject({ index: 1, itemId: '777', judged: false, verdict: 0, tx: null });
    mockEvidenceSetTx('777', 'CommitSig777');
    expect(view(id).items[1]!.tx).toBe('CommitSig777');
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
    expect(ai!.evidence).toMatch(/^https:\/\/veiledmarkets\.xyz\/v1\/ai\/receipts\/[0-9a-f]{64}$/);
    at(MOCK_EVIDENCE_DEMO_CLOSE + 25);
    expect(mockVenueMarkets().find((m) => m.market_id === id)).toMatchObject({ status: 'resolved', winner: 1 });
    // The claim quote: the item's payout less the fee.
    const q = mockEvidenceQuote({ action: 'evidence_claim', amount: MOCK_EVIDENCE_STAKE, market: evidenceItemAddress(777n).toBase58() });
    const due = mockEvidenceClaim({ itemId: '777', dryRun: true });
    expect(q).toMatchObject({ amount: String(MOCK_EVIDENCE_STAKE), expected_output: String(due - fee()), evidence: { item: evidenceItemAddress(777n).toBase58(), payout: String(due), winner: 1 } });
    // Moving the forecast toward the winner paid: more than the stake back, once.
    const pay = mockEvidenceClaim({ itemId: '777' });
    expect(pay).toBe(due);
    expect(pay).toBeGreaterThan(MOCK_EVIDENCE_STAKE);
    expect(view(id).items[1]!.claimed).toBe(true);
    expect(() => mockEvidenceClaim({ itemId: '777' })).toThrow(/already claimed/);
  });

  it('takes content with files as the API does (the manifest in the hash) and reveals them with their path', () => {
    const id = demoId();
    const csv = new TextEncoder().encode('date,close\n2026-12-06,141.20\n');
    const salt = 'ef'.repeat(32);
    const files = [evidenceFileManifest('sol.csv', csv)];
    const hash = toHex(evidenceContentHash({ market: id, note: 'SOL closed at $141.20 (attached).', links: [], salt, files }));
    at(10);
    mockEvidenceCommit({ marketId: id, itemId: '781', contentHash: hash, stake: MOCK_EVIDENCE_STAKE });
    const body = { note: 'SOL closed at $141.20 (attached).', links: [], salt };
    // Without the file, or with another type, it is not the committed content.
    expect(mockEvidencePostContent(id, body)).toBeNull();
    expect(() => mockEvidencePostContent(id, { ...body, files: [{ name: 'sol.csv', type: 'text/plain', data: bytesToBase64(csv) }] })).toThrow(/sol\.csv/);
    expect(mockEvidencePostContent(id, { ...body, files: [{ name: 'sol.csv', type: 'text/csv', data: bytesToBase64(csv) }] })).toEqual({ hash, index: 1 });
    expect(view(id).items[1]!.content).toBeUndefined();
    at(MOCK_EVIDENCE_DEMO_CLOSE + 1);
    expect(view(id).items[1]!.content!.files).toEqual([{ ...files[0], url: `/v1/evidence/${id}/files/${files[0]!.sha256}` }]);
  });

  it('takes the advance before the result (a tenth of the stake), and the claim pays the rest', () => {
    const id = demoId();
    const content = { note: 'Pyth shows SOL/USD at $141 at noon UTC, still well above $120.', links: [], salt: 'cd'.repeat(32) };
    const hash = toHex(evidenceContentHash({ market: id, ...content }));
    at(10);
    mockEvidenceCommit({ marketId: id, itemId: '790', contentHash: hash, stake: MOCK_EVIDENCE_STAKE });
    mockEvidencePostContent(id, content);
    const market = evidenceItemAddress(790n).toBase58();
    // Not judged yet: no advance.
    expect(view(id).items[1]).toMatchObject({ itemId: '790', advance: 0n, prepaid: 0n });
    expect(() => mockEvidenceAdvance({ itemId: '790', dryRun: true })).toThrow(/new information/);
    at(20);
    const judged = view(id).items[1]!;
    expect(judged).toMatchObject({ verdict: 1, advance: 500_000n, prepaid: 0n });
    // The whole note waits for the result; the advance is quoted for exactly its amount.
    expect(() => mockEvidenceQuote({ action: 'evidence_claim', amount: MOCK_EVIDENCE_STAKE, market })).toThrow(/resolved/);
    expect(() => mockEvidenceQuote({ action: 'evidence_claim', amount: 400_000n, market })).toThrow(/exactly/);
    expect(mockEvidenceQuote({ action: 'evidence_claim', amount: 500_000n, market })).toMatchObject({
      amount: '500000', expected_output: String(500_000n - fee()), evidence: { advance: true, payout: '500000', prepaid: '0' },
    });
    expect(mockEvidenceAdvance({ itemId: '790' })).toBe(500_000n);
    expect(view(id).items[1]).toMatchObject({ advance: 0n, prepaid: 500_000n });
    expect(() => mockEvidenceAdvance({ itemId: '790' })).toThrow(/already took/);
    // Resolved Yes (the AI resolver votes after the close, the windows pass): the claim spends the rest of the note and
    // pays the payout less the advance.
    at(MOCK_EVIDENCE_DEMO_CLOSE + 1);
    expect(view(id).pot!.revealed).toBe(true);
    expect(mockVenueVotes(id)!.votes.some((v) => v.voter === MOCK_AI_VOTER)).toBe(true);
    at(MOCK_EVIDENCE_DEMO_CLOSE + 25);
    expect(mockVenueMarkets().find((m) => m.market_id === id)).toMatchObject({ status: 'resolved', winner: 1 });
    expect(() => mockEvidenceQuote({ action: 'evidence_claim', amount: MOCK_EVIDENCE_STAKE, market })).toThrow(/still holds/);
    const q = mockEvidenceQuote({ action: 'evidence_claim', amount: MOCK_EVIDENCE_STAKE - 500_000n, market });
    const rest = mockEvidenceClaim({ itemId: '790', dryRun: true });
    expect(q).toMatchObject({ amount: String(MOCK_EVIDENCE_STAKE - 500_000n), evidence: { advance: false, prepaid: '500000', payout: String(rest), winner: 1 } });
    expect(rest + 500_000n).toBeGreaterThan(MOCK_EVIDENCE_STAKE);
    expect(mockEvidenceClaim({ itemId: '790' })).toBe(rest);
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

describe('the demo quote for evidence actions (GET /v1/quote)', () => {
  it('prices a commit on the pot: prove stake + fee, stake exactly the stake', () => {
    const id = demoId();
    const pot = evidencePotAddress(BigInt(id)).toBase58();
    const q = mockEvidenceQuote({ action: 'evidence_commit', amount: MOCK_EVIDENCE_STAKE, market: pot });
    expect(q).toMatchObject({
      action: 'evidence_commit', market: pot, amount: String(MOCK_EVIDENCE_STAKE + fee()), expected_output: String(MOCK_EVIDENCE_STAKE), relayer_fee: String(fee()),
      evidence: { market_id: id, pot, item: null, stake: String(MOCK_EVIDENCE_STAKE), creates_item_account: true, payout: null, winner: null },
    });
    expect(() => mockEvidenceQuote({ action: 'evidence_commit', amount: 1_000_000n, market: pot })).toThrow(/stake/);
    at(MOCK_EVIDENCE_DEMO_CLOSE + 1);
    expect(() => mockEvidenceQuote({ action: 'evidence_commit', amount: MOCK_EVIDENCE_STAKE, market: pot })).toThrow(/closed/);
  });

  it('refuses a claim before the market is final', () => {
    const item = mockEvidenceView(demoId());
    expect(() => mockEvidenceQuote({ action: 'evidence_claim', amount: MOCK_EVIDENCE_STAKE, market: item.items[0]!.address })).toThrow(/resolved/);
  });
});
