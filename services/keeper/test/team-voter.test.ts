// The team voters (team-voter.ts): after the AI resolver voted, the team's keys bring a market of the AI's pots to the
// quorum, but only when their own reading of the source (no evidence, no AI vote in it) agrees with the AI's vote at
// confidence ≥ 0.9; then finalize_votes once the window closes with the quorum, and the team's bonds once final.
// Fake chain, fake API, fake team reading.
import { createHash } from 'node:crypto';
import { Keypair, type PublicKey } from '@solana/web3.js';
import { beforeEach, describe, expect, it } from 'vitest';
import type { VoteDecision } from '../src/evidence-agent.js';
import { memoryLogger } from '../src/log.js';
import { marketPda, votePda } from '../src/sdk.js';
import type { Sender } from '../src/sender.js';
import { UNREAD_RETRIES, UNREAD_RETRY_SEC } from '../src/ai-voter.js';
import { LAST_CALL_COOLDOWN_SEC, MIN_VOTERS, TEAM_COOLDOWN_SEC, TEAM_RECEIPT_BASE_URL, TeamState, teamRound, type TeamAi, type TeamDeps } from '../src/team-voter.js';
import { FakeApi, FakeEvidenceChain, hex, META_HASH, METADATA, PROGRAM, STATUS, venue, voteDecision } from './helpers/evidence-fake.js';

const MARKET = 424_242n;
const OTHER = 515_151n;
const T0 = 1_800_000_000;
const CLOSE = T0 - 3_600;
const DEADLINE = T0 + 86_400;

class FakeTeamAi implements TeamAi {
  readonly inputs: Array<Parameters<TeamAi['teamVoteDecision']>[0]> = [];
  answer: () => VoteDecision | Promise<VoteDecision> = () => voteDecision({ reasoning: 'The source states it (team reading).' });
  constructor(readonly events: string[]) {}
  async teamVoteDecision(input: Parameters<TeamAi['teamVoteDecision']>[0]): Promise<VoteDecision> {
    this.events.push('ai:team');
    this.inputs.push(input);
    return this.answer();
  }
}

let events: string[];
let chain: FakeEvidenceChain;
let api: FakeApi;
let ai: FakeTeamAi;
let clock: { t: number };
let state: TeamState;
let team: Keypair[];
let voters: Sender[];
let log: ReturnType<typeof memoryLogger>;
const aiKey = () => chain.payer;
const deps = (over: Partial<TeamDeps> = {}): TeamDeps => ({
  chain, venue, api, ai, log, state, voters, aiVoter: aiKey(), now: () => clock.t, ...over,
});
const market = (over: Partial<Parameters<FakeEvidenceChain['setMarket']>[0]> = {}) =>
  chain.setMarket({ id: MARKET, n: 2, status: STATUS.PENDING_RESOLUTION, closeTs: CLOSE, resolutionDeadline: DEADLINE, votingDeadline: T0 + 1_800, metadataHash: META_HASH, totalVoters: 1, ...over });
const sentBy = (action: string) => chain.sent.filter((s) => s.req.action === action);
const signer = (i: number): PublicKey => chain.sent[i]!.req.ix.keys[0]!.pubkey;
const hasVote = (id: bigint, k: PublicKey) => chain.accounts.has(votePda(marketPda(id, PROGRAM), k, PROGRAM).toBase58());

beforeEach(async () => {
  events = [];
  chain = new FakeEvidenceChain(Keypair.generate().publicKey, events);
  api = new FakeApi(events);
  ai = new FakeTeamAi(events);
  clock = { t: T0 };
  state = new TeamState();
  log = memoryLogger();
  team = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  voters = team.map((k) => chain.as(k.publicKey));
  await chain.setConfig();
  chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600 });
  await market();
  await chain.setVote(MARKET, aiKey(), 1);
  api.metadata_.set(hex(META_HASH), METADATA);
});

describe('team votes', () => {
  it('after the AI voted, reads the source on its own and, agreeing, casts just the votes the quorum needs', async () => {
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
    expect(events).toEqual(['ai:team', 'receipt:vote', 'send:team_vote', 'send:team_vote']);

    // The reading is given the market and the time only: no evidence, no AI vote.
    const input = ai.inputs[0]!;
    expect(Object.keys(input).sort()).toEqual(['market', 'now']);
    expect(input.market).toMatchObject({ id: MARKET.toString(), rules: METADATA.description, source: METADATA.resolutionSource, outcomes: ['Yes', 'No'] });

    const r = api.receipts[0]!;
    expect(createHash('sha256').update(r.body).digest('hex')).toBe(r.hash);
    expect(JSON.parse(r.body)).toMatchObject({ v: 1, kind: 'vote', voter: 'team', market: MARKET.toString(), answer: { outcome: 1, confidence: 0.95 } });
    // Two team keys (the first two), each for outcome 1 with the receipt link; the third does not vote.
    expect([signer(0), signer(1)].map((k) => k.toBase58())).toEqual([team[0]!, team[1]!].map((k) => k.publicKey.toBase58()));
    for (const s of sentBy('team_vote')) {
      const d = Buffer.from(s.req.ix.data);
      expect(d.readUInt8(8)).toBe(1);
      expect(d.subarray(13, 13 + d.readUInt32LE(9)).toString('utf8')).toBe(`${TEAM_RECEIPT_BASE_URL}/v1/ai/receipts/${r.hash}`);
      expect(s.req.deadline).toBe(DEADLINE);
    }
    expect(hasVote(MARKET, team[2]!.publicKey)).toBe(false);
    expect(Number(chain.market(MARKET).total_voters)).toBe(MIN_VOTERS);

    // At the quorum: nothing more, no model call.
    clock.t += TEAM_COOLDOWN_SEC + 1;
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(ai.inputs).toHaveLength(1);
  });

  it('waits for the AI vote: no reading, no vote', async () => {
    chain.accounts.delete(votePda(marketPda(MARKET, PROGRAM), aiKey(), PROGRAM).toBase58());
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(ai.inputs).toHaveLength(0);
    expect(chain.sent).toHaveLength(0);
    expect(state.counts.waitingForAi).toBe(1);
  });

  it('a reading that disagrees with the AI casts nothing, is kept for /health, and is asked again only after the cool-down', async () => {
    ai.answer = () => voteDecision({ outcome: 2, confidence: 0.97 });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(chain.sent).toHaveLength(0);
    expect(api.receipts).toHaveLength(0);
    expect(state.disagreements).toEqual([{ market: MARKET.toString(), team: 2, ai: 1, confidence: 0.97, at: T0 }]);
    expect(log.entries.some((e) => e.level === 'warn' && /disagrees/.test(e.msg))).toBe(true);

    clock.t += 60;
    await teamRound(deps());
    expect(ai.inputs).toHaveLength(1);
    // Later the source settles it the AI's way: the team votes then.
    ai.answer = () => voteDecision();
    clock.t = T0 + TEAM_COOLDOWN_SEC;
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
  });

  it('an unsure reading (outcome 0, or confidence under 0.9) casts nothing', async () => {
    for (const d of [voteDecision({ outcome: 0, confidence: 0.3 }), voteDecision({ confidence: 0.85 })]) {
      ai.answer = () => d;
      expect(await teamRound(deps())).toMatchObject({ voted: 0 });
      clock.t += TEAM_COOLDOWN_SEC;
    }
    expect(chain.sent).toHaveLength(0);
    expect(state.counts.declined).toBe(2);
  });

  // 7 Dec 2026, market 5917683242549842856: the AI voted at 17:46, the team reading at 17:48 answered 0 at 0.6 (as the
  // model does when the fetch failed), and the team then waited its 30-minute cooldown, the whole voting window.
  it('a source that could not be read is no reading: the log says why, and the team reads again after UNREAD_RETRY_SEC', async () => {
    const HELD = 'The source could not be read just now (HTTP 429).';
    ai.answer = () => voteDecision({ outcome: 0, confidence: 1, held: HELD, unread: true });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(log.entries.find((e) => /could not be read/.test(e.msg))?.fields).toMatchObject({ held: HELD, againInSec: UNREAD_RETRY_SEC });
    expect(state.counts).toMatchObject({ declined: 0, unread: 1 });
    clock.t += UNREAD_RETRY_SEC - 1;
    await teamRound(deps());
    expect(ai.inputs).toHaveLength(1);
    // The source is back two minutes later: the team votes inside the voting window.
    clock.t += 1;
    ai.answer = () => voteDecision();
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
    expect(clock.t - T0).toBeLessThan(TEAM_COOLDOWN_SEC);
  });

  it('a source that stays unreadable, or a resolver that does not answer, is tried UNREAD_RETRIES times soon, then at the cooldown', async () => {
    expect([UNREAD_RETRY_SEC, UNREAD_RETRIES]).toEqual([120, 3]);
    for (const answer of [
      () => voteDecision({ outcome: 0, confidence: 1, held: 'The source could not be read just now (HTTP 503).', unread: true }),
      () => { throw new Error('fetch failed'); },
    ]) {
      state = new TeamState();
      ai.inputs.length = 0;
      clock.t = T0;
      ai.answer = answer;
      for (let i = 0; i <= UNREAD_RETRIES; i++) {
        await teamRound(deps());
        clock.t += UNREAD_RETRY_SEC;
      }
      expect(ai.inputs).toHaveLength(UNREAD_RETRIES + 1);
      await teamRound(deps());
      expect(ai.inputs).toHaveLength(UNREAD_RETRIES + 1);
      clock.t = T0 + UNREAD_RETRIES * UNREAD_RETRY_SEC + TEAM_COOLDOWN_SEC;
      await teamRound(deps());
      expect(ai.inputs).toHaveLength(UNREAD_RETRIES + 2);
      // A reading ends the run: an unsure one waits the cooldown again.
      ai.answer = () => voteDecision({ outcome: 0, confidence: 0.3 });
      clock.t += TEAM_COOLDOWN_SEC;
      await teamRound(deps());
      clock.t += UNREAD_RETRY_SEC;
      await teamRound(deps());
      expect(ai.inputs).toHaveLength(UNREAD_RETRIES + 3);
    }
  });

  it('an unsure reading is logged with the reason the reading gave', async () => {
    ai.answer = () => voteDecision({ outcome: 0, confidence: 0.6, reasoning: 'The source lists no row for 17:35 UTC yet.' });
    await teamRound(deps());
    expect(log.entries.find((e) => e.msg === 'the team reading does not settle the market yet')?.fields).toMatchObject({ outcome: 0, confidence: 0.6, why: 'The source lists no row for 17:35 UTC yet.' });
  });

  it('counts every voter: with two already (the AI and someone else) one team key votes, and a team key that voted is passed over', async () => {
    await market({ totalVoters: 2 });
    await chain.setVote(MARKET, team[0]!.publicKey, 1);
    expect(await teamRound(deps())).toMatchObject({ voted: 1 });
    expect(signer(0).toBase58()).toBe(team[1]!.publicKey.toBase58());
  });

  it('below the quorum it votes after the window closed too: the program reopens it until the resolution deadline', async () => {
    await market({ votingDeadline: T0 - 3_600 });
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
  });

  it('a market the API lists without a pot: the same votes once the AI voted on it', async () => {
    await chain.setMarket({ id: OTHER, n: 2, status: STATUS.PENDING_RESOLUTION, closeTs: CLOSE, resolutionDeadline: DEADLINE, votingDeadline: T0 + 1_800, metadataHash: META_HASH, totalVoters: 1 });
    await chain.setVote(OTHER, aiKey(), 2);
    ai.answer = () => voteDecision({ outcome: 2 });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    api.listed = [OTHER.toString()];
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
    expect(Number(chain.market(OTHER).total_voters)).toBe(MIN_VOTERS);
  });

  it('the last call: within 3 h of the deadline the reading is told so, retried after 5 minutes, and a market still short is warned about', async () => {
    await market({ resolutionDeadline: T0 + 3_600 });
    ai.answer = () => voteDecision({ outcome: 0, confidence: 0.2 });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(ai.inputs[0]!.lastCall).toBe(true);
    expect(log.entries.some((e) => e.level === 'warn' && /last call/.test(e.msg))).toBe(true);
    clock.t += LAST_CALL_COOLDOWN_SEC - 1;
    await teamRound(deps());
    expect(ai.inputs).toHaveLength(1);
    clock.t += 1;
    ai.answer = () => voteDecision();
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
  });

  it('only markets of the AI key\'s pots, past close, up to the resolution deadline, not yet counted', async () => {
    // Another judge's pot; no pot at all.
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600, judge: Keypair.generate().publicKey });
    await chain.setMarket({ id: OTHER, n: 2, status: STATUS.PENDING_RESOLUTION, closeTs: CLOSE, resolutionDeadline: DEADLINE, metadataHash: META_HASH, totalVoters: 1 });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    chain.setPot({ marketId: MARKET, cutoff: CLOSE - 600 });
    // Trading still open; past the resolution deadline; counted (the dispute window runs).
    for (const over of [{ status: STATUS.ACTIVE, closeTs: T0 + 60 }, { resolutionDeadline: T0 - 1 }, { status: STATUS.PENDING_FINALIZATION, disputeDeadline: T0 + 600 }]) {
      await market(over);
      expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    }
    expect(ai.inputs).toHaveLength(0);
  });
});

describe('after the votes', () => {
  it('finalizes once the window closed with the quorum (not before, not without it)', async () => {
    await market({ totalVoters: 3, votingDeadline: T0 + 10 });
    expect(await teamRound(deps())).toMatchObject({ finalized: 0 });
    await market({ totalVoters: 2, votingDeadline: T0 - 10 });
    expect(await teamRound(deps())).toMatchObject({ finalized: 0 });
    await market({ totalVoters: 3, votingDeadline: T0 - 10 });
    expect(await teamRound(deps())).toMatchObject({ finalized: 1 });
    expect(sentBy('finalize_votes')).toHaveLength(1);
    expect(signer(0).toBase58()).toBe(team[0]!.publicKey.toBase58());
    expect(Number(chain.market(MARKET).status)).toBe(STATUS.PENDING_FINALIZATION);
    expect(await teamRound(deps())).toMatchObject({ finalized: 0 });
  });

  it('claims the bond of each team key that voted once the market is final, once', async () => {
    await chain.setVote(MARKET, team[0]!.publicKey, 1);
    await chain.setVote(MARKET, team[1]!.publicKey, 1);
    await market({ status: STATUS.PENDING_FINALIZATION, totalVoters: 3, votingDeadline: T0 - 3_600, disputeDeadline: T0 + 60 });
    expect(await teamRound(deps())).toMatchObject({ claimed: 0 });
    clock.t = T0 + 60;
    expect(await teamRound(deps())).toMatchObject({ claimed: 2 });
    expect(sentBy('team_claim_bond').map((s) => s.req.ix.keys[0]!.pubkey.toBase58())).toEqual([team[0]!, team[1]!].map((k) => k.publicKey.toBase58()));
    expect(hasVote(MARKET, team[0]!.publicKey)).toBe(false);
    await market({ status: STATUS.RESOLVED, totalVoters: 3 });
    expect(await teamRound(deps())).toMatchObject({ claimed: 0 });
    expect(sentBy('team_claim_bond')).toHaveLength(2);
  });

  it('a failed send is counted and tried again on a later round', async () => {
    chain.failNext.push({ stage: 'send', error: 'Blockhash not found' });
    expect(await teamRound(deps())).toMatchObject({ voted: 0 });
    expect(state.counts.failed).toBe(1);
    clock.t += TEAM_COOLDOWN_SEC;
    expect(await teamRound(deps())).toMatchObject({ voted: 2 });
  });
});
