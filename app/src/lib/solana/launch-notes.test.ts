// A launch pledge shares the turbo stake's note kind (4): the leaf's venue account tells them apart. A note on the
// launch's Launch PDA (or on the Market it opened) is a pledge; one on a TurboRound, or naming no account, is a stake.
import { describe, expect, it } from 'vitest';
import { KIND } from './config';
import { isLaunchNote, launchActionOf, launchAddresses } from './launch-notes';
import { venueIds } from './venue-sdk';

const ID = 4_009_151_831_334_233_383n;

describe('isLaunchNote', () => {
  it('a kind-4 note on its Launch PDA or its Market PDA is a pledge', () => {
    const { launch, market } = launchAddresses(ID);
    expect(launch).toBe(venueIds.launchPda(ID).toBase58());
    expect(market).toBe(venueIds.marketPda(ID).toBase58());
    expect(isLaunchNote({ kind: KIND.TURBO, asset: ID, market: launch })).toBe(true);
    expect(isLaunchNote({ kind: KIND.TURBO, asset: ID, market })).toBe(true);
  });

  it('a turbo stake on its round, a note naming no account, another kind, or another id\'s launch is not', () => {
    const round = venueIds.turboRoundPda(venueIds.roundId('SOL', 1_765_000_000n)).toBase58();
    expect(isLaunchNote({ kind: KIND.TURBO, asset: ID, market: round })).toBe(false);
    expect(isLaunchNote({ kind: KIND.TURBO, asset: ID, market: null })).toBe(false);
    expect(isLaunchNote({ kind: KIND.VENUE_SHARE, asset: ID, market: launchAddresses(ID).market })).toBe(false);
    expect(isLaunchNote({ kind: KIND.TURBO, asset: ID + 1n, market: launchAddresses(ID).launch })).toBe(false);
  });
});

describe('launchActionOf', () => {
  it('TURBO_BET pledges; TURBO_CLAIM withdraws from the Launch, or exits through the Market it opened', () => {
    const { launch, market } = launchAddresses(ID);
    expect(launchActionOf(true, ID, launch)).toBe('pledge');
    expect(launchActionOf(false, ID, launch)).toBe('withdraw');
    expect(launchActionOf(false, ID, market)).toBe('exit');
  });
});
