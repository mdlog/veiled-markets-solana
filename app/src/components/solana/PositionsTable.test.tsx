// Portfolio's positions table under the type filter, rendered on the server as the other panel tests are: every
// position keeps its row whatever the filter (a hidden row still reads its market and reports its claim to the summary
// and the header's notifications), only the rows of the chosen type are shown, each kind takes its own row (launch
// pledges are not turbo rows, a founder LP note and a kind-6 note with no outcome are liquidity), and the Claimable
// view and the filter hide together.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

import { History, PositionsTable, type VenueName } from './PrivateAccount';
import type { HistoryEntry } from '@/lib/solana/engine';
import { formatExactTime } from '@/lib/solana/exact-time';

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

/** 6 Dec 2026, 01:39:04 UTC and a day later, in unix seconds (as the notes' `t`). */
const OPENED = Date.UTC(2026, 11, 6, 1, 39, 4) / 1000;
const ADDED = OPENED + 86_400 + 61;
/** The local date and time to the second with the zone, as the visitor's browser shows it (here: this machine's). */
const LOCAL = /\d{1,2} [A-Z][a-z]{2} \d{4},<\/span> <span class="whitespace-nowrap">\d{2}:\d{2}:\d{2} [A-Z]/;
/** Each row's time line, as text. */
const timeLines = (html: string) => [...html.matchAll(/<p[^>]*data-testid="position-times"[^>]*>(.*?)<\/p>/g)].map(([, inner]) => inner!.replace(/<[^>]+>/g, ''));

describe('PositionsTable times', () => {
  const dated = POSITIONS.map((p, i) => ({ ...p, times: { opened: OPENED, lastAdded: i === 0 ? ADDED : null } }));
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <PositionsTable positions={dated} byId={BY_ID} venues={VENUES} view="all" type="all" report={() => undefined} />
    </MemoryRouter>,
  );

  it('every kind of row says when it was opened, to the second, with the zone; the UTC time in its tooltip', () => {
    const lines = timeLines(html);
    expect(lines).toHaveLength(POSITIONS.length);
    for (const l of lines) expect(l.startsWith(`Opened ${formatExactTime(OPENED)}`)).toBe(true);
    expect(html).toContain('<time dateTime="2026-12-06T01:39:04Z" title="2026-12-06T01:39:04Z (UTC)">');
    expect(html).toMatch(LOCAL);
  });

  it('a position added to later also says when it was last added', () => {
    expect(timeLines(html)[0]).toBe(`Opened ${formatExactTime(OPENED)} · last added ${formatExactTime(ADDED)}`);
    expect(html).toContain('dateTime="2026-12-07T01:40:05Z"');
    expect(timeLines(html).slice(1).every((l) => !l.includes('last added'))).toBe(true);
  });

  it('says "time unknown" when the chain gave no time, never 1970', () => {
    const unknown = renderToStaticMarkup(
      <MemoryRouter>
        <PositionsTable positions={[pos({ marketId: '11', times: { opened: 0, lastAdded: 0 } })]} byId={BY_ID} venues={VENUES} view="all" report={() => undefined} />
      </MemoryRouter>,
    );
    expect(timeLines(unknown)).toEqual(['Opened: time unknown · last added: time unknown']);
    expect(unknown).not.toMatch(/1970/);
  });

  it('the filter and the Claimable view still hide rows, time lines and all', () => {
    const claimable = renderToStaticMarkup(
      <MemoryRouter>
        <PositionsTable positions={dated} byId={BY_ID} venues={VENUES} view="claimable" type="markets" report={() => undefined} />
      </MemoryRouter>,
    );
    expect(shown(claimable)).toEqual(['pmamm-position:11', 'venue-position:21']);
    expect(rows(claimable)).toHaveLength(POSITIONS.length);
  });
});

describe('History times', () => {
  // "… ago" is relative to now: pin the clock two hours after the entry, so the label never turns into "yesterday".
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date((OPENED + 7_200) * 1000));
  });
  afterEach(() => vi.useRealTimers());
  const entry = (o: Partial<HistoryEntry>): HistoryEntry => ({ id: `0:${o.leafIndex ?? 0}`, t: 0, kind: 'deposit', usdc: 10_000_000n, shares: 0n, leafIndex: 0, tree: 0, ...o });
  const SIG = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
  const render = (history: HistoryEntry[]) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <History history={history} byId={BY_ID} multiTree={false} venues={VENUES} />
      </MemoryRouter>,
    );

  it('each entry shows how long ago and the exact local time to the second, the UTC time in its tooltip', () => {
    const html = render([entry({ t: OPENED, leafIndex: 6, signature: SIG })]);
    expect(html).toContain('<time dateTime="2026-12-06T01:39:04Z" title="2026-12-06T01:39:04Z (UTC)">');
    expect(html).toMatch(/ago ·<\/span> <span class="whitespace-nowrap">\d{1,2} [A-Z][a-z]{2} 2026,<\/span> <span class="whitespace-nowrap">\d{2}:\d{2}:04 /);
    expect(html.replace(/<[^>]+>/g, '')).toContain(formatExactTime(OPENED));
    expect(html).not.toContain('leaf 6');
  });

  it('links the transaction to the explorer', () => {
    const html = render([entry({ t: OPENED, signature: SIG })]);
    expect(html).toContain(`href="https://explorer.solana.com/tx/${SIG}?cluster=devnet"`);
    expect(html).toContain('data-testid="history-tx"');
  });

  it('says "time unknown" (not the leaf, not 1970) when the chain gave no time', () => {
    const html = render([entry({ t: 0, leafIndex: 6 })]);
    expect(html.replace(/<[^>]+>/g, '')).toContain('time unknown');
    expect(html).not.toContain('leaf 6');
    expect(html).not.toMatch(/1970/);
    expect(html).not.toContain('history-tx');
  });
});

describe('History turbo results', () => {
  const ROUND = (status: 'active' | 'resolved' | 'cancelled', winner: 'up' | 'down' | null) =>
    ({ status, winner, pools: { up: '3000000', down: '1000000' } }) as unknown as import('@veiled/sdk/api/types').TurboRound;
  const bet = (market: string, outcome: number, leafIndex: number, kind: HistoryEntry['kind'] = 'turbo_bet'): HistoryEntry => ({
    id: `0:${leafIndex}`, t: OPENED, kind, usdc: 1_000_000n, shares: kind === 'turbo_bet' ? 985_050n : 0n,
    turbo: true, market, marketId: '42', outcome, leafIndex, tree: 0,
  });
  const rounds = new Map([
    ['WonRound', ROUND('resolved', 'up')],
    ['LostRound', ROUND('resolved', 'down')],
    ['CancelRound', ROUND('cancelled', null)],
    ['OpenRound', ROUND('active', null)],
  ]);
  const results = (history: HistoryEntry[], given: ReadonlyMap<string, import('@veiled/sdk/api/types').TurboRound | null>) =>
    [...renderToStaticMarkup(
      <MemoryRouter>
        <History history={history} byId={BY_ID} multiTree={false} venues={VENUES} rounds={given} />
      </MemoryRouter>,
    ).matchAll(/data-result="(\w+)"[^>]*>(\w+)</g)].map(([, r, label]) => `${r}:${label}`);

  it('each turbo bet says Win, Lose, Refund or Open from its round', () => {
    const history = [bet('WonRound', 1, 1), bet('LostRound', 1, 2), bet('CancelRound', 2, 3), bet('OpenRound', 2, 4)];
    expect(results(history, rounds)).toEqual(['win:Win', 'lose:Lose', 'refund:Refund', 'open:Open']);
  });

  it('a DOWN bet wins a round settled DOWN; a claim says its round result too', () => {
    expect(results([bet('LostRound', 2, 5), bet('WonRound', 1, 6, 'turbo_claim')], rounds)).toEqual(['win:Win', 'win:Win']);
  });

  it('says nothing while the round is unread or unknown, and nothing on other entries', () => {
    const history = [bet('Unread', 1, 7), bet('Missing', 1, 8), { id: '0:9', t: OPENED, kind: 'deposit', usdc: 5_000_000n, shares: 0n, leafIndex: 9, tree: 0 } as HistoryEntry];
    expect(results(history, new Map([['Missing', null]]))).toEqual([]);
  });
});
