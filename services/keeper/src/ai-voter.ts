// The AI resolver vote (EVIDENCE-DESIGN §5): for each venue market WITH an evidence pot judged by this key (so it has
// read that pot's evidence; a pot with another judge is not its business), past close_ts, within its
// resolution deadline and still open to votes, that this key has not voted on, ask the resolver
// (POST /internal/vote-decision: the resolution source and the revealed evidence) and cast an ordinary bonded
// vote_outcome only at confidence ≥ VOTE_MIN_CONFIDENCE. The evidence string is the receipt's link
// (RECEIPT_BASE_URL/v1/ai/receipts/<sha256>, ≤ 300 bytes); the receipt is stored before the vote is sent. Devnet keeps
// min_voters = 3, so the AI is one bonded voter among three, never the resolver on its own.
//
// A market where the model is not sure (or a failure) is asked again only after VOTE_COOLDOWN_SEC.
import type { PublicKey } from '@solana/web3.js';
import {
  type EvidenceAi, type EvidenceApi, type EvidenceChain, MARKET_STATUS, type MarketBrief, aiMarket, decodeMarket, receipt,
} from './evidence-agent.js';
import { POT_DISCRIMINATOR, POT_JUDGE_OFFSET } from './evidence-judge.js';
import type { Logger } from './log.js';
import { MAX_EVIDENCE_BYTES, claimVoterBond, decodeEvidencePot, marketPda, voteOutcome, votePda } from './sdk.js';
import type { Sender } from './sender.js';
import type { Venue } from './venue.js';

/** Where the vote's evidence link points (the public site proxies /v1 to the API). */
export const RECEIPT_BASE_URL = 'https://veiledmarkets.xyz';
export const VOTE_MIN_CONFIDENCE = 0.9;
export const VOTE_COOLDOWN_SEC = 1_800;
/** Statuses in which vote_outcome is accepted (past close_ts): ACTIVE until someone closes it, CLOSED, PENDING_RESOLUTION. */
const VOTABLE = new Set<number>([MARKET_STATUS.ACTIVE, MARKET_STATUS.CLOSED, MARKET_STATUS.PENDING_RESOLUTION]);

export class VoterState {
  /** Market id → when the model was last asked (unix s). */
  readonly tried = new Map<string, number>();
  /** Markets voted on by this process (a dry run included). */
  readonly done = new Set<string>();
  /** Markets whose bond this process claimed (or found nothing to claim on). */
  readonly claimed = new Set<string>();
  usdcMint: PublicKey | undefined;
  readonly counts = { voted: 0, declined: 0, failed: 0, bondsClaimed: 0 };
}

export interface VoterDeps {
  chain: EvidenceChain;
  /** Signs vote_outcome and bonds from its USDC account: its payer is the AI key. */
  sender: Sender;
  venue: Venue;
  api: EvidenceApi;
  ai: EvidenceAi;
  log: Logger;
  state: VoterState;
  /** Unix seconds. */
  now?: () => number;
  receiptBaseUrl?: string;
}

/** Votes on every due market; returns the votes cast. */
export async function voteDue(d: VoterDeps): Promise<number> {
  const now = d.now ? d.now() : Math.floor(Date.now() / 1000);
  const programId = d.venue.programId;
  const voter = d.sender.payer;
  const list = await ownPotMarkets(d);
  if (!list.length) return 0;
  const accounts = await d.chain.getAccounts(list.map((id) => marketPda(id, programId)));
  const due: MarketBrief[] = [];
  for (const acc of accounts) {
    if (!acc) continue;
    let m: MarketBrief;
    try {
      m = decodeMarket(d.venue, acc.data);
    } catch {
      continue;
    }
    const id = m.id.toString();
    if (now < m.closeTs || now >= m.resolutionDeadline || !VOTABLE.has(m.status)) continue;
    if (m.votingDeadline > 0 && now >= m.votingDeadline) continue;
    if (d.state.done.has(id)) continue;
    const tried = d.state.tried.get(id);
    if (tried !== undefined && now - tried < VOTE_COOLDOWN_SEC) continue;
    due.push(m);
  }
  if (!due.length) return 0;

  const votes = await d.chain.getAccounts(due.map((m) => votePda(marketPda(m.id, programId), voter, programId)));
  let cast = 0;
  for (const [i, m] of due.entries()) {
    const id = m.id.toString();
    if (votes[i]) {
      d.state.done.add(id);
      continue;
    }
    if (await voteOne(d, m, now)) cast++;
  }
  return cast;
}

/** The venue market ids of the pots this key judges (filtered by the node, and checked again here), ascending. */
async function ownPotMarkets(d: VoterDeps): Promise<bigint[]> {
  return potMarketsJudgedBy(d.chain, d.venue.programId, d.sender.payer);
}

/** The venue market ids of the pots `judge` judges, ascending (the team voters use the AI key's). */
export async function potMarketsJudgedBy(chain: EvidenceChain, programId: PublicKey, judge: PublicKey): Promise<bigint[]> {
  const ids = new Set<bigint>();
  const filters = [{ offset: 0, bytes: POT_DISCRIMINATOR }, { offset: POT_JUDGE_OFFSET, bytes: judge.toBytes() }];
  for (const { account } of await chain.findAccounts(programId, filters)) {
    try {
      const pot = decodeEvidencePot(account.data);
      if (pot.judge.equals(judge)) ids.add(pot.marketId);
    } catch {
      // Not this layout.
    }
  }
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Takes the AI's bond back on every market of its pots that is final: resolved, cancelled, or past its dispute
 * deadline with the votes counted (claim_voter_bond settles the market first). A winning vote is paid its bond, its
 * share of the slashed bonds and, if it voted first, the resolver reward; a losing one gets nothing but the Vote
 * account's rent. Once per market; returns the claims sent.
 */
export async function claimBondsDue(d: VoterDeps): Promise<number> {
  const now = d.now ? d.now() : Math.floor(Date.now() / 1000);
  const programId = d.venue.programId;
  const voter = d.sender.payer;
  const list = (await ownPotMarkets(d)).filter((id) => !d.state.claimed.has(id.toString()));
  if (!list.length) return 0;
  const accounts = await d.chain.getAccounts(list.map((id) => marketPda(id, programId)));
  const final: MarketBrief[] = [];
  for (const acc of accounts) {
    if (!acc) continue;
    let m: MarketBrief;
    try {
      m = decodeMarket(d.venue, acc.data);
    } catch {
      continue;
    }
    const settled = m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.CANCELLED;
    const settles = m.status === MARKET_STATUS.PENDING_FINALIZATION && m.disputeDeadline > 0 && now >= m.disputeDeadline;
    if (settled || settles) final.push(m);
  }
  if (!final.length) return 0;
  const votes = await d.chain.getAccounts(final.map((m) => votePda(marketPda(m.id, programId), voter, programId)));
  let sent = 0;
  for (const [i, m] of final.entries()) {
    const id = m.id.toString();
    if (!votes[i]) {
      // Never voted here, or already claimed (the claim closes the Vote account).
      if (m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.CANCELLED) d.state.claimed.add(id);
      continue;
    }
    if (!d.state.usdcMint) {
      const [cfg] = await d.chain.getAccounts([d.venue.config]);
      if (!cfg) throw new Error('VenueConfig not found');
      d.state.usdcMint = d.venue.decodeConfig(cfg.data).usdcMint;
    }
    const res = await d.sender.send({
      action: 'claim_bond',
      ix: claimVoterBond({ market: m.id, voter, usdcMint: d.state.usdcMint, programId }),
      context: { market: id },
    });
    if (!res.ok) {
      d.state.counts.failed++;
      d.log.warn('claim_voter_bond failed', { market: id, stage: res.stage, error: res.error, code: res.code });
      continue;
    }
    d.state.claimed.add(id);
    d.state.counts.bondsClaimed++;
    sent++;
    d.log.info(res.dryRun ? 'dry run: AI bond claim, not sent' : 'AI bond claimed', { market: id, ...(res.dryRun ? {} : { signature: res.signature }) });
  }
  return sent;
}

async function voteOne(d: VoterDeps, m: MarketBrief, now: number): Promise<boolean> {
  const id = m.id.toString();
  const ctx = { market: id };
  d.state.tried.set(id, now);
  try {
    const meta = await d.api.metadata(m.metadataHash);
    if (!meta) {
      d.log.warn('no metadata for a market with an evidence pot; not voting', ctx);
      return false;
    }
    const view = await d.api.evidence(id);
    const evidence = view.items
      .filter((it) => it.content)
      .map((it) => ({ index: it.index, note: it.content!.note, links: it.content!.links, verdict: it.verdict }));

    let decision;
    try {
      decision = await d.ai.voteDecision({ market: aiMarket(m, meta), evidence, now: new Date(now * 1000).toISOString() });
    } catch (e) {
      d.state.counts.failed++;
      d.log.warn('the AI vote decision failed', { ...ctx, error: (e as Error).message });
      return false;
    }
    const { outcome, confidence } = decision;
    if (!Number.isInteger(outcome) || outcome < 1 || outcome > m.n || !(confidence >= VOTE_MIN_CONFIDENCE && confidence <= 1)) {
      d.state.counts.declined++;
      d.log.info('the AI does not vote yet', { ...ctx, outcome, confidence });
      return false;
    }

    const rec = receipt({
      v: 1, kind: 'vote', market: id, model: decision.model, promptSha256: decision.promptSha256, sources: decision.sources,
      answer: { outcome, confidence, reasoning: decision.reasoning }, revealAt: now,
    });
    const link = `${(d.receiptBaseUrl ?? RECEIPT_BASE_URL).replace(/\/+$/, '')}/v1/ai/receipts/${rec.hash}`;
    if (Buffer.byteLength(link) > MAX_EVIDENCE_BYTES) {
      d.log.error('the receipt link is longer than a vote allows; not voting', { ...ctx, bytes: Buffer.byteLength(link) });
      return false;
    }
    try {
      await d.api.postReceipt({ hash: rec.hash, kind: 'vote', marketId: id, revealAt: now, body: rec.body });
    } catch (e) {
      d.state.counts.failed++;
      d.log.warn('could not store the vote receipt; not voting', { ...ctx, error: (e as Error).message });
      return false;
    }

    if (!d.state.usdcMint) {
      const [cfg] = await d.chain.getAccounts([d.venue.config]);
      if (!cfg) throw new Error('VenueConfig not found');
      d.state.usdcMint = d.venue.decodeConfig(cfg.data).usdcMint;
    }
    const res = await d.sender.send({
      action: 'vote',
      ix: voteOutcome({ market: m.id, voter: d.sender.payer, outcome, evidence: link, usdcMint: d.state.usdcMint, programId: d.venue.programId }),
      deadline: m.resolutionDeadline,
      context: { ...ctx, outcome, confidence, receipt: rec.hash },
    });
    if (!res.ok) {
      d.state.counts.failed++;
      d.log.warn('vote_outcome failed', { ...ctx, stage: res.stage, error: res.error, code: res.code });
      return false;
    }
    d.state.done.add(id);
    d.state.counts.voted++;
    d.log.info(res.dryRun ? 'dry run: AI vote, not sent' : 'AI vote cast', {
      ...ctx, outcome, confidence, receipt: rec.hash, ...(res.dryRun ? {} : { signature: res.signature }),
    });
    return true;
  } catch (e) {
    d.state.counts.failed++;
    d.log.warn('the AI vote failed', { ...ctx, error: (e as Error).message });
    return false;
  }
}
