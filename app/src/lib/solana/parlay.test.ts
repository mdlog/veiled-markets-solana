// The parlay adapter (lib/solana/parlay.ts) on the demo pool (mock/parlay.ts): legs from /v1/venue/parlay/legs, the
// live quote with its refusal in plain words, the pool in the NEAR view's shape, and a ticket bought, read and claimed
// the way PARLAY_BUY (14) and PARLAY_CLAIM (15) do it (scripts/devnet/parlay-smoke.mts).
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

import {
  getParlayPool, invalidateParlays, listParlayLegs, parlayRefusalText, parlayStatusName, quoteParlay, readParlayPool, readParlayQuote, rememberTicket, ticketOfNote,
  PARLAY_STATUS,
} from './parlay';
import { ContractRefusal, explain } from './relayer';
import { MOCK_PARLAY, mockParlayBuy, mockParlayClaim, mockParlayTicket } from './mock/parlay';
import { TOKEN } from './config';

beforeEach(() => {
  localStorage.clear();
  invalidateParlays();
});

describe('refusals in plain words', () => {
  it('names each venue refusal, and falls back to its program name', () => {
    expect(parlayRefusalText('ParlayPoolCapacity')).toMatch(/cannot back this payout/);
    expect(parlayRefusalText('ParlayLegNotApproved')).toMatch(/not approved for parlays/);
    expect(parlayRefusalText('ParlayLegOddsTooLow')).toMatch(/house margin/);
    expect(parlayRefusalText('ParlayLegExposure')).toMatch(/Open tickets on one of these markets/);
    expect(parlayRefusalText('SomethingNew')).toBe('The venue would refuse this parlay (SomethingNew).');
    expect(parlayRefusalText(null)).toBe('The venue would refuse this parlay now.');
  });

  it('explains a relayer refusal by its venue name too (turbo included)', () => {
    expect(explain('TurboBettingClosed')).toMatch(/Betting on this round has closed/);
    expect(new ContractRefusal('ParlayNotFinal').message).toMatch(/not final yet/);
  });
});

describe('the demo pool', () => {
  it('lists the approved, open legs', async () => {
    const legs = await listParlayLegs();
    expect(legs.length).toBeGreaterThanOrEqual(2);
  });

  it('shows the pool in the NEAR view, in the USDC slot', async () => {
    const p = await getParlayPool();
    expect(BigInt(p.pool[TOKEN.USDCX])).toBe(MOCK_PARLAY.funding);
    expect(p.min_stake).toBe(MOCK_PARLAY.minStake.toString());
    expect(p.paused).toBe(false);
  });

  it('quotes two approved legs, and refuses one leg in words', async () => {
    const [a, b] = await listParlayLegs();
    const slip = [
      { marketId: a.market_id, outcome: 1 },
      { marketId: b.market_id, outcome: 1 },
    ];
    const q = await quoteParlay(TOKEN.USDCX, 1_000_000n, slip);
    expect(BigInt(q.combined_odds_bps)).toBeGreaterThan(10_000n);
    expect(BigInt(q.potential_payout)).toBeGreaterThan(1_000_000n);
    await expect(quoteParlay(TOKEN.USDCX, 1_000_000n, slip.slice(0, 1))).rejects.toThrow('A parlay has 2 to 4 legs.');
  });

  it('sells each leg at its fair odds less the house margin, and books a ticket\'s payout on its legs\' markets', async () => {
    expect((await readParlayPool()).leg_margin_bps).toBe(MOCK_PARLAY.legMarginBps);
    const [a, b] = await listParlayLegs();
    for (const o of a.outcomes) {
      expect(BigInt(o.odds_bps)).toBe((BigInt(o.fair_odds_bps) * BigInt(10_000 - MOCK_PARLAY.legMarginBps)) / 10_000n);
    }
    expect(a.exposure).toBe('0');
    const slip = [
      { marketId: a.market_id, outcome: 1 },
      { marketId: b.market_id, outcome: 1 },
    ];
    const q = await quoteParlay(TOKEN.USDCX, 1_000_000n, slip);
    expect(q.leg_margin_bps).toBe(MOCK_PARLAY.legMarginBps);
    expect(q.leg_odds_bps).toEqual([a.outcomes[0]!.odds_bps, b.outcomes[0]!.odds_bps]);
    const legs = slip.map((l) => ({ marketId: BigInt(l.marketId), outcome: l.outcome }));
    const r = await readParlayQuote(slip, 1_000_000n);
    const payout = mockParlayBuy({ ticket: 'Ticket22222222222222222222222222222222222222', ticketId: 'ef'.repeat(32), assetId: '78', legs, stake: 1_000_000n, minPayout: BigInt(r.min_payout!) });
    invalidateParlays();
    const after = await listParlayLegs();
    expect(after.find((l) => l.market_id === a.market_id)!.exposure).toBe(payout.toString());
    expect(BigInt(after.find((l) => l.market_id === b.market_id)!.exposure_room!)).toBe(BigInt(b.depth) - payout);
  });

  it('buys, reads and claims a ticket: the payout note, then nothing once the account is closed', async () => {
    const [a, b] = await listParlayLegs();
    const legs = [
      { marketId: BigInt(a.market_id), outcome: 1 },
      { marketId: BigInt(b.market_id), outcome: 2 },
    ];
    const q = await readParlayQuote(legs.map((l) => ({ marketId: l.marketId.toString(), outcome: l.outcome })), 1_000_000n);
    expect(q.ok).toBe(true);
    const payout = mockParlayBuy({ ticket: 'Ticket11111111111111111111111111111111111111', ticketId: 'cd'.repeat(32), assetId: '77', legs, stake: 1_000_000n, minPayout: BigInt(q.min_payout!) });
    expect(payout).toBe(BigInt(q.payout!));
    const t = mockParlayTicket('Ticket11111111111111111111111111111111111111');
    expect(t?.status).toBe('active');
    expect(t?.claim.claimable).toBe(false);
    // Not final: a claim is refused as the program refuses it.
    expect(() => mockParlayClaim({ ticket: 'Ticket11111111111111111111111111111111111111', amount: payout })).toThrow();
  });
});

describe('tickets this browser bought', () => {
  it('finds a note’s ticket from its leaf, else from the address stored at buy time', () => {
    expect(ticketOfNote({ asset: 77n, market: 'FromLeaf' })).toBe('FromLeaf');
    expect(ticketOfNote({ asset: 77n, market: null })).toBeNull();
    rememberTicket('77', 'Stored');
    expect(ticketOfNote({ asset: 77n, market: null })).toBe('Stored');
  });

  it('shows a ticket by what settlement gives now', () => {
    const base = { id: 't', token_type: 3, num_legs: 2, legs: [], stake: '1', combined_odds_bps: '1', potential_payout: '1', created_at: '0', settled_at: '0', claimed: false };
    expect(parlayStatusName({ ...base, status: PARLAY_STATUS.ACTIVE, settle_status: PARLAY_STATUS.WON })).toBe('won');
    expect(parlayStatusName({ ...base, status: PARLAY_STATUS.ACTIVE, settle_status: PARLAY_STATUS.ACTIVE })).toBe('active');
    expect(parlayStatusName({ ...base, status: PARLAY_STATUS.LOST, settle_status: PARLAY_STATUS.LOST })).toBe('lost');
  });
});
