// Crowd-seeded launches (LAUNCH-DESIGN §5, on the minimal cut's turbo alias, §7). The Dashboard's Launching section
// shows the launches still collecting pledges, from /v1/venue/launches?status=funding; the launch page and Portfolio
// read one from /v1/venue/launches/:id. Pledges, withdrawals and exits are private actions through the engine
// (SdkEngine.launch): TURBO_BET (12) with the Launch PDA as the venue account pledges, TURBO_CLAIM (13) on the Launch
// withdraws, TURBO_CLAIM on the Market it opened exits. The wallet signs none of them. In demo mode (?source=mock)
// there are no launches.
//
// The app's typecheck reads @veiled/sdk through declarations that predate the launch routes (scripts/sdk-types.mjs),
// so the client and its wire types come from the SDK sources, as lib/solana/venue-sdk.ts does for the venue modules.
// Vite resolves both to the same module.
import { VeiledApi } from '../../../../packages/sdk/src/api/client.ts';
import type { VenueLaunch, VenueLaunchProposeRequest, VenueLaunchProposeResponse } from '../../../../packages/sdk/src/api/types.ts';
import { toDataError } from './api';
import { API_URL, KIND } from './config';
import { DataError } from './errors';
import { countdown, formatUsdc } from './format';
import { getEngine, type ActionResult, type OnStep, type PrivateSnapshot, type SdkEngine } from './engine';
import { launchLabels, pledgeProblem, type LaunchSide, type OpenedMarket } from './launch';
import { isMockData } from './mode';
import { noteKeys, refreshNotes, type NoteKeys } from './private';
import { cachedView, invalidateViews } from './rpc';
import { readVenueLive, readVenueMarket } from './venue';
import { venueLaunch } from './venue-sdk';

export type { VenueLaunch, VenueLaunchProposeResponse };

const api = new VeiledApi({ baseUrl: API_URL, timeoutMs: 15_000 });

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toDataError(e, path);
  }
}

/**
 * The launches a card is shown for: still funding (the API's `funding` excludes a launch past its deadline), listed
 * (its text stored and checked, not hidden), closing soonest first.
 */
export function fundingLaunches(launches: readonly VenueLaunch[], now: number): VenueLaunch[] {
  return launches
    .filter((l) => l.status === 'funding' && l.listed && l.funding_deadline > now)
    .sort((a, b) => a.funding_deadline - b.funding_deadline || (BigInt(a.market_id) < BigInt(b.market_id) ? -1 : 1));
}

/** Every listed launch still funding (one page of up to 200: the API's cap), cached for 5 s like the market list. */
export function readFundingLaunches(): Promise<VenueLaunch[]> {
  if (isMockData()) return Promise.resolve([]);
  return cachedView('venue:launches:funding', 5000, async () => {
    const page = await call('/v1/venue/launches', () => api.venueLaunches({ status: 'funding', limit: 200 }));
    return page.launches;
  });
}

/**
 * Every listed launch, whatever its status (funding, graduated, expired, cancelled), newest first: up to 1,000 in
 * pages of 200 (the API's cap), cached for 5 s. The header's notifications read this one list and match a wallet's
 * pledges to it in the browser, so no request names a launch the wallet holds.
 */
export function readAllLaunches(): Promise<VenueLaunch[]> {
  if (isMockData()) return Promise.resolve([]);
  return cachedView('venue:launches:all', 5000, async () => {
    const out: VenueLaunch[] = [];
    const limit = 200;
    for (let offset = 0; offset < 1000; offset += limit) {
      const page = await call('/v1/venue/launches', () => api.venueLaunches({ offset, limit }));
      out.push(...page.launches);
      if (out.length >= page.count || page.launches.length < limit) break;
    }
    return out;
  });
}

/** One launch by its decimal market id or its PDA, or null when there is none. */
export function readLaunch(key: string): Promise<VenueLaunch | null> {
  if (isMockData()) return Promise.resolve(null);
  return cachedView(`venue:launch:${key}`, 5000, async () => {
    try {
      return await call(`/v1/venue/launches/${key}`, () => api.venueLaunch(key));
    } catch (e) {
      if (e instanceof DataError && (e.code === 'not-found' || /bad_input|not_a_launch|launch_not_found/i.test(e.detail ?? ''))) return null;
      throw e;
    }
  });
}

/**
 * The text proposed already has a launch (or one is being proposed right now), or is a market already: nothing was
 * sent, and the page can link to it.
 */
export class AlreadyExistsError extends DataError {
  constructor(
    readonly kind: 'launch' | 'market',
    readonly marketId: string | null,
  ) {
    super(
      'relayer-refused',
      kind === 'launch' ? 'A launch of this exact market already exists.' : 'A market with this exact text already exists.',
      kind === 'launch' ? 'Nothing was spent. Open it and pledge to it instead.' : 'Nothing was spent. Trade that market, or change the text.',
    );
    this.name = 'AlreadyExistsError';
  }
}

/**
 * Proposes a crowd-seeded launch of a text already stored by POST /v1/venue/metadata (LAUNCH-DESIGN §1 step 1): the
 * API's relayer signs and pays `propose_launch`, so no wallet signs and none is named. The cached launch reads are
 * dropped, so the new launch shows at once.
 */
export async function proposeLaunch(req: VenueLaunchProposeRequest): Promise<VenueLaunchProposeResponse> {
  if (isMockData()) throw new DataError('venue-unavailable', 'Crowd launches are not in the demo pool.', 'Nothing was sent.');
  let r: VenueLaunchProposeResponse;
  try {
    r = await api.proposeLaunch(req);
  } catch (e) {
    const err = e as { code?: unknown; status?: unknown; message?: unknown; details?: { market_id?: unknown } } | null;
    const id = typeof err?.details?.market_id === 'string' ? err.details.market_id : null;
    if (err?.code === 'launch_exists' || err?.code === 'launch_in_progress') throw new AlreadyExistsError('launch', id);
    if (err?.code === 'market_exists') throw new AlreadyExistsError('market', id);
    const d = toDataError(e, '/v1/venue/launches');
    // A refusal the app has no words for (simulation_failed, venue_not_initialized, …): the relayer's, not the network's.
    const status = typeof err?.status === 'number' ? err.status : 0;
    if (d.code === 'network' && status >= 400) {
      throw status >= 500
        ? new DataError('relayer-down', 'The relayer cannot propose launches right now.', 'Nothing was spent. Try again in a minute.')
        : new DataError('relayer-refused', 'The relayer would not propose this launch.', typeof err?.message === 'string' ? err.message : undefined);
    }
    throw d;
  }
  invalidateViews('venue:launch');
  return r;
}

/** What a Launching card shows. */
export interface LaunchCard {
  /** The decimal market id the launch opens. */
  id: string;
  question: string;
  /** The two outcome labels (Yes, No unless the text names them). */
  labels: [string, string];
  pledged: bigint;
  threshold: bigint;
  /** 0–100, held at 100 once the threshold is met. */
  progress: number;
  /** The odds the market would open at (LAUNCH-DESIGN §2.3: Yes = Y / A), 0–1; null before the first pledge. */
  yes: number | null;
  pledgeCount: number;
  fundingDeadline: number;
  /** "2d 4h left", or "Funding closed". */
  timeLeft: string;
  /** Whether the launch can graduate now (the threshold met, each side at least 5 %). */
  ready: boolean;
  /** Where it stands, in words. */
  note: string;
}

/** A side by the API's number: 1 Yes, 2 No (or the text's own labels). */
const sideLabel = (labels: [string, string], side: number | null) => (side === 2 ? labels[1] : labels[0]);

/** Why the launch cannot graduate yet, or that it can (the API's `graduate_reason`, LAUNCH-DESIGN §2.3). */
export function launchNote(l: VenueLaunch, labels: [string, string]): string {
  if (l.can_graduate) return 'Threshold met: ready to open its market';
  const needed = l.graduate_needed === null ? null : BigInt(l.graduate_needed);
  switch (l.graduate_reason) {
    case 'below_threshold':
      return needed === null ? 'Below its threshold' : `${formatUsdc(needed)} to go`;
    case 'side_below_min':
      return needed === null
        ? 'Each side needs at least 5% of the pledges'
        : `${sideLabel(labels, l.graduate_side)} needs ${formatUsdc(needed)} more: each side needs at least 5%`;
    case 'funding_closed':
      return 'Funding closed';
    case 'paused':
      return 'Launches are paused';
    case 'market_exists':
      return 'A market with this question already exists';
    default:
      return 'Not funding';
  }
}

/** A launch as its card shows it, at `now` (unix seconds). */
export function launchCard(l: VenueLaunch, now: number): LaunchCard {
  const md = l.metadata;
  const labels: [string, string] = md?.outcomeLabels?.length === 2 ? [md.outcomeLabels[0]!, md.outcomeLabels[1]!] : ['Yes', 'No'];
  const yes = BigInt(l.pledged_yes);
  const no = BigInt(l.pledged_no);
  const pledged = yes + no;
  const threshold = BigInt(l.threshold);
  const yesBps = venueLaunch.openYesBps(yes, no);
  const left = countdown(l.funding_deadline, now);
  return {
    id: l.market_id,
    question: md?.question || `Launch #${l.market_id}`,
    labels,
    pledged,
    threshold,
    progress: venueLaunch.progressBps(pledged, threshold) / 100,
    yes: yesBps === null ? null : yesBps / 10_000,
    pledgeCount: l.pledge_count,
    fundingDeadline: l.funding_deadline,
    timeLeft: left === 'ended' ? 'Funding closed' : `${left} left`,
    ready: l.can_graduate,
    note: launchNote(l, labels),
  };
}

// ------------------------------------------------------------------ private actions

const nowSec = () => Math.floor(Date.now() / 1000);

/** Forget the cached launch reads (after a pledge, a withdrawal or an exit). */
export function invalidateLaunches(): void {
  invalidateViews('venue:launch');
}

/** The launch as the engine names it in a plan and a receipt. */
export function launchRef(l: VenueLaunch): { marketId: string; address: string; market: string; question: string; labels: [string, string] } {
  return { marketId: l.market_id, address: l.address, market: l.market, question: l.metadata?.question || `Launch #${l.market_id}`, labels: launchLabels(l) };
}

/** The SDK engine: launches are not in the demo pool. */
async function sdkEngine(): Promise<SdkEngine> {
  const engine = await getEngine();
  if (engine.kind !== 'sdk') throw new DataError('venue-unavailable', 'Launches are not in the demo pool.', 'Nothing was spent.');
  return engine;
}

/** Notes, and how many of them are spent: what changes once the indexer serves an action's leaves and nullifiers. */
const counts = (s: PrivateSnapshot) => ({ notes: s.notes.length, spent: s.notes.filter((n) => n.status === 'spent').length });

/**
 * The pool after the previous action: rescans until the indexer shows its new notes and its spent inputs (a few
 * seconds after it confirms), so the next action does not pick a note that is already spent. Up to `timeoutMs`.
 */
export async function poolAfter(
  engine: Pick<SdkEngine, 'sync'>,
  keys: NoteKeys,
  before: PrivateSnapshot,
  o: { timeoutMs?: number; pollMs?: number } = {},
): Promise<PrivateSnapshot> {
  const was = counts(before);
  const until = Date.now() + (o.timeoutMs ?? 90_000);
  for (;;) {
    const s = await engine.sync(keys, keys.wallet);
    const is = counts(s);
    if (is.notes > was.notes && is.spent > was.spent) return s;
    if (Date.now() >= until) {
      throw new DataError('relayer-down', 'The pool has not shown the first part of this pledge yet.', 'Your first part went through. Pledge the rest again in a minute.');
    }
    await new Promise((r) => setTimeout(r, o.pollMs ?? 2_000));
  }
}

/** One side of a pledge, once it went through. */
export interface PledgeStep {
  side: LaunchSide;
  amount: bigint;
  result: ActionResult & { fees: bigint };
}

/** A pledge: the sides that went through, and the side that did not when a split stopped after its first part. */
export interface PledgeOutcome {
  done: PledgeStep[];
  failed: { side: LaunchSide; amount: bigint; error: unknown } | null;
}

/**
 * Pledges `yes` and `no` USDC (micro) to a launch from the private balance: one private action per non-zero side, Yes
 * first (a split is two, one after the other, the second once the pool shows the first). Each pledge is exactly its
 * amount; its relayer fee comes on top. A failure of the first part throws (nothing was spent); a failure of the
 * second comes back in `failed`, with the first part in `done`.
 */
export async function pledgeLaunch(p: {
  launch: VenueLaunch;
  yes: bigint;
  no: bigint;
  /** The relayer fee the form showed (the quote settles it). */
  fee?: bigint;
  on?: OnStep;
  /** Called as each part starts: its index, the part count, its side and amount. */
  onPart?: (index: number, count: number, side: LaunchSide, amount: bigint) => void;
}): Promise<PledgeOutcome> {
  const problem = pledgeProblem(p.launch, p.yes, p.no, nowSec());
  if (problem) throw new DataError('relayer-refused', problem, 'Nothing was spent.');
  const parts = ([[1, p.yes], [2, p.no]] as const).filter(([, a]) => a > 0n);
  if (parts.length === 0) throw new DataError('unknown', 'Enter an amount to pledge.', 'Nothing was spent.');
  const engine = await sdkEngine();
  const keys = await noteKeys();
  let snapshot = await engine.sync(keys, keys.wallet);
  const out: PledgeOutcome = { done: [], failed: null };
  try {
    for (const [index, [side, amount]] of parts.entries()) {
      p.onPart?.(index, parts.length, side, amount);
      try {
        if (index > 0) {
          p.on?.({ step: 'select', detail: 'Waiting for the pool to show the first part.' });
          snapshot = await poolAfter(engine, keys, snapshot);
        }
        const result = await engine.launch(
          { keys, wallet: keys.wallet, snapshot, action: 'pledge', launch: launchRef(p.launch), side, amount, ...(p.fee !== undefined ? { fee: p.fee } : {}) },
          (e) => p.on?.(e),
        );
        out.done.push({ side, amount, result });
      } catch (e) {
        if (index === 0) throw e;
        out.failed = { side, amount, error: e };
        break;
      }
    }
  } finally {
    invalidateLaunches();
    void refreshNotes(false).catch(() => undefined);
  }
  return out;
}

/** The launch units this wallet holds on each side of a launch (its unspent kind-4 notes of the market id). */
export function launchHoldings(notes: PrivateSnapshot['notes'], marketId: string): [bigint, bigint] {
  const held: [bigint, bigint] = [0n, 0n];
  for (const n of notes) {
    if (n.kind !== KIND.TURBO || n.status === 'spent' || n.amount <= 0n || n.asset.toString() !== marketId || (n.sub !== 1 && n.sub !== 2)) continue;
    held[n.sub - 1] += n.amount;
  }
  return held;
}

/**
 * Withdraws (TURBO_CLAIM on the Launch: 1:1 while it funds, after its deadline, or once cancelled) or exits
 * (TURBO_CLAIM on the Market it opened, once that is final) every launch unit this wallet holds on `side`, privately.
 * What arrives is the USDC less the relayer fee.
 */
export async function claimLaunch(p: { launch: VenueLaunch; action: 'withdraw' | 'exit'; side: LaunchSide; on?: OnStep }): Promise<{ result: ActionResult & { fees: bigint }; units: bigint }> {
  if (p.action === 'withdraw' && p.launch.status === 'graduated') {
    throw new DataError('market-expired', 'This launch has opened its market, so its pledges no longer withdraw.', 'Nothing was spent. A pledge exits from Portfolio once the market is resolved or cancelled.');
  }
  if (p.action === 'exit' && p.launch.status !== 'graduated') {
    throw new DataError('market-expired', 'This launch has not opened its market, so its pledges withdraw instead.', 'Nothing was spent.');
  }
  const engine = await sdkEngine();
  p.on?.({ step: 'select' });
  const keys = await noteKeys();
  const snapshot = await engine.sync(keys, keys.wallet);
  const units = launchHoldings(snapshot.notes, p.launch.market_id)[p.side - 1]!;
  if (units === 0n) throw new DataError('insufficient-balance', 'This wallet holds no pledge on that side of this launch.', 'Nothing was spent.');
  try {
    const result = await engine.launch({ keys, wallet: keys.wallet, snapshot, action: p.action, launch: launchRef(p.launch), side: p.side, amount: units }, (e) => p.on?.(e));
    return { result, units };
  } finally {
    invalidateLaunches();
    void refreshNotes(false).catch(() => undefined);
  }
}

/**
 * The market a graduated launch opened, as its exit reads it: the books from /v1/venue/markets/:id and the status,
 * winner and resolution time the program will see once it settles on use. Null before graduation or when unreadable.
 */
export async function readOpenedMarket(l: VenueLaunch): Promise<OpenedMarket | null> {
  if (l.status !== 'graduated') return null;
  const [d, live] = await Promise.all([readVenueMarket(l.market_id), readVenueLive(l.market_id)]);
  if (!d || !live) return null;
  const big = (v: string | null | undefined) => BigInt(v ?? '0');
  return {
    status: live.state.status,
    winner: live.state.winner,
    resolvedAt: live.state.resolvedAt,
    winnerClaimPriority: d.venue?.winner_claim_priority ?? live.rules.winnerClaimPriority,
    outcomeShares: d.outcome_shares.map(big),
    outcomeCollateral: d.outcome_collateral.map(big),
    marketCredits: big(d.collateral),
    refundsOwed: big(d.refunds_owed),
    totalLp: big(d.total_lp),
    founderLp: big(d.founder_lp),
    creatorFees: big(d.fees.creator),
    creatorPaid: big(d.creator_paid),
  };
}
