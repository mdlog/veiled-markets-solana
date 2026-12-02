// The Aleo-REST shim: old mapping reads are answered from the Solana API, venue mappings answer absent.
import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({
  readConfig: async () => ({ depositsPaused: true }),
  marketSummary: async (address: string) => ({
    address, market_id: '7', name: 'Q?', authority: 'Auth1111111111111111111111111111111111111', yes_mint: 'y', no_mint: 'n', vault: 'v',
    start_ts: 400, end_ts: 800, status: 'live', resolved: false, winning_side: 0, price_yes: 0.5, price_no: 0.5,
    liquidity: '123', pool_value: 1, seconds_left: 1, tradable: true, registered: true, curated: true, listed: true, buy_cap: null,
  }),
}));

import { aleoMappingValue, aleoHeight, answerAleoRest } from './aleo-rest';

describe('aleo-rest shim mappings', () => {
  it('answers height as unix seconds / 4', async () => {
    const h = await aleoHeight();
    expect(Math.abs(h - Math.floor(Date.now() / 1000 / 4))).toBeLessThanOrEqual(2);
  });

  it('answers governance pause and market structs, and null for venue mappings', async () => {
    expect(await aleoMappingValue('prog', 'governance_values', '6field')).toBe('1u128');
    const market = await aleoMappingValue('prog', 'markets', 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
    expect(market).toContain('num_outcomes: 2u8');
    expect(market).toContain('token_type: 3u8');
    expect(await aleoMappingValue('prog', 'vote_tallies', '7field')).toBeNull();
  });

  it('answers REST paths and 404s unknown ones', async () => {
    const ok = await answerAleoRest('/latest/height');
    expect(ok.status).toBe(200);
    expect(typeof (await ok.json())).toBe('number');
    expect((await answerAleoRest('/nope')).status).toBe(404);
  });
});
