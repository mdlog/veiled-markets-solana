// Market standards in the API (docs/solana/MARKET-STANDARDS.md): the resolver client (POST /internal/standards, faked
// fetch), POST /v1/venue/metadata with MARKET_STANDARDS off and enforce (passed, broken, unavailable, no token, a text
// stored already, its own budget), migration 10 on an existing database, the `standards` field of the market views,
// and the operator's backfill route (token, batches, cursor, hidden markets, a resolver failure mid-batch). The checker
// is a fake: no model and no network. The relayer's refusal of an unchecked MKT_CREATE is in relayer-venue.test.ts.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { metadataHash } from '../../../packages/sdk/src/venue/ids.js';
import { buildApp } from '../src/app.js';
import { ConfigError, describeConfig, loadConfig } from '../src/config.js';
import { MIGRATIONS, migrate } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { canonicalMetadata } from '../src/venue/metadata.js';
import {
  HttpStandardsChecker, StandardsBudget, standardsInput, StandardsUnavailable, type StandardsChecker, type StandardsInput, type StandardsVerdict,
} from '../src/venue/standards.js';
import { venueStandards } from '../src/venue/view.js';
import { program } from './helpers/program.js';
import { USDC } from './helpers/relay-env.js';
import { makeVenueEnv, MARKET, MARKET_ID, marketFields, venueProgram, type VenueEnv } from './helpers/venue-env.js';

afterAll(() => stopProofWorkers());

const TOKEN = 'standards-internal-token-0123456789abcdef';
const NOW = Math.floor(Date.now() / 1000);
const DOC = {
  question: 'Will the ECB cut its deposit rate at its 2027 March meeting?',
  outcomeLabels: ['Yes', 'No'],
  description: 'Resolves Yes if the ECB press release after the March 2027 meeting announces a lower deposit facility rate.',
  category: 6,
  resolutionSource: 'https://www.ecb.europa.eu/press/pr/html/index.en.html',
};
const doc = (i: number) => ({ ...DOC, question: `Will the ECB cut its deposit rate at meeting ${i} of 2027?` });
const meta = (d: typeof DOC) => canonicalMetadata(d, (id) => venueProgram.marketPda(id));
const S1 = { id: 'S1', title: 'Death, injury or health of a named person', why: 'It pays out when a named person dies.' };
const S3 = { id: 'S3', title: 'A crime against a named target', why: 'A trader could hack the named exchange.' };
const PASS: StandardsVerdict = { violated: [], model: 'claude-test', checkedAt: 1_765_000_000 };
const BROKEN: StandardsVerdict = { violated: [S1, S3], model: 'claude-test', checkedAt: 1_765_000_000 };

/** The resolver, faked: records every input and answers with `answer` (a verdict, or an error to throw). */
class FakeChecker implements StandardsChecker {
  calls: StandardsInput[] = [];
  constructor(public answer: (i: StandardsInput, n: number) => StandardsVerdict | Error = () => PASS) {}
  async check(input: StandardsInput): Promise<StandardsVerdict> {
    this.calls.push(input);
    const a = this.answer(input, this.calls.length);
    if (a instanceof Error) throw a;
    return a;
  }
}

let env: VenueEnv;
const opened: { app: FastifyInstance; repo: Repository }[] = [];

beforeAll(async () => {
  env = await makeVenueEnv();
  // MARKET carries DOC's hash; the default market of makeVenueEnv is replaced.
  await env.setMarket(marketFields({ n: 2, closeTs: NOW + 86_400, createdAt: NOW - 100, metadataHash: metadataHash(DOC), reserves: [100_000_000n, 100_000_000n] }));
}, 60_000);

afterAll(async () => {
  for (const o of opened) {
    await o.app.close().catch(() => undefined);
    await o.repo.close().catch(() => undefined);
  }
});

function tokenFile(): string {
  const f = join(mkdtempSync(join(tmpdir(), 'standards-')), 'token');
  writeFileSync(f, `${TOKEN}\n`, { mode: 0o600 });
  return f;
}

async function makeApp(o: { vars?: Record<string, string>; token?: boolean; checker?: StandardsChecker; repo?: Repository } = {}) {
  const repo = o.repo ?? (await Repository.open('sqlite::memory:'));
  const logs: string[] = [];
  const config = loadConfig({
    RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'info',
    ...(o.token === false ? {} : { EVIDENCE_INTERNAL_TOKEN_FILE: tokenFile() }),
    ...o.vars,
  });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const app = await buildApp({
    config, repo, clusters: {}, screening, rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }), version: 'test',
    venue: { program: venueProgram, state: env.venueState },
    ...(o.checker ? { standards: o.checker } : {}),
    logStream: { write: (l: string) => void logs.push(l) },
  });
  opened.push({ app, repo });
  const post = (url: string, body: unknown, ip = '10.0.0.1', headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload: body as object, remoteAddress: ip, headers });
  const get = (url: string) => app.inject({ method: 'GET', url });
  return { app, repo, logs, post, get };
}

const ENFORCE = { MARKET_STANDARDS: 'enforce' };

describe('config: MARKET_STANDARDS, AI_RESOLVER_URL and the check budget', () => {
  const base = { RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC };
  it('defaults to off, the local resolver, 10 checks per IP per hour and 100 per UTC day', () => {
    const c = loadConfig(base);
    expect(c.marketStandards).toBe('off');
    expect(c.aiResolverUrl).toBe('http://127.0.0.1:18791');
    expect(c.rate).toMatchObject({ standardsPerIpHour: 10, standardsDailyCap: 100 });
    expect(describeConfig(c).marketStandards).toBe('off');
  });

  it('takes enforce and an http(s) URL; refuses anything else, naming the variable', () => {
    const c = loadConfig({ ...base, MARKET_STANDARDS: ' Enforce ', AI_RESOLVER_URL: 'http://resolver.railway.internal:8081/', EVIDENCE_INTERNAL_TOKEN_FILE: tokenFile() });
    expect(c.marketStandards).toBe('enforce');
    expect(c.aiResolverUrl).toBe('http://resolver.railway.internal:8081');
    // The summary names the resolver host and whether a token is set, never the token.
    expect(describeConfig(c).marketStandards).toEqual({ resolver: 'resolver.railway.internal:8081', token: true });
    expect(JSON.stringify(describeConfig(c))).not.toContain(TOKEN);
    expect(loadConfig({ ...base, MARKET_STANDARDS: '' }).marketStandards).toBe('off');
    expect(loadConfig({ ...base, AI_RESOLVER_URL: '' }).aiResolverUrl).toBe('http://127.0.0.1:18791');
    expect(() => loadConfig({ ...base, MARKET_STANDARDS: 'on' })).toThrow(/MARKET_STANDARDS/);
    expect(() => loadConfig({ ...base, AI_RESOLVER_URL: 'ftp://resolver/' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, AI_RESOLVER_URL: 'resolver:8081' })).toThrow(/AI_RESOLVER_URL/);
    expect(() => loadConfig({ ...base, MARKET_STANDARDS_DAILY_CAP: '0' })).toThrow(/MARKET_STANDARDS_DAILY_CAP/);
  });
});

describe('HttpStandardsChecker: POST /internal/standards', () => {
  type Call = { url: string; init: RequestInit };
  const fake = (respond: (c: Call) => Response | Promise<Response>) => {
    const calls: Call[] = [];
    const f = (async (url: string, init: RequestInit) => {
      const c = { url, init };
      calls.push(c);
      return respond(c);
    }) as unknown as typeof fetch;
    return { f, calls };
  };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  it('sends the market with the internal token (no forwarded-for) and reads a pass', async () => {
    const { f, calls } = fake(() => json(200, { ok: true, violated: [], model: 'claude-x', checked_at: '2026-12-06T10:00:00Z' }));
    const c = new HttpStandardsChecker('http://resolver.test:8081/', TOKEN, { fetch: f });
    const input = standardsInput(DOC);
    expect(input).toEqual({ question: DOC.question, rules: DOC.description, source: DOC.resolutionSource, outcomes: DOC.outcomeLabels });
    expect(await c.check(input)).toEqual({ violated: [], model: 'claude-x', checkedAt: Date.parse('2026-12-06T10:00:00Z') / 1000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://resolver.test:8081/internal/standards');
    expect(calls[0]!.init.method).toBe('POST');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers).toEqual({ 'content-type': 'application/json', 'x-internal-token': TOKEN });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(input);
  });

  it('reads the violations; a listed violation wins over ok', async () => {
    const long = 'x'.repeat(400);
    const { f } = fake(() => json(200, { ok: true, violated: [S1, { ...S3, why: long }], model: 'claude-x', checked_at: '2026-12-06T10:00:00Z' }));
    const v = await new HttpStandardsChecker('http://r', TOKEN, { fetch: f }).check(standardsInput(DOC));
    expect(v.violated.map((x) => x.id)).toEqual(['S1', 'S3']);
    expect(v.violated[1]!.why).toHaveLength(300);
  });

  it('fails closed: any status but 200, no answer, a timeout, or an answer that is not a verdict', async () => {
    const check = (respond: () => Response | Promise<Response>, timeoutMs?: number) =>
      new HttpStandardsChecker('http://r', TOKEN, { fetch: fake(respond).f, ...(timeoutMs ? { timeoutMs } : {}) }).check(standardsInput(DOC));
    for (const status of [400, 401, 413, 502, 503]) {
      await expect(check(() => json(status, { error: 'no' }))).rejects.toThrow(new StandardsUnavailable(`resolver: HTTP ${status}`));
    }
    // Its 429 carries retry-after, which the API passes on with its 503.
    const limited = await check(() => json(429, { error: 'budget' }, { 'retry-after': '120' })).catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(StandardsUnavailable);
    expect((limited as StandardsUnavailable).retryAfterSec).toBe(120);
    await expect(check(() => Promise.reject(new TypeError('fetch failed')))).rejects.toThrow('resolver: unreachable');
    const hang = new HttpStandardsChecker('http://r', TOKEN, {
      timeoutMs: 20,
      fetch: ((_u: string, init: RequestInit) =>
        new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch,
    });
    await expect(hang.check(standardsInput(DOC))).rejects.toThrow('resolver: timeout');
    await expect(check(() => new Response('not json', { status: 200 }))).rejects.toThrow('resolver: invalid JSON');
    for (const body of [{ ok: false, violated: [] }, { ok: true }, { ok: true, violated: 'S1' }, { ok: false, violated: [{ title: 'no id' }] }, null]) {
      await expect(check(() => json(200, body))).rejects.toBeInstanceOf(StandardsUnavailable);
    }
  });
});

describe('POST /v1/venue/metadata with MARKET_STANDARDS', () => {
  it('off: stored as before, the resolver is never asked, the market shows unchecked', async () => {
    const checker = new FakeChecker();
    const { post, get } = await makeApp({ checker });
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(201);
    expect(checker.calls).toHaveLength(0);
    const m = (await get(`/v1/venue/markets/${MARKET_ID}`)).json();
    expect(m).toMatchObject({ listed: true, standards: { status: 'unchecked', checked_at: null } });
  });

  it('enforce, passed: one check of the question, rules, source and outcomes; stored with the time and model; a re-POST is free', async () => {
    const checker = new FakeChecker();
    const { post, get, repo } = await makeApp({ vars: ENFORCE, checker });
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ hash: meta(DOC).hashHex, created: true });
    expect(checker.calls).toEqual([{ question: DOC.question, rules: DOC.description, source: DOC.resolutionSource, outcomes: DOC.outcomeLabels }]);
    expect(await repo.getVenueMetadata(meta(DOC).hashHex)).toMatchObject({ standardsCheckedAt: PASS.checkedAt, standardsModel: 'claude-test' });
    const again = await post('/v1/venue/metadata', DOC, '10.0.0.2');
    expect(again.statusCode).toBe(200);
    expect(again.json().created).toBe(false);
    expect(checker.calls).toHaveLength(1);
    // The views: the list and the detail.
    const list = (await get('/v1/venue/markets')).json().markets.find((x: { market: string }) => x.market === MARKET.toBase58());
    expect(list.standards).toEqual({ status: 'passed', checked_at: PASS.checkedAt });
    expect((await get(`/v1/venue/markets/${MARKET.toBase58()}`)).json().standards).toEqual({ status: 'passed', checked_at: PASS.checkedAt });
  });

  it('enforce, a broken standard: 422 breaks_market_standards naming each one, nothing stored, the market stays unlisted', async () => {
    const checker = new FakeChecker(() => BROKEN);
    const { post, get } = await makeApp({ vars: ENFORCE, checker });
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toEqual({
      error: {
        code: 'breaks_market_standards',
        message: 'This market breaks the market standards: S1 Death, injury or health of a named person; S3 A crime against a named target.',
        details: { violated: [S1, S3] },
      },
    });
    expect((await get(`/v1/venue/metadata/${meta(DOC).hashHex}`)).statusCode).toBe(404);
    expect((await get(`/v1/venue/markets/${MARKET_ID}`)).json()).toMatchObject({ listed: false, metadata: null, standards: { status: 'unchecked' } });
    const one = await post('/v1/venue/metadata', doc(1), '10.0.0.3');
    checker.answer = () => ({ ...BROKEN, violated: [S1] });
    expect((await post('/v1/venue/metadata', doc(2), '10.0.0.3')).json().error.message).toBe(
      'This market breaks the market standards: S1 Death, injury or health of a named person.',
    );
    expect(one.statusCode).toBe(422);
  });

  it('enforce, the resolver cannot answer: 503 standards_unavailable (fails closed), nothing stored, its retry-after passed on', async () => {
    const checker = new FakeChecker(() => new StandardsUnavailable('resolver: HTTP 502'));
    const { post, get, logs } = await makeApp({ vars: ENFORCE, checker });
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('standards_unavailable');
    expect((await get(`/v1/venue/metadata/${meta(DOC).hashHex}`)).statusCode).toBe(404);
    checker.answer = () => new StandardsUnavailable('resolver: HTTP 429', 90);
    const limited = await post('/v1/venue/metadata', DOC, '10.0.0.4');
    expect(limited.statusCode).toBe(503);
    expect(limited.headers['retry-after']).toBe('90');
    // A bug in the checker is not a pass either.
    checker.answer = () => new Error('boom');
    expect((await post('/v1/venue/metadata', DOC, '10.0.0.5')).statusCode).toBe(500);
    expect((await get(`/v1/venue/metadata/${meta(DOC).hashHex}`)).statusCode).toBe(404);
    expect(logs.join('\n')).not.toContain(TOKEN);
  });

  it('enforce without the internal token: 503 for every new text, no call, one warning at startup; a stored text is unchanged', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const c = meta(DOC);
    await repo.putVenueMetadata({ hash: c.hashHex, marketId: c.marketId.toString(), market: c.marketPda.toBase58(), body: c.body, category: DOC.category });
    const checker = new FakeChecker();
    const { post, logs } = await makeApp({ vars: ENFORCE, token: false, checker, repo });
    const warned = logs.filter((l) => l.includes('MARKET_STANDARDS=enforce without EVIDENCE_INTERNAL_TOKEN_FILE'));
    expect(warned).toHaveLength(1);
    const r = await post('/v1/venue/metadata', doc(1));
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('standards_unavailable');
    expect((await post('/v1/venue/metadata', DOC)).statusCode).toBe(200);
    expect(checker.calls).toHaveLength(0);
    expect(logs.filter((l) => l.includes('without EVIDENCE_INTERNAL_TOKEN_FILE'))).toHaveLength(1);
  });

  it('enforce, a text stored before enforcement: answered as before (200), never sent, still unchecked', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const c = meta(DOC);
    await repo.putVenueMetadata({ hash: c.hashHex, marketId: c.marketId.toString(), market: c.marketPda.toBase58(), body: c.body, category: DOC.category });
    const checker = new FakeChecker();
    const { post, get } = await makeApp({ vars: ENFORCE, checker, repo });
    const r = await post('/v1/venue/metadata', DOC);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ hash: c.hashHex, created: false });
    expect(checker.calls).toHaveLength(0);
    expect((await get(`/v1/venue/markets/${MARKET_ID}`)).json().standards).toEqual({ status: 'unchecked', checked_at: null });
  });

  it('enforce: a body that fails validation is refused before any call', async () => {
    const checker = new FakeChecker();
    const { post } = await makeApp({ vars: ENFORCE, checker });
    const r = await post('/v1/venue/metadata', { ...DOC, outcomeLabels: ['Only'] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('bad_metadata');
    expect(checker.calls).toHaveLength(0);
  });

  it('enforce: checks have their own budget per IP per hour and per UTC day (429 standards_rate_limited before any call)', async () => {
    const checker = new FakeChecker();
    const { post } = await makeApp({ vars: { ...ENFORCE, MARKET_STANDARDS_PER_IP_HOUR: '2', MARKET_STANDARDS_DAILY_CAP: '3' }, checker });
    expect((await post('/v1/venue/metadata', doc(1), '10.1.0.1')).statusCode).toBe(201);
    expect((await post('/v1/venue/metadata', doc(2), '10.1.0.1')).statusCode).toBe(201);
    const over = await post('/v1/venue/metadata', doc(3), '10.1.0.1');
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toMatchObject({ code: 'standards_rate_limited', details: { scope: 'client' } });
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(3_000);
    // A stored text costs nothing.
    expect((await post('/v1/venue/metadata', doc(1), '10.1.0.1')).statusCode).toBe(200);
    expect((await post('/v1/venue/metadata', doc(4), '10.1.0.2')).statusCode).toBe(201);
    const day = await post('/v1/venue/metadata', doc(5), '10.1.0.3');
    expect(day.statusCode).toBe(429);
    expect(day.json().error).toMatchObject({ code: 'standards_rate_limited', details: { scope: 'global' } });
    expect(checker.calls).toHaveLength(3);
  });

  it('the budget resets at 00:00 UTC; a refused take uses nothing', () => {
    let t = Date.parse('2026-12-06T23:59:00Z');
    const b = new StandardsBudget(5, 2, () => t);
    expect(b.take('a').ok).toBe(true);
    expect(b.take('b').ok).toBe(true);
    expect(b.take('c')).toEqual({ ok: false, scope: 'global', retryAfterSec: 60 });
    t = Date.parse('2026-12-07T00:00:01Z');
    expect(b.take('c').ok).toBe(true);
    const one = new StandardsBudget(1, 10, () => t);
    expect(one.take('a').ok).toBe(true);
    expect(one.take('a')).toMatchObject({ ok: false, scope: 'client' });
    expect(one.take('b').ok).toBe(true);
  });

  it('the per-minute metadata limit applies to every spelling of the path the router accepts', async () => {
    const checker = new FakeChecker();
    const { post } = await makeApp({ vars: { ...ENFORCE, RATE_METADATA_PER_MIN: '2' }, checker });
    const codes = [];
    for (const [i, url] of ['/v1/venue/%6detadata', '/v1/v%65nue/metadata?x=1', '/v1/venue/metadata'].entries()) {
      codes.push((await post(url, doc(10 + i), '10.2.0.1')).statusCode);
    }
    expect(codes).toEqual([201, 201, 429]);
    expect(checker.calls).toHaveLength(2);
  });
});

describe('migration 10 on an existing database', () => {
  it('adds the nullable columns: texts stored before it are unchecked until checked, and stay readable', async () => {
    const fresh = await Repository.open('sqlite::memory:', { migrate: false });
    const all = MIGRATIONS.splice(0);
    const c = meta(DOC);
    try {
      MIGRATIONS.push(...all.filter((m) => m.id < 10));
      await migrate(fresh.db);
      await fresh.db.run('INSERT INTO venue_metadata (hash, market_id, market, body, category, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [
        c.hashHex, c.marketId.toString(), c.marketPda.toBase58(), c.body, DOC.category, 1_000,
      ]);
      MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
      expect(await migrate(fresh.db)).toEqual(all.filter((m) => m.id >= 10).map((m) => m.id));
      expect(await migrate(fresh.db)).toEqual([]);
    } finally {
      MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
    }
    const row = await fresh.getVenueMetadata(c.hashHex);
    expect(row).toMatchObject({ hash: c.hashHex, body: c.body, createdAt: 1_000, standardsCheckedAt: null, standardsModel: null });
    expect(venueStandards(row)).toEqual({ status: 'unchecked', checked_at: null });
    expect((await fresh.uncheckedVenueMetadata()).map((r) => r.hash)).toEqual([c.hashHex]);
    expect(await fresh.markVenueMetadataChecked(c.hashHex, 1_765_000_000, 'claude-test')).toBe(true);
    // Checked once: a second mark leaves the first.
    expect(await fresh.markVenueMetadataChecked(c.hashHex, 1_765_999_999, 'other')).toBe(false);
    expect(await fresh.getVenueMetadata(c.hashHex)).toMatchObject({ standardsCheckedAt: 1_765_000_000, standardsModel: 'claude-test' });
    expect(venueStandards(await fresh.getVenueMetadata(c.hashHex))).toEqual({ status: 'passed', checked_at: 1_765_000_000 });
    expect(await fresh.uncheckedVenueMetadata()).toEqual([]);
    expect(venueStandards(null)).toEqual({ status: 'unchecked', checked_at: null });
    await fresh.close();
  });
});

describe('POST /internal/venue/standards/backfill', () => {
  const BACKFILL = '/internal/venue/standards/backfill';
  const H = { 'x-evidence-token': TOKEN };
  /** Stores `n` texts unchecked (as before enforcement); returns their canonical forms in hash order. */
  async function seed(repo: Repository, n: number) {
    const docs = Array.from({ length: n }, (_, i) => meta(doc(100 + i)));
    for (const c of docs) {
      await repo.putVenueMetadata({ hash: c.hashHex, marketId: c.marketId.toString(), market: c.marketPda.toBase58(), body: c.body, category: DOC.category });
    }
    return docs.sort((a, b) => (a.hashHex < b.hashHex ? -1 : 1));
  }

  it('needs the internal token (401 without or with a wrong one; 503 when none is configured)', async () => {
    const { post } = await makeApp({ checker: new FakeChecker() });
    expect((await post(BACKFILL, {})).statusCode).toBe(401);
    expect((await post(BACKFILL, {}, '127.0.0.1', { 'x-evidence-token': `${TOKEN}x` })).statusCode).toBe(401);
    const none = await makeApp({ token: false, checker: new FakeChecker() });
    expect((await none.post(BACKFILL, {}, '127.0.0.1', H)).statusCode).toBe(503);
    // A token but no checker (never in the service: wiring builds one with the token).
    const bare = await makeApp({});
    const r = await bare.post(BACKFILL, {}, '127.0.0.1', H);
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('standards_unavailable');
  });

  it('checks in batches with a cursor, records passes, returns violations without deleting them, skips hidden markets', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const docs = await seed(repo, 5);
    const [hidden, broken] = [docs[1]!, docs[3]!];
    const checker = new FakeChecker((i) => (i.question === broken.doc.question ? BROKEN : PASS));
    // Works with MARKET_STANDARDS off: the stored texts can be checked before enforcing.
    const { post, get } = await makeApp({ repo, checker, vars: { VENUE_HIDDEN_MARKETS: hidden.marketId.toString() } });
    const bad = async (body: unknown) => expect((await post(BACKFILL, body, '127.0.0.1', H)).json().error.code).toBe('bad_input');
    await bad({ limit: 0 });
    await bad({ limit: 51 });
    await bad({ limit: '2' });
    await bad({ after: 'xyz' });
    expect(checker.calls).toHaveLength(0);

    const first = (await post(BACKFILL, { limit: 2 }, '127.0.0.1', H)).json();
    // docs[0] and docs[2] (docs[1] is hidden): 2 checked, docs[3] and docs[4] remain.
    expect(first).toMatchObject({ checked: 2, violated: [], hidden_skipped: 1, remaining: 2, next: docs[2]!.hashHex, stopped: null });
    expect(first.passed.map((p: { hash: string }) => p.hash)).toEqual([docs[0]!.hashHex, docs[2]!.hashHex]);
    const second = (await post(BACKFILL, { limit: 2, after: first.next }, '127.0.0.1', H)).json();
    expect(second).toMatchObject({ checked: 2, hidden_skipped: 0, remaining: 0, next: null, stopped: null });
    expect(second.passed.map((p: { hash: string }) => p.hash)).toEqual([docs[4]!.hashHex]);
    expect(second.violated).toEqual([{ hash: broken.hashHex, market_id: broken.marketId.toString(), market_pda: broken.marketPda.toBase58(), question: broken.doc.question, violated: [S1, S3] }]);
    expect(checker.calls.map((c) => c.question)).not.toContain(hidden.doc.question);

    // Passes are recorded; the violation and the hidden one stay stored and unchecked.
    for (const c of [docs[0]!, docs[2]!, docs[4]!]) expect((await repo.getVenueMetadata(c.hashHex))?.standardsCheckedAt).toBe(PASS.checkedAt);
    for (const c of [hidden, broken]) {
      expect(await repo.getVenueMetadata(c.hashHex)).toMatchObject({ standardsCheckedAt: null });
      expect((await get(`/v1/venue/metadata/${c.hashHex}`)).statusCode).toBe(200);
    }
    // A new run from the start only sends what is still unchecked and not hidden.
    const again = (await post(BACKFILL, {}, '127.0.0.1', H)).json();
    expect(again).toMatchObject({ checked: 1, passed: [], remaining: 0, next: null });
    expect(checker.calls).toHaveLength(5);
  });

  it('stops at the first resolver failure: what was checked stays recorded and `next` resumes there; a failure first is 503', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const docs = await seed(repo, 3);
    const checker = new FakeChecker((_i, n) => (n === 2 ? new StandardsUnavailable('resolver: HTTP 502') : PASS));
    const { post } = await makeApp({ repo, checker, vars: ENFORCE });
    const r = (await post(BACKFILL, { limit: 3 }, '127.0.0.1', H)).json();
    expect(r).toMatchObject({ checked: 1, remaining: 2, next: docs[0]!.hashHex, stopped: 'standards_unavailable' });
    expect(await repo.getVenueMetadata(docs[0]!.hashHex)).toMatchObject({ standardsCheckedAt: PASS.checkedAt });
    checker.answer = () => new StandardsUnavailable('resolver: HTTP 503');
    const down = await post(BACKFILL, { after: r.next }, '127.0.0.1', H);
    expect(down.statusCode).toBe(503);
    expect(down.json().error.code).toBe('standards_unavailable');
    checker.answer = () => PASS;
    expect((await post(BACKFILL, { after: r.next }, '127.0.0.1', H)).json()).toMatchObject({ checked: 2, remaining: 0, next: null, stopped: null });
  });
});
