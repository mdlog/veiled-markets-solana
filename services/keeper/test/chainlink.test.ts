// The Transmissions decoder against the real devnet captures in solana/crates/veiled-chainlink/fixtures/ and
// synthetic vectors for every branch of the layout.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, test } from 'vitest';
import {
  CHAINLINK_STORE, ChainlinkDecodeError, TRANSMISSIONS_DISCRIMINATOR, accountFeedId, chainlinkPriceUpdate, decodeTransmissions,
  isChainlinkFeed,
} from '../src/chainlink.js';
import { formatPrice, isFull, priceRailsOk } from '../src/pyth.js';
import { CL_BTC, CL_ETH, CL_LINK, CL_SOL, STORE, clFeedId, encodeTransmissions } from './helpers/chainlink.js';
import { SOL_FEED_ID, SOL_PRICE_ACCOUNT } from './helpers/pyth.js';

const FIXTURES = fileURLToPath(new URL('../../../solana/crates/veiled-chainlink/fixtures/', import.meta.url));
interface Meta {
  address: string; owner: string; data_len: number; read_at: number; version: number; description: string; decimals: number;
  latest_round_id: number; live_length: number; live_cursor: number; latest: { slot: number; timestamp: number; answer: string };
}
const fixture = (stem: string) => ({
  data: Buffer.from(readFileSync(`${FIXTURES}${stem}.base64`, 'utf8').trim(), 'base64'),
  meta: JSON.parse(readFileSync(`${FIXTURES}${stem}.json`, 'utf8')) as Meta,
});

describe('devnet fixtures', () => {
  test('every capture decodes to its metadata and reads as a Full turbo price', () => {
    const stems = readdirSync(FIXTURES).filter((f) => f.endsWith('.base64')).map((f) => f.slice(0, -'.base64'.length)).sort();
    expect(stems).toEqual(['btc-usd', 'eth-usd', 'link-usd', 'sol-usd']);
    const addresses: Record<string, string> = { 'sol-usd': CL_SOL, 'btc-usd': CL_BTC, 'eth-usd': CL_ETH, 'link-usd': CL_LINK };
    for (const stem of stems) {
      const { data, meta } = fixture(stem);
      expect(meta.owner).toBe(CHAINLINK_STORE);
      expect(meta.address).toBe(addresses[stem]);
      expect(data.length).toBe(meta.data_len);
      const t = decodeTransmissions(data);
      expect(t).toMatchObject({
        version: meta.version, description: meta.description, decimals: meta.decimals, latestRoundId: meta.latest_round_id,
        liveLength: meta.live_length, liveCursor: meta.live_cursor,
      });
      expect(t.latest).toEqual({ slot: BigInt(meta.latest.slot), timestamp: meta.latest.timestamp, answer: BigInt(meta.latest.answer) });
      expect(t.description).toBe(`${stem.split('-')[0]!.toUpperCase()} / USD`);

      const u = chainlinkPriceUpdate(meta.address, data);
      expect(u).toMatchObject({
        verification: { level: 'full' }, feedId: clFeedId(meta.address), price: BigInt(meta.latest.answer), conf: 0n, exponent: -8,
        publishTime: meta.latest.timestamp,
      });
      expect(isFull(u)).toBe(true);
      expect(priceRailsOk(u)).toBe(true);
      expect(meta.read_at - u.publishTime).toBeLessThan(10); // ~3 s cadence
    }
  });

  test('SOL/USD: exact price', () => {
    const u = chainlinkPriceUpdate(new PublicKey(CL_SOL), fixture('sol-usd').data);
    expect([u.price, u.publishTime, u.postedSlot]).toEqual([5_831_903_208n, 1_796_541_035, 530_023_696n]);
    expect(formatPrice(u.price, u.exponent)).toBe('58.31903208');
  });
});

describe('feed ids', () => {
  test('a Chainlink feed_id is the price account bytes; a Pyth one is not', () => {
    expect(accountFeedId(CL_SOL)).toBe(clFeedId(CL_SOL));
    expect(accountFeedId(CL_SOL)).toHaveLength(64);
    expect(isChainlinkFeed(clFeedId(CL_SOL), CL_SOL)).toBe(true);
    expect(isChainlinkFeed(clFeedId(CL_SOL).toUpperCase(), new PublicKey(CL_SOL))).toBe(true);
    expect(isChainlinkFeed(clFeedId(CL_SOL), CL_BTC)).toBe(false);
    expect(isChainlinkFeed(SOL_FEED_ID, SOL_PRICE_ACCOUNT)).toBe(false);
  });
  test('the store program id', () => {
    expect(CHAINLINK_STORE).toBe(STORE);
  });
});

describe('layout', () => {
  test('the discriminator is sha256("account:Transmissions")[..8]', () => {
    const want = createHash('sha256').update('account:Transmissions').digest().subarray(0, 8);
    expect(Buffer.from(TRANSMISSIONS_DISCRIMINATOR)).toEqual(want);
  });

  test('the latest transmission is at (live_cursor + live_length − 1) % live_length', () => {
    const data = encodeTransmissions({
      timestamp: 1_800_000_100, answer: 777n, liveLength: 4, liveCursor: 2,
      others: [{ index: 0, timestamp: 1_800_000_050, answer: 1n }, { index: 2, timestamp: 1_799_999_000, answer: 2n }],
    });
    expect(data.length).toBe(200 + 4 * 48);
    const t = decodeTransmissions(data);
    expect(t.latest).toMatchObject({ timestamp: 1_800_000_100, answer: 777n });
    const wrap = decodeTransmissions(encodeTransmissions({ timestamp: 9, answer: 5n, liveLength: 3, liveCursor: 0 }));
    expect(wrap.latest).toMatchObject({ timestamp: 9, answer: 5n }); // slot 2
  });

  test('decimals give the exponent; the description is trimmed', () => {
    const u = chainlinkPriceUpdate(CL_ETH, encodeTransmissions({ timestamp: 5, answer: 1_383_521n, decimals: 3, description: 'ETH / USD' }));
    expect([u.exponent, u.price]).toEqual([-3, 1_383_521n]);
    expect(decodeTransmissions(encodeTransmissions({ timestamp: 5, description: 'LINK / USD' })).description).toBe('LINK / USD');
  });

  test('no round yet: decodes with latest null, and is no price', () => {
    const data = encodeTransmissions({ timestamp: 5, latestRoundId: 0 });
    expect(decodeTransmissions(data).latest).toBeNull();
    expect(() => chainlinkPriceUpdate(CL_SOL, data)).toThrow(/NoRound/);
  });

  test('i128 answers: negatives decode (the rails refuse them), beyond i64 is refused', () => {
    const neg = chainlinkPriceUpdate(CL_SOL, encodeTransmissions({ timestamp: 5, answer: -12_345n }));
    expect(neg.price).toBe(-12_345n);
    expect(priceRailsOk(neg)).toBe(false);
    expect(priceRailsOk(chainlinkPriceUpdate(CL_SOL, encodeTransmissions({ timestamp: 5, answer: 0n })))).toBe(false);
    const max = chainlinkPriceUpdate(CL_SOL, encodeTransmissions({ timestamp: 5, answer: (1n << 63n) - 1n }));
    expect(max.price).toBe((1n << 63n) - 1n);
    expect(() => chainlinkPriceUpdate(CL_SOL, encodeTransmissions({ timestamp: 5, answer: 1n << 63n }))).toThrow(/AnswerOverflow/);
    expect(() => chainlinkPriceUpdate(CL_SOL, encodeTransmissions({ timestamp: 5, answer: -(1n << 63n) - 1n }))).toThrow(ChainlinkDecodeError);
    expect(decodeTransmissions(encodeTransmissions({ timestamp: 5, answer: 1n << 100n })).latest!.answer).toBe(1n << 100n);
  });

  test('refusals: truncated, discriminator, version, ring', () => {
    const good = encodeTransmissions({ timestamp: 5 });
    expect(() => decodeTransmissions(good.subarray(0, 199))).toThrow(/Truncated/);
    expect(() => decodeTransmissions(good.subarray(0, 247))).toThrow(/Truncated/);
    const bad = Uint8Array.from(good);
    bad[0] ^= 1;
    expect(() => decodeTransmissions(bad)).toThrow(/BadDiscriminator/);
    expect(() => decodeTransmissions(encodeTransmissions({ timestamp: 5, version: 1 }))).toThrow(/BadVersion/);
    expect(() => decodeTransmissions(encodeTransmissions({ timestamp: 5, liveLength: 0 }))).toThrow(/BadRing/);
    expect(() => decodeTransmissions(encodeTransmissions({ timestamp: 5, liveLength: 2, liveCursor: 2 }))).toThrow(/BadRing/);
    try {
      decodeTransmissions(bad);
    } catch (e) {
      expect(e).toBeInstanceOf(ChainlinkDecodeError);
      expect((e as ChainlinkDecodeError).code).toBe('BadDiscriminator');
    }
  });

  test('a longer ring declared than the data holds is truncated', () => {
    const data = encodeTransmissions({ timestamp: 5, liveLength: 1 });
    new DataView(data.buffer).setUint32(148, 2, true);
    expect(() => decodeTransmissions(data)).toThrow(/the live ring needs 296/);
  });
});
