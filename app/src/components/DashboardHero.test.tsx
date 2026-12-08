// The owner asked for the Turbo chart on the dashboard without grid lines: the faint price lines across the plot and
// the square grid printed behind the hero card both go. Turbo is a venue feature (FEATURES.turbo, off on Solana for
// now): with it off, the hero slides through the live pm-AMM markets instead, and "New Market" (FEATURES.create) is
// not offered.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Market } from '@/lib/store';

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
// The countdown is not under test (and its global ticker has no server snapshot).
vi.mock('@/hooks/useGlobalTicker', () => ({
  useLiveCountdown: (_deadline?: number, fallback?: string) => fallback ?? '1d 0h 0m',
}));
// Each test sets the flags it describes.
const flags = vi.hoisted(() => ({ turbo: false, create: false }));
vi.mock('@/lib/solana/config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/solana/config')>();
  return {
    ...real,
    FEATURES: new Proxy(real.FEATURES, {
      get: (t, k) => (k === 'turbo' || k === 'create' ? flags[k] : t[k as keyof typeof t]),
    }),
  };
});
// The live Turbo view streams prices from the oracle; only what the hero asks of it is under test.
const rollingViewProps: Record<string, unknown>[] = [];
vi.mock('./TurboRollingView', () => ({
  TurboRollingView: (props: Record<string, unknown>) => {
    rollingViewProps.push(props);
    return null;
  },
}));

import { DashboardHero } from './DashboardHero';

const renderHero = (markets: Market[] = []) =>
  renderToStaticMarkup(
    <DashboardHero markets={markets} activityFeed={[]} onCreateMarket={() => {}} onMarketClick={() => {}} />,
  );

const pmAmmMarket: Market = {
  id: 'EhJ6UBkL2Tqco8f5qFyjfB6zqmDyFg9AKiTEtgKVhE6L',
  address: 'EhJ6UBkL2Tqco8f5qFyjfB6zqmDyFg9AKiTEtgKVhE6L',
  question: 'Will the Fed cut rates at the 16 Dec FOMC meeting?',
  category: 0,
  numOutcomes: 2,
  outcomeLabels: ['Yes', 'No'],
  deadline: 1_000n,
  resolutionDeadline: 2_000n,
  status: 1,
  yesReserve: 3_000_000n,
  noReserve: 3_000_000n,
  reserve3: 0n,
  reserve4: 0n,
  totalLiquidity: 6_000_000n,
  totalLPShares: 6_000_000n,
  outcomePrices: [0.71, 0.29],
  outcomePercentages: [71, 29],
  outcomePayouts: [1.4, 3.4],
  totalVolume: 0n,
  totalBets: 0,
  totalYesIssued: 0n,
  totalNoIssued: 0n,
  timeRemaining: '14d 1h 0m',
  deadlineTimestamp: Date.now() + 14 * 86_400_000,
  tokenType: 'USDCX',
};

describe('DashboardHero Turbo chart', () => {
  it('asks the Turbo chart to leave out its grid lines', () => {
    flags.turbo = true;
    try {
      rollingViewProps.length = 0;
      renderHero();

      expect(rollingViewProps).toHaveLength(1);
      expect(rollingViewProps[0].showGrid).toBe(false);
    } finally {
      flags.turbo = false;
    }
  });

  it('with Turbo off, slides through the live pm-AMM markets instead of a Turbo round', () => {
    rollingViewProps.length = 0;
    const html = renderHero([pmAmmMarket]);

    expect(rollingViewProps).toHaveLength(0);
    expect(html).toContain('Will the Fed cut rates at the 16 Dec FOMC meeting?');
  });

  it('offers "New Market" only when creating markets is on', () => {
    expect(renderHero()).not.toContain('New Market');
    flags.create = true;
    try {
      expect(renderHero()).toContain('New Market');
    } finally {
      flags.create = false;
    }
  });

  it('shows the total volume and the USDC the markets hold, in the market cards\' token, not the same sum twice', () => {
    const a: Market = { ...pmAmmMarket, id: 'a', totalVolume: 12_500_000n, totalLiquidity: 40_000_000n };
    const b: Market = { ...pmAmmMarket, id: 'b', totalVolume: 7_500_000n, totalLiquidity: 31_902_008n };
    const html = renderHero([a, b]);

    expect(html).toContain('Volume and Liquidity');
    expect(html).toMatch(/Total Volume<\/span><\/div><span[^>]*>20\.00 USDC</);
    expect(html).toMatch(/Held in Markets<\/span><\/div><span[^>]*>71\.90 USDC</);
    expect(html).not.toContain('USDC Volume');
    expect(html).not.toContain('Liquidity by Token');
    expect(html).not.toContain('mUSDC');
  });

  it('prints no square grid behind the hero card', () => {
    expect(renderHero()).not.toContain('background-size:48px 48px');
  });

  it('shows each Recent Activity row with its market\'s picture: a coin logo fitted inside, a photo filling the square', () => {
    const html = renderToStaticMarkup(
      <DashboardHero
        markets={[]}
        activityFeed={[
          { id: 'a', title: 'Will Bitcoin close above $100,000?', detail: 'Bought Yes · 1.00 USDC', time: 0, marketId: '1', thumb: { url: 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png', category: 3 } },
          { id: 'b', title: 'Will the Senate pass the bill?', detail: 'Sold No · 2.00 USDC', time: 0, marketId: '2', thumb: { url: 'https://example.org/senate.jpg', category: 1 } },
        ]}
        onCreateMarket={() => {}}
        onMarketClick={() => {}}
      />,
    );
    // Two rows, shown twice for the endless scroll: four pictures, in the feed's order.
    const imgs = [...html.matchAll(/data-testid="activity-thumb"[^>]*><img src="([^"]+)"[^>]*class="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(imgs.map(([src]) => src)).toEqual([
      'https://assets.coingecko.com/coins/images/1/small/bitcoin.png', 'https://example.org/senate.jpg',
      'https://assets.coingecko.com/coins/images/1/small/bitcoin.png', 'https://example.org/senate.jpg',
    ]);
    expect(imgs[0]![1]).toContain('object-contain');
    expect(imgs[1]![1]).toContain('object-cover');
    expect(html).not.toContain('h-1 w-1 shrink-0 rounded-full bg-brand-400');
  });
});
