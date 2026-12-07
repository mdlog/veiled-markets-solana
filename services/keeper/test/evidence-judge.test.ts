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
  attach, content, FakeAi, FakeApi, FakeEvidenceChain, hex, judgeDecision, META_HASH, METADATA, PROGRAM, STATUS, type Content,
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

describe('the house forecast starts from the forecast on chain', () => {
  const two = () => {
    for (const i of [0, 1]) {
      chain.addItem(MARKET, i, content(i), T0 - 600);
      api.addContent(MARKET, content(i));
    }
  };

  it("a pot's first judgement sends none (the pot holds its opening split); the second sends the forecast the first left", async () => {
    two();
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]).not.toHaveProperty('forecast');
    expect(ai.judgeInputs[0]).not.toHaveProperty('forecastAt');
    expect(ai.judgeInputs[0]).not.toHaveProperty('earlierOmitted');
    expect(ai.judgeInputs[0]).not.toHaveProperty('lastTry');
    clock.t = T0 + 60;
    expect(await judgeNext(deps())).toBe('judged');
    // It sent the first judgement itself, so it knows when that forecast was posted.
    expect(ai.judgeInputs[1]).toMatchObject({ forecast: [7500, 2500], forecastAt: new Date(T0 * 1000).toISOString() });
  });

  it('it also sends what the house said the source showed then; after a restart that is not on record', async () => {
    two();
    ai.judgeAnswer = (input) => judgeDecision(input, { house: { changed: true, sourceNow: `Newest row 59.21. ${'x'.repeat(600)}` } });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]).not.toHaveProperty('sourceThen');
    clock.t = T0 + 60;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]!.sourceThen).toMatch(/^Newest row 59\.21\. x+$/);
    expect(ai.judgeInputs[1]!.sourceThen).toHaveLength(400);

    chain.addItem(MARKET, 2, content(2), T0 - 600);
    api.addContent(MARKET, content(2));
    state = new JudgeState();
    clock.t = T0 + 120;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[2]!.forecast).toEqual([7500, 2500]);
    expect(ai.judgeInputs[2]).not.toHaveProperty('sourceThen');
  });

  it("after a restart it reads what the source showed back from the last judgement's receipt", async () => {
    two();
    ai.judgeAnswer = (input) => judgeDecision(input, { house: { changed: true, sourceNow: 'Newest row 59.21.' } });
    expect(await judgeNext(deps())).toBe('judged');
    const first = api.receipts[0]!;
    const view = (receiptHash: string | null) => ({ pot: { cutoff: CUTOFF }, items: [{ index: 0, verdict: 1, judged: true, receiptHash }], forecast: [{ t: T0 - 30, p: [7500, 2500] }] });

    state = new JudgeState();
    api.views.set(MARKET.toString(), view(first.hash));
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]).toMatchObject({ forecast: [7500, 2500], forecastAt: new Date((T0 - 30) * 1000).toISOString(), sourceThen: 'Newest row 59.21.' });
  });

  it('a receipt that cannot be read, is not stored, or is of another forecast gives nothing, and holds nothing up', async () => {
    for (const i of [0, 1, 2, 3]) {
      chain.addItem(MARKET, i, content(i), T0 - 600);
      api.addContent(MARKET, content(i));
    }
    ai.judgeAnswer = (input) => judgeDecision(input, { house: { changed: true, sourceNow: 'Newest row 59.21.' } });
    expect(await judgeNext(deps())).toBe('judged');
    const first = api.receipts[0]!;
    const view = (index: number, receiptHash: string | null) => ({ pot: { cutoff: CUTOFF }, items: [{ index, verdict: 1, judged: true, receiptHash }] });

    // The API fails on the receipt.
    state = new JudgeState();
    api.views.set(MARKET.toString(), view(0, first.hash));
    api.failJudgeReceipt = true;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]!.forecast).toEqual([7500, 2500]);
    expect(ai.judgeInputs[1]).not.toHaveProperty('sourceThen');
    api.failJudgeReceipt = false;

    // No receipt under the hash the view names, and a view that names none.
    state = new JudgeState();
    api.views.set(MARKET.toString(), view(1, 'ee'.repeat(32)));
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[2]).not.toHaveProperty('sourceThen');

    // A receipt that left another forecast than the one on chain (not the last judgement's) is not it.
    state = new JudgeState();
    api.views.set(MARKET.toString(), view(2, first.hash));
    chain.setPot({ ...chain.pot(MARKET), forecast: [5000, 5000] });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[3]!.forecast).toEqual([5000, 5000]);
    expect(ai.judgeInputs[3]).not.toHaveProperty('sourceThen');
  });

  it('a house that said nothing of the source leaves nothing to send', async () => {
    two();
    expect(await judgeNext(deps())).toBe('judged');
    clock.t = T0 + 60;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]).not.toHaveProperty('sourceThen');
  });

  it("after a restart it says when it was posted once the API's forecast path ends at that forecast", async () => {
    two();
    expect(await judgeNext(deps())).toBe('judged');
    state = new JudgeState();
    api.views.set(MARKET.toString(), { pot: { cutoff: CUTOFF }, items: [], forecast: [{ t: T0 - 900, p: [5000, 5000] }, { t: T0 - 30, p: [7500, 2500] }] });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]).toMatchObject({ forecast: [7500, 2500], forecastAt: new Date((T0 - 30) * 1000).toISOString() });
  });

  it('a path that is behind the chain, or an API that fails, gives no time and holds nothing up', async () => {
    two();
    expect(await judgeNext(deps())).toBe('judged');
    state = new JudgeState();
    api.views.set(MARKET.toString(), { pot: { cutoff: CUTOFF }, items: [], forecast: [{ t: T0 - 900, p: [5000, 5000] }] });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]!.forecast).toEqual([7500, 2500]);
    expect(ai.judgeInputs[1]).not.toHaveProperty('forecastAt');

    chain.addItem(MARKET, 2, content(2), T0 - 600);
    api.addContent(MARKET, content(2));
    api.evidence = async () => {
      throw new Error('API down');
    };
    state = new JudgeState();
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[2]!.forecast).toEqual([7500, 2500]);
    expect(ai.judgeInputs[2]).not.toHaveProperty('forecastAt');
  });

  it('with more than 40 accepted items it sends the newest 40 and says how many it left out', async () => {
    for (let i = 0; i < 43; i++) {
      chain.addItem(MARKET, i, content(i), T0 - 600, i < 42 ? { judged: true, verdict: 1 } : {});
      api.addContent(MARKET, content(i));
    }
    chain.setPot({ ...chain.pot(MARKET), judged: 42, forecast: [6200, 3800] });
    expect(await judgeNext(deps())).toBe('judged');
    const input = ai.judgeInputs[0]!;
    expect(input.earlier.map((e) => e.index)).toEqual(Array.from({ length: 40 }, (_, k) => k + 2));
    expect(input.earlierOmitted).toBe(2);
    expect(input.forecast).toEqual([6200, 3800]);
  });

  it("the receipt carries what the verdict rests on: how the forecast was reached, the market source's read, the claim and the page's characters", async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    const marketSource = { url: 'https://example.org/source', sha256: 'ee'.repeat(32), fetchedAt: '2026-12-03T00:00:00.000Z', chars: 1200, shown: 1200 };
    ai.judgeAnswer = (input) => judgeDecision(input, {
      house: { from: [5500, 4500], changed: false, whatChanged: 'nothing' }, marketSource, claim: 'A poll of 2 December: 41 of 45 expect a cut.',
      support: { url: 'https://example.org/0', quote: '41 of 45 economists expect a cut' },
    });
    expect(await judgeNext(deps())).toBe('judged');
    const body = JSON.parse(api.receipts[0]!.body);
    expect(Object.keys(body)).toEqual(['v', 'kind', 'market', 'index', 'model', 'promptSha256', 'sources', 'marketSource', 'answer', 'revealAt']);
    expect(body.marketSource).toEqual(marketSource);
    expect(Object.keys(body.answer)).toEqual(['verdict', 'pRefresh', 'pAfter', 'duplicateOf', 'contentStatus', 'refresh', 'item', 'house', 'claim', 'support']);
    expect(body.answer).toMatchObject({
      house: { from: [5500, 4500], changed: false, whatChanged: 'nothing' }, claim: 'A poll of 2 December: 41 of 45 expect a cut.',
      support: { url: 'https://example.org/0', quote: '41 of 45 economists expect a cut' },
    });
  });

  it('the receipt carries what the answer said the item adds, and when it said "nothing"', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    ai.judgeAnswer = (input) => judgeDecision(input, { verdict: 2, duplicateOf: null, pAfter: [6000, 4000], adds: 'nothing', addsNothing: true });
    expect(await judgeNext(deps())).toBe('judged');
    expect(JSON.parse(api.receipts[0]!.body).answer).toMatchObject({ verdict: 2, duplicateOf: null, adds: 'nothing', addsNothing: true });
  });

  it("an item that restated the market's own source is a duplicate, and the receipt says so", async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    ai.judgeAnswer = (input) => judgeDecision(input, { verdict: 2, duplicateOf: null, pAfter: [6000, 4000], ofSource: true, house: { changed: true, sourceNow: 'The feed shows 59.21.' } });
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(0)).toMatchObject({ verdict: 2, pAfter: [6000, 4000, 0, 0] });
    expect(JSON.parse(api.receipts[0]!.body).answer).toMatchObject({ verdict: 2, duplicateOf: null, ofSource: true, house: { changed: true, sourceNow: 'The feed shows 59.21.' } });
  });

  it('an item the model declined to read is judged unverifiable, and the receipt says so', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    ai.judgeAnswer = (input) => judgeDecision(input, { verdict: 3, pAfter: [6000, 4000], declined: true, item: { reasoning: 'The model declined to read this item.' } });
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(0)).toMatchObject({ verdict: 3, pRefresh: [6000, 4000, 0, 0], pAfter: [6000, 4000, 0, 0] });
    expect(JSON.parse(api.receipts[0]!.body).answer).toMatchObject({ verdict: 3, declined: true });
  });

  it('a verdict other than new carries no support; a "new" the resolver could not support says so', async () => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
    ai.judgeAnswer = (input) => judgeDecision(input, {
      verdict: 3, pAfter: [6000, 4000], claim: 'c', support: { url: 'https://example.org/0', quote: 'q' }, unsupported: true, house: { changed: true },
    });
    expect(await judgeNext(deps())).toBe('judged');
    const { answer } = JSON.parse(api.receipts[0]!.body);
    expect(answer).not.toHaveProperty('support');
    expect(answer).toMatchObject({ verdict: 3, claim: 'c', unsupported: true, house: { changed: true } });
  });
});

describe('a linked page that could not be fetched for now', () => {
  const unread = (input: { item: { links: string[] } | null }) => ({
    model: 'claude-opus-5-5', unread: true as const, held: `${input.item!.links[0]} could not be read just now (HTTP 429).`,
    sources: [{ url: input.item!.links[0]!, sha256: null, fetchedAt: '2026-12-03T00:00:00.000Z', error: 'HTTP 429' }],
  });
  beforeEach(() => {
    chain.addItem(MARKET, 0, content(0), T0 - 600);
    api.addContent(MARKET, content(0));
  });

  it('is no judgement: nothing is stored or sent, no model call is counted and the pot is not put on a cooldown', async () => {
    ai.judgeAnswer = unread;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(events).toEqual(['ai:judge']);
    expect(api.receipts).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);
    expect([...state.attempts.values()].flat()).toEqual([]);
    expect(state.cooldown.size).toBe(0);
    expect(state.counts).toEqual({ judged: 0, failed: 0 });
  });

  it("logs why it waits without the item's link, which is hidden until the cutoff", async () => {
    const log = memoryLogger();
    ai.judgeAnswer = (input) => ({
      ...unread(input), sources: [{ url: input.item!.links[0]!, sha256: null, fetchedAt: '2026-12-03T00:00:00.000Z', error: `HTTP 429 from ${input.item!.links[0]}` }],
    });
    expect(await judgeNext(deps({ log }))).toBe('skipped');
    const line = JSON.stringify(log.entries);
    expect(line).toContain('could not be read for now');
    expect(line).toContain('HTTP 429 from a link');
    expect(line).not.toContain('example.org');
  });

  it('is tried again every 2 minutes, three times; the fourth try is the last and judges the item as it stands', async () => {
    ai.judgeAnswer = (input) => (input.lastTry ? judgeDecision(input, { verdict: 3, pAfter: [6000, 4000] }) : unread(input));
    expect(await judgeNext(deps())).toBe('skipped');
    clock.t += 119;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs).toHaveLength(1);
    clock.t += 1;
    expect(await judgeNext(deps())).toBe('skipped');
    clock.t += 120;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs.map((i) => i.lastTry)).toEqual([undefined, undefined, undefined]);
    clock.t += 120;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[3]!.lastTry).toBe(true);
    expect(judged(0)).toMatchObject({ index: 0, verdict: 3, pAfter: [6000, 4000, 0, 0] });
    expect(state.unread.size).toBe(0);
  });

  it('a page that answers on a later try is judged as usual', async () => {
    let calls = 0;
    ai.judgeAnswer = (input) => (calls++ === 0 ? unread(input) : judgeDecision(input));
    expect(await judgeNext(deps())).toBe('skipped');
    clock.t += 120;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]).not.toHaveProperty('lastTry');
    expect(judged(0).verdict).toBe(1);
  });

  it('within 8 minutes of the close there is no waiting: the first try is the last (the items behind it wait on it)', async () => {
    clock.t = CLOSE - 480;
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.lastTry).toBe(true);
  });

  it('just before that the item still waits', async () => {
    clock.t = CLOSE - 481;
    ai.judgeAnswer = unread;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(ai.judgeInputs[0]).not.toHaveProperty('lastTry');
  });

  it('an unread answer to a last try is a failure: the pot cools down', async () => {
    clock.t = CLOSE - 300;
    ai.judgeAnswer = unread;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(state.counts.failed).toBe(1);
    expect(state.cooldown.size).toBe(1);
  });
});

describe('attached files', () => {
  const CSV = Buffer.from('date,close\n2026-12-05,58.40\n2026-12-06,61.15\n');
  const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  const withFiles = (i: number): Content => ({ ...content(i), files: [attach('sol-close.csv', CSV), attach('report.pdf', PDF)] });
  /** Item 0 committed with `committed`, the API serving `served` under its hash. */
  const commitAndServe = (committed: Content, served: Record<string, unknown>) => {
    chain.addItem(MARKET, 0, committed, T0 - 600);
    api.contents.set(`${MARKET}:${hex(evidenceContentHash({ market: MARKET.toString(), ...committed }))}`, served as never);
  };
  const expectMismatch = async () => {
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item).toBeNull();
    expect(judged(0).verdict).toBe(3);
    const body = JSON.parse(api.receipts[0]!.body);
    expect(body.answer.contentStatus).toBe('mismatch');
    expect(Object.keys(body)).not.toContain('files');
  };

  it('an item with files: each is checked, sent to the resolver with its bytes, and the receipt names them by manifest; as an earlier item, by name only', async () => {
    const c0 = withFiles(0);
    chain.addItem(MARKET, 0, c0, T0 - 600);
    api.addContent(MARKET, c0);
    chain.addItem(MARKET, 1, content(1), T0 - 600);
    api.addContent(MARKET, content(1));
    expect(await judgeNext(deps())).toBe('judged');

    const csv = { name: 'sol-close.csv', type: 'text/csv', sha256: sha(CSV) };
    const pdf = { name: 'report.pdf', type: 'application/pdf', sha256: sha(PDF) };
    expect(ai.judgeInputs[0]!.item).toEqual({
      index: 0, note: c0.note, links: c0.links,
      files: [{ ...csv, data: CSV.toString('base64') }, { ...pdf, data: PDF.toString('base64') }],
    });
    expect(judged(0)).toMatchObject({ index: 0, verdict: 1, pAfter: [7500, 2500, 0, 0] });
    const r = api.receipts[0]!;
    const body = JSON.parse(r.body);
    expect(Object.keys(body)).toEqual(['v', 'kind', 'market', 'index', 'model', 'promptSha256', 'sources', 'files', 'answer', 'revealAt']);
    expect(body.files).toEqual([
      { name: csv.name, type: csv.type, bytes: CSV.length, sha256: csv.sha256, read: true },
      { name: pdf.name, type: pdf.type, bytes: PDF.length, sha256: pdf.sha256, read: true },
    ]);
    expect(Object.keys(body.files[0])).toEqual(['name', 'type', 'bytes', 'sha256', 'read']);
    expect(body.answer.contentStatus).toBe('ok');
    expect(r.body).not.toContain(CSV.toString('base64'));
    // The cache keeps checked content without the bytes.
    expect(JSON.stringify([...state.contents.values()])).not.toContain(PDF.toString('base64'));

    // Item 1 (no files) gets item 0 as earlier evidence, its files named without bytes; its own request and receipt
    // are what they were before files existed.
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[1]!.earlier).toEqual([{ index: 0, note: c0.note, links: c0.links, files: [csv, pdf] }]);
    expect(Object.keys(ai.judgeInputs[1]!.item!)).toEqual(['index', 'note', 'links']);
    expect(Object.keys(JSON.parse(api.receipts[1]!.body))).toEqual(['v', 'kind', 'market', 'index', 'model', 'promptSha256', 'sources', 'answer', 'revealAt']);
  });

  it('a signed item that declares a model, with files: the manifest is checked inside the blind and the declaration', async () => {
    const c = withFiles(0);
    const blind = evidenceAuthorBlind(Keypair.generate().publicKey, c.salt);
    const declared = evidenceDeclarationHash({ model: 'claude-sonnet-5-5', nonce: 'cc'.repeat(32) });
    const committed = evidenceDeclaredHash(evidenceAuthoredHash(evidenceContentHash({ market: MARKET.toString(), ...c }), blind), declared);
    chain.addItem(MARKET, 0, c, T0 - 600, { contentHash: committed });
    api.contents.set(`${MARKET}:${hex(committed)}`, { ...c, blind: hex(blind), declared: hex(declared) });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.item!.files!.map((f) => f.name)).toEqual(['sol-close.csv', 'report.pdf']);
    expect(judged(0).verdict).toBe(1);
    expect(JSON.stringify(ai.judgeInputs[0])).not.toContain(hex(declared));
  });

  it('a file whose bytes do not match its sha256 is a mismatch', async () => {
    const c = withFiles(0);
    const tampered = Buffer.from(CSV.toString().replace('61.15', '71.15'));
    expect(tampered.length).toBe(CSV.length);
    commitAndServe(c, { ...c, files: [{ ...c.files![0]!, data: tampered.toString('base64') }, c.files![1]!] });
    await expectMismatch();
  });

  it('a file of another size than its manifest says is a mismatch', async () => {
    const c = withFiles(0);
    commitAndServe(c, { ...c, files: [{ ...c.files![0]!, data: Buffer.concat([CSV, Buffer.from('\n')]).toString('base64') }, c.files![1]!] });
    await expectMismatch();
  });

  it('a manifest that does not match the committed hash is a mismatch: a file renamed, dropped, or added', async () => {
    const c = withFiles(0);
    commitAndServe(c, { ...c, files: [{ ...c.files![0]!, name: 'other.csv' }, c.files![1]!] });
    await expectMismatch();
  });

  for (const [what, served] of [
    ['served without its files', (c: Content) => ({ ...c, files: undefined })],
    ['served with one file left out', (c: Content) => ({ ...c, files: [c.files![0]!] })],
    ['a file without its bytes', (c: Content) => ({ ...c, files: [{ ...c.files![0]!, data: undefined }, c.files![1]!] })],
    ['a file whose bytes are not base64', (c: Content) => ({ ...c, files: [{ ...c.files![0]!, data: '%%%%' }, c.files![1]!] })],
    ['files that are not a list', (c: Content) => ({ ...c, files: 'sol-close.csv' })],
  ] as const) {
    it(`an item with files ${what} is a mismatch`, async () => {
      const c = withFiles(0);
      commitAndServe(c, served(c));
      await expectMismatch();
    });
  }

  it('an item served with files it never committed is a mismatch', async () => {
    const c = content(0);
    commitAndServe(c, { ...c, files: [attach('sol-close.csv', CSV)] });
    await expectMismatch();
  });

  it('a committed file whose bytes are not of its type (a .pdf that is not a PDF) is a mismatch', async () => {
    const html = Buffer.from('<html>not a pdf</html>');
    const fake = { name: 'report.pdf', type: 'application/pdf', bytes: html.length, sha256: sha(html), data: html.toString('base64') };
    const c = { ...content(0), files: [fake] };
    commitAndServe(c, c);
    await expectMismatch();
  });

  it('a resolver that does not list the files it read: nothing is stored or sent, the pot cools down', async () => {
    const c = withFiles(0);
    chain.addItem(MARKET, 0, c, T0 - 600);
    api.addContent(MARKET, c);
    ai.judgeAnswer = (input) => judgeDecision(input, { files: undefined });
    expect(await judgeNext(deps())).toBe('skipped');
    ai.judgeAnswer = (input) => judgeDecision(input, { files: [{ name: 'sol-close.csv', type: 'text/csv', sha256: sha(CSV), read: true }] });
    clock.t += 301;
    expect(await judgeNext(deps())).toBe('skipped');
    expect(api.receipts).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);
    // Asked again after the cool-down, with the bytes read again (the cache does not keep them).
    const calls = api.contentCalls;
    ai.judgeAnswer = (input) => judgeDecision(input);
    clock.t += 601;
    expect(await judgeNext(deps())).toBe('judged');
    expect(api.contentCalls).toBe(calls + 1);
    expect(ai.judgeInputs.at(-1)!.item!.files).toHaveLength(2);
  });

  it('a file the model API refused (read: false) is accepted and the receipt says it was not read; a listing without read is not', async () => {
    const c = withFiles(0);
    chain.addItem(MARKET, 0, c, T0 - 600);
    api.addContent(MARKET, c);
    const unread = (input: Parameters<typeof judgeDecision>[0]) =>
      judgeDecision(input, { verdict: 3, files: input.item!.files!.map(({ name, type, sha256 }) => ({ name, type, sha256, read: type !== 'application/pdf' })) });
    // First a listing that leaves out `read`: refused, nothing stored or sent.
    ai.judgeAnswer = (input) => judgeDecision(input, { files: input.item!.files!.map(({ name, type, sha256 }) => ({ name, type, sha256 }) as never) });
    expect(await judgeNext(deps())).toBe('skipped');
    expect(api.receipts).toHaveLength(0);
    ai.judgeAnswer = unread;
    clock.t += 301;
    expect(await judgeNext(deps())).toBe('judged');
    expect(judged(0)).toMatchObject({ index: 0, verdict: 3, pAfter: [6000, 4000, 0, 0] });
    const body = JSON.parse(api.receipts[0]!.body);
    expect(body.files).toEqual([
      { name: 'sol-close.csv', type: 'text/csv', bytes: CSV.length, sha256: sha(CSV), read: true },
      { name: 'report.pdf', type: 'application/pdf', bytes: PDF.length, sha256: sha(PDF), read: false },
    ]);
  });

  it('sends the resolver the last 40 earlier items, as it reads no more', async () => {
    for (let i = 0; i < 42; i++) {
      chain.addItem(MARKET, i, content(i), T0 - 600, i < 41 ? { judged: true, verdict: 1 } : {});
      api.addContent(MARKET, content(i));
    }
    chain.setPot({ ...chain.pot(MARKET), judged: 41 });
    expect(await judgeNext(deps())).toBe('judged');
    expect(ai.judgeInputs[0]!.earlier.map((e) => e.index)).toEqual(Array.from({ length: 40 }, (_, k) => k + 1));
  });
});
