// API mapping: wire responses from @veiled/sdk become the domain shapes the UI reads.
import { describe, expect, it, vi } from 'vitest';
import { adaptConfig, adaptMarketDetail, adaptQuote, adaptRadarMarket } from './api';

// Wire fixtures are the minimal SDK shapes these adapters read; cast through unknown (no `any`).
const wire = <T,>(v: unknown): T => v as T;

describe('adaptConfig', () => {
  it('maps fees, caps and the pause flag, capping the relayer fee', () => {
    const cfg = adaptConfig(wire({
      program_id: 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i', cluster: 'devnet', usdc_mint: 'mint', pmamm_program: 'pm',
      fees: { min_fee: '100', max_fee: '9000000' }, relayer: { min_fee: '50', fee_account: 'feeacct', enabled: true, paused: false },
      caps: { max_deposit: '1000', wallet_cap_24h: '2000', tvl_cap: '3000', tvl: '400', max_buy_bps: 1000 },
      deposits_paused: true, deployed: true, alts: [],
    }));
    expect(cfg.programId).toBe('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
    expect(cfg.minFee).toBe(100);
    expect(cfg.maxFee).toBe(1_000_000);
    expect(cfg.depositsPaused).toBe(true);
    expect(cfg.configTimelockSec).toBe(600);
    // An API without `pending_change` leaves the scheduled change unknown (not "none").
    expect(cfg).not.toHaveProperty('scheduledChange');
  });

  it('maps the timelocked change (`pending_change`) to the values that change, or null when none', () => {
    const base = { cluster: 'devnet', fees: { min_fee: '10000', max_fee: '200000' }, relayer: { min_fee: '10000', enabled: true, paused: false }, deployed: true };
    const change = adaptConfig(wire({
      ...base,
      pending_change: { eta: 1_796_300_000, min_fee: null, max_fee: '500000', screening_signer: 'FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6', attestation_max_ttl: null },
    })).scheduledChange;
    expect(change).toEqual({ eta: 1_796_300_000, maxFee: 500_000, screeningSigner: 'FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6' });
    expect(adaptConfig(wire({ ...base, pending_change: null })).scheduledChange).toBeNull();
  });
});

describe('adaptMarketDetail', () => {
  it('maps the market, history and swap sides', () => {
    const d = adaptMarketDetail(wire({
      market: { address: 'addr', market_id: '7', name: 'Q?', authority: 'auth', yes_mint: 'y', no_mint: 'n', vault: 'v', start_ts: 1, end_ts: 2, status: 'live', resolved: false, winning_side: 0, price_yes: 0.4, liquidity: '10', pool_value: 10, tradable: true, registered: true, curated: true },
      history: [{ ts: 5, price_yes: 0.5 }],
      swaps: [{ signature: 'sig', direction: 'UsdcToYes', amount_in: '100', amount_out: '200', trader: 'tr' }],
    }));
    expect(d.market.price_yes).toBe(0.4);
    expect(d.market.listed).toBe(true);
    expect(d.history).toEqual([{ ts: 5, price_yes: 0.5 }]);
    expect(d.swaps[0].signature).toBe('sig');
  });
});

describe('adaptQuote and adaptRadarMarket', () => {
  it('maps quote fees and radar holders by side', () => {
    const q = adaptQuote(wire({ action: 'buy', amount: '100', expected_output: '200', pmamm_fee: '2', relayer_fee: '3', min_output: '190', avg_price: 0.5, price_before: 0.4, price_after: 0.42 }), 'mkt', 'yes');
    expect(q.out).toBe(200);
    expect(q.poolFee).toBe(2);
    expect(q.relayerFee).toBe(3);
    const r = adaptRadarMarket(wire({ market: 'mkt', updated_at: 9, holders: [
      { owner: 'a', side: 1, amount: '5' }, { owner: 'a', side: 2, amount: '7' }, { owner: 'b', side: 1, amount: '3', label: 'veiled_pool' },
    ] }));
    expect(r.holders[0]).toMatchObject({ owner: 'a', yes: 5, no: 7 });
    expect(r.holders.find((h) => h.owner === 'b')?.label).toBe('veiled-pool');
  });
});

describe('toDataError names the venue quote refusals', () => {
  it('below_min_liquidity says the minimum counts after the fee, not "the API answered 400"', async () => {
    const { toDataError } = await import('./api');
    const { ApiClientError } = await import('@veiled/sdk/api/client');
    const e = toDataError(new ApiClientError(400, 'below_min_liquidity', 'liquidity must be at least 10000000 micro-USDC'), '/v1/quote');
    expect(e.message).toMatch(/after the relayer fee/);
    expect(e.message).not.toMatch(/answered 400/);
  });
});

describe('toDataError names the launch refusals', () => {
  it('each launch code reads as a plain sentence, and the next step says nothing was spent', async () => {
    const { toDataError } = await import('./api');
    const { explainError } = await import('./errors');
    const { ApiClientError } = await import('@veiled/sdk/api/client');
    const codes = [
      'venue_paused', 'launch_hidden', 'launch_not_funding', 'launch_funding_closed', 'below_min_pledge', 'launch_graduated', 'launch_overclaim',
      'launch_exit_too_early', 'launch_exit_refused', 'not_a_launch', 'metadata_unknown', 'metadata_outcome_mismatch', 'not_a_turbo_round', 'round_not_found',
    ];
    for (const code of codes) {
      const x = explainError(toDataError(new ApiClientError(400, code, `${code} (server words)`), '/v1/relay'));
      expect(x.title, code).toMatch(/^[A-Z][^!]*\.$/);
      expect(x.title, code).not.toMatch(/answered 400|launch_|_/);
      expect(x.next, code).toMatch(/^Nothing was spent\./);
      expect(x.detail, code).toBeUndefined();
    }
    const x = explainError(toDataError(new ApiClientError(400, 'below_min_pledge', 'pledge below 1000000'), '/v1/quote'));
    expect(x).toMatchObject({ title: 'Each side of a pledge must be at least 1 USDC.', next: 'Nothing was spent. Pledge more, or put the whole pledge on one side.' });
  });

  it('codes the venue shares keep the server words as the detail', async () => {
    const { toDataError } = await import('./api');
    const { ApiClientError } = await import('@veiled/sdk/api/client');
    expect(toDataError(new ApiClientError(400, 'proceeds_below_fee', 'out 100 <= fee 48800'), '/v1/relay').detail).toBe('out 100 <= fee 48800');
  });
});

describe('toDataError and the market standards (POST /v1/venue/metadata)', () => {
  const violated = [{ id: 'S1', title: 'Death, injury or health of a named person', why: 'It asks whether a named singer dies before 2027.' }];

  it('breaks_market_standards keeps the violated standards; standards_unavailable says nothing was spent', async () => {
    const { toDataError } = await import('./api');
    const { ApiClientError } = await import('@veiled/sdk/api/client');
    const { MarketStandardsError, STANDARDS_UNAVAILABLE } = await import('../market-standards');
    const message = 'This market breaks the market standards: S1 Death, injury or health of a named person.';
    const e = toDataError(new ApiClientError(422, 'breaks_market_standards', message, { violated }), '/v1/venue/metadata');
    expect(e).toBeInstanceOf(MarketStandardsError);
    expect(e.code).toBe('breaks-standards');
    expect((e as InstanceType<typeof MarketStandardsError>).violated).toEqual(violated);
    expect(e.message).toBe(message);
    // No details it can read: the server's sentence stands, with an empty list.
    const bare = toDataError(new ApiClientError(422, 'breaks_market_standards', 'This market breaks the market standards: S9 Something new.'), '/v1/venue/metadata');
    expect((bare as InstanceType<typeof MarketStandardsError>).violated).toEqual([]);
    expect(bare.message).toBe('This market breaks the market standards: S9 Something new.');

    const down = toDataError(new ApiClientError(503, 'standards_unavailable', 'the standards check did not answer'), '/v1/venue/metadata');
    expect(down.code).toBe('standards-unavailable');
    expect(down.message).toBe(STANDARDS_UNAVAILABLE);
    expect(down.message).toBe('The market standards check is unavailable right now. Nothing was spent. Try again in a minute.');

    // The relayer's refusal of a MKT_CREATE whose metadata never passed the check.
    const unchecked = toDataError(new ApiClientError(400, 'metadata_not_checked', "Post this market's metadata to /v1/venue/metadata first; it must pass the market standards."), '/v1/relay');
    expect(unchecked.code).toBe('relayer-refused');
    expect(unchecked.message).toMatch(/has not passed the market standards check.*Nothing was spent/);
  });

  it("postVenueMetadata reads the API's error envelope into MarketStandardsError", async () => {
    const { postVenueMetadata } = await import('./venue');
    const { MarketStandardsError } = await import('../market-standards');
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ error: { code: 'breaks_market_standards', message: 'This market breaks the market standards: S1 Death, injury or health of a named person.', details: { violated } } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const metadata = { question: 'Will a named singer die before 2027?', outcomeLabels: ['Yes', 'No'], description: 'x', category: 4, resolutionSource: 'https://example.com/' };
      const e = await postVenueMetadata(metadata).then(() => null, (err: unknown) => err);
      expect(e).toBeInstanceOf(MarketStandardsError);
      expect((e as InstanceType<typeof MarketStandardsError>).violated).toEqual(violated);
      expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/v1\/venue\/metadata$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
