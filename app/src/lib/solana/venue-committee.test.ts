// The committee desk reads the committee from /v1/config `venue` (its members included): one request, no market.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateVenue, readVenueCommittee } from './venue';

const MEMBERS = ['Ef4ZeQPd2qjbEoU2rwmzFbgLz2tRihRdbeUW3QDLA1Sg', 'CK8dvsDWbUXTX4g3UHcwY9x2eAkTMsp5vUTTBFooZH1X', 'CfWssfihFd9Rfj1BbKqqr3fGJcZEcmAYxqoLbpAmBKzW'];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => invalidateVenue());
afterEach(() => vi.unstubAllGlobals());

describe('readVenueCommittee', () => {
  it('reads the members and quorum from /v1/config, and asks for no market', async () => {
    const fetchMock = vi.fn(async () => json({ venue: { committee: { size: 3, quorum: 2, members: MEMBERS } } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await readVenueCommittee()).toEqual({ members: MEMBERS, quorum: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/\/v1\/config$/);
  });

  it('is null before a committee is set, or with the venue off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ venue: { committee: null } })));
    expect(await readVenueCommittee()).toBeNull();
    invalidateVenue();
    vi.stubGlobal('fetch', vi.fn(async () => json({ venue: null })));
    expect(await readVenueCommittee()).toBeNull();
  });
});
