// The Dashboard's Your positions widget, line by line: every type of private position named as Portfolio names it
// (venue questions and outcome labels, pm-AMM names, the turbo round's symbol, the launch question, the evidence
// market, parlay tickets), never by its id while the name is being read; ordered newest first by the position times;
// and the widget's locked, empty and list states.
import { describe, expect, it } from 'vitest';
import { KIND, LP_CLASS } from './config';
import type { PositionView } from './engine';
import type { VenueLaunch } from './launches';
import {
  lineReads, lineStatus, newestFirst, POSITIONS_SHOWN, positionLine, positionsWidget, positionTime, turboName, type LineSources,
} from './position-lines';
import type { VenueName } from './position-names';
import type { TurboRound } from './turbo';
import type { Market } from './types';
import type { VaultStatus } from './vault';

const NOW = 1_800_000_000;
const SOL_LOGO = 'https://assets.coingecko.com/coins/images/4128/small/solana.png';
const BTC_LOGO = 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png';
const ETH_LOGO = 'https://assets.coingecko.com/coins/images/279/small/ethereum.png';

const pos = (o: Partial<PositionView>): PositionView => ({ marketId: '1', market: null, side: 'yes', shares: 5_000_000n, notes: [], ...o });

const venue = (o: Partial<VenueName> & { id: string; name: string }): VenueName => ({
  labels: ['Yes', 'No'], prices: [0.6, 0.4], status: 'active', winner: null, resolvedAt: null, category: 3, ...o,
});

const round = (o: Partial<TurboRound> = {}): TurboRound =>
  ({
    round: 'RoundPda1111111111111111111111111111111111', symbol: 'SOL', status: 'active', winner: null,
    open_ts: NOW - 120, close_ts: NOW + 180, pools: { up: '30000000', down: '10000000' }, ...o,
  }) as unknown as TurboRound;

const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch =>
  ({
    market_id: '31', status: 'funding', funding_deadline: NOW + 86_400, progress_bps: 5_000, threshold: '100000000',
    pledged_yes: '50000000', pledged_no: '50000000',
    metadata: { question: 'Will ETH close above $4,000 on 31 Dec?', outcomeLabels: ['Above', 'Below'], description: '', category: 3, resolutionSource: 'x' },
    ...o,
  }) as unknown as VenueLaunch;

const VENUES = new Map<string, VenueName>([
  ['21', venue({ id: '21', name: 'Will SOL close above $250 on Friday?' })],
  ['41', venue({ id: '41', name: 'Who wins the 2027 league title?', labels: ['Reds', 'Blues', 'Greens', 'Whites'], prices: [0.4, 0.3, 0.2, 0.1], category: 2 })],
  ['51', venue({ id: '51', name: 'Will it rain in Lisbon on Monday?', status: 'resolved', winner: 2, category: 8 })],
  ['52', venue({ id: '52', name: 'Cancelled market', status: 'cancelled', category: 8 })],
]);
const PMAMM = new Map<string, Market>([
  ['11', { marketId: '11', address: 'Pm11Address', name: 'Will BTC close above $90k?', price: 0.25, resolved: false, winningSide: 0 } as unknown as Market],
]);

const sources = (o: Partial<LineSources> = {}): LineSources => ({
  venues: VENUES,
  pmamm: PMAMM,
  rounds: new Map([['RoundPda1111111111111111111111111111111111', round()]]),
  launches: new Map([['31', launch()]]),
  evidence: new Map([['987654321', '21']]),
  features: { turbo: true, launches: true, venueMarkets: true },
  now: NOW,
  ...o,
});

const VENUE_SHARE = pos({ kind: KIND.VENUE_SHARE, marketId: '21', outcome: 1 });
const PMAMM_SHARE = pos({ marketId: '11', side: 'no' });
const LP = pos({ kind: KIND.LP, marketId: '21', outcome: LP_CLASS.REGULAR });
const TURBO = pos({ kind: KIND.TURBO, marketId: '42', market: 'RoundPda1111111111111111111111111111111111', outcome: 2 });
const LAUNCH = pos({ kind: KIND.TURBO, marketId: '31', outcome: 2, launch: true });
const EVIDENCE = pos({ kind: KIND.EVIDENCE, marketId: '987654321', market: 'ItemPda111111111111111111111111111111111111' });
const PARLAY = pos({ kind: KIND.PARLAY, marketId: '0', market: 'TicketPda11111111111111111111111111111111111' });

describe('positionLine: each type named as its Portfolio row names it', () => {
  it('venue outcome shares: the question, the outcome label in its colour, shares at the price, the market page', () => {
    expect(positionLine(VENUE_SHARE, sources())).toEqual({
      key: '6:21:1', type: 'markets', tag: 'Market', pending: false, time: 0,
      name: 'Will SOL close above $250 on Friday?', side: 'Yes', tone: 'outcome1',
      size: '5 shares', value: '3.00 USDC', href: '/market/21', thumb: { url: SOL_LOGO, category: 3 },
    });
  });

  it('a multi-outcome venue market: the outcome label and colour of outcomes 3 and 4', () => {
    const third = positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '41', outcome: 3 }), sources());
    expect([third.name, third.side, third.tone, third.value]).toEqual(['Who wins the 2027 league title?', 'Greens', 'outcome3', '1.00 USDC']);
    expect(positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '41', outcome: 4 }), sources()).tone).toBe('outcome4');
  });

  it('a venue market that settled against the outcome is worth 0; a cancelled one shows no value (its refund is a read)', () => {
    expect(positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '51', outcome: 1 }), sources()).value).toBe('0.00 USDC');
    expect(positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '51', outcome: 2 }), sources()).value).toBe('5.00 USDC');
    expect(positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '52', outcome: 1 }), sources()).value).toBeNull();
  });

  it('a venue market the API does not list: named by its id, as Portfolio does, once the names are read', () => {
    const l = positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '99', outcome: 2 }), sources());
    expect([l.pending, l.name, l.side, l.value]).toEqual([false, 'Venue market #99', 'Outcome 2', null]);
  });

  it('pm-AMM shares: the market name, YES or NO, the side price, the market page by address', () => {
    const l = positionLine(PMAMM_SHARE, sources());
    expect(l).toMatchObject({
      key: '2:11:no', type: 'markets', tag: 'Market', name: 'Will BTC close above $90k?', side: 'NO', tone: 'outcome2',
      size: '5 shares', value: '3.75 USDC', href: '/market/Pm11Address', thumb: { url: BTC_LOGO, category: 99 },
    });
  });

  it('pm-AMM shares on a market no longer listed: its id, and Portfolio for the row', () => {
    const l = positionLine(pos({ marketId: '12' }), sources());
    expect([l.name, l.href, l.value]).toEqual(['Market #12', '/portfolio?type=markets', null]);
  });

  it('liquidity: the market, LP units or the creator LP, units, no value; a kind-6 note with no outcome too', () => {
    expect(positionLine(LP, sources())).toMatchObject({
      type: 'liquidity', tag: 'Liquidity', name: 'Will SOL close above $250 on Friday?', side: 'LP units', tone: 'lp',
      size: '5 units', value: null, href: '/market/21',
    });
    expect(positionLine(pos({ kind: KIND.LP, marketId: '21', outcome: LP_CLASS.FOUNDER }), sources()).side).toBe('Creator LP');
    expect(positionLine(pos({ kind: KIND.VENUE_SHARE, marketId: '21' }), sources())).toMatchObject({ type: 'liquidity', side: 'LP units' });
  });

  it('a turbo stake: "SOL Up or Down, 5-minute round", UP or DOWN, the stake, the round page', () => {
    expect(positionLine(TURBO, sources())).toEqual({
      key: '4:42:2', type: 'turbo', tag: 'Turbo', pending: false, time: 0,
      name: 'SOL Up or Down, 5-minute round', side: 'DOWN', tone: 'outcome2', size: '5.00 USDC', value: null,
      href: '/verify/turbo/RoundPda1111111111111111111111111111111111', thumb: { url: SOL_LOGO, category: 3 },
    });
    const up = positionLine({ ...TURBO, outcome: 1 }, sources());
    expect([up.side, up.tone]).toEqual(['UP', 'outcome1']);
  });

  it('a turbo stake once its round settles: what the claim pays (won), or the stake back (cancelled)', () => {
    const won = sources({ rounds: new Map([[TURBO.market!, round({ status: 'resolved', winner: 'down' })]]) });
    // The 10 USDC DOWN pool takes the whole 40 USDC: 5 USDC of stake pays 20.
    expect(positionLine(TURBO, won).value).toBe('20.00 USDC');
    const cancelled = sources({ rounds: new Map([[TURBO.market!, round({ status: 'cancelled' })]]) });
    expect(positionLine(TURBO, cancelled).value).toBe('5.00 USDC');
  });

  it('a turbo round the API does not have: "Turbo round"; with turbo off, Portfolio instead of the round page', () => {
    const l = positionLine(TURBO, sources({ rounds: new Map([[TURBO.market!, null]]), features: { turbo: false, launches: true, venueMarkets: true } }));
    expect([l.pending, l.name, l.side, l.href]).toEqual([false, 'Turbo round', 'DOWN', '/portfolio?type=turbo']);
  });

  it('the round length comes from the round', () => {
    expect(turboName({ symbol: 'BTC', open_ts: 0, close_ts: 900 })).toBe('BTC Up or Down, 15-minute round');
    expect(turboName({ symbol: 'BTC', open_ts: 0, close_ts: 0 })).toBe('BTC Up or Down round');
  });

  it('a launch pledge: the launch question, the pledge side by its labels, what a withdrawal returns, the launch page', () => {
    expect(positionLine(LAUNCH, sources())).toMatchObject({
      key: '4:31:2', type: 'launches', tag: 'Launch', pending: false,
      name: 'Will ETH close above $4,000 on 31 Dec?', side: 'Pledge on Below', tone: 'outcome2',
      size: '5.00 USDC', value: '5.00 USDC', href: '/launch/31', thumb: { url: ETH_LOGO, category: 3 },
    });
  });

  it('a launch that opened its market: the market page, no value (the exit needs the market account)', () => {
    const l = positionLine(LAUNCH, sources({ launches: new Map([['31', launch({ status: 'graduated' })]]) }));
    expect([l.href, l.value]).toEqual(['/market/31', null]);
    const venueOff = positionLine(LAUNCH, sources({ launches: new Map([['31', launch({ status: 'graduated' })]]), features: { turbo: true, launches: true, venueMarkets: false } }));
    expect(venueOff.href).toBe('/launch/31');
  });

  it('a launch the API does not have: its opened market\'s question, else its id; Portfolio for the row', () => {
    const none = sources({ launches: new Map([['31', null]]) });
    expect(positionLine(LAUNCH, none)).toMatchObject({ name: 'Launch #31', side: 'Pledge on No', href: '/portfolio?type=launches', value: null });
    const opened = sources({ launches: new Map([['21', null]]) });
    expect(positionLine({ ...LAUNCH, marketId: '21', outcome: 1 }, opened)).toMatchObject({ name: 'Will SOL close above $250 on Friday?', side: 'Pledge on Yes' });
  });

  it('an evidence stake: "Evidence stake on “Q”" with its market\'s logo, the stake, Portfolio filtered to evidence', () => {
    expect(positionLine(EVIDENCE, sources())).toMatchObject({
      type: 'evidence', tag: 'Evidence', pending: false, name: 'Evidence stake on “Will SOL close above $250 on Friday?”',
      side: null, tone: null, size: '5.00 USDC', value: null, href: '/portfolio?type=evidence', thumb: { url: SOL_LOGO, category: 3 },
    });
    const lost = positionLine(EVIDENCE, sources({ evidence: new Map([['987654321', null]]) }));
    expect(lost.name).toBe('Evidence stake on item 98765432…');
  });

  it('a parlay ticket: "Parlay ticket", what it pays, Portfolio filtered to parlays, no market logo', () => {
    expect(positionLine(PARLAY, sources())).toMatchObject({
      type: 'parlays', tag: 'Parlay', pending: false, name: 'Parlay ticket', side: null, size: '5.00 USDC', value: null,
      href: '/portfolio?type=parlays', thumb: null,
    });
  });

  it('the market cards\' category and custom logo win when the Dashboard lists the market', () => {
    const listed = new Map([['21', { category: 3, thumbnailUrl: 'https://example.org/sol.png' }], ['Pm11Address', { category: 3 }]]);
    expect(positionLine(VENUE_SHARE, sources({ listed })).thumb).toEqual({ url: 'https://example.org/sol.png', category: 3 });
    expect(positionLine(PMAMM_SHARE, sources({ listed })).thumb).toEqual({ url: BTC_LOGO, category: 3 });
  });
});

describe('positionLine while its name is read: a placeholder, never a wrong name', () => {
  const ALL = [VENUE_SHARE, PMAMM_SHARE, LP, TURBO, LAUNCH, EVIDENCE];
  const NOTHING_READ = sources({ venues: null, pmamm: null, rounds: new Map(), launches: new Map(), evidence: new Map() });

  it('every type that needs a read is pending, with its size and tag, and Portfolio as its link', () => {
    for (const p of ALL) {
      const l = positionLine(p, NOTHING_READ);
      expect(l).toMatchObject({ pending: true, name: '', side: null, value: null, thumb: null, href: `/portfolio?type=${l.type}` });
      expect(l.size).not.toBe('');
      expect(l.tag).not.toBe('');
    }
  });

  it('a parlay ticket needs no read', () => {
    expect(positionLine(PARLAY, NOTHING_READ).pending).toBe(false);
  });

  it('a launch waits for the venue names too (its question may be its market\'s); evidence waits for its market name', () => {
    expect(positionLine(LAUNCH, sources({ venues: null })).pending).toBe(true);
    expect(positionLine(EVIDENCE, sources({ venues: null })).pending).toBe(true);
    expect(positionLine(TURBO, sources({ venues: null })).pending).toBe(false);
  });
});

describe('ordering: newest first by the position times', () => {
  const at = (opened: number, lastAdded: number | null = null) => ({ times: { opened, lastAdded } });

  it('a position is as new as its last addition, else its opening', () => {
    expect(positionTime(at(100))).toBe(100);
    expect(positionTime(at(100, 500))).toBe(500);
    expect(positionTime({})).toBe(0);
  });

  it('newest first; unknown times last, in the vault\'s order', () => {
    const a = pos({ marketId: 'a', ...at(100) });
    const b = pos({ marketId: 'b', ...at(300) });
    const c = pos({ marketId: 'c', ...at(100, 500) });
    const d = pos({ marketId: 'd' });
    const e = pos({ marketId: 'e', ...at(0) });
    expect(newestFirst([d, a, b, e, c]).map((p) => p.marketId)).toEqual(['c', 'b', 'a', 'd', 'e']);
  });
});

describe('positionsWidget: hidden, locked or the list', () => {
  const vault = (status: VaultStatus, positions: PositionView[] | null) => ({ status, snapshot: positions ? { positions } : null });
  const five = [1, 2, 3, 4, 5].map((t) => pos({ marketId: String(t), times: { opened: t * 100, lastAdded: null } }));

  it('no wallet: hidden', () => {
    expect(positionsWidget(vault('no-wallet', null), false)).toEqual({ view: 'hidden' });
  });

  it('locked until the private balance is unlocked and read, with the step while it unlocks', () => {
    expect(positionsWidget(vault('locked', null), false)).toEqual({ view: 'locked', busy: null });
    expect(positionsWidget(vault('error', null), false)).toEqual({ view: 'locked', busy: null });
    expect(positionsWidget(vault('unlocking', null), false)).toEqual({ view: 'locked', busy: 'unlocking' });
    expect(positionsWidget(vault('syncing', null), false)).toEqual({ view: 'locked', busy: 'syncing' });
    expect(positionsWidget(vault('ready', null), false)).toEqual({ view: 'locked', busy: null });
  });

  it('unlocked with no position: hidden', () => {
    expect(positionsWidget(vault('ready', []), false)).toEqual({ view: 'hidden' });
  });

  it('unlocked: the newest three, and how many more; expanded, all of them', () => {
    const w = positionsWidget(vault('ready', five), false);
    expect(w.view === 'list' && [w.total, w.more, w.shown.map((p) => p.marketId)]).toEqual([5, 2, ['5', '4', '3']]);
    expect(POSITIONS_SHOWN).toBe(3);
    const all = positionsWidget(vault('ready', five), true);
    expect(all.view === 'list' && all.shown.map((p) => p.marketId)).toEqual(['5', '4', '3', '2', '1']);
  });

  it('three or fewer: no more to show', () => {
    const w = positionsWidget(vault('ready', five.slice(0, 2)), false);
    expect(w.view === 'list' && [w.total, w.more]).toEqual([2, 0]);
  });
});

describe('lineReads: what the shown lines need read', () => {
  it('turbo rounds by PDA (once each), launches and evidence items by id; nothing for the others', () => {
    const otherStake = { ...TURBO, outcome: 1 };
    expect(lineReads([VENUE_SHARE, PMAMM_SHARE, LP, TURBO, otherStake, LAUNCH, EVIDENCE, PARLAY])).toEqual({
      rounds: ['RoundPda1111111111111111111111111111111111'], launches: ['31'], evidence: ['987654321'],
    });
    expect(lineReads([{ ...TURBO, market: null }])).toEqual({ rounds: [], launches: [], evidence: [] });
  });
});

describe('only open positions are listed: a finished round or a resolved market leaves the list', () => {
  const R_OPEN = 'RoundOpen111111111111111111111111111111111';
  const R_UP = 'RoundUpWon11111111111111111111111111111111';
  const R_CANCEL = 'RoundCancel1111111111111111111111111111111';
  const rounds = new Map<string, TurboRound | null>([
    [R_OPEN, round()],
    [R_UP, round({ status: 'resolved', winner: 'up' } as Partial<TurboRound>)],
    [R_CANCEL, round({ status: 'cancelled' } as Partial<TurboRound>)],
  ]);
  const src = { venues: VENUES, pmamm: PMAMM, rounds };
  const stake = (market: string, outcome: number, opened: number) => pos({ kind: KIND.TURBO, marketId: market, market, outcome, times: { opened, lastAdded: null } });

  it('a turbo stake: open while its round runs or is unread; owed once won or refunded; over once lost', () => {
    expect(lineStatus(stake(R_OPEN, 1, 1), src)).toBe('open');
    expect(lineStatus(stake('RoundNotRead1111111111111111111111111111111', 1, 1), src)).toBe('open');
    expect(lineStatus(stake(R_UP, 1, 1), src)).toBe('owed');
    expect(lineStatus(stake(R_UP, 2, 1), src)).toBe('over');
    expect(lineStatus(stake(R_CANCEL, 2, 1), src)).toBe('owed');
  });

  it('venue and pm-AMM shares: open while trading, owed when they won or the market was cancelled, over when they lost', () => {
    expect(lineStatus(VENUE_SHARE, src)).toBe('open');
    expect(lineStatus(pos({ kind: KIND.VENUE_SHARE, marketId: '51', outcome: 2 }), src)).toBe('owed');
    expect(lineStatus(pos({ kind: KIND.VENUE_SHARE, marketId: '51', outcome: 1 }), src)).toBe('over');
    expect(lineStatus(pos({ kind: KIND.VENUE_SHARE, marketId: '52', outcome: 1 }), src)).toBe('owed');
    expect(lineStatus(VENUE_SHARE, { ...src, venues: null })).toBe('open');
    expect(lineStatus(PMAMM_SHARE, src)).toBe('open');
    const settledPm = new Map([['11', { ...PMAMM.get('11')!, resolved: true, winningSide: 1 } as Market]]);
    expect(lineStatus(PMAMM_SHARE, { ...src, pmamm: settledPm })).toBe('over');
    expect(lineStatus({ ...PMAMM_SHARE, side: 'yes' }, { ...src, pmamm: settledPm })).toBe('owed');
  });

  it('launch pledges, LP, evidence stakes and parlay tickets stay listed', () => {
    for (const p of [LAUNCH, LP, EVIDENCE, PARLAY]) expect(lineStatus(p, src)).toBe('open');
  });

  it('the widget lists the open ones, counts the owed ones and leaves the lost ones out', () => {
    const positions = [stake(R_OPEN, 1, 50), stake(R_UP, 2, 40), stake(R_UP, 1, 30), stake(R_CANCEL, 1, 20), pos({ kind: KIND.VENUE_SHARE, marketId: '51', outcome: 1, times: { opened: 10, lastAdded: null } })];
    const w = positionsWidget({ status: 'ready', snapshot: { positions } }, false, (p) => lineStatus(p, src));
    expect(w.view === 'list' && [w.total, w.more, w.owed, w.shown.map((p) => p.market)]).toEqual([1, 0, 2, [R_OPEN]]);
  });

  it('nothing open but a claim waiting: the list with no lines and the owed count; nothing at all: hidden', () => {
    const w = positionsWidget({ status: 'ready', snapshot: { positions: [stake(R_UP, 1, 1)] } }, false, (p) => lineStatus(p, src));
    expect(w).toEqual({ view: 'list', total: 0, shown: [], more: 0, owed: 1 });
    expect(positionsWidget({ status: 'ready', snapshot: { positions: [stake(R_UP, 2, 1)] } }, false, (p) => lineStatus(p, src))).toEqual({ view: 'hidden' });
  });
});
