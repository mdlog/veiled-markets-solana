// Portfolio's type filter as the page wires it, rendered on the server with an unlocked demo snapshot: ?type= picks the
// chip and the rows shown; All when the URL names nothing, an unknown type or one the wallet holds none of (that type's
// empty state then says what would be listed under it); every row stays rendered whatever the filter; #claimable still
// opens the Claimable tab. The History tab reads the same ?type=, with Cash besides (which Positions reads as All), and
// shows only the entries of the chosen type, each as before.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { HistoryEntry, PositionView } from '@/lib/solana/engine';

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

import { HistoryPanel, MyBets } from './MyBets';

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

describe('?type=cash on Positions', () => {
  it('All, quietly: cash is no type of position, and History keeps it', () => {
    const html = page('/portfolio?type=cash');
    expect(chips(html)).toEqual(['all', 'markets', 'liquidity', 'launches', 'evidence']);
    expect(checked(html)).toEqual(['all']);
    expect(shown(html)).toHaveLength(6);
    expect(html).not.toContain('data-testid="position-type-empty"');
    // The History tab is not open: no history chips.
    expect(html).not.toContain('data-testid="history-type-filter"');
  });
});

describe('History type filter', () => {
  const sig = (s: string) => s.padEnd(88, '1');
  const at = (leafIndex: number, o: Partial<HistoryEntry> & Pick<HistoryEntry, 'kind'>): HistoryEntry =>
    ({ id: `0:${leafIndex}`, t: 1_765_000_000 - leafIndex, usdc: 5_000_000n, shares: 0n, leafIndex, tree: 0, ...o });
  /** Newest first, as the scan lists them; each with its own transaction. */
  const HISTORY: HistoryEntry[] = [
    at(20, { kind: 'evidence_commit', evidence: true, marketId: '987654321', shares: 1_000_000n, signature: sig('evidenc1') }),
    at(18, { kind: 'turbo_claim', launch: 'exit', marketId: '31', outcome: 1, signature: sig('launexit') }),
    at(16, { kind: 'turbo_bet', launch: 'pledge', marketId: '31', outcome: 1, shares: 5_000_000n, signature: sig('launpldg') }),
    at(14, { kind: 'turbo_bet', turbo: true, market: 'RoundPda1111111111111111111111111111111111', outcome: 1, shares: 4_000_000n, signature: sig('turbobet') }),
    at(12, { kind: 'create', venue: true, marketId: '23', shares: 10_000_000n, signature: sig('lpcreate') }),
    at(10, { kind: 'lp_add', venue: true, marketId: '23', shares: 2_000_000n, signature: sig('lpadd001') }),
    at(8, { kind: 'buy', venue: true, marketId: '21', outcome: 1, shares: 3_000_000n, signature: sig('mktbuy01') }),
    at(6, { kind: 'sell', side: 'yes', marketId: '11', usdc: 2_000_000n, shares: 2_000_000n, signature: sig('mktsell1') }),
    at(4, { kind: 'withdraw', signature: sig('cashwdr1') }),
    at(2, { kind: 'deposit', usdc: 20_000_000n, signature: sig('cashdep1') }),
  ];
  const ALL_TX = ['evidenc1', 'launexit', 'launpldg', 'turbobet', 'lpcreate', 'lpadd001', 'mktbuy01', 'mktsell1', 'cashwdr1', 'cashdep1'];

  const panel = (type: string | null, history = HISTORY) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <HistoryPanel history={history} typeParam={type} onPick={() => undefined} byId={new Map()} multiTree={false} venues={new Map()} />
      </MemoryRouter>,
    );
  /** The entries listed, by the first characters of their transaction. */
  const txs = (html: string) => [...html.matchAll(/View transaction (\S{8}) on Solana Explorer/g)].map(([, s]) => s);
  const entries = (html: string) => (html.match(/<li /g) ?? []).length;

  it('no ?type=: All, a chip for each type the history has with its count, every entry', () => {
    const html = panel(null);
    expect(html).toContain('aria-label="History type"');
    expect(chips(html)).toEqual(['all', 'cash', 'markets', 'liquidity', 'turbo', 'launches', 'evidence']);
    expect(checked(html)).toEqual(['all']);
    expect(html).toContain('aria-label="All, 10 entries"');
    expect(html).toContain('aria-label="Cash, 2 entries"');
    expect(html).toContain('aria-label="Evidence, 1 entry"');
    expect(txs(html)).toEqual(ALL_TX);
    expect(html).not.toContain('data-testid="history-type-empty"');
  });

  it('?type=cash: the deposit and the withdrawal only', () => {
    const html = panel('cash');
    expect(checked(html)).toEqual(['cash']);
    expect(txs(html)).toEqual(['cashwdr1', 'cashdep1']);
    expect(entries(html)).toBe(2);
    // The rows are the History list's own: label, amount and time.
    expect(html).toContain('Withdrew');
    expect(html).toContain('Deposit');
    expect(html).toMatch(/<time dateTime="2025-12-06T05:46:3\dZ"/);
  });

  it('?type=markets: pm-AMM and venue trades', () => {
    expect(txs(panel('markets'))).toEqual(['mktbuy01', 'mktsell1']);
  });

  it('?type=liquidity: the liquidity added and the market opened', () => {
    const html = panel('liquidity');
    expect(txs(html)).toEqual(['lpcreate', 'lpadd001']);
    expect(html).toContain('Created market');
    expect(html).toContain('Added liquidity');
  });

  it('?type=turbo: the turbo bet, not the launch pledge that went through the same action', () => {
    const html = panel('turbo');
    expect(txs(html)).toEqual(['turbobet']);
    expect(html).not.toContain('Launch pledge');
  });

  it('?type=launches: the pledge and the exit', () => {
    const html = panel('launches');
    expect(txs(html)).toEqual(['launexit', 'launpldg']);
    expect(html).toContain('Launch pledge');
    expect(html).toContain('Launch exit');
    expect(html).not.toContain('Turbo bet');
  });

  it('?type=evidence: the evidence sent', () => {
    expect(txs(panel('evidence'))).toEqual(['evidenc1']);
  });

  it('a type the history has none of (picked on Positions, say): All, and that type’s empty state', () => {
    const html = panel('parlays');
    expect(checked(html)).toEqual(['all']);
    expect(chips(html)).not.toContain('parlays');
    expect(txs(html)).toEqual(ALL_TX);
    expect(html).toContain('data-testid="history-type-empty" data-type="parlays"');
    expect(html).toContain('Showing every entry.');
  });

  it('an unknown type: All, quietly', () => {
    const html = panel('bogus');
    expect(checked(html)).toEqual(['all']);
    expect(txs(html)).toEqual(ALL_TX);
    expect(html).not.toContain('data-testid="history-type-empty"');
  });

  it('no entries at all: the list’s own message, no chips', () => {
    const html = panel('cash', []);
    expect(html).toContain('Nothing yet. Your deposits and trades will be listed here');
    expect(chips(html)).toEqual([]);
    expect(html).not.toContain('history-type-empty');
  });
});
