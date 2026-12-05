// The market lists offer only listed venue markets: a market created on chain without its text posted to the API
// (so never checked against the market standards) is asked away with `listed=true`, not shown as "Venue market #id".
// The places that name a market a wallet already holds still get every market.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateVenue, listVenueMarkets } from './venue';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const page = { updated_at: 0, count: 0, offset: 0, limit: 200, markets: [] };

beforeEach(() => invalidateVenue());
afterEach(() => vi.unstubAllGlobals());

const queryOf = (fetchMock: ReturnType<typeof vi.fn>) => new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), 'http://x').searchParams;

describe('listVenueMarkets', () => {
  it('asks the API for listed markets only by default', async () => {
    const fetchMock = vi.fn(async () => json(page));
    vi.stubGlobal('fetch', fetchMock);
    await listVenueMarkets({ phase: 'trading' });
    const q = queryOf(fetchMock);
    expect(q.get('listed')).toBe('true');
    expect(q.get('phase')).toBe('trading');
    expect(q.has('include_hidden')).toBe(false);
  });

  it('includeHidden and includeUnlisted drop the listed filter, for markets a wallet already holds', async () => {
    let fetchMock = vi.fn(async () => json(page));
    vi.stubGlobal('fetch', fetchMock);
    await listVenueMarkets({ includeHidden: true });
    expect(queryOf(fetchMock).has('listed')).toBe(false);
    expect(queryOf(fetchMock).get('include_hidden')).toBe('true');

    fetchMock = vi.fn(async () => json(page));
    vi.stubGlobal('fetch', fetchMock);
    await listVenueMarkets({ includeUnlisted: true });
    expect(queryOf(fetchMock).has('listed')).toBe(false);
    expect(queryOf(fetchMock).has('include_hidden')).toBe(false);
  });

  it('caches the listed and the full list apart', async () => {
    const fetchMock = vi.fn(async () => json(page));
    vi.stubGlobal('fetch', fetchMock);
    await listVenueMarkets();
    await listVenueMarkets({ includeUnlisted: true });
    await listVenueMarkets();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
