// The Market Info card's moments: when the market was created, when trading closes (or closed), and the last moment a
// venue market can be resolved.
import { describe, expect, it } from 'vitest';
import { MARKET_STATUS } from './aleo-client-types';
import { SECONDS_PER_TICK } from './solana/config';
import { marketTimeRows, RESOLVE_BY_NOTE } from './market-info-times';

const at = (iso: string) => Date.parse(iso) / 1000;
const tick = (sec: number) => BigInt(Math.floor(sec / SECONDS_PER_TICK));
const TZ = 'Asia/Makassar';

// The geomagnetic market: created 3 Dec 15:08 UTC, trading closed 4 Dec 23:00 UTC, resolvable until 11 Dec 12:00 UTC.
const geomagnetic = {
  startTs: at('2026-12-03T15:08:08Z'),
  deadline: tick(at('2026-12-04T23:00:00Z')),
  resolutionDeadline: tick(at('2026-12-11T12:00:00Z')),
  status: MARKET_STATUS.ACTIVE as number,
  venue: true,
};

describe('marketTimeRows', () => {
  it('dates the creation from the market itself', () => {
    expect(marketTimeRows(geomagnetic, at('2026-12-04T23:15:00Z'), TZ).created).toBe('Dec 3, 2026, 11:08 PM GMT+8');
    expect(marketTimeRows({ ...geomagnetic, startTs: undefined }, at('2026-12-04T23:15:00Z'), TZ).created).toBeNull();
  });

  it('says trading closes before the close, and closed after it', () => {
    const before = marketTimeRows(geomagnetic, at('2026-12-04T20:00:00Z'), TZ).rows;
    const after = marketTimeRows(geomagnetic, at('2026-12-04T23:15:00Z'), TZ).rows;
    expect(before[0]).toMatchObject({ label: 'Trading closes', value: 'Dec 5, 2026, 07:00 AM GMT+8' });
    expect(after[0]).toMatchObject({ label: 'Trading closed', value: 'Dec 5, 2026, 07:00 AM GMT+8' });
    expect(after.map((r) => r.label)).not.toContain('Deadline');
  });

  it('adds the last moment to resolve a venue market, with what happens after it', () => {
    const rows = marketTimeRows(geomagnetic, at('2026-12-04T23:15:00Z'), TZ).rows;
    expect(rows[1]).toEqual({ label: 'Resolve by', value: 'Dec 11, 2026, 08:00 PM GMT+8', title: RESOLVE_BY_NOTE, testId: 'market-resolve-by' });
    expect(RESOLVE_BY_NOTE).toMatch(/cancelled/);
    expect(RESOLVE_BY_NOTE).toMatch(/refunded/);
  });

  it('leaves the resolve-by row out when it says nothing new or no longer applies', () => {
    const now = at('2026-12-04T23:15:00Z');
    // pm-AMM markets: one end time serves as both.
    expect(marketTimeRows({ ...geomagnetic, resolutionDeadline: geomagnetic.deadline, venue: false }, now, TZ).rows).toHaveLength(1);
    expect(marketTimeRows({ ...geomagnetic, status: MARKET_STATUS.RESOLVED }, now, TZ).rows).toHaveLength(1);
    expect(marketTimeRows({ ...geomagnetic, status: MARKET_STATUS.CANCELLED }, now, TZ).rows).toHaveLength(1);
  });
});
