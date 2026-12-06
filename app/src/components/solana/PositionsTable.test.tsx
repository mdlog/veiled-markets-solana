// Portfolio's positions table under the type filter, rendered on the server as the other panel tests are: every
// position keeps its row whatever the filter (a hidden row still reads its market and reports its claim to the summary
// and the header's notifications), only the rows of the chosen type are shown, each kind takes its own row (launch
// pledges are not turbo rows, a founder LP note and a kind-6 note with no outcome are liquidity), and the Claimable
// view and the filter hide together.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { PositionView } from '@/lib/solana/engine';
import type { Market } from '@/lib/solana/types';
import type { PositionFilter } from '@/lib/solana/position-type';

vi.mock('@/lib/solana/vault', () => ({ useVault: () => ({ status: 'ready', refresh: async () => undefined }) }));
vi.mock('@/lib/solana/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/mode')>()),
  usePrivateConfig: () => ({ minFee: 48_800, minDeposit: 1_000_000 }),
  usePrivateMode: () => 'sdk',
}));

import { PositionsTable, type VenueName } from './PrivateAccount';

const pos = (o: Partial<PositionView>): PositionView => ({ marketId: '1', market: null, side: 'yes', shares: 5_000_000n, notes: [], ...o });

const POSITIONS: PositionView[] = [
  pos({ marketId: '11' }), // pm-AMM, default kind
  pos({ kind: 6, marketId: '21', outcome: 1 }), // venue shares
  pos({ kind: 6, marketId: '24' }), // a venue share note with no outcome: liquidity
  pos({ kind: 3, marketId: '22', outcome: 0 }), // LP units
  pos({ kind: 3, marketId: '23', outcome: 1 }), // the creator's founder LP
  pos({ kind: 4, marketId: '1', market: 'RoundPda1111111111111111111111111111111111', outcome: 1 }), // turbo stake
  pos({ kind: 4, marketId: '31', outcome: 2, launch: true }), // launch pledge
  pos({ kind: 7, marketId: '987654321', market: 'ItemPda111111111111111111111111111111111111' }), // evidence stake
  pos({ kind: 5, marketId: '0', market: 'TicketPda11111111111111111111111111111111111' }), // parlay ticket
];

/** Venue 21 resolved for outcome 1 and pm-AMM market 11 settled Yes: both rows are claimable. */
const VENUES = new Map<string, VenueName>([
  ['21', { id: '21', name: 'Will SOL close above $60?', labels: ['Yes', 'No'], prices: [1, 0], status: 'resolved', winner: 1, resolvedAt: 1_765_000_000 }],
]);
const BY_ID = new Map<string, Market>([['11', { marketId: '11', address: 'Pm11', name: 'Will BTC close above $90k?', resolved: true, winningSide: 1, price: 1 } as unknown as Market]]);

const table = (type: PositionFilter, view: 'all' | 'claimable' = 'all') =>
  renderToStaticMarkup(
    <MemoryRouter>
      <PositionsTable positions={POSITIONS} byId={BY_ID} venues={VENUES} view={view} type={type} report={() => undefined} />
    </MemoryRouter>,
  );

/** Each body row: its test id, market and whether it is hidden. */
const rows = (html: string) =>
  [...html.matchAll(/<tr([^>]*data-testid="[^"]+"[^>]*)>/g)].map(([, a]) => ({
    id: /data-testid="([^"]+)"/.exec(a)![1],
    market: /data-market="([^"]+)"/.exec(a)?.[1],
    hidden: /\shidden=""/.test(a),
  }));
const shown = (html: string) => rows(html).filter((r) => !r.hidden).map((r) => `${r.id}${r.market ? `:${r.market}` : ''}`);

const EVERY = [
  'pmamm-position:11', 'venue-position:21', 'lp-position:24', 'lp-position:22', 'lp-position:23',
  'turbo-position', 'launch-position:31', 'evidence-position', 'parlay-position',
];

describe('PositionsTable type filter', () => {
  it('all: every position in its own kind of row, none hidden', () => {
    expect(shown(table('all'))).toEqual(EVERY);
  });

  it('every filter keeps every row rendered, hiding the others', () => {
    for (const t of ['all', 'markets', 'liquidity', 'turbo', 'launches', 'evidence', 'parlays'] as const) {
      expect(rows(table(t))).toHaveLength(POSITIONS.length);
    }
  });

  it('markets: venue and pm-AMM outcome shares', () => {
    expect(shown(table('markets'))).toEqual(['pmamm-position:11', 'venue-position:21']);
  });

  it('liquidity: LP units of either class, and a venue share note with no outcome', () => {
    const html = table('liquidity');
    expect(shown(html)).toEqual(['lp-position:24', 'lp-position:22', 'lp-position:23']);
    expect(html).toContain('data-lp-class="creator"');
  });

  it('turbo and launches split the kind-4 notes', () => {
    expect(shown(table('turbo'))).toEqual(['turbo-position']);
    expect(shown(table('launches'))).toEqual(['launch-position:31']);
  });

  it('evidence and parlays', () => {
    expect(shown(table('evidence'))).toEqual(['evidence-position']);
    expect(shown(table('parlays'))).toEqual(['parlay-position']);
  });

  it('the Claimable view and the filter hide together', () => {
    expect(shown(table('all', 'claimable'))).toEqual(['pmamm-position:11', 'venue-position:21']);
    expect(shown(table('markets', 'claimable'))).toEqual(['pmamm-position:11', 'venue-position:21']);
    expect(shown(table('evidence', 'claimable'))).toEqual([]);
    expect(rows(table('evidence', 'claimable'))).toHaveLength(POSITIONS.length);
  });

  it('the caption names the filter for screen readers', () => {
    expect(table('all')).toContain('<caption class="sr-only">Your private positions</caption>');
    expect(table('evidence')).toContain('<caption class="sr-only">Your private positions: evidence only</caption>');
  });
});
