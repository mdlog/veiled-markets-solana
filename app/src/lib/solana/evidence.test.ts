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

import { evidenceContentHash } from './evidence-sdk-shim';
import {
  EVIDENCE_NOTE_MAX,
  checkEvidenceInput,
  evidenceDue,
  evidenceMarketOf,
  invalidateEvidence,
  itemPayouts,
  parseEvidenceView,
  sendEvidence,
  type EvidenceItem,
  type EvidencePot,
} from './evidence';

const MARKET = '6900538206191021275';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const nowSec = () => Math.floor(Date.now() / 1000);

/** GET /v1/evidence/:marketId as the API serves it (strings for u64s, snake or camel case). */
function wirePot(over: Record<string, unknown> = {}) {
  return {
    pot: { market_id: MARKET, n: 2, stake: '5000000', subsidy: '50000000', balance: '50000000', cutoff: nowSec() + 3_600, items: 0, judged: 0, forecast: [5000, 5000, 0, 0], pos: ['0', '0', '0', '0'], neg: ['0', '0', '0', '0'], claimed: 0, closed: false, ...over },
    forecast: [{ t: nowSec() - 600, p: [5000, 5000], source: 'open' }],
    items: [],
  };
}

let posted: { url: string; body: { note: string; links: string[]; salt: string } }[] = [];
function stubFetch(pot: ReturnType<typeof wirePot>) {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      calls.push('post');
      const body = JSON.parse(String(init.body));
      posted.push({ url, body });
      return new Response(JSON.stringify({ hash: hex(evidenceContentHash({ market: MARKET, ...body })), index: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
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
});
afterEach(() => vi.unstubAllGlobals());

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
    stubFetch({ pot: null, forecast: [], items: [] } as unknown as ReturnType<typeof wirePot>);
    await expect(sendEvidence({ marketId: MARKET, note: 'Something relevant to say here.', links: [] })).rejects.toThrow(/no evidence pot/i);
    invalidateEvidence();
    stubFetch(wirePot({ closed: true }));
    await expect(sendEvidence({ marketId: MARKET, note: 'Something relevant to say here.', links: [] })).rejects.toThrow(/closed/i);
    expect(calls).not.toContain('engine:commit');
  });
});

describe('checkEvidenceInput', () => {
  it('takes a note up to 2,000 characters and up to two https links', () => {
    expect(checkEvidenceInput({ note: 'A short, clear note.', links: [] })).toBeNull();
    expect(checkEvidenceInput({ note: 'x'.repeat(EVIDENCE_NOTE_MAX), links: ['https://a.example/1', 'https://b.example/2'] })).toBeNull();
    expect(checkEvidenceInput({ note: '   ', links: [] })).toMatch(/Write/);
    expect(checkEvidenceInput({ note: 'x'.repeat(EVIDENCE_NOTE_MAX + 1), links: [] })).toMatch(/2,000/);
    expect(checkEvidenceInput({ note: 'ok note', links: ['http://plain.example'] })).toMatch(/https/);
    expect(checkEvidenceInput({ note: 'ok note', links: ['https://a.example', 'https://b.example', 'https://c.example'] })).toMatch(/two links/);
  });
});

describe('parseEvidenceView reads the wire, camel or snake case', () => {
  it('reads the pot, the forecast path in seconds and the items', () => {
    const v = parseEvidenceView({
      pot: { marketId: MARKET, n: 3, stake: 5000000, subsidy: '50000000', cutoff: 1_800_000_000, items: 2, judged: 1, forecast: [6000, 3000, 1000, 0], pos: ['1', '2', '3', '0'], neg: [0, 0, 0, 0], closed: false },
      forecast: [{ t: 1_799_000_000_000, p: [5000, 3000, 2000], source: 'open' }, { t: 1_799_000_100, p: [6000, 3000, 1000], source: 'item', index: 0 }],
      items: [
        { index: 0, itemId: '42', contentHash: 'ab'.repeat(32), committedAt: 1_799_000_050, tx: 'Sig1', verdict: 1, judged: true, pRefresh: [5000, 3000, 2000], pAfter: [6000, 3000, 1000], receiptHash: 'cd'.repeat(32), claimed: false },
        { index: 1, item_id: '43', content_hash: 'ef'.repeat(32), committed_at: 1_799_000_060, tx: 'Sig2', verdict: 0, judged: false, p_refresh: null, p_after: null, receipt_hash: null, claimed: false, content: { note: 'n', links: [], salt: '00'.repeat(32) } },
      ],
    }, MARKET);
    expect(v.pot).toMatchObject({ marketId: MARKET, n: 3, stake: 5_000_000n, subsidy: 50_000_000n, cutoff: 1_800_000_000, forecast: [6000, 3000, 1000], pos: [1n, 2n, 3n], closed: false });
    expect(v.forecast.map((f) => f.t)).toEqual([1_799_000_000, 1_799_000_100]);
    expect(v.items[1]).toMatchObject({ itemId: '43', judged: false, verdict: 0, pAfter: null, content: { note: 'n' } });
  });
});

const POT: EvidencePot = {
  marketId: MARKET, n: 2, stake: 5_000_000n, subsidy: 50_000_000n, cutoff: 0, items: 2, judged: 2, forecast: [7000, 3000],
  pos: [16_000_000n, 0n], neg: [0n, 24_000_000n], claimed: 0, closed: false,
};
const item = (over: Partial<EvidenceItem>): EvidenceItem => ({
  index: 0, itemId: '42', contentHash: 'ab'.repeat(32), committedAt: 0, tx: 'Sig', verdict: 1, judged: true,
  pRefresh: [5000, 5000], pAfter: [7000, 3000], receiptHash: null, claimed: false, ...over,
});

describe('what an item can pay', () => {
  it('shows the payout per outcome while the market is open (design §3.3)', () => {
    expect(itemPayouts(item({}), POT)).toEqual([5_800_000n, 3_800_000n]);
    // Unjudged, or refused by the judge: the stake back whatever wins.
    expect(itemPayouts(item({ judged: false, verdict: 0, pRefresh: null, pAfter: null }), POT)).toEqual([5_000_000n, 5_000_000n]);
    expect(itemPayouts(item({ verdict: 2, pAfter: [5000, 5000] }), POT)).toEqual([5_000_000n, 5_000_000n]);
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

  it('reads what a vote receipt says, whatever fields it lacks', async () => {
    const { aiReceiptSummary } = await import('./evidence');
    expect(aiReceiptSummary({ kind: 'vote', confidence: 0.97, reasoning: 'Unchanged.', sources: ['https://a.example', 7] })).toEqual({ confidence: 0.97, reasoning: 'Unchanged.', sources: ['https://a.example'] });
    expect(aiReceiptSummary({ answer: { confidence: '0.9' } })).toEqual({ confidence: 0.9, reasoning: null, sources: [] });
    expect(aiReceiptSummary(null)).toEqual({ confidence: null, reasoning: null, sources: [] });
    expect(aiReceiptSummary({ confidence: 3 })).toEqual({ confidence: null, reasoning: null, sources: [] });
  });
});
