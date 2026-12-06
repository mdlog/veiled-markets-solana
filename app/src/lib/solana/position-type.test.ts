// Portfolio's position types: each note kind under its chip (launch pledges are kind-4 notes but not turbo stakes; an
// LP class 1 founder note and a kind-6 note with no outcome are liquidity; pm-AMM shares, with or without a kind, are
// markets), the counts per type, and the ?type= value read back (unknown or empty: All).
import { describe, expect, it } from 'vitest';
import { KIND, LP_CLASS } from './config';
import { countPositionTypes, POSITION_TYPES, positionType, readPositionType, selectedFilter } from './position-type';

describe('positionType', () => {
  it('pm-AMM shares are markets, with the default kind or kind 2', () => {
    expect(positionType({})).toBe('markets');
    expect(positionType({ kind: KIND.SHARE })).toBe('markets');
  });

  it('venue outcome shares are markets, on any outcome', () => {
    for (const outcome of [1, 2, 3, 4]) expect(positionType({ kind: KIND.VENUE_SHARE, outcome })).toBe('markets');
  });

  it('LP units are liquidity, the creator founder class 1 too', () => {
    expect(positionType({ kind: KIND.LP, outcome: LP_CLASS.REGULAR })).toBe('liquidity');
    expect(positionType({ kind: KIND.LP, outcome: LP_CLASS.FOUNDER })).toBe('liquidity');
    expect(positionType({ kind: KIND.LP })).toBe('liquidity');
  });

  it('a venue share note with no outcome is liquidity', () => {
    expect(positionType({ kind: KIND.VENUE_SHARE })).toBe('liquidity');
    expect(positionType({ kind: KIND.VENUE_SHARE, outcome: 0 })).toBe('liquidity');
  });

  it('a kind-4 note is a turbo stake unless it is a launch pledge', () => {
    expect(positionType({ kind: KIND.TURBO, outcome: 1 })).toBe('turbo');
    expect(positionType({ kind: KIND.TURBO, outcome: 2, launch: false })).toBe('turbo');
    expect(positionType({ kind: KIND.TURBO, outcome: 1, launch: true })).toBe('launches');
    expect(positionType({ kind: KIND.TURBO, outcome: 2, launch: true })).toBe('launches');
  });

  it('evidence stakes and parlay tickets have their own types', () => {
    expect(positionType({ kind: KIND.EVIDENCE })).toBe('evidence');
    expect(positionType({ kind: KIND.PARLAY })).toBe('parlays');
  });

  it('the launch flag only matters on a kind-4 note', () => {
    expect(positionType({ kind: KIND.EVIDENCE, launch: true })).toBe('evidence');
    expect(positionType({ kind: KIND.LP, outcome: 1, launch: true })).toBe('liquidity');
  });

  it('every type is reachable, listed once, in the filter order', () => {
    expect(POSITION_TYPES).toEqual(['markets', 'liquidity', 'turbo', 'launches', 'evidence', 'parlays']);
  });
});

describe('countPositionTypes', () => {
  it('counts each type and the total', () => {
    const counts = countPositionTypes([
      {}, { kind: KIND.SHARE }, { kind: KIND.VENUE_SHARE, outcome: 2 },
      { kind: KIND.LP, outcome: LP_CLASS.FOUNDER }, { kind: KIND.VENUE_SHARE },
      { kind: KIND.TURBO, outcome: 1 }, { kind: KIND.TURBO, outcome: 1, launch: true },
      { kind: KIND.EVIDENCE }, { kind: KIND.EVIDENCE }, { kind: KIND.PARLAY },
    ]);
    expect(counts).toEqual({ all: 10, markets: 3, liquidity: 2, turbo: 1, launches: 1, evidence: 2, parlays: 1 });
  });

  it('zero everywhere for no positions', () => {
    expect(countPositionTypes([])).toEqual({ all: 0, markets: 0, liquidity: 0, turbo: 0, launches: 0, evidence: 0, parlays: 0 });
  });
});

describe('the ?type= value', () => {
  const counts = countPositionTypes([{ kind: KIND.EVIDENCE }, { kind: KIND.PARLAY }]);

  it('reads a known type, and nothing else', () => {
    expect(readPositionType('evidence')).toBe('evidence');
    expect(readPositionType('launches')).toBe('launches');
    for (const raw of [null, undefined, '', 'all', 'Evidence', 'evidence ', 'lp', 'pmamm']) expect(readPositionType(raw)).toBeNull();
  });

  it('selects its type while there is one of it', () => {
    expect(selectedFilter('evidence', counts)).toBe('evidence');
    expect(selectedFilter('parlays', counts)).toBe('parlays');
  });

  it('falls back to all for an unknown, missing or now-empty type', () => {
    expect(selectedFilter('turbo', counts)).toBe('all');
    expect(selectedFilter('nonsense', counts)).toBe('all');
    expect(selectedFilter(null, counts)).toBe('all');
    expect(selectedFilter('all', counts)).toBe('all');
    expect(selectedFilter('evidence', countPositionTypes([]))).toBe('all');
  });
});
