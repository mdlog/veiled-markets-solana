// The HTTP clients of the AI agent (API internal routes, resolver decisions) and the RPC memcmp read, over a fake
// fetch and a fake connection. No network.
import { createHash } from 'node:crypto';
import { Keypair, type PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { RpcChain } from '../src/chain.js';
import { HttpEvidenceAi, HttpEvidenceApi, receipt } from '../src/evidence-agent.js';

type Call = { url: string; init: RequestInit };
function fakeFetch(answer: (url: string) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const a = answer(url);
    return new Response(a.body === undefined ? '' : JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);

const FILE = { name: 'a.csv', type: 'text/csv', bytes: 2, sha256: 'ab'.repeat(32), data: 'YSw=' };

describe('HttpEvidenceApi', () => {
  it('sends x-evidence-token to the internal routes only; 404 is null; other errors throw without the token', async () => {
    const { f, calls } = fakeFetch((url) => {
      if (url.includes('/content/aa')) return { status: 200, body: { hash: 'aa', note: 'n', links: [], salt: 's', marketId: '1' } };
      if (url.includes('/content/cc')) return { status: 200, body: { hash: 'cc', note: 'n', links: [], salt: 's', marketId: '1', files: [FILE] } };
      if (url.includes('/content/')) return { status: 404, body: { error: 'evidence_content_not_found' } };
      if (url.endsWith('/internal/receipts')) return { status: 201, body: { created: true } };
      if (url.includes('/v1/venue/metadata/')) return { status: 200, body: { hash: 'm', metadata: { question: 'q', outcomeLabels: ['a', 'b'] } } };
      if (url.endsWith('/v1/evidence/7')) return { status: 200, body: { pot: null, items: [] } };
      return { status: 503, body: { error: 'evidence_disabled', message: 'evidence pots are not enabled' } };
    });
    const api = new HttpEvidenceApi('http://127.0.0.1:8787/', 'tok-0123456789abcdef', f);
    expect(await api.content('1', 'aa')).toEqual({ note: 'n', links: [], salt: 's' });
    // An item's files pass through as served (name, type, bytes, sha256 and the bytes as base64): the judge checks them.
    expect(await api.content('1', 'cc')).toEqual({ note: 'n', links: [], salt: 's', files: [FILE] });
    calls.splice(1, 1);
    expect(await api.content('1', 'bb')).toBeNull();
    await api.postReceipt({ hash: 'h', kind: 'evidence', marketId: '1', revealAt: 5, body: '{}' });
    expect(await api.metadata('m')).toEqual({ question: 'q', outcomeLabels: ['a', 'b'] });
    expect(await api.evidence('7')).toEqual({ pot: null, items: [] });
    await expect(api.evidence('8')).rejects.toThrow(/HTTP 503: evidence pots are not enabled/);
    expect(calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:8787/internal/evidence/1/content/aa', 'http://127.0.0.1:8787/internal/evidence/1/content/bb', 'http://127.0.0.1:8787/internal/receipts',
      'http://127.0.0.1:8787/v1/venue/metadata/m', 'http://127.0.0.1:8787/v1/evidence/7', 'http://127.0.0.1:8787/v1/evidence/8',
    ]);
    expect(calls.slice(0, 3).map((c) => header(c, 'x-evidence-token'))).toEqual(['tok-0123456789abcdef', 'tok-0123456789abcdef', 'tok-0123456789abcdef']);
    expect(calls.slice(3).map((c) => header(c, 'x-evidence-token'))).toEqual([null, null, null]);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ hash: 'h', kind: 'evidence', marketId: '1', revealAt: 5, body: '{}' });
  });
});

describe('HttpEvidenceAi', () => {
  it('posts to the resolver with x-internal-token; a non-200 throws', async () => {
    const { f, calls } = fakeFetch((url) => (url.endsWith('/internal/judge') ? { status: 200, body: { verdict: 1 } } : { status: 502, body: { error: 'The AI service failed; try again.' } }));
    const ai = new HttpEvidenceAi('http://127.0.0.1:18791', 'tok-0123456789abcdef', f);
    const input = { market: { id: '1', question: 'q', outcomes: ['a', 'b'], rules: '', source: null, closeTs: 1 }, earlier: [], item: null, now: '2026-12-03T00:00:00.000Z' };
    expect(await ai.judge(input)).toEqual({ verdict: 1 });
    // The judged item's files travel in the body with their bytes.
    const item = { index: 0, note: 'n', links: [], files: [{ name: 'a.csv', type: 'text/csv', sha256: 'ab'.repeat(32), data: 'YSw=' }] };
    await ai.judge({ ...input, item });
    expect(JSON.parse(String(calls[1]!.init.body)).item).toEqual(item);
    calls.splice(1, 1);
    await expect(ai.voteDecision({ market: input.market, evidence: [], now: input.now })).rejects.toThrow(/HTTP 502/);
    expect(calls.map((c) => [c.url, header(c, 'x-internal-token'), c.init.method])).toEqual([
      ['http://127.0.0.1:18791/internal/judge', 'tok-0123456789abcdef', 'POST'],
      ['http://127.0.0.1:18791/internal/vote-decision', 'tok-0123456789abcdef', 'POST'],
    ]);
  });
});

describe('receipt', () => {
  it('hashes the exact UTF-8 JSON it returns', () => {
    const r = receipt({ v: 1, kind: 'vote', market: '1', note: 'é' });
    expect(r.body).toBe('{"v":1,"kind":"vote","market":"1","note":"é"}');
    expect(r.hash).toBe(Buffer.from(r.bytes).toString('hex'));
    expect(r.hash).toBe(createHash('sha256').update(Buffer.from(r.body, 'utf8')).digest('hex'));
  });
});

describe('RpcChain.findAccounts', () => {
  it('asks getProgramAccounts with base64 memcmp filters', async () => {
    const program = Keypair.generate().publicKey;
    const owner = Keypair.generate().publicKey;
    let seen: unknown;
    const conn = {
      getProgramAccounts: async (id: PublicKey, cfg: unknown) => {
        seen = { id: id.toBase58(), cfg };
        return [{ pubkey: owner, account: { owner: program, data: Buffer.from([1, 2, 3]), lamports: 5 } }];
      },
    };
    const chain = new RpcChain(conn as never);
    const out = await chain.findAccounts(program, [{ offset: 0, bytes: Uint8Array.from([1, 2]) }, { offset: 16, bytes: Uint8Array.from([9]) }]);
    expect(seen).toEqual({
      id: program.toBase58(),
      cfg: { commitment: 'confirmed', filters: [{ memcmp: { offset: 0, encoding: 'base64', bytes: 'AQI=' } }, { memcmp: { offset: 16, encoding: 'base64', bytes: 'CQ==' } }] },
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.pubkey.equals(owner)).toBe(true);
    expect([...out[0]!.account.data]).toEqual([1, 2, 3]);
  });
});
