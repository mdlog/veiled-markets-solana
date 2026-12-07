// /v1/venue/* and the venue fields of /v1/config and /v1/quote, through Fastify's inject, over a fake cluster holding
// venue accounts encoded with the venue IDL coder. Quotes are checked against the SDK math twin
// (packages/sdk/src/venue/math.ts) called directly; metadata hashes against the SDK's metadataHash.
import type { AddressInfo } from 'node:net';
import { Keypair } from '@solana/web3.js';
import BN from 'bn.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { marketIdFromMetadata, metadataBytes, metadataHash, marketPda as sdkMarketPda } from '../../../packages/sdk/src/venue/ids.js';
import { ApiClientError, VeiledApi } from '../../../packages/sdk/src/api/index.js';
import * as math from '../../../packages/sdk/src/venue/math.js';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { evidencePotAddress } from '../src/sdk.js';
import { hex } from '../src/util/bytes.js';
import { METADATA_MAX_BYTES } from '../src/venue/metadata.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import { configFields, makeVenueEnv, MARKET, MARKET_ID, marketFields, venueProgram, type VenueEnv } from './helpers/venue-env.js';
import { encodePot, potFields } from './helpers/evidence-env.js';

afterAll(() => stopProofWorkers());

const ADMIN = 'venue-admin-token-0123456789';
const NOW = Math.floor(Date.now() / 1000);
const DOC = {
  question: 'Will the 2027 Ashes series be drawn?',
  outcomeLabels: ['England', 'Australia', 'Drawn'],
  description: 'Resolves on the official result.\nA series of five Tests.',
  category: 2,
  resolutionSource: 'https://example.org/ashes-2027',
};
const DOC_HASH = hex(metadataHash(DOC));
const SECOND = 77n;
const SECOND_PDA = venueProgram.marketPda(SECOND);

/** SECOND: resolved, 100 LP units; `raw` adds IDL fields (e.g. the founder LP tranche). */
const secondFields = (raw?: Record<string, unknown>) =>
  marketFields({
    id: SECOND, n: 2, status: 3, winner: 1, createdAt: NOW - 5_000, resolvedAt: NOW - 10_000, closeTs: NOW - 20_000,
    reserves: [50_000_000n, 150_000_000n], totalLp: 100_000_000n, outcomeShares: [40_000_000n, 0n], marketCredits: 140_000_000n,
    ...(raw ? { raw } : {}),
  });

let app: FastifyInstance;
let env: VenueEnv;
let baseDeps: AppDeps;

beforeAll(async () => {
  // The relayer's clock is the wall clock here (the markets' times are set from it).
  env = await makeVenueEnv({ now: () => Math.floor(Date.now() / 1000) });
  // Two live markets: MARKET (3 outcomes, active, described below) and SECOND (2 outcomes, resolved, never described).
  await env.setMarket(marketFields({ closeTs: NOW + 86_400, createdAt: NOW - 100, metadataHash: metadataHash(DOC), reserves: [120_000_000n, 90_000_000n, 90_000_000n] }));
  await env.setMarket(secondFields());
  const cfg = loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', ADMIN_TOKEN: ADMIN, RATE_METADATA_PER_MIN: '4' });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const deps: AppDeps = {
    config: cfg,
    repo: env.repo,
    clusters: {},
    screening,
    program,
    state: env.svc.opts.state,
    relayer: env.svc,
    venue: { program: venueProgram, state: env.venueState },
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'test',
  };
  baseDeps = deps;
  app = await buildApp(deps);
  // Two indexed trades on MARKET.
  await env.repo.applyTx({
    signature: 'T1', slot: 50, blockTime: NOW - 60, finalized: true, leaves: [], roots: [], nullifiers: [], events: [], registered: [],
    venue: {
      events: [{ name: 'MarketTraded', known: true, market: MARKET.toBase58(), data: {} }, { name: 'MarketTraded', known: true, market: MARKET.toBase58(), data: {} }],
      markets: [],
      trades: [
        { ord: 0, market: MARKET.toBase58(), outcome: 1, direction: 1, usdc: '20000000', shares: '50000000', reserves: ['120000000', '90000000', '90000000', '0'], feeProtocol: '200000', feeCreator: '200000', feeLp: '0' },
        { ord: 1, market: MARKET.toBase58(), outcome: 2, direction: 2, usdc: '1000000', shares: '3000000', reserves: ['1', '2', '3', '0'], feeProtocol: '10000', feeCreator: '10000', feeLp: '10000' },
      ],
      liquidity: [],
      outcomes: [],
    },
  });
});

afterAll(async () => {
  await app?.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });
const post = (url: string, body: unknown, ip = '10.0.0.1', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: body as object, remoteAddress: ip, headers });

describe('POST/GET /v1/venue/metadata', () => {
  it('stores the canonical JSON under the SDK hash, returns the market id and PDA; a re-POST is idempotent', async () => {
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(201);
    const id = marketIdFromMetadata(DOC);
    expect(r.json()).toEqual({ hash: DOC_HASH, market_id: id.toString(), market_pda: sdkMarketPda(id, venueProgram.programId).toBase58(), created: true, bytes: metadataBytes(DOC).length });
    // Same document, keys in another order: same canonical bytes, same hash, nothing new stored.
    const shuffled = { resolutionSource: DOC.resolutionSource, category: 2, outcomeLabels: DOC.outcomeLabels, description: DOC.description, question: DOC.question };
    const again = await post('/v1/venue/metadata', shuffled, '10.0.0.2');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ hash: DOC_HASH, created: false });

    const g = await get(`/v1/venue/metadata/${DOC_HASH}`);
    expect(g.statusCode).toBe(200);
    expect(g.json()).toMatchObject({ hash: DOC_HASH, market_id: id.toString(), metadata: DOC });
    expect((await get(`/v1/venue/metadata/0x${DOC_HASH.toUpperCase()}`)).json().hash).toBe(DOC_HASH);
    expect((await get(`/v1/venue/metadata/${'ab'.repeat(32)}`)).json().error.code).toBe('metadata_not_found');
    expect((await get('/v1/venue/metadata/xyz')).json().error.code).toBe('bad_input');
  });

  it(`bounds the canonical size (≤ ${METADATA_MAX_BYTES} B → 413) and validates every field`, async () => {
    // Under the field limits, over 4 KB once canonical (JSON escapes each control-free "\n" and quote).
    const big = { ...DOC, description: '"'.repeat(2_000), resolutionSource: '"'.repeat(500), question: 'Q'.repeat(300) };
    const r = await post('/v1/venue/metadata', big, '10.0.1.1');
    expect(r.statusCode).toBe(413);
    expect(r.json().error).toMatchObject({ code: 'metadata_too_large', details: { max_bytes: 4096 } });
    // Every request counts against the per-IP limit (4/min here), refused ones too: one client per case.
    let ip = 10;
    const bad = async (doc: unknown, field: string) => {
      const res = await post('/v1/venue/metadata', doc, `10.0.1.${ip++}`);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'bad_metadata', details: { field } });
    };
    await bad({ ...DOC, extra: 1 }, 'extra');
    await bad({ ...DOC, question: '' }, 'question');
    await bad({ ...DOC, question: ' padded' }, 'question');
    await bad({ ...DOC, question: 'line\nbreak' }, 'question');
    await bad({ ...DOC, outcomeLabels: ['Only'] }, 'outcomeLabels');
    await bad({ ...DOC, outcomeLabels: ['A', 'B', 'C', 'D', 'E'] }, 'outcomeLabels');
    await bad({ ...DOC, outcomeLabels: ['Yes', 'yes'] }, 'outcomeLabels[1]');
    await bad({ ...DOC, category: 9 }, 'category');
    await bad({ ...DOC, category: '2' }, 'category');
    await bad({ ...DOC, resolutionSource: undefined }, 'resolutionSource');
    await bad({ ...DOC, imageUrl: 'http://insecure.example/x.png' }, 'imageUrl');
    // decidesAt: one exact form (ISO 8601 UTC to the second), so every reader takes the same instant from it.
    await bad({ ...DOC, decidesAt: '2026-12-07T12:00Z' }, 'decidesAt');
    await bad({ ...DOC, decidesAt: '2026-12-07T13:00:00+01:00' }, 'decidesAt');
    await bad({ ...DOC, decidesAt: 1_796_644_800 }, 'decidesAt');
    await bad({ ...DOC, decidesAt: '2026-02-30T12:00:00Z' }, 'decidesAt');
    await bad({ ...DOC, description: 'é' }, 'description');
    const arr = await post('/v1/venue/metadata', [DOC], '10.0.1.2');
    expect(arr.statusCode).toBe(400);
    expect(arr.json().error.code).toBe('bad_metadata');
    // An optional https image is accepted (and hashed with the rest).
    const img = { ...DOC, imageUrl: 'https://example.org/a.png' };
    const ok = await post('/v1/venue/metadata', img, '10.0.1.3');
    expect(ok.statusCode).toBe(201);
    expect(ok.json().hash).toBe(hex(metadataHash(img)));
    // The earliest moment the result can be final is part of the document, so the market's hash binds it.
    const timed = { ...DOC, decidesAt: '2026-12-07T12:00:00Z' };
    const okTimed = await post('/v1/venue/metadata', timed, '10.0.1.4');
    expect(okTimed.statusCode).toBe(201);
    expect(okTimed.json().hash).toBe(hex(metadataHash(timed)));
    expect(okTimed.json().hash).not.toBe(DOC_HASH);
    expect((await get(`/v1/venue/metadata/${okTimed.json().hash}`)).json().metadata.decidesAt).toBe('2026-12-07T12:00:00Z');
  });

  it('is rate-limited per IP (RATE_METADATA_PER_MIN)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await post('/v1/venue/metadata', { ...DOC, question: `Q${i}?` }, '10.0.9.9')).statusCode);
    expect(codes).toEqual([201, 201, 201, 201, 429]);
    // Another client is not affected; reads are not counted.
    expect((await post('/v1/venue/metadata', { ...DOC, question: 'Other?' }, '10.0.9.10')).statusCode).toBe(201);
  });
});

describe('GET /v1/venue/markets and /v1/venue/markets/:id', () => {
  it('lists the live markets newest first, joined with metadata by hash: a market never described is unlisted', async () => {
    await post('/v1/venue/metadata', DOC, '10.0.2.1');
    const r = await get('/v1/venue/markets');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ count: 2, offset: 0, limit: 50 });
    expect(body.markets.map((m: { market: string }) => m.market)).toEqual([MARKET.toBase58(), SECOND_PDA.toBase58()]);
    const [a, b] = body.markets;
    expect(a).toMatchObject({ market_id: MARKET_ID.toString(), n: 3, status: 'active', winner: null, listed: true, metadata: DOC, metadata_hash: DOC_HASH, volume: '21000000' });
    expect(a.reserves).toEqual(['120000000', '90000000', '90000000']);
    expect(a.prices).toEqual(math.pricesBps([120_000_000n, 90_000_000n, 90_000_000n, 0n], 3).map((x) => Number(x) / 10_000));
    expect(b).toMatchObject({ market_id: '77', n: 2, status: 'resolved', winner: 1, listed: false, metadata: null, volume: '0' });
    expect(b.reserves).toHaveLength(2);
  });

  it('filters by status, category and listed; pages', async () => {
    const ids = async (qs: string) => (await get(`/v1/venue/markets?${qs}`)).json().markets.map((m: { market_id: string }) => m.market_id);
    expect(await ids('status=resolved')).toEqual(['77']);
    expect(await ids('status=active')).toEqual([MARKET_ID.toString()]);
    expect(await ids('category=2')).toEqual([MARKET_ID.toString()]);
    expect(await ids('category=3')).toEqual([]);
    expect(await ids('listed=false')).toEqual(['77']);
    expect(await ids('limit=1&offset=1')).toEqual(['77']);
    expect((await get('/v1/venue/markets?limit=1')).json()).toMatchObject({ count: 2, limit: 1 });
    expect((await get('/v1/venue/markets?status=open')).json().error.code).toBe('bad_input');
    expect((await get('/v1/venue/markets?listed=maybe')).json().error.code).toBe('bad_input');
  });

  it('leaves VENUE_HIDDEN_MARKETS out of the list unless include_hidden=true; a hidden market stays readable by id', async () => {
    const hiddenApp = await buildApp({
      ...baseDeps,
      config: loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', ADMIN_TOKEN: ADMIN, VENUE_HIDDEN_MARKETS: '77, 123' }),
    });
    try {
      const list = async (qs: string) => (await hiddenApp.inject({ method: 'GET', url: `/v1/venue/markets${qs}` })).json();
      expect((await list('')).markets.map((m: { market_id: string }) => m.market_id)).toEqual([MARKET_ID.toString()]);
      expect((await list('')).count).toBe(1);
      expect((await list('?include_hidden=true')).markets.map((m: { market_id: string }) => m.market_id)).toEqual([MARKET_ID.toString(), '77']);
      expect((await list('?include_hidden=false')).count).toBe(1);
      expect((await list('?include_hidden=yes')).error.code).toBe('bad_input');
      expect((await hiddenApp.inject({ method: 'GET', url: '/v1/venue/markets/77' })).json()).toMatchObject({ market_id: '77', status: 'resolved' });
    } finally {
      await hiddenApp.close();
    }
    expect(() => loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, VENUE_HIDDEN_MARKETS: '77,abc' })).toThrow(/VENUE_HIDDEN_MARKETS/);
  });

  it('serves one market by decimal id or PDA: on-chain state, prices, collateral, fees, LP supply, venue parameters, recent trades', async () => {
    const byId = (await get(`/v1/venue/markets/${MARKET_ID}`)).json();
    const byPda = (await get(`/v1/venue/markets/${MARKET.toBase58()}`)).json();
    expect(byPda).toEqual(byId);
    expect(byId).toMatchObject({
      market: MARKET.toBase58(), status: 'active', listed: true, total_lp: '300000000', collateral: '300000000', trading_open: true,
      max_buy: '30000000', outcome_shares: ['0', '0', '0'], fees: { protocol: '0', creator: '0', lp: '0' }, refunds_owed: '0',
      close_ts: NOW + 86_400, resolved_at: null, voting_deadline: null,
      venue: { protocol_fee_bps: 100, creator_fee_bps: 100, lp_fee_bps: 100, min_trade: '1000000', max_buy_bps: 1000, paused: { trading: false, create: false, lp_add: false }, winner_claim_priority: 3600 },
    });
    expect(byId.recent_trades.map((t: { direction: string; outcome: number }) => [t.direction, t.outcome])).toEqual([['sell', 2], ['buy', 1]]);
    expect(byId.recent_trades[0]).toMatchObject({ signature: 'T1', usdc: '1000000', fees: { protocol: '10000', creator: '10000', lp: '10000' }, slot: 50 });
    const second = (await get(`/v1/venue/markets/${SECOND}`)).json();
    expect(second).toMatchObject({ status: 'resolved', winner: 1, listed: false, metadata: null, trading_open: false, max_buy: null, recent_trades: [] });

    expect((await get(`/v1/venue/markets/${12345}`)).json().error.code).toBe('market_not_found');
    expect((await get(`/v1/venue/markets/${Keypair.generate().publicKey.toBase58()}`)).statusCode).toBe(404);
    expect((await get('/v1/venue/markets/99999999999999999999')).json().error.code).toBe('bad_input');
    expect((await get('/v1/venue/markets/not-a-key')).json().error.code).toBe('bad_input');
  });
});

describe('GET /v1/venue/quote: parity with the SDK math on the live Market account', () => {
  const m = [120_000_000n, 90_000_000n, 90_000_000n, 0n] as math.Reserves;
  const quote = (qs: string) => get(`/v1/venue/quote?${qs}`);

  it('buy: USDC in → shares out (net of protocol + creator fees), prices before and after', async () => {
    const r = (await quote(`market=${MARKET_ID}&action=buy&outcome=2&amount=5000000&slippage_bps=200`)).json();
    const want = math.buy(m, 3, 2, 5_000_000n, 100n, 100n);
    expect(r).toMatchObject({ market: MARKET.toBase58(), action: 'buy', outcome: 2, amount_in: '5000000', out: want.sharesOut.toString(), gross: null, slippage_bps: 200 });
    expect(r.min_output).toBe(((want.sharesOut * 9_800n) / 10_000n).toString());
    expect(r.fees).toEqual({ protocol: want.fees.protocol.toString(), creator: want.fees.creator.toString(), lp: '0' });
    expect(r.prices_after).toEqual(math.pricesBps(want.reserves, 3).map((x) => Number(x) / 10_000));
    expect(r.prices_before).toEqual(math.pricesBps(m, 3).map((x) => Number(x) / 10_000));
  });

  it('sell: shares in → USDC out after the three fees; min_output binds the released USDC', async () => {
    const r = (await quote(`market=${MARKET.toBase58()}&action=sell&outcome=1&amount=8000000`)).json();
    const want = math.sell(m, 3, 1, 8_000_000n, 0n, 100n, 100n, 100n);
    expect(r).toMatchObject({ out: want.fees.net.toString(), gross: want.sell.tokens.toString() });
    expect(r.min_output).toBe(((want.sell.tokens * 9_900n) / 10_000n).toString());
    expect(r.fees).toEqual({ protocol: want.fees.protocol.toString(), creator: want.fees.creator.toString(), lp: want.fees.lp.toString() });
  });

  it('lp_add and lp_withdraw (resolved market, after the winners-first window)', async () => {
    const add = (await quote(`market=${MARKET_ID}&action=lp_add&amount=15000000`)).json();
    const want = math.addLiquidity(m, 3, 300_000_000n, 15_000_000n);
    expect(add).toMatchObject({ action: 'lp_add', outcome: null, out: want.lpShares.toString() });
    // SECOND resolved 10,000 s ago (> the 3,600 s window): LPs share credits − the winners' shares.
    const wd = (await quote(`market=${SECOND}&action=lp_withdraw&amount=25000000`)).json();
    const pool = math.lpPoolResolved(140_000_000n, 40_000_000n, 0n, true);
    expect(wd).toMatchObject({ action: 'lp_withdraw', out: math.lpTokensOut(25_000_000n, 100_000_000n, pool).toString() });
    const redeem = (await quote(`market=${SECOND}&action=redeem&outcome=1&amount=1000000`)).json();
    expect(redeem).toMatchObject({ out: '1000000', min_output: '0' });
  });

  it('lp_withdraw side = the LP class: the founder units (side 1) also take the unpaid creator fee', async () => {
    const bn = (v: bigint) => new BN(v.toString());
    // 60 of SECOND's 100 units are the creator's (founder); 2 USDC of creator fees, 0.5 already paid out.
    await env.setMarket(secondFields({ founder_lp: bn(60_000_000n), creator_fees: bn(2_000_000n), creator_paid: bn(500_000n) }));
    try {
      const m = { totalLp: 100_000_000n, founderLp: 60_000_000n, creatorFees: 2_000_000n, creatorPaid: 500_000n };
      const pool = math.lpPoolResolved(140_000_000n, 40_000_000n, 0n, true);
      const founder = math.lpWithdrawSplit(m, 1, 30_000_000n, pool);
      expect(founder.extra).toBe(750_000n);
      expect((await quote(`market=${SECOND}&action=lp_withdraw&side=1&amount=30000000`)).json()).toMatchObject({
        out: (founder.regular + founder.extra).toString(),
      });
      // side 0 (the default) shares the pool less the unpaid fee, and only the 40 regular units.
      const regular = math.lpTokensOut(30_000_000n, 100_000_000n, pool - 1_500_000n);
      expect((await quote(`market=${SECOND}&action=lp_withdraw&amount=30000000`)).json()).toMatchObject({ out: regular.toString() });
      const code = async (qs: string) => (await quote(qs)).json().error.code;
      expect(await code(`market=${SECOND}&action=lp_withdraw&side=0&amount=40000001`)).toBe('nothing_to_withdraw');
      expect(await code(`market=${SECOND}&action=lp_withdraw&side=2&amount=1000000`)).toBe('bad_side');
      // The detail view carries the tranche.
      expect((await get(`/v1/venue/markets/${SECOND}`)).json()).toMatchObject({ founder_lp: '60000000', creator_paid: '500000' });
    } finally {
      await env.setMarket(secondFields());
    }
  });

  it('refusals carry the program rule as a code', async () => {
    const code = async (qs: string) => (await quote(qs)).json().error.code;
    expect(await code(`market=${MARKET_ID}&action=buy&outcome=4&amount=5000000`)).toBe('bad_side');
    expect(await code(`market=${MARKET_ID}&action=buy&outcome=1&amount=500000`)).toBe('below_min_trade');
    expect(await code(`market=${MARKET_ID}&action=buy&outcome=1&amount=31000000`)).toBe('buy_too_large');
    expect(await code(`market=${SECOND}&action=buy&outcome=1&amount=5000000`)).toBe('market_closed');
    expect(await code(`market=${SECOND}&action=redeem&outcome=2&amount=1000000`)).toBe('losing_side');
    expect(await code(`market=${MARKET_ID}&action=refund&outcome=1&amount=1000000`)).toBe('market_not_cancelled');
    expect(await code(`market=${MARKET_ID}&action=lp_withdraw&amount=1000000`)).toBe('market_not_settled');
    expect(await code(`market=${MARKET_ID}&action=swap&amount=1`)).toBe('bad_action');
    expect(await code(`market=${MARKET_ID}&action=buy&outcome=1&amount=0`)).toBe('bad_amount');
    expect(await code(`market=12345&action=buy&outcome=1&amount=5000000`)).toBe('market_not_found');
    // Paused trading is refused as the relayer would; exits are not pausable.
    await env.setConfig(configFields({ paused: 1 }));
    expect(await code(`market=${MARKET_ID}&action=buy&outcome=1&amount=5000000`)).toBe('venue_paused');
    expect((await quote(`market=${SECOND}&action=redeem&outcome=1&amount=1000000`)).statusCode).toBe(200);
    await env.setConfig(configFields());
  });
});

describe('/v1/config, /v1/quote and the venue lookup table', () => {
  it('/v1/config names the venue program, its PDAs and table', async () => {
    const c = (await get('/v1/config')).json();
    expect(c).toMatchObject({
      venue_program: venueProgram.programId.toBase58(),
      venue_config: venueProgram.configPda.toBase58(),
      venue_vault: venueProgram.vaultPda.toBase58(),
      venue_alt: null,
      venue_deployed: true,
    });
    await env.repo.setMarketAlt('__venue__', 'AddressLookupTab1e1111111111111111111111111', 1);
    expect((await get('/v1/config')).json().venue_alt).toBe('AddressLookupTab1e1111111111111111111111111');
  });

  it('/v1/quote takes the venue action names', async () => {
    const r = await get(`/v1/quote?action=mkt_buy&market=${MARKET.toBase58()}&side=2&amount=5000000`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ action: 'mkt_buy', side: 2, cu_limit: 300_000, pmamm_fee: '0', creates_market_account: false });
    const bad = (await get('/v1/quote?action=parlay_settle&amount=5000000')).json();
    expect(bad.error.code).toBe('bad_action');
    expect(bad.error.message).toContain('parlay_claim');
  });

  it('/v1/quote takes evidence_commit (market = the pot, amount = its stake) and evidence_claim (market = the item)', async () => {
    const pot = evidencePotAddress(MARKET_ID, venueProgram.programId);
    env.chain.accounts.set(pot.toBase58(), { owner: venueProgram.programId, data: encodePot(potFields({ marketId: MARKET_ID, n: 3, stake: 5_000_000n, cutoff: NOW + 3_600 })) });
    try {
      const r = await get(`/v1/quote?action=evidence_commit&market=${pot.toBase58()}&amount=5000000`);
      expect(r.statusCode).toBe(200);
      const q = r.json();
      expect(q).toMatchObject({
        action: 'evidence_commit', market: pot.toBase58(), side: 0, expected_output: '5000000', min_output: '0', cu_limit: 300_000,
        evidence: { market_id: MARKET_ID.toString(), pot: pot.toBase58(), item: null, stake: '5000000', cutoff: NOW + 3_600, creates_item_account: true },
      });
      // `amount` in the answer is the out_amount to prove: the stake plus the relayer fee.
      expect(BigInt(q.amount)).toBe(5_000_000n + BigInt(q.relayer_fee));
      const claim = (await get(`/v1/quote?action=evidence_claim&market=${Keypair.generate().publicKey.toBase58()}&amount=5000000`)).json();
      expect(claim.error.code).toBe('evidence_item_not_found');
    } finally {
      env.chain.accounts.delete(pot.toBase58());
    }
  });

  it('POST /v1/admin/alts/venue needs the admin token and puts the venue entries in the relayer table', async () => {
    expect((await post('/v1/admin/alts/venue', {})).statusCode).toBe(401);
    const r = await post('/v1/admin/alts/venue', {}, '10.0.0.1', { authorization: `Bearer ${ADMIN}` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ entries: 0 });
  });

  it('with the venue off, the venue endpoints answer 503 venue_disabled', async () => {
    const off = await buildApp({ ...({} as AppDeps), config: loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent' }), repo: env.repo, clusters: {}, screening: new ScreeningService(new DenylistProvider(new Set()), undefined, { ttlSec: 600, cluster: 3, programId: program.programId }), rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }), version: 'off' });
    for (const url of ['/v1/venue/markets', `/v1/venue/markets/${MARKET_ID}`, `/v1/venue/quote?market=${MARKET_ID}&action=buy&amount=1`, `/v1/venue/metadata/${DOC_HASH}`]) {
      const r = await off.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(503);
      expect(r.json().error.code).toBe('venue_disabled');
    }
    expect((await off.inject({ method: 'POST', url: '/v1/venue/metadata', payload: DOC })).json().error.code).toBe('venue_disabled');
    expect((await off.inject({ method: 'GET', url: '/v1/config' })).json()).toMatchObject({ venue_program: null, venue_alt: null, venue_deployed: false });
    await off.close();
  });
});

describe('SDK api client: venue methods against the server', () => {
  it('postVenueMetadata / venueMetadata / venueMarkets / venueMarket / venueQuote / quote(mkt_*) / adminVenueAlt', async () => {
    const live = await buildApp({
      config: loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent', ADMIN_TOKEN: ADMIN }),
      repo: env.repo,
      clusters: {},
      screening: new ScreeningService(new DenylistProvider(new Set()), undefined, { ttlSec: 600, cluster: 3, programId: program.programId }),
      program,
      state: env.svc.opts.state,
      relayer: env.svc,
      venue: { program: venueProgram, state: env.venueState },
      rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
      version: 'client',
    });
    await live.listen({ host: '127.0.0.1', port: 0 });
    try {
      const base = `http://127.0.0.1:${(live.server.address() as AddressInfo).port}`;
      const api = new VeiledApi({ baseUrl: base });
      const doc = { ...DOC, question: 'Client round trip?' };
      const posted = await api.postVenueMetadata(doc);
      expect(posted).toMatchObject({ hash: hex(metadataHash(doc)), market_id: marketIdFromMetadata(doc).toString(), created: true });
      expect((await api.venueMetadata(posted.hash)).metadata).toEqual(doc);
      expect((await api.venueMarkets({ status: 'active', limit: 5 })).markets.map((m) => m.market_id)).toEqual([MARKET_ID.toString()]);
      expect((await api.venueMarket(SECOND)).status).toBe('resolved');
      expect((await api.venueMarket(MARKET.toBase58())).n).toBe(3);
      const vq = await api.venueQuote({ market: MARKET.toBase58(), action: 'buy', amount: 5_000_000n, outcome: 2 });
      expect(vq.out).toBe(math.buy([120_000_000n, 90_000_000n, 90_000_000n, 0n], 3, 2, 5_000_000n, 100n, 100n).sharesOut.toString());
      const q = await api.quote({ action: 'mkt_buy', market: MARKET.toBase58(), side: 2, amount: 5_000_000n });
      expect(q).toMatchObject({ action: 'mkt_buy', cu_limit: 300_000 });
      expect(await api.config()).toMatchObject({ venue_program: venueProgram.programId.toBase58(), venue_deployed: true });
      const err = await api.venueQuote({ market: MARKET.toBase58(), action: 'buy', amount: 5_000_000n, outcome: 4 }).catch((e) => e as ApiClientError);
      expect(err).toBeInstanceOf(ApiClientError);
      expect((err as ApiClientError).code).toBe('bad_side');
      const admin = new VeiledApi({ baseUrl: base, headers: { authorization: `Bearer ${ADMIN}` } });
      expect(await admin.adminVenueAlt()).toMatchObject({ entries: 0 });
    } finally {
      await live.close();
    }
  });
});
