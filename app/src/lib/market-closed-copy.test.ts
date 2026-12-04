// The trade panel once trading is over: it names the market's stage instead of calling every closed market "expired".
import { describe, expect, it } from 'vitest';
import { MARKET_STATUS } from './aleo-client-types';
import { closedPanelCopy } from './market-closed-copy';

describe('closedPanelCopy', () => {
  it('says a closed market is waiting for its result, and points to the Resolve tab', () => {
    for (const s of [MARKET_STATUS.ACTIVE, MARKET_STATUS.CLOSED, MARKET_STATUS.PENDING_RESOLUTION, MARKET_STATUS.PENDING_FINALIZATION]) {
      const c = closedPanelCopy(s);
      expect(c.title).toBe('Trading closed');
      expect(c.heading).toBe('Waiting for the result');
      expect(c.body).toMatch(/Resolve tab/);
    }
  });

  it('says a disputed market waits for the committee', () => {
    expect(closedPanelCopy(MARKET_STATUS.DISPUTED).heading).toBe('Waiting for the committee');
  });

  it('names a resolved and a cancelled market, and where to collect', () => {
    expect(closedPanelCopy(MARKET_STATUS.RESOLVED)).toMatchObject({ title: 'Market resolved', heading: 'The result is in' });
    expect(closedPanelCopy(MARKET_STATUS.RESOLVED).body).toMatch(/Portfolio/);
    expect(closedPanelCopy(MARKET_STATUS.CANCELLED)).toMatchObject({ title: 'Market cancelled', heading: 'Positions are refunded' });
    expect(closedPanelCopy(MARKET_STATUS.CANCELLED).body).toMatch(/Portfolio/);
  });

  it('never calls a market expired', () => {
    for (const s of Object.values(MARKET_STATUS)) expect(JSON.stringify(closedPanelCopy(s))).not.toMatch(/xpired/);
  });
});
