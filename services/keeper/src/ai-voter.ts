// The AI resolver vote (EVIDENCE-DESIGN §5): for each venue market with an evidence pot judged by this key (so it has
// read that pot's evidence; a pot with another judge is not its business) or listed by the API without any pot (since
// 7 Dec 2026: the launch, politics and culture markets; there is no evidence to read), past close_ts, up to its
// resolution deadline and still open to votes (vote_outcome's rule: below the quorum the program reopens a closed
// window), that this key has not voted on, ask the resolver
// (POST /internal/vote-decision: the resolution source and the revealed evidence) and cast an ordinary bonded
// vote_outcome only at confidence ≥ VOTE_MIN_CONFIDENCE. The evidence string is the receipt's link
// (RECEIPT_BASE_URL/v1/ai/receipts/<sha256>, ≤ 300 bytes); the receipt is stored before the vote is sent. Devnet keeps
// min_voters = 3, so the AI is one bonded voter among three, never the resolver on its own.
//
// A market where the model is not sure (or a failure) is asked again only after VOTE_COOLDOWN_SEC; within LAST_CALL_SEC
// of the resolution deadline (no vote lands after it) after LAST_CALL_COOLDOWN_SEC, and the reading is told it is the
// last call (it then decides on the source as it stands).
//
// One reading is not a vote. A figure can stand in the source and not be the one that decides (a provisional value, an
// earlier row standing in for one published a few minutes late), so the vote is cast on a second reading, CONFIRM_SEC
// or more after the first, that gives the same outcome; the receipt is the second reading's and names the first. A
// reading with another outcome becomes the new first one, and one that does not settle the market forgets it. Only
// with less than CONFIRM_SEC left before the resolution deadline is a single reading cast.
//
// A try that read nothing is no reading: the resolver could not fetch the source (its answer says `unread`; it asked
// nobody) or did not answer at all. It keeps a first reading, and is made again after UNREAD_RETRY_SEC instead of the
// cooldown, UNREAD_RETRIES times in a row at most (7 Dec 2026, market 5917683242549842856: two minutes after the AI's
// vote a team reading answered 0 at confidence 0.6, the answer the model gives when the fetch failed, while 15 readings
// of the readable source gave the outcome at 0.96; the team then waited its 30-minute cooldown, the whole voting window).
import type { PublicKey } from '@solana/web3.js';
import {
  type EvidenceAi, type EvidenceApi, type EvidenceChain, MARKET_STATUS, MAX_AI_NOTES, type MarketBrief, type SourceRead, aiFile, aiMarket, decidesAtOf,
  decodeMarket, receipt, voteAnswer,
} from './evidence-agent.js';
import { POT_DISCRIMINATOR } from './evidence-judge.js';
import type { Logger } from './log.js';
import { MAX_EVIDENCE_BYTES, claimVoterBond, decodeEvidencePot, marketPda, voteOutcome, votePda } from './sdk.js';
import type { Sender } from './sender.js';
import type { Venue } from './venue.js';

/** Where the vote's evidence link points (the public site proxies /v1 to the API). */
export const RECEIPT_BASE_URL = 'https://veiledmarkets.xyz';
export const VOTE_MIN_CONFIDENCE = 0.9;
export const VOTE_COOLDOWN_SEC = 1_800;
/** The least time between the two readings a vote rests on, and how soon a first reading is read again. */
export const CONFIRM_SEC = 600;
/** How soon a try that read nothing (the source could not be fetched, the resolver did not answer) is made again… */
export const UNREAD_RETRY_SEC = 120;
/** …and how many such tries in a row are made that soon; after them the usual wait applies until a reading is made. */
export const UNREAD_RETRIES = 3;
/** The wait after a try: `unread` is how many tries in a row read nothing (undefined when the last one was a reading). */
export const waitAfter = (unread: number | undefined, wait: number) =>
  unread !== undefined && unread <= UNREAD_RETRIES ? Math.min(UNREAD_RETRY_SEC, wait) : wait;
/** Counts a try that read nothing, and returns the wait before the next one. */
export function noteUnread(unread: Map<string, number>, id: string, wait: number): number {
  const n = (unread.get(id) ?? 0) + 1;
  unread.set(id, n);
  return waitAfter(n, wait);
}
/** A reading's reason as the log keeps it. */
export const whyOf = (reasoning: string) => (reasoning.length > 240 ? `${reasoning.slice(0, 239)}…` : reasoning);
/** The last hours before a market's resolution deadline: votes are retried more often and the reading is told. */
export const LAST_CALL_SEC = 3 * 3_600;
export const LAST_CALL_COOLDOWN_SEC = 300;
/** The venue's min_voters on devnet: a market resolves by vote only with this many bonded voters. */
export const MIN_VOTERS = 3;

/** A venue market as the voters read it: the brief and its voter count. */
export interface VoterMarket extends MarketBrief {
  totalVoters: number;
}

export function decodeVoterMarket(venue: Venue, data: Uint8Array): VoterMarket {
  const raw = venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(data));
  return { ...decodeMarket(venue, data), totalVoters: Number(raw.total_voters) };
}

/** vote_outcome's own rule (votes.rs): past close, not past the resolution deadline, and below the quorum the window is open. */
export const voteOpen = (m: VoterMarket, now: number) =>
  now >= m.closeTs && now <= m.resolutionDeadline && VOTABLE.has(m.status) &&
  (m.totalVoters === 0 || m.totalVoters < MIN_VOTERS || now <= m.votingDeadline);
export const lastCall = (m: MarketBrief, now: number) => now >= m.resolutionDeadline - LAST_CALL_SEC;
export const cooldownOf = (m: MarketBrief, now: number) => (lastCall(m, now) ? LAST_CALL_COOLDOWN_SEC : VOTE_COOLDOWN_SEC);
/** Statuses in which vote_outcome is accepted (past close_ts): ACTIVE until someone closes it, CLOSED, PENDING_RESOLUTION. */
const VOTABLE = new Set<number>([MARKET_STATUS.ACTIVE, MARKET_STATUS.CLOSED, MARKET_STATUS.PENDING_RESOLUTION]);

export class VoterState {
  /** Market id → when the model was last asked (unix s). */
  readonly tried = new Map<string, number>();
  /** Market id → its metadata's decidesAt (Unix seconds) while that is still ahead: the market is not read before it. */
  readonly notBefore = new Map<string, number>();
  /** Market id → its first reading: an outcome that waits for a second reading to agree (CONFIRM_SEC later). */
  readonly first = new Map<string, FirstReading>();
  /** Market id → how many tries in a row read nothing (waitAfter); cleared by a reading. */
  readonly unread = new Map<string, number>();
  /** Markets voted on by this process (a dry run included). */
  readonly done = new Set<string>();
  /** Markets whose bond this process claimed (or found nothing to claim on). */
  readonly claimed = new Set<string>();
  usdcMint: PublicKey | undefined;
  readonly counts = { voted: 0, declined: 0, waiting: 0, unread: 0, failed: 0, bondsClaimed: 0 };
}

/** A reading that settled the market and waits for a second one: when it was made, its outcome and what it read. */
export interface FirstReading {
  at: number;
  outcome: number;
  sources: SourceRead[];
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
  /** The least seconds between the two readings a vote rests on (CONFIRM_SEC); 0 casts on one reading. */
  confirmSec?: number;
}

/** Votes on every due market; returns the votes cast. */
export async function voteDue(d: VoterDeps): Promise<number> {
  const now = d.now ? d.now() : Math.floor(Date.now() / 1000);
  const programId = d.venue.programId;
  const voter = d.sender.payer;
  const { ids: list, withPot } = await voterMarkets(d.chain, d.api, programId, voter, d.log);
  if (!list.length) return 0;
  const accounts = await d.chain.getAccounts(list.map((id) => marketPda(id, programId)));
  const due: VoterMarket[] = [];
  for (const acc of accounts) {
    if (!acc) continue;
    let m: VoterMarket;
    try {
      m = decodeVoterMarket(d.venue, acc.data);
    } catch {
      continue;
    }
    const id = m.id.toString();
    if (!voteOpen(m, now)) continue;
    if (d.state.done.has(id)) continue;
    // The market's own floor (metadata decidesAt): nothing is asked before it.
    const notBefore = d.state.notBefore.get(id);
    if (notBefore !== undefined && now < notBefore) continue;
    const tried = d.state.tried.get(id);
    // A first reading is read again after the confirmation time, not the whole cooldown.
    const wait = waitAfter(d.state.unread.get(id), usualWait(d, m, now));
    if (tried !== undefined && now - tried < wait) continue;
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
    if (await voteOne(d, m, now, withPot.has(id))) cast++;
  }
  return cast;
}

/**
 * The markets the AI voter (and the team voters) look at, ascending: those of the pots `judge` judges, and those the API
 * lists without any pot. A market whose pot names another judge is left out. If the API cannot be read, the pot
 * markets alone. `withPot`: the ids of `judge`'s pots (their evidence is read).
 */
export async function voterMarkets(
  chain: EvidenceChain, api: Pick<EvidenceApi, 'listedMarkets'>, programId: PublicKey, judge: PublicKey, log?: Logger,
): Promise<{ ids: bigint[]; withPot: Set<string> }> {
  const judges = new Map<string, PublicKey>();
  for (const { account } of await chain.findAccounts(programId, [{ offset: 0, bytes: POT_DISCRIMINATOR }])) {
    try {
      const pot = decodeEvidencePot(account.data);
      judges.set(pot.marketId.toString(), pot.judge);
    } catch {
      // Not this layout.
    }
  }
  const withPot = new Set([...judges].filter(([, j]) => j.equals(judge)).map(([id]) => id));
  const ids = new Set(withPot);
  try {
    for (const id of await api.listedMarkets()) if (!judges.has(id)) ids.add(id);
  } catch (e) {
    log?.warn('could not read the listed markets; voting on the pot markets only', { error: (e as Error).message });
  }
  const out = [...ids].filter((id) => /^\d+$/.test(id)).map((id) => BigInt(id));
  return { ids: out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), withPot };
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
  const list = (await voterMarkets(d.chain, d.api, programId, voter, d.log)).ids.filter((id) => !d.state.claimed.has(id.toString()));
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

/** The wait after a reading: a first reading is read again after the confirmation time, not the whole cooldown. */
const usualWait = (d: VoterDeps, m: MarketBrief, now: number) =>
  d.state.first.has(m.id.toString()) ? Math.min(d.confirmSec ?? CONFIRM_SEC, cooldownOf(m, now)) : cooldownOf(m, now);

async function voteOne(d: VoterDeps, m: MarketBrief, now: number, hasPot: boolean): Promise<boolean> {
  const id = m.id.toString();
  const ctx = { market: id };
  d.state.tried.set(id, now);
  try {
    const meta = await d.api.metadata(m.metadataHash);
    if (!meta) {
      d.log.warn('no metadata for the market; not voting', ctx);
      return false;
    }
    // The metadata's decidesAt (the earliest moment the result can be final, bound by the market's metadata hash):
    // before it nothing is read. The market is taken up again at that moment, with no cooldown in the way.
    const decidesAt = decidesAtOf(meta);
    if (decidesAt !== null && now < decidesAt) {
      d.state.notBefore.set(id, decidesAt);
      d.state.tried.delete(id);
      d.log.info('the result is not final yet; the AI does not read the market before it can be', { ...ctx, from: new Date(decidesAt * 1000).toISOString() });
      return false;
    }
    d.state.notBefore.delete(id);
    // A market without a pot has no evidence to read.
    const view = hasPot ? await d.api.evidence(id) : { pot: null, items: [] };
    // An item's files are named (name, type, sha256), never sent: the vote reads the source and the notes.
    const evidence = view.items
      .filter((it) => it.content)
      .map((it) => ({
        index: it.index, note: it.content!.note, links: it.content!.links, verdict: it.verdict,
        ...(it.content!.files?.length ? { files: it.content!.files.map(aiFile) } : {}),
      }))
      .slice(-MAX_AI_NOTES);

    let decision;
    try {
      decision = await d.ai.voteDecision({
        market: aiMarket(m, meta), evidence, now: new Date(now * 1000).toISOString(), ...(lastCall(m, now) ? { lastCall: true } : {}),
      });
    } catch (e) {
      d.state.counts.failed++;
      d.log.warn('the AI vote decision failed', { ...ctx, error: (e as Error).message, againInSec: noteUnread(d.state.unread, id, usualWait(d, m, now)) });
      return false;
    }
    // The source could not be fetched: no reading was made, so a first reading stands and the market is read again soon.
    if (decision.unread) {
      d.state.counts.unread++;
      d.log.info('the source could not be read; the AI reads the market again', {
        ...ctx, held: decision.held ?? decision.reasoning, againInSec: noteUnread(d.state.unread, id, usualWait(d, m, now)),
      });
      return false;
    }
    d.state.unread.delete(id);
    const { outcome, confidence } = decision;
    if (!Number.isInteger(outcome) || outcome < 1 || outcome > m.n || !(confidence >= VOTE_MIN_CONFIDENCE && confidence <= 1)) {
      d.state.counts.declined++;
      // The two readings a vote rests on follow each other: this one settles nothing, so the first is forgotten.
      d.state.first.delete(id);
      d.log.info('the AI does not vote yet', { ...ctx, outcome, confidence, ...(decision.held ? { held: decision.held } : { why: whyOf(decision.reasoning) }) });
      return false;
    }

    // One reading is not a vote (see the header): wait for a second one that agrees, unless the deadline leaves no time.
    const confirm = d.confirmSec ?? CONFIRM_SEC;
    const first = d.state.first.get(id);
    const confirmed = first !== undefined && first.outcome === outcome && now - first.at >= confirm;
    if (confirm > 0 && !confirmed && m.resolutionDeadline - now >= confirm) {
      if (!first || first.outcome !== outcome) d.state.first.set(id, { at: now, outcome, sources: decision.sources });
      d.state.counts.waiting++;
      d.log.info('the AI reading settles the market; it votes when a second reading agrees', { ...ctx, outcome, confidence, againInSec: confirm });
      return false;
    }

    const rec = receipt({
      v: 1, kind: 'vote', market: id, model: decision.model, promptSha256: decision.promptSha256, sources: decision.sources,
      answer: voteAnswer(decision), ...(confirmed ? { firstReading: first } : {}), revealAt: now,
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
    d.state.first.delete(id);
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
