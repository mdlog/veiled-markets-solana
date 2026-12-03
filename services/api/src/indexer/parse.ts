// Turns one confirmed transaction of the Veiled program into rows: tree leaves (pairs), roots, spent nullifiers,
// registered markets and the decoded event list. Pure, so it is tested against recorded transactions.
//
// One decoder for the whole project: events come from the SDK's `program.eventsFromTransaction` (workstream B), the
// same function wallets and tests use. It reads the self-CPI events (Deposited, Leaves, Withdrawn, Settled: an inner
// instruction of the program whose single account is its event authority, stack height ≥ 2, ALT-loaded keys
// resolved) and the `emit!` log events (MarketRegistered, ConfigChanged) printed while the program is the innermost
// running one, so no other program can forge either kind.
//
// Venue events (NEAR-PORT I-5) are `emit!` log events of `veiled_venue`, decoded by the SDK's `parseVenueEvents` under
// the same innermost-program rule. They come from the venue's own transactions (admin, close, resolve, cancel) and
// from `veiled` transactions that CPI into it (actions 5–13); both indexers (veiled and venue addresses) use this one
// parser, and the repository stores a signature once. An event this SDK does not know (a later stage's) is kept in
// the generic venue log with its raw bytes.
import bs58 from 'bs58';
import type { VersionedTransactionResponse } from '@solana/web3.js';
import type { IndexedTx, VenueRows } from '../db/repository.js';
import { eventsFromTransaction, parseVenueEvents, venueEventSubject, type VeiledEvent, type VenueEvent } from '../sdk.js';
import { hex } from '../util/bytes.js';
import type { VeiledProgram } from '../veiled/program.js';

const ZERO_LEAF = '0'.repeat(64);
const DEFAULT_KEY = '11111111111111111111111111111111';
/**
 * Actions whose right leaf is a minted note with an amount (the program's Leaves event carries it, and wallets need it
 * to recognise the note): pm-AMM BUY/SELL/REDEEM, every market action 5–11, the turbo actions 12–13 and the parlay
 * actions 14 (the kind-5 ticket note, amount = the payout) and 15 (the USDC a claim pays), and the evidence actions
 * 16 (the kind-7 evidence note, amount = the stake) and 17 (the USDC a claim pays) of EVIDENCE-DESIGN §3.4.
 */
const MINTING = new Set([1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
/** §12 F-02: Deposited and Leaves carry `tree: u32` (absent before tree rollover: tree 0). */
const treeOf = (e: VeiledEvent): number => Number((e as { tree?: number | bigint }).tree ?? 0);

type Json = string | number | boolean | bigint | null | Json[] | { [k: string]: Json };

/** An SDK event as storable JSON: bytes as hex, keys as base58 (u64 stay bigint; the repository writes strings). */
export function eventJson(e: VeiledEvent): { name: string; data: Record<string, Json> } {
  const data: Record<string, Json> = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 'name') continue;
    if (v instanceof Uint8Array) data[k] = hex(v);
    else if (v && typeof v === 'object' && 'toBase58' in v) data[k] = (v as { toBase58(): string }).toBase58();
    else data[k] = v as Json;
  }
  return { name: e.name, data };
}

/** A venue event as storable JSON (bytes hex, keys base58; bigints stay bigint, the repository writes strings). */
export function venueEventJson(e: VenueEvent): Record<string, Json> {
  const one = (v: unknown): Json => {
    if (v instanceof Uint8Array) return hex(v);
    if (v && typeof v === 'object' && 'toBase58' in v) return (v as { toBase58(): string }).toBase58();
    if (typeof v === 'bigint') return v.toString();
    if (Array.isArray(v)) return v.map(one);
    // A nested struct (a parlay's TicketLeg): its fields the same way.
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, one(x)]));
    return v as Json;
  };
  const data: Record<string, Json> = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 'name') continue;
    data[k] = Array.isArray(v) ? v.map(one) : v instanceof Uint8Array || (v && typeof v === 'object' && 'toBase58' in v) ? one(v) : (v as Json);
  }
  return data;
}

/**
 * What the generic log keeps of a turbo bet or claim: the round only. Bets carry no identity, and the log never holds
 * a bet's or claim's amount, side or payout (amounts would let a reader pair a bet with its claim).
 */
const REDACTED = new Set(['TurboBet', 'TurboClaimed']);

/** The venue rows of one transaction: every event (the generic log), plus typed rows for the known ones. */
export function venueRows(events: readonly VenueEvent[]): VenueRows {
  const rows: Required<VenueRows> = {
    events: [], markets: [], trades: [], liquidity: [], outcomes: [],
    votes: [], disputes: [], committeeSets: [], committeeVotes: [], changes: [], bondClaims: [], rounds: [], roundEvents: [], roundBets: [],
  };
  const str = (r: readonly bigint[]) => r.map((x) => x.toString());
  const change = (ord: number, market: string, e: VenueEvent, f: Partial<NonNullable<VenueRows['changes']>[number]>) =>
    rows.changes.push({ ord, market, event: e.name, outcome: null, code: null, actor: null, atTs: null, deadline: null, data: venueEventJson(e), ...f });
  events.forEach((e, ord) => {
    const subject = venueEventSubject(e)?.toBase58() ?? null;
    const name = e.name === 'Unknown' ? (e.idlName ? `Unknown:${e.idlName}` : 'Unknown') : e.name;
    const data = REDACTED.has(e.name) && 'round' in e ? { round: e.round.toBase58() } : venueEventJson(e);
    rows.events.push({ name, known: e.name !== 'Unknown', market: subject, data });
    const market = subject!;
    switch (e.name) {
      case 'MarketCreated':
        rows.markets.push({
          market, marketId: e.marketId.toString(), n: e.n, metadataHash: hex(e.metadataHash), closeTs: Number(e.closeTs),
          resolutionDeadline: Number(e.resolutionDeadline), liquidity: e.liquidity.toString(), lp: e.lp.toString(),
        });
        break;
      case 'MarketTraded':
        rows.trades.push({
          ord, market, outcome: e.outcome, direction: e.direction, usdc: e.usdc.toString(), shares: e.shares.toString(),
          reserves: str(e.reserves), feeProtocol: e.feeProtocol.toString(), feeCreator: e.feeCreator.toString(), feeLp: e.feeLp.toString(),
        });
        break;
      case 'LiquidityChanged':
        rows.liquidity.push({
          ord, market, added: e.added, usdc: e.usdc.toString(), lp: e.lp.toString(), totalLp: e.totalLp.toString(), reserves: str(e.reserves),
        });
        break;
      case 'Resolved':
        rows.outcomes.push({ ord, market, kind: 'resolved', winner: e.winner, resolvedBy: e.by });
        change(ord, market, e, {
          outcome: e.winner, code: e.by, actor: e.actor?.toBase58() ?? null, atTs: e.resolvedAt === null ? null : Number(e.resolvedAt),
        });
        break;
      case 'Cancelled':
        rows.outcomes.push({ ord, market, kind: 'cancelled', winner: null, resolvedBy: null });
        change(ord, market, e, { code: e.reason, actor: e.actor?.toBase58() ?? null });
        break;
      case 'TradingClosed':
        change(ord, market, e, { actor: e.by.toBase58(), atTs: Number(e.closeTs) });
        break;
      case 'EarlyCloseSet':
        change(ord, market, e, { code: e.allowed ? 1 : 0 });
        break;
      case 'VotesCounted':
        change(ord, market, e, { outcome: e.outcome, deadline: Number(e.disputeDeadline) });
        break;
      case 'Escalated':
        change(ord, market, e, { code: e.reason, actor: e.actor.toBase58(), atTs: Number(e.escalatedAt), deadline: Number(e.committeeDeadline) });
        break;
      case 'CommitteeDecided':
        change(ord, market, e, { outcome: e.outcome, atTs: Number(e.decidedAt) });
        break;
      case 'Voted':
        rows.votes.push({
          ord, market, voter: e.voter.toBase58(), outcome: e.outcome, bond: e.bond.toString(), first: e.first, evidence: e.evidence,
          votingDeadline: Number(e.votingDeadline), disputeDeadline: Number(e.disputeDeadline), totalVoters: e.totalVoters,
          totalBonded: e.totalBonded.toString(),
        });
        break;
      case 'Disputed':
        rows.disputes.push({
          ord, market, disputer: e.disputer.toBase58(), originalOutcome: e.originalOutcome, proposedOutcome: e.proposedOutcome,
          bond: e.bond.toString(), disputedAt: Number(e.disputedAt),
        });
        break;
      case 'CommitteeSet':
        rows.committeeSets.push({ ord, members: e.members.map((k) => k.toBase58()), quorum: e.quorum });
        break;
      case 'CommitteeVoted':
        rows.committeeVotes.push({ ord, market, member: e.member.toBase58(), outcome: e.outcome });
        break;
      case 'BondClaimed':
        rows.bondClaims.push({
          ord, market, claimant: e.claimant.toBase58(), kind: e.kind, outcome: e.outcome, bond: e.bond.toString(),
          slashShare: e.slashShare.toString(), reward: e.reward.toString(), paid: e.paid.toString(),
        });
        break;
      case 'RoundOpened':
        rows.rounds.push({
          round: market, roundId: hex(e.roundId), assetId: e.assetId.toString(), symbol: e.symbol, opener: e.opener.toBase58(),
          priceAccount: e.priceAccount.toBase58(), feedId: hex(e.feedId), openPrice: e.price.toString(), openConf: e.conf.toString(),
          expo: e.expo, openPublishTime: Number(e.publishTime), openTs: Number(e.openTs), closeTs: Number(e.closeTs),
          bettingDeadline: Number(e.bettingDeadline), closeWindow: Number(e.closeWindow),
        });
        break;
      case 'RoundSettled':
        rows.roundEvents.push({
          ord, round: market, event: e.name, status: e.status, winner: e.winner, price: e.price.toString(), conf: e.conf.toString(),
          publishTime: Number(e.publishTime), poolUp: e.poolUp.toString(), poolDown: e.poolDown.toString(), byAdmin: null, swept: null,
          feePot: null, unclaimed: null,
        });
        break;
      case 'RoundCancelled':
        rows.roundEvents.push({
          ord, round: market, event: e.name, status: 3, winner: null, price: null, conf: null, publishTime: null, poolUp: e.poolUp.toString(),
          poolDown: e.poolDown.toString(), byAdmin: e.byAdmin, swept: null, feePot: null, unclaimed: null,
        });
        break;
      case 'RoundClosed':
        rows.roundEvents.push({
          ord, round: market, event: e.name, status: null, winner: null, price: null, conf: null, publishTime: null, poolUp: null, poolDown: null,
          byAdmin: null, swept: e.swept.toString(), feePot: e.feePot.toString(), unclaimed: e.unclaimed.toString(),
        });
        break;
      case 'TurboBet':
        // The side is kept to count bets per side; the pools (round-wide, on chain in the round) update the round row
        // and are not stored with the bet.
        rows.roundBets.push({ ord, round: market, side: e.side, poolUp: e.poolUp.toString(), poolDown: e.poolDown.toString() });
        break;
      default:
        // ConfigChanged, TurboFeedSet (the feeds are read live from chain), TurboClaimed (nothing per claim is kept)
        // and unknown events live in the generic log only.
        break;
    }
  });
  return rows;
}

export function parseVeiledTx(
  program: VeiledProgram,
  signature: string,
  tx: VersionedTransactionResponse,
  finalized: boolean,
  opts: { venueProgramId?: string } = {},
): IndexedTx {
  const base: IndexedTx = {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
    finalized,
    leaves: [],
    roots: [],
    nullifiers: [],
    events: [],
    registered: [],
  };
  // A failed transaction changed nothing; it is stored (empty) only so it is not fetched again.
  if (!tx.meta || tx.meta.err) return base;

  const me = program.programId.toBase58();
  const events = eventsFromTransaction(tx, me);
  const warnings: string[] = [];
  // Self-CPI events cannot be truncated; only a log event (MarketRegistered, ConfigChanged, the venue's) can be lost.
  if ((tx.meta.logMessages ?? []).includes('Log truncated')) {
    warnings.push(`logs truncated in ${signature}: a MarketRegistered/ConfigChanged or venue event may be missing`);
  }
  if (opts.venueProgramId) {
    const venue = parseVenueEvents(tx.meta.logMessages ?? [], opts.venueProgramId);
    if (venue.length) base.venue = venueRows(venue);
  }

  // Spent nullifiers come from Leaves/Withdrawn (nf1, nf2). The transact instruction data is a cross-check.
  const fromEvents = [
    ...new Set(events.flatMap((e) => (e.name === 'Leaves' || e.name === 'Withdrawn' ? [hex(e.nf1), hex(e.nf2)] : []))),
  ];
  const fromIx = [...new Set(transactNullifiers(program, tx, me))];
  base.nullifiers = fromEvents.length ? fromEvents : fromIx;
  const same = fromIx.length === fromEvents.length && fromIx.every((n) => fromEvents.includes(n));
  if (!same && (fromIx.length || fromEvents.length)) {
    warnings.push(`nullifier cross-check failed in ${signature}: events [${fromEvents.join(',')}] vs instructions [${fromIx.join(',')}]`);
  }

  base.events = events.map(eventJson);
  for (const e of events) {
    if (e.name === 'Deposited') {
      const index = Number(e.index);
      const tree = treeOf(e);
      base.leaves.push(
        { tree, index, commitment: hex(e.commitment), memo: hex(e.memo), mintedAmount: null, action: 0, market: null, side: null },
        { tree, index: index + 1, commitment: ZERO_LEAF, memo: '', mintedAmount: null, action: 0, market: null, side: null },
      );
      base.roots.push({ tree, leafCount: index + 2, root: hex(e.root) });
    } else if (e.name === 'Leaves') {
      const index = Number(e.index);
      const tree = treeOf(e);
      const market = e.market.toBase58() === DEFAULT_KEY ? null : e.market.toBase58();
      const side = e.side || null;
      base.leaves.push(
        { tree, index, commitment: hex(e.left), memo: hex(e.memoA), mintedAmount: null, action: e.action, market, side },
        {
          tree,
          index: index + 1,
          commitment: hex(e.right),
          memo: hex(e.memoB),
          mintedAmount: MINTING.has(e.action) ? e.mintedAmount.toString() : null,
          action: e.action,
          market,
          side,
        },
      );
      base.roots.push({ tree, leafCount: index + 2, root: hex(e.root) });
    } else if (e.name === 'MarketRegistered') {
      base.registered.push({ market: e.market.toBase58(), marketId: e.marketId.toString(), curated: e.curated });
    }
  }
  if (warnings.length) base.warnings = warnings;
  return base;
}

/** Nullifiers in the transaction's `transact` instructions (top level or CPI'd), for the cross-check. */
function transactNullifiers(program: VeiledProgram, tx: VersionedTransactionResponse, me: string): string[] {
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const out: string[] = [];
  const visit = (programIdIndex: number, data: Uint8Array) => {
    if (keys.get(programIdIndex)?.toBase58() !== me) return;
    const nfs = program.decodeTransactNullifiers(data);
    if (nfs) out.push(...nfs);
  };
  for (const c of msg.compiledInstructions) visit(c.programIdIndex, c.data);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const c of inner.instructions) visit(c.programIdIndex, bs58.decode(c.data));
  return out;
}
