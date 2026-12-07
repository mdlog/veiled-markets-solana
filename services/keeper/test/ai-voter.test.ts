// The AI resolver vote (EVIDENCE-PLAN Task 6): only on markets with an evidence pot, past close_ts and within the
// resolution deadline, not already voted by its key, only at confidence ≥ 0.9; evidence = the receipt link (≤ 300 B),
// the receipt stored before the vote is sent. Fake chain, fake API, fake AI.
import { createHash } from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { RECEIPT_BASE_URL, VoterState, claimBondsDue, voteDue, type VoterDeps } from '../src/ai-voter.js';
import { memoryLogger } from '../src/log.js';
import { marketPda, votePda } from '../src/sdk.js';
import {
  content, FakeAi, FakeApi, FakeEvidenceChain, hex, META_HASH, METADATA, PROGRAM, STATUS, venue, voteDecision,
} from './helpers/evidence-fake.js';

const MARKET = 424_242n;
const OTHER = 515_151n;
const T0 = 1_800_000_000;
const CLOSE = T0 - 3_600;
const DEADLINE = T0 + 86_400;

let events: string[];
let chain: FakeEvidenceChain;
let api: FakeApi;
let ai: FakeAi;
let clock: { t: number };
let state: VoterState;
const deps = (over: Partial<VoterDeps> = {}): VoterDeps => ({
  chain, sender: chain, venue, api, ai, log: memoryLogger(), now: () => clock.t, state, ...over,
});

/** vote_outcome(outcome u8, evidence string) of a sent transaction. */
function vote(i: number) {
  const ix = chain.sent[i]!.req.ix;
  const d = Buffer.from(ix.data);
  const len = d.readUInt32LE(9);
  return { outcome: d.readUInt8(8), evidence: d.subarray(13, 13 + len).toString('utf8'), keys: ix.keys.map((k) => k.pubkey) };
}

beforeEach(async () => {
  events = [];
  chain = new FakeEvidenceChain(Keypair.generate().publicKey, events);
  api = new FakeApi(events);
  ai = new FakeAi(events);
  clock = { t: T0 };
  state = new VoterState();
  await chain.setConfig();
  chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600 });
  await chain.setMarket({ id: MARKET, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
  api.metadata_.set(hex(META_HASH), METADATA);
  api.views.set(MARKET.toString(), {
    pot: { cutoff: CLOSE - 600 },
    items: [
      { index: 0, verdict: 1, judged: true, content: content(0) },
      { index: 1, verdict: 4, judged: true, content: content(1) },
      { index: 2, verdict: 0, judged: false },
    ],
  });
});

describe('voteDue', () => {
  it('names a revealed item\'s files by name, type and sha256 (no bytes, no URL) and sends at most the last 40 items', async () => {
    const files = [{ name: 'sol-close.csv', type: 'text/csv', bytes: 44, sha256: 'ab'.repeat(32), url: `/v1/evidence/${MARKET}/files/${'ab'.repeat(32)}` }];
    api.views.set(MARKET.toString(), {
      pot: { cutoff: CLOSE - 600 },
      items: Array.from({ length: 42 }, (_, i) => ({ index: i, verdict: 1, judged: true, content: { ...content(i), ...(i === 41 ? { files } : {}) } })),
    });
    expect(await voteDue(deps())).toBe(1);
    const evidence = ai.voteInputs[0]!.evidence;
    expect(evidence.map((e) => e.index)).toEqual(Array.from({ length: 40 }, (_, k) => k + 2));
    expect(evidence.at(-1)).toEqual({ index: 41, note: content(41).note, links: content(41).links, verdict: 1, files: [{ name: 'sol-close.csv', type: 'text/csv', sha256: 'ab'.repeat(32) }] });
    expect(Object.keys(evidence[0]!)).toEqual(['index', 'note', 'links', 'verdict']);
  });

  it('votes on a market with a pot at confidence ≥ 0.9: receipt stored first, its link as the evidence (≤ 300 bytes)', async () => {
    expect(await voteDue(deps())).toBe(1);
    expect(events).toEqual(['ai:vote', 'receipt:vote', 'send:vote']);

    const input = ai.voteInputs[0]!;
    expect(input.market).toMatchObject({
      id: MARKET.toString(), question: METADATA.question, outcomes: ['Yes', 'No'], rules: METADATA.description, source: METADATA.resolutionSource,
      closeTs: CLOSE, resolutionDeadline: DEADLINE,
    });
    expect(input.evidence).toEqual([
      { index: 0, note: content(0).note, links: content(0).links, verdict: 1 },
      { index: 1, note: content(1).note, links: content(1).links, verdict: 4 },
    ]);

    const r = api.receipts[0]!;
    expect(createHash('sha256').update(r.body).digest('hex')).toBe(r.hash);
    expect(r).toMatchObject({ kind: 'vote', marketId: MARKET.toString(), revealAt: T0 });
    const body = JSON.parse(r.body);
    expect(Object.keys(body)).toEqual(['v', 'kind', 'market', 'model', 'promptSha256', 'sources', 'answer', 'revealAt']);
    expect(body).toMatchObject({ v: 1, kind: 'vote', market: MARKET.toString(), answer: { outcome: 1, confidence: 0.95, reasoning: 'The source states it.' } });

    const v = vote(0);
    expect(v.outcome).toBe(1);
    expect(v.evidence).toBe(`${RECEIPT_BASE_URL}/v1/ai/receipts/${r.hash}`);
    expect(Buffer.byteLength(v.evidence)).toBeLessThanOrEqual(300);
    const market = marketPda(MARKET, PROGRAM);
    expect(v.keys[0]!.equals(chain.payer)).toBe(true);
    expect(v.keys[2]!.equals(market)).toBe(true);
    expect(v.keys[3]!.equals(votePda(market, chain.payer, PROGRAM))).toBe(true);
    expect(chain.sent[0]!.req.deadline).toBe(DEADLINE);

    // Voted by its key: never again, and no model call.
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(1);
  });

  it('only markets with an evidence pot (or listed without one), past close_ts, up to the resolution deadline, and still open to votes', async () => {
    // No pot.
    await chain.setMarket({ id: OTHER, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
    // The pot's market before close_ts.
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.ACTIVE, closeTs: T0 + 60, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
    expect(await voteDue(deps())).toBe(0);
    // Past the deadline (vote_outcome takes now ≤ resolution_deadline).
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: T0 - 1, metadataHash: META_HASH });
    expect(await voteDue(deps())).toBe(0);
    // Resolved, cancelled, or past its voting window.
    for (const status of [STATUS.RESOLVED, STATUS.CANCELLED, STATUS.PENDING_FINALIZATION, STATUS.DISPUTED]) {
      await chain.setMarket({ id: MARKET, n: 2, status, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
      expect(await voteDue(deps())).toBe(0);
    }
    // The window closed with the quorum (below it the program reopens the window: see the next test).
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.PENDING_RESOLUTION, closeTs: CLOSE, resolutionDeadline: DEADLINE, votingDeadline: T0 - 1, metadataHash: META_HASH, totalVoters: 3 });
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(0);
    // ACTIVE past close_ts (nobody closed it yet) and PENDING_RESOLUTION within its window are open to votes.
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.ACTIVE, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
    expect(await voteDue(deps())).toBe(1);
  });

  it('below the quorum it votes after the window closed: vote_outcome reopens it until the resolution deadline', async () => {
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.PENDING_RESOLUTION, closeTs: CLOSE, resolutionDeadline: DEADLINE, votingDeadline: T0 - 600, metadataHash: META_HASH, totalVoters: 1 });
    expect(await voteDue(deps())).toBe(1);
  });

  it('a market the API lists without a pot is voted on with no evidence (none read); another judge\'s pot stays out, even listed', async () => {
    await chain.setMarket({ id: OTHER, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600, judge: Keypair.generate().publicKey });
    api.listed = [MARKET.toString(), OTHER.toString(), 'not-a-number'];
    expect(await voteDue(deps())).toBe(1);
    expect(ai.voteInputs).toHaveLength(1);
    expect(ai.voteInputs[0]!.market.id).toBe(OTHER.toString());
    expect(ai.voteInputs[0]!.evidence).toEqual([]);
  });

  it('without the API list it still votes on its pots\' markets', async () => {
    api.failListed = true;
    expect(await voteDue(deps())).toBe(1);
  });

  it('the last call: within 3 h of the resolution deadline the reading is told so and is asked again after 5 minutes', async () => {
    await chain.setMarket({ id: MARKET, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: T0 + 3_600, metadataHash: META_HASH });
    ai.voteAnswer = () => voteDecision({ outcome: 0, confidence: 0.2 });
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs[0]!.lastCall).toBe(true);
    clock.t += 299;
    await voteDue(deps());
    expect(ai.voteInputs).toHaveLength(1);
    clock.t += 1;
    ai.voteAnswer = () => voteDecision();
    expect(await voteDue(deps())).toBe(1);
    // Earlier than that, no flag.
    await chain.setMarket({ id: OTHER, n: 2, status: STATUS.CLOSED, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH });
    chain.setPot({ marketId: OTHER, cutoff: CLOSE - 600 });
    await voteDue(deps());
    expect(ai.voteInputs.at(-1)!.market.id).toBe(OTHER.toString());
    expect(ai.voteInputs.at(-1)!.lastCall).toBeUndefined();
  });

  it('only markets whose pot this key judges (it has read that evidence): another judge\'s pot is not voted on', async () => {
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600, judge: Keypair.generate().publicKey });
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600, judge: chain.payer });
    expect(await voteDue(deps())).toBe(1);
  });

  it('skips a market its key already voted on', async () => {
    const market = marketPda(MARKET, PROGRAM);
    chain.accounts.set(votePda(market, chain.payer, PROGRAM).toBase58(), { owner: PROGRAM, data: new Uint8Array(8), lamports: 1 });
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(0);
  });

  it('below 0.9, or outcome 0: no receipt, no vote; asked again only after the cooldown', async () => {
    ai.voteAnswer = () => voteDecision({ confidence: 0.89 });
    expect(await voteDue(deps())).toBe(0);
    ai.voteAnswer = () => voteDecision({ outcome: 0, confidence: 0.99 });
    clock.t += 1_801;
    expect(await voteDue(deps())).toBe(0);
    expect(api.receipts).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);
    expect(ai.voteInputs).toHaveLength(2);
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(2);
    ai.voteAnswer = () => voteDecision({ outcome: 2, confidence: 0.9 });
    clock.t += 1_801;
    expect(await voteDue(deps())).toBe(1);
    expect(vote(0).outcome).toBe(2);
  });

  it('an outcome outside 1..n is never sent', async () => {
    ai.voteAnswer = () => voteDecision({ outcome: 3, confidence: 0.99 });
    expect(await voteDue(deps())).toBe(0);
    expect(chain.sent).toHaveLength(0);
  });

  it('no receipt stored, no vote; a failed send is retried after the cooldown', async () => {
    api.failReceipts = true;
    expect(await voteDue(deps())).toBe(0);
    expect(chain.sent).toHaveLength(0);
    api.failReceipts = false;
    clock.t += 1_801;
    chain.failNext.push({ stage: 'simulate', error: 'InsufficientFunds' });
    expect(await voteDue(deps())).toBe(0);
    clock.t += 1_801;
    expect(await voteDue(deps())).toBe(1);
  });

  it('a market without its metadata is skipped (nothing to read)', async () => {
    api.metadata_.clear();
    expect(await voteDue(deps())).toBe(0);
    expect(ai.voteInputs).toHaveLength(0);
  });
});

describe('claimBondsDue: the AI takes its bond back once the market is final', () => {
  const VOTED = T0 - 7_200;
  const setVote = () => chain.accounts.set(votePda(marketPda(MARKET, PROGRAM), chain.payer, PROGRAM).toBase58(), { owner: PROGRAM, data: new Uint8Array(8), lamports: 1 });
  const resolved = (status: number, disputeDeadline = 0) =>
    chain.setMarket({ id: MARKET, n: 2, status, closeTs: CLOSE, resolutionDeadline: DEADLINE, votingDeadline: VOTED, disputeDeadline, metadataHash: META_HASH });

  it('claims on a resolved market where its vote exists: claim_voter_bond, signed by the AI key, once', async () => {
    await resolved(STATUS.RESOLVED);
    setVote();
    expect(await claimBondsDue(deps())).toBe(1);
    expect(chain.sent).toHaveLength(1);
    const ix = chain.sent[0]!.req.ix;
    expect(ix.programId.equals(PROGRAM)).toBe(true);
    expect(ix.keys[0]!.pubkey.equals(chain.payer)).toBe(true);
    expect(ix.keys.some((k) => k.pubkey.equals(votePda(marketPda(MARKET, PROGRAM), chain.payer, PROGRAM)))).toBe(true);
    expect(chain.sent[0]!.req.action).toBe('claim_bond');
    expect(await claimBondsDue(deps())).toBe(0);
    expect(chain.sent).toHaveLength(1);
  });

  it('claims on a cancelled market (the bond comes back whole)', async () => {
    await resolved(STATUS.CANCELLED);
    setVote();
    expect(await claimBondsDue(deps())).toBe(1);
  });

  it('waits while the dispute window is open, and claims once it has passed (the claim settles the market first)', async () => {
    await resolved(STATUS.PENDING_FINALIZATION, T0 + 600);
    setVote();
    expect(await claimBondsDue(deps())).toBe(0);
    expect(chain.sent).toHaveLength(0);
    clock.t = T0 + 601;
    expect(await claimBondsDue(deps())).toBe(1);
  });

  it('does nothing without its vote, before the close, or on a disputed market', async () => {
    await resolved(STATUS.RESOLVED);
    expect(await claimBondsDue(deps())).toBe(0);
    setVote();
    await resolved(STATUS.DISPUTED, T0 - 1);
    expect(await claimBondsDue(deps())).toBe(0);
    await resolved(STATUS.CLOSED);
    expect(await claimBondsDue(deps())).toBe(0);
    expect(chain.sent).toHaveLength(0);
  });

  it('does not claim on a market whose pot another key judges', async () => {
    chain.accounts.clear();
    await chain.setConfig();
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600, judge: Keypair.generate().publicKey });
    await resolved(STATUS.RESOLVED);
    setVote();
    expect(await claimBondsDue(deps())).toBe(0);
  });
});
