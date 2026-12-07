// The evidence agent's longer notes and attached files: the send's flags, the checks that run before anything is spent,
// the content POST (files as base64, the hash over their manifest), what sent.json keeps (paths and manifests, never
// bytes), the repost that reads each file again, and the file links `show` prints once the cutoff reveals an item.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AgentConfig, type Sent, USAGE, evidenceInput, parseAgentArgs, prepareSend, recoveredRow, repostBody, runAgent,
} from '../src/agent/agent.js';
import { bytesToHex } from '../src/bytes.js';
import { type EvidenceItem, EVIDENCE_LIMITS, evidenceContentHash, evidenceFileManifest } from '../src/venue/evidence.js';
import { handleKeyOf, verifyEvidenceAuthor } from '../src/venue/evidence-author.js';

const API = 'http://api.test';
const CSV = new TextEncoder().encode('date,close\n2026-12-06,61.15\n2026-12-07,62.40\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

interface Call { url: string; method: string; body: unknown }

let dir: string;
let calls: Call[];
let lines: string[];
/** The API's answer to each request the agent makes; none by default, so any request shows up as a failure. */
let answer: (c: Call) => { status: number; json: unknown };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'veiled-agent-files-'));
  calls = [];
  lines = [];
  answer = () => ({ status: 599, json: { error: { message: 'no request expected' } } });
  // Every request the agent makes, to the API or to the RPC, goes through the global fetch.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const c: Call = {
      url: String(input instanceof Request ? input.url : input), method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    };
    calls.push(c);
    const a = answer(c);
    return new Response(JSON.stringify(a.json), { status: a.status, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const cfg = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  api: API, rpc: 'http://rpc.test', dir: join(dir, 'agent'), keypair: join(dir, 'no-such-keypair.json'), log: (l) => lines.push(l), ...extra,
});
const write = (name: string, data: Uint8Array | string) => {
  const p = join(dir, name);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, data);
  return p;
};
const flagsOf = (argv: string[]) => parseAgentArgs(['send', '42', ...argv]).flags;

describe('veiled-agent send: notes and files', () => {
  it('parses --note-file and repeated --file flags', () => {
    expect(parseAgentArgs(['send', '42', '--note-file', 'note.md', '--file', 'a.csv', '--file', 'b.pdf', '--link', 'https://a.example'])).toEqual({
      cmd: 'send', args: ['42'], flags: { 'note-file': ['note.md'], file: ['a.csv', 'b.pdf'], link: ['https://a.example'] },
    });
    expect(USAGE).toMatch(/--note-file <path>/);
    expect(USAGE).toMatch(/--file <path>/);
    expect(USAGE).toMatch(/6,000 characters/);
    expect(USAGE).toMatch(/2 files of at most\s+1 MiB each \(\.csv \.txt \.json \.pdf \.png \.jpg \.jpeg\)/);
    expect(USAGE).toMatch(/veiled-agent repost/);
  });

  it('takes exactly one of --note and --note-file, and at most 2 files', () => {
    const note = write('note.md', 'a fact');
    expect(() => evidenceInput(flagsOf(['--note', 'a fact', '--note-file', note]))).toThrow(/not both/);
    expect(() => evidenceInput(flagsOf(['--note', 'a', '--note', 'b']))).toThrow(/once/);
    expect(() => evidenceInput(flagsOf([]))).toThrow(/--note "…" or --note-file <path> is required/);
    expect(() => evidenceInput(flagsOf(['--note-file']))).toThrow(/--note-file needs a path/);
    // A third file is refused before any is read (these paths do not even exist).
    expect(() => evidenceInput(flagsOf(['--note', 'x', '--file', 'a.csv', '--file', 'b.csv', '--file', 'c.csv']))).toThrow(/at most 2 files/);
    expect(() => evidenceInput(flagsOf(['--note', 'x', '--file']))).toThrow(/--file needs a path/);
  });

  it('reads the note from a UTF-8 file, up to 6,000 characters', () => {
    const text = '1. 2026-12-06: SOL closed at 61.15 (source: the exchange\'s daily close).\n2. My arithmetic: …';
    expect(evidenceInput(flagsOf(['--note-file', write('n.md', `﻿${text}\n\n`)])).note).toBe(text);
    const max = 'x'.repeat(EVIDENCE_LIMITS.NOTE_CHARS);
    expect(evidenceInput(flagsOf(['--note-file', write('max.txt', max)])).note).toHaveLength(6_000);
    expect(() => evidenceInput(flagsOf(['--note-file', write('long.txt', `${max}y`)]))).toThrow(/6,001 characters; at most 6,000/);
    expect(() => evidenceInput(flagsOf(['--note', `${max}y`]))).toThrow(/at most 6,000/);
    expect(() => evidenceInput(flagsOf(['--note-file', write('bad.txt', Uint8Array.from([0x61, 0xc3, 0x28]))]))).toThrow(/not UTF-8/);
    expect(() => evidenceInput(flagsOf(['--note-file', write('empty.txt', '\n  \n')]))).toThrow(/empty/);
    expect(() => evidenceInput(flagsOf(['--note-file', join(dir, 'missing.md')]))).toThrow(/no such file/);
  });

  it('checks links as the API does', () => {
    expect(evidenceInput(flagsOf(['--note', 'x', '--link', 'https://a.example/1', '--link', 'https://b.example:443/2'])).links).toHaveLength(2);
    for (const bad of ['http://a.example', 'https://u:p@a.example', 'https://a.example:8443/x', `https://a.example/${'x'.repeat(500)}`, 'not a url']) {
      expect(() => evidenceInput(flagsOf(['--note', 'x', '--link', bad]))).toThrow(/--link/);
    }
    expect(() => evidenceInput(flagsOf(['--note', 'x', '--link', 'https://a.example', '--link', 'https://b.example', '--link', 'https://c.example'])))
      .toThrow(/at most 2 links/);
  });

  it('reads each file, names it by its base name and builds its manifest entry', () => {
    const csv = write('data/sol-close.csv', CSV);
    const png = write('chart.png', PNG);
    const input = evidenceInput(flagsOf(['--note', 'x', '--file', csv, '--file', png]));
    expect(input.files.map((f) => f.manifest)).toEqual([
      { name: 'sol-close.csv', type: 'text/csv', bytes: CSV.length, sha256: sha(CSV) },
      { name: 'chart.png', type: 'image/png', bytes: PNG.length, sha256: sha(PNG) },
    ]);
    expect(input.files.map((f) => f.path)).toEqual([csv, png]);
    const refused: [string, RegExp][] = [
      [write('page.html', '<p>'), /attach .*csv/],
      [write('fake.pdf', '<html>'), /not a PDF/],
      [write('fake.png', 'png'), /not a PNG/],
      [write('broken.json', '{"a":'), /JSON/],
      [write('My File.csv', 'a,b'), /file name/],
      [write('empty.csv', ''), /bytes/],
      [write('big.txt', new Uint8Array(EVIDENCE_LIMITS.FILE_BYTES + 1).fill(0x61)), /1,048,577 bytes; a file is at most 1 MiB/],
      [join(dir, 'data'), /not a file/],
      [join(dir, 'missing.csv'), /no such file/],
    ];
    for (const [path, msg] of refused) expect(() => evidenceInput(flagsOf(['--note', 'x', '--file', path])), path).toThrow(msg);
    expect(evidenceInput(flagsOf(['--note', 'x', '--file', write('max.txt', new Uint8Array(EVIDENCE_LIMITS.FILE_BYTES).fill(0x61))])).files[0]!.manifest.bytes)
      .toBe(1_048_576);
    // Two files with one name (case aside) cannot both be attached.
    expect(() => evidenceInput(flagsOf(['--note', 'x', '--file', csv, '--file', write('other/SOL-CLOSE.CSV', CSV)]))).toThrow(/two files are named/);
  });

  it('refuses a bad note, link or file before the wallet, the pot, a deposit or a commit', async () => {
    const csv = write('a.csv', CSV);
    const bad: [string[], RegExp][] = [
      [['--note', 'x', '--file', write('fake.pdf', '<html>')], /fake\.pdf: not a PDF/],
      [['--note', 'x', '--file', join(dir, 'missing.csv')], /missing\.csv: no such file/],
      [['--note', 'x', '--file', write('big.csv', new Uint8Array(EVIDENCE_LIMITS.FILE_BYTES + 1).fill(0x61))], /at most 1 MiB/],
      [['--note', 'x', '--file', csv, '--file', csv, '--file', csv], /at most 2 files/],
      [['--note', 'x', '--file', csv, '--file', csv], /two files are named a\.csv/],
      [['--note', 'x'.repeat(6_001)], /at most 6,000/],
      [['--note', 'x', '--note-file', write('n.txt', 'y')], /not both/],
      [['--note', 'x', '--link', 'http://a.example'], /--link/],
    ];
    // A keypair that would sign is there: the refusal comes first all the same.
    const signer = write('kp.json', JSON.stringify(Array.from(Keypair.generate().secretKey)));
    for (const [argv, msg] of bad) {
      await expect(runAgent(['send', '42', ...argv], cfg({ keypair: signer })), argv.join(' ').slice(0, 80)).rejects.toThrow(msg);
    }
    // No request at all: no pot read, no quote, no deposit, no relay, no RPC call.
    expect(calls).toEqual([]);

    // A good item gets past the checks: its first request is the pot (here past its cutoff, so it stops there).
    answer = (c) => (c.method === 'GET' && c.url === `${API}/v1/evidence/42` ? { status: 200, json: { pot: { cutoff: 1, address: 'x', stake: '5000000' }, forecast: [], items: [] } } : { status: 599, json: {} });
    await expect(runAgent(['send', '42', '--note', 'x', '--file', csv], cfg({ keypair: signer }))).rejects.toThrow(/cutoff/);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${API}/v1/evidence/42`]);
  });
});

describe('veiled-agent: what a send commits, posts and keeps', () => {
  it('posts each file as base64 and commits a hash over the manifest', () => {
    const input = evidenceInput(flagsOf(['--note', 'a dated fact', '--link', 'https://a.example', '--file', write('sol.csv', CSV), '--file', write('scan.pdf', PDF)]));
    const salt = 'ab'.repeat(32);
    const prep = prepareSend(42n, input, { salt });
    expect(prep.body).toEqual({
      note: 'a dated fact', links: ['https://a.example'], salt,
      files: [
        { name: 'sol.csv', type: 'text/csv', data: Buffer.from(CSV).toString('base64') },
        { name: 'scan.pdf', type: 'application/pdf', data: Buffer.from(PDF).toString('base64') },
      ],
    });
    // The API's view: decode each file, rebuild its manifest entry, hash the content with it.
    const rebuilt = prep.body.files!.map((f) => evidenceFileManifest(f.name, new Uint8Array(Buffer.from(f.data, 'base64'))));
    const base = { market: '42', note: 'a dated fact', links: ['https://a.example'], salt };
    expect(prep.contentHash).toEqual(evidenceContentHash({ ...base, files: rebuilt }));
    expect(prep.contentHash).not.toEqual(evidenceContentHash(base));
    // Another file under the same name is another hash.
    expect(evidenceContentHash({ ...base, files: [rebuilt[0]!, { ...rebuilt[1]!, sha256: sha(new TextEncoder().encode('%PDF-other')) }] })).not.toEqual(prep.contentHash);
  });

  it('a signed and declared item: the signature and the declaration cover the manifest too', () => {
    const seed = new Uint8Array(32).fill(7);
    const handle = { seed: bytesToHex(seed), key: handleKeyOf(seed) };
    const declared = { model: 'claude-sonnet-5-5', nonce: 'cd'.repeat(32) };
    const input = evidenceInput(flagsOf(['--note', 'x', '--file', write('a.csv', CSV)]));
    const prep = prepareSend(42n, input, { handle, declared, salt: 'ab'.repeat(32) });
    const content = { market: '42', note: 'x', links: [], salt: 'ab'.repeat(32), files: [input.files[0]!.manifest], declared };
    expect(prep.contentHash).toEqual(evidenceContentHash({ ...content, authorKey: handle.key }));
    expect(prep.body.author?.key).toBe(handle.key);
    expect(verifyEvidenceAuthor(content, prep.body.author!, prep.contentHash)).toBe(true);
    expect(verifyEvidenceAuthor({ ...content, files: [] }, prep.body.author!, prep.contentHash)).toBe(false);
    expect(prep.body.declared).toEqual(declared);
  });

  it('sent.json keeps each file by manifest entry and path, never its bytes', () => {
    const csvPath = write('sol.csv', CSV);
    const input = evidenceInput(flagsOf(['--note', 'x', '--file', csvPath]));
    const { kept, contentHash } = prepareSend(42n, input, { salt: 'ab'.repeat(32) });
    expect(kept).toEqual({
      marketId: '42', contentHash: bytesToHex(contentHash), note: 'x', links: [], salt: 'ab'.repeat(32),
      files: [{ name: 'sol.csv', type: 'text/csv', bytes: CSV.length, sha256: sha(CSV), path: csvPath }],
    });
    expect(JSON.stringify(kept)).not.toContain(Buffer.from(CSV).toString('base64'));
  });
});

describe('veiled-agent repost', () => {
  const row = (prep: ReturnType<typeof prepareSend>, extra: Partial<Sent> = {}): Sent => ({
    ...prep.kept, itemId: '7', item: 'ItemAddr', tx: 'sig', at: '2026-12-07T00:00:00.000Z', ...extra,
  });
  const record = (rows: Sent[]) => {
    mkdirSync(join(dir, 'agent'), { recursive: true });
    writeFileSync(join(dir, 'agent', 'sent.json'), JSON.stringify(rows, null, 2));
  };

  it('posts the kept content again, reading each file from its path', async () => {
    const csvPath = write('sol.csv', CSV);
    const prep = prepareSend(42n, evidenceInput(flagsOf(['--note', 'x', '--file', csvPath, '--file', write('c.png', PNG)])), { salt: 'ab'.repeat(32) });
    const other = prepareSend(43n, evidenceInput(flagsOf(['--note', 'y'])), { salt: 'cd'.repeat(32) });
    record([row(prep), row(other, { itemId: '8' })]);
    answer = () => ({ status: 201, json: { index: 3 } });
    // No keypair is needed to post content.
    await runAgent(['repost', '42'], cfg({ keypair: undefined }));
    expect(calls).toEqual([{ url: `${API}/v1/evidence/42/content`, method: 'POST', body: prep.body }]);
    expect(lines).toContain('item 7 (market 42): content posted, item #3');
    // The record itself never held the bytes.
    expect(readFileSync(join(dir, 'agent', 'sent.json'), 'utf8')).not.toContain(Buffer.from(CSV).toString('base64'));
  });

  it('refuses a file that changed since the commit, and posts nothing for it', async () => {
    const csvPath = write('sol.csv', CSV);
    const prep = prepareSend(42n, evidenceInput(flagsOf(['--note', 'x', '--file', csvPath])), { salt: 'ab'.repeat(32) });
    record([row(prep)]);
    writeFileSync(csvPath, `${new TextDecoder().decode(CSV)}2026-12-08,63.00\n`);
    await expect(runAgent(['repost', '42'], cfg())).rejects.toThrow(/1 item\(s\) not posted: 7/);
    expect(calls).toEqual([]);
    expect(lines.join('\n')).toMatch(/file sol\.csv .* changed since the commit/);
    expect(() => repostBody(row(prep))).toThrow(/changed since the commit/);
    // Gone is refused as well; restored, it posts again.
    rmSync(csvPath);
    expect(() => repostBody(row(prep))).toThrow(/no such file/);
    writeFileSync(csvPath, CSV);
    expect(repostBody(row(prep))).toEqual(prep.body);
  });

  it('re-signs a signed row with the handle (the same signature) and checks the committed hash', () => {
    const seed = new Uint8Array(32).fill(9);
    const handle = { seed: bytesToHex(seed), key: handleKeyOf(seed) };
    const prep = prepareSend(42n, evidenceInput(flagsOf(['--note', 'x', '--file', write('a.json', '{"close":61.15}')])), { handle, salt: 'ab'.repeat(32) });
    expect(repostBody(row(prep), handle)).toEqual(prep.body);
    expect(() => repostBody(row(prep), null)).toThrow(/handle/);
    // A row whose hash was not committed over this manifest is refused.
    expect(() => repostBody(row(prep, { contentHash: bytesToHex(evidenceContentHash({ market: '42', note: 'x', links: [], salt: 'ab'.repeat(32) })) }), handle))
      .toThrow(/not the committed/);
  });
});

describe('veiled-agent: revealed files', () => {
  it('show prints each revealed file with its full URL', async () => {
    const f = { name: 'sol.csv', type: 'text/csv', bytes: CSV.length, sha256: sha(CSV), url: `/v1/evidence/42/files/${sha(CSV)}` };
    const pot = {
      address: 'Pot', marketId: '42', n: 2, judge: 'Judge', stake: '5000000', subsidy: '10000000', balance: '15000000', cutoff: 1_796_000_000,
      items: 1, judged: 0, forecast: [5000, 5000], pos: ['0', '0'], neg: ['0', '0'], closed: false, revealed: true,
    };
    const item = {
      index: 0, itemId: '7', address: 'Item', contentHash: '00'.repeat(32), committedAt: 1, tx: null, stake: '5000000', verdict: 0, judged: false,
      pRefresh: null, pAfter: null, delta: ['0', '0'], receiptHash: null, claimed: false,
      content: { note: 'a dated fact', links: [], salt: 'ab'.repeat(32), files: [f] },
    };
    answer = () => ({ status: 200, json: { pot, forecast: [], items: [item] } });
    await runAgent(['show', '42'], cfg({ api: `${API}` }));
    expect(lines).toContain(`      file sol.csv (text/csv, ${CSV.length} B): ${API}/v1/evidence/42/files/${sha(CSV)}`);
  });

  it('recover keeps a revealed manifest only when it is the one the hash commits', () => {
    const files = [evidenceFileManifest('sol.csv', CSV)];
    const content = { market: '42', note: 'a fact', links: [], salt: 'ab'.repeat(32), files };
    const item: EvidenceItem = {
      itemId: 7n, marketId: 42n, index: 3, contentHash: evidenceContentHash(content), committedSlot: 1n, committedAt: 1_796_000_000n,
      stake: 1_000_000n, verdict: 0, judged: false, delta: [0n, 0n, 0n, 0n], pRefresh: [0, 0, 0, 0], pAfter: [0, 0, 0, 0],
      receiptHash: new Uint8Array(32), claimed: false, bump: 255, prepaid: 0n,
    };
    const revealed = { note: 'a fact', links: [], salt: 'ab'.repeat(32), files: files.map((x) => ({ ...x, url: `/v1/evidence/42/files/${x.sha256}` })) };
    const r = recoveredRow(item, 'ItemAddr', revealed);
    expect(r).toMatchObject({ note: 'a fact', files });
    expect(r.files![0]).not.toHaveProperty('url');
    expect(r.files![0]).not.toHaveProperty('path');
    // Without its files, or with another file, the text does not hash to the commit: the chain's fields only.
    expect(recoveredRow(item, 'ItemAddr', { ...revealed, files: [] })).toMatchObject({ note: '', salt: '' });
    expect(recoveredRow(item, 'ItemAddr', { ...revealed, files: [{ ...revealed.files[0]!, sha256: 'ee'.repeat(32) }] })).not.toHaveProperty('files');
  });
});
