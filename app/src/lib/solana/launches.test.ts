// The Launching section's data: which launches get a card (funding, listed, before their deadline, closing soonest
// first), what a card says (progress to the threshold, the opening odds Yes = Y / A, the time left, why it cannot open
// yet), what a pledge row says by its launch's state, and the reads (/v1/venue/launches?status=funding, one launch
// by id, null when there is none).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fundingLaunches, launchCard, launchNote, pledgeState, readFundingLaunches, readLaunch, type VenueLaunch } from './launches';
import { invalidateViews } from './rpc';

const NOW = 1_765_000_000;
const U = 1_000_000;

/** The worked example of LAUNCH-DESIGN §2.3: 50 Yes + 55 No of a 100 threshold, a day to go. */
const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'LaunchPda11111111111111111111111111111111111',
  market_id: '4009151831334233383',
  market: 'MarketPda11111111111111111111111111111111111',
  status: 'funding',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: { question: 'Will the launch open its market?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  standards: { status: 'passed', checked_at: NOW - 100 },
  pledged_yes: String(50 * U),
  pledged_no: String(55 * U),
  pledged: String(105 * U),
  threshold: String(100 * U),
  progress_bps: 10_000,
  open_yes_bps: 4_761,
  pledge_count: 4,
  close_ts: NOW + 3 * 86_400,
  resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400,
  created_at: NOW - 3_600,
  graduated_at: null,
  launch_fee: '0',
  proposer: '11111111111111111111111111111111',
  can_graduate: true,
  graduate_reason: null,
  graduate_needed: null,
  graduate_side: null,
  market_url: null,
  ...o,
});

describe('launchCard', () => {
  it('the worked example: the threshold met, opening at 47.6 % Yes, a day left, ready to open', () => {
    const c = launchCard(launch(), NOW);
    expect(c).toMatchObject({
      id: '4009151831334233383', question: 'Will the launch open its market?', labels: ['Yes', 'No'],
      pledged: 105_000_000n, threshold: 100_000_000n, progress: 100, pledgeCount: 4, timeLeft: '1d 0h left', ready: true,
      note: 'Threshold met: ready to open its market',
    });
    expect(c.yes).toBeCloseTo(0.4761, 4);
  });

  it('progress below the threshold, the amount to go, the odds the pledges so far imply', () => {
    const c = launchCard(launch({ pledged_yes: String(10 * U), pledged_no: String(20 * U), pledged: String(30 * U), can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: String(70 * U) }), NOW);
    expect(c.progress).toBe(30);
    expect(c.yes).toBeCloseTo(0.3333, 4);
    expect(c.note).toBe('70.00 USDC to go');
    expect(c.ready).toBe(false);
  });

  it('no pledges yet: no odds; the time left in hours and minutes near the deadline', () => {
    const c = launchCard(launch({ pledged_yes: '0', pledged_no: '0', pledged: '0', funding_deadline: NOW + 2 * 3_600 + 5 * 60 }), NOW);
    expect(c.yes).toBeNull();
    expect(c.progress).toBe(0);
    expect(c.timeLeft).toBe('2h 5m left');
    expect(launchCard(launch({ funding_deadline: NOW }), NOW).timeLeft).toBe('Funding closed');
  });

  it('the text\'s own outcome labels, and a launch with no stored text named by its id', () => {
    const md = { question: 'Who wins the final?', outcomeLabels: ['Home', 'Away'], description: '', category: 1, resolutionSource: '' };
    expect(launchCard(launch({ metadata: md }), NOW).labels).toEqual(['Home', 'Away']);
    const bare = launchCard(launch({ metadata: null }), NOW);
    expect(bare.question).toBe('Launch #4009151831334233383');
    expect(bare.labels).toEqual(['Yes', 'No']);
  });
});

describe('launchNote', () => {
  const labels: [string, string] = ['Yes', 'No'];
  it('says why a launch cannot open its market yet', () => {
    const no = (o: Partial<VenueLaunch>) => launchNote(launch({ can_graduate: false, ...o }), labels);
    expect(no({ graduate_reason: 'side_below_min', graduate_side: 2, graduate_needed: '1052632' })).toBe('No needs 1.05 USDC more: each side needs at least 5%');
    expect(no({ graduate_reason: 'side_below_min', graduate_side: 1, graduate_needed: String(2 * U) })).toBe('Yes needs 2.00 USDC more: each side needs at least 5%');
    expect(no({ graduate_reason: 'funding_closed' })).toBe('Funding closed');
    expect(no({ graduate_reason: 'paused' })).toBe('Launches are paused');
    expect(no({ graduate_reason: 'market_exists' })).toBe('A market with this question already exists');
    expect(no({ graduate_reason: 'not_funding' })).toBe('Not funding');
  });
});

describe('fundingLaunches', () => {
  it('keeps listed launches still funding before their deadline, closing soonest first', () => {
    const ls = [
      launch({ market_id: '1', funding_deadline: NOW + 900 }),
      launch({ market_id: '2', funding_deadline: NOW + 100 }),
      launch({ market_id: '3', status: 'graduated' }),
      launch({ market_id: '4', status: 'expired', funding_deadline: NOW - 1 }),
      launch({ market_id: '5', listed: false }),
      launch({ market_id: '6', funding_deadline: NOW }),
      launch({ market_id: '7', funding_deadline: NOW + 100 }),
    ];
    expect(fundingLaunches(ls, NOW).map((l) => l.market_id)).toEqual(['2', '7', '1']);
    expect(fundingLaunches([], NOW)).toEqual([]);
  });
});

describe('pledgeState', () => {
  it('withdrawable in full while funding, past the deadline or cancelled; paid out through the market once it opened', () => {
    expect(pledgeState(launch({ progress_bps: 3_050 }))).toEqual({
      text: 'Funding: 30% of its 100.00 USDC threshold pledged. Withdrawable in full until its market opens. Withdrawals and exits are script-driven in this version.',
      withdrawable: true,
    });
    expect(pledgeState(launch({ status: 'expired' }))).toMatchObject({ withdrawable: true, text: expect.stringContaining('Funding closed below its threshold') });
    expect(pledgeState(launch({ status: 'cancelled' }))).toMatchObject({ withdrawable: true, text: expect.stringContaining('cancelled') });
    expect(pledgeState(launch({ status: 'graduated' }))).toMatchObject({ withdrawable: false, text: expect.stringContaining('Its market is open') });
    expect(pledgeState(null)).toMatchObject({ withdrawable: false, text: expect.stringContaining('Launch pledge') });
  });
});

describe('reads', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  beforeEach(() => invalidateViews());
  afterEach(() => vi.unstubAllGlobals());

  it('asks /v1/venue/launches for the funding launches, one page of 200, and caches it', async () => {
    const fetchMock = vi.fn(async () => json({ updated_at: NOW, count: 1, offset: 0, limit: 200, launches: [launch()] }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await readFundingLaunches()).map((l) => l.market_id)).toEqual(['4009151831334233383']);
    await readFundingLaunches();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), 'http://x');
    expect(url.pathname).toBe('/v1/venue/launches');
    expect(url.searchParams.get('status')).toBe('funding');
    expect(url.searchParams.get('limit')).toBe('200');
  });

  it('one launch by id; null when the API has none there', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(launch())));
    expect((await readLaunch('4009151831334233383'))?.status).toBe('funding');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'launch_not_found', message: 'No launch at that address.' } }, 404)));
    expect(await readLaunch('1234')).toBeNull();
  });
});
