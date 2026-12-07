// Evidence pots in the API (EVIDENCE-PLAN Task 5): the content store (accepted only for an item already on chain with
// that hash, private until the pot's cutoff), the pot/item/forecast view read from chain, the internal token-protected
// routes the judge uses, and the receipt store (a judge receipt is redacted until its reveal time). Fastify inject
// over a fake cluster (test/helpers/evidence-env.ts). No network.
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Repository } from '../src/db/repository.js';
import {
  EVIDENCE_ITEM_BYTES, EVIDENCE_POT_BYTES, decodeEvidenceItem, decodeEvidencePot, evidenceContentHash, evidenceItemAddress, evidencePotAddress,
} from '../src/sdk.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { EvidenceService, EvidenceState } from '../src/venue/evidence.js';
import { EvidenceChain, encodeItem, encodePot, ixData, itemFields, potFields, VENUE } from './helpers/evidence-env.js';

const TOKEN = 'evidence-internal-token-0123456789abcdef';
const MARKET_ID = 424_242n;
const CUTOFF = 1_900_000_000;
const JUDGE = Keypair.generate().publicKey;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const SALT = 'ab'.repeat(32);
const CONTENT = { note: 'The ECB cut rates by 25 bp on 2026-12-03 (press release, 14:15 CET).', links: ['https://www.ecb.europa.eu/press/pr/date/2026/html/index.en.html'], salt: SALT };
const HASH = hex(evidenceContentHash({ market: MARKET_ID.toString(), ...CONTENT }));

let app: FastifyInstance;
let repo: Repository;
let chain: EvidenceChain;
let now = CUTOFF - 3_600;

async function makeApp(over: Record<string, string> = {}, viewTtlMs = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
  const tokenFile = join(dir, 'token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const cfg = loadConfig({
    RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: Keypair.generate().publicKey.toBase58(), LOG_LEVEL: 'silent',
    EVIDENCE_INTERNAL_TOKEN_FILE: tokenFile, RATE_EVIDENCE_PER_HOUR: '5', ...over,
  });
  const screening = new ScreeningService(new DenylistProvider(new Set()), new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: VENUE });
  const state = new EvidenceState(VENUE, chain.rpc as never, { historyMinMs: 0 });
  return buildApp({
    config: cfg, repo, clusters: {}, screening, rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }), version: 'test',
    evidence: new EvidenceService({ state, repo, now: () => now, viewTtlMs }),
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
  await repo.db.exec('DELETE FROM evidence_content; DELETE FROM evidence_receipts; DELETE FROM evidence_history; DELETE FROM evidence_item_txs; DELETE FROM cursors');
  chain = new EvidenceChain();
  now = CUTOFF - 3_600;
  app = await makeApp();
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
const post = (url: string, body: unknown, ip = '10.0.0.1', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: body as object, remoteAddress: ip, headers });

/** A pot on MARKET_ID with item 0 committed under HASH (and item 1 under another hash). */
function seed() {
  chain.setPot(potFields({ marketId: MARKET_ID, judge: JUDGE, cutoff: CUTOFF, items: 2, judged: 0 }));
  chain.setItem(itemFields({ itemId: 11n, marketId: MARKET_ID, index: 0, contentHash: Buffer.from(HASH, 'hex'), committedAt: CUTOFF - 7_200 }));
  chain.setItem(itemFields({ itemId: 12n, marketId: MARKET_ID, index: 1, contentHash: new Uint8Array(32).fill(9), committedAt: CUTOFF - 7_000 }));
  // An item of another market with the same hash does not count for MARKET_ID.
  chain.setItem(itemFields({ itemId: 13n, marketId: 999n, index: 0, contentHash: Buffer.from(HASH, 'hex') }));
}

describe('POST /v1/evidence/:marketId/content', () => {
  it('is 404 when no item of that market carries the hash on chain', async () => {
    seed();
    const other = { ...CONTENT, note: 'Something else entirely, never committed.' };
    const r = await post(`/v1/evidence/${MARKET_ID}/content`, other);
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('evidence_item_not_found');
    // The same content for a market whose item has that hash under another market id: the hash binds the market.
    const r2 = await post('/v1/evidence/999/content', CONTENT, '10.0.0.2');
    expect(r2.statusCode).toBe(404);
  });

  it('stores content whose hash matches an item, returns its hash and index; a re-POST is idempotent', async () => {
    seed();
    const r = await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ hash: HASH, index: 0 });
    const again = await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT, '10.0.0.3');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ hash: HASH, index: 0 });
  });

  it('refuses malformed bodies with 400', async () => {
    seed();
    let ip = 10;
    const bad = async (body: unknown, field: string) => {
      const r = await post(`/v1/evidence/${MARKET_ID}/content`, body, `10.0.1.${ip++}`);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.details?.field).toBe(field);
    };
    await bad({ ...CONTENT, links: ['http://example.org/a'] }, 'links');
    await bad({ ...CONTENT, links: ['https://a.example', 'https://b.example', 'https://c.example'] }, 'links');
    await bad({ ...CONTENT, links: [42] }, 'links');
    await bad({ ...CONTENT, links: ['https://user:pw@example.org/'] }, 'links');
    await bad({ ...CONTENT, links: 'https://example.org' }, 'links');
    await bad({ ...CONTENT, salt: 'ab'.repeat(31) }, 'salt');
    await bad({ ...CONTENT, salt: 'zz'.repeat(32) }, 'salt');
    await bad({ ...CONTENT, note: '' }, 'note');
    await bad({ ...CONTENT, note: 'x'.repeat(6_001) }, 'note');
    const r = await post('/v1/evidence/not-a-number/content', CONTENT, '10.0.2.1');
    expect(r.statusCode).toBe(400);
  });

  it('is rate limited per IP (RATE_EVIDENCE_PER_HOUR, 20 by default)', async () => {
    expect(loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'devnet' }).rate.evidencePerHour).toBe(20);
    seed();
    for (let i = 0; i < 5; i++) expect((await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT, '10.9.9.9')).statusCode).not.toBe(429);
    const r = await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT, '10.9.9.9');
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    // Another client is not affected, and reads are not counted against the content limit.
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT, '10.9.9.10')).statusCode).toBe(200);
  });
});

describe('GET /v1/evidence/:marketId', () => {
  it("keeps a market's view a few seconds, so every open page shares one chain read, and drops it when content arrives", async () => {
    await app.close();
    app = await makeApp({}, 5_000);
    seed();
    const first = await get(`/v1/evidence/${MARKET_ID}`);
    expect(first.statusCode).toBe(200);
    const reads = chain.calls.signatures;
    expect(reads).toBeGreaterThan(0);
    const again = await Promise.all([get(`/v1/evidence/${MARKET_ID}`), get(`/v1/evidence/${MARKET_ID}`)]);
    for (const r of again) expect(r.json()).toEqual(first.json());
    expect(chain.calls.signatures).toBe(reads);
    expect((await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT)).statusCode).toBe(201);
    await get(`/v1/evidence/${MARKET_ID}`);
    expect(chain.calls.signatures).toBeGreaterThan(reads);
  });

  it('answers pot null with empty lists for a market without a pot', async () => {
    const r = await get('/v1/evidence/5');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ pot: null, forecast: [], items: [] });
  });

  it('serves the pot and its items from chain, content hidden before the cutoff and shown (with its salt) after', async () => {
    seed();
    await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT);
    const before = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(before.pot).toMatchObject({
      address: evidencePotAddress(MARKET_ID).toBase58(), marketId: MARKET_ID.toString(), n: 2, judge: JUDGE.toBase58(), stake: '5000000',
      subsidy: '50000000', cutoff: CUTOFF, items: 2, judged: 0, forecast: [5000, 5000], closed: false, revealed: false,
    });
    expect(before.items.map((i: { index: number }) => i.index)).toEqual([0, 1]);
    expect(before.items[0]).toMatchObject({
      index: 0, itemId: '11', address: evidenceItemAddress(11n).toBase58(), contentHash: HASH, committedAt: CUTOFF - 7_200, judged: false, verdict: 0,
      pRefresh: null, pAfter: null, claimed: false, prepaid: '0', advance: '0',
    });
    expect(before.items[0].content).toBeUndefined();
    expect(JSON.stringify(before)).not.toContain(SALT);

    now = CUTOFF;
    const after = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(after.pot.revealed).toBe(true);
    expect(after.items[0].content).toEqual(CONTENT);
    expect(after.items[1].content).toBeUndefined();
  });

  it('builds the forecast path and the commit transactions from the pot and item histories', async () => {
    const pot = chain.setPot(potFields({ marketId: MARKET_ID, judge: JUDGE, cutoff: CUTOFF, items: 1, judged: 1, forecast: [7000, 3000] }));
    const item = chain.setItem(itemFields({
      itemId: 11n, marketId: MARKET_ID, index: 0, contentHash: Buffer.from(HASH, 'hex'), committedAt: 1_850_000_100, verdict: 1, judged: true,
      pRefresh: [5500, 4500], pAfter: [7000, 3000], delta: [15_750_000n, -24_250_000n], receiptHash: new Uint8Array(32).fill(4),
    }));
    const admin = Keypair.generate().publicKey;
    const open = chain.addTx({ slot: 10, blockTime: 1_850_000_000, keys: [admin, pot], data: ixData.open(5_000_000n, 50_000_000n, CUTOFF, JUDGE, [5000, 5000]) });
    // A failed judgement is ignored.
    chain.addTx({ slot: 15, blockTime: 1_850_000_050, keys: [JUDGE, pot, item], data: ixData.judge(0, [5000, 5000], [9000, 1000], 1, new Uint8Array(32)), err: { InstructionError: [0, { Custom: 1 }] } });
    const commit = chain.addTx({ slot: 20, blockTime: 1_850_000_100, keys: [Keypair.generate().publicKey, pot, item] });
    const judge = chain.addTx({ slot: 30, blockTime: 1_850_000_400, keys: [JUDGE, pot, item], data: ixData.judge(0, [5500, 4500], [7000, 3000], 1, new Uint8Array(32).fill(4)) });
    const refresh = chain.addTx({ slot: 40, blockTime: 1_850_000_900, keys: [JUDGE, pot], data: ixData.refresh([6800, 3200], new Uint8Array(32).fill(5)) });

    const body = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(body.forecast).toEqual([
      { t: 1_850_000_000, p: [5000, 5000], source: 'open', tx: open },
      { t: 1_850_000_400, p: [5500, 4500], source: 'refresh', index: 0, tx: judge },
      { t: 1_850_000_400, p: [7000, 3000], source: 'item', index: 0, tx: judge },
      { t: 1_850_000_900, p: [6800, 3200], source: 'refresh', tx: refresh },
    ]);
    expect(body.items[0]).toMatchObject({ tx: commit, verdict: 1, judged: true, pRefresh: [5500, 4500], pAfter: [7000, 3000], delta: ['15750000', '-24250000'], receiptHash: '04'.repeat(32) });
    // Judged NEW, no advance taken yet: a tenth of the stake is open (No would still pay 3.79).
    expect(body.items[0]).toMatchObject({ prepaid: '0', advance: '500000' });
    chain.setItem(itemFields({
      itemId: 11n, marketId: MARKET_ID, index: 0, contentHash: Buffer.from(HASH, 'hex'), committedAt: 1_850_000_100, verdict: 1, judged: true,
      pRefresh: [5500, 4500], pAfter: [7000, 3000], delta: [15_750_000n, -24_250_000n], receiptHash: new Uint8Array(32).fill(4), prepaid: 500_000n,
    }));
    expect((await get(`/v1/evidence/${MARKET_ID}`)).json().items[0]).toMatchObject({ prepaid: '500000', advance: '0' });

    // Stored: a second read asks only for what is new.
    const calls = { ...chain.calls };
    const again = (await get(`/v1/evidence/${MARKET_ID}`)).json();
    expect(again.forecast).toHaveLength(4);
    expect(chain.calls.transactions).toBe(calls.transactions);
  });
});

describe('internal routes (x-evidence-token)', () => {
  const receipt = (over: Record<string, unknown> = {}) => {
    const body = JSON.stringify({
      v: 1, kind: 'evidence', market: MARKET_ID.toString(), index: 0, model: 'claude-opus-5-5', promptSha256: ['aa'.repeat(32)],
      sources: [{ url: 'https://example.org', sha256: 'bb'.repeat(32), fetchedAt: '2026-12-03T00:00:00.000Z' }],
      answer: { verdict: 2, pRefresh: [6000, 4000], pAfter: [6000, 4000], duplicateOf: 0, contentStatus: 'ok', refresh: { reasoning: 'secret reasoning A' }, item: { reasoning: 'secret reasoning B' } },
      revealAt: CUTOFF, ...over,
    });
    return { hash: sha(body), kind: (over.kind as string) ?? 'evidence', marketId: MARKET_ID.toString(), revealAt: CUTOFF, body };
  };

  it('refuses a missing or wrong token on every internal route', async () => {
    seed();
    const cases: Record<string, string>[] = [{}, { 'x-evidence-token': 'nope' }, { 'x-evidence-token': `${TOKEN}x` }];
    for (const headers of cases) {
      expect((await get(`/internal/evidence/${MARKET_ID}/content/${HASH}`, headers)).statusCode).toBe(401);
      expect((await post('/internal/receipts', receipt(), '127.0.0.1', headers)).statusCode).toBe(401);
      expect((await get(`/internal/receipts/${receipt().hash}`, headers)).statusCode).toBe(401);
    }
  });

  it('answers 503 when no token file is configured', async () => {
    await app.close();
    app = await makeApp({ EVIDENCE_INTERNAL_TOKEN_FILE: '' });
    expect((await get(`/internal/evidence/${MARKET_ID}/content/${HASH}`, { 'x-evidence-token': TOKEN })).statusCode).toBe(503);
  });

  it('serves stored content to the judge before the cutoff (404 when none arrived)', async () => {
    seed();
    const h = { 'x-evidence-token': TOKEN };
    expect((await get(`/internal/evidence/${MARKET_ID}/content/${HASH}`, h)).statusCode).toBe(404);
    await post(`/v1/evidence/${MARKET_ID}/content`, CONTENT);
    const r = await get(`/internal/evidence/${MARKET_ID}/content/${HASH}`, h);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ hash: HASH, marketId: MARKET_ID.toString(), index: 0, itemId: '11', ...CONTENT });
    expect(typeof r.json().createdAt).toBe('number');
  });

  it('stores a receipt only when its hash is the sha256 of its body', async () => {
    const h = { 'x-evidence-token': TOKEN };
    const good = receipt();
    expect((await post('/internal/receipts', { ...good, hash: 'cd'.repeat(32) }, '127.0.0.1', h)).statusCode).toBe(400);
    expect((await post('/internal/receipts', { ...good, kind: 'vote' }, '127.0.0.1', h)).statusCode).toBe(400);
    expect((await post('/internal/receipts', { ...good, marketId: '7' }, '127.0.0.1', h)).statusCode).toBe(400);
    const r = await post('/internal/receipts', good, '127.0.0.1', h);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ hash: good.hash, created: true });
    expect((await post('/internal/receipts', good, '127.0.0.1', h)).json()).toEqual({ hash: good.hash, created: false });
  });

  it('redacts a judge receipt (verdict and numbers only) until its reveal time, then serves it whole', async () => {
    const good = receipt();
    await post('/internal/receipts', good, '127.0.0.1', { 'x-evidence-token': TOKEN });
    const before = await get(`/v1/evidence/receipts/${good.hash}`);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual({
      hash: good.hash, kind: 'evidence', marketId: MARKET_ID.toString(), index: 0, revealAt: CUTOFF, redacted: true,
      verdict: 2, pRefresh: [6000, 4000], pAfter: [6000, 4000], duplicateOf: 0,
    });
    expect(before.body).not.toContain('secret');
    now = CUTOFF;
    const after = await get(`/v1/evidence/receipts/${good.hash}`);
    expect(after.json()).toMatchObject({ hash: good.hash, kind: 'evidence', redacted: false, receipt: JSON.parse(good.body) });
    // Not a vote receipt.
    expect((await get(`/v1/ai/receipts/${good.hash}`)).statusCode).toBe(404);
  });

  it('gives the judge its own receipt whole before the reveal time, on the internal route only', async () => {
    const good = receipt();
    const h = { 'x-evidence-token': TOKEN };
    expect((await get(`/internal/receipts/${good.hash}`, h)).statusCode).toBe(404);
    await post('/internal/receipts', good, '127.0.0.1', h);
    const r = await get(`/internal/receipts/${good.hash}`, h);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ hash: good.hash, kind: 'evidence', marketId: MARKET_ID.toString(), revealAt: CUTOFF, receipt: JSON.parse(good.body) });
    // The public route still redacts it.
    expect((await get(`/v1/evidence/receipts/${good.hash}`)).json().redacted).toBe(true);
    expect((await get(`/internal/receipts/not-a-hash`, h)).statusCode).toBe(400);
    // A vote receipt is public as it is: not served here.
    const body = JSON.stringify({ v: 1, kind: 'vote', market: MARKET_ID.toString(), model: 'm', promptSha256: [], sources: [], answer: { outcome: 1, confidence: 0.95, reasoning: 'r' }, revealAt: now });
    const v = { hash: sha(body), kind: 'vote', marketId: MARKET_ID.toString(), revealAt: now + 10_000, body };
    await post('/internal/receipts', v, '127.0.0.1', h);
    expect((await get(`/internal/receipts/${v.hash}`, h)).statusCode).toBe(404);
  });

  it('serves vote receipts whole at /v1/ai/receipts/:hash, never redacted', async () => {
    const body = JSON.stringify({ v: 1, kind: 'vote', market: MARKET_ID.toString(), model: 'm', promptSha256: [], sources: [], answer: { outcome: 1, confidence: 0.95, reasoning: 'r' }, revealAt: now });
    const v = { hash: sha(body), kind: 'vote', marketId: MARKET_ID.toString(), revealAt: now + 10_000, body };
    expect((await post('/internal/receipts', v, '127.0.0.1', { 'x-evidence-token': TOKEN })).statusCode).toBe(201);
    const r = await get(`/v1/ai/receipts/${v.hash}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ hash: v.hash, kind: 'vote', marketId: MARKET_ID.toString(), revealAt: v.revealAt, redacted: false, receipt: JSON.parse(body) });
    expect((await get(`/v1/evidence/receipts/${v.hash}`)).statusCode).toBe(404);
    expect((await get(`/v1/ai/receipts/${'ee'.repeat(32)}`)).statusCode).toBe(404);
    expect((await get('/v1/ai/receipts/xyz')).statusCode).toBe(400);
  });
});


describe('test fixtures', () => {
  it('write accounts of the program\'s sizes that the SDK decoders read back (the item\'s bump, then prepaid, last)', () => {
    const pot = encodePot(potFields({ judge: JUDGE }));
    const item = encodeItem(itemFields({ itemId: 5n, verdict: 1, judged: true, prepaid: 500_000n }));
    expect(pot.length).toBe(EVIDENCE_POT_BYTES);
    expect(item.length).toBe(EVIDENCE_ITEM_BYTES);
    expect(decodeEvidencePot(pot).judge.equals(JUDGE)).toBe(true);
    expect(decodeEvidenceItem(item)).toMatchObject({ itemId: 5n, verdict: 1, judged: true, claimed: false, bump: 254, prepaid: 500_000n });
    // An item committed before the advance existed: 168 bytes, no advance taken.
    const legacy = encodeItem(itemFields({ itemId: 5n, verdict: 1, judged: true, legacy: true }));
    expect(legacy.length).toBe(EVIDENCE_ITEM_BYTES - 8);
    expect(decodeEvidenceItem(legacy)).toMatchObject({ itemId: 5n, bump: 254, prepaid: 0n });
  });
});
