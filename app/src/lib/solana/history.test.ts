// API wave 4 on the demo venue (?source=mock): the chart's price history, the market's public trades, its phase, and a
// wallet's votes and bonds, in the shapes the services API answers (/history, /trades, `phase`, /votes?voter=).
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
vi.mock('./mode', async (importOriginal) => ({ ...(await importOriginal<typeof import('./mode')>()), isMockData: () => true }));
vi.mock('./config', async (importOriginal) => {
  const m = await importOriginal<typeof import('./config')>();
  return { ...m, FEATURES: { ...m.FEATURES, venueMarkets: true } };
});

import { chainPriceHistory } from './history';
import { mockVenueMarkets, mockVenuePublic, mockVenueTrades, mockVenueVoter } from './mock/venue';
import { phaseStatus } from './venue-resolution';
import { VENUE_STATUS } from './venue-advance';

const byQuestion = (q: string) => mockVenueMarkets().find((m) => m.metadata?.question === q)!;

beforeEach(() => localStorage.clear());

describe('price history', () => {
  it('starts at equal prices and follows each trade, oldest first, in ms', async () => {
    const m = byQuestion('Which chain settles the most stablecoin volume in December 2026?');
    const points = (await chainPriceHistory(m.market_id))!;
    expect(points.length).toBeGreaterThan(2);
    expect(points[0]!.p).toEqual([1 / 3, 1 / 3, 1 / 3]);
    for (let i = 1; i < points.length; i++) expect(points[i]!.t).toBeGreaterThanOrEqual(points[i - 1]!.t);
    expect(points[0]!.t).toBeGreaterThan(1e12);
    const last = points.at(-1)!.p;
    expect(last.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 2);
  });

  it('filters by time, and answers null for a market the venue does not have', async () => {
    const m = byQuestion('Which chain settles the most stablecoin volume in December 2026?');
    const all = (await chainPriceHistory(m.market_id))!;
    expect((await chainPriceHistory(m.market_id, all.at(-1)!.t))!.length).toBeGreaterThanOrEqual(1);
    expect(await chainPriceHistory('123')).toBeNull();
  });
});

describe('trades, newest first, paged by signature', () => {
  it('pages with `next`', () => {
    const m = byQuestion('Which chain settles the most stablecoin volume in December 2026?');
    const first = mockVenueTrades(m.market_id, { limit: 3 });
    expect(first.trades).toHaveLength(3);
    expect(first.next).toBe(first.trades[2]!.signature);
    const second = mockVenueTrades(m.market_id, { limit: 3, before: first.next! });
    expect(second.trades[0]!.signature).not.toBe(first.trades[0]!.signature);
    expect(first.trades.every((t) => t.kind === 'buy' || t.kind === 'sell')).toBe(true);
  });
});

describe('phase', () => {
  it('names each seeded market the way the API does, and the status badge follows it', () => {
    const phase = (q: string) => byQuestion(q).phase;
    expect(phase('Which chain settles the most stablecoin volume in December 2026?')).toBe('trading');
    expect(phase('Which team wins the 2026 League of Legends World Championship final?')).toBe('dispute_window');
    expect(phase('Did the EU AI Act general-purpose model obligations apply from 2 August 2025 without delay?')).toBe('committee');
    expect(phase('Will the Fed cut rates at its December 2026 meeting?')).toBe('resolved');
    expect(phaseStatus(byQuestion('Will the Fed cut rates at its December 2026 meeting?'))).toBe(VENUE_STATUS.RESOLVED);
  });
});

describe('a wallet’s votes and bonds (/v1/venue/votes?voter=)', () => {
  it('lists a bonded vote as locked until the market resolves', () => {
    const voter = 'Voter111111111111111111111111111111111111111';
    expect(mockVenueVoter(voter).votes).toHaveLength(0);
    const m = byQuestion('Where did SOL/USD close on Sunday 29 November 2026?');
    try {
      mockVenuePublic(m.market, voter, { name: 'close_market' });
    } catch {
      /* already closed */
    }
    mockVenuePublic(m.market, voter, { name: 'vote_outcome', outcome: 2, evidence: 'https://pyth.network' });
    const mine = mockVenueVoter(voter);
    expect(mine.votes).toHaveLength(1);
    expect(mine.votes[0]).toMatchObject({ market_id: m.market_id, outcome: 2, claim: { state: 'locked' } });
    expect(['voting', 'closed']).toContain(mine.votes[0]!.phase);
  });
});
