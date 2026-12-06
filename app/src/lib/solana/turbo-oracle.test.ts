// Which oracle a turbo feed or round uses (the API's `oracle`, else derived from its feed id), the pages' symbol order,
// and the Chainlink feed account decoder against real devnet bytes.
import { describe, expect, it } from 'vitest';
import { fromBase64 } from './hex';
import {
  CHAINLINK_DEVNET_FEEDS,
  chainlinkNumber,
  decodeChainlinkFeed,
  isChainlinkFeed,
  listSymbols,
  oraclesName,
  orderTurboSymbols,
  turboOracle,
} from './turbo-oracle';

/** The Chainlink feed ids: each feed account's own 32 bytes, in hex (computed once from the base58 addresses). */
const CHAINLINK_IDS: Record<string, string> = {
  SOL: '78f57ae1195e8c497a8be054ad52adf4c8976f8436732309e22af7067724ad96',
  BTC: '502b9d5731648a1c61dcf689240e2d2c799393430d9f1d584e368ec4e5243c5f',
  ETH: '4b9be964820950a986a6318e5c4639a02e3e1bcf24f4767ac622414d6690fd6a',
  LINK: 'f59f0fe6a1e2babec8de8f27260438e8c8489fd69c4a315c74eab9836da00323',
};

/** The Pyth SOL/USD receiver account and Pyth's SOL/USD feed id, as the pre-6 Dec 2026 rounds name them. */
const PYTH_SOL = { price_account: '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE', feed_id: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d' };

describe('turboOracle', () => {
  it('derives Chainlink when the feed id is the hex of the price account (each devnet feed)', () => {
    for (const [symbol, account] of Object.entries(CHAINLINK_DEVNET_FEEDS)) {
      expect(isChainlinkFeed(CHAINLINK_IDS[symbol], account)).toBe(true);
      expect(turboOracle({ price_account: account, feed_id: CHAINLINK_IDS[symbol] })).toBe('chainlink');
      // Upper case and a 0x prefix name the same bytes.
      expect(turboOracle({ price_account: account, feed_id: `0x${CHAINLINK_IDS[symbol].toUpperCase()}` })).toBe('chainlink');
    }
  });

  it('derives Pyth for a Pyth account and feed id, and for anything that does not match', () => {
    expect(turboOracle(PYTH_SOL)).toBe('pyth');
    // Another feed's account: not this id's bytes.
    expect(turboOracle({ price_account: CHAINLINK_DEVNET_FEEDS.BTC, feed_id: CHAINLINK_IDS.SOL })).toBe('pyth');
    expect(turboOracle({ price_account: 'not base58 0OIl', feed_id: CHAINLINK_IDS.SOL })).toBe('pyth');
    expect(turboOracle({ price_account: CHAINLINK_DEVNET_FEEDS.SOL, feed_id: 'abc' })).toBe('pyth');
  });

  it("takes the API's oracle when it sends one, over the derivation", () => {
    expect(turboOracle({ ...PYTH_SOL, oracle: 'chainlink' })).toBe('chainlink');
    expect(turboOracle({ price_account: CHAINLINK_DEVNET_FEEDS.SOL, feed_id: CHAINLINK_IDS.SOL, oracle: 'pyth' })).toBe('pyth');
    // Absent, null or unknown: derived.
    expect(turboOracle({ price_account: CHAINLINK_DEVNET_FEEDS.SOL, feed_id: CHAINLINK_IDS.SOL, oracle: null })).toBe('chainlink');
    expect(turboOracle({ ...PYTH_SOL, oracle: 'switchboard' })).toBe('pyth');
  });

  it('names one oracle, or both', () => {
    expect(oraclesName(['chainlink', 'chainlink'])).toBe('Chainlink');
    expect(oraclesName(['pyth'])).toBe('Pyth');
    expect(oraclesName(['pyth', 'chainlink'])).toBe('Chainlink and Pyth');
  });
});

describe('orderTurboSymbols', () => {
  it('puts SOL, BTC, ETH, LINK first, then any other in its own order, each once', () => {
    expect(orderTurboSymbols(['LINK', 'ETH', 'BTC', 'SOL'])).toEqual(['SOL', 'BTC', 'ETH', 'LINK']);
    expect(orderTurboSymbols(['DOGE', 'eth', 'SOL', 'AVAX', 'SOL'])).toEqual(['SOL', 'ETH', 'DOGE', 'AVAX']);
    expect(orderTurboSymbols([])).toEqual([]);
  });

  it('lists symbols in a sentence', () => {
    expect(listSymbols(['SOL'])).toBe('SOL');
    expect(listSymbols(['SOL', 'BTC'])).toBe('SOL and BTC');
    expect(listSymbols(['SOL', 'BTC', 'ETH', 'LINK'])).toBe('SOL, BTC, ETH and LINK');
  });
});

// getAccountInfo (base64) of the devnet SOL/USD and LINK/USD feed accounts, read at slot 530,023,700 (6 Dec 2026).
const SOL_USD =
  'YLNFQoCBSXUCAWQUUYa2ANnUYYrbqZcNlEBTsnm1vMbAD/Shxwnxadi/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+AAD9IzGmE6swmiVX6E+mpeINgNJ4h4AyDGib6NC7wlNPTCAvIFVTRAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAAB/YoUCAQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQhZcfAAAAAGsKFWsAAAAA6MebWwEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const LINK_USD =
  'YLNFQoCBSXUCAWQUUYa2ANnUYYrbqZcNlEBTsnm1vMbAD/Shxwnxadi/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAArD70veMWYbvy/sDbM2zEVLy6EC0TwivuqX6vnoLZiwUxJTksgLyBVU0QAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAADQioUCAQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPhZcfAAAAAGoKFWsAAAAA4jivKwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

describe('decodeChainlinkFeed', () => {
  it('reads the description, decimals and latest answer of a devnet feed account', () => {
    const sol = decodeChainlinkFeed(fromBase64(SOL_USD));
    expect(sol).toMatchObject({ version: 2, description: 'SOL / USD', decimals: 8, latestRoundId: 42_295_935, liveLength: 1 });
    expect(sol.latest).toEqual({ slot: 530_023_696n, timestamp: 1_796_541_035, answer: 5_831_903_208n });
    expect(chainlinkNumber(sol.latest!.answer, sol.decimals)).toBeCloseTo(58.31903208, 8);

    const link = decodeChainlinkFeed(fromBase64(LINK_USD));
    expect(link).toMatchObject({ description: 'LINK / USD', decimals: 8, latestRoundId: 42_306_256 });
    expect(link.latest).toEqual({ slot: 530_023_695n, timestamp: 1_796_541_034, answer: 732_903_650n });
  });

  it('reads a negative answer as the i128 it is', () => {
    const bytes = fromBase64(SOL_USD);
    // answer = −1: every byte of the i128 at 216 set.
    bytes.fill(0xff, 216, 232);
    expect(decodeChainlinkFeed(bytes).latest?.answer).toBe(-1n);
  });

  it('refuses bytes that are not a Chainlink feed account', () => {
    const bytes = fromBase64(SOL_USD);
    expect(() => decodeChainlinkFeed(bytes.subarray(0, 100))).toThrow(/too short/);
    const wrong = bytes.slice();
    wrong[0] ^= 1;
    expect(() => decodeChainlinkFeed(wrong)).toThrow(/discriminator/);
    const v3 = bytes.slice();
    v3[8] = 3;
    expect(() => decodeChainlinkFeed(v3)).toThrow(/version 3/);
  });

  it('has no latest answer before the feed ever reported', () => {
    const bytes = fromBase64(SOL_USD);
    bytes.fill(0, 143, 147);
    expect(decodeChainlinkFeed(bytes).latest).toBeNull();
  });
});
