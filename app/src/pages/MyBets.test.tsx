// Portfolio's type filter as the page wires it, rendered on the server with an unlocked demo snapshot: ?type= picks the
// chip and the rows shown; All when the URL names nothing, an unknown type or one the wallet holds none of (that type's
// empty state then says what would be listed under it); every row stays rendered whatever the filter; #claimable still
// opens the Claimable tab.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { PositionView } from '@/lib/solana/engine';

const pos = (o: Partial<PositionView>): PositionView => ({ marketId: '1', market: null, side: 'yes', shares: 5_000_000n, notes: [], ...o });
const POSITIONS = vi.hoisted(() => [] as PositionView[]);

vi.mock('@/lib/solana/vault', () => ({
  useVault: () => ({
    status: 'ready',
    wallet: 'Wallet1111111111111111111111111111111111111',
    keyId: 'k1',
    snapshot: { notes: [], balance: 0n, positions: POSITIONS, history: [], leafCount: 0, trees: [0], treeCount: 1, syncedAt: 0 },
    refresh: async () => undefined,
  }),
}));
vi.mock('@/lib/solana/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/mode')>()),
  usePrivateConfig: () => ({ minFee: 48_800, minDeposit: 1_000_000 }),
  usePrivateMode: () => 'sdk',
}));
vi.mock('@/lib/solana/market-hooks', () => ({
  useMarkets: () => ({ markets: [], isLoading: false, error: null, refetch: () => undefined }),
  useRadarWallet: () => ({ data: undefined, isLoading: false, error: null, refetch: () => undefined }),
}));
vi.mock('@/lib/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/store')>()),
  useWalletStore: () => ({ wallet: { connected: true } }),
}));
vi.mock('@/components/DashboardHeader', () => ({ DashboardHeader: () => null }));
vi.mock('@/components/Footer', () => ({ Footer: () => null }));
vi.mock('@/components/PrivateBalancePanel', () => ({ PrivateBalancePanel: () => null }));

import { MyBets } from './MyBets';

POSITIONS.push(
  pos({ marketId: '11' }),
  pos({ kind: 6, marketId: '21', outcome: 1 }),
  pos({ kind: 3, marketId: '23', outcome: 1 }),
  pos({ kind: 4, marketId: '31', outcome: 1, launch: true }),
  pos({ kind: 7, marketId: '987654321' }),
  pos({ kind: 7, marketId: '987654322' }),
);

const page = (url: string) => renderToStaticMarkup(<MemoryRouter initialEntries={[url]}><MyBets /></MemoryRouter>);

const checked = (html: string) => [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].filter(([b]) => b.includes('aria-checked="true"')).map(([b]) => /data-type="([^"]+)"/.exec(b)![1]);
const chips = (html: string) => [...html.matchAll(/<button[^>]*role="radio"[^>]*data-type="([^"]+)"/g)].map(([, t]) => t);
const rows = (html: string) => [...html.matchAll(/<tr([^>]*data-testid="([^"]+)"[^>]*)>/g)].map(([, a, id]) => ({ id, hidden: /\shidden=""/.test(a) }));
const shown = (html: string) => rows(html).filter((r) => !r.hidden).map((r) => r.id);

describe('Portfolio type filter', () => {
  it('no ?type=: All, with a chip for each type held and its count', () => {
    const html = page('/portfolio');
    expect(chips(html)).toEqual(['all', 'markets', 'liquidity', 'launches', 'evidence']);
    expect(checked(html)).toEqual(['all']);
    expect(shown(html)).toHaveLength(6);
    expect(html).toContain('aria-label="Evidence, 2 positions"');
    expect(html).not.toContain('data-testid="position-type-empty"');
  });

  it('?type=evidence: the Evidence chip and only the evidence rows, every row still rendered', () => {
    const html = page('/portfolio?type=evidence');
    expect(checked(html)).toEqual(['evidence']);
    expect(shown(html)).toEqual(['evidence-position', 'evidence-position']);
    expect(rows(html)).toHaveLength(6);
  });

  it('?type=liquidity: the founder LP note', () => {
    expect(shown(page('/portfolio?type=liquidity'))).toEqual(['lp-position']);
  });

  it('an unknown type: All, quietly', () => {
    const html = page('/portfolio?type=bogus');
    expect(checked(html)).toEqual(['all']);
    expect(shown(html)).toHaveLength(6);
    expect(html).not.toContain('data-testid="position-type-empty"');
  });

  it('a type the wallet holds none of: All, and that type’s empty state', () => {
    const html = page('/portfolio?type=turbo');
    expect(checked(html)).toEqual(['all']);
    expect(chips(html)).not.toContain('turbo');
    expect(shown(html)).toHaveLength(6);
    expect(html).toContain('data-testid="position-type-empty" data-type="turbo"');
    expect(html).toContain('Showing every position.');
  });

  it('#claimable still opens the Claimable tab, with ?type= alongside', () => {
    const html = page('/portfolio?type=evidence#claimable');
    const tab = (id: string) => [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(([b]) => b).find((b) => b.includes(`id="portfolio-tab-${id}"`))!;
    expect(tab('claimable')).toContain('aria-selected="true"');
    expect(tab('positions')).toContain('aria-selected="false"');
    // No row has reported a claim yet: nothing to claim, so no chips.
    expect(html).toContain('Nothing to claim');
    expect(chips(html)).toEqual([]);
  });
});
