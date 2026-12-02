// The venue account decoder against real devnet bytes (read once with getAccountInfo, 3 Dec 2026): the smoke-test
// market 4009151831334233383 and the VenueConfig. The expected values are what /v1/venue/markets/:id served for the
// same market at the same time, so the IDL-driven decode and the API agree field by field.
import { describe, expect, it } from 'vitest';
import { decodeVenueAccount, marketState, venueParams } from './venue-accounts';
import { advance, VENUE_STATUS } from './venue-advance';

const MARKET_B64 = '277VNwDjxponpUhlWV6jN/4DAQAAOUxuAAAAAAAokLkAAAAAACmQuQAAAAAAAAAAAAAAAAA7ENQBAAAAAGxAEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWQwxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABsQBMAAAAAAPaV7AEAAAAAklsAAAAAAACSWwAAAAAAAFhCAAAAAAAAXT0QawAAAAAAAAAAAAAAAItnEGsAAAAAC6IZawAAAAAeav00Jvlpokf3pl/oWlC8Fi31ODfBTDi3o15ZZUilJ9i+MAAAAAAAideSAAAAAACJ15IAAAAAAAAAAAAAAAAAqImDHwAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAbEATAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
const CONFIG_B64 = 'Z4sq5IE3SOYBAf/+u3uUcKHsTJUxKuQ1QUByWuT0GAtO9DAwSILkAsK/61wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPcp/pHZlpVi6HOWIo/SxPcrKOb98Qjk4vNz+rnGlPbe2L7y2P8YlAK8kFqEkYp5vTaxbB9QVVlut1pGxHxuAoklP1+cJYaaPldNPMJAhJzTaLWqqLnD97wThC+HwPsxlqSPsfRutq/HT79PbCUEdzehAGGtAtTSUD8P97Ox1Nalu3uUcKHsTJUxKuQ1QUByWuT0GAtO9DAwSILkAsK/61wyADIAZACghgEAAAAAAICWmAAAAAAA0AcACAcAAAAAAAAIBwAAAAAAAIBRAQAAAAAAQEIPAAAAAAADAwKIEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe('venue accounts (IDL-driven decode)', () => {
  it('decodes the devnet smoke market as the API reports it', () => {
    const m = marketState(decodeVenueAccount('Market', bytes(MARKET_B64)));
    expect(m.id).toBe(4009151831334233383n);
    expect(m.n).toBe(3);
    expect(m.status).toBe(VENUE_STATUS.ACTIVE);
    expect(m.reserves.slice(0, 3)).toEqual([7228473n, 12161064n, 12161065n]);
    expect(m.totalLp).toBe(30675003n);
    expect(m.marketCredits).toBe(32282102n);
    expect(m.closeTs).toBe(1796237195);
    expect(m.resolutionDeadline).toBe(1796841995);
    expect(m.createdAt).toBe(1796226397);
    expect(m.trades).toBe(2n);
    expect(m.protocolFees).toBe(23442n);
    expect(m.creatorFees).toBe(23442n);
    expect(m.lpFees).toBe(16984n);
    expect(m.totalVoters).toBe(0);
    expect(m.disputer).toBeNull();
  });

  it('decodes the devnet VenueConfig: fees and minimums as /v1/venue/markets/:id serves them', () => {
    const c = venueParams(decodeVenueAccount('VenueConfig', bytes(CONFIG_B64)));
    expect(c.protocolFeeBps).toBe(50);
    expect(c.creatorFeeBps).toBe(50);
    expect(c.lpFeeBps).toBe(100);
    expect(c.minTrade).toBe(100000n);
    expect(c.minLiquidity).toBe(10000000n);
    expect(c.maxBuyBps).toBe(2000);
    expect(c.voteWindow).toBeGreaterThan(0);
    expect(c.disputeWindow).toBeGreaterThan(0);
    expect(c.disputeBondMultiplier).toBeGreaterThan(0);
    expect(c.usdcMint).toBe('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
    expect(c.vault).toBe('C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz');
  });

  it('refuses an account of another type', () => {
    expect(() => decodeVenueAccount('Vote', bytes(MARKET_B64))).toThrow(/Not a venue Vote/);
  });

  it('a market past its resolution deadline with no vote reads as cancelled (settle on use)', () => {
    const m = marketState(decodeVenueAccount('Market', bytes(MARKET_B64)));
    const c = venueParams(decodeVenueAccount('VenueConfig', bytes(CONFIG_B64)));
    expect(advance(m, c, m.closeTs + 10).status).toBe(VENUE_STATUS.ACTIVE);
    expect(advance(m, c, m.resolutionDeadline + 1).status).toBe(VENUE_STATUS.CANCELLED);
  });
});
