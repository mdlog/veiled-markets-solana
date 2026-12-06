// The Launching section's data: which launches get a card (funding, listed, before their deadline, closing soonest
// first), what a card says (progress to the threshold, the opening odds Yes = Y / A, the time left, why it cannot open
// yet), and the reads (/v1/venue/launches?status=funding, one launch by id, null when there is none). Then the private
// actions on a fake engine: a pledge is one action per side (Yes first, the second once the pool shows the first), a
// withdrawal or an exit spends every launch unit of one side.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnedNote, PrivateSnapshot } from './engine';
import {
  AlreadyExistsError, claimLaunch, fundingLaunches, launchCard, launchHoldings, launchNote, pledgeLaunch, poolAfter, proposeLaunch, readFundingLaunches, readLaunch,
  type VenueLaunch,
} from './launches';
import { DataError } from './errors';
import { invalidateViews } from './rpc';

const engine = vi.hoisted(() => ({ kind: 'sdk' as 'sdk' | 'mock', sync: vi.fn(), launch: vi.fn() }));
vi.mock('./engine', async (importOriginal) => ({ ...(await importOriginal<typeof import('./engine')>()), getEngine: async () => engine }));
vi.mock('./private', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./private')>()),
  noteKeys: async () => ({ wallet: 'Wallet1111111111111111111111111111111111111' }),
  refreshNotes: async () => [],
}));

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

describe('proposeLaunch', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const req = { metadata_hash: '09'.repeat(32), close_ts: NOW + 3 * 86_400, resolution_deadline: NOW + 5 * 86_400, funding_deadline: NOW + 86_400, threshold: '100000000' };
  const refused = (status: number, code: string, details?: unknown) => vi.fn(async () => json({ error: { code, message: `${code} message`, ...(details ? { details } : {}) } }, status));
  beforeEach(() => invalidateViews());
  afterEach(() => vi.unstubAllGlobals());

  it('posts the terms to /v1/venue/launches and drops the cached launch reads, so the new one shows at once', async () => {
    const answer = { signature: 'Sig111', explorer: 'https://explorer.solana.com/tx/Sig111?cluster=devnet', market_id: '4009151831334233383', launch: 'L', market: 'M', status: 'confirmed', slot: 9 };
    vi.stubGlobal('fetch', vi.fn(async () => json(launch())));
    await readLaunch('4009151831334233383');
    const fetchMock = vi.fn(async (_u: unknown, _i?: RequestInit) => json(answer, 201));
    vi.stubGlobal('fetch', fetchMock);
    expect(await proposeLaunch(req)).toEqual(answer);
    const [u, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(u), 'http://x').pathname).toBe('/v1/venue/launches');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(req);
    // The cached read is gone: the next read asks again.
    const again = vi.fn(async () => json(launch()));
    vi.stubGlobal('fetch', again);
    await readLaunch('4009151831334233383');
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('a launch or a market of this text already: named, with its id to link to', async () => {
    vi.stubGlobal('fetch', refused(409, 'launch_exists', { market_id: '42', launch: 'L' }));
    const e1 = await proposeLaunch(req).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(AlreadyExistsError);
    expect(e1).toMatchObject({ kind: 'launch', marketId: '42' });
    vi.stubGlobal('fetch', refused(409, 'launch_in_progress', { market_id: '42', launch: 'L' }));
    expect(await proposeLaunch(req).catch((e: unknown) => e)).toMatchObject({ kind: 'launch', marketId: '42' });
    vi.stubGlobal('fetch', refused(409, 'market_exists', { market_id: '43', market: 'M' }));
    expect(await proposeLaunch(req).catch((e: unknown) => e)).toMatchObject({ kind: 'market', marketId: '43' });
  });

  it('every other refusal in plain words: the known codes, then the relayer for the rest', async () => {
    const cases: [number, string, string, RegExp][] = [
      [400, 'bad_launch_times', 'relayer-refused', /funding window/],
      [400, 'bad_launch_threshold', 'relayer-refused', /funding target/],
      [400, 'metadata_not_checked', 'relayer-refused', /market standards/],
      [403, 'market_hidden', 'market-unlisted', /does not offer this market/],
      [429, 'launch_rate_limited', 'rate-limited', /last hour/],
      [429, 'launch_budget_exhausted', 'rate-limited', /in a day/],
      [503, 'launch_proposals_disabled', 'relayer-down', /turned off/],
      [422, 'simulation_failed', 'relayer-refused', /would not propose/],
      [503, 'venue_not_initialized', 'relayer-down', /cannot propose launches right now/],
    ];
    for (const [status, code, kind, words] of cases) {
      vi.stubGlobal('fetch', refused(status, code));
      const e = (await proposeLaunch(req).catch((x: unknown) => x)) as DataError;
      expect(e, code).toBeInstanceOf(DataError);
      expect(e.code, code).toBe(kind);
      expect(e.message, code).toMatch(words);
    }
  });
});

describe('private actions', () => {
  const note = (o: Partial<OwnedNote>): OwnedNote => ({ kind: 1, asset: 1n, sub: 0, amount: 0n, status: 'unspent', index: 0, tree: 0, action: 0, market: null, t: 0, ...o }) as OwnedNote;
  const snap = (notes: OwnedNote[]): PrivateSnapshot => ({ notes, balance: 0n, positions: [], history: [], leafCount: 0, trees: [], treeCount: 1, syncedAt: 0 }) as unknown as PrivateSnapshot;
  const result = (sig: string) => ({ signature: sig, signer: 'relayer', simulated: false, footprint: [], fees: 48_800n });
  const before = snap([note({ amount: 100_000_000n, index: 0 })]);
  // After the first part: its input spent, a launch note and the change minted.
  const after = snap([note({ amount: 100_000_000n, index: 0, status: 'spent' }), note({ kind: 4, asset: 4009151831334233383n, sub: 1, amount: 10_000_000n, index: 2 }), note({ amount: 89_951_200n, index: 3 })]);
  const live = () => launch({ funding_deadline: Math.floor(Date.now() / 1000) + 86_400 });

  beforeEach(() => {
    engine.kind = 'sdk';
    engine.sync.mockReset();
    engine.launch.mockReset();
  });

  it('a split is two private actions on the Launch, Yes first, the second on the pool the first left', async () => {
    engine.sync.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    engine.launch.mockResolvedValueOnce(result('sigYes')).mockResolvedValueOnce(result('sigNo'));
    const parts: unknown[] = [];
    const o = await pledgeLaunch({ launch: live(), yes: 10_000_000n, no: 30_000_000n, fee: 48_800n, onPart: (...a) => parts.push(a) });
    expect(parts).toEqual([[0, 2, 1, 10_000_000n], [1, 2, 2, 30_000_000n]]);
    expect(engine.launch).toHaveBeenCalledTimes(2);
    const [first, second] = engine.launch.mock.calls.map((c) => c[0]);
    expect(first).toMatchObject({ action: 'pledge', side: 1, amount: 10_000_000n, fee: 48_800n, snapshot: before, launch: { marketId: '4009151831334233383', address: 'LaunchPda11111111111111111111111111111111111', market: 'MarketPda11111111111111111111111111111111111', labels: ['Yes', 'No'] } });
    expect(second).toMatchObject({ action: 'pledge', side: 2, amount: 30_000_000n, snapshot: after });
    expect(o.done.map((d) => [d.side, d.amount, d.result.signature])).toEqual([[1, 10_000_000n, 'sigYes'], [2, 30_000_000n, 'sigNo']]);
    expect(o.failed).toBeNull();
  });

  it('one side is one action; a first part that fails throws (nothing was spent)', async () => {
    engine.sync.mockResolvedValue(before);
    engine.launch.mockResolvedValueOnce(result('sigNo'));
    const o = await pledgeLaunch({ launch: live(), yes: 0n, no: 25_000_000n });
    expect(engine.launch).toHaveBeenCalledTimes(1);
    expect(o.done).toHaveLength(1);
    engine.launch.mockRejectedValueOnce(new Error('proof failed'));
    await expect(pledgeLaunch({ launch: live(), yes: 5_000_000n, no: 5_000_000n })).rejects.toThrow('proof failed');
  });

  it('a second part that fails comes back beside the first, which went through', async () => {
    engine.sync.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    engine.launch.mockResolvedValueOnce(result('sigYes')).mockRejectedValueOnce(new Error('relayer busy'));
    const o = await pledgeLaunch({ launch: live(), yes: 10_000_000n, no: 30_000_000n });
    expect(o.done.map((d) => d.side)).toEqual([1]);
    expect(o.failed).toMatchObject({ side: 2, amount: 30_000_000n, error: expect.objectContaining({ message: 'relayer busy' }) });
  });

  it('refuses before any proof: under 1 USDC a side, a closed launch, the demo pool', async () => {
    await expect(pledgeLaunch({ launch: live(), yes: 500_000n, no: 0n })).rejects.toMatchObject({ message: 'A pledge is at least 1.00 USDC.' });
    await expect(pledgeLaunch({ launch: launch({ status: 'graduated' }), yes: 5_000_000n, no: 0n })).rejects.toMatchObject({ message: expect.stringMatching(/opened its market/) });
    engine.kind = 'mock';
    await expect(pledgeLaunch({ launch: live(), yes: 5_000_000n, no: 0n })).rejects.toMatchObject({ message: 'Launches are not in the demo pool.' });
    expect(engine.launch).not.toHaveBeenCalled();
  });

  it('waits for the pool to show the first part, up to its timeout', async () => {
    engine.sync.mockResolvedValue(before);
    await expect(poolAfter(engine as never, { wallet: 'w' } as never, before, { timeoutMs: 0, pollMs: 0 })).rejects.toMatchObject({ detail: expect.stringMatching(/first part went through/) });
    engine.sync.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    expect(await poolAfter(engine as never, { wallet: 'w' } as never, before, { timeoutMs: 1_000, pollMs: 0 })).toBe(after);
  });

  it('withdraws or exits every unit this wallet holds on one side, on the right venue account', async () => {
    const held = snap([
      note({ kind: 4, asset: 4009151831334233383n, sub: 1, amount: 10_000_000n }),
      note({ kind: 4, asset: 4009151831334233383n, sub: 1, amount: 30_000_000n, index: 4 }),
      note({ kind: 4, asset: 4009151831334233383n, sub: 2, amount: 7_000_000n, index: 6 }),
      note({ kind: 4, asset: 4009151831334233383n, sub: 1, amount: 5_000_000n, index: 8, status: 'spent' }),
      note({ kind: 4, asset: 77n, sub: 1, amount: 9_000_000n, index: 10 }),
    ]);
    expect(launchHoldings(held.notes, '4009151831334233383')).toEqual([40_000_000n, 7_000_000n]);
    engine.sync.mockResolvedValue(held);
    engine.launch.mockResolvedValue(result('sigW'));
    const w = await claimLaunch({ launch: live(), action: 'withdraw', side: 1 });
    expect(w.units).toBe(40_000_000n);
    expect(engine.launch.mock.calls[0]?.[0]).toMatchObject({ action: 'withdraw', side: 1, amount: 40_000_000n });
    await claimLaunch({ launch: launch({ status: 'graduated' }), action: 'exit', side: 2 });
    expect(engine.launch.mock.calls[1]?.[0]).toMatchObject({ action: 'exit', side: 2, amount: 7_000_000n });
    await expect(claimLaunch({ launch: launch({ status: 'graduated' }), action: 'withdraw', side: 1 })).rejects.toMatchObject({ message: expect.stringMatching(/no longer withdraw/) });
    await expect(claimLaunch({ launch: live(), action: 'exit', side: 1 })).rejects.toMatchObject({ message: expect.stringMatching(/withdraw instead/) });
    engine.sync.mockResolvedValue(snap([]));
    await expect(claimLaunch({ launch: live(), action: 'withdraw', side: 2 })).rejects.toMatchObject({ code: 'insufficient-balance' });
  });
});
