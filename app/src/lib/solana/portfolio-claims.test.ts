// What Portfolio publishes for the header's notifications: the claimable rows, for one wallet at a time, in memory.
// A publish replaces the claims with what the rows say now (a row not read yet keeps its claim, a claimed or vanished
// one drops out); another wallet never sees them; a clear (lock, disconnect, wallet change) empties the store; and
// nothing is written to storage.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimsFor, claimSig, clearPortfolioClaims, nextClaims, usePortfolioClaims, type PortfolioClaim, type RowClaim } from './portfolio-claims';

const U = 1_000_000n;
const WALLET_A = 'WalletA111111111111111111111111111111111111';
const WALLET_B = 'WalletB111111111111111111111111111111111111';

const turbo = (round: string, o: Partial<Extract<PortfolioClaim, { type: 'turbo' }>> = {}): PortfolioClaim => ({
  type: 'turbo', key: `4:${round}:1`, shares: 10n * U, round, side: 1, state: 'claim', symbol: 'SOL', amount: 18n * U, time: 1_796_000_000, ...o,
});
const venue = (marketId: string): PortfolioClaim => ({
  type: 'venue', key: `6:${marketId}:1`, shares: 5n * U, marketId, outcome: 1, state: 'refund', question: `Market ${marketId}`, time: null,
});
const row = (c: PortfolioClaim, state: RowClaim['state'] = c.type === 'venue' ? c.state : 'claim'): RowClaim => ({ key: c.key, state, claim: state === 'claim' || state === 'refund' ? c : null });

const store = () => usePortfolioClaims.getState();
const mine = (wallet: string | null) => claimsFor(store(), wallet);

beforeEach(() => clearPortfolioClaims());

describe('portfolio claims: publish, replace, clear', () => {
  it('publishes the claimable rows for the wallet; any other wallet (or none) sees nothing', () => {
    const a = turbo('RoundA');
    const b = venue('901');
    store().publish(WALLET_A, [row(a), row(b), { key: '4:RoundOpen:1', state: 'open', claim: null }, { key: '6:902:2', state: 'lost', claim: null }]);
    expect(mine(WALLET_A)).toEqual([a, b]);
    expect(mine(WALLET_B)).toEqual([]);
    expect(mine(null)).toEqual([]);
  });

  it('replaces them with what the rows say now: a claimed row and a position no longer held drop out', () => {
    const a = turbo('RoundA');
    const b = venue('901');
    const c = turbo('RoundC');
    store().publish(WALLET_A, [row(a), row(b), row(c)]);
    // a is claimed in its row; b's note is spent (the position is gone); c is read again, its amount newer.
    const c2 = turbo('RoundC', { amount: 19n * U });
    store().publish(WALLET_A, [row(a, 'claimed'), row(c2)]);
    expect(mine(WALLET_A)).toEqual([c2]);
  });

  it('a row not read yet keeps its claim (Portfolio opened again), until it says otherwise', () => {
    const a = turbo('RoundA');
    store().publish(WALLET_A, [row(a)]);
    store().publish(WALLET_A, [{ key: a.key, state: 'unknown', claim: null }]);
    expect(mine(WALLET_A)).toEqual([a]);
    store().publish(WALLET_A, [{ key: a.key, state: 'open', claim: null }]);
    expect(mine(WALLET_A)).toEqual([]);
  });

  it('the same claims again change nothing (the bell does not work its items out again)', () => {
    const a = turbo('RoundA');
    store().publish(WALLET_A, [row(a)]);
    const before = store();
    store().publish(WALLET_A, [row(turbo('RoundA'))]);
    store().publish(WALLET_A, [{ key: a.key, state: 'unknown', claim: null }]);
    expect(store()).toBe(before);
  });

  it('another wallet replaces them all: the first wallet’s claims are not carried over, even for the same position', () => {
    const a = turbo('RoundA');
    store().publish(WALLET_A, [row(a)]);
    store().publish(WALLET_B, [{ key: a.key, state: 'unknown', claim: null }]);
    expect(mine(WALLET_A)).toEqual([]);
    expect(mine(WALLET_B)).toEqual([]);
    const b = venue('901');
    store().publish(WALLET_B, [row(b)]);
    expect(mine(WALLET_B)).toEqual([b]);
  });

  it('clear (lock, disconnect, wallet change) forgets every claim', () => {
    store().publish(WALLET_A, [row(turbo('RoundA'))]);
    clearPortfolioClaims();
    expect(store().wallet).toBeNull();
    expect(mine(WALLET_A)).toEqual([]);
    // A row still reporting "not read yet" after the clear brings nothing back.
    store().publish(WALLET_A, [{ key: turbo('RoundA').key, state: 'unknown', claim: null }]);
    expect(mine(WALLET_A)).toEqual([]);
  });

  it('claimSig: equal claims, equal strings; bigints included', () => {
    expect(claimSig(turbo('RoundA'))).toBe(claimSig(turbo('RoundA')));
    expect(claimSig(turbo('RoundA'))).not.toBe(claimSig(turbo('RoundA', { amount: 1n })));
    expect(claimSig(null)).toBe('');
    expect(nextClaims([], [])).toEqual([]);
  });
});

describe('portfolio claims: memory only', () => {
  const setItem = vi.fn();
  beforeEach(() => {
    setItem.mockReset();
    const storage = { getItem: () => null, setItem, removeItem: setItem, clear: setItem, key: () => null, length: 0 };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('publishing and clearing write nothing to storage', () => {
    store().publish(WALLET_A, [row(turbo('RoundA')), row(venue('901'))]);
    clearPortfolioClaims();
    expect(setItem).not.toHaveBeenCalled();
  });
});
