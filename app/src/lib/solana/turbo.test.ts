// The turbo adapter (lib/solana/turbo.ts): the API's rounds in the NEAR pages' "chained market" shape, the payout
// rules (the SDK's venueTurbo twin of the program), and the demo rounds (?source=mock) the mock e2e walks.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TurboRound } from '@veiled/sdk/api/types';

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
const mode = vi.hoisted(() => ({ mock: true }));
vi.mock('./mode', async (importOriginal) => ({ ...(await importOriginal<typeof import('./mode')>()), isMockData: () => mode.mock }));

import type { TurboFeed } from '@veiled/sdk/api/types';
import { chainedOf, currentTurboRound, invalidateTurbo, listTurboRounds, pythNumber, readTurboPrice, roundOracle, turboDisplayPrice, readTurboRound, sideName, sideNumber, turboClaimable, turboClose, turboDue, turboNetStake, turboOdds, turboResult, turboSymbols } from './turbo';
import { mockCancelTurboRound, mockTurboBet, mockTurboClaim, MOCK_TURBO_DURATION } from './mock/turbo';

const price = (value: string, publish_time = 1_800_000_000) => ({ price: '0', conf: '0', expo: -8, value, publish_time });

const round = (over: Partial<TurboRound> = {}): TurboRound =>
  ({
    round: 'RoundPda1111111111111111111111111111111111',
    round_id: 'ab'.repeat(32),
    asset_id: '42',
    symbol: 'SOL',
    price_account: '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
    feed_id: 'ef'.repeat(32),
    status: 'active',
    winner: null,
    open_ts: 1_800_000_000,
    close_ts: 1_800_000_300,
    betting_deadline: 1_800_000_240,
    close_window: 60,
    betting_open: true,
    open_price: price('186.40000000'),
    close_price: null,
    pools: { up: '30000000', down: '10000000' },
    bets: 4,
    fee_pot: '0',
    payout_ratio: null,
    claimed: '0',
    paid_out: '0',
    closed: false,
    live: true,
    ...over,
  }) as unknown as TurboRound;

beforeEach(() => {
  mode.mock = true;
  localStorage.clear();
  invalidateTurbo();
});

describe('the chained market shape', () => {
  it('names the round by its PDA, with the on-chain baseline and the close as the deadline', () => {
    const c = chainedOf(round(), 1_800_000_100);
    expect(c.market_id).toBe('RoundPda1111111111111111111111111111111111');
    expect(c.baseline_price).toBeCloseTo(186.4);
    expect(c.deadline_ms).toBe(1_800_000_300_000);
    expect(c.status).toBe('active');
    expect(c.closing_price).toBeUndefined();
  });

  it('is resolving past its close until someone settles it, then shows the closing price', () => {
    expect(chainedOf(round(), 1_800_000_301).status).toBe('resolving');
    const settled = chainedOf(round({ status: 'resolved', winner: 'down', close_price: price('186.10000000') }), 1_800_000_400);
    expect(settled.status).toBe('resolved');
    expect(settled.closing_price).toBeCloseTo(186.1);
    expect(chainedOf(round({ status: 'cancelled' })).status).toBe('cancelled');
  });

  it('reads Pyth prices from the exact decimal and the sides as the NEAR pages name them', () => {
    expect(pythNumber(price('91850.12345678'))).toBeCloseTo(91850.12345678);
    expect(pythNumber(null)).toBe(0);
    expect(sideNumber('UP')).toBe(1);
    expect(sideNumber('DOWN')).toBe(2);
    expect(sideName(2)).toBe('DOWN');
    expect(sideName(1)).toBe('UP');
  });
});

describe('payouts (the program rules)', () => {
  it('pays the winning side its share of both pools, the losing side nothing', () => {
    const r = round({ status: 'resolved', winner: 'down' });
    // 10 USDC DOWN pool takes the whole 40 USDC: 1 USDC of stake pays 4.
    expect(turboClaimable(r, 2, 1_000_000n)).toBe(4_000_000n);
    expect(turboClaimable(r, 1, 1_000_000n)).toBeNull();
  });

  it('refunds the stake on a cancelled round, and pays nothing before a settle', () => {
    expect(turboClaimable(round({ status: 'cancelled' }), 1, 1_234_567n)).toBe(1_234_567n);
    expect(turboClaimable(round(), 1, 1_000_000n)).toBeNull();
  });

  it('says what a stake is owed, as Portfolio shows it (the devnet tester: a lone UP stake that won, one refunded)', () => {
    expect(turboDue(null, 1, 985_050n)).toEqual({ state: 'unknown', amount: null });
    expect(turboDue(round(), 1, 985_050n)).toEqual({ state: 'open', amount: null });
    // 2uNiJaNu…: UP alone, settled UP. The lone stake takes the whole pool, its own.
    const won = round({ status: 'resolved', winner: 'up', pools: { up: '985050', down: '0' } } as Partial<TurboRound>);
    expect(turboDue(won, 1, 985_050n)).toEqual({ state: 'won', amount: 985_050n });
    expect(turboDue(round({ status: 'resolved', winner: 'down' }), 1, 1_000_000n)).toEqual({ state: 'lost', amount: null });
    // 6SvuVRw9…: settled with no stake on the winning side, so the program cancelled it: the stake comes back.
    expect(turboDue(round({ status: 'cancelled', pools: { up: '985050', down: '0' } } as Partial<TurboRound>), 1, 985_050n)).toEqual({
      state: 'refund',
      amount: 985_050n,
    });
  });

  it('says how an ended round closed: its baseline, its on-chain close and the side the close favours', () => {
    expect(turboClose(null)).toBeNull();
    expect(turboClose(round())).toBeNull(); // no close yet
    const settled = round({ status: 'resolved', winner: 'down', close_price: price('186.35000000', 1_800_000_306) } as Partial<TurboRound>);
    expect(turboClose(settled)).toEqual({ baseline: 186.4, closing: 186.35, direction: 'DOWN' });
    // Settled with no stake on the winning side: cancelled, but it still closed on a price.
    const empty = round({ status: 'cancelled', winner: 'up', close_price: price('186.50000000'), pools: { up: '0', down: '5' } } as Partial<TurboRound>);
    expect(turboClose(empty)).toEqual({ baseline: 186.4, closing: 186.5, direction: 'UP' });
    // A tie is DOWN's when the API names no winner.
    expect(turboClose(round({ status: 'cancelled', close_price: price('186.40000000') } as Partial<TurboRound>))!.direction).toBe('DOWN');
  });

  it('says how a side ended, as History shows it: win, lose, refund or open', () => {
    expect(turboResult(null, 1, 1_000_000n)).toBeNull();
    expect(turboResult(round(), 1, 1_000_000n)).toEqual({ result: 'open', payout: null });
    const down = round({ status: 'resolved', winner: 'down' });
    expect(turboResult(down, 2, 1_000_000n)).toEqual({ result: 'win', payout: 4_000_000n });
    expect(turboResult(down, 1, 1_000_000n)).toEqual({ result: 'lose', payout: null });
    // A tie settles DOWN: the UP side lost.
    expect(turboResult(round({ status: 'resolved', winner: 'down' }), 1, 0n)).toEqual({ result: 'lose', payout: null });
    // A claim entry may carry no stake: still a win, read from the side against the winner.
    expect(turboResult(round({ status: 'resolved', winner: 'up' }), 1, 0n)).toEqual({ result: 'win', payout: null });
    expect(turboResult(round({ status: 'cancelled' }), 2, 985_050n)).toEqual({ result: 'refund', payout: 985_050n });
  });

  it('quotes what a side pays per unit if the round closed now', () => {
    expect(turboOdds(round(), 1)).toBeCloseTo(40 / 30);
    expect(turboOdds(round(), 2)).toBeCloseTo(4);
    expect(turboOdds(round({ pools: { up: '0', down: '0' } } as Partial<TurboRound>), 1)).toBe(0);
  });

  it('nets the relayer fee, then the 0.5 % venue fee, off a bet', () => {
    // 1 USDC, 0.01 relayer fee: 0.99 to the venue, 0.5 % fee (floor) → 0.98505 stake.
    expect(turboNetStake(1_000_000n, 10_000n)).toBe(985_050n);
    // Below the venue minimum after the relayer fee: no stake.
    expect(turboNetStake(10_500n, 10_000n)).toBe(0n);
  });
});

describe('turboDisplayPrice', () => {
  const feed = (live: TurboFeed['live']): TurboFeed => ({
    feed: 'F', symbol: 'SOL', price_account: 'P', feed_id: 'ef'.repeat(32), duration: 300, close_window: 60, enabled: true,
    price: { price: '6689405509', conf: '3100000', expo: -8, value: '66.89405509', publish_time: 1000, age_sec: 30, verification: 'full' },
    price_error: null,
    live,
  });

  it('shows the live Pyth Hermes price when the API has one (a Pyth feed)', () => {
    const live = { price: '6700000000', conf: '2000000', expo: -8, value: '67', publish_time: 1029, age_sec: 1, source: 'pyth_hermes' as const };
    expect(turboDisplayPrice(feed(live))).toEqual({ price: 67, publishTime: 1029, conf: 0.02, source: 'live', oracle: 'pyth' });
  });

  it('falls back to the on-chain account the round settles on, and to null without either', () => {
    expect(turboDisplayPrice(feed(null))).toEqual({ price: 66.89405509, publishTime: 1000, conf: 0.031, source: 'onchain', oracle: 'pyth' });
    expect(turboDisplayPrice(feed(undefined))?.source).toBe('onchain');
    expect(turboDisplayPrice({ ...feed(null), price: null, price_error: 'missing' })).toBeNull();
    expect(turboDisplayPrice(undefined)).toBeNull();
  });

  // A Chainlink feed: its feed_id is the hex of its price account (SOL/USD on devnet); conf 0, no verification, no Hermes.
  const chainlinkFeed = (over: Record<string, unknown> = {}) => ({
    ...feed(null),
    price_account: '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR',
    feed_id: '78f57ae1195e8c497a8be054ad52adf4c8976f8436732309e22af7067724ad96',
    close_window: 30,
    price: { price: '5831903208', conf: '0', expo: -8, value: '58.31903208', publish_time: 1796541035, age_sec: 2, verification: null },
    oracle: 'chainlink' as const,
    ...over,
  });

  it('shows a Chainlink feed\'s on-chain answer, with no confidence interval, even if a live price were sent', () => {
    const live = { price: '1', conf: '1', expo: -8, value: '0.00000001', publish_time: 1, age_sec: 0, source: 'pyth_hermes' as const };
    expect(turboDisplayPrice(chainlinkFeed({ live }))).toEqual({ price: 58.31903208, publishTime: 1796541035, conf: 0, source: 'onchain', oracle: 'chainlink' });
  });
});

describe('demo rounds (?source=mock)', () => {
  it('serves SOL, BTC, ETH and LINK rounds on Chainlink feeds, newest first, with an 8-decimal price and no conf', async () => {
    expect(await turboSymbols()).toEqual(['SOL', 'BTC', 'ETH', 'LINK']);
    const rounds = await listTurboRounds({ symbol: 'SOL', limit: 3 });
    expect(rounds).toHaveLength(3);
    expect(rounds[0].open_ts - rounds[1].open_ts).toBe(MOCK_TURBO_DURATION);
    expect(rounds[0].price_account).toBe('99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR');
    expect(roundOracle(rounds[0])).toBe('chainlink');
    expect(rounds[0].open_price).toMatchObject({ conf: '0', expo: -8 });
    expect(rounds[0].close_window).toBe(30);
    const p = await readTurboPrice('SOL');
    expect(p?.price).toBeGreaterThan(150);
    expect(p).toMatchObject({ conf: 0, source: 'onchain', oracle: 'chainlink' });
    for (const s of ['ETH', 'LINK']) expect((await readTurboPrice(s))?.oracle).toBe('chainlink');
  });

  it('settles a demo round on the first answer at or after the close, inside the 30 s window', async () => {
    const settled = (await listTurboRounds({ symbol: 'LINK', status: 'resolved', limit: 5 }))[0]
      ?? (await listTurboRounds({ symbol: 'LINK', status: 'cancelled', limit: 5 }))[0];
    expect(settled?.close_price).toBeTruthy();
    const t = settled!.close_price!.publish_time;
    expect(t).toBeGreaterThanOrEqual(settled!.close_ts);
    expect(t).toBeLessThanOrEqual(settled!.close_ts + settled!.close_window);
    // The open price is the latest answer at the open (the demo feed publishes every 3 s).
    expect(settled!.open_ts - settled!.open_price.publish_time).toBeGreaterThanOrEqual(0);
    expect(settled!.open_ts - settled!.open_price.publish_time).toBeLessThan(3);
  });

  it('finds the current round, and a round by its PDA', async () => {
    const c = await currentTurboRound('BTC');
    expect(c?.symbol).toBe('BTC');
    expect((await readTurboRound(c!.market_id))?.round).toBe(c!.market_id);
    expect(await readTurboRound('NotARound1111111111111111111111111111111111')).toBeNull();
  });

  it('applies a bet to the round pool, refuses a claim before the settle, and refunds a cancelled round', async () => {
    // 5 s into a demo round: betting is open (it closes duration/5 before the close).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Math.floor(Date.now() / (MOCK_TURBO_DURATION * 1000)) * MOCK_TURBO_DURATION * 1000 + 5000);
    const c = (await currentTurboRound('SOL'))!;
    const r = c.round;
    expect(r.betting_open).toBe(true);
    const before = BigInt(r.pools.up);
    const stake = mockTurboBet({ round: r.round, side: 1, amount: 990_000n });
    expect(stake).toBe(985_050n);
    invalidateTurbo();
    expect(BigInt((await readTurboRound(r.round))!.pools.up)).toBe(before + stake);
    expect(() => mockTurboClaim({ round: r.round, side: 1, stake })).toThrow(/not settled/);
    mockCancelTurboRound(r.round);
    invalidateTurbo();
    expect((await readTurboRound(r.round))!.status).toBe('cancelled');
    expect(mockTurboClaim({ round: r.round, side: 1, stake, dryRun: true })).toBe(stake);
    vi.useRealTimers();
  });
});
