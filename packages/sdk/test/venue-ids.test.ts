// Venue ids and PDAs (§2.2/§2.3): expected hashes recomputed independently with node:crypto, PDAs
// re-derived with literal seeds so a seed-layout change fails here.
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { VENUE_PROGRAM_ID } from '../src/constants.js';
import {
  decidesAtSeconds,
  assetIdFromHash, committeePda, committeeVotePda, marketIdFromMetadata, marketPda, metadataBytes,
  metadataHash, parlayGlobalsPda, roundId, ticketId, ticketPda, turboFeedPda, turboRoundPda,
  vaultPda, venueConfigPda, votePda,
} from '../src/venue/ids.js';
import { u64ToLeBytes } from '../src/bytes.js';

const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const program = new PublicKey(VENUE_PROGRAM_ID);
const find = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, program)[0];
const enc = (s: string) => new TextEncoder().encode(s);

describe('market id', () => {
  it('is the low 63 bits of sha256(metadata bytes)', () => {
    const meta = '{"v":1,"q":"Will it rain?"}';
    const h = sha256(enc(meta));
    let expected = 0n;
    for (const b of h) expected = (expected << 8n) | BigInt(b);
    expected &= (1n << 63n) - 1n;
    expect(marketIdFromMetadata(meta)).toBe(expected);
    expect(marketIdFromMetadata(enc(meta))).toBe(expected);
    expect(marketIdFromMetadata(meta)).toBeLessThan(1n << 63n);
    expect(metadataHash(meta)).toEqual(h);
  });

  it('objects hash as canonical JSON (key order does not matter)', () => {
    expect(marketIdFromMetadata({ q: 'x', v: 1, o: ['a', 'b'] })).toBe(marketIdFromMetadata({ o: ['a', 'b'], v: 1, q: 'x' }));
    expect(metadataBytes({ v: 1, q: 'x' })).toEqual(enc('{"q":"x","v":1}'));
    expect(marketIdFromMetadata('{"q":"x","v":1}')).toBe(marketIdFromMetadata({ v: 1, q: 'x' }));
  });
});

describe('round and ticket ids', () => {
  it('round id = sha256(symbol_utf8 || open_ts i64 LE)', () => {
    const openTs = 1_800_000_000n;
    const pre = new Uint8Array([...enc('SOL'), ...u64ToLeBytes(openTs)]);
    expect(roundId('SOL', openTs)).toEqual(sha256(pre));
    expect(roundId('SOL', 1_800_000_000)).toEqual(sha256(pre));
    expect(roundId('SOL', openTs)).not.toEqual(roundId('SOL', openTs + 1n));
    expect(assetIdFromHash(roundId('SOL', openTs))).toBeLessThan(1n << 63n);
  });

  it('ticket id = sha256(legs || nf1), leg = market u64 LE || outcome u8', () => {
    const nf1 = new Uint8Array(32).fill(7);
    const legs = [{ marketId: 42n, outcome: 1 }, { marketId: 43n, outcome: 4 }];
    const pre = new Uint8Array([...u64ToLeBytes(42n), 1, ...u64ToLeBytes(43n), 4, ...nf1]);
    expect(ticketId(legs, nf1)).toEqual(sha256(pre));
    expect(ticketId(legs, nf1)).not.toEqual(ticketId([legs[1]!, legs[0]!], nf1));
    expect(() => ticketId(legs, new Uint8Array(31))).toThrow(/32 bytes/);
  });
});

describe('PDAs (§2.3 seed layouts)', () => {
  const voter = new PublicKey('11111111111111111111111111111112');
  it('singleton accounts', () => {
    expect(venueConfigPda()).toEqual(find([enc('venue')]));
    expect(committeePda()).toEqual(find([enc('committee')]));
    expect(vaultPda()).toEqual(find([enc('vault')]));
    expect(parlayGlobalsPda()).toEqual(find([enc('parlay')]));
  });

  it('market, vote and committee-vote accounts', () => {
    const id = 123_456n;
    const market = marketPda(id);
    expect(market).toEqual(find([enc('market'), u64ToLeBytes(id)]));
    expect(votePda(market, voter)).toEqual(find([enc('vote'), market.toBytes(), voter.toBytes()]));
    expect(committeeVotePda(market, voter)).toEqual(find([enc('cvote'), market.toBytes(), voter.toBytes()]));
  });

  it('turbo feed/round and parlay ticket accounts', () => {
    expect(turboFeedPda('SOL')).toEqual(find([enc('feed'), enc('SOL')]));
    expect(turboFeedPda(3)).toEqual(find([enc('feed'), Uint8Array.of(3)]));
    const rid = roundId('SOL', 1_800_000_000n);
    expect(turboRoundPda(rid)).toEqual(find([enc('round'), rid]));
    const tid = ticketId([{ marketId: 1n, outcome: 2 }], new Uint8Array(32).fill(1));
    expect(ticketPda(tid)).toEqual(find([enc('ticket'), tid]));
    expect(ticketPda(9n)).toEqual(find([enc('ticket'), u64ToLeBytes(9n)]));
  });

  // A market's metadata may name the earliest moment its result can be final (`decidesAt`): one exact form, so the
  // same document hashes the same everywhere and every reader takes the same instant from it.
  it('decidesAtSeconds: ISO 8601 UTC to the second, a real calendar time, or null', () => {
    expect(decidesAtSeconds('2026-12-07T12:00:00Z')).toBe(Date.UTC(2026, 11, 7, 12) / 1000);
    expect(decidesAtSeconds('2027-01-01T00:00:00Z')).toBe(Date.UTC(2027, 0, 1) / 1000);
    for (const bad of [
      undefined, null, 1_796_644_800, '', '2026-12-07', '2026-12-07T12:00Z', '2026-12-07T12:00:00.000Z', '2026-12-07T12:00:00+00:00',
      '2026-12-07T13:00:00+01:00', '2026-12-07 12:00:00Z', '2026-12-07T12:00:00z', ' 2026-12-07T12:00:00Z', '2026-02-30T12:00:00Z',
      '2026-13-01T00:00:00Z', '2026-12-07T24:00:00Z', '2026-12-07T12:60:00Z',
    ]) {
      expect(decidesAtSeconds(bad), String(bad)).toBeNull();
    }
  });

  it('derivations are under the venue program by default', () => {
    expect(marketPda(1n, VENUE_PROGRAM_ID)).toEqual(marketPda(1n));
    expect(marketPda(1n).toBase58()).not.toEqual(marketPda(2n).toBase58());
  });
});
