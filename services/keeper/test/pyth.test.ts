// The PriceUpdateV2 decoder against the real devnet captures in solana/crates/veiled-pyth/fixtures/ (the same
// bytes `cargo test -p veiled-pyth` replays) and synthetic vectors for every branch of the layout.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  FULL_LEN, PRICE_UPDATE_DISCRIMINATOR, PYTH_RECEIVER, PythDecodeError, decodePriceUpdate, formatPrice, isFull, moveRailOk,
  priceRailsOk,
} from '../src/pyth.js';
import { BTC_FEED_ID, ETH_FEED_ID, SOL_FEED_ID, encodePriceUpdate } from './helpers/pyth.js';
import { createHash } from 'node:crypto';

const FIXTURES = fileURLToPath(new URL('../../../solana/crates/veiled-pyth/fixtures/', import.meta.url));
const fixture = (stem: string) => ({
  data: Buffer.from(readFileSync(`${FIXTURES}${stem}.base64`, 'utf8').trim(), 'base64'),
  meta: JSON.parse(readFileSync(`${FIXTURES}${stem}.json`, 'utf8')) as { address: string; owner: string; data_length: number; slot: number },
});

describe('devnet fixtures', () => {
  test('every captured account parses as Full, with its feed id, a positive price and a plausible time', () => {
    const stems = readdirSync(FIXTURES).filter((f) => f.endsWith('.base64')).map((f) => f.slice(0, -'.base64'.length)).sort();
    expect(stems).toEqual(['btc-usd', 'eth-usd', 'sol-usd']);
    const feeds: Record<string, string> = { 'sol-usd': SOL_FEED_ID, 'btc-usd': BTC_FEED_ID, 'eth-usd': ETH_FEED_ID };
    for (const stem of stems) {
      const { data, meta } = fixture(stem);
      expect(meta.owner).toBe(PYTH_RECEIVER);
      expect(data.length).toBe(meta.data_length);
      const u = decodePriceUpdate(data);
      expect(isFull(u)).toBe(true);
      expect(u.feedId).toBe(feeds[stem]);
      expect(u.price > 0n).toBe(true);
      expect(u.exponent).toBe(-8);
      expect(u.publishTime).toBeGreaterThan(1_700_000_000);
      expect(u.prevPublishTime).toBeLessThanOrEqual(u.publishTime);
      expect(u.postedSlot > 0n).toBe(true);
      expect(u.postedSlot <= BigInt(meta.slot)).toBe(true);
      expect(priceRailsOk(u)).toBe(true);
    }
  });

  test('SOL/USD: exact fields', () => {
    const u = decodePriceUpdate(fixture('sol-usd').data);
    expect(u).toMatchObject({
      verification: { level: 'full' },
      feedId: SOL_FEED_ID,
      price: 7_220_847_169n,
      conf: 4_538_331n,
      exponent: -8,
      publishTime: 1_796_211_180,
      prevPublishTime: 1_796_211_179,
      emaPrice: 7_235_332_620n,
      emaConf: 4_092_078n,
      postedSlot: 528_650_744n,
    });
    expect(formatPrice(u.price, u.exponent)).toBe('72.20847169');
    expect(formatPrice(u.conf, u.exponent)).toBe('0.04538331');
  });

  test('BTC/USD and ETH/USD: exact prices; ETH is ~15 days older than BTC (stale on devnet)', () => {
    const btc = decodePriceUpdate(fixture('btc-usd').data);
    const eth = decodePriceUpdate(fixture('eth-usd').data);
    expect([btc.price, btc.conf, btc.publishTime, btc.postedSlot]).toEqual([5_993_328_679_481n, 5_081_320_519n, 1_796_212_122, 528_654_817n]);
    expect([eth.price, eth.conf, eth.publishTime, eth.postedSlot]).toEqual([182_035_616_262n, 148_883_738n, 1_794_920_155, 523_275_726n]);
    expect(formatPrice(btc.price, btc.exponent)).toBe('59933.28679481');
    expect(btc.publishTime - eth.publishTime).toBeGreaterThan(14 * 86_400);
  });
});

describe('layout', () => {
  test('the discriminator is sha256("account:PriceUpdateV2")[..8]', () => {
    const want = createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0, 8);
    expect(Buffer.from(PRICE_UPDATE_DISCRIMINATOR)).toEqual(want);
  });

  test('Partial shifts the message by one byte and carries num_signatures', () => {
    const u = decodePriceUpdate(encodePriceUpdate({ publishTime: 1_765_000_000, partial: 5, price: 210_450_321n, conf: 1_000n, exponent: -6 }));
    expect(u.verification).toEqual({ level: 'partial', numSignatures: 5 });
    expect(isFull(u)).toBe(false);
    expect([u.feedId, u.price, u.conf, u.exponent, u.publishTime]).toEqual([SOL_FEED_ID, 210_450_321n, 1_000n, -6, 1_765_000_000]);
  });

  test('Full accepts 133 or 134 bytes; Partial needs 134', () => {
    const full = encodePriceUpdate({ publishTime: 1_765_000_000 });
    expect(decodePriceUpdate(full.subarray(0, FULL_LEN)).publishTime).toBe(1_765_000_000);
    expect(() => decodePriceUpdate(full.subarray(0, FULL_LEN - 1))).toThrow(PythDecodeError);
    const partial = encodePriceUpdate({ publishTime: 1, partial: 3 });
    expect(() => decodePriceUpdate(partial.subarray(0, FULL_LEN))).toThrow(/Truncated/);
  });

  test('a bad discriminator or verification tag is refused', () => {
    const bad = encodePriceUpdate({ publishTime: 1 });
    bad[0] ^= 1;
    expect(() => decodePriceUpdate(bad)).toThrow(/BadDiscriminator/);
    const tag = encodePriceUpdate({ publishTime: 1 });
    tag[40] = 2;
    expect(() => decodePriceUpdate(tag)).toThrow(/UnknownVerificationLevel/);
  });

  test('negative prices, i64 extremes and an unsafe publish_time', () => {
    const neg = decodePriceUpdate(encodePriceUpdate({ publishTime: 5, price: -12_345n, exponent: -2 }));
    expect(neg.price).toBe(-12_345n);
    expect(formatPrice(neg.price, neg.exponent)).toBe('-123.45');
    expect(priceRailsOk(neg)).toBe(false);
    const big = encodePriceUpdate({ publishTime: 5 });
    new DataView(big.buffer).setBigInt64(41 + 52, 1n << 62n, true);
    expect(() => decodePriceUpdate(big)).toThrow(/BadPublishTime/);
  });
});

describe('rails (turbo/pyth.rs)', () => {
  test('conf ≤ price / 200 and price > 0', () => {
    expect(priceRailsOk({ price: 20_000n, conf: 100n })).toBe(true);
    expect(priceRailsOk({ price: 20_000n, conf: 101n })).toBe(false);
    expect(priceRailsOk({ price: 0n, conf: 0n })).toBe(false);
  });
  test('|close − baseline| ≤ baseline / 2', () => {
    expect(moveRailOk(1_000n, 1_500n)).toBe(true);
    expect(moveRailOk(1_000n, 1_501n)).toBe(false);
    expect(moveRailOk(1_000n, 500n)).toBe(true);
    expect(moveRailOk(1_000n, 499n)).toBe(false);
    expect(moveRailOk(0n, 0n)).toBe(false);
  });
  test('formatPrice', () => {
    expect(formatPrice(5n, -8)).toBe('0.00000005');
    expect(formatPrice(12n, 2)).toBe('1200');
    expect(formatPrice(100n, 0)).toBe('100');
  });
});
