// The team voters (devnet): the team's voter keys (TEAM_VOTER_KEYPAIRS, up to three) bring a closed real-event market to
// the venue's quorum (MIN_VOTERS bonded voters) after the AI resolver has voted, so it resolves instead of being
// cancelled at its resolution deadline. Until 6 Dec 2026 a person did this by hand (scripts/devnet/run.mjs venue-vote).
//
// Each round, for the markets the AI voter looks at (ai-voter.ts voterMarkets: its pots' markets, and the listed markets
// without a pot):
//   - vote: past close_ts, until the resolution deadline, the AI's Vote account present, fewer than MIN_VOTERS voters
//     (the program keeps the vote open then, reopening a closed window: votes.rs vote_outcome) and a team key
//     that has not voted. It asks the resolver for a separate reading (POST /internal/team-vote-decision: the market's
//     rules and its resolution source only; not the evidence, not the AI's vote) and votes only at confidence ≥ 0.9 AND
//     on the outcome the AI voted. A disagreement casts nothing: it is logged and kept on /health for a person to read.
//     Only as many team keys vote as the quorum still needs. The evidence is the link to the team reading's receipt.
//   - finalize_votes: once the vote window has closed with the quorum (anyone may).
//   - claim_voter_bond for each team key that voted, once the market is final (the claim settles the market first).
//
// The team reading uses the same model as the AI resolver (the resolver's key): the two are separate readings, not
// independent judges. A market where the reading is unsure (or fails, or disagrees) is asked again after
// TEAM_COOLDOWN_SEC; within LAST_CALL_SEC of the resolution deadline after LAST_CALL_COOLDOWN_SEC, and the reading is
// told it is the last call. A market still below the quorum then is logged as a warning each round.
import type { PublicKey } from '@solana/web3.js';
import {
  LAST_CALL_COOLDOWN_SEC, MIN_VOTERS, type VoterMarket, decodeVoterMarket, lastCall, noteUnread, voteOpen, voterMarkets, waitAfter, whyOf,
} from './ai-voter.js';
import {
  type EvidenceApi, type EvidenceChain, MARKET_STATUS, type VoteDecision, aiMarket, receipt, voteAnswer,
} from './evidence-agent.js';
import type { Logger } from './log.js';
import { MAX_EVIDENCE_BYTES, claimVoterBond, finalizeVotes, marketPda, voteOutcome, votePda } from './sdk.js';
import type { Sender } from './sender.js';
import type { Venue } from './venue.js';

/** Where the vote's evidence link points (the public site proxies /v1 to the API). */
export const TEAM_RECEIPT_BASE_URL = 'https://veiledmarkets.xyz';
export const TEAM_MIN_CONFIDENCE = 0.9;
export const TEAM_COOLDOWN_SEC = 1_800;
export { LAST_CALL_COOLDOWN_SEC, MIN_VOTERS };
/** Disagreements kept for /health (the newest). */
const MAX_DISAGREEMENTS = 20;

/** The resolver's team reading (HttpEvidenceAi implements it). */
export interface TeamAi {
  teamVoteDecision(input: { market: ReturnType<typeof aiMarket>; now: string; lastCall?: boolean }): Promise<VoteDecision>;
}

export interface Disagreement {
  market: string;
  team: number;
  ai: number;
  confidence: number;
  at: number;
}

export class TeamState {
  /** Market id → when the team reading was last asked (unix s). */
  readonly tried = new Map<string, number>();
  /** Market id → how many tries in a row read nothing (ai-voter.ts waitAfter); cleared by a reading. */
  readonly unread = new Map<string, number>();
  /** Markets finalized by this process. */
  readonly finalized = new Set<string>();
  /** `${market}:${voter}` whose bond this process claimed (or found nothing to claim). */
  readonly claimed = new Set<string>();
  readonly disagreements: Disagreement[] = [];
  usdcMint: PublicKey | undefined;
  readonly counts = { voted: 0, declined: 0, disagreed: 0, waitingForAi: 0, unread: 0, failed: 0, finalized: 0, bondsClaimed: 0 };
}

export interface TeamDeps {
  chain: EvidenceChain;
  venue: Venue;
  api: Pick<EvidenceApi, 'metadata' | 'postReceipt' | 'listedMarkets'>;
  ai: TeamAi;
  log: Logger;
  state: TeamState;
  /** One sender per team key (its payer is the voter); the first also pays finalize_votes. */
  voters: Sender[];
  /** The AI resolver's key: its pots name the markets, its vote is the one the team reading must match. */
  aiVoter: PublicKey;
  /** Unix seconds. */
  now?: () => number;
  receiptBaseUrl?: string;
}

type TeamMarket = VoterMarket;

function voteOutcomeOf(venue: Venue, data: Uint8Array): number | null {
  try {
    return Number(venue.coder.accounts.decode<Record<string, unknown>>('Vote', Buffer.from(data)).outcome);
  } catch {
    return null;
  }
}

/** One round: votes, then finalize_votes, then the team's bond claims. Returns what it sent. */
export async function teamRound(d: TeamDeps): Promise<{ voted: number; finalized: number; claimed: number }> {
  const out = { voted: 0, finalized: 0, claimed: 0 };
  if (!d.voters.length) return out;
  const now = d.now ? d.now() : Math.floor(Date.now() / 1000);
  const programId = d.venue.programId;
  const { ids } = await voterMarkets(d.chain, d.api, programId, d.aiVoter, d.log);
  if (!ids.length) return out;
  const accounts = await d.chain.getAccounts(ids.map((id) => marketPda(id, programId)));
  const markets: TeamMarket[] = [];
  for (const acc of accounts) {
    if (!acc) continue;
    try {
      markets.push(decodeVoterMarket(d.venue, acc.data));
    } catch {
      // Not a market of this layout.
    }
  }
  for (const m of markets) {
    try {
      if (voteOpen(m, now) && m.totalVoters < MIN_VOTERS) {
        out.voted += await voteOn(d, m, now);
        if (lastCall(m, now) && (await d.chain.getAccounts([marketPda(m.id, programId)]).then(([a]) => (a ? decodeVoterMarket(d.venue, a.data).totalVoters : 0))) < MIN_VOTERS) {
          d.log.warn('below the quorum within the last call: the market is cancelled at its deadline unless it gets its votes', {
            market: m.id.toString(), deadline: m.resolutionDeadline, totalVoters: m.totalVoters,
          });
        }
      }
      else if (isFinalizable(m, now)) out.finalized += await finalize(d, m);
      else if (isFinal(m, now)) out.claimed += await claimBonds(d, m);
    } catch (e) {
      d.state.counts.failed++;
      d.log.warn('team voter round failed on a market', { market: m.id.toString(), error: (e as Error).message });
    }
  }
  return out;
}

/** finalize_votes' rule: the window closed (now > voting_deadline) with the quorum. */
const isFinalizable = (m: TeamMarket, now: number) =>
  m.status === MARKET_STATUS.PENDING_RESOLUTION && m.votingDeadline > 0 && now > m.votingDeadline && m.totalVoters >= MIN_VOTERS;
const isFinal = (m: TeamMarket, now: number) =>
  m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.CANCELLED ||
  (m.status === MARKET_STATUS.PENDING_FINALIZATION && m.disputeDeadline > 0 && now >= m.disputeDeadline);

async function usdcMint(d: TeamDeps): Promise<PublicKey> {
  if (!d.state.usdcMint) {
    const [cfg] = await d.chain.getAccounts([d.venue.config]);
    if (!cfg) throw new Error('VenueConfig not found');
    d.state.usdcMint = d.venue.decodeConfig(cfg.data).usdcMint;
  }
  return d.state.usdcMint;
}

async function voteOn(d: TeamDeps, m: TeamMarket, now: number): Promise<number> {
  const id = m.id.toString();
  const ctx = { market: id };
  const programId = d.venue.programId;
  const market = marketPda(m.id, programId);
  const [aiVote, ...teamVotes] = await d.chain.getAccounts([d.aiVoter, ...d.voters.map((v) => v.payer)].map((k) => votePda(market, k, programId)));
  const free = d.voters.filter((_, i) => !teamVotes[i]);
  const need = Math.min(MIN_VOTERS - m.totalVoters, free.length);
  if (need <= 0) return 0;
  if (!aiVote) {
    d.state.counts.waitingForAi++;
    d.log.debug('team voter waits for the AI vote', ctx);
    return 0;
  }
  const aiOutcome = voteOutcomeOf(d.venue, aiVote.data);
  if (aiOutcome === null) throw new Error('the AI Vote account does not decode');
  const tried = d.state.tried.get(id);
  const cooldown = lastCall(m, now) ? LAST_CALL_COOLDOWN_SEC : TEAM_COOLDOWN_SEC;
  if (tried !== undefined && now - tried < waitAfter(d.state.unread.get(id), cooldown)) return 0;
  d.state.tried.set(id, now);

  const meta = await d.api.metadata(m.metadataHash);
  if (!meta) {
    d.log.warn('no metadata for the market; the team does not vote', ctx);
    return 0;
  }
  let decision: VoteDecision;
  try {
    decision = await d.ai.teamVoteDecision({
      market: aiMarket(m, meta), now: new Date(now * 1000).toISOString(), ...(lastCall(m, now) ? { lastCall: true } : {}),
    });
  } catch (e) {
    d.state.counts.failed++;
    d.log.warn('the team reading failed', { ...ctx, error: (e as Error).message, againInSec: noteUnread(d.state.unread, id, cooldown) });
    return 0;
  }
  // The source could not be fetched: no reading was made, so the team reads again soon (ai-voter.ts UNREAD_RETRY_SEC).
  if (decision.unread) {
    d.state.counts.unread++;
    d.log.info('the source could not be read; the team reads the market again', {
      ...ctx, held: decision.held ?? decision.reasoning, againInSec: noteUnread(d.state.unread, id, cooldown),
    });
    return 0;
  }
  d.state.unread.delete(id);
  const { outcome, confidence } = decision;
  if (!Number.isInteger(outcome) || outcome < 1 || outcome > m.n || !(confidence >= TEAM_MIN_CONFIDENCE && confidence <= 1)) {
    d.state.counts.declined++;
    d.log.info('the team reading does not settle the market yet', {
      ...ctx, outcome, confidence, ...(decision.held ? { held: decision.held } : { why: whyOf(decision.reasoning) }),
    });
    return 0;
  }
  if (outcome !== aiOutcome) {
    d.state.counts.disagreed++;
    d.state.disagreements.push({ market: id, team: outcome, ai: aiOutcome, confidence, at: now });
    if (d.state.disagreements.length > MAX_DISAGREEMENTS) d.state.disagreements.shift();
    d.log.warn('the team reading disagrees with the AI vote; the team does not vote', { ...ctx, team: outcome, ai: aiOutcome, confidence });
    return 0;
  }

  const rec = receipt({
    v: 1, kind: 'vote', voter: 'team', market: id, model: decision.model, promptSha256: decision.promptSha256, sources: decision.sources,
    answer: voteAnswer(decision), revealAt: now,
  });
  const link = `${(d.receiptBaseUrl ?? TEAM_RECEIPT_BASE_URL).replace(/\/+$/, '')}/v1/ai/receipts/${rec.hash}`;
  if (Buffer.byteLength(link) > MAX_EVIDENCE_BYTES) throw new Error(`the receipt link is ${Buffer.byteLength(link)} bytes, more than a vote allows`);
  try {
    await d.api.postReceipt({ hash: rec.hash, kind: 'vote', marketId: id, revealAt: now, body: rec.body });
  } catch (e) {
    d.state.counts.failed++;
    d.log.warn('could not store the team receipt; the team does not vote', { ...ctx, error: (e as Error).message });
    return 0;
  }
  const mint = await usdcMint(d);
  let cast = 0;
  for (const v of free.slice(0, need)) {
    const res = await v.send({
      action: 'team_vote',
      ix: voteOutcome({ market: m.id, voter: v.payer, outcome, evidence: link, usdcMint: mint, programId }),
      deadline: m.resolutionDeadline,
      context: { ...ctx, voter: v.payer.toBase58(), outcome, confidence, receipt: rec.hash },
    });
    if (!res.ok) {
      d.state.counts.failed++;
      d.log.warn('team vote_outcome failed', { ...ctx, voter: v.payer.toBase58(), stage: res.stage, error: res.error, code: res.code });
      break;
    }
    cast++;
    d.state.counts.voted++;
    d.log.info(res.dryRun ? 'dry run: team vote, not sent' : 'team vote cast', {
      ...ctx, voter: v.payer.toBase58(), outcome, confidence, receipt: rec.hash, ...(res.dryRun ? {} : { signature: res.signature }),
    });
  }
  return cast;
}

async function finalize(d: TeamDeps, m: TeamMarket): Promise<number> {
  const id = m.id.toString();
  if (d.state.finalized.has(id)) return 0;
  const caller = d.voters[0]!;
  const res = await caller.send({
    action: 'finalize_votes',
    ix: finalizeVotes({ market: m.id, caller: caller.payer, programId: d.venue.programId }),
    context: { market: id },
  });
  if (!res.ok) {
    d.state.counts.failed++;
    d.log.warn('finalize_votes failed', { market: id, stage: res.stage, error: res.error, code: res.code });
    return 0;
  }
  d.state.finalized.add(id);
  d.state.counts.finalized++;
  d.log.info(res.dryRun ? 'dry run: finalize_votes, not sent' : 'votes finalized', { market: id, ...(res.dryRun ? {} : { signature: res.signature }) });
  return 1;
}

async function claimBonds(d: TeamDeps, m: TeamMarket): Promise<number> {
  const id = m.id.toString();
  const programId = d.venue.programId;
  const todo = d.voters.filter((v) => !d.state.claimed.has(`${id}:${v.payer.toBase58()}`));
  if (!todo.length) return 0;
  const market = marketPda(m.id, programId);
  const votes = await d.chain.getAccounts(todo.map((v) => votePda(market, v.payer, programId)));
  let sent = 0;
  for (const [i, v] of todo.entries()) {
    const key = `${id}:${v.payer.toBase58()}`;
    if (!votes[i]) {
      // Never voted here, or already claimed (the claim closes the Vote account).
      if (m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.CANCELLED) d.state.claimed.add(key);
      continue;
    }
    const res = await v.send({
      action: 'team_claim_bond',
      ix: claimVoterBond({ market: m.id, voter: v.payer, usdcMint: await usdcMint(d), programId }),
      context: { market: id, voter: v.payer.toBase58() },
    });
    if (!res.ok) {
      d.state.counts.failed++;
      d.log.warn('team claim_voter_bond failed', { market: id, voter: v.payer.toBase58(), stage: res.stage, error: res.error, code: res.code });
      continue;
    }
    d.state.claimed.add(key);
    d.state.counts.bondsClaimed++;
    sent++;
    d.log.info(res.dryRun ? 'dry run: team bond claim, not sent' : 'team bond claimed', {
      market: id, voter: v.payer.toBase58(), ...(res.dryRun ? {} : { signature: res.signature }),
    });
  }
  return sent;
}
