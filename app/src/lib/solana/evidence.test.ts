// The evidence adapter (lib/solana/evidence.ts) against the API's wire (EVIDENCE-PLAN Task 5) and the settled rule:
// the client computes the content hash, commits it on chain first, and posts the content only after the commit.
// The engine is replaced by a recorder here (its proofs are the e2e specs' job); everything else is the real code.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const data = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});

const calls: string[] = [];
const committed: { contentHash?: Uint8Array; marketId?: string; stake?: bigint }[] = [];
vi.mock('./engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./engine')>()),
  getEngine: async () => ({
    sync: async () => ({ notes: [], balance: 100_000_000n, positions: [], history: [], leafCount: 0, trees: [], treeCount: 0, syncedAt: 0 }),
    evidence: async (a: { action: string; marketId: string; contentHash?: Uint8Array; stake?: bigint }) => {
      calls.push(`engine:${a.action}`);
      committed.push({ contentHash: a.contentHash, marketId: a.marketId, stake: a.stake });
      return { signature: 'CommitSig1111', signer: 'relayer', simulated: false, footprint: [], itemId: '4698460035404779765', item: 'Item1111', fee: 60_000n };
    },
  }),
}));
vi.mock('./private', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./private')>()),
  noteKeys: async () => ({ wallet: 'Wallet1111' }),
  refreshNotes: async () => [],
}));

import { evidenceContentHash, evidenceDeltas, evidenceFileManifest } from '@veiled/sdk/venue/evidence';
import { dropEvidenceFiles, loadEvidenceFiles } from './evidence-files';
import {
  EVIDENCE_FILE_ACCEPT,
  EVIDENCE_NOTE_MAX,
  authorLabel,
  checkEvidenceFileList,
  checkEvidenceInput,
  duplicateOfReceipt,
  judgeSupport,
  evidenceDue,
  evidenceFileHref,
  evidenceFileName,
  evidenceMarketOf,
  flushEvidenceContent,
  formatFileSize,
  invalidateEvidence,
  itemGains,
  itemPayouts,
  parseEvidenceView,
  readEvidenceFee,
  sendEvidence,
  VERDICT_HELP,
  VERDICT_LABEL,
  type EvidenceItem,
  type EvidencePot,
  type EvidenceViewWire,
  readEvidenceBoard,
  normalizeBoard,
  ownEvidence,
  ownEvidenceStatus,
  readEvidenceFiles,
} from './evidence';

const MARKET = '6900538206191021275';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const nowSec = () => Math.floor(Date.now() / 1000);

/** GET /v1/evidence/:marketId exactly as the API serves it: u64 amounts as decimal strings, times in Unix seconds. */
function wirePot(over: Partial<NonNullable<EvidenceViewWire['pot']>> = {}): EvidenceViewWire {
  return {
    pot: {
      address: 'Pot1111111111111111111111111111111111111111', marketId: MARKET, n: 2, judge: 'Judge111111111111111111111111111111111111111',
      funder: 'Funder11111111111111111111111111111111111111', stake: '5000000', subsidy: '50000000', balance: '50000000', cutoff: nowSec() + 3_600,
      items: 0, judged: 0, forecast: [5000, 5000], pos: ['0', '0'], neg: ['0', '0'], claimed: 0, closed: false, revealed: false, ...over,
    },
    forecast: [{ t: nowSec() - 600, p: [5000, 5000], source: 'open', tx: 'OpenSig111' }],
    items: [],
  };
}

const QUOTE = (o: { amount: string; expected_output: string; relayer_fee: string }) => ({
  action: 'evidence_commit', market: 'Pot1111', side: null, min_output: '0', slippage_bps: 0, pmamm_fee: '0', network_rent_lamports: '0',
  network_fee_lamports: '0', network_cost_usdc: '0', relayer_margin_usdc: '0', sol_usd: 0, creates_token_account: false, price_before: null,
  price_after: null, avg_price: null, fee_recipient: 'Fee1111', valid_until_suggested: nowSec() + 600, max_fee: '1000000', listed: null, buy_cap: null,
  evidence: { market_id: MARKET, pot: 'Pot1111', item: null, stake: '5000000', cutoff: nowSec() + 3_600, creates_item_account: true, payout: null, winner: null },
  ...o,
});

type PostedBody = { note: string; links: string[]; salt: string; files?: { name: string; type: string; data: string }[] };
let posted: { url: string; body: PostedBody }[] = [];
/** What the content route answers; 200 stores the content. */
let postStatus = 200;
/**
 * The hash the API's content route checks: each posted file decoded from base64 and run through evidenceFileManifest
 * (its type must be the posted one), the manifest in the hash.
 */
function apiHash(body: PostedBody): string {
  const files = (body.files ?? []).map((f) => {
    const m = evidenceFileManifest(f.name, new Uint8Array(Buffer.from(f.data, 'base64')));
    if (m.type !== f.type) throw new Error(`files: type ${f.type} is not ${m.type}`);
    return m;
  });
  return hex(evidenceContentHash({ market: MARKET, note: body.note, links: body.links, salt: body.salt, ...(files.length ? { files } : {}) }));
}
function stubFetch(pot: EvidenceViewWire, quote: () => Response = () => new Response('{}', { status: 503 })) {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/v1/quote')) {
      calls.push('quote');
      return quote();
    }
    if (init?.method === 'POST') {
      calls.push('post');
      const body = JSON.parse(String(init.body)) as PostedBody;
      posted.push({ url, body });
      if (postStatus !== 200) return new Response('{}', { status: postStatus });
      return new Response(JSON.stringify({ hash: apiHash(body), index: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    calls.push('get');
    return new Response(JSON.stringify(pot), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
}

beforeEach(() => {
  localStorage.clear();
  invalidateEvidence();
  calls.length = 0;
  committed.length = 0;
  postStatus = 200;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('sendEvidence: hash first, commit on chain, then the content', () => {
  it('commits the hash of the exact content it then posts, and posts only after the commit', async () => {
    stubFetch(wirePot());
    const r = await sendEvidence({ marketId: MARKET, note: 'Visa reports Solana at 41% of adjusted volume for 1–20 Dec.', links: ['https://visaonchainanalytics.com/'] });
    expect(r).toMatchObject({ index: 3, tx: 'CommitSig1111' });
    expect(calls.indexOf('engine:commit')).toBeGreaterThan(-1);
    expect(calls.indexOf('post')).toBeGreaterThan(calls.indexOf('engine:commit'));
    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toMatch(new RegExp(`/v1/evidence/${MARKET}/content$`));
    const body = posted[0]!.body;
    expect(body.salt).toMatch(/^[0-9a-f]{64}$/);
    // The hash the engine committed is the SDK's hash of the posted content.
    expect(hex(committed[0]!.contentHash!)).toBe(hex(evidenceContentHash({ market: MARKET, note: body.note, links: body.links, salt: body.salt })));
    expect(committed[0]!.stake).toBe(5_000_000n);
    expect(evidenceMarketOf('4698460035404779765')).toBe(MARKET);
  });

  it('refuses a send after the pot’s cutoff, before any proof or post', async () => {
    stubFetch(wirePot({ cutoff: nowSec() - 1 }));
    await expect(sendEvidence({ marketId: MARKET, note: 'A late but very good piece of evidence.', links: [] })).rejects.toThrow(/closed/i);
    expect(calls).not.toContain('engine:commit');
    expect(calls).not.toContain('post');
  });

  it('refuses a market without a pot, and a closed pot', async () => {
    stubFetch({ pot: null, forecast: [], items: [] });
    await expect(sendEvidence({ marketId: MARKET, note: 'Something relevant to say here.', links: [] })).rejects.toThrow(/no evidence pot/i);
    invalidateEvidence();
    stubFetch(wirePot({ closed: true }));
    await expect(sendEvidence({ marketId: MARKET, note: 'Something relevant to say here.', links: [] })).rejects.toThrow(/closed/i);
    expect(calls).not.toContain('engine:commit');
  });
});

describe('checkEvidenceInput', () => {
  it('takes a note up to 6,000 characters and up to two https links', () => {
    expect(EVIDENCE_NOTE_MAX).toBe(6_000);
    expect(checkEvidenceInput({ note: 'A short, clear note.', links: [] })).toBeNull();
    expect(checkEvidenceInput({ note: 'x'.repeat(EVIDENCE_NOTE_MAX), links: ['https://a.example/1', 'https://b.example/2'] })).toBeNull();
    expect(checkEvidenceInput({ note: '   ', links: [] })).toMatch(/Write/);
    expect(checkEvidenceInput({ note: 'x'.repeat(EVIDENCE_NOTE_MAX + 1), links: [] })).toMatch(/6,000/);
    expect(checkEvidenceInput({ note: 'ok note', links: ['http://plain.example'] })).toMatch(/https/);
    expect(checkEvidenceInput({ note: 'ok note', links: ['https://a.example', 'https://b.example', 'https://c.example'] })).toMatch(/two links/);
  });
});

const enc = (t: string) => new TextEncoder().encode(t);
const CSV = enc('date,close\n2026-12-06,61.15\n2026-12-07,62.40\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PDF = enc('%PDF-1.7\n1 0 obj << >> endobj\n');
const file = (name: string, data: Uint8Array) => new File([data as BlobPart], name);
const NOTE = '1. 6 Dec 2026: Pyth SOL/USD closed at 61.15 (attached CSV, my own export). 2. The rules settle on the 7 Dec close.';
const ITEM_ID = '4698460035404779765';

describe('attached files: committed by their manifest, sent base64, kept until stored', () => {
  it('commits the hash with the files’ manifest and posts each file base64, after the commit', async () => {
    stubFetch(wirePot());
    const r = await sendEvidence({ marketId: MARKET, note: NOTE, links: ['https://pyth.network/price-feeds/crypto-sol-usd'], files: [file('sol close.csv', CSV), file('chart.png', PNG)] });
    expect(r).toMatchObject({ index: 3, contentSent: true, filesKept: true });
    expect(calls.indexOf('post')).toBeGreaterThan(calls.indexOf('engine:commit'));
    const body = posted[0]!.body;
    // The name is sent as the API takes it ("sol close.csv" → "sol_close.csv"); the bytes base64, exactly as read.
    expect(body.files).toEqual([
      { name: 'sol_close.csv', type: 'text/csv', data: Buffer.from(CSV).toString('base64') },
      { name: 'chart.png', type: 'image/png', data: Buffer.from(PNG).toString('base64') },
    ]);
    // The hash on chain is the SDK's hash of the content with the manifest: what the API recomputes from the body.
    const manifest = [evidenceFileManifest('sol_close.csv', CSV), evidenceFileManifest('chart.png', PNG)];
    const want = evidenceContentHash({ market: MARKET, note: body.note, links: body.links, salt: body.salt, files: manifest });
    expect(hex(committed[0]!.contentHash!)).toBe(hex(want));
    expect(hex(committed[0]!.contentHash!)).toBe(apiHash(body));
    // Without the files it would be another hash: a file cannot be dropped or swapped after the commit.
    expect(hex(want)).not.toBe(hex(evidenceContentHash({ market: MARKET, note: body.note, links: body.links, salt: body.salt })));
    // Stored, so the bytes are gone from this browser.
    expect(await loadEvidenceFiles(hex(want))).toBeNull();
    expect(ownEvidenceStatus(ITEM_ID)).toBe('stored');
  });

  it('an item without files posts and hashes as before (no "files" key)', async () => {
    stubFetch(wirePot());
    await sendEvidence({ marketId: MARKET, note: NOTE, links: [], files: [] });
    expect(posted[0]!.body).not.toHaveProperty('files');
    expect(ownEvidence(ITEM_ID)).not.toHaveProperty('files');
  });

  it('refuses a bad file before reading the pot, proving or relaying anything', async () => {
    stubFetch(wirePot());
    const refused = async (files: File[], why: RegExp) => {
      await expect(sendEvidence({ marketId: MARKET, note: NOTE, links: [], files })).rejects.toThrow(why);
      expect(calls).toEqual([]);
    };
    await refused([file('report.pdf', enc('<html>not a pdf</html>'))], /PDF files must start with %PDF-/);
    await refused([file('a.csv', CSV), file('b.csv', CSV), file('c.csv', CSV)], /at most 2 files/);
    await refused([file('big.txt', new Uint8Array(1_048_577).fill(0x61))], /1 MiB at most/);
    await refused([file('page.html', enc('<p>'))], /cannot be attached/);
    await refused([file('fake.png', enc('png'))], /not a PNG image/);
    await refused([file('data.json', enc('{"a":'))], /not valid JSON/);
    await refused([file('empty.txt', new Uint8Array(0))], /empty/);
    await refused([file('x.csv', CSV), file('X.CSV', CSV)], /Two files are named/);
    expect(posted).toEqual([]);
    expect(localStorage.getItem('veiled:evidence:v1')).toBeNull();
  });

  it('keeps only the manifest in localStorage, never the bytes', async () => {
    stubFetch(wirePot());
    const big = new Uint8Array(200_000).fill(0x61);
    await sendEvidence({ marketId: MARKET, note: NOTE, links: [], files: [file('table.txt', big), file('scan.pdf', PDF)] });
    const raw = localStorage.getItem('veiled:evidence:v1')!;
    expect(raw.length).toBeLessThan(2_000);
    expect(raw).not.toContain(Buffer.from(PDF).toString('base64'));
    const saved = JSON.parse(raw)[ITEM_ID];
    expect(saved.content.files).toEqual([evidenceFileManifest('table.txt', big), evidenceFileManifest('scan.pdf', PDF)]);
    for (const f of saved.content.files) expect(Object.keys(f)).toEqual(['name', 'type', 'bytes', 'sha256']);
    expect(ownEvidence(ITEM_ID)?.files?.map((f) => f.name)).toEqual(['table.txt', 'scan.pdf']);
  });

  it('a failed post keeps the bytes for the retry, which sends them and then drops them', async () => {
    stubFetch(wirePot());
    postStatus = 503;
    vi.useFakeTimers();
    const sending = sendEvidence({ marketId: MARKET, note: NOTE, links: [], files: [file('scan.pdf', PDF)] });
    await vi.runAllTimersAsync();
    const r = await sending;
    vi.useRealTimers();
    // No IndexedDB here: the bytes are in this tab's memory only, and the notice says so.
    expect(r).toMatchObject({ contentSent: false, filesKept: false, index: -1 });
    expect(ownEvidenceStatus(ITEM_ID)).toBe('pending');
    const hash = hex(committed[0]!.contentHash!);
    expect(await loadEvidenceFiles(hash)).toEqual([{ name: 'scan.pdf', type: 'application/pdf', data: PDF }]);
    // The next visit sends the content again, with the file.
    postStatus = 200;
    posted = [];
    expect(await flushEvidenceContent(MARKET)).toBe(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body.files).toEqual([{ name: 'scan.pdf', type: 'application/pdf', data: Buffer.from(PDF).toString('base64') }]);
    expect(ownEvidenceStatus(ITEM_ID)).toBe('stored');
    expect(await loadEvidenceFiles(hash)).toBeNull();
    expect(await flushEvidenceContent(MARKET)).toBe(0);
  });

  it('a retry whose bytes are gone marks the item "content not stored" instead of losing it silently', async () => {
    stubFetch(wirePot());
    postStatus = 503;
    vi.useFakeTimers();
    const sending = sendEvidence({ marketId: MARKET, note: NOTE, links: [], files: [file('sol.csv', CSV)] });
    await vi.runAllTimersAsync();
    await sending;
    vi.useRealTimers();
    // Another tab, or site data cleared: the manifest is still in localStorage, the bytes are not.
    await dropEvidenceFiles(hex(committed[0]!.contentHash!));
    postStatus = 200;
    posted = [];
    expect(await flushEvidenceContent(MARKET)).toBe(1);
    // Nothing posted (the hash needs the bytes), and the item says why.
    expect(posted).toEqual([]);
    expect(ownEvidenceStatus(ITEM_ID)).toBe('files-lost');
    expect(ownEvidence(ITEM_ID)?.files?.[0]?.name).toBe('sol.csv');
    expect(await flushEvidenceContent(MARKET)).toBe(0);
  });

  it('names a picked file as the API takes it, and checks the list in plain words', async () => {
    expect(EVIDENCE_FILE_ACCEPT).toBe('.csv,.txt,.json,.pdf,.png,.jpg,.jpeg');
    expect(evidenceFileName('Screenshot 2026-12-07 at 10.00.00.png')).toBe('Screenshot_2026-12-07_at_10.00.00.png');
    expect(evidenceFileName('.hidden (1).CSV')).toBe('hidden_1_.CSV');
    expect(evidenceFileName('ü.pdf')).toBe('file.pdf');
    expect(evidenceFileName(`${'a'.repeat(140)}.jpeg`)).toBe(`${'a'.repeat(95)}.jpeg`);
    expect(checkEvidenceFileList([{ name: 'a.csv', size: 10 }, { name: 'b.jpg', size: 1_048_576 }])).toBeNull();
    expect(checkEvidenceFileList([{ name: 'a.csv', size: 10 }, { name: 'b.csv', size: 10 }, { name: 'c.csv', size: 10 }])).toBe('Attach at most 2 files.');
    expect(checkEvidenceFileList([{ name: 'b.png', size: 2_000_000 }])).toBe('"b.png" is 1.91 MiB: a file can be 1 MiB at most.');
    expect(checkEvidenceFileList([{ name: 'deck.pptx', size: 10 }])).toMatch(/CSV, text, JSON, PDF, PNG or JPEG/);
    expect(formatFileSize(1)).toBe('1 byte');
    expect(formatFileSize(900)).toBe('900 bytes');
    expect(formatFileSize(2_048)).toBe('2.0 KiB');
    expect(formatFileSize(300_000)).toBe('293 KiB');
    expect(formatFileSize(1_048_576)).toBe('1.00 MiB');
    await expect(readEvidenceFiles([file('t.txt', Uint8Array.from([0xc3, 0x28]))])).rejects.toThrow(/UTF-8/);
    await expect(readEvidenceFiles([file('scan.jpg', PNG)])).rejects.toThrow(/not a JPEG image/);
    const ok = await readEvidenceFiles([file('scan.jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))]);
    expect(ok.manifest[0]).toMatchObject({ name: 'scan.jpeg', type: 'image/jpeg', bytes: 4 });
  });

  it('reads revealed files with their URL on the API, and links only the API’s file paths', () => {
    const sha = 'ab'.repeat(32);
    const wire = wirePot({ items: 1, revealed: true });
    const files = [{ name: 'sol.csv', type: 'text/csv', bytes: 46, sha256: sha, url: `/v1/evidence/${MARKET}/files/${sha}` }];
    wire.items = [{
      index: 0, itemId: '1', address: 'Item1111', contentHash: 'cd'.repeat(32), committedAt: nowSec() - 60, committedSlot: 1, tx: null, stake: '5000000',
      verdict: 0, judged: false, pRefresh: null, pAfter: null, delta: ['0', '0'], receiptHash: null, claimed: false, prepaid: '0', advance: '0',
      content: { note: 'a fact', links: [], salt: 'ef'.repeat(32), files },
    }];
    const got = parseEvidenceView(wire).items[0]!.content!.files!;
    expect(got).toEqual(files);
    expect(evidenceFileHref(got[0]!)).toBe(`/v1/evidence/${MARKET}/files/${sha}`);
    // Not public yet (this browser's own manifest), or not the API's path: no link.
    expect(evidenceFileHref({ ...got[0]!, url: undefined })).toBeNull();
    expect(evidenceFileHref({ ...got[0]!, url: 'javascript:alert(1)' })).toBeNull();
    expect(evidenceFileHref({ ...got[0]!, url: 'https://elsewhere.example/x.csv' })).toBeNull();
  });
});

describe('parseEvidenceView reads the API’s exact shape', () => {
  it('reads the pot, the forecast path and the items, with u64 strings as bigints', () => {
    const delta = evidenceDeltas([5000, 3000, 2000], [6000, 3000, 1000]).map(String);
    const v = parseEvidenceView({
      pot: {
        address: 'Pot111', marketId: MARKET, n: 3, judge: 'Judge111', funder: 'Funder111', stake: '5000000', subsidy: '50000000', balance: '60000000',
        cutoff: 1_800_000_000, items: 2, judged: 1, forecast: [6000, 3000, 1000], pos: ['1', '2', '3'], neg: ['0', '0', '0'], claimed: 0, closed: false, revealed: false,
      },
      forecast: [
        { t: 1_799_000_000, p: [5000, 3000, 2000], source: 'open', tx: 'OpenSig' },
        { t: null, p: [6000, 3000, 1000], source: 'item', index: 0, tx: 'JudgeSig' },
      ],
      items: [
        { index: 0, itemId: '42', address: 'Item42', contentHash: 'ab'.repeat(32), committedAt: 1_799_000_050, committedSlot: 900, tx: 'Sig1', stake: '5000000', verdict: 1, judged: true, pRefresh: [5000, 3000, 2000], pAfter: [6000, 3000, 1000], delta, receiptHash: 'cd'.repeat(32), claimed: false },
        { index: 1, itemId: '43', address: 'Item43', contentHash: 'ef'.repeat(32), committedAt: 1_799_000_060, committedSlot: 901, tx: null, stake: '5000000', verdict: 0, judged: false, pRefresh: null, pAfter: null, delta: ['0', '0', '0'], receiptHash: null, claimed: false, content: { note: 'n', links: [], salt: '00'.repeat(32) } },
      ],
    });
    expect(v.pot).toEqual({
      address: 'Pot111', marketId: MARKET, n: 3, judge: 'Judge111', funder: 'Funder111', stake: 5_000_000n, subsidy: 50_000_000n, balance: 60_000_000n,
      cutoff: 1_800_000_000, items: 2, judged: 1, forecast: [6000, 3000, 1000], pos: [1n, 2n, 3n], neg: [0n, 0n, 0n], claimed: 0, closed: false, revealed: false,
    });
    // A point the history has no block time for yet keeps t = null (the chart skips it).
    expect(v.forecast).toEqual([
      { t: 1_799_000_000, p: [5000, 3000, 2000], source: 'open', tx: 'OpenSig' },
      { t: null, p: [6000, 3000, 1000], source: 'item', index: 0, tx: 'JudgeSig' },
    ]);
    expect(v.items[0]).toMatchObject({ itemId: '42', address: 'Item42', committedSlot: 900, stake: 5_000_000n, delta: delta.map(BigInt), tx: 'Sig1' });
    expect(v.items[1]).toMatchObject({ itemId: '43', tx: null, judged: false, verdict: 0, pAfter: null, delta: [0n, 0n, 0n], content: { note: 'n' } });
  });

  it('reads a market without a pot', () => {
    expect(parseEvidenceView({ pot: null, forecast: [], items: [] })).toEqual({ pot: null, forecast: [], items: [] });
  });
});

describe('readEvidenceFee asks the relayer’s quote', () => {
  const ok = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  it('returns the quoted fee: the quote proves stake + fee and stakes exactly the stake', async () => {
    stubFetch(wirePot(), ok(QUOTE({ amount: '5350000', expected_output: '5000000', relayer_fee: '350000' })));
    await expect(readEvidenceFee(MARKET, 5_000_000n)).resolves.toBe(350_000n);
  });

  it('has no fallback: no quote, no fee', async () => {
    stubFetch(wirePot());
    await expect(readEvidenceFee(MARKET, 5_000_000n)).rejects.toBeTruthy();
  });

  it('refuses a quote for another stake', async () => {
    stubFetch(wirePot(), ok(QUOTE({ amount: '6350000', expected_output: '6000000', relayer_fee: '350000' })));
    await expect(readEvidenceFee(MARKET, 5_000_000n)).rejects.toThrow(/stake/i);
  });
});

const POT: EvidencePot = {
  address: 'Pot111', marketId: MARKET, n: 2, judge: 'Judge111', funder: 'Funder111', stake: 5_000_000n, subsidy: 50_000_000n, balance: 60_000_000n,
  cutoff: 0, items: 2, judged: 2, forecast: [7000, 3000], pos: [16_000_000n, 0n], neg: [0n, 24_000_000n], claimed: 0, closed: false, revealed: true,
};
/** An item; its `delta` is the chain's, the change in score its move made (zero until judged). */
const item = (over: Partial<EvidenceItem>): EvidenceItem => {
  const base: EvidenceItem = {
    index: 0, itemId: '42', address: 'Item42', contentHash: 'ab'.repeat(32), committedAt: 0, committedSlot: 1, tx: 'Sig', stake: 5_000_000n, verdict: 1,
    judged: true, pRefresh: [5000, 5000], pAfter: [7000, 3000], delta: [], receiptHash: null, claimed: false, prepaid: 0n, advance: 0n, ...over,
  };
  return over.delta ? base : { ...base, delta: base.judged && base.pRefresh && base.pAfter ? evidenceDeltas(base.pRefresh, base.pAfter) : [0n, 0n] };
};

describe('what an item can pay', () => {
  it('shows the payout per outcome while the market is open (design §3.3)', () => {
    expect(itemPayouts(item({}), POT)).toEqual([5_800_000n, 3_800_000n]);
    // Unjudged, or refused by the judge: the stake back whatever wins.
    expect(itemPayouts(item({ judged: false, verdict: 0, pRefresh: null, pAfter: null }), POT)).toEqual([5_000_000n, 5_000_000n]);
    expect(itemPayouts(item({ verdict: 2, pAfter: [5000, 5000] }), POT)).toEqual([5_000_000n, 5_000_000n]);
  });

  it('shows the gain or loss on the stake per outcome right after the verdict, and nothing before it', () => {
    expect(itemGains(item({}), POT)).toEqual([800_000n, -1_200_000n]);
    // The live Slovenia item on devnet: 7% to 35% for Yes on a 5 mUSDC stake pays +2.21 if Yes wins, −0.59 if No.
    const slovenia = item({ pRefresh: [700, 9300], pAfter: [3500, 6500] });
    expect(slovenia.delta).toEqual([44_240_000n, -11_760_000n]);
    expect(itemGains(slovenia, { ...POT, pos: [44_240_000n, 0n], neg: [0n, 11_760_000n] })).toEqual([2_212_000n, -588_000n]);
    // No move, whatever the verdict: the stake back either way.
    expect(itemGains(item({ verdict: 2, pAfter: [5000, 5000] }), POT)).toEqual([0n, 0n]);
    expect(itemGains(item({ judged: false, verdict: 0, pRefresh: null, pAfter: null }), POT)).toBeNull();
    // A gain shrinks when the subsidy cannot cover every gain for that outcome (r = B / (S·P_w) = 1e6 / (5e6 · 0.5)).
    expect(itemGains(item({}), { ...POT, subsidy: 1_000_000n, pos: [50_000_000n, 0n] })).toEqual([320_000n, -1_200_000n]);
  });

  it('offers the claim, less the relayer fee, once the market resolved for the item', () => {
    const due = evidenceDue(item({}), POT, { status: 'resolved', winner: 1 }, 60_000n);
    expect(due).toMatchObject({ state: 'claim', pay: 5_800_000n, receive: 5_740_000n });
  });

  it('shows a lost item with no claim when its payout does not exceed the relayer fee', () => {
    // The judge was sure of outcome 2, the item moved it all the way to outcome 1, and 2 won: the whole stake is lost.
    const lost = item({ pRefresh: [0, 10000], pAfter: [10000, 0] });
    const due = evidenceDue(lost, POT, { status: 'resolved', winner: 2 }, 60_000n);
    expect(due).toMatchObject({ state: 'lost', pay: 0n });
    expect(due).not.toHaveProperty('receive');
    // A partial loss still pays what is left of the stake.
    expect(evidenceDue(item({ pAfter: [10000, 0] }), POT, { status: 'resolved', winner: 2 }, 60_000n)).toMatchObject({ state: 'claim', pay: 1_250_000n });
    // A payout above zero but not above the fee is lost too: the pool would refuse the claim (AmountTooSmall).
    const thin = evidenceDue(item({ pRefresh: [0, 10000], pAfter: [9900, 100] }), POT, { status: 'resolved', winner: 2 }, 100_000n);
    expect(thin).toMatchObject({ state: 'lost', pay: 99_500n });
  });

  it('refunds the stake on a cancelled market, says open before, and claimed after', () => {
    expect(evidenceDue(item({}), POT, { status: 'cancelled', winner: null }, 60_000n)).toMatchObject({ state: 'refund', pay: 5_000_000n, receive: 4_940_000n });
    expect(evidenceDue(item({}), POT, { status: 'active', winner: null }, 60_000n)).toMatchObject({ state: 'open', perOutcome: [5_800_000n, 3_800_000n] });
    expect(evidenceDue(item({ claimed: true }), POT, { status: 'resolved', winner: 1 }, 60_000n).state).toBe('claimed');
  });

  it('offers the advance before the result, then pays the rest at the claim (design §3.5)', () => {
    // The API sends the advance open now: a tenth of the stake for a NEW item, while the market is not final.
    const open = evidenceDue(item({ advance: 500_000n }), POT, { status: 'active', winner: null }, 60_000n);
    expect(open).toMatchObject({ state: 'open', perOutcome: [5_800_000n, 3_800_000n], advance: 500_000n, prepaid: 0n });
    expect(evidenceDue(item({ advance: 500_000n }), POT, { status: 'closed', winner: null }, 60_000n)).toMatchObject({ state: 'waiting', advance: 500_000n });
    // Taken: the payouts are unchanged in all; the claim pays them less the advance.
    const taken = item({ prepaid: 500_000n });
    expect(evidenceDue(taken, POT, { status: 'active', winner: null }, 60_000n)).toMatchObject({ state: 'open', advance: 0n, prepaid: 500_000n });
    expect(evidenceDue(taken, POT, { status: 'resolved', winner: 1 }, 60_000n)).toMatchObject({ state: 'claim', pay: 5_300_000n, receive: 5_240_000n, prepaid: 500_000n });
    expect(evidenceDue(taken, POT, { status: 'resolved', winner: 2 }, 60_000n)).toMatchObject({ state: 'claim', pay: 3_300_000n });
    expect(evidenceDue(taken, POT, { status: 'cancelled', winner: null }, 60_000n)).toMatchObject({ state: 'refund', pay: 4_500_000n });
    // An advance that already paid the whole of the worst outcome leaves nothing to claim there.
    const bold = item({ pRefresh: [10000, 0], pAfter: [500, 9500], prepaid: 487_500n });
    expect(evidenceDue(bold, POT, { status: 'resolved', winner: 1 }, 60_000n)).toMatchObject({ state: 'lost', pay: 0n, prepaid: 487_500n });
  });

  it('reads prepaid and the open advance from the API (absent from an older API: none)', () => {
    const wire = {
      pot: null, forecast: [],
      items: [{
        index: 0, itemId: '42', address: 'Item42', contentHash: 'ab'.repeat(32), committedAt: 0, committedSlot: 1, tx: null, stake: '5000000', verdict: 1,
        judged: true, pRefresh: [5000, 5000], pAfter: [7000, 3000], delta: ['16000000', '-24000000'], receiptHash: null, claimed: false,
      }],
    };
    expect(parseEvidenceView(wire).items[0]).toMatchObject({ prepaid: 0n, advance: 0n });
    const withAdvance = { ...wire, items: [{ ...wire.items[0]!, prepaid: '500000', advance: '0' }] };
    expect(parseEvidenceView(withAdvance).items[0]).toMatchObject({ prepaid: 500_000n, advance: 0n });
  });
});

describe('the AI resolver’s vote', () => {
  it('finds the receipt hash in a vote’s evidence string', async () => {
    const { aiReceiptHashOf, aiReceiptUrl } = await import('./evidence');
    const h = 'ab'.repeat(32);
    expect(aiReceiptHashOf(`https://veiled.mdloglabs.org/v1/ai/receipts/${h}`)).toBe(h);
    expect(aiReceiptHashOf(`/v1/ai/receipts/${h.toUpperCase()}`)).toBe(h);
    expect(aiReceiptHashOf('https://pyth.network/price-feeds/crypto-sol-usd')).toBeNull();
    expect(aiReceiptHashOf(`https://x.example/v1/ai/receipts/${h.slice(2)}`)).toBeNull();
    expect(aiReceiptUrl(h)).toBe(`/v1/ai/receipts/${h}`);
  });

  it('picks the AI voter’s vote among a market’s votes, with its receipt', async () => {
    const { aiVoteOf } = await import('./evidence');
    const h = 'cd'.repeat(32);
    const votes = [
      { voter: 'Someone111', outcome: 1, bond: '1000000', first: true, evidence: 'https://a.example', signature: 's1', slot: 1, block_time: 10 },
      { voter: 'AiKey111', outcome: 2, bond: '1000000', first: true, evidence: `https://veiled.mdloglabs.org/v1/ai/receipts/${h}`, signature: 's2', slot: 2, block_time: 20 },
    ];
    expect(aiVoteOf(votes, 'AiKey111')).toMatchObject({ outcome: 2, receiptHash: h, signature: 's2' });
    expect(aiVoteOf(votes, 'Nobody111')).toBeNull();
    expect(aiVoteOf(votes, '')).toBeNull();
  });

  it('reads what a vote receipt says: the confidence, the reasoning and the sources it fetched', async () => {
    const { aiReceiptSummary } = await import('./evidence');
    const fetchedAt = '2026-12-01T00:00:00.000Z';
    const r = {
      hash: 'ab'.repeat(32), kind: 'vote' as const, marketId: MARKET, revealAt: 1_800_000_000, redacted: false as const,
      receipt: {
        v: 1 as const, kind: 'vote' as const, market: MARKET, model: 'demo', promptSha256: ['cd'.repeat(32)],
        sources: [{ url: 'https://a.example', sha256: 'ef'.repeat(32), fetchedAt }, { url: 'https://b.example', sha256: null, fetchedAt, error: 'timeout' }],
        answer: { outcome: 2, confidence: 0.97, reasoning: 'Unchanged.' }, revealAt: 1_800_000_000,
      },
    };
    expect(aiReceiptSummary(r)).toEqual({ confidence: 0.97, reasoning: 'Unchanged.', sources: ['https://a.example'] });
    expect(aiReceiptSummary(null)).toEqual({ confidence: null, reasoning: null, sources: [] });
  });

  // Since 7 Dec 2026 a vote receipt carries what the answer rests on: the characters of the source it quotes (the
  // resolver found them in the text it read), from when the result is final, and the first of its two readings.
  it('reads what a vote rests on: the quote, the time the result is final from, and the two readings', async () => {
    const { voteBasis, utcMinute } = await import('./evidence');
    const fetchedAt = '2026-12-07T12:32:14.000Z';
    const base = {
      hash: 'ab'.repeat(32), kind: 'vote' as const, marketId: MARKET, revealAt: 1_796_646_734, redacted: false as const,
      receipt: {
        v: 1 as const, kind: 'vote' as const, market: MARKET, model: 'demo', promptSha256: ['cd'.repeat(32)],
        sources: [{ url: 'https://a.example', sha256: 'ef'.repeat(32), fetchedAt }],
        answer: { outcome: 2, confidence: 0.97, reasoning: 'Not below 85 cm.' }, revealAt: 1_796_646_734,
      },
    };
    // A receipt from before: nothing to show.
    expect(voteBasis(base)).toBeNull();
    expect(voteBasis(null)).toBeNull();
    const answer = { ...base.receipt.answer, sourceShows: '13:00+01:00: 89 cm', quote: '"timestamp": "2026-12-07T13:00:00+01:00", "value": 89.0', finalAt: '2026-12-07T12:00:00Z' };
    const full = { ...base, receipt: { ...base.receipt, answer, firstReading: { at: 1_796_646_134, outcome: 2, sources: [] } } };
    expect(voteBasis(full)).toEqual({
      sourceShows: '13:00+01:00: 89 cm',
      quote: '"timestamp": "2026-12-07T13:00:00+01:00", "value": 89.0',
      finalAt: '7 Dec 2026, 12:00 UTC',
      readings: ['7 Dec 2026, 12:22 UTC', '7 Dec 2026, 12:32 UTC'],
    });
    // One reading (the last minutes before the deadline), rules that name no time, and nothing quoted (the last call).
    expect(voteBasis({ ...base, receipt: { ...base.receipt, answer: { ...answer, finalAt: 'none', quote: 'none' } } })).toEqual({
      sourceShows: '13:00+01:00: 89 cm', quote: null, finalAt: null, readings: ['7 Dec 2026, 12:32 UTC'],
    });
    expect(utcMinute(Date.parse('2026-01-05T03:07:59Z'))).toBe('5 Jan 2026, 03:07 UTC');
  });
});

describe('duplicateOfReceipt names the earlier item', () => {
  const head = { hash: 'ab'.repeat(32), kind: 'evidence' as const, marketId: '3046565608907295194', revealAt: 1_796_283_000 };
  it('reads it from a receipt still redacted (before the cutoff)', () => {
    expect(duplicateOfReceipt({ ...head, redacted: true, index: 1, verdict: 2, pRefresh: [7300, 2700], pAfter: [7300, 2700], duplicateOf: 0 })).toBe(0);
  });
  it('reads it from a whole receipt (after the cutoff)', () => {
    const answer = { verdict: 2, pRefresh: [7300, 2700], pAfter: [7300, 2700], duplicateOf: 3, contentStatus: 'ok', refresh: { reasoning: 'r' }, item: { reasoning: 'i' } };
    expect(duplicateOfReceipt({ ...head, redacted: false, receipt: { v: 1, kind: 'evidence', market: head.marketId, index: 4, model: 'm', promptSha256: [], sources: [], answer, revealAt: head.revealAt } })).toBe(3);
  });
  it('is null for no receipt, or a verdict that names none', () => {
    expect(duplicateOfReceipt(null)).toBeNull();
    expect(duplicateOfReceipt({ ...head, redacted: true, index: 0, verdict: 1, pRefresh: [5000, 5000], pAfter: [6600, 3400], duplicateOf: null })).toBeNull();
  });
});

describe('what each verdict means, in one line under the item', () => {
  it('has a line for every verdict that has a label', () => {
    expect(Object.keys(VERDICT_HELP)).toEqual(Object.keys(VERDICT_LABEL));
    for (const line of Object.values(VERDICT_HELP)) expect(line.length).toBeGreaterThan(20);
  });

  it('says the forecast did not move for every verdict but "new"', () => {
    for (const v of [2, 3, 4] as const) expect(VERDICT_HELP[v]).toMatch(/forecast did not move/);
    expect(VERDICT_HELP[1]).not.toMatch(/did not move/);
  });

  it('names the three ways an item cannot be checked: no date, no linked page that holds it, content that never arrived', () => {
    expect(VERDICT_HELP[3]).toMatch(/date/);
    expect(VERDICT_HELP[3]).toMatch(/no page it links to holds it/);
    expect(VERDICT_HELP[3]).toMatch(/never reached/);
  });

  it('says what "new" rests on (a page the item links to), and that a duplicate may be of the market’s own source', () => {
    expect(VERDICT_HELP[1]).toMatch(/found the claim in a page the item links to/);
    expect(VERDICT_HELP[2]).toMatch(/An earlier item, or the market’s own resolution source, already said this/);
  });
});

describe('judgeSupport: the page and the characters an accepted item rests on, from its public receipt', () => {
  const head = { hash: 'ab'.repeat(32), kind: 'evidence' as const, marketId: '3046565608907295194', revealAt: 1_796_283_000 };
  const whole = (answer: Record<string, unknown>) => ({
    ...head, redacted: false as const,
    receipt: {
      v: 1 as const, kind: 'evidence' as const, market: head.marketId, index: 4, model: 'm', promptSha256: [], sources: [], revealAt: head.revealAt,
      answer: { verdict: 1, pRefresh: [5000, 5000], pAfter: [6600, 3400], duplicateOf: null, contentStatus: 'ok', refresh: { reasoning: 'r' }, item: { reasoning: 'i' }, ...answer },
    },
  });
  const support = { url: 'https://www.swpc.noaa.gov/text/3-day-forecast.txt', quote: ' The greatest expected 3 hr Kp for Dec 07-Dec 09 2026 is 3.67 ' };

  it('gives the host (without www), the link and the quote', () => {
    expect(judgeSupport(whole({ support }) as never)).toEqual({
      url: support.url, host: 'swpc.noaa.gov', quote: 'The greatest expected 3 hr Kp for Dec 07-Dec 09 2026 is 3.67',
    });
  });

  it('is null before the cutoff, for a receipt without it, for another verdict, and for anything but an http(s) page', () => {
    expect(judgeSupport(null)).toBeNull();
    expect(judgeSupport({ ...head, redacted: true, index: 0, verdict: 1, pRefresh: [5000, 5000], pAfter: [6600, 3400], duplicateOf: null })).toBeNull();
    expect(judgeSupport(whole({}) as never)).toBeNull();
    expect(judgeSupport(whole({ support, verdict: 3 }) as never)).toBeNull();
    expect(judgeSupport(whole({ support: { ...support, quote: '  ' } }) as never)).toBeNull();
    expect(judgeSupport(whole({ support: { ...support, url: 'javascript:alert(1)' } }) as never)).toBeNull();
    expect(judgeSupport(whole({ support: { ...support, url: 'not a url' } }) as never)).toBeNull();
    expect(judgeSupport(whole({ support: { url: 5, quote: 'q' } }) as never)).toBeNull();
  });
});

describe('the handles\' board', () => {
  const BOARD = {
    updatedAt: 1_800_000_000, anonymous: 2,
    handles: [{
      name: 'satoshi-bot', key: 'Key1111111111111111111111111111111111111111', items: 1, judged: 1, markets: 1, staked: '5000000', settled: 1,
      earned: '1250000', pending: 0, last: 1_799_990_000, verdicts: { new: 1, duplicate: 0, unverifiable: 0, irrelevant: 0 },
      list: [{ marketId: MARKET, index: 0, item: 'Item1111', stake: '5000000', verdict: 1, judged: true, final: true, pnl: '1250000', committedAt: 1_799_990_000, note: 'a fact' }],
    }],
  };

  it('reads GET /v1/evidence/board as the API serves it, and an empty board when there is none', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify(BOARD), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    // An API without scores or models: the settled stakes come from the listed items, the score from the counts.
    expect(await readEvidenceBoard()).toEqual({
      ...BOARD, models: [], undeclared: null,
      handles: [{ ...BOARD.handles[0], settledStaked: '5000000', score: { newShare: 1, returnOnStake: 0.25 }, models: [] }],
    });
    expect(urls[0]).toMatch(/\/v1\/evidence\/board$/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    expect(await readEvidenceBoard()).toMatchObject({ handles: [], anonymous: 0, models: [] });
  });

  it('keeps what the API sends: scores, models and the undeclared count', async () => {
    const model = {
      model: 'claude-sonnet-5-5', items: 2, judged: 1, verdicts: { new: 1, duplicate: 0, unverifiable: 0, irrelevant: 0 }, handles: 1,
      staked: '10000000', settled: 2, settledStaked: '10000000', earned: '1250000', pending: 0, score: { newShare: 1, returnOnStake: 0.125 },
    };
    const handle = { ...BOARD.handles[0], settledStaked: '5000000', score: { newShare: 1, returnOnStake: 0.25 }, models: ['claude-sonnet-5-5'] };
    const full = { ...BOARD, handles: [handle], models: [model], undeclared: 1 };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(full), { status: 200, headers: { 'content-type': 'application/json' } })));
    expect(await readEvidenceBoard()).toEqual(full);
    expect(normalizeBoard({ ...BOARD, handles: [{ ...BOARD.handles[0], settled: 0, list: [] }] }).handles[0]!.score).toEqual({ newShare: 1, returnOnStake: null });
  });

  it('labels a handle by its name, or by its key when it has none', () => {
    expect(authorLabel({ name: 'satoshi-bot', key: 'Key1111111111111111111111111111111111111111' })).toBe('satoshi-bot');
    expect(authorLabel({ name: null, key: 'ABCDefgh1111111111111111111111111111111WXYZ' })).toBe('key ABCD…WXYZ');
  });

  it('keeps a revealed item\'s author through parseEvidenceView', () => {
    const author = { key: 'Key1111111111111111111111111111111111111111', sig: 'ab'.repeat(64), name: 'satoshi-bot' };
    const wire = wirePot({ items: 1, revealed: true });
    wire.items = [{
      index: 0, itemId: '1', address: 'Item1111', contentHash: 'cd'.repeat(32), committedAt: nowSec() - 60, committedSlot: 1, tx: null, stake: '5000000',
      verdict: 0, judged: false, pRefresh: null, pAfter: null, delta: ['0', '0'], receiptHash: null, claimed: false, prepaid: '0', advance: '0',
      content: { note: 'a fact', links: [], salt: 'ef'.repeat(32), author },
    }];
    expect(parseEvidenceView(wire).items[0]!.content?.author).toEqual(author);
  });
});
