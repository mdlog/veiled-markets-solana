// The public data source the market pages read (lib/solana/index.ts): the services API adapted to the domain types,
// or the demo pool with ?source=mock. Only the selected source is ever called.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mode = vi.hoisted(() => ({ mock: false }));
vi.mock('./mode', () => ({ isMockData: () => mode.mock }));
const api = vi.hoisted(() => ({ marketList: vi.fn(), marketDetail: vi.fn(), quote: vi.fn(), readConfig: vi.fn(), readHealth: vi.fn(), readRadarMarket: vi.fn(), readRadarWallet: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api')>()), ...api }));

import { apiDataSource, dataSource } from './index';
import { getNearMarket, invalidateReads } from './chain';
import { mockMarkets } from './mock/source';
import { mockChain } from './mock/chain';

const ADDRESS = 'EhJ6UBkL2Tqco8f5qFyjfB6zqmDyFg9AKiTEtgKVhE6L';
const summary = {
  address: ADDRESS, market_id: '880012', name: 'Will the Fed cut rates?', authority: 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW',
  yes_mint: '4YLVxem1Cb8PtXQ2mx7YGr3HfFYWdwPyPrA1gU2oR311', no_mint: '4k7ucfJRWYHyuCSCSsNkHpc38Wkd9cLebGY2YBdurbbA', vault: '',
  start_ts: 1_700_000_000, end_ts: 4_000_000_000, status: 'live', resolved: false, winning_side: 0, price_yes: 0.71, price_no: 0.29,
  liquidity: '63900000000', pool_value: 63_900_000_000, seconds_left: 100, tradable: true, registered: true, curated: true, listed: true, buy_cap: '6390280000',
};

beforeEach(() => {
  mode.mock = false;
  invalidateReads();
  for (const f of Object.values(api)) f.mockReset();
});

describe('dataSource', () => {
  it('reads the services API and adapts its markets to the domain Market', async () => {
    api.marketList.mockResolvedValue({ markets: [summary] });
    const [m] = await dataSource().markets();
    expect(dataSource().kind).toBe('api');
    expect(m.address).toBe(ADDRESS);
    expect(m.marketId).toBe('880012');
    expect(m.price).toBeCloseTo(0.71);
    expect(m.listed).toBe(true);
    expect(m.maxBuy).toBe(6_390_280_000);
  });

  it('asks the API for a quote with the side as pm-AMM numbers it (YES 1, NO 2) and names the domain side back', async () => {
    api.quote.mockResolvedValue({ out: 10, amountIn: 5 });
    const q = await apiDataSource.quote({ market: ADDRESS, action: 'buy', side: 'no', amount: 5_000_000, slippageBps: 100 });
    expect(api.quote).toHaveBeenCalledWith({ action: 'buy', amount: 5_000_000n, market: ADDRESS, side: 2, slippageBps: 100 });
    expect(q).toMatchObject({ side: 'no', action: 'buy', market: ADDRESS });
  });

  it('serves the demo pool with ?source=mock, and never calls the API', async () => {
    mode.mock = true;
    const src = dataSource();
    expect(src.kind).toBe('mock');
    const markets = await src.markets();
    expect(markets.map((m) => m.address)).toEqual(mockMarkets().map((m) => m.address));
    const detail = await src.market(markets[0].address);
    expect(detail.address).toBe(markets[0].address);
    expect(Object.values(api).every((f) => f.mock.calls.length === 0)).toBe(true);
  });

  it("shows the demo admin's timelocked change in the demo pool's config, and drops it again", async () => {
    mode.mock = true;
    mockChain.reset();
    expect((await dataSource().config()).scheduledChange).toBeNull();
    mockChain.update((s) => { s.pending = { eta: 4_000_000_000, maxFee: 500_000 }; });
    expect((await dataSource().config()).scheduledChange).toEqual({ eta: 4_000_000_000, maxFee: 500_000 });
    mockChain.update((s) => { s.pending = null; });
    expect((await dataSource().config()).scheduledChange).toBeNull();
  });
});

describe('getNearMarket', () => {
  it('finds a share note\'s market by its pm-AMM market_id in the list (the API is keyed by address)', async () => {
    api.marketList.mockResolvedValue({ markets: [summary] });
    const m = await getNearMarket(880012n);
    expect(m?.id).toBe(ADDRESS);
    expect(api.marketDetail).not.toHaveBeenCalled();
  });

  it('answers null for a decimal id no pm-AMM market carries (a venue market), without a request for it', async () => {
    api.marketList.mockResolvedValue({ markets: [summary] });
    expect(await getNearMarket('1')).toBeNull();
  });

  it('reads the demo pool\'s markets with ?source=mock', async () => {
    mode.mock = true;
    const demo = mockMarkets()[0];
    expect((await getNearMarket(demo.marketId))?.id).toBe(demo.address);
    expect(api.marketList).not.toHaveBeenCalled();
  });
});
