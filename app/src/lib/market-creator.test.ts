// The Market Info card's Creator row: a wallet when the market names one, "Private" when it was created from the pool
// (venue markets: a private MKT_CREATE that the relayer signs, and no creator stored on chain, design D-4).
import { describe, expect, it } from 'vitest';
import { creatorDisplay, PRIVATE_CREATOR_NOTE } from './market-creator';

describe('creatorDisplay', () => {
  it('shortens a long wallet address and keeps the whole address for the link', () => {
    const address = 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R';
    expect(creatorDisplay(address)).toEqual({ kind: 'wallet', address, short: 'DcrXynXF...X29R' });
  });

  it('keeps a short name as it is', () => {
    expect(creatorDisplay('alice.near')).toEqual({ kind: 'wallet', address: 'alice.near', short: 'alice.near' });
  });

  it('is private, never "...", when the market has no creator', () => {
    for (const c of ['', '   ', null, undefined]) expect(creatorDisplay(c)).toEqual({ kind: 'private' });
  });

  it('explains why there is no wallet to show', () => {
    expect(PRIVATE_CREATOR_NOTE).toMatch(/privately/);
    expect(PRIVATE_CREATOR_NOTE).toMatch(/relayer/);
  });
});
