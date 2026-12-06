// The scheduler against a fake clock and a fake chain (test/helpers/fake-chain.ts applies the program's turbo
// rules). No network.
import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { beforeEach, describe, expect, test } from 'vitest';
import { CANCEL_CLOSE_MAX_ATTEMPTS, Keeper } from '../src/keeper.js';
import { memoryLogger } from '../src/log.js';
import { TURBO_ACTIVE, TURBO_CANCELLED, TURBO_RESOLVED, TURBO_UP } from '../src/sdk.js';
import { CLAIM_TIMEOUT, PAUSE_TURBO, Venue } from '../src/venue.js';
import { CL_ETH, CL_SOL, STORE, clFeedId } from './helpers/chainlink.js';
import { FakeChain, FakeClock } from './helpers/fake-chain.js';
import { BTC_FEED_ID, BTC_PRICE_ACCOUNT, SOL_FEED_ID, SOL_PRICE_ACCOUNT } from './helpers/pyth.js';

const PROGRAM = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
/** A 5-minute boundary (1_800_000_000 % 300 == 0). */
const B0 = 1_800_000_000;
const SOL_PA = new PublicKey(SOL_PRICE_ACCOUNT);

let venue: Venue;
let clock: FakeClock;
let chain: FakeChain;
let log: ReturnType<typeof memoryLogger>;
let keeper: Keeper;

function makeKeeper(over: { symbols?: string[]; dryRun?: boolean } = {}) {
  keeper = new Keeper({ chain, sender: chain, venue, clock, log, ...over });
  return keeper;
}

async function step(to?: number) {
  if (to !== undefined) clock.set(to);
  await keeper.tick();
  await keeper.idle();
}

const solPrice = (publishTime: number, extra: { partial?: number; price?: bigint; conf?: bigint } = {}) =>
  chain.setPrice(SOL_PRICE_ACCOUNT, { feedId: SOL_FEED_ID, publishTime, ...extra });
/** Disables the SOL feed, so a test about existing rounds sees no opens at the boundaries it crosses. */
const noOpens = () => chain.putFeed({ symbol: 'SOL', priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID, enabled: false });

beforeEach(async () => {
  venue = new Venue(PROGRAM);
  clock = new FakeClock(B0 - 10);
  chain = new FakeChain(venue, clock);
  log = memoryLogger();
  await chain.putConfig();
  await chain.putFeed({ symbol: 'SOL', priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID, duration: 300, closeWindow: 60 });
  makeKeeper();
});

describe('open', () => {
  test('opens at the boundary, once, with open_ts = B', async () => {
    solPrice(B0 - 25);
    await keeper.discover();
    await step(B0 - 10);
    expect(chain.sent).toHaveLength(0); // the previous boundary (B0 − 300) is long past its open window

    solPrice(B0);
    await step(B0);
    const opens = chain.sentOf('open_round');
    expect(opens).toHaveLength(1);
    expect(opens[0]!.args.symbol).toBe('SOL');
    expect(String(opens[0]!.args.open_ts)).toBe(String(B0));
    expect(opens[0]!.at).toBe(B0);
    const round = chain.round(venue.roundAddress('SOL', B0))!;
    expect(round.status).toBe(TURBO_ACTIVE);
    expect(round.opener.equals(chain.payer)).toBe(true);
    expect(round.baselinePublishTime).toBe(B0);
    expect(keeper.counts.opened).toBe(1);

    await step(B0 + 2);
    await step(B0 + 30);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    const h = keeper.health();
    expect(h.feeds[0]!.lastOpenedRound).toMatchObject({ openTs: B0, by: 'keeper', signature: 'sig-1' });
    expect(h.feeds[0]!.status).toBe('ok');
    expect(h.feeds[0]!.lastUpdateAge).toBe(30);
  });

  test('waits for a Full update at most 55 s old, then opens inside the window', async () => {
    solPrice(B0 - 58); // 58 s old at B: too old to open on, not stale
    await keeper.discover();
    await step(B0);
    await step(B0 + 2);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.boundary).toMatchObject({ openTs: B0, state: 'pending' });
    solPrice(B0 + 1, { partial: 5 }); // fresh but Partial: wait
    await step(B0 + 4);
    expect(chain.sent).toHaveLength(0);
    solPrice(B0 + 6);
    await step(B0 + 8);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(chain.round(venue.roundAddress('SOL', B0))!.baselinePublishTime).toBe(B0 + 6);
  });

  test('skips a boundary after B + 50 s, logs it, and opens the next one', async () => {
    solPrice(B0 - 58);
    await keeper.discover();
    for (let t = B0; t <= B0 + 50; t += 2) await step(t);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.counts.skipped).toBe(0);

    await step(B0 + 51);
    expect(keeper.counts.skipped).toBe(1);
    expect(log.entries.some((e) => e.level === 'warn' && e.msg.startsWith('open skipped') && e.fields.openTs === B0)).toBe(true);
    expect(keeper.health().feeds[0]!.boundary).toMatchObject({ openTs: B0, state: 'skipped' });

    solPrice(B0 + 52); // too late for B0: never opened
    await step(B0 + 53);
    expect(chain.sent).toHaveLength(0);

    solPrice(B0 + 300);
    await step(B0 + 300);
    expect(chain.sentOf('open_round').map((s) => String(s.args.open_ts))).toEqual([String(B0 + 300)]);
    expect(keeper.counts.skipped).toBe(1);
  });

  test('retries a failed open (fresh transaction each time) until B + 50, then gives the boundary up', async () => {
    solPrice(B0 - 3);
    await keeper.discover();
    for (let i = 0; i < 100; i++) chain.failNext.push({ stage: 'confirm', error: 'block height exceeded' });
    for (let t = B0; t <= B0 + 60; t++) {
      if (t % 30 === 0) solPrice(t);
      await step(t);
    }
    const opens = chain.sentOf('open_round');
    // One try per 5 s from B to B + 50.
    expect(opens.length).toBe(11);
    expect(opens.every((s) => s.at >= B0 && s.at <= B0 + 50)).toBe(true);
    expect(keeper.counts.failed).toBe(11);
    expect(keeper.counts.skipped).toBe(1);
    expect(keeper.counts.opened).toBe(0);
  });

  test('refuses to open on a stale feed and reports it stale', async () => {
    solPrice(B0 - 200);
    await keeper.discover();
    for (let t = B0; t <= B0 + 60; t += 5) await step(t);
    expect(chain.sent).toHaveLength(0);
    const h = keeper.health();
    expect(h.ok).toBe(false);
    expect(h.feeds[0]).toMatchObject({ symbol: 'SOL', status: 'stale' });
    expect(h.feeds[0]!.lastUpdateAge).toBeGreaterThan(120);
    expect(h.warnings.join(' ')).toMatch(/SOL feed is stale/);

    // 121 s old is stale too; once a fresh update lands the feed is ok again and the next boundary opens.
    solPrice(B0 + 300 - 121);
    await step(B0 + 300);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.status).toBe('stale');
    solPrice(B0 + 300 + 3);
    await step(B0 + 300 + 5);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(keeper.health().feeds[0]!.status).toBe('ok');
  });

  test('a price account with the wrong owner or feed id is never opened on', async () => {
    chain.setPrice(SOL_PRICE_ACCOUNT, { feedId: SOL_FEED_ID, publishTime: B0 - 2 }, Keypair.generate().publicKey.toBase58());
    await keeper.discover();
    await step(B0);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.error).toMatch(/neither the Pyth receiver \(rec5EKMG\w+\) nor the Chainlink store \(HEvSKofv\w+\)/);
    chain.setPrice(SOL_PRICE_ACCOUNT, { feedId: BTC_FEED_ID, publishTime: B0 + 1 });
    await step(B0 + 3);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.error).toMatch(/carries feed e62df6c8/);
  });

  test('does not open while turbo is paused on the venue', async () => {
    await chain.putConfig(PAUSE_TURBO);
    solPrice(B0 - 2);
    await keeper.discover();
    await step(B0);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().paused).toBe(true);
    expect(keeper.health().feeds[0]!.boundary?.waiting).toMatch(/paused/);
  });

  test('KEEPER_SYMBOLS: only allowlisted feeds are opened', async () => {
    await chain.putFeed({ symbol: 'BTC', priceAccount: BTC_PRICE_ACCOUNT, feedId: BTC_FEED_ID, duration: 300, closeWindow: 150 });
    chain.setPrice(BTC_PRICE_ACCOUNT, { feedId: BTC_FEED_ID, publishTime: B0, price: 5_993_328_679_481n, conf: 5_081_320_519n });
    solPrice(B0);
    makeKeeper({ symbols: ['BTC'] });
    await keeper.discover();
    await step(B0);
    expect(chain.sentOf('open_round').map((s) => s.args.symbol)).toEqual(['BTC']);
    expect(keeper.health().feeds.map((f) => f.symbol)).toEqual(['BTC']);
  });

  test('disabled feeds are not opened', async () => {
    await chain.putFeed({ symbol: 'SOL', priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID, enabled: false });
    solPrice(B0 - 2);
    await keeper.discover();
    await step(B0);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds).toHaveLength(0);
  });
});

describe('one price ends a round and starts the next', () => {
  const B1 = B0 + 300;
  const prev = () => venue.roundAddress('SOL', B0);
  const next = () => venue.roundAddress('SOL', B1);

  async function openFirst() {
    solPrice(B0 + 1, { price: 7_220_000_000n });
    await keeper.discover();
    await step(B0 + 2);
    expect(chain.round(prev())!.status).toBe(TURBO_ACTIVE);
  }

  test('opens only on an update published at or after the boundary', async () => {
    solPrice(B0 - 4);
    await keeper.discover();
    await step(B0);
    await step(B0 + 2);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.boundary).toMatchObject({ openTs: B0, state: 'pending', waiting: 'no update since the boundary yet' });
    solPrice(B0 + 3);
    await step(B0 + 4);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(chain.round(prev())!.baselinePublishTime).toBe(B0 + 3);
  });

  test('settles the ending round and opens the next in one transaction: the next price to beat is the close', async () => {
    await openFirst();
    // The boundary passes on an update published before it: neither the settle nor the open may use it.
    solPrice(B1 - 2, { price: 7_250_000_000n });
    await step(B1);
    expect(chain.sentOf('settle_round')).toHaveLength(0);
    expect(chain.sentOf('open_round')).toHaveLength(1);

    // The first update at or after the boundary, pushed by the subscription.
    clock.set(B1 + 7);
    solPrice(B1 + 6, { price: 7_310_000_000n });
    chain.emit(SOL_PA);
    await keeper.idle();
    const settles = chain.sentOf('settle_round');
    const opens = chain.sentOf('open_round');
    expect(settles).toHaveLength(1);
    expect(opens).toHaveLength(2);
    expect(settles[0]!.result).toBe(opens[1]!.result); // one transaction
    expect(settles[0]!.at).toBe(B1 + 7);
    const closed = chain.round(prev())!;
    expect(closed).toMatchObject({ closePrice: 7_310_000_000n, closePublishTime: B1 + 6 });
    expect(chain.round(next())).toMatchObject({ status: TURBO_ACTIVE, baselinePrice: closed.closePrice, baselinePublishTime: closed.closePublishTime });
    expect(keeper.counts).toMatchObject({ opened: 2, settled: 1, failed: 0 });
    expect(log.entries.some((e) => e.msg === 'settled' && e.fields.withOpen === true)).toBe(true);
  });

  test('the 2 s poll sends the same joint transaction when no notification arrives', async () => {
    await openFirst();
    solPrice(B1 + 1, { price: 7_180_000_000n });
    await step(B1 + 2);
    const [settle] = chain.sentOf('settle_round');
    expect(settle!.result).toBe(chain.sentOf('open_round')[1]!.result);
    expect(chain.round(next())!.baselinePrice).toBe(chain.round(prev())!.closePrice);
  });

  test('a failed joint send settles the ending round alone, then opens the next', async () => {
    await openFirst();
    solPrice(B1 + 1, { price: 7_300_000_000n });
    chain.failNext.push({ stage: 'send', error: 'Blockhash not found' });
    await step(B1 + 2);
    expect(chain.round(prev())!.status).toBe(TURBO_ACTIVE);
    expect(chain.round(next())).toBeNull();

    await step(B1 + 4); // the settle goes alone now
    expect(chain.round(prev())!.status).not.toBe(TURBO_ACTIVE);
    await step(B1 + 8); // the open's retry, alone
    expect(chain.round(next())).toMatchObject({ status: TURBO_ACTIVE, baselinePublishTime: B1 + 1 });
    expect(chain.sentOf('settle_round').map((s) => s.result.ok)).toEqual([false, true]);
  });

  test('settles alone when the next round cannot open (turbo paused)', async () => {
    await openFirst();
    await chain.putConfig(PAUSE_TURBO);
    await keeper.discover();
    solPrice(B1 + 1, { price: 7_300_000_000n });
    await step(B1 + 2);
    expect(chain.sentOf('settle_round')).toHaveLength(1);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(chain.round(prev())!.status).not.toBe(TURBO_ACTIVE);
  });
});

describe('settle', () => {
  const CLOSE = B0 + 300;
  let round: PublicKey;
  beforeEach(async () => {
    await noOpens();
    round = await chain.putRound({
      symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, poolUp: 2_000_000n, poolDown: 1_000_000n,
      betsUp: 2, betsDown: 1, baselinePrice: 7_220_847_169n,
    });
  });

  test('settles on the first Full update ≥ close_ts and ignores Partial and earlier updates', async () => {
    solPrice(CLOSE - 3); // published before close_ts
    clock.set(CLOSE - 1);
    await keeper.discover();
    await step(CLOSE - 1);
    expect(keeper.health().subscriptions).toBe(0);

    await step(CLOSE + 1);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().subscriptions).toBe(1); // watching the round's price account

    clock.set(CLOSE + 3);
    solPrice(CLOSE + 2, { partial: 5, price: 7_300_000_000n });
    chain.emit(SOL_PA);
    await keeper.idle();
    expect(chain.sent).toHaveLength(0);
    expect(log.entries.some((e) => e.msg === 'settle waiting' && e.fields.why === 'Partial update')).toBe(true);

    clock.set(CLOSE + 5);
    solPrice(CLOSE + 4, { price: 7_300_000_000n }); // Full, higher: UP wins
    chain.emit(SOL_PA);
    await keeper.idle();
    const settles = chain.sentOf('settle_round');
    expect(settles).toHaveLength(1);
    expect(settles[0]!.at).toBe(CLOSE + 5);
    expect(settles[0]!.ix.keys.map((k) => k.pubkey.toBase58())).toEqual([round.toBase58(), SOL_PRICE_ACCOUNT]);
    const r = chain.round(round)!;
    expect(r).toMatchObject({ status: TURBO_RESOLVED, winner: TURBO_UP, closePublishTime: CLOSE + 4, closePrice: 7_300_000_000n });
    expect(keeper.counts.settled).toBe(1);

    // A later update changes nothing, and the subscription is dropped once the round is no longer active.
    solPrice(CLOSE + 36, { price: 7_000_000_000n });
    chain.emit(SOL_PA);
    await step(CLOSE + 37);
    expect(chain.sentOf('settle_round')).toHaveLength(1);
    expect(keeper.health().subscriptions).toBe(0);
  });

  test('settles from the 2 s poll when no notification arrives', async () => {
    solPrice(CLOSE - 3);
    clock.set(CLOSE);
    await keeper.discover();
    await step(CLOSE);
    solPrice(CLOSE + 1, { price: 7_100_000_000n });
    await step(CLOSE + 2);
    expect(chain.sentOf('settle_round')).toHaveLength(1);
    expect(chain.round(round)).toMatchObject({ status: TURBO_RESOLVED, winner: 2 });
  });

  test('retries a failed settle with fresh sends inside the window only', async () => {
    solPrice(CLOSE + 1);
    clock.set(CLOSE + 2);
    await keeper.discover();
    for (let i = 0; i < 100; i++) chain.failNext.push({ stage: 'send', error: 'Blockhash not found' });
    for (let t = CLOSE + 2; t <= CLOSE + 60; t += 2) await step(t);
    const n = chain.sentOf('settle_round').length;
    expect(n).toBeGreaterThan(10);
    expect(chain.sentOf('settle_round').every((s) => s.at <= CLOSE + 60)).toBe(true);
    chain.failNext.length = 0;
    await step(CLOSE + 61); // the window is over: no settle, a cancel instead
    expect(chain.sentOf('settle_round')).toHaveLength(n);
    expect(chain.sentOf('cancel_round')).toHaveLength(1);
  });

  test('an update published after the window never settles; the round is cancelled', async () => {
    solPrice(CLOSE - 10);
    clock.set(CLOSE);
    await keeper.discover();
    for (let t = CLOSE; t <= CLOSE + 60; t += 2) await step(t);
    expect(chain.sent).toHaveLength(0);
    solPrice(CLOSE + 61);
    await step(CLOSE + 61);
    expect(chain.sentOf('settle_round')).toHaveLength(0);
    expect(chain.sentOf('cancel_round')).toHaveLength(1);
    expect(chain.round(round)!.status).toBe(TURBO_CANCELLED);
  });
});

describe('cancel', () => {
  test('cancels a round still active after close_ts + close_window, not before', async () => {
    const round = await chain.putRound({ symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, poolUp: 5_000n });
    solPrice(B0 + 250);
    clock.set(B0 + 300 + 60);
    await keeper.discover();
    await step(B0 + 360);
    expect(chain.sentOf('cancel_round')).toHaveLength(0);
    await step(B0 + 361);
    const cancels = chain.sentOf('cancel_round');
    expect(cancels).toHaveLength(1);
    expect(cancels[0]!.ix.keys.map((k) => k.pubkey.toBase58())).toEqual([
      chain.payer.toBase58(), venue.config.toBase58(), round.toBase58(),
    ]);
    expect(chain.round(round)).toMatchObject({ status: TURBO_CANCELLED });
    expect(keeper.counts.cancelled).toBe(1);
    await step(B0 + 365);
    expect(chain.sentOf('cancel_round')).toHaveLength(1);
  });

  test('backs off and gives up after a bounded number of failed cancels', async () => {
    const round = await chain.putRound({ symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, poolUp: 5_000n });
    clock.set(B0 + 400);
    await keeper.discover();
    for (let i = 0; i < 1_000; i++) chain.failNext.push({ stage: 'simulate', error: 'TurboWindowOpen' });
    for (let t = B0 + 400; t < B0 + 400 + 2 * 86_400; t += 30) await step(t);
    expect(chain.sentOf('cancel_round')).toHaveLength(CANCEL_CLOSE_MAX_ATTEMPTS);
    const h = keeper.health();
    expect(h.rounds.stuck).toEqual([{ round: round.toBase58(), symbol: 'SOL', action: 'cancel' }]);
    expect(h.ok).toBe(false);
  });
});

describe('close', () => {
  test('closes only when nothing is owed', async () => {
    const owed = await chain.putRound({
      symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, status: TURBO_RESOLVED, winner: TURBO_UP,
      poolUp: 1_000n, poolDown: 500n, payoutPool: 1_500n, winningStake: 1_000n, claimedUp: 400n, settledAt: B0 + 310,
    });
    clock.set(B0 + 400);
    solPrice(B0 + 390);
    await keeper.discover();
    await step(B0 + 400);
    await step(B0 + 500);
    expect(chain.sentOf('close_round')).toHaveLength(0);
    expect(keeper.health().rounds.awaitingClaims).toBe(1);

    // The remaining winners claim (losers never do: their side owes nothing).
    await chain.writeRound({ ...chain.round(owed)!, claimedUp: 1_000n });
    await keeper.discover();
    await step(B0 + 560);
    const closes = chain.sentOf('close_round');
    expect(closes).toHaveLength(1);
    expect(closes[0]!.ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [owed.toBase58(), false, true],
      [chain.payer.toBase58(), false, true],
      [venue.config.toBase58(), false, false],
      [chain.vault.toBase58(), false, true],
      ['CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85', false, true],
      ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', false, false],
    ]);
    expect(chain.round(owed)).toBeNull();
    expect(keeper.counts.closed).toBe(1);
    expect(keeper.health().rounds.tracked).toBe(0);
  });

  test('a cancelled round with unclaimed refunds closes only 30 days after settled_at', async () => {
    const r = await chain.putRound({
      symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, status: TURBO_CANCELLED,
      poolUp: 1_000n, poolDown: 500n, payoutPool: 1_500n, claimedUp: 1_000n, settledAt: B0 + 361,
    });
    clock.set(B0 + 400);
    solPrice(B0 + 395);
    await keeper.discover();
    await step(B0 + CLAIM_TIMEOUT);
    expect(chain.sentOf('close_round')).toHaveLength(0);
    await step(B0 + 361 + CLAIM_TIMEOUT);
    expect(chain.sentOf('close_round')).toHaveLength(1);
    expect(chain.round(r)).toBeNull();
  });

  test('the whole life of a round with no bets: open, settle (cancelled: no winners), close', async () => {
    solPrice(B0);
    await keeper.discover();
    await step(B0);
    const round = venue.roundAddress('SOL', B0);
    expect(chain.round(round)!.status).toBe(TURBO_ACTIVE);
    solPrice(B0 + 300 + 2, { price: 7_000_000_000n });
    await step(B0 + 300 + 3);
    expect(chain.sentOf('settle_round')).toHaveLength(1);
    expect(chain.round(round)!.status).toBe(TURBO_CANCELLED);
    await step(B0 + 300 + 5);
    expect(chain.sentOf('close_round')).toHaveLength(1);
    expect(chain.round(round)).toBeNull();
    // The next round opened on the same boundary as the close of this one, in the settle's transaction.
    expect(chain.sentOf('open_round').map((s) => String(s.args.open_ts))).toEqual([String(B0), String(B0 + 300)]);
    expect(chain.sentOf('settle_round')[0]!.result).toBe(chain.sentOf('open_round')[1]!.result);
    expect(keeper.counts).toMatchObject({ opened: 2, settled: 1, closed: 1, cancelled: 0, failed: 0 });
  });
});

describe('idempotency: another keeper acted first', () => {
  const other = Keypair.generate().publicKey;
  const asOther = (ix: TransactionInstruction) => chain.apply(venue.coder.instruction.decode(Buffer.from(ix.data))!.name,
    venue.coder.instruction.decode(Buffer.from(ix.data))!.data as Record<string, unknown>, ix, other);

  test('open: the round already exists, so nothing is sent', async () => {
    solPrice(B0);
    await keeper.discover();
    clock.set(B0);
    await asOther(venue.openRound({ opener: other, symbol: 'SOL', openTs: B0, priceAccount: SOL_PA }));
    await step(B0);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.counts.opened).toBe(0);
    expect(keeper.health().feeds[0]!.lastOpenedRound).toMatchObject({ openTs: B0, by: 'other' });
    await step(B0 + 6);
    expect(chain.sent).toHaveLength(0);
  });

  test('open: a race lost between the check and the send is read back from the chain, not retried', async () => {
    solPrice(B0);
    await keeper.discover();
    chain.beforeSend = async (_req, name) => {
      if (name === 'open_round') await asOther(venue.openRound({ opener: other, symbol: 'SOL', openTs: B0, priceAccount: SOL_PA }));
      chain.beforeSend = null;
    };
    await step(B0);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(chain.sent[0]!.result).toMatchObject({ ok: false, code: 'TurboRoundExists' });
    await step(B0 + 6);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(keeper.health().feeds[0]!.boundary?.state).toBe('opened');
    expect(keeper.health().feeds[0]!.lastOpenedRound?.by).toBe('other');
  });

  test('settle, cancel and close: the account state decides', async () => {
    const CLOSE = B0 + 300;
    await noOpens();
    const a = await chain.putRound({ symbol: 'SOL', openTs: B0, priceAccount: SOL_PA, feedId: SOL_FEED_ID, poolUp: 10n });
    const b = await chain.putRound({ symbol: 'SOL', openTs: B0 - 300, priceAccount: SOL_PA, feedId: SOL_FEED_ID, poolDown: 10n });
    clock.set(CLOSE);
    solPrice(CLOSE - 5);
    await keeper.discover();
    // Another keeper settles `a` and cancels `b` (its window ended at CLOSE − 300 + 60) before this one acts.
    solPrice(CLOSE + 1, { price: 7_400_000_000n });
    clock.set(CLOSE + 2);
    await asOther(venue.settleRound({ round: a, priceAccount: SOL_PA }));
    await asOther(venue.cancelRound({ signer: other, round: b }));
    await step(CLOSE + 2);
    expect(chain.sentOf('settle_round')).toHaveLength(0);
    expect(chain.sentOf('cancel_round')).toHaveLength(0);
    expect(keeper.counts).toMatchObject({ settled: 0, cancelled: 0 });

    // `a` (UP won) owes its winners 10 and `b` (cancelled) its refunds 10. Once `a`'s winners have claimed, another
    // keeper closes it first: this one reads the account back and sends nothing.
    await chain.writeRound({ ...chain.round(a)!, claimedUp: 10n });
    await keeper.discover();
    await asOther(venue.closeRound({ round: a, opener: chain.payer, vault: chain.vault }));
    await step(CLOSE + 10);
    expect(chain.sentOf('close_round')).toHaveLength(0);
    expect(keeper.health().rounds.tracked).toBe(1);
  });
});

describe('dry run', () => {
  test('sends nothing and logs each action once', async () => {
    chain.dryRun = true;
    makeKeeper({ dryRun: true });
    solPrice(B0);
    await keeper.discover();
    for (let t = B0; t <= B0 + 20; t += 2) await step(t);
    expect(chain.sentOf('open_round')).toHaveLength(1);
    expect(chain.round(venue.roundAddress('SOL', B0))).toBeNull();
    expect(keeper.health().feeds[0]!.boundary?.state).toBe('dry-run');
    expect(keeper.health().dryRun).toBe(true);
    expect(keeper.counts.opened).toBe(0);
  });
});

describe('health', () => {
  test('reports balance below 0.2 SOL, counts and per-feed state', async () => {
    chain.balance = 150_000_000;
    solPrice(B0);
    await keeper.discover();
    await step(B0 + 3);
    const h = keeper.health();
    expect(h.balance).toMatchObject({ lamports: 150_000_000, sol: 0.15, low: true });
    expect(h.balance!.warning).toMatch(/below 0.2 SOL/);
    expect(h.warnings).toContain('keeper balance below 0.2 SOL');
    expect(h.counts).toEqual({ opened: 1, settled: 0, cancelled: 0, closed: 0, failed: 0, skipped: 0 });
    expect(h.keeper).toBe(chain.payer.toBase58());
    expect(h.feeds[0]).toMatchObject({ symbol: 'SOL', status: 'ok', lastUpdateAge: 3, verification: 'full', price: '72.20847169' });
    expect(h.lastDiscovery?.ok).toBe(true);
  });

  test('a failing discovery keeps the last view and is reported', async () => {
    solPrice(B0);
    await keeper.discover();
    chain.getProgramAccounts = async () => {
      throw new Error('429 Too Many Requests');
    };
    await keeper.discover();
    const h = keeper.health();
    expect(h.lastDiscovery).toMatchObject({ ok: false, error: '429 Too Many Requests' });
    expect(h.feeds).toHaveLength(1);
    await step(B0);
    expect(chain.sentOf('open_round')).toHaveLength(1);
  });
});

describe('chainlink', () => {
  const CLOSE = B0 + 300;
  const ETH_PA = new PublicKey(CL_ETH);
  const ETH_FEED = clFeedId(CL_ETH);
  const ETH_ANSWER = 138_352_183_196n; // the devnet capture's answer (1383.52183196, 8 decimals)
  const ethPrice = (timestamp: number, answer = ETH_ANSWER) => chain.setChainlinkPrice(CL_ETH, { timestamp, answer, description: 'ETH / USD' });
  const asOther = (ix: TransactionInstruction) => {
    const d = venue.coder.instruction.decode(Buffer.from(ix.data))!;
    return chain.apply(d.name, d.data as Record<string, unknown>, ix, Keypair.generate().publicKey);
  };
  beforeEach(async () => {
    await chain.putFeed({ symbol: 'ETH', priceAccount: CL_ETH, feedId: ETH_FEED, duration: 300, closeWindow: 30 });
  });

  test('a Chainlink feed opens beside a Pyth one and settles on the first transmission at or after close_ts', async () => {
    solPrice(B0);
    ethPrice(B0);
    await keeper.discover();
    await step(B0 + 2);
    expect(chain.sentOf('open_round').map((s) => s.args.symbol).sort()).toEqual(['ETH', 'SOL']);
    const addr = venue.roundAddress('ETH', B0);
    const r0 = chain.round(addr)!;
    expect(r0).toMatchObject({
      status: TURBO_ACTIVE, feedId: ETH_FEED, closeWindow: 30, closeTs: CLOSE, baselinePrice: ETH_ANSWER, baselineConf: 0n,
      baselineExpo: -8, baselinePublishTime: B0,
    });
    expect(r0.priceAccount.toBase58()).toBe(CL_ETH);
    const h = keeper.health();
    expect(h.ok).toBe(true);
    expect(h.feeds.map((f) => [f.symbol, f.oracle]).sort()).toEqual([['ETH', 'chainlink'], ['SOL', 'pyth']]);
    expect(h.feeds.find((f) => f.symbol === 'ETH')).toMatchObject({
      status: 'ok', priceAccount: CL_ETH, closeWindow: 30, verification: 'full', price: '1383.52183196', lastUpdateAge: 2, error: null,
    });

    // Bets on both sides; transmissions keep landing every ~3 s.
    await chain.writeRound({ ...r0, poolUp: 2_000_000n, poolDown: 1_000_000n, betsUp: 2, betsDown: 1 });
    await keeper.discover();
    ethPrice(CLOSE - 1, ETH_ANSWER + 1_000n); // before close_ts: not the close price
    await step(CLOSE);
    expect(chain.sentOf('settle_round')).toHaveLength(0);
    expect(keeper.health().subscriptions).toBe(2); // the SOL (Pyth) and ETH (Chainlink) price accounts

    clock.set(CLOSE + 2);
    ethPrice(CLOSE + 2, ETH_ANSWER + 5_000_000n); // UP
    chain.emit(ETH_PA);
    await keeper.idle();
    const settles = chain.sentOf('settle_round');
    expect(settles).toHaveLength(1);
    expect(settles[0]!.ix.keys.map((k) => k.pubkey.toBase58())).toEqual([addr.toBase58(), CL_ETH]);
    expect(chain.round(addr)).toMatchObject({
      status: TURBO_RESOLVED, winner: TURBO_UP, closePrice: ETH_ANSWER + 5_000_000n, closePublishTime: CLOSE + 2,
    });
    expect(keeper.counts.settled).toBe(1);
  });

  test('settles from the 2 s poll, and the next boundary opens on the same transmissions', async () => {
    await noOpens();
    const round = await chain.putRound({
      symbol: 'ETH', openTs: B0, priceAccount: ETH_PA, feedId: ETH_FEED, closeWindow: 30, baselinePrice: ETH_ANSWER, baselineConf: 0n,
      poolDown: 10n, betsDown: 1,
    });
    ethPrice(CLOSE - 2);
    clock.set(CLOSE);
    await keeper.discover();
    await step(CLOSE);
    ethPrice(CLOSE + 1, ETH_ANSWER - 7n);
    await step(CLOSE + 2);
    expect(chain.sentOf('settle_round')).toHaveLength(1);
    expect(chain.round(round)).toMatchObject({ status: TURBO_RESOLVED, winner: 2, closePrice: ETH_ANSWER - 7n });
    expect(chain.sentOf('open_round').map((s) => [s.args.symbol, String(s.args.open_ts)])).toEqual([['ETH', String(CLOSE)]]);
  });

  test('the first transmission after close past the 30 s window never settles; the round is cancelled', async () => {
    await noOpens();
    await chain.putFeed({ symbol: 'ETH', priceAccount: CL_ETH, feedId: ETH_FEED, closeWindow: 30, enabled: false });
    const round = await chain.putRound({
      symbol: 'ETH', openTs: B0, priceAccount: ETH_PA, feedId: ETH_FEED, closeWindow: 30, baselinePrice: ETH_ANSWER, baselineConf: 0n,
      poolUp: 10n, poolDown: 10n, betsUp: 1, betsDown: 1,
    });
    ethPrice(CLOSE - 2);
    clock.set(CLOSE);
    await keeper.discover();
    for (let t = CLOSE; t <= CLOSE + 30; t += 2) await step(t); // the feed stalls through the whole window
    expect(chain.sent).toHaveLength(0);

    // A transmission stamped CLOSE + 31 (the keeper's clock a second behind the chain's) is past the window.
    clock.set(CLOSE + 30);
    ethPrice(CLOSE + 31, ETH_ANSWER + 1n);
    chain.emit(ETH_PA);
    await keeper.idle();
    expect(chain.sent).toHaveLength(0);
    expect(log.entries.some((e) => e.msg === 'settle waiting' && e.fields.why === 'first update after close_ts is past the window')).toBe(true);
    await expect(asOther(venue.settleRound({ round, priceAccount: ETH_PA }))).rejects.toThrow('TurboPriceTooLate');

    await step(CLOSE + 31);
    expect(chain.sentOf('settle_round')).toHaveLength(0);
    expect(chain.sentOf('cancel_round')).toHaveLength(1);
    expect(chain.round(round)!.status).toBe(TURBO_CANCELLED);
  });

  test('a Chainlink account configured under another feed id, or with no round yet, is never opened on', async () => {
    await noOpens();
    // ETH's feed points at the SOL Transmissions account: the feed id (ETH's bytes) is not that account's, so by the
    // rule it is not a Chainlink feed (and a 30 s window would not even decode); the program refuses it as well.
    await chain.putFeed({ symbol: 'ETH', priceAccount: CL_SOL, feedId: ETH_FEED, closeWindow: 60 });
    chain.setChainlinkPrice(CL_SOL, { timestamp: B0 - 2 });
    await keeper.discover();
    await step(B0);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]).toMatchObject({ oracle: 'pyth', error: `price account carries feed ${clFeedId(CL_SOL)}, not ${ETH_FEED}` });

    await chain.putFeed({ symbol: 'ETH', priceAccount: CL_ETH, feedId: ETH_FEED, closeWindow: 30 });
    chain.setChainlinkPrice(CL_ETH, { timestamp: B0 + 1, latestRoundId: 0 });
    await keeper.discover();
    await step(B0 + 3);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.error).toMatch(/^Chainlink NoRound/);

    // Transmissions bytes under a third owner are neither oracle.
    chain.setChainlinkPrice(CL_ETH, { timestamp: B0 + 4 }, Keypair.generate().publicKey.toBase58());
    await step(B0 + 6);
    expect(chain.sent).toHaveLength(0);
    expect(keeper.health().feeds[0]!.error).toMatch(new RegExp(`nor the Chainlink store \\(${STORE}\\)`));

    chain.setChainlinkPrice(CL_ETH, { timestamp: B0 + 7 });
    await step(B0 + 8);
    expect(chain.sentOf('open_round').map((s) => s.args.symbol)).toEqual(['ETH']);
    expect(keeper.health().feeds[0]).toMatchObject({ oracle: 'chainlink', status: 'ok', error: null });
  });
});
