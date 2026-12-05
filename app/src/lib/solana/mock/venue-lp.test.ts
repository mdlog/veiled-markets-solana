// The demo venue's LP_WITHDRAW under the founder tranche (market_ops.rs `lp_withdraw`): MKT_CREATE's units are the
// creator's founder LP (class 1) and alone take the creator fee; LP_ADD's (class 0) share the pool less that fee.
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
  return { ...real, FEATURES: { ...real.FEATURES, venueMarkets: true, liquidity: true, resolution: true } };
});

import { mockChain } from './chain';
import { MOCK_VENUE_PARAMS, mockVenue, mockVenueExecute, mockVenueMarket, mockVenuePublic, mockVenueQuote } from './venue';

const start = Date.now();
const nowSec = () => Math.floor(Date.now() / 1000);
const USDC = 1_000_000n;
const CREATED = 100n * USDC;
const ADDED = 50n * USDC;

let n = 0;
const exec = (p: Omit<Parameters<typeof mockVenueExecute>[0], 'signature' | 'minOutput'> & { minOutput?: bigint }) =>
  mockVenueExecute({ minOutput: 0n, signature: `sig-${++n}`, ...p });
const quote = (market: string, lp: bigint, side: number) => BigInt(mockVenueQuote({ market, action: 'lp_withdraw', amount: lp, side }).out);
const state = (id: string) => mockVenue().markets[id]!;

/** A market created with 100 USDC of liquidity (plus the creation fee), 50 USDC of LP added, three buys (fees accrue),
 * then cancelled by the admin. */
function cancelledMarket(): string {
  const close = nowSec() + 2 * 3_600;
  const v = exec({
    action: 'create', market: '', outcome: 2, amount: CREATED + MOCK_VENUE_PARAMS.creationFee,
    create: { metadata: { question: `Founder LP test ${start} ${n}?`, outcomeLabels: ['Yes', 'No'], description: 'test', category: 1, resolutionSource: 'https://example.com' }, closeTs: close, resolutionDeadline: close + 10 * 86_400 },
  }).market;
  exec({ action: 'lp_add', market: v.id, outcome: 0, amount: ADDED });
  for (const [o, amt] of [[1, 10n], [2, 7n], [1, 4n]] as const) exec({ action: 'buy', market: v.id, outcome: o, amount: amt * USDC });
  mockVenuePublic(v.id, 'admin', { name: 'cancel_market' }, { admin: true });
  return v.id;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start);
  mockChain.reset();
});
afterEach(() => vi.useRealTimers());

describe('demo venue: the founder LP tranche', () => {
  it('mints the creator founder units and reports them in the market detail', () => {
    const id = cancelledMarket();
    const v = state(id);
    expect(v.founderLp).toBe(CREATED);
    expect(v.totalLp).toBe(CREATED + ADDED);
    expect(v.creatorFees).toBeGreaterThan(0n);
    expect(mockVenueMarket(id)).toMatchObject({ founder_lp: String(CREATED), creator_paid: '0' });
  });

  it('pays the creator fee to the founder LP alone, and the rest pro rata', () => {
    const id = cancelledMarket();
    const v = state(id);
    const pool = v.m.marketCredits - v.traderCollateral;
    const unpaid = v.creatorFees < pool ? v.creatorFees : pool;
    const regular = (ADDED * (pool - unpaid)) / v.totalLp;
    const founder = (CREATED * (pool - unpaid)) / v.totalLp + unpaid;
    expect(quote(id, ADDED, 0)).toBe(regular);
    expect(quote(id, CREATED, 1)).toBe(founder);

    // The late LP gets no creator fee; the founder gets all of it, and the two exits empty the pool but for rounding.
    expect(exec({ action: 'lp_withdraw', market: id, outcome: 0, amount: ADDED }).usdcOut).toBe(regular);
    expect(exec({ action: 'lp_withdraw', market: id, outcome: 1, amount: CREATED }).usdcOut).toBe(founder);
    const after = state(id);
    expect(after).toMatchObject({ totalLp: 0n, founderLp: 0n, creatorPaid: unpaid });
    expect(pool - regular - founder).toBeGreaterThanOrEqual(0n);
    expect(pool - regular - founder).toBeLessThanOrEqual(2n);
  });

  it('pays the same whatever the order, and splits the fee across partial founder exits', () => {
    const id = cancelledMarket();
    const v = state(id);
    const pool = v.m.marketCredits - v.traderCollateral;
    const unpaid = v.creatorFees < pool ? v.creatorFees : pool;
    const half = CREATED / 2n;
    const first = exec({ action: 'lp_withdraw', market: id, outcome: 1, amount: half }).usdcOut;
    expect(state(id)).toMatchObject({ founderLp: CREATED - half, creatorPaid: (unpaid * half) / CREATED });
    const second = exec({ action: 'lp_withdraw', market: id, outcome: 1, amount: CREATED - half }).usdcOut;
    const regular = exec({ action: 'lp_withdraw', market: id, outcome: 0, amount: ADDED }).usdcOut;
    expect(regular).toBe((ADDED * (pool - unpaid)) / v.totalLp);
    expect(state(id).creatorPaid).toBe(unpaid);
    expect(pool - first - second - regular).toBeLessThanOrEqual(3n);
    expect(pool - first - second - regular).toBeGreaterThanOrEqual(0n);
  });

  it('refuses a class beyond its own units, and any side but 0 or 1', () => {
    const id = cancelledMarket();
    expect(() => quote(id, ADDED + 1n, 0)).toThrow(/no LP units/);
    expect(() => exec({ action: 'lp_withdraw', market: id, outcome: 1, amount: CREATED + 1n })).toThrow(/no LP units/);
    expect(() => exec({ action: 'lp_withdraw', market: id, outcome: 2, amount: USDC })).toThrow(/LP class/);
    // Nothing was booked by the refusals.
    expect(state(id)).toMatchObject({ totalLp: CREATED + ADDED, founderLp: CREATED, creatorPaid: 0n });
  });

  it('pays every unit the whole pool on a market stored before the tranche (no founder units)', () => {
    const id = cancelledMarket();
    mockChain.update((s) => {
      const m = (s as unknown as { venue: { markets: Record<string, Record<string, unknown>> } }).venue.markets[id]!;
      delete m.founderLp;
      delete m.creatorPaid;
    });
    const v = state(id);
    const pool = v.m.marketCredits - v.traderCollateral;
    expect(quote(id, ADDED, 0)).toBe((ADDED * pool) / v.totalLp);
    expect(() => quote(id, USDC, 1)).toThrow(/no LP units/);
    expect(mockVenueMarket(id)).toMatchObject({ founder_lp: '0', creator_paid: '0' });
  });
});
