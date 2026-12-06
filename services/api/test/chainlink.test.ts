// Chainlink Data Feeds for the turbo rounds: the Transmissions parser against the devnet captures in
// solana/crates/veiled-chainlink/fixtures/, the read by owner (Pyth, Chainlink or neither), the feed_id rule that
// classifies feeds and rounds, and the feed and round views.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import type { IndexedRound } from '../src/db/repository.js';
import { hex } from '../src/util/bytes.js';
import {
  accountFeedId, CHAINLINK_STORE, ChainlinkParseError, isChainlinkFeed, parseTransmissions, TRANSMISSIONS_DISCRIMINATOR,
} from '../src/venue/chainlink.js';
import { oracleOf, oracleOfOwner, readOraclePrice } from '../src/venue/oracle.js';
import { PYTH_RECEIVER, type TurboFeedAccount, type TurboRoundAccount } from '../src/venue/program.js';
import { turboFeedView, turboRoundView } from '../src/venue/view.js';

const FIXTURES = new URL('../../../solana/crates/veiled-chainlink/fixtures/', import.meta.url);
const fixture = (stem: string) => ({
  data: Buffer.from(readFileSync(new URL(`${stem}.base64`, FIXTURES), 'utf8').trim(), 'base64'),
  meta: JSON.parse(readFileSync(new URL(`${stem}.json`, FIXTURES), 'utf8')) as {
    address: string; owner: string; description: string; decimals: number; latest_round_id: number;
    latest: { slot: number; timestamp: number; answer: string };
  },
});
const PYTH_DATA = Buffer.from(readFileSync(new URL('./fixtures/pyth-sol-usd.base64', import.meta.url), 'utf8').trim(), 'base64');
const PYTH_SOL = '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE';
const PYTH_SOL_FEED = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const CL_SOL = '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR';
const CL_BTC = '6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe';
const bytesHex = (a: string) => hex(new PublicKey(a).toBytes());

/** A Transmissions account with one live slot (as on devnet), built independently of the parser. */
function transmissions(t: { answer: bigint; timestamp: number; decimals?: number; version?: number; roundId?: number; liveLength?: number; liveCursor?: number }): Buffer {
  const len = t.liveLength ?? 1;
  const out = Buffer.alloc(200 + Math.max(len, 1) * 48);
  Buffer.from([0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75]).copy(out, 0);
  out[8] = t.version ?? 2;
  out[9] = 1;
  Buffer.from('SOL / USD').copy(out, 106);
  out[138] = t.decimals ?? 8;
  out.writeUInt32LE(t.roundId ?? 7, 143);
  out.writeUInt32LE(len, 148);
  out.writeUInt32LE(t.liveCursor ?? 0, 152);
  const o = 200 + (((t.liveCursor ?? 0) + len - 1) % Math.max(len, 1)) * 48;
  out.writeBigUInt64LE(99n, o);
  out.writeUInt32LE(t.timestamp, o + 8);
  out.writeBigUInt64LE(BigInt.asUintN(64, t.answer), o + 16);
  out.writeBigUInt64LE(BigInt.asUintN(64, t.answer >> 64n), o + 24);
  return out;
}

describe('Transmissions parser', () => {
  it('the four devnet captures: description, decimals, round, the latest answer and timestamp', () => {
    const stems = readdirSync(FIXTURES).filter((f) => f.endsWith('.base64')).map((f) => f.slice(0, -7)).sort();
    expect(stems).toEqual(['btc-usd', 'eth-usd', 'link-usd', 'sol-usd']);
    for (const stem of stems) {
      const { data, meta } = fixture(stem);
      expect(meta.owner).toBe(CHAINLINK_STORE);
      expect(parseTransmissions(data)).toEqual({
        description: meta.description, decimals: meta.decimals, roundId: meta.latest_round_id, answer: BigInt(meta.latest.answer),
        timestamp: meta.latest.timestamp, slot: BigInt(meta.latest.slot),
      });
    }
  });

  it('the discriminator; the ring index; refusals', () => {
    expect(Buffer.from(TRANSMISSIONS_DISCRIMINATOR)).toEqual(createHash('sha256').update('account:Transmissions').digest().subarray(0, 8));
    expect(parseTransmissions(transmissions({ answer: 5n, timestamp: 9, liveLength: 3, liveCursor: 1 }))).toMatchObject({ answer: 5n, timestamp: 9 });
    const bad = transmissions({ answer: 5n, timestamp: 9 });
    bad[0] ^= 1;
    expect(() => parseTransmissions(bad)).toThrow(ChainlinkParseError);
    expect(() => parseTransmissions(transmissions({ answer: 5n, timestamp: 9 }).subarray(0, 247))).toThrow(/ring needs 248/);
    expect(() => parseTransmissions(transmissions({ answer: 5n, timestamp: 9, version: 1 }))).toThrow(/version 1/);
    expect(() => parseTransmissions(transmissions({ answer: 5n, timestamp: 9, roundId: 0 }))).toThrow(/no transmission/);
    expect(() => parseTransmissions(transmissions({ answer: 5n, timestamp: 9, liveLength: 0 }))).toThrow(/bad live ring/);
    expect(() => parseTransmissions(transmissions({ answer: 5n, timestamp: 9, liveLength: 2, liveCursor: 2 }))).toThrow(/bad live ring/);
    expect(() => parseTransmissions(transmissions({ answer: 1n << 63n, timestamp: 9 }))).toThrow(/does not fit i64/);
    expect(parseTransmissions(transmissions({ answer: -3n, timestamp: 9 })).answer).toBe(-3n);
  });
});

describe('the oracle of a feed, a round and a price account', () => {
  it('Chainlink iff feed_id is the price account bytes', () => {
    expect(accountFeedId(CL_SOL)).toBe(bytesHex(CL_SOL));
    expect(isChainlinkFeed(bytesHex(CL_SOL), CL_SOL)).toBe(true);
    expect(isChainlinkFeed(bytesHex(CL_SOL).toUpperCase(), new PublicKey(CL_SOL))).toBe(true);
    expect(isChainlinkFeed(bytesHex(CL_SOL), CL_BTC)).toBe(false);
    expect(isChainlinkFeed(bytesHex(CL_SOL), 'not a key')).toBe(false);
    expect(oracleOf(PYTH_SOL_FEED, PYTH_SOL)).toBe('pyth');
    expect(oracleOf(bytesHex(CL_BTC), CL_BTC)).toBe('chainlink');
    expect([oracleOfOwner(PYTH_RECEIVER), oracleOfOwner(CHAINLINK_STORE), oracleOfOwner(PublicKey.default.toBase58())]).toEqual(['pyth', 'chainlink', null]);
  });

  it('reads by owner: Pyth, Chainlink, neither, missing, unparsable', () => {
    const pyth = readOraclePrice({ owner: new PublicKey(PYTH_RECEIVER), data: PYTH_DATA });
    expect(pyth).toMatchObject({ ok: true, price: { oracle: 'pyth', expo: -8 } });
    expect(pyth.ok && ['full', 'partial'].includes(pyth.price.verification!)).toBe(true);
    const { data, meta } = fixture('btc-usd');
    expect(readOraclePrice({ owner: new PublicKey(CHAINLINK_STORE), data })).toEqual({
      ok: true, price: { oracle: 'chainlink', price: BigInt(meta.latest.answer), conf: 0n, expo: -8, publishTime: meta.latest.timestamp, verification: null },
    });
    expect(readOraclePrice({ owner: new PublicKey(CHAINLINK_STORE), data: transmissions({ answer: 1n, timestamp: 2, decimals: 6 }) })).toMatchObject({
      ok: true, price: { expo: -6 },
    });
    expect(readOraclePrice({ owner: Keypair.generate().publicKey, data })).toEqual({ ok: false, reason: 'unknown_oracle' });
    expect(readOraclePrice(null)).toEqual({ ok: false, reason: 'missing' });
    // Each owner's bytes under the other owner do not parse.
    expect(readOraclePrice({ owner: new PublicKey(PYTH_RECEIVER), data })).toEqual({ ok: false, reason: 'unparsable' });
    expect(readOraclePrice({ owner: new PublicKey(CHAINLINK_STORE), data: PYTH_DATA })).toEqual({ ok: false, reason: 'unparsable' });
  });
});

describe('views', () => {
  const feed = (priceAccount: string, feedId: string): TurboFeedAccount => ({
    address: Keypair.generate().publicKey.toBase58(), symbol: 'SOL', priceAccount, feedId, duration: 300, closeWindow: 30, enabled: true,
  });

  it('turboFeedView: oracle, a Chainlink price without verification, no live price, and unknown_oracle', () => {
    const now = 1_796_541_040;
    const live = { price: 1n, conf: 1n, expo: -8, publishTime: now };
    const cl = turboFeedView(feed(CL_SOL, bytesHex(CL_SOL)), {
      ok: true, price: { oracle: 'chainlink', price: 5_831_903_208n, conf: 0n, expo: -8, publishTime: now - 5, verification: null },
    }, now, live);
    expect(cl).toMatchObject({
      oracle: 'chainlink', price_error: null, live: null,
      price: { price: '5831903208', conf: '0', expo: -8, value: '58.31903208', publish_time: now - 5, age_sec: 5, verification: null },
    });
    const py = turboFeedView(feed(PYTH_SOL, PYTH_SOL_FEED), { ok: false, reason: 'unknown_oracle' }, now, live);
    expect(py).toMatchObject({ oracle: 'pyth', price: null, price_error: 'unknown_oracle', live: { source: 'pyth_hermes', age_sec: 0 } });
  });

  it('turboRoundView: oracle from the round account and from the index row', () => {
    const now = 1_800_000_100;
    const base = {
      address: Keypair.generate().publicKey.toBase58(), assetId: 1n, roundId: 'ab'.repeat(32), bump: 255, status: 1, winner: 0, symbol: 'SOL',
      opener: PublicKey.default.toBase58(), closeWindow: 30, baselinePrice: 5_831_903_208n, baselineConf: 0n, expo: -8,
      baselinePublishTime: 1_799_999_998, openTs: 1_800_000_000, closeTs: 1_800_000_300, bettingDeadline: 1_800_000_240, poolUp: 0n,
      poolDown: 0n, feePot: 0n, betsUp: 0, betsDown: 0, closePrice: 0n, closeConf: 0n, closePublishTime: 0, payoutPool: 0n,
      winningStake: 0n, claimedUp: 0n, claimedDown: 0n, paidOut: 0n, settledAt: 0,
    };
    const live: TurboRoundAccount = { ...base, priceAccount: CL_SOL, feedId: bytesHex(CL_SOL) };
    expect(turboRoundView(live, null, now, 0)).toMatchObject({ oracle: 'chainlink', close_window: 30, open_price: { conf: '0', value: '58.31903208' } });
    expect(turboRoundView({ ...live, priceAccount: PYTH_SOL, feedId: PYTH_SOL_FEED }, null, now, 0).oracle).toBe('pyth');
    const idx: IndexedRound = {
      round: base.address, roundId: base.roundId, assetId: '1', symbol: 'SOL', opener: base.opener, priceAccount: CL_SOL, feedId: bytesHex(CL_SOL),
      openPrice: '5831903208', openConf: '0', expo: -8, openPublishTime: base.baselinePublishTime, openTs: base.openTs, closeTs: base.closeTs,
      bettingDeadline: base.bettingDeadline, closeWindow: 30, status: 2, winner: 1, closePrice: '5900000000', closeConf: '0',
      closePublishTime: base.closeTs + 2, cancelledByAdmin: null, poolUp: '10', poolDown: '5', betsUp: 1, betsDown: 1, closed: true, swept: null,
      feePot: '0', unclaimed: null, slot: 1, blockTime: null,
    };
    expect(turboRoundView(null, idx, now, 0)).toMatchObject({ oracle: 'chainlink', winner: 'up', close_price: { conf: '0', value: '59' } });
    expect(turboRoundView(null, { ...idx, priceAccount: PYTH_SOL, feedId: PYTH_SOL_FEED }, now, 0).oracle).toBe('pyth');
  });
});
