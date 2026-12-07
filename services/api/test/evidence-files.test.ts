// Evidence items with longer notes and attached files in the API: POST /v1/evidence/:marketId/content takes up to two
// files as base64 (each checked as the SDK checks it, the manifest inside the committed hash), stores them with the
// content, publishes their manifest and a same-origin url from the pot's cutoff, serves the bytes at
// /v1/evidence/:marketId/files/:sha256 only from then (with headers that keep a browser from running them), and hands
// them to the judge as base64 on the internal content route. Fastify inject over the fake cluster of
// test/helpers/evidence-env.ts. No network.
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleKeyOf, signEvidenceContent } from '../../../packages/sdk/src/venue/evidence-author.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Repository } from '../src/db/repository.js';
import { SDK_EVIDENCE_LIMITS, evidenceContentHash, evidenceFileManifest } from '../src/sdk.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { EVIDENCE_LIMITS, EvidenceService, EvidenceState, evidenceFileHeaders } from '../src/venue/evidence.js';
import { EvidenceChain, itemFields, potFields, VENUE } from './helpers/evidence-env.js';

const TOKEN = 'evidence-internal-token-0123456789abcdef';
const MARKET_ID = 737_373n;
const M = MARKET_ID.toString();
const CUTOFF = 1_900_000_000;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const utf8 = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));

const CSV = utf8('date,close\n2026-12-04,60.92\n2026-12-05,61.10\n2026-12-06,61.15\n');
const PDF = utf8('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
/** A note at the new limit: numbered dated facts, 6,000 characters. */
const LONG_NOTE = Array.from({ length: 200 }, (_, i) => `${i + 1}. 2026-12-0${(i % 6) + 1}: SOL closed at ${60 + (i % 7)}.${i % 10}0 USDC. `)
  .join('')
  .slice(0, 6_000);
const TEXT = { note: LONG_NOTE, links: ['https://www.ecb.europa.eu/press/pr/date/2026/html/index.en.html'], salt: '5a'.repeat(32) };
const FILES = [
  { name: 'sol-close.csv', type: 'text/csv', data: b64(CSV) },
  { name: 'ecb-statement.pdf', type: 'application/pdf', data: b64(PDF) },
];
const MANIFEST = [evidenceFileManifest('sol-close.csv', CSV), evidenceFileManifest('ecb-statement.pdf', PDF)];
const HASH = hex(evidenceContentHash({ market: M, ...TEXT, files: MANIFEST }));
/** The old shape: no files, hashed as before. */
const PLAIN = { note: 'The ECB cut rates by 25 bp on 2026-12-03.', links: [], salt: '6b'.repeat(32) };
const PLAIN_HASH = hex(evidenceContentHash({ market: M, ...PLAIN }));
/** A signed item with a PNG: the signature covers the manifest. */
const SEED = new Uint8Array(32).fill(7);
const KEY = handleKeyOf(SEED);
const SIGNED_TEXT = { note: 'A chart of the close, signed.', links: [], salt: '7c'.repeat(32) };
const SIGNED_FILES = [{ name: 'chart.png', type: 'image/png', data: b64(PNG) }];
const SIGNED = signEvidenceContent(SEED, { market: M, ...SIGNED_TEXT, files: [evidenceFileManifest('chart.png', PNG)], authorKey: KEY });

let app: FastifyInstance;
let repo: Repository;
let chain: EvidenceChain;
let now = CUTOFF - 3_600;
let ip = 0;

async function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-files-'));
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
    evidence: new EvidenceService({ state, repo, now: () => now, viewTtlMs: 0 }),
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
  await repo.db.exec('DELETE FROM evidence_files; DELETE FROM evidence_content; DELETE FROM evidence_history; DELETE FROM evidence_item_txs; DELETE FROM cursors');
  chain = new EvidenceChain();
  now = CUTOFF - 3_600;
  app = await makeApp();
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
const post = (url: string, body: unknown) => app.inject({ method: 'POST', url, payload: body as object, remoteAddress: `10.8.${(++ip >> 8) & 255}.${ip & 255}` });
const postContent = (body: unknown) => post(`/v1/evidence/${M}/content`, body);

/** A pot on MARKET_ID: #0 with the CSV and the PDF, #1 the old shape (no files), #2 signed with a PNG. */
function seed() {
  chain.setPot(potFields({ marketId: MARKET_ID, cutoff: CUTOFF, items: 3, judged: 0 }));
  chain.setItem(itemFields({ itemId: 31n, marketId: MARKET_ID, index: 0, contentHash: Buffer.from(HASH, 'hex'), committedAt: CUTOFF - 7_200 }));
  chain.setItem(itemFields({ itemId: 32n, marketId: MARKET_ID, index: 1, contentHash: Buffer.from(PLAIN_HASH, 'hex'), committedAt: CUTOFF - 7_000 }));
  chain.setItem(itemFields({ itemId: 33n, marketId: MARKET_ID, index: 2, contentHash: SIGNED.contentHash, committedAt: CUTOFF - 6_000 }));
}

describe('limits', () => {
  it("are the SDK's: a 6,000-character note, 2 links, 2 files of 1 MiB; the content body 3.5 MiB", () => {
    expect(EVIDENCE_LIMITS).toMatchObject({ ...SDK_EVIDENCE_LIMITS, NOTE_CHARS: 6_000, FILES: 2, FILE_BYTES: 1_048_576, CONTENT_BODY_BYTES: 3_670_016 });
    // Two files at the limit as base64, a 6,000-character note of 6-byte escapes and two links fit the body.
    const worst = JSON.stringify({ note: '\u0001'.repeat(6_000), links: ['https://e.example/' + 'a'.repeat(480), 'https://e.example/' + 'b'.repeat(480)], salt: 'ab'.repeat(32) });
    expect(2 * 4 * Math.ceil(1_048_576 / 3) + worst.length + 2_000).toBeLessThan(EVIDENCE_LIMITS.CONTENT_BODY_BYTES);
  });
});

describe('POST /v1/evidence/:marketId/content with files', () => {
  it('stores a 6,000-character note with a CSV and a PDF whose manifest is inside the committed hash; a repeat is 200', async () => {
    seed();
    expect(TEXT.note).toHaveLength(6_000);
    const r = await postContent({ ...TEXT, files: FILES });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ hash: HASH, index: 0 });
    const again = await postContent({ ...TEXT, files: FILES });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ hash: HASH, index: 0 });
    const rows = await repo.db.all('SELECT position, name, type, bytes, sha256 FROM evidence_files ORDER BY position');
    expect(rows.map((x) => ({ ...x, position: Number(x.position), bytes: Number(x.bytes) }))).toEqual(MANIFEST.map((f, position) => ({ position, ...f })));
    // The same text without its files, or with them in the other order, or one byte changed, is another hash.
    expect((await postContent(TEXT)).statusCode).toBe(404);
    expect((await postContent({ ...TEXT, files: [FILES[1], FILES[0]] })).statusCode).toBe(404);
    expect((await postContent({ ...TEXT, files: [{ ...FILES[0], data: b64(utf8('date,close\n2026-12-06,61.16\n')) }, FILES[1]] })).statusCode).toBe(404);
  });

  it('still takes the old content without files, under the same hash as before (also with an empty list)', async () => {
    seed();
    expect(PLAIN_HASH).toBe(createHash('sha256').update(JSON.stringify({ v: 1, market: M, ...PLAIN })).digest('hex'));
    const r = await postContent(PLAIN);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ hash: PLAIN_HASH, index: 1 });
    expect((await postContent({ ...PLAIN, files: [] })).statusCode).toBe(200);
    expect(await repo.db.all('SELECT * FROM evidence_files')).toEqual([]);
  });

  it('checks a signed item over its manifest', async () => {
    seed();
    const r = await postContent({ ...SIGNED_TEXT, files: SIGNED_FILES, author: SIGNED.author });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ hash: hex(SIGNED.contentHash), index: 2 });
    // Without the file the hash is no item's; a signature over another manifest does not verify.
    expect((await postContent({ ...SIGNED_TEXT, author: SIGNED.author })).statusCode).toBe(404);
  });

  it('refuses files that are not base64, of another type than the extension, too big, too many, not what they claim, or of a type it never takes', async () => {
    seed();
    const bad = async (files: unknown, field: string, message?: RegExp) => {
      const r = await postContent({ ...TEXT, files });
      expect(r.statusCode, `${JSON.stringify(files).slice(0, 200)} → ${r.body}`).toBe(400);
      expect(r.json().error.code).toBe('bad_input');
      expect(r.json().error.details?.field).toBe(field);
      if (message) expect(r.json().error.message).toMatch(message);
    };
    const csv = FILES[0]!;
    // Base64, strictly: other alphabets, spaces, missing padding and non-zero padding bits are refused.
    await bad([{ ...csv, data: 'not base64!' }], 'files[0].data', /base64/);
    await bad([{ ...csv, data: csv.data.replace(/\+/g, '-').replace(/\//g, '_') + '-_' }], 'files[0].data', /base64/);
    await bad([{ ...csv, data: `${csv.data.slice(0, 8)}\n${csv.data.slice(8)}` }], 'files[0].data', /base64/);
    await bad([{ ...csv, data: b64(utf8('ab')).replace(/=+$/, '') }], 'files[0].data', /base64/);
    await bad([{ ...csv, data: 'YR==' }], 'files[0].data', /base64/);
    await bad([{ ...csv, data: 42 }], 'files[0].data');
    await bad([{ ...csv, data: '' }], 'files[0].data', /bytes/);
    // The type is the extension's.
    await bad([{ ...csv, type: 'text/plain' }], 'files[0].type', /text\/csv/);
    await bad([{ ...FILES[1], type: 'image/png' }], 'files[0].type');
    // Size: one byte over 1 MiB (decoded), and the base64 of it.
    await bad([{ name: 'big.txt', type: 'text/plain', data: b64(new Uint8Array(SDK_EVIDENCE_LIMITS.FILE_BYTES + 1).fill(0x61)) }], 'files[0].data', /1048576 bytes/);
    // At most two, with distinct names.
    await bad([csv, FILES[1], { ...csv, name: 'third.csv' }], 'files', /at most 2/);
    await bad([csv, { ...csv, name: 'SOL-CLOSE.CSV' }], 'files[1].name', /repeats/);
    // The bytes must be what the type says: a PDF starts with %PDF-.
    await bad([{ name: 'statement.pdf', type: 'application/pdf', data: b64(utf8('<html><script>alert(1)</script></html>')) }], 'files[0].data', /PDF/);
    await bad([{ name: 'chart.png', type: 'image/png', data: b64(utf8('GIF89a')) }], 'files[0].data', /PNG/);
    await bad([{ name: 'data.json', type: 'application/json', data: b64(utf8('{"a":')) }], 'files[0].data', /JSON/);
    // SVG, HTML and names with a path are never taken.
    await bad([{ name: 'chart.svg', type: 'image/svg+xml', data: b64(utf8('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')) }], 'files[0].name', /attach/);
    await bad([{ name: 'page.html', type: 'text/html', data: b64(utf8('<p>x</p>')) }], 'files[0].name', /attach/);
    await bad([{ ...csv, name: '../etc/passwd.csv' }], 'files[0].name');
    await bad([{ ...csv, name: 'a"b.csv' }], 'files[0].name');
    await bad('sol-close.csv', 'files');
    await bad([null], 'files[0]');
    // Nothing was stored by any of them.
    expect(await repo.db.all('SELECT * FROM evidence_files')).toEqual([]);
  });

  it('refuses a note over 6,000 characters', async () => {
    seed();
    const r = await postContent({ ...TEXT, note: `${TEXT.note}x`, files: FILES });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.details?.field).toBe('note');
  });

  it('takes a body of two 1 MiB files (the route limit is 3.5 MiB) and answers 413 above it', async () => {
    const big = new Uint8Array(SDK_EVIDENCE_LIMITS.FILE_BYTES).fill(0x61);
    const bigPdf = new Uint8Array(SDK_EVIDENCE_LIMITS.FILE_BYTES).fill(0x20);
    bigPdf.set(utf8('%PDF-1.4\n'));
    const files = [{ name: 'a.txt', type: 'text/plain', data: b64(big) }, { name: 'b.pdf', type: 'application/pdf', data: b64(bigPdf) }];
    const manifest = [evidenceFileManifest('a.txt', big), evidenceFileManifest('b.pdf', bigPdf)];
    const content = { ...TEXT, salt: '8d'.repeat(32) };
    const hash = evidenceContentHash({ market: M, ...content, files: manifest });
    chain.setPot(potFields({ marketId: MARKET_ID, cutoff: CUTOFF, items: 1 }));
    chain.setItem(itemFields({ itemId: 34n, marketId: MARKET_ID, index: 0, contentHash: hash }));
    const body = JSON.stringify({ ...content, files });
    expect(body.length).toBeGreaterThan(2_800_000);
    const r = await app.inject({ method: 'POST', url: `/v1/evidence/${M}/content`, payload: body, headers: { 'content-type': 'application/json' }, remoteAddress: '10.9.0.1' });
    expect(r.statusCode, r.body.slice(0, 300)).toBe(201);
    expect(r.json()).toEqual({ hash: hex(hash), index: 0 });
    const over = await app.inject({
      method: 'POST', url: `/v1/evidence/${M}/content`, payload: JSON.stringify({ ...content, pad: 'x'.repeat(EVIDENCE_LIMITS.CONTENT_BODY_BYTES) }),
      headers: { 'content-type': 'application/json' }, remoteAddress: '10.9.0.2',
    });
    expect(over.statusCode).toBe(413);
    // Other routes keep their limits: a handle registration of 20 KB is refused.
    const handle = await app.inject({ method: 'POST', url: '/v1/evidence/handles', payload: JSON.stringify({ name: 'x'.repeat(20_000) }), headers: { 'content-type': 'application/json' }, remoteAddress: '10.9.0.3' });
    expect(handle.statusCode).toBe(413);
  });
});

describe('reading files', () => {
  /** All three items posted. */
  async function postAll() {
    seed();
    expect((await postContent({ ...TEXT, files: FILES })).statusCode).toBe(201);
    expect((await postContent(PLAIN)).statusCode).toBe(201);
    expect((await postContent({ ...SIGNED_TEXT, files: SIGNED_FILES, author: SIGNED.author })).statusCode).toBe(201);
  }
  const fileUrl = (sha256: string, market = M) => `/v1/evidence/${market}/files/${sha256}`;

  it('lists no file before the cutoff, then each item\'s manifest with a same-origin url', async () => {
    await postAll();
    const before = await get(`/v1/evidence/${M}`);
    expect(before.statusCode).toBe(200);
    for (const f of MANIFEST) expect(before.body).not.toContain(f.sha256);
    expect(before.body).not.toContain('sol-close.csv');
    expect(before.json().items.every((i: { content?: unknown }) => i.content === undefined)).toBe(true);

    now = CUTOFF;
    const after = (await get(`/v1/evidence/${M}`)).json();
    expect(after.items[0].content).toEqual({ ...TEXT, files: MANIFEST.map((f) => ({ ...f, url: fileUrl(f.sha256) })) });
    expect(after.items[0].content.files[0]).toEqual({ name: 'sol-close.csv', type: 'text/csv', bytes: CSV.length, sha256: sha(CSV), url: `/v1/evidence/${M}/files/${sha(CSV)}` });
    // The old shape has no files key.
    expect(after.items[1].content).toEqual(PLAIN);
    expect(after.items[2].content).toMatchObject({ ...SIGNED_TEXT, files: [{ name: 'chart.png', type: 'image/png', bytes: PNG.length, sha256: sha(PNG), url: fileUrl(sha(PNG)) }], author: { key: KEY } });
  });

  it('answers 404 file_not_found before the cutoff, for a stored and an unknown file alike, without reading the store', async () => {
    await postAll();
    const reads = vi.spyOn(repo, 'evidenceFile');
    const stored = await get(fileUrl(sha(CSV)));
    const unknown = await get(fileUrl('ee'.repeat(32)));
    for (const r of [stored, unknown]) {
      expect(r.statusCode).toBe(404);
      expect(r.json().error.code).toBe('file_not_found');
      expect(r.headers['cache-control']).toBeUndefined();
    }
    expect(stored.body).toBe(unknown.body);
    // A market without a pot: the same 404.
    expect((await get(fileUrl(sha(CSV), '5'))).json().error.code).toBe('file_not_found');
    // Not a sha256: 400.
    expect((await get(fileUrl('xyz'))).statusCode).toBe(400);
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });

  it('serves the bytes from the cutoff with the stored type, nosniff, a sandboxing CSP, a disposition and a day of caching', async () => {
    await postAll();
    now = CUTOFF;
    const csv = await get(fileUrl(sha(CSV)));
    expect(csv.statusCode).toBe(200);
    expect(csv.rawPayload.equals(Buffer.from(CSV))).toBe(true);
    expect(csv.headers).toMatchObject({
      'content-type': 'text/csv',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-disposition': 'attachment; filename="sol-close.csv"',
      'cache-control': 'public, max-age=86400, immutable',
    });
    expect(Number(csv.headers['content-length'])).toBe(CSV.length);
    const pdf = await get(fileUrl(sha(PDF).toUpperCase()));
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.equals(Buffer.from(PDF))).toBe(true);
    expect(pdf.headers).toMatchObject({ 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="ecb-statement.pdf"' });
    const png = await get(fileUrl(sha(PNG)));
    expect(png.rawPayload.equals(Buffer.from(PNG))).toBe(true);
    expect(png.headers).toMatchObject({ 'content-type': 'image/png', 'content-disposition': 'inline; filename="chart.png"', 'content-security-policy': "default-src 'none'; sandbox" });
    // An unknown file, or a file of this market asked for under another market: 404.
    expect((await get(fileUrl('ee'.repeat(32)))).json().error.code).toBe('file_not_found');
    chain.setPot(potFields({ marketId: 999n, cutoff: CUTOFF - 10 }));
    expect((await get(fileUrl(sha(CSV), '999'))).statusCode).toBe(404);
  });

  it('gives the judge each file as base64 with its manifest entry before the cutoff', async () => {
    await postAll();
    const h = { 'x-evidence-token': TOKEN };
    const r = await get(`/internal/evidence/${M}/content/${HASH}`, h);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ hash: HASH, index: 0, ...TEXT, files: MANIFEST.map((f, i) => ({ ...f, data: [FILES[0]!.data, FILES[1]!.data][i] })) });
    // The keeper can check every file against the hash.
    const c = r.json() as { note: string; links: string[]; salt: string; files: { name: string; type: string; bytes: number; sha256: string; data: string }[] };
    const bytes = c.files.map((f) => new Uint8Array(Buffer.from(f.data, 'base64')));
    expect(bytes.map((b, i) => [b.length, sha(b)])).toEqual(c.files.map((f) => [f.bytes, f.sha256]));
    const manifest = c.files.map(({ name, type, bytes: n, sha256 }) => ({ name, type, bytes: n, sha256 }));
    expect(hex(evidenceContentHash({ market: M, note: c.note, links: c.links, salt: c.salt, files: manifest }))).toBe(HASH);
    // An item without files has no files key.
    expect((await get(`/internal/evidence/${M}/content/${PLAIN_HASH}`, h)).json().files).toBeUndefined();
  });
});

describe('evidenceFileHeaders', () => {
  it('downloads text and data files, shows images and PDFs in place, always under the sandbox', () => {
    for (const [type, disposition] of [
      ['text/csv', 'attachment'], ['text/plain', 'attachment'], ['application/json', 'attachment'],
      ['application/pdf', 'inline'], ['image/png', 'inline'], ['image/jpeg', 'inline'],
    ] as const) {
      expect(evidenceFileHeaders({ name: 'f', type })).toEqual({
        'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
        'content-disposition': `${disposition}; filename="f"`, 'cache-control': 'public, max-age=86400, immutable',
      });
    }
  });
});
