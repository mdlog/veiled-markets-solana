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
import { chainedOf, currentTurboRound, invalidateTurbo, listTurboRounds, pythNumber, readTurboPrice, turboDisplayPrice, readTurboRound, sideName, sideNumber, turboClaimable, turboDue, turboNetStake, turboOdds, turboSymbols } from './turbo';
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

  it('shows the live Pyth Hermes price when the API has one', () => {
    const live = { price: '6700000000', conf: '2000000', expo: -8, value: '67', publish_time: 1029, age_sec: 1, source: 'pyth_hermes' as const };
    expect(turboDisplayPrice(feed(live))).toEqual({ price: 67, publishTime: 1029, conf: 0.02, source: 'live' });
  });

  it('falls back to the on-chain account the round settles on, and to null without either', () => {
    expect(turboDisplayPrice(feed(null))).toEqual({ price: 66.89405509, publishTime: 1000, conf: 0.031, source: 'onchain' });
    expect(turboDisplayPrice(feed(undefined))?.source).toBe('onchain');
    expect(turboDisplayPrice({ ...feed(null), price: null, price_error: 'missing' })).toBeNull();
    expect(turboDisplayPrice(undefined)).toBeNull();
  });
});

describe('demo rounds (?source=mock)', () => {
  it('serves SOL and BTC rounds, newest first, with a live Pyth-shaped price', async () => {
    expect(await turboSymbols()).toEqual(['SOL', 'BTC']);
    const rounds = await listTurboRounds({ symbol: 'SOL', limit: 3 });
    expect(rounds).toHaveLength(3);
    expect(rounds[0].open_ts - rounds[1].open_ts).toBe(MOCK_TURBO_DURATION);
    const p = await readTurboPrice('SOL');
    expect(p?.price).toBeGreaterThan(150);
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
