// GET /v1/venue/launches and /v1/venue/launches/:id (LAUNCH-DESIGN §5, minimal cut: read only), through Fastify's
// inject over a fake cluster holding Launch accounts written field by field: the view fields, the status and its
// filter, the listing rules (a stored Yes/No text, passed where the standards are enforced, never a hidden id), the
// graduation gate with its reason, and the market link. Also §8 risk 2: a market born from a launch opens at its
// pledged odds in the price history, not at the even split the indexer writes for a creation.
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { marketIdFromMetadata, metadataBytes, metadataHash } from '../../../packages/sdk/src/venue/ids.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { launchMath, venueMath, type VenueLaunch, type VenueMetadata } from '../src/sdk.js';
import { hex } from '../src/util/bytes.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { program } from './helpers/program.js';
import { NOW as RNOW, USDC } from './helpers/relay-env.js';
import { configFields, launchedMarketFields, launchFields, makeVenueEnv, marketFields, venueProgram, type LaunchFields, type VenueEnv } from './helpers/venue-env.js';

afterAll(() => stopProofWorkers());

const U = 1_000_000n;
const NOW = Math.floor(Date.now() / 1000);
const doc = (question: string, labels = ['Yes', 'No']): VenueMetadata => ({
  question, outcomeLabels: labels, description: 'Resolves on the official announcement.', category: 3, resolutionSource: 'https://example.org/source',
});

/** One launch per case, each its own text (so its own market id), and whether its text is stored and checked. */
interface Seed {
  name: string;
  doc: VenueMetadata;
  fields: Partial<LaunchFields>;
  stored?: boolean;
  checked?: boolean;
}
const SEEDS: Seed[] = [
  // The worked example: 50 Yes + 55 No of a 100 threshold, a day to go: it can graduate now.
  { name: 'ready', doc: doc('Will the ready launch graduate?'), fields: { pledged: [50n * U, 55n * U], createdAt: NOW - 100 }, checked: true },
  { name: 'short', doc: doc('Will the short launch reach its threshold?'), fields: { pledged: [10n * U, 20n * U], pledgeCount: 2, createdAt: NOW - 200 } },
  { name: 'lopsided', doc: doc('Will the lopsided launch balance?'), fields: { pledged: [96n * U, 4n * U], createdAt: NOW - 300 } },
  { name: 'expired', doc: doc('Did the expired launch run out of time?'), fields: { fundingDeadline: NOW - 10, createdAt: NOW - 400 } },
  { name: 'graduated', doc: doc('Did the graduated launch open its market?'), fields: { status: 2, graduatedAt: NOW - 50, launchFee: 5_250_000n, createdAt: NOW - 500 } },
  { name: 'cancelled', doc: doc('Was the cancelled launch stopped?'), fields: { status: 3, createdAt: NOW - 600 } },
  { name: 'empty', doc: doc('Has anyone pledged to the empty launch?'), fields: { pledged: [0n, 0n], pledgeCount: 0, createdAt: NOW - 700 } },
  { name: 'unlisted', doc: doc('Is the unlisted launch stored anywhere?'), fields: { createdAt: NOW - 800 }, stored: false },
  { name: 'hidden', doc: doc('Is the hidden launch hidden?'), fields: { createdAt: NOW - 900 } },
  { name: 'three', doc: doc('Which of three wins the three-way launch?', ['A', 'B', 'C']), fields: { createdAt: NOW - 1_000 } },
  { name: 'taken', doc: doc('Did someone create the taken market directly?'), fields: { createdAt: NOW - 1_100 } },
];
const idOf = (name: string) => marketIdFromMetadata(SEEDS.find((x) => x.name === name)!.doc);
const launchOf = (name: string) => venueProgram.launchPda(idOf(name)).toBase58();

let env: VenueEnv;
let app: FastifyInstance;
let enforced: FastifyInstance;

const screening = () => new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
async function appWith(vars: Record<string, string>): Promise<FastifyInstance> {
  const config = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', ...vars });
  return buildApp({
    config, repo: env.repo, clusters: {}, screening: screening(), program, state: env.svc.opts.state, relayer: env.svc,
    venue: { program: venueProgram, state: env.venueState }, rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }), version: 'test',
  });
}

beforeAll(async () => {
  env = await makeVenueEnv({ now: () => Math.floor(Date.now() / 1000) });
  for (const s of SEEDS) {
    const hash = metadataHash(s.doc);
    const id = marketIdFromMetadata(s.doc);
    env.setLaunch(launchFields({ marketId: id, metadataHash: hash, fundingDeadline: NOW + 86_400, ...s.fields }));
    if (s.stored === false) continue;
    await env.repo.putVenueMetadata({
      hash: hex(hash), marketId: id.toString(), market: venueProgram.marketPda(id).toBase58(), body: new TextDecoder().decode(metadataBytes(s.doc)),
      category: s.doc.category, ...(s.checked ? { standardsCheckedAt: NOW - 1_000, standardsModel: 'test-model' } : {}),
    });
  }
  // The graduated launch's market, and an account at the market PDA of a launch someone MKT_CREATEd around.
  await env.setMarket(launchedMarketFields(50n * U, 55n * U, { id: idOf('graduated'), createdAt: NOW - 50 }));
  await env.setMarket(marketFields({ id: idOf('taken'), n: 2, reserves: [100n * U, 100n * U] }));
  app = await appWith({ VENUE_HIDDEN_MARKETS: idOf('hidden').toString() });
  enforced = await appWith({ MARKET_STANDARDS: 'enforce' });
});

afterAll(async () => {
  await app?.close();
  await enforced?.close();
});

const get = (url: string, on = app) => on.inject({ method: 'GET', url });
const list = async (q = '', on = app) => {
  const r = await get(`/v1/venue/launches${q}`, on);
  expect(r.statusCode).toBe(200);
  return r.json() as { count: number; offset: number; limit: number; launches: VenueLaunch[] };
};
const byName = (ls: VenueLaunch[], name: string) => ls.find((l) => l.market_id === idOf(name).toString());

describe('GET /v1/venue/launches', () => {
  it('lists the launches whose Yes/No text is stored and whose id is not hidden, newest first', async () => {
    const r = await list();
    expect(r.launches.map((l) => l.market_id)).toEqual(
      ['ready', 'short', 'lopsided', 'expired', 'graduated', 'cancelled', 'empty', 'taken'].map((n) => idOf(n).toString()),
    );
    expect(r).toMatchObject({ count: 8, offset: 0, limit: 50 });
    expect(r.launches.every((l) => l.listed)).toBe(true);
  });

  it('the view: pledges, progress, the opening odds Y/A, deadlines, the graduation gate', async () => {
    const ready = byName((await list()).launches, 'ready')!;
    const id = idOf('ready');
    expect(ready).toEqual({
      address: venueProgram.launchPda(id).toBase58(),
      market_id: id.toString(),
      market: venueProgram.marketPda(id).toBase58(),
      status: 'funding',
      listed: true,
      metadata_hash: hex(metadataHash(SEEDS[0]!.doc)),
      metadata: SEEDS[0]!.doc,
      standards: { status: 'passed', checked_at: NOW - 1_000 },
      pledged_yes: '50000000',
      pledged_no: '55000000',
      pledged: '105000000',
      threshold: '100000000',
      progress_bps: 10_000,
      open_yes_bps: 4_761,
      pledge_count: 4,
      close_ts: RNOW + 3 * 86_400,
      resolution_deadline: RNOW + 11 * 86_400,
      funding_deadline: NOW + 86_400,
      created_at: NOW - 100,
      graduated_at: null,
      launch_fee: '0',
      proposer: expect.any(String),
      can_graduate: true,
      graduate_reason: null,
      graduate_needed: null,
      graduate_side: null,
      market_url: null,
    });
  });

  it('why a launch cannot graduate: below the threshold, a side under 5 %, past the deadline, already done, a market in the way', async () => {
    const ls = (await list()).launches;
    expect(byName(ls, 'short')).toMatchObject({ status: 'funding', progress_bps: 3_000, open_yes_bps: 3_333, can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: '70000000', graduate_side: null });
    expect(byName(ls, 'lopsided')).toMatchObject({ can_graduate: false, graduate_reason: 'side_below_min', graduate_side: 2, graduate_needed: '1052632' });
    expect(byName(ls, 'expired')).toMatchObject({ status: 'expired', can_graduate: false, graduate_reason: 'funding_closed', market_url: null });
    expect(byName(ls, 'cancelled')).toMatchObject({ status: 'cancelled', graduate_reason: 'not_funding' });
    expect(byName(ls, 'empty')).toMatchObject({ pledged: '0', progress_bps: 0, open_yes_bps: null, graduate_reason: 'below_threshold', graduate_needed: '100000000' });
    expect(byName(ls, 'taken')).toMatchObject({ status: 'funding', can_graduate: false, graduate_reason: 'market_exists' });
    const g = byName(ls, 'graduated')!;
    expect(g).toMatchObject({ status: 'graduated', graduated_at: NOW - 50, launch_fee: '5250000', graduate_reason: 'not_funding' });
    expect(g.market_url).toBe(`/v1/venue/markets/${venueProgram.marketPda(idOf('graduated')).toBase58()}`);
  });

  it('filters by status and pages; refuses an unknown status', async () => {
    expect((await list('?status=funding')).launches.map((l) => l.market_id)).toEqual(['ready', 'short', 'lopsided', 'empty', 'taken'].map((n) => idOf(n).toString()));
    expect((await list('?status=expired')).launches.map((l) => l.market_id)).toEqual([idOf('expired').toString()]);
    expect((await list('?status=graduated')).count).toBe(1);
    expect((await list('?status=cancelled')).count).toBe(1);
    const page = await list('?offset=2&limit=2');
    expect(page).toMatchObject({ count: 8, offset: 2, limit: 2 });
    expect(page.launches.map((l) => l.market_id)).toEqual([idOf('lopsided').toString(), idOf('expired').toString()]);
    const bad = await get('/v1/venue/launches?status=open');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('bad_input');
  });

  it('with the market standards enforced, only a launch whose text passed is listed', async () => {
    const r = await list('', enforced);
    expect(r.launches.map((l) => l.market_id)).toEqual([idOf('ready').toString()]);
  });

  it('a paused creation stops graduation (pledges too): the reason says so', async () => {
    await env.setConfig(configFields({ paused: launchMath.PAUSE_CREATE }));
    try {
      expect(byName((await list()).launches, 'ready')).toMatchObject({ can_graduate: false, graduate_reason: 'paused' });
    } finally {
      await env.setConfig(configFields());
    }
  });
});

describe('GET /v1/venue/launches/:id', () => {
  it('by PDA or decimal market id; an unlisted or hidden launch is still served, marked unlisted', async () => {
    const a = await get(`/v1/venue/launches/${launchOf('ready')}`);
    expect(a.statusCode).toBe(200);
    const b = await get(`/v1/venue/launches/${idOf('ready')}`);
    expect(b.json()).toEqual(a.json());
    const unlisted = (await get(`/v1/venue/launches/${idOf('unlisted')}`)).json() as VenueLaunch;
    expect(unlisted).toMatchObject({ listed: false, metadata: null, standards: { status: 'unchecked', checked_at: null } });
    expect((await get(`/v1/venue/launches/${idOf('hidden')}`)).json()).toMatchObject({ listed: false });
    expect((await get(`/v1/venue/launches/${idOf('three')}`)).json()).toMatchObject({ listed: false, metadata: { outcomeLabels: ['A', 'B', 'C'] } });
    // The detail reads the market PDA itself: a launch whose market exists cannot graduate.
    expect((await get(`/v1/venue/launches/${idOf('taken')}`)).json()).toMatchObject({ graduate_reason: 'market_exists' });
  });

  it('404s: no launch there, a Market where a launch should be; 400 for a bad reference', async () => {
    const none = await get('/v1/venue/launches/1234');
    expect(none.statusCode).toBe(404);
    expect(none.json().error.code).toBe('launch_not_found');
    const market = await get(`/v1/venue/launches/${venueProgram.marketPda(idOf('graduated')).toBase58()}`);
    expect(market.statusCode).toBe(404);
    expect(market.json().error.code).toBe('not_a_launch');
    expect((await get('/v1/venue/launches/not-a-key')).statusCode).toBe(400);
  });
});

describe('§8 risk 2: a market born from a launch, in the market views', () => {
  const id = () => idOf('graduated');
  const market = () => venueProgram.marketPda(id()).toBase58();

  beforeAll(async () => {
    // The indexer saw both creations (MarketCreated: the graduation emits it as MKT_CREATE does) at even reserves.
    const plain = venueProgram.marketPda(9_191n).toBase58();
    await env.setMarket(marketFields({ id: 9_191n, n: 2, reserves: [100n * U, 100n * U], totalLp: 200n * U, marketCredits: 200n * U }));
    await env.repo.applyTx({
      signature: 'G1', slot: 70, blockTime: NOW - 50, finalized: true, leaves: [], roots: [], nullifiers: [], events: [], registered: [],
      venue: {
        events: [
          { name: 'MarketCreated', known: true, market: market(), data: {} },
          { name: 'MarketCreated', known: true, market: plain, data: {} },
        ],
        markets: [
          { market: market(), marketId: id().toString(), n: 2, metadataHash: hex(metadataHash(SEEDS[4]!.doc)), closeTs: NOW + 86_400, resolutionDeadline: NOW + 9 * 86_400, liquidity: '99750000', lp: '99750000' },
          { market: plain, marketId: '9191', n: 2, metadataHash: '00'.repeat(32), closeTs: NOW + 86_400, resolutionDeadline: NOW + 9 * 86_400, liquidity: '200000000', lp: '200000000' },
        ],
        trades: [],
        liquidity: [],
        outcomes: [],
      },
    });
  });

  it('the history opens at the pledged odds (47.6 % Yes), not 50/50; an ordinary market keeps its even opening', async () => {
    const h = (await get(`/v1/venue/markets/${market()}/history`)).json() as { n: number; points: { source: string; prices: number[] }[] };
    const g = launchMath.graduation(50n * U, 55n * U).market;
    const expected = venueMath.pricesBps(g.reserves, 2).map((b) => Number(b) / 10_000);
    expect(h.points[0]).toMatchObject({ source: 'create', prices: expected });
    expect(expected[0]).toBeCloseTo(0.4762, 3);
    const plain = (await get(`/v1/venue/markets/9191/history`)).json() as { points: { source: string; prices: number[] }[] };
    expect(plain.points[0]).toMatchObject({ source: 'create', prices: [0.5, 0.5] });
  });

  it('the summary and detail price the uneven reserves and show the pledgers\' shares and refund ledger', async () => {
    const d = (await get(`/v1/venue/markets/${market()}`)).json();
    expect(d.n).toBe(2);
    expect(d.prices[0]).toBeCloseTo(0.4762, 3);
    expect(d.prices[0] + d.prices[1]).toBeCloseTo(1, 3);
    expect(d).toMatchObject({
      reserves: ['52250000', '47500000'], collateral: '99750000', outcome_shares: ['47500000', '52250000'], trader_collateral: '49988094',
      refunds_owed: '49988094', founder_lp: '99750000',
    });
    const listed = ((await get('/v1/venue/markets?include_hidden=true')).json().markets as { market_id: string; prices: number[] }[]).find((m) => m.market_id === id().toString());
    expect(listed?.prices[0]).toBeCloseTo(0.4762, 3);
  });

  it('a quote on it uses the uneven pool: a Yes buy starts at 47.6 % and moves it up', async () => {
    const r = await get(`/v1/venue/quote?market=${id()}&action=buy&outcome=1&amount=1000000`);
    expect(r.statusCode).toBe(200);
    const q = r.json() as { prices_before: number[]; prices_after: number[]; out: string };
    expect(q.prices_before[0]).toBeCloseTo(0.4762, 3);
    expect(q.prices_after[0]).toBeGreaterThan(q.prices_before[0]!);
    expect(BigInt(q.out)).toBeGreaterThan(1_000_000n);
  });
});
