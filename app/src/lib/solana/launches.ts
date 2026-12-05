// Crowd-seeded launches (LAUNCH-DESIGN §5 and §7, the minimal cut: read only). The Dashboard's Launching section
// shows the launches still collecting pledges, from /v1/venue/launches?status=funding; Portfolio names a pledge's
// launch from /v1/venue/launches/:id. Nothing here writes: pledging is script-driven in this version
// (scripts/devnet). In demo mode (?source=mock) there are no launches.
//
// The app's typecheck reads @veiled/sdk through declarations that predate the launch routes (scripts/sdk-types.mjs),
// so the client and its wire types come from the SDK sources, as lib/solana/venue-sdk.ts does for the venue modules.
// Vite resolves both to the same module.
import { VeiledApi } from '../../../../packages/sdk/src/api/client.ts';
import type { VenueLaunch } from '../../../../packages/sdk/src/api/types.ts';
import { toDataError } from './api';
import { API_URL } from './config';
import { DataError } from './errors';
import { countdown, formatUsdc } from './format';
import { isMockData } from './mode';
import { cachedView } from './rpc';
import { venueLaunch } from './venue-sdk';

export type { VenueLaunch };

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

/**
 * What a pledge is, read only, by its launch's state: while funding, past its deadline or cancelled it comes back 1:1
 * (LAUNCH_WITHDRAW, `withdrawable`); once the launch opened its market it pays out through LAUNCH_EXIT when that
 * market is final. Withdrawals and exits are script-driven in this version. `l` null: the launch is not known here.
 */
export function pledgeState(l: VenueLaunch | null): { text: string; withdrawable: boolean } {
  const scripted = 'Withdrawals and exits are script-driven in this version.';
  if (!l) return { text: `Launch pledge. ${scripted}`, withdrawable: false };
  switch (l.status) {
    case 'funding':
      return {
        text: `Funding: ${Math.floor(l.progress_bps / 100)}% of its ${formatUsdc(BigInt(l.threshold))} threshold pledged. Withdrawable in full until its market opens. ${scripted}`,
        withdrawable: true,
      };
    case 'expired':
      return { text: `Funding closed below its threshold: the pledge is withdrawable in full. ${scripted}`, withdrawable: true };
    case 'cancelled':
      return { text: `The launch was cancelled: the pledge is withdrawable in full. ${scripted}`, withdrawable: true };
    default:
      return { text: `Its market is open: the pledge pays its shares and liquidity once the market is final. ${scripted}`, withdrawable: false };
  }
}
