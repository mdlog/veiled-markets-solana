// A market page opened by its id must find the same market the list shows. On Solana a market is addressed by its
// base58 account (pm-AMM) or a decimal id (venue), so both spellings pass through unchanged.
//
// NEAR-origin: src/lib/near/ids.test.ts (where "933" had to become "933field").
import { describe, expect, it } from 'vitest';
import { aleoId, nearId, routeMarketId } from './ids';

const ADDRESS = '2zeVJPBKvHWKM588KzzNvAoWwPxSdmjDii99UKCuGa4W';

describe('routeMarketId', () => {
  it('keeps a pm-AMM market address', () => {
    expect(routeMarketId(ADDRESS)).toBe(ADDRESS);
  });

  it('keeps a venue market id', () => {
    expect(routeMarketId('933')).toBe('933');
  });

  it('drops the old Aleo spelling', () => {
    expect(routeMarketId('933field')).toBe('933');
  });

  it('leaves anything that is not a market id alone', () => {
    expect(routeMarketId('not-a-market')).toBe('not-a-market');
  });
});

describe('nearId and aleoId', () => {
  it('normalise a decimal id and pass an address through', () => {
    expect(nearId('0012')).toBe('12');
    expect(nearId(ADDRESS)).toBe(ADDRESS);
    expect(aleoId('12')).toBe('12');
  });

  it('refuse what is neither', () => {
    expect(() => nearId('alice-example')).toThrow(/Not a market id/);
  });
});
