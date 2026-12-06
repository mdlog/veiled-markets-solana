// The AI judge loop (EVIDENCE-PLAN Task 6): one item per call, strictly at pot.judged, receipt stored before the
// judge_evidence transaction, content missing 3 minutes after its commit judged unverifiable, at most 6 items per pot
// per hour, no double posting across a restart. Fake chain, fake API, fake AI.
import { createHash } from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { JudgeState, judgeNext, type JudgeDeps } from '../src/evidence-judge.js';
import {
  evidenceAuthorBlind, evidenceAuthoredHash, evidenceContentHash, evidenceDeclarationHash, evidenceDeclaredHash,
} from '../../../packages/sdk/src/venue/evidence.js';
import { memoryLogger } from '../src/log.js';
import {
  content, FakeAi, FakeApi, FakeEvidenceChain, hex, judgeDecision, META_HASH, METADATA, PROGRAM, STATUS,
} from './helpers/evidence-fake.js';

const MARKET = 424_242n;
const T0 = 1_800_000_000;
const CLOSE = T0 + 86_400;
const CUTOFF = T0 + 80_000;

let events: string[];
let chain: FakeEvidenceChain;
let api: FakeApi;
let ai: FakeAi;
let clock: { t: number };
let state: JudgeState;
const deps = (over: Partial<JudgeDeps> = {}): JudgeDeps => ({
  chain, sender: chain, programId: PROGRAM, api, ai, log: memoryLogger(), now: () => clock.t, state, ...over,
});

/** The judge_evidence instruction data of a sent transaction. */
function judged(i: number) {
  const d = Buffer.from(chain.sent[i]!.req.ix.data);
  return {
    index: d.readUInt32LE(8),
    pRefresh: [0, 1, 2, 3].map((k) => d.readUInt16LE(12 + 2 * k)),
    pAfter: [0, 1, 2, 3].map((k) => d.readUInt16LE(20 + 2 * k)),
    verdict: d.readUInt8(28),
    receiptHash: hex(d.subarray(29, 61)),
  };
}

beforeEach(async () => {
  events = [];
  chain = new FakeEvidenceChain(Keypair.generate().publicKey, events);
  api = new FakeApi(events);
  ai = new FakeAi(events);
  clock = { t: T0 };
  state = new JudgeState();
  chain.setPot({ marketId: MARKET, cutoff: CUTOFF });
  await chain.setMarket({ id: MARKET, n: 2, status: STATUS.ACTIVE, closeTs: CLOSE, resolutionDeadline: CLOSE + 86_400, metadataHash: META_HASH });
  api.metadata_.set(hex(META_HASH), METADATA);
});

describe('judgeNext', () => {
  it('judges the item at pot.judged: the AI forecasts, the receipt is stored first, then judge_evidence carries its sha256', async () => {
    for (const i of [0, 1]) {
      chain.addItem(MARKET, i, content(i), T0 - 600);
      api.addContent(MARKET, content(i));
    }
    expect(await judgeNext(deps())).toBe('judged');
    expect(events).toEqual(['ai:judge', 'receipt:evidence', 'send:judge']);

    const input = ai.judgeInputs[0]!;
    expect(input.market).toMatchObject({
      id: MARKET.toString(), question: METADATA.question, outcomes: ['Yes', 'No'], rules: METADATA.description, source: METADATA.resolutionSource, closeTs: CLOSE,
    });
    expect(input.earlier).toEqual([]);
    expect(input.item).toEqual({ index: 0, note: content(0).note, links: content(0).links });

    const ix = judged(0);
    expect(ix).toMatchObject({ index: 0, pRefresh: [6000, 4000, 0, 0], pAfter: [7500, 2500, 0, 0], verdict: 1 });
    const r = api.receipts[0]!;
    expect(ix.receiptHash).toBe(r.hash);
    expect(createHash('sha256').update(r.body).digest('hex')).toBe(r.hash);
    expect(r).toMatchObject({ kind: 'evidence', marketId: MARKET.toString(), revealAt: CUTOFF });
    const body = JSON.parse(r.body);
    expect(Object.keys(body)).toEqual(['v', 'kind', 'market', 'index', 'model', 'promptSha256', 'sources', 'answer', 'revealAt']);
    expect(body).toMatchObject({
      v: 1, kind: 'evidence', market: MARKET.toString(), index: 0, model: 'claude-opus-5-5', revealAt: CUTOFF,
      sources: [{ url: 'https://example.org/0', sha256: 'bb'.repeat(32) }],
      answer: { verdict: 1, pRefresh: [6000, 4000], pAfter: [7500, 2500], duplicateOf: null, contentStatus: 'ok', refresh: { reasoning: 'refresh' }, item: { reasoning: 'item' } },
    });

    // The next call judges item 1, with item 0 (accepted) as earlier evidence.
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(1).index).toBe(1);
    expect(ai.judgeInputs[1]!.earlier).toEqual([{ index: 0, note: content(0).note, links: content(0).links }]);
    expect(await judgeNext(deps())).toBe('idle');
  });

  it('starts from pot.judged, and passes only accepted (verdict new) earlier items', async () => {
    for (const i of [0, 1, 2]) {
      chain.addItem(MARKET, i, content(i), T0 - 600, i < 2 ? { judged: true, verdict: i === 0 ? 1 : 4 } : {});
      api.addContent(MARKET, content(i));
    }
    chain.setPot({ ...chain.pot(MARKET), judged: 2 });
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(0).index).toBe(2);
    expect(ai.judgeInputs[0]!.earlier.map((e) => e.index)).toEqual([0]);
  });

  it('content missing: waits until 3 minutes after its commit, then verdict 3 (unverifiable) with p_after == p_refresh', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 60);
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);

    clock.t = T0 - 60 + 180;
    // Even if the model answered "new", no content means unverifiable with the refreshed forecast.
    ai.judgeAnswer = (input) => judgeDecision(input, { verdict: 1, pAfter: [9000, 1000] });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toBeNull();
    expect(judged(0)).toMatchObject({ index: 0, verdict: 3, pRefresh: [6000, 4000, 0, 0], pAfter: [6000, 4000, 0, 0] });
    expect(JSON.parse(api.receipts[0]!.body).answer).toMatchObject({ verdict: 3, contentStatus: 'missing', pAfter: [6000, 4000] });
  });

  it('content that does not match the committed hash counts as missing', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    // Stored under the right key but with other text (a tampered store): the hash check refuses it.
    api.contents.set(`${MARKET}:${hex(chain.items.values().next().value!.contentHash)}`, { ...content(0), note: 'something else' });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toBeNull();
    expect(judged(0).verdict).toBe(3);
    expect(JSON.parse(api.receipts[0]!.body).answer.contentStatus).toBe('mismatch');
  });

  it('a signed item: its hash checks through the blind (no key), and the model gets only the text', async () => {
    const c = content(0);
    const blind = evidenceAuthorBlind(Keypair.generate().publicKey, c.salt);
    const committed = evidenceAuthoredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), blind);
    chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
    api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, blind: hex(blind) });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toEqual({ index: 0, note: c.note, links: c.links });
    expect(judged(0).verdict).toBe(1);
  });

  it('a signed item with a wrong blind, or none, counts as missing', async () => {
    const c = content(0);
    const blind = evidenceAuthorBlind(Keypair.generate().publicKey, c.salt);
    const committed = evidenceAuthoredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), blind);
    chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
    api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, blind: '00'.repeat(32) });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toBeNull();
    expect(JSON.parse(api.receipts[0]!.body).answer.contentStatus).toBe('mismatch');
  });

  it('a signed item that declares a model: its hash checks through the blind and the declaration\'s hash; the model gets only the text', async () => {
    const c = content(0);
    const blind = evidenceAuthorBlind(Keypair.generate().publicKey, c.salt);
    const declared = evidenceDeclarationHash({ model: 'claude-sonnet-5-5', nonce: 'cc'.repeat(32) });
    const committed = evidenceDeclaredHash(evidenceAuthoredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), blind), declared);
    chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
    api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, blind: hex(blind), declared: hex(declared) });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toEqual({ index: 0, note: c.note, links: c.links });
    expect(JSON.stringify(ai.judgeInputs[0])).not.toContain(hex(declared));
    expect(judged(0).verdict).toBe(1);
  });

  for (const bad of ['00'.repeat(32), 'not-hex']) {
    it(`a declared item whose declaration hash is ${bad === 'not-hex' ? 'malformed' : 'wrong'} counts as a mismatch`, async () => {
      const c = content(0);
      const declared = evidenceDeclarationHash({ model: 'gpt-5', agent: 'bot/1', nonce: 'dd'.repeat(32) });
      const committed = evidenceDeclaredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), declared);
      chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
      api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, declared: bad });
      expect(await judgeNext(deps())).toBe('judged');
      expect(ai.judgeInputs[0]!.item).toBeNull();
      expect(JSON.parse(api.receipts[0]!.body).answer.contentStatus).toBe('mismatch');
    });
  }

  it('an anonymous declared item with the right declaration hash is read', async () => {
    const c = content(0);
    const declared = evidenceDeclarationHash({ model: 'gpt-5', agent: 'bot/1', nonce: 'dd'.repeat(32) });
    const committed = evidenceDeclaredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), declared);
    chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
    api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, declared: hex(declared) });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toEqual({ index: 0, note: c.note, links: c.links });
  });

  it('a duplicate is verdict 2 citing the earlier index, and keeps p_after == p_refresh whatever the model said', async () => {
    for (const i of [0, 1]) {
      chain.addItem(MARKET, i, content(i), T0 - 600, i === 0 ? { judged: true, verdict: 1 } : {});
      api.addContent(MARKET, content(i));
    }
    chain.setPot({ ...chain.pot(MARKET), judged: 1 });
    ai.judgeAnswer = (input) => judgeDecision(input, { verdict: 2, duplicateOf: 0, pAfter: [9900, 100] });
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(0)).toMatchObject({ index: 1, verdict: 2, pRefresh: [6000, 4000, 0, 0], pAfter: [6000, 4000, 0, 0] });
    expect(JSON.parse(api.receipts[0]!.body).answer).toMatchObject({ verdict: 2, duplicateOf: 0, pAfter: [6000, 4000] });
  });

  it('judges at most 6 items per pot per rolling hour', async () => {
    for (let i = 0; i < 8; i++) {
      chain.addItem(MARKET, i, content(i), T0 - 600);
      api.addContent(MARKET, content(i));
    }
    const results: string[] = [];
    for (let i = 0; i < 8; i++) {
      results.push(await judgeNext(deps()));
      clock.t += 60;
    }
    expect(results).toEqual(['judged', 'judged', 'judged', 'judged', 'judged', 'judged', 'skipped', 'skipped']);
    expect(ai.judgeInputs).toHaveLength(6);
    clock.t = T0 + 3_601;
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(6).index).toBe(6);
  });

  it('restart resumes from the chain without double-posting; an unconfirmed send is not retried for a while', async () => {
    for (const i of [0, 1]) {
      chain.addItem(MARKET, i, content(i), T0 - 600);
      api.addContent(MARKET, content(i));
    }
    // The confirmation times out but the transaction landed: the chain moved on.
    chain.failNext.push({ stage: 'confirm', error: 'timeout', landed: true });
    expect(await judgeNext(deps())).toBe('skipped');
    expect(chain.pot(MARKET).judged).toBe(1);

    // A restart (fresh state) judges item 1, never item 0 again.
    state = new JudgeState();
    expect(await judgeNext(deps())).toBe('judged');
    expect(chain.sent.map((s) => Buffer.from(s.req.ix.data).readUInt32LE(8))).toEqual([0, 1]);

    // A send whose outcome is unknown (not landed): the same item is left alone for 90 s, with no new model call.
    chain.addItem(MARKET, 2, content(2), T0 - 600);
    api.addContent(MARKET, content(2));
    chain.failNext.push({ stage: 'confirm', error: 'timeout' });
    expect(await judgeNext(deps())).toBe('skipped');
    const calls = ai.judgeInputs.length;
    clock.t += 30;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs).toHaveLength(calls);
    clock.t += 120;
    expect(await judgeNext(deps())).toBe('judged');
    expect(chain.pot(MARKET).judged).toBe(3);
  });

  it('re-reads the pot after storing the receipt: if it moved on, nothing is sent', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    api.onReceipt = () => chain.setPot({ ...chain.pot(MARKET), judged: 1 });
    expect(await judgeNext(deps())).toBe('skipped');
    expect(chain.sent).toHaveLength(0);
  });

  it('no receipt stored, no transaction', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    api.failReceipts = true;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(chain.sent).toHaveLength(0);
  });

  it('ignores pots of another judge, closed pots, pots with nothing pending, and pots whose market is past close_ts', async () => {
    expect(await judgeNext(deps())).toBe('idle');
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    chain.setPot({ ...chain.pot(MARKET), judge: Keypair.generate().publicKey });
    expect(await judgeNext(deps())).toBe('idle');
    chain.setPot({ ...chain.pot(MARKET), judge: chain.payer, closed: true });
    expect(await judgeNext(deps())).toBe('idle');
    chain.setPot({ ...chain.pot(MARKET), closed: false });
    clock.t = CLOSE;
    expect(await judgeNext(deps())).toBe('idle');
    expect(ai.judgeInputs).toHaveLength(0);
  });

  it('a model failure puts the pot on cooldown: no model call on every tick', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    ai.judgeAnswer = () => {
      throw new Error('502');
    };
    expect(await judgeNext(deps())).toBe('skipped');
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs).toHaveLength(1);
    clock.t += 301;
    ai.judgeAnswer = (input) => judgeDecision(input);
    expect(await judgeNext(deps())).toBe('judged');
  });

  it('a dry run judges an item once and does not ask again', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    chain.dryRun = true;
    expect(await judgeNext(deps())).toBe('judged');
    expect(await judgeNext(deps())).toBe('idle');
    expect(ai.judgeInputs).toHaveLength(1);
  });
});
