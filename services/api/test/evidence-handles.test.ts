// Evidence handles in the API: the name registry (first come, one name per key), signed content (the key inside the
// committed hash, its signature checked; both hidden until the cutoff), the judge's view (a blind, never the key) and
// the board (revealed signed items only, settled once the market is final). Fastify inject over the fake cluster of
// test/helpers/evidence-env.ts. No network.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  evidenceAuthoredHash, evidenceContentHash, evidenceDeclarationHash, evidenceDeclaredHash, evidenceItemPayout, VERDICT,
} from '../../../packages/sdk/src/venue/evidence.js';
import { handleKeyOf, signEvidenceContent, signHandle } from '../../../packages/sdk/src/venue/evidence-author.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Repository } from '../src/db/repository.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { EvidenceService, EvidenceState } from '../src/venue/evidence.js';
import { EvidenceChain, itemFields, potFields, VENUE } from './helpers/evidence-env.js';

const TOKEN = 'evidence-internal-token-0123456789abcdef';
const MARKET_ID = 515_151n;
const CUTOFF = 1_900_000_000;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const SEED = new Uint8Array(32).fill(3);
const OTHER = new Uint8Array(32).fill(4);
const KEY = handleKeyOf(SEED);
const TEXT = { note: 'The ECB cut rates by 25 bp on 2026-12-03 (press release, 14:15 CET).', links: ['https://www.ecb.europa.eu/press/pr/date/2026/html/index.en.html'], salt: 'cd'.repeat(32) };
const SIGNED = signEvidenceContent(SEED, { market: MARKET_ID.toString(), ...TEXT, authorKey: KEY });
const ANON = { ...TEXT, note: 'An anonymous item.', salt: 'ef'.repeat(32) };
const ANON_HASH = evidenceContentHash({ market: MARKET_ID.toString(), ...ANON });

let app: FastifyInstance;
let repo: Repository;
let chain: EvidenceChain;
let now = CUTOFF - 3_600;
let outcomes = new Map<string, number>();
let ip = 0;

async function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-handles-'));
  const tokenFile = join(dir, 'token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const cfg = loadConfig({
    RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: Keypair.generate().publicKey.toBase58(), LOG_LEVEL: 'silent',
    EVIDENCE_INTERNAL_TOKEN_FILE: tokenFile, RATE_EVIDENCE_PER_HOUR: '5',
  });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: VENUE });
  const state = new EvidenceState(VENUE, chain.rpc as never, { historyMinMs: 0 });
  return buildApp({
    config: cfg, repo, clusters: {}, screening, rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }), version: 'test',
    evidence: new EvidenceService({ state, repo, now: () => now, outcomes: async () => outcomes, boardTtlMs: 0, viewTtlMs: 0 }),
  });
}

beforeAll(async () => {
  repo = await Repository.open('sqlite::memory:');
});
afterAll(async () => {
  await app?.close();
  await repo?.close();
});
beforeEach(async () => {
  await app?.close();
  await repo.db.exec('DELETE FROM evidence_content; DELETE FROM evidence_handles; DELETE FROM evidence_history; DELETE FROM evidence_item_txs; DELETE FROM cursors');
  chain = new EvidenceChain();
  now = CUTOFF - 3_600;
  outcomes = new Map();
  app = await makeApp();
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
const post = (url: string, body: unknown) => app.inject({ method: 'POST', url, payload: body as object, remoteAddress: `10.7.0.${++ip % 250}` });

/** A pot with three items: #0 signed by KEY, #1 anonymous, #2 with no text posted. */
function seed(over: { judged?: boolean } = {}) {
  const judged = over.judged ?? false;
  chain.setPot(potFields({ marketId: MARKET_ID, cutoff: CUTOFF, items: 3, judged: judged ? 1 : 0, pos: [1_000_000n, 0n], neg: [0n, 1_000_000n] }));
  chain.setItem(itemFields({
    itemId: 21n, marketId: MARKET_ID, index: 0, contentHash: SIGNED.contentHash, committedAt: CUTOFF - 7_200,
    ...(judged ? { judged: true, verdict: VERDICT.NEW, delta: [1_000_000n, -1_000_000n] } : {}),
  }));
  chain.setItem(itemFields({ itemId: 22n, marketId: MARKET_ID, index: 1, contentHash: ANON_HASH, committedAt: CUTOFF - 7_000 }));
  chain.setItem(itemFields({ itemId: 23n, marketId: MARKET_ID, index: 2, contentHash: new Uint8Array(32).fill(5), committedAt: CUTOFF - 6_000 }));
}

describe('POST /v1/evidence/handles', () => {
  it('registers a name signed by its key: first come, one name per key, never changed', async () => {
    const reg = signHandle(SEED, 'satoshi-bot');
    const r = await post('/v1/evidence/handles', reg);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ name: 'satoshi-bot', key: KEY });
    expect((await post('/v1/evidence/handles', reg)).statusCode).toBe(200);
    // The name belongs to KEY; KEY keeps its name.
    const taken = await post('/v1/evidence/handles', signHandle(OTHER, 'satoshi-bot'));
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('handle_taken');
    const renamed = await post('/v1/evidence/handles', signHandle(SEED, 'satoshi-two'));
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json().error.code).toBe('key_has_handle');
    const g = await get('/v1/evidence/handles/satoshi-bot');
    expect(g.json()).toMatchObject({ name: 'satoshi-bot', key: KEY, sig: reg.sig });
    expect((await get('/v1/evidence/handles/nobody-here')).statusCode).toBe(404);
  });

  it('refuses a bad name, a reserved name, a bad key or a signature by another key', async () => {
    const reg = signHandle(SEED, 'satoshi-bot');
    for (const [body, field] of [
      [{ ...reg, name: 'X' }, 'name'], [{ ...reg, name: 'veiled' }, 'name'], [{ ...reg, key: 'nope' }, 'key'], [{ ...reg, sig: 'ab' }, 'sig'],
    ] as const) {
      const r = await post('/v1/evidence/handles', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.details?.field).toBe(field);
    }
    const forged = await post('/v1/evidence/handles', { ...reg, key: handleKeyOf(OTHER) });
    expect(forged.statusCode).toBe(400);
    expect(forged.json().error.code).toBe('bad_signature');
  });
});

describe('signed evidence', () => {
  it('stores a signed text whose hash (key inside) is on chain, and refuses a forged or missing signature', async () => {
    seed();
    const forged = await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: { key: KEY, sig: '00'.repeat(64) } });
    expect(forged.statusCode).toBe(400);
    expect(forged.json().error.code).toBe('bad_signature');
    // Without its author the text hashes to something no item carries.
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, TEXT)).statusCode).toBe(404);
    // Another key's author block changes the hash too.
    const other = signEvidenceContent(OTHER, { market: MARKET_ID.toString(), ...TEXT, authorKey: handleKeyOf(OTHER) }).author;
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: other })).statusCode).toBe(404);
    const ok = await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: SIGNED.author });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toEqual({ hash: hex(SIGNED.contentHash), index: 0 });
    const bad = await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: { key: 'nope', sig: SIGNED.author.sig } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details?.field).toBe('author');
  });

  it('hides the author until the cutoff, then publishes the key, its signature and its name', async () => {
    seed();
    await post('/v1/evidence/handles', signHandle(SEED, 'satoshi-bot'));
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: SIGNED.author });
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON);
    const before = await get(`/v1/evidence/${MARKET_ID}`);
    expect(before.body).not.toContain(KEY);
    expect(before.body).not.toContain('satoshi-bot');
    now = CUTOFF;
    const after = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(after.items[0].content).toEqual({ ...TEXT, author: { ...SIGNED.author, name: 'satoshi-bot' } });
    expect(after.items[1].content).toEqual(ANON);
  });

  it('gives the judge a blind that checks the hash, never the key', async () => {
    seed();
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: SIGNED.author });
    const r = await get(`/internal/evidence/${MARKET_ID}/content/${hex(SIGNED.contentHash)}`, { 'x-evidence-token': TOKEN });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(KEY);
    const c = r.json();
    expect(c.author).toBeUndefined();
    const base = evidenceContentHash({ market: MARKET_ID.toString(), note: c.note, links: c.links, salt: c.salt });
    expect(hex(evidenceAuthoredHash(base, Buffer.from(c.blind, 'hex')))).toBe(hex(SIGNED.contentHash));
  });
});

describe('GET /v1/evidence/board', () => {
  it('credits nothing before the cutoff, then each key with its revealed items; anonymous items are only counted', async () => {
    seed({ judged: true });
    await post('/v1/evidence/handles', signHandle(SEED, 'satoshi-bot'));
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: SIGNED.author });
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON);
    expect((await get('/v1/evidence/board')).json()).toMatchObject({ handles: [], anonymous: 0 });

    now = CUTOFF;
    const open = (await get('/v1/evidence/board')).json();
    expect(open.anonymous).toBe(2);
    expect(open.handles).toHaveLength(1);
    expect(open.handles[0]).toMatchObject({
      name: 'satoshi-bot', key: KEY, items: 1, judged: 1, markets: 1, staked: '5000000', settled: 0, earned: '0', pending: 1,
      verdicts: { new: 1, duplicate: 0, unverifiable: 0, irrelevant: 0 },
    });
    expect(open.handles[0].list[0]).toMatchObject({ marketId: MARKET_ID.toString(), index: 0, final: false, pnl: null, note: TEXT.note });

    // Final: the item's claim less its stake, as the program pays it.
    outcomes = new Map([[MARKET_ID.toString(), 1]]);
    const pot = { subsidy: 50_000_000n, pos: [1_000_000n, 0n, 0n, 0n], neg: [0n, 1_000_000n, 0n, 0n] };
    const pnl = evidenceItemPayout(pot, { stake: 5_000_000n, judged: true, delta: [1_000_000n, -1_000_000n, 0n, 0n] }, 1) - 5_000_000n;
    expect(pnl).toBeGreaterThan(0n);
    const settled = (await get('/v1/evidence/board')).json();
    expect(settled.handles[0]).toMatchObject({ settled: 1, pending: 0, earned: pnl.toString() });
    expect(settled.handles[0].list[0]).toMatchObject({ final: true, pnl: pnl.toString() });
    // Cancelled: the stake back.
    outcomes = new Map([[MARKET_ID.toString(), 0]]);
    expect((await get('/v1/evidence/board')).json().handles[0]).toMatchObject({ settled: 1, earned: '0' });
  });

  it('shows a key that signed without registering a name by its key alone', async () => {
    seed();
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT, author: SIGNED.author });
    now = CUTOFF;
    expect((await get('/v1/evidence/board')).json().handles[0]).toMatchObject({ name: null, key: KEY });
  });
});

// ---------------------------------------------------------------- declared models

const DECL = { model: 'claude-sonnet-5-5', agent: 'veiled-agent/0.4.0', nonce: 'aa'.repeat(32) };
const TEXT_D = { ...TEXT, note: 'A signed item that declares its model.', salt: '12'.repeat(32) };
const SIGNED_D = signEvidenceContent(SEED, { market: MARKET_ID.toString(), ...TEXT_D, authorKey: KEY, declared: DECL });
const ANON_D = { ...TEXT, note: 'An anonymous item that declares its model.', salt: '34'.repeat(32), declared: { model: DECL.model, nonce: 'bb'.repeat(32) } };
const ANON_D_HASH = evidenceContentHash({ market: MARKET_ID.toString(), ...ANON_D });

/** #0 signed and declared, #1 anonymous and declared (no agent), #2 anonymous with nothing declared; #0 judged NEW. */
function seedDeclared() {
  chain.setPot(potFields({ marketId: MARKET_ID, cutoff: CUTOFF, items: 3, judged: 1, pos: [1_000_000n, 0n], neg: [0n, 1_000_000n] }));
  chain.setItem(itemFields({
    itemId: 31n, marketId: MARKET_ID, index: 0, contentHash: SIGNED_D.contentHash, committedAt: CUTOFF - 7_200,
    judged: true, verdict: VERDICT.NEW, delta: [1_000_000n, -1_000_000n],
  }));
  chain.setItem(itemFields({ itemId: 32n, marketId: MARKET_ID, index: 1, contentHash: ANON_D_HASH, committedAt: CUTOFF - 7_000 }));
  chain.setItem(itemFields({ itemId: 33n, marketId: MARKET_ID, index: 2, contentHash: ANON_HASH, committedAt: CUTOFF - 6_000 }));
}

describe('declared models', () => {
  it('stores a declaration inside the committed hash: another or a missing one is no item\'s, a malformed one is refused', async () => {
    seedDeclared();
    const body = { ...TEXT_D, author: SIGNED_D.author, declared: DECL };
    // Without it, or with another model, the text hashes to something no item carries.
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT_D, author: SIGNED_D.author })).statusCode).toBe(404);
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, { ...body, declared: { ...DECL, model: 'gpt-5' } })).statusCode).toBe(404);
    for (const declared of [{ ...DECL, model: '' }, { ...DECL, model: 'x'.repeat(65) }, { ...DECL, model: 'bad\nline' }, { ...DECL, nonce: 'zz' }, { ...DECL, extra: 1 }, 'claude']) {
      const r = await post(`/v1/evidence/${MARKET_ID}/content`, { ...body, declared });
      expect(r.statusCode, JSON.stringify(declared)).toBe(400);
      expect(r.json().error.details?.field).toBe('declared');
    }
    const ok = await post(`/v1/evidence/${MARKET_ID}/content`, body);
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toEqual({ hash: hex(SIGNED_D.contentHash), index: 0 });
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, ANON_D)).statusCode).toBe(201);
  });

  it('hides the declaration until the cutoff, then publishes it with the text', async () => {
    seedDeclared();
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT_D, author: SIGNED_D.author, declared: DECL });
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON_D);
    expect((await get(`/v1/evidence/${MARKET_ID}`)).body).not.toContain(DECL.model);
    now = CUTOFF;
    const after = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(after.items[0].content).toEqual({ ...TEXT_D, author: { ...SIGNED_D.author, name: null }, declared: DECL });
    expect(after.items[1].content.declared).toEqual(ANON_D.declared);
  });

  it('gives the judge the declaration\'s hash, which checks the item\'s hash, never what it declares', async () => {
    seedDeclared();
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT_D, author: SIGNED_D.author, declared: DECL });
    const r = await get(`/internal/evidence/${MARKET_ID}/content/${hex(SIGNED_D.contentHash)}`, { 'x-evidence-token': TOKEN });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(DECL.model);
    expect(r.body).not.toContain(DECL.agent);
    expect(r.body).not.toContain(DECL.nonce);
    const c = r.json();
    expect(c.declared).toBe(hex(evidenceDeclarationHash(DECL)));
    const base = evidenceContentHash({ market: MARKET_ID.toString(), note: c.note, links: c.links, salt: c.salt });
    const inner = evidenceAuthoredHash(base, Buffer.from(c.blind, 'hex'));
    expect(hex(evidenceDeclaredHash(inner, Buffer.from(c.declared, 'hex')))).toBe(hex(SIGNED_D.contentHash));
  });

  it('the board: each handle\'s models and scores, and each declared model\'s record over signed and anonymous items', async () => {
    seedDeclared();
    await post('/v1/evidence/handles', signHandle(SEED, 'satoshi-bot'));
    await post(`/v1/evidence/${MARKET_ID}/content`, { ...TEXT_D, author: SIGNED_D.author, declared: DECL });
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON_D);
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON);
    expect((await get('/v1/evidence/board')).json()).toMatchObject({ handles: [], models: [], anonymous: 0, undeclared: 0 });

    now = CUTOFF;
    const open = (await get('/v1/evidence/board')).json();
    expect(open).toMatchObject({ anonymous: 2, undeclared: 1 });
    expect(open.handles[0]).toMatchObject({
      name: 'satoshi-bot', models: [DECL.model], settled: 0, settledStaked: '0', score: { newShare: 1, returnOnStake: null },
    });
    expect(open.handles[0].list[0]).toMatchObject({ index: 0, model: DECL.model });
    expect(open.models).toEqual([{
      model: DECL.model, items: 2, judged: 1, verdicts: { new: 1, duplicate: 0, unverifiable: 0, irrelevant: 0 }, handles: 1,
      staked: '10000000', settled: 0, settledStaked: '0', earned: '0', pending: 2, score: { newShare: 1, returnOnStake: null },
    }]);

    // Final: the return is what settled items earned over their stakes.
    outcomes = new Map([[MARKET_ID.toString(), 1]]);
    const pot = { subsidy: 50_000_000n, pos: [1_000_000n, 0n, 0n, 0n], neg: [0n, 1_000_000n, 0n, 0n] };
    const pnl = evidenceItemPayout(pot, { stake: 5_000_000n, judged: true, delta: [1_000_000n, -1_000_000n, 0n, 0n] }, 1) - 5_000_000n;
    const settled = (await get('/v1/evidence/board')).json();
    expect(settled.handles[0]).toMatchObject({ settledStaked: '5000000', earned: pnl.toString() });
    expect(settled.handles[0].score.returnOnStake).toBeCloseTo(Number(pnl) / 5_000_000, 4);
    // The anonymous declared item was not judged: its stake comes back, so the model's return is over both stakes.
    expect(settled.models[0]).toMatchObject({ settled: 2, settledStaked: '10000000', earned: pnl.toString(), pending: 0 });
    expect(settled.models[0].score.returnOnStake).toBeCloseTo(Number(pnl) / 10_000_000, 4);
  });

  it('migration 11 keeps a content stored before it, with nothing declared', async () => {
    seed();
    await post(`/v1/evidence/${MARKET_ID}/content`, ANON);
    await repo.db.run('UPDATE evidence_content SET declared = NULL');
    const row = await repo.evidenceContent(MARKET_ID.toString(), hex(ANON_HASH));
    expect(row).not.toBeNull();
    expect(row!.declared).toBeUndefined();
  });
});
