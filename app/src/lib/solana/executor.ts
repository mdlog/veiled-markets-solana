// Runs the Aleo-shaped calls the pages build ({ program, function, inputs }) on Solana:
//   - private trading (BUY, SELL, REDEEM, WITHDRAW; on venue markets MKT_BUY/SELL/REDEEM/REFUND, LP_ADD/WITHDRAW and
//     MKT_CREATE) is proven in the browser and relayed: the user's wallet never signs it and is not linked to the
//     position on chain;
//   - the venue's public steps (votes, disputes, finalising, bond claims, the committee) are signed by the wallet, as
//     NEAR's account calls were (venue-public.ts);
//   - a venue feature whose flag is off, and turbo and parlays, throw VenueUnavailableError, never a fake success.
//
// NEAR-origin: src/lib/near/executor.ts (same exported names). Record inputs are the plaintexts from ./records.ts;
// they name the note to spend through its commitment.
import { getNearMarket, invalidateReads } from './chain';
import { leoBig, leoNum, leoValue, nearId } from './ids';
import { commitmentOf, marketIdOf } from './records';
import { deposit, noteKeys, type PrivateStep } from './private';
import { getEngine, type VenueAction } from './engine';
import { DataError, VenueUnavailableError } from './errors';
import { FEATURES, KIND } from './config';
import type { VenueMetadata } from '@veiled/sdk/api/types';
import { invalidateVenue, postVenueMetadata, readVenueMarket, venueDisplay } from './venue';
import { runVenuePublic, type VenuePublicCall } from './venue-public';

export interface AleoCall {
  program: string;
  function: string;
  inputs: string[];
  fee?: number;
  privateFee?: boolean;
  recordIndices?: number[];
}

export interface ExecResult {
  transactionId: string;
  value?: unknown;
}

// ------------------------------------------------------------------ bookkeeping the polling helpers read

const txOutcome = new Map<string, 'accepted' | 'rejected'>();
let lastStep: PrivateStep | null = null;
const stepListeners = new Set<(s: PrivateStep) => void>();

/** What a transaction this tab sent ended as ('accepted' once it ran). */
export const knownTxOutcome = (txId: string) => txOutcome.get(txId) ?? null;
const created = new Map<string, string>();
const stashed = new Map<string, VenueCreateRequest>();

/** What the create page stashes before it submits: the venue metadata and the times MKT_CREATE binds. */
export interface VenueCreateRequest {
  metadata: VenueMetadata;
  closeTs: number;
  resolutionDeadline: number;
  /** Creator liquidity in micro-USDC (the relayer fee comes out of it). */
  liquidity: bigint;
}

/** The venue market id this tab created for a question hash, once its MKT_CREATE was relayed. */
export const createdMarketFor = (questionHash: string): string | null => created.get(questionHash) ?? null;
/** The create page stashes its metadata under the question hash it passes as `inputs[0]` to `create_market`. */
export function stashMarketMetadata(questionHash: string, meta: unknown): void {
  stashed.set(questionHash, meta as VenueCreateRequest);
}
/** Progress of the private action in flight (unlocking → syncing → proving → relaying → done). */
export function onPrivateStep(cb: (s: PrivateStep) => void): () => void {
  stepListeners.add(cb);
  if (lastStep) cb(lastStep);
  return () => stepListeners.delete(cb);
}
const step = (s: PrivateStep) => {
  lastStep = s;
  for (const cb of stepListeners) cb(s);
};

// ------------------------------------------------------------------ calls

async function marketFor(id: string) {
  const m = await getNearMarket(id);
  if (!m) throw new Error('This market does not exist on this cluster.');
  return {
    address: m.id,
    marketId: m.question_hash,
    name: (JSON.parse(m.metadata) as { q?: string }).q ?? 'Market',
    registered: true,
    listed: true,
    endTs: Number(m.deadline) * 4,
    price: 0.5,
    liquidity: Number(m.total_liquidity),
  };
}

/** One private action, through the engine, with its steps reported. */
async function privateCall(run: (on: (e: { step: string }) => void) => Promise<{ signature: string }>): Promise<ExecResult> {
  const r = await run((e) => step(stepOfId(e.step)));
  return { transactionId: r.signature };
}

const stepOfId = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : id === 'sign' || id === 'screen' ? 'unlocking' : 'syncing';

/** The venue market a call names (its decimal id), when venue markets are on and it is one. */
async function venueMarketFor(id: string) {
  if (!FEATURES.venueMarkets) return null;
  let key: string;
  try {
    key = nearId(leoValue(id));
  } catch {
    return null;
  }
  const d = await readVenueMarket(key).catch(() => null);
  return d ? { address: d.market, marketId: d.market_id, name: venueDisplay(d).question } : null;
}

/** A private venue action through the engine, with the NEAR step UI's steps. */
async function venueCall(action: VenueAction, market: { address: string; marketId: string; name: string }, outcome: number, amount: bigint, slippageBps?: number, create?: Parameters<Awaited<ReturnType<typeof getEngine>>['venue']>[0]['create']): Promise<ExecResult> {
  const engine = await getEngine();
  step('unlocking');
  const keys = await noteKeys();
  step('syncing');
  const snap = await engine.sync(keys, keys.wallet);
  const r = await privateCall((on) =>
    engine.venue({ keys, wallet: keys.wallet, snapshot: snap, action, market, outcome, amount, ...(slippageBps ? { slippageBps } : {}), ...(create ? { create } : {}) }, (e) => on({ step: e.step })),
  );
  invalidateVenue();
  invalidateReads();
  return r;
}

/**
 * Portfolio's claim of a venue position, in its row: MKT_REDEEM of every note of the winning outcome (1 USDC a share),
 * or MKT_REFUND of a cancelled market's (pro rata), proved in this browser and relayed. The wallet signs nothing.
 */
export async function claimVenuePosition(
  marketId: string,
  outcome: number,
  mode: 'redeem' | 'refund',
  onStep?: (s: PrivateStep) => void,
): Promise<ExecResult> {
  const off = onStep ? onPrivateStep(onStep) : () => undefined;
  try {
    const m = await venueMarketFor(marketId);
    if (!m) throw new DataError('not-found', 'This venue market is not on this cluster any more.');
    const engine = await getEngine();
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    const held = snap.notes
      .filter((n) => n.status !== 'spent' && n.kind === KIND.VENUE_SHARE && n.asset.toString() === m.marketId && n.sub === outcome)
      .reduce((s, n) => s + n.amount, 0n);
    if (held === 0n) throw new DataError('not-found', 'This position was already claimed. Refresh your positions.');
    return await venueCall(mode, m, outcome, held);
  } finally {
    off();
  }
}

/** The slippage a NEAR form allowed, from its expected and minimum outputs (10 bps to 50 %). */
const slippageOf = (expected: bigint, min: bigint): number => {
  if (expected <= 0n || min <= 0n || min >= expected) return 100;
  return Math.min(5_000, Math.max(10, Number(((expected - min) * 10_000n) / expected)));
};

/** A venue note (venue shares or LP) named by a record's commitment, or null for anything else (the pm-AMM paths). */
async function venueNoteOf(record: string) {
  const commitment = commitmentOf(record);
  if (commitment === null) return null;
  const engine = await getEngine();
  const keys = await noteKeys();
  const snap = await engine.sync(keys, keys.wallet);
  const note = snap.notes.find((n) => n.commitment === commitment);
  if (!note || (note.kind !== KIND.VENUE_SHARE && note.kind !== KIND.LP)) return null;
  if (note.status === 'spent') throw new DataError('not-found', 'This private position was already spent. Refresh your positions.');
  return { note, snap };
}

/** The public venue instructions the NEAR panels call, by their NEAR function names. */
const PUBLIC_CALLS = new Set([
  'vote_outcome', 'dispute_resolution', 'finalize_votes', 'confirm_resolution', 'settle_market', 'claim_voter_bond',
  'claim_dispute_bond', 'close_market', 'cancel_market', 'initiate_escalation', 'committee_vote_resolve',
  'finalize_committee_vote', 'close_committee_vote',
]);

/** The flag each public instruction needs: the committee's own, else resolution. */
const publicFlag = (fn: string) => (/committee|escalation/.test(fn) ? FEATURES.committee : FEATURES.resolution);

async function publicCall(fn: string, inputs: string[]): Promise<ExecResult> {
  const first = inputs[0] ?? '';
  // A bond receipt names its market (`market_id: 933.private`); every other call passes the id first.
  const id = first.match(/market_id:\s*(\d+)/)?.[1] ?? marketIdOf(first) ?? (/^\s*\{/.test(first) ? null : leoValue(first));
  const m = id ? await venueMarketFor(id) : null;
  if (!m) throw new DataError('not-found', 'This is not a venue market on this cluster.', 'Votes, disputes and bonds exist only on venue markets.');
  const outcome = inputs[1] ? leoNum(inputs[1]) : 0;
  const callOf = (): VenuePublicCall => {
    if (fn === 'vote_outcome') return { name: 'vote_outcome', outcome, evidence: inputs.slice(3).find((x) => x && !/^\d+field$/.test(x)) ?? '' };
    if (fn === 'dispute_resolution') return { name: 'dispute_resolution', outcome };
    if (fn === 'committee_vote_resolve') return { name: 'committee_vote_resolve', outcome };
    return { name: fn as Exclude<VenuePublicCall['name'], 'vote_outcome' | 'dispute_resolution' | 'committee_vote_resolve'> };
  };
  const r = await runVenuePublic(m.marketId, callOf(), (s) => step(s === 'sign' ? 'unlocking' : 'relaying'));
  invalidateReads();
  return { transactionId: r.signature, value: r };
}

async function dispatch(call: AleoCall): Promise<ExecResult> {
  const fn = call.function;
  const inputs = call.inputs ?? [];
  const engine = await getEngine();

  // ---- venue markets: private actions through the engine, public ones signed by the wallet
  if (FEATURES.venueMarkets) {
    if (/^buy_shares(_private|_usdcx|_usad)?$/.test(fn)) {
      const [marketId, outcome, amountIn, expected, minSharesOut] = inputs as [string, string, string, string, string];
      const m = await venueMarketFor(marketId);
      if (m) return venueCall('buy', m, leoNum(outcome), leoBig(amountIn), slippageOf(leoBig(expected || '0'), leoBig(minSharesOut || '0')));
    }
    if (/^(sell_shares|redeem_shares|claim_refund)(_usdcx|_usad)?$/.test(fn) || /^(withdraw_lp_resolved|claim_lp_refund)/.test(fn)) {
      const found = await venueNoteOf(inputs[0] ?? '');
      if (found) {
        const { note, snap } = found;
        const m = await venueMarketFor(note.asset.toString());
        if (!m) throw new DataError('not-found', 'This venue market is not on this cluster any more.');
        const held = snap.notes
          .filter((n) => n.status !== 'spent' && n.kind === note.kind && n.asset === note.asset && n.sub === note.sub)
          .reduce((s, n) => s + n.amount, 0n);
        if (note.kind === KIND.LP) {
          if (!FEATURES.liquidity) throw new VenueUnavailableError('Withdrawing LP');
          // The side is the LP class (the note's sub): `held` is that class's notes only (creator LP is sub 1).
          return venueCall('lp_withdraw', m, note.sub, held);
        }
        if (/^sell_shares/.test(fn)) {
          const amount = leoBig(inputs[2] ?? '0') > 0n ? leoBig(inputs[2] ?? '0') : note.amount;
          return venueCall('sell', m, note.sub, amount > held ? held : amount);
        }
        return venueCall(/^claim_refund/.test(fn) ? 'refund' : 'redeem', m, note.sub, held);
      }
    }
    if (/^add_liquidity/.test(fn)) {
      if (!FEATURES.liquidity) throw new VenueUnavailableError('Adding liquidity');
      const m = await venueMarketFor(inputs[0] ?? '');
      if (!m) throw new DataError('not-found', 'Liquidity is added to venue markets only.');
      // The form's expected LP units are an estimate; the relayer's quote sets the floor (default slippage).
      return venueCall('lp_add', m, 0, leoBig(inputs[1] ?? '0'));
    }
    if (/^create_market/.test(fn) && FEATURES.create) {
      const key = leoValue(inputs[0] ?? '');
      const req = stashed.get(inputs[0] ?? '') ?? stashed.get(key);
      if (!req) throw new Error('The market details were lost before submitting. Reload the page and try again.');
      const posted = await postVenueMetadata(req.metadata);
      const n = req.metadata.outcomeLabels.length;
      const r = await venueCall('create', { address: posted.market_pda, marketId: posted.market_id, name: req.metadata.question }, n, req.liquidity, undefined, {
        metadata: req.metadata,
        metadataHash: posted.hash,
        closeTs: req.closeTs,
        resolutionDeadline: req.resolutionDeadline,
      });
      created.set(inputs[0] ?? key, posted.market_id);
      return { transactionId: r.transactionId, value: { marketId: posted.market_id, market: posted.market_pda } };
    }
    if (PUBLIC_CALLS.has(fn) && publicFlag(fn)) return publicCall(fn, inputs);
  }

  // ---- private trading (relayed)
  if (/^buy_shares(_private|_usdcx|_usad)?$/.test(fn)) {
    const [marketId, , amountIn, , minSharesOut] = inputs as [string, string, string, string, string];
    const market = await marketFor(marketId);
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    return privateCall((on) =>
      engine.trade({ keys, wallet: keys.wallet, market, action: 'buy', side: 'yes', amount: leoBig(amountIn), minOutput: leoBig(minSharesOut || '0'), fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }
  if (/^sell_shares(_usdcx|_usad)?$/.test(fn)) {
    const [record, , maxSharesUsed] = inputs as [string, string, string];
    const commitment = commitmentOf(record);
    if (commitment === null) throw new Error('This position is not a private note. Refresh your positions and try again.');
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    const note = snap.notes.find((n) => n.commitment === commitment);
    if (!note) throw new Error('This private position was not found in your notes. Refresh and try again.');
    const market = await marketFor(note.asset.toString());
    return privateCall((on) =>
      engine.trade({ keys, wallet: keys.wallet, market, action: 'sell', side: note.sub === 2 ? 'no' : 'yes', amount: leoBig(maxSharesUsed), minOutput: 1n, fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }
  if (/^(redeem_shares|claim_refund)(_usdcx|_usad)?$/.test(fn)) {
    const commitment = commitmentOf(inputs[0]);
    if (commitment === null) throw new Error('This position is not a private note. Refresh your positions and try again.');
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    const note = snap.notes.find((n) => n.commitment === commitment);
    if (!note) throw new Error('This private position was not found in your notes. Refresh and try again.');
    const market = await marketFor(note.asset.toString());
    return privateCall((on) =>
      engine.redeem({ keys, wallet: keys.wallet, market, side: note.sub === 2 ? 'no' : 'yes', fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }

  // ---- public resolution, fees, LP, turbo and parlays (venue features, not served yet)
  const venue: Record<string, string> = {
    add_liquidity: 'Adding liquidity',
    withdraw_lp_resolved: 'Withdrawing LP',
    claim_lp_refund: 'Claiming an LP refund',
    close_market: 'Closing a market',
    cancel_market: 'Cancelling a market',
    finalize_votes: 'Finalizing votes',
    confirm_resolution: 'Confirming a resolution',
    settle_market: 'Settling a market',
    vote_outcome: 'Voting on a market',
    dispute_resolution: 'Disputing a resolution',
    claim_voter_bond: 'Claiming a voter bond',
    claim_dispute_bond: 'Claiming a dispute bond',
    // On Solana the creator is private: creator fees accrue to the creator's own LP note (Creator LP), paid by its
    // LP_WITHDRAW.
    withdraw_creator_fees: 'Withdrawing creator fees',
    initiate_escalation: 'Escalating to the committee',
    committee_vote_resolve: 'Committee votes',
    finalize_committee_vote: 'Finalizing committee votes',
    governance_resolve: 'Governance resolution',
    buy_up_down: 'Turbo rounds',
    claim_winnings: 'Turbo claims',
  };
  for (const [prefix, what] of Object.entries(venue)) {
    if (fn === prefix || fn.startsWith(`${prefix}_`)) throw new VenueUnavailableError(what);
  }
  if (/^create_market/.test(fn)) throw new VenueUnavailableError('Creating a market');
  throw new Error(`${fn} (${call.program}) is not part of this Solana deployment.`);
}

/** Runs one call; resolves once it has executed. Errors carry wallet-cancel and program reasons. */
export async function executeAleoCall(call: AleoCall): Promise<ExecResult> {
  try {
    const r = await dispatch(call);
    txOutcome.set(r.transactionId, 'accepted');
    return r;
  } catch (err) {
    if (err instanceof Error && /cancel/i.test(err.message)) throw new Error('Transaction rejected by user');
    throw err;
  } finally {
    lastStep = null;
  }
}

export { deposit, leoNum };
