// Recovered positions from share notes: a note names its market by the pm-AMM market_id (asset), and the UI id (and
// /market/<id>) is the market's address, so the store passes the mapping it read from the market list.
import { describe, expect, it, vi } from 'vitest';

// positions.ts imports the store only for its types; the store module itself is not under test.
vi.mock('../store', () => ({}));

import { KIND } from './config';
import { launchAddresses } from './launch-notes';
import { chainPositions } from './positions';
import type { Note } from './private';

const ADDRESS = 'EhJ6UBkL2Tqco8f5qFyjfB6zqmDyFg9AKiTEtgKVhE6L';

const note = (o: Partial<Note>): Note => ({
  tree: 0,
  index: 0,
  commitment: 1n,
  kind: KIND.SHARE,
  asset: 880012n,
  sub: 1,
  amount: 34_030_000n,
  blinding: 7n,
  nullifier: 9n,
  status: 'unspent',
  minted: true,
  market: null,
  ...o,
});

describe('chainPositions', () => {
  it('lists unspent share notes as a position on the market address the list maps their market_id to', () => {
    const notes = [note({}), note({ index: 1, commitment: 2n, amount: 1_000_000n })];
    const [bet, ...rest] = chainPositions(notes, [], () => 'USDCX', (asset) => (asset === 880012n ? ADDRESS : undefined));
    expect(rest).toHaveLength(0);
    expect(bet.marketId).toBe(ADDRESS);
    expect(bet.outcome).toBe('yes');
    expect(bet.sharesReceived).toBe(35_030_000n);
    expect(bet.tokenType).toBe('USDCX');
    expect(bet.recovered).toBe(true);
    expect(bet.costUnknown).toBe(true);
  });

  it('keeps the decimal id when no market in the list carries it', () => {
    const [bet] = chainPositions([note({ sub: 2 })], [], () => undefined);
    expect(bet.marketId).toBe('880012');
    expect(bet.outcome).toBe('no');
  });

  it('ignores balance notes, spent notes and empty notes', () => {
    const notes = [note({ kind: KIND.BALANCE, asset: 1n }), note({ status: 'spent' }), note({ amount: 0n })];
    expect(chainPositions(notes, [], () => 'USDCX', () => ADDRESS)).toEqual([]);
  });

  it('recovers a turbo stake (kind 4) as an Up or Down bet on its round account', () => {
    const notes = [note({ kind: KIND.TURBO, asset: 42n, sub: 2, amount: 985_050n, market: 'RoundPda1111111111111111111111111111111111' })];
    const [bet] = chainPositions(notes, [], () => undefined);
    expect(bet.marketId).toBe('RoundPda1111111111111111111111111111111111');
    expect(bet.outcome).toBe('down');
    expect(bet.sharesReceived).toBe(985_050n);
    expect(bet.marketQuestion).toContain('Up or Down');
    expect(bet.id).toBe('chain:turbo:42:2');
  });

  it('does not take a launch pledge (kind 4 on a Launch, or the Market it opened) for a turbo bet: Portfolio shows it as a pledge', () => {
    const id = 4_009_151_831_334_233_383n;
    const { launch, market } = launchAddresses(id);
    const notes = [
      note({ kind: KIND.TURBO, asset: id, sub: 1, amount: 10_000_000n, market: launch }),
      note({ index: 1, commitment: 2n, kind: KIND.TURBO, asset: id, sub: 2, amount: 5_000_000n, market }),
      note({ index: 2, commitment: 3n, kind: KIND.TURBO, asset: 42n, sub: 1, amount: 985_050n, market: 'RoundPda1111111111111111111111111111111111' }),
    ];
    expect(chainPositions(notes, [], () => undefined).map((b) => b.id)).toEqual(['chain:turbo:42:1']);
  });

  it('does not list a parlay ticket (kind 5) as a market position: My Parlays shows it', () => {
    expect(chainPositions([note({ kind: KIND.PARLAY, asset: 77n, sub: 0 })], [], () => undefined)).toHaveLength(0);
  });
});
