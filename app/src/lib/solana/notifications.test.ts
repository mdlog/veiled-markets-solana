// The header's notifications, worked out from fake positions and public venue state: one case per kind, what the
// data cannot back (no item), what a locked balance shows (public items only), the order, and stable ids. Then the
// claims Portfolio's rows published (lib/solana/portfolio-claims): merged in once each, under the bell's own ids. What
// a position is owed comes from position-state, the same reading Portfolio's rows use; its cases are at the end.
import { describe, expect, it } from 'vitest';
import type { VenueMarketSummary } from '@veiled/sdk/api/types';
import type { PositionView } from './engine';
import type { OpenedMarket } from './launch';
import type { VenueLaunch } from './launches';
import { CLAIMABLE_HREF, CLOSING_SOON_SEC, deriveNotifications, RECENT_SEC, type NotificationInput } from './notifications';
import type { PortfolioClaim } from './portfolio-claims';
import { launchPledgeState, pmAmmShareState, positionKey, turboStakeState, venueShareState } from './position-state';
import { turboClaimable, turboDue, type TurboRound } from './turbo';
import type { Market } from './types';
import { VENUE_STATUS } from './venue-advance';
import { venueLaunch } from './venue-sdk';

const NOW = 1_796_520_000;
const U = 1_000_000n;
const clock = (t: number) => `@${t}`;

const venue = (o: Partial<VenueMarketSummary> = {}): VenueMarketSummary => ({
  market: 'VenueMarketPda111111111111111111111111111111',
  market_id: '111',
  n: 2,
  status: 'active',
  winner: null,
  listed: true,
  metadata_hash: '0a'.repeat(32),
  metadata: { question: 'Will SOL close above $60?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  prices: [0.5, 0.5],
  reserves: ['1', '1'],
  total_lp: '1',
  collateral: '1',
  close_ts: NOW + 86_400,
  resolution_deadline: NOW + 7 * 86_400,
  created_at: NOW - 86_400,
  resolved_at: null,
  trades: '0',
  volume: '0',
  ...o,
});

const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'LaunchPda11111111111111111111111111111111111',
  market_id: '5434802403434267666',
  market: 'MarketPda11111111111111111111111111111111111',
  status: 'funding',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: { question: 'Will ETH-USD close at or above $1,350?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  standards: { status: 'passed', checked_at: NOW - 100 },
  pledged_yes: String(50n * U),
  pledged_no: String(55n * U),
  pledged: String(105n * U),
  threshold: String(100n * U),
  progress_bps: 10_000,
  open_yes_bps: 4_761,
  pledge_count: 4,
  close_ts: NOW + 3 * 86_400,
  resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400,
  created_at: NOW - 3_600,
  graduated_at: null,
  launch_fee: '0',
  proposer: '11111111111111111111111111111111',
  can_graduate: false,
  graduate_reason: 'below_threshold',
  graduate_needed: String(10n * U),
  graduate_side: null,
  market_url: null,
  ...o,
});

const round = (o: Partial<TurboRound> = {}): TurboRound =>
  ({
    round: 'RoundPda1111111111111111111111111111111111111',
    round_id: 'ab'.repeat(32),
    asset_id: '6491007273342975934',
    symbol: 'BTC',
    price_account: 'Price111111111111111111111111111111111111111',
    feed_id: 'cd'.repeat(32),
    status: 'resolved',
    winner: 'up',
    open_ts: NOW - 900,
    close_ts: NOW - 600,
    betting_deadline: NOW - 660,
    close_window: 60,
    betting_open: false,
    open_price: { price: '1', conf: '0', expo: 0, value: '1', publish_time: NOW - 900 },
    close_price: { price: '2', conf: '0', expo: 0, value: '2', publish_time: NOW - 600 },
    pools: { up: String(60n * U), down: String(40n * U) },
    bets: { up: 3, down: 2 },
    fee_pot: '0',
    payout_ratio: null,
    claimed: null,
    paid_out: null,
    closed: false,
    live: false,
    ...o,
  }) as TurboRound;

const pos = (o: Partial<PositionView>): PositionView => ({ marketId: '111', market: null, side: 'yes', shares: 12n * U, notes: [], ...o });
const share = (marketId: string, outcome: number, shares = 12n * U) => pos({ marketId, kind: 6, outcome, shares });
const pledge = (marketId: string, side: 1 | 2, shares: bigint) => pos({ marketId, kind: 4, outcome: side, side: side === 2 ? 'no' : 'yes', shares, launch: true });

const input = (o: Partial<NotificationInput> = {}): NotificationInput => ({
  now: NOW,
  positions: [],
  venues: [],
  launches: [],
  opened: new Map(),
  rounds: [],
  pmamm: [],
  watchlist: [],
  clock,
  ...o,
});

describe('deriveNotifications: personal items, from the wallet’s own positions', () => {
  it('a won venue position is a claim, a cancelled one a refund; open and lost ones are nothing', () => {
    const items = deriveNotifications(input({
      positions: [share('1', 1), share('2', 2), share('3', 1), share('4', 2, 5n * U)],
      venues: [
        venue({ market_id: '1', status: 'resolved', winner: 1, resolved_at: NOW - 60 }),
        venue({ market_id: '2', status: 'resolved', winner: 1, resolved_at: NOW - 60 }),
        venue({ market_id: '3' }),
        venue({ market_id: '4', status: 'cancelled', resolved_at: NOW - 120, metadata: null }),
      ],
    }));
    expect(items).toEqual([
      {
        id: 'claim:venue:1:1', kind: 'position-claim', scope: 'personal', time: NOW - 60,
        message: 'You won on “Will SOL close above $60?”. Claim 12.00 USDC in Portfolio.', href: CLAIMABLE_HREF,
      },
      {
        id: 'refund:venue:4:2', kind: 'position-refund', scope: 'personal', time: NOW - 120,
        message: '“Venue market #4” is cancelled. Claim your refund in Portfolio.', href: '/portfolio#claimable',
      },
    ]);
  });

  it('no item for a market the venue does not list, or for liquidity (it is withdrawn, not claimed)', () => {
    expect(deriveNotifications(input({ positions: [share('9', 1), pos({ marketId: '1', kind: 3, outcome: 0 }), pos({ marketId: '1', kind: 6, outcome: 0 })], venues: [venue({ market_id: '1', status: 'resolved', winner: 1 })] }))).toEqual([]);
  });

  it('a won pm-AMM position is a claim (no time in its data); a lost one is nothing', () => {
    const pm = (marketId: string, winningSide: 0 | 1 | 2) => ({ marketId, address: `Addr${marketId}`, name: `pm-AMM ${marketId}`, resolved: winningSide !== 0, winningSide }) as Market;
    const items = deriveNotifications(input({ positions: [pos({ marketId: '7', side: 'no' }), pos({ marketId: '8', side: 'yes' })], pmamm: [pm('7', 2), pm('8', 2)] }));
    expect(items).toEqual([
      { id: 'claim:pmamm:7:no', kind: 'position-claim', scope: 'personal', time: null, message: 'You won on “pm-AMM 7”. Claim 12.00 USDC in Portfolio.', href: CLAIMABLE_HREF },
    ]);
  });

  it('a settled turbo round of yours: a claim of its payout, a refund once cancelled; lost and open rounds are nothing', () => {
    const won = round();
    const cancelled = round({ round: 'RoundCancelled11111111111111111111111111111', asset_id: '42', symbol: 'SOL', status: 'cancelled', winner: null, close_ts: NOW - 300 });
    const live = round({ round: 'RoundLive1111111111111111111111111111111111', asset_id: '43', status: 'active', winner: null });
    const items = deriveNotifications(input({
      positions: [
        pos({ kind: 4, marketId: won.asset_id, market: won.round, outcome: 1, shares: 10n * U }),
        pos({ kind: 4, marketId: won.asset_id, market: won.round, outcome: 2, shares: 4n * U }),
        // Matched by its asset id when the note's leaf names no round.
        pos({ kind: 4, marketId: '42', market: null, outcome: 2, shares: 3n * U }),
        pos({ kind: 4, marketId: '43', market: live.round, outcome: 1, shares: 3n * U }),
      ],
      rounds: [won, cancelled, live],
    }));
    const paid = turboClaimable(won, 1, 10n * U)!;
    expect(paid).toBeGreaterThan(10n * U);
    expect(items).toEqual([
      {
        id: `turbo:${cancelled.round}:2`, kind: 'turbo-refund', scope: 'personal', time: NOW - 300,
        message: 'Your Solana Up or Down round is cancelled. Claim your stake back in Portfolio.', href: CLAIMABLE_HREF,
      },
      {
        id: `turbo:${won.round}:1`, kind: 'turbo-claim', scope: 'personal', time: NOW - 600,
        message: `You won your Bitcoin Up or Down round. Claim ${(Number(paid) / 1e6).toFixed(2)} USDC in Portfolio.`, href: CLAIMABLE_HREF,
      },
    ]);
    // A round older than the rounds read is unknown here: nothing is made up for it.
    expect(deriveNotifications(input({ positions: [pos({ kind: 4, marketId: '99', market: 'Old1111111111111111111111111111111111111111', outcome: 1 })], rounds: [won] }))).toEqual([]);
  });

  it('a launch you pledged on: closed without opening, or cancelled, withdraws in full; one item per launch', () => {
    const expired = launch({ market_id: '10', status: 'expired', funding_deadline: NOW - 500 });
    const late = launch({ market_id: '11', funding_deadline: NOW - 10 });
    const cancelled = launch({ market_id: '12', status: 'cancelled' });
    const funding = launch({ market_id: '13' });
    const items = deriveNotifications(input({
      positions: [pledge('10', 1, 5n * U), pledge('10', 2, 5n * U), pledge('11', 1, U), pledge('12', 2, U), pledge('13', 1, U)],
      launches: [expired, late, cancelled, funding],
    }));
    expect(items.map((n) => [n.id, n.kind, n.time, n.href])).toEqual([
      ['launch-cancelled:12', 'launch-cancelled', null, CLAIMABLE_HREF],
      ['launch-expired:11', 'launch-expired', NOW - 10, CLAIMABLE_HREF],
      ['launch-expired:10', 'launch-expired', NOW - 500, CLAIMABLE_HREF],
    ]);
    expect(items[0]!.message).toBe('“Will ETH-USD close at or above $1,350?” is cancelled. Withdraw your pledge in full in Portfolio.');
    expect(items[1]!.message).toBe('“Will ETH-USD close at or above $1,350?” closed without opening its market. Withdraw your pledge in full in Portfolio.');
  });

  it('a launch you pledged on that opened its market links to the market, for a week; then its exit, once final', () => {
    const g = venueLaunch.graduation(50n * U, 55n * U).market;
    const books = (o: Partial<OpenedMarket> = {}): OpenedMarket => ({
      status: VENUE_STATUS.ACTIVE, winner: 0, resolvedAt: 0, winnerClaimPriority: 600,
      outcomeShares: g.outcomeShares, outcomeCollateral: g.outcomeCollateral, marketCredits: g.marketCredits, refundsOwed: g.refundsOwed,
      totalLp: g.totalLp, founderLp: g.founderLp, creatorFees: g.creatorFees, creatorPaid: g.creatorPaid, ...o,
    });
    const grad = launch({ status: 'graduated', graduated_at: NOW - 3_600, can_graduate: false, graduate_reason: 'not_funding' });
    const id = grad.market_id;
    const opened = deriveNotifications(input({ positions: [pledge(id, 1, 40n * U)], launches: [grad], venues: [venue({ market_id: id })] }));
    expect(opened).toEqual([
      {
        id: `launch-opened:${id}`, kind: 'launch-opened', scope: 'personal', time: NOW - 3_600,
        message: '“Will ETH-USD close at or above $1,350?” opened its market. Your pledge now holds shares and liquidity.', href: `/market/${id}`,
      },
    ]);
    // Older than RECENT_SEC: no longer news.
    expect(deriveNotifications(input({ positions: [pledge(id, 1, 40n * U)], launches: [{ ...grad, graduated_at: NOW - RECENT_SEC - 1 }], venues: [venue({ market_id: id })] }))).toEqual([]);

    // Resolved Yes: the winners claim first for 600 s, then each side exits; one item with both sides' exit.
    const resolved = books({ status: VENUE_STATUS.RESOLVED, winner: 1, resolvedAt: NOW - 700 });
    const final = venue({ market_id: id, status: 'resolved', winner: 1, resolved_at: NOW - 700 });
    const sides = [pledge(id, 1, 40n * U), pledge(id, 2, 25n * U)];
    const exit = deriveNotifications(input({ positions: sides, launches: [grad], venues: [final], opened: new Map([[id, resolved]]) }));
    expect(exit.map((n) => [n.id, n.kind, n.time, n.href])).toEqual([[`launch-exit:${id}`, 'launch-exit', NOW - 100, CLAIMABLE_HREF]]);
    expect(exit[0]!.message).toMatch(/^Your pledge on “Will ETH-USD close at or above \$1,350\?” can exit for \d+\.\d\d USDC\. Exit in Portfolio\.$/);
    // Still inside the winners-first window: nothing yet (and no "opened" news for a final market).
    const waiting = books({ status: VENUE_STATUS.RESOLVED, winner: 1, resolvedAt: NOW - 100 });
    expect(deriveNotifications(input({ positions: sides, launches: [grad], venues: [final], opened: new Map([[id, waiting]]) }))).toEqual([]);
    // The books not read (the read failed): no exit is claimed without them.
    expect(deriveNotifications(input({ positions: sides, launches: [grad], venues: [final] }))).toEqual([]);
  });

  it('a pledge on a launch the list does not have (unlisted) is nothing', () => {
    expect(deriveNotifications(input({ positions: [pledge('77', 1, U)], launches: [launch({ status: 'cancelled' })] }))).toEqual([]);
  });

  it('a market you hold that closes within the hour, once, whether shares, liquidity or an opened launch', () => {
    const soon = venue({ market_id: '5', close_ts: NOW + 1_800, phase: 'trading' });
    const later = venue({ market_id: '6', close_ts: NOW + CLOSING_SOON_SEC + 60 });
    const closed = venue({ market_id: '7', close_ts: NOW + 600, status: 'closed', phase: 'closed' });
    const items = deriveNotifications(input({
      positions: [share('5', 1), pos({ marketId: '5', kind: 3, outcome: 0 }), share('6', 1), share('7', 1)],
      venues: [soon, later, closed],
    }));
    expect(items).toEqual([
      {
        id: 'closing:5', kind: 'closing-soon', scope: 'personal', time: NOW + 1_800 - CLOSING_SOON_SEC,
        message: `“Will SOL close above $60?” closes at @${NOW + 1_800}. You hold a position in it.`, href: '/market/5',
      },
    ]);
  });
});

describe('deriveNotifications: public items and the locked balance', () => {
  const watched = [
    venue({ market_id: '21', close_ts: NOW + 900 }),
    venue({ market_id: '22', status: 'resolved', winner: 2, resolved_at: NOW - 3_000 }),
    venue({ market_id: '23', status: 'cancelled', resolved_at: NOW - 4_000 }),
    venue({ market_id: '24', status: 'resolved', winner: 1, resolved_at: NOW - RECENT_SEC - 1 }),
    venue({ market_id: '25' }),
  ];

  it('locked: no personal item at all, only the watchlist and new launches', () => {
    const items = deriveNotifications(input({
      positions: null,
      venues: [...watched, venue({ market_id: '1', status: 'resolved', winner: 1 })],
      launches: [launch({ market_id: '31', created_at: NOW - 60 }), launch({ market_id: '32', listed: false }), launch({ market_id: '33', funding_deadline: NOW - 1 }), launch({ market_id: '34', status: 'graduated' })],
      watchlist: ['21', '22', '23', '24', '25', '404', '21'],
      newLaunches: true,
    }));
    expect(items.every((n) => n.scope === 'public')).toBe(true);
    expect(items.map((n) => [n.id, n.kind, n.href])).toEqual([
      ['launch-new:31', 'launch-new', '/launch/31'],
      ['closing:21', 'closing-soon', '/market/21'],
      ['watch-resolved:22', 'watch-resolved', '/market/22'],
      ['watch-cancelled:23', 'watch-cancelled', '/market/23'],
    ]);
    expect(items.map((n) => n.message)).toEqual([
      'New launch collecting pledges: “Will ETH-USD close at or above $1,350?”.',
      `“Will SOL close above $60?” on your watchlist closes at @${NOW + 900}.`,
      '“Will SOL close above $60?” on your watchlist resolved No.',
      '“Will SOL close above $60?” on your watchlist is cancelled.',
    ]);
  });

  it('new launches only when the launches feature is on, and not the ones you pledged on', () => {
    const launches = [launch({ market_id: '31' }), launch({ market_id: '35' })];
    expect(deriveNotifications(input({ launches, newLaunches: false }))).toEqual([]);
    expect(deriveNotifications(input({ launches, newLaunches: true, positions: [pledge('35', 1, U)] })).map((n) => n.id)).toEqual(['launch-new:31']);
  });

  it('a watched market you hold: one closing item (yours), and its result through your position instead', () => {
    const items = deriveNotifications(input({
      positions: [share('21', 1), share('22', 2)],
      venues: watched,
      watchlist: ['21', '22'],
    }));
    expect(items.map((n) => [n.id, n.scope])).toEqual([
      ['closing:21', 'personal'],
      ['claim:venue:22:2', 'personal'],
    ]);
  });

  it('the same item keeps its id as time passes, so its read mark holds', () => {
    const at = (now: number) => deriveNotifications(input({ now, venues: watched, watchlist: ['21', '22'] })).map((n) => n.id);
    expect(at(NOW)).toEqual(at(NOW + 300));
    // Once the market closes, its "closes soon" item goes away by itself.
    expect(at(NOW + 901)).toEqual(['watch-resolved:22']);
  });
});

describe('deriveNotifications: the claims Portfolio’s rows found, merged in', () => {
  const DAYS3 = 3 * 86_400;
  /** A turbo stake and what Portfolio published for it, from the round its row read by id. */
  const turboHeld = (r: TurboRound, side: 1 | 2, shares: bigint) => {
    const p = pos({ kind: 4, marketId: r.asset_id, market: r.round, outcome: side, shares });
    const due = turboDue(r, side, shares);
    const claim: PortfolioClaim = {
      type: 'turbo', key: positionKey(p), shares, round: r.round, side, state: due.state === 'won' ? 'claim' : 'refund', symbol: r.symbol, amount: due.amount!, time: r.close_ts,
    };
    return { p, claim };
  };
  const old = round({ round: 'RoundOld11111111111111111111111111111111111', asset_id: '501', symbol: 'SOL', close_ts: NOW - DAYS3, pools: { up: String(10n * U), down: String(8n * U) } });
  const oldCancelled = round({ round: 'RoundOld22222222222222222222222222222222222', asset_id: '502', status: 'cancelled', winner: null, close_ts: NOW - DAYS3 - 300 });

  it('claims the lists do not cover (turbo rounds past the newest, a market or launch the lists leave out, evidence): one item each', () => {
    const won = turboHeld(old, 1, 10n * U);
    const refunded = turboHeld(oldCancelled, 2, 3n * U);
    const hidden = share('900', 2, 7n * U);
    const cancelled = share('901', 1, 2n * U);
    const pm = pos({ marketId: '77', side: 'no', shares: 4n * U });
    const evidence = pos({ kind: 7, marketId: '12345', market: 'ItemPda1111111111111111111111111111111111111', shares: 2n * U });
    const portfolio: PortfolioClaim[] = [
      won.claim,
      refunded.claim,
      { type: 'venue', key: positionKey(hidden), shares: 7n * U, marketId: '900', outcome: 2, state: 'claim', question: 'Hidden market 900', time: NOW - 7_200 },
      { type: 'venue', key: positionKey(cancelled), shares: 2n * U, marketId: '901', outcome: 1, state: 'refund', question: 'Hidden market 901', time: null },
      { type: 'pmamm', key: positionKey(pm), shares: 4n * U, marketId: '77', side: 'no', name: 'pm-AMM 77' },
      { type: 'evidence', key: positionKey(evidence), shares: 2n * U, itemId: '12345', state: 'claim', amount: 2_500_000n, question: 'Will SOL close above $60?', time: NOW - 100 },
    ];
    // The bell's lists have none of them: no rounds, no venue markets, no pm-AMM markets.
    const items = deriveNotifications(input({ positions: [won.p, refunded.p, hidden, cancelled, pm, evidence], portfolio }));
    expect(items).toEqual([
      { id: 'claim:pmamm:77:no', kind: 'position-claim', scope: 'personal', time: null, message: 'You won on “pm-AMM 77”. Claim 4.00 USDC in Portfolio.', href: CLAIMABLE_HREF },
      { id: 'refund:venue:901:1', kind: 'position-refund', scope: 'personal', time: null, message: '“Hidden market 901” is cancelled. Claim your refund in Portfolio.', href: CLAIMABLE_HREF },
      {
        id: 'claim:evidence:12345', kind: 'position-claim', scope: 'personal', time: NOW - 100,
        message: 'Your evidence on “Will SOL close above $60?” pays out. Claim 2.50 USDC in Portfolio.', href: CLAIMABLE_HREF,
      },
      { id: 'claim:venue:900:2', kind: 'position-claim', scope: 'personal', time: NOW - 7_200, message: 'You won on “Hidden market 900”. Claim 7.00 USDC in Portfolio.', href: CLAIMABLE_HREF },
      {
        id: `turbo:${old.round}:1`, kind: 'turbo-claim', scope: 'personal', time: NOW - DAYS3,
        message: 'You won your Solana Up or Down round. Claim 18.00 USDC in Portfolio.', href: CLAIMABLE_HREF,
      },
      {
        id: `turbo:${oldCancelled.round}:2`, kind: 'turbo-refund', scope: 'personal', time: NOW - DAYS3 - 300,
        message: 'Your Bitcoin Up or Down round is cancelled. Claim your stake back in Portfolio.', href: CLAIMABLE_HREF,
      },
    ]);
  });

  it('a claim the bell finds itself gets the same item from Portfolio (same id: its read mark carries over)', () => {
    const r = round();
    const held = turboHeld(r, 1, 10n * U);
    const own = deriveNotifications(input({ positions: [held.p], rounds: [r] }));
    expect(own.map((n) => n.id)).toEqual([`turbo:${r.round}:1`]);
    // The round aged out of the newest rounds read: Portfolio's claim says the same thing, under the same id.
    expect(deriveNotifications(input({ positions: [held.p], rounds: [], portfolio: [held.claim] }))).toEqual(own);
  });

  it('a claim found both ways shows once: the bell’s own, even where the two disagree', () => {
    const r = round();
    const held = turboHeld(r, 1, 10n * U);
    const own = deriveNotifications(input({ positions: [held.p], rounds: [r] }));
    expect(deriveNotifications(input({ positions: [held.p], rounds: [r], portfolio: [held.claim] }))).toEqual(own);
    expect(deriveNotifications(input({ positions: [held.p], rounds: [r], portfolio: [{ ...held.claim, state: 'refund' }] }))).toEqual(own);

    // A venue claim (id claim:…) and a refund for the same position (id refund:…): still one item.
    const p = share('1', 1);
    const v = venue({ market_id: '1', status: 'resolved', winner: 1, resolved_at: NOW - 60 });
    const refund: PortfolioClaim = { type: 'venue', key: positionKey(p), shares: p.shares, marketId: '1', outcome: 1, state: 'refund', question: 'Q', time: null };
    expect(deriveNotifications(input({ positions: [p], venues: [v], portfolio: [refund] })).map((n) => n.id)).toEqual(['claim:venue:1:1']);
  });

  it('only while the wallet holds the position at that size; nothing while locked; none published is today’s list', () => {
    const held = turboHeld(old, 1, 10n * U);
    expect(deriveNotifications(input({ positions: [], portfolio: [held.claim] }))).toEqual([]);
    expect(deriveNotifications(input({ positions: [{ ...held.p, shares: 11n * U }], portfolio: [held.claim] }))).toEqual([]);
    expect(deriveNotifications(input({ positions: null, portfolio: [held.claim] }))).toEqual([]);
    const r = round();
    const live = turboHeld(r, 1, 10n * U);
    expect(deriveNotifications(input({ positions: [live.p], rounds: [r], portfolio: [] }))).toEqual(deriveNotifications(input({ positions: [live.p], rounds: [r] })));
  });

  it('launch pledges: one item per launch, a withdrawal on any side says it, else the sides’ exits add up; once with the bell’s own', () => {
    const yes = pledge('600', 1, 40n * U);
    const no = pledge('600', 2, 25n * U);
    const exit = (p: PositionView, amount: bigint): PortfolioClaim => ({
      type: 'launch', key: positionKey(p), shares: p.shares, marketId: '600', due: 'exit', amount, question: 'Unlisted launch', time: NOW - 100,
    });
    expect(deriveNotifications(input({ positions: [yes, no], portfolio: [exit(yes, 30n * U), exit(no, 5n * U)] }))).toEqual([
      {
        id: 'launch-exit:600', kind: 'launch-exit', scope: 'personal', time: NOW - 100,
        message: 'Your pledge on “Unlisted launch” can exit for 35.00 USDC. Exit in Portfolio.', href: CLAIMABLE_HREF,
      },
    ]);

    const a = pledge('601', 1, 5n * U);
    const b = pledge('601', 2, 5n * U);
    const expired: PortfolioClaim = { type: 'launch', key: positionKey(b), shares: b.shares, marketId: '601', due: 'expired', amount: 5n * U, question: 'Old launch', time: NOW - 500 };
    expect(deriveNotifications(input({ positions: [a, b], portfolio: [expired] }))).toEqual([
      {
        id: 'launch-expired:601', kind: 'launch-expired', scope: 'personal', time: NOW - 500,
        message: '“Old launch” closed without opening its market. Withdraw your pledge in full in Portfolio.', href: CLAIMABLE_HREF,
      },
    ]);

    // The bell's list has the launch: its own item, once (even with Portfolio saying "cancelled").
    const listed = launch({ market_id: '601', status: 'expired', funding_deadline: NOW - 500 });
    const items = deriveNotifications(input({ positions: [a, b], launches: [listed], portfolio: [expired, { ...expired, key: positionKey(a), due: 'cancelled' }] }));
    expect(items.map((n) => n.id)).toEqual(['launch-expired:601']);
  });
});

describe('position-state: the reading Portfolio rows and the notifications share', () => {
  it('venue shares', () => {
    expect(venueShareState(undefined, 1)).toBe('unknown');
    expect(venueShareState({ status: 'active', winner: null }, 1)).toBe('open');
    expect(venueShareState({ status: 'pending_resolution', winner: null }, 1)).toBe('open');
    expect(venueShareState({ status: 'resolved', winner: 2 }, 2)).toBe('claim');
    expect(venueShareState({ status: 'resolved', winner: 2 }, 1)).toBe('lost');
    expect(venueShareState({ status: 'cancelled', winner: null }, 1)).toBe('refund');
  });

  it('pm-AMM shares', () => {
    expect(pmAmmShareState(undefined, 'yes')).toBe('unknown');
    expect(pmAmmShareState({ resolved: false, winningSide: 0 }, 'yes')).toBe('open');
    expect(pmAmmShareState({ resolved: true, winningSide: 1 }, 'yes')).toBe('claim');
    expect(pmAmmShareState({ resolved: true, winningSide: 1 }, 'no')).toBe('lost');
  });

  it('turbo stakes', () => {
    expect(turboStakeState(turboDue(null, 1, U))).toBe('unknown');
    expect(turboStakeState(turboDue(round({ status: 'active', winner: null }), 1, U))).toBe('open');
    expect(turboStakeState(turboDue(round(), 1, U))).toBe('claim');
    expect(turboStakeState(turboDue(round(), 2, U))).toBe('lost');
    expect(turboStakeState(turboDue(round({ status: 'cancelled', winner: null }), 2, U))).toBe('refund');
  });

  it('launch pledges', () => {
    expect(launchPledgeState({ state: 'unknown' }, false)).toBe('unknown');
    expect(launchPledgeState({ state: 'unknown' }, true)).toBe('open');
    expect(launchPledgeState({ state: 'withdraw', amount: U, why: 'funding' }, true)).toBe('open');
    expect(launchPledgeState({ state: 'withdraw', amount: U, why: 'expired' }, true)).toBe('refund');
    expect(launchPledgeState({ state: 'withdraw', amount: U, why: 'cancelled' }, true)).toBe('refund');
    expect(launchPledgeState({ state: 'waiting', opensAt: NOW }, true)).toBe('open');
    expect(launchPledgeState({ state: 'exit', amount: U, sharesPaid: U, lpPaid: 0n, cancelled: false }, true)).toBe('claim');
    expect(launchPledgeState({ state: 'nothing' }, true)).toBe('lost');
  });
});
