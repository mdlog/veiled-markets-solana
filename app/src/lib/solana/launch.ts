// A pledge to a crowd-seeded launch, before and after (LAUNCH-DESIGN §2.3, §2.4, §5), on top of the SDK twin
// (packages/sdk/src/venue/launch.ts). Pure: no I/O, so the pledge panel, Portfolio's launch row and the tests share it.
//   preview   the opening Yes price before → after this pledge (Y·1e4 / A, as the API's open_yes_bps), the shares
//             each part keeps (floor(u·0.95)), its founder LP slice (floor(u·launch_lp_rate / 1e8) on the graduation
//             the totals after the pledge would make), the 5 % launch fee, and what the pledge pays if Yes or No wins
//             with no later pledge or trade: the twin's exitPayout on that graduated market, exactly as the program
//             would pay it. §5's float formulas (approxPayouts) agree to rounding; the tests hold them side by side.
//   auto(t)   the Yes part that makes the launch open at t, in whole micro-USDC: (t·(A + a) − Y) / a, clamped.
//   due       what a launch note is owed now: back 1:1 while the launch funds, expired or was cancelled
//             (TURBO_CLAIM on the Launch); once it opened its market, its exit when that market is final (TURBO_CLAIM
//             on the Market), after the winners-first window on a resolved one.
import type { VenueLaunch } from '../../../../packages/sdk/src/api/types.ts';
import { formatUsdc } from './format';
import { VENUE_STATUS } from './venue-advance';
import { venueLaunch } from './venue-sdk';

const BPS = 10_000n;
/** A USDC balance note's kind (config's KIND.BALANCE). */
const USDC_KIND = 1;
/** The opening price the auto-tune accepts: the graduation needs at least 5 % on each side. */
export const AUTO_MIN_BPS = 500;
export const AUTO_MAX_BPS = 9_500;

/** 1 Yes, 2 No: the note's sub and the index + 1 of `pledged`. */
export type LaunchSide = 1 | 2;

/** The launch's two outcome labels (Yes, No unless its text names them). */
export function launchLabels(l: Pick<VenueLaunch, 'metadata'> | null | undefined): [string, string] {
  const o = l?.metadata?.outcomeLabels;
  return o?.length === 2 ? [o[0]!, o[1]!] : ['Yes', 'No'];
}

/** A pledge of `amount` split `yesBps` / 10,000 on Yes (rounded to the micro-USDC), the rest on No. */
export function splitPledge(amount: bigint, yesBps: number): { yes: bigint; no: bigint } {
  if (amount <= 0n) return { yes: 0n, no: 0n };
  const bps = BigInt(Math.min(10_000, Math.max(0, Math.round(yesBps))));
  const yes = (amount * bps + BPS / 2n) / BPS;
  return { yes, no: amount - yes };
}

const clampBps = (t: number) => Math.min(AUTO_MAX_BPS, Math.max(AUTO_MIN_BPS, Math.round(t)));

/**
 * auto(t) of §5 in micro-USDC: the Yes part of a pledge of `amount` after which the launch opens at `targetBps` Yes
 * (clamped to 5–95 %). It is `t·(A + a) − Y` rounded to the micro-USDC, held within [0, a]: when even all on one side
 * cannot reach t, the whole pledge goes to that side.
 */
export function autoYes(pledgedYes: bigint, pledgedNo: bigint, amount: bigint, targetBps: number): bigint {
  if (amount <= 0n) return 0n;
  const t = BigInt(clampBps(targetBps));
  const num = t * (pledgedYes + pledgedNo + amount) - pledgedYes * BPS;
  if (num <= 0n) return 0n;
  const yes = (num + BPS / 2n) / BPS;
  return yes > amount ? amount : yes;
}

/** §5's auto(t) as written: the Yes share s ∈ [0, 1] (floats; the panel uses autoYes). */
export function autoShare(Y: number, N: number, a: number, t: number): number {
  if (a <= 0) return 0;
  const tc = Math.min(0.95, Math.max(0.05, t));
  return Math.min(1, Math.max(0, (tc * (Y + N + a) - Y) / a));
}

/** §5's payout formulas as written (floats, micro-USDC): the LP share and the payout if Yes or No wins. */
export function approxPayouts(Y: number, N: number, a: number, s: number): { lpShare: number; ifYes: number; ifNo: number } {
  const ys = a * s;
  const ns = a * (1 - s);
  const lpShare = (Y + ys > 0 ? ys / (2 * (Y + ys)) : 0) + (N + ns > 0 ? ns / (2 * (N + ns)) : 0);
  return { lpShare, ifYes: 0.95 * (ys + lpShare * (N + ns)), ifNo: 0.95 * (ns + lpShare * (Y + ys)) };
}

export interface PledgePreview {
  yes: bigint;
  no: bigint;
  /** The opening Yes odds in bps (Y·1e4 / A) before and after this pledge; null with no pledge at all. */
  before: number | null;
  after: number | null;
  /** Gross pledged once this pledge is in, and whether that meets the threshold. */
  total: bigint;
  reaches: boolean;
  /** Shares each part keeps after the 5 % launch fee: floor(u·9,500 / 1e4). */
  sharesYes: bigint;
  sharesNo: bigint;
  /** The launch fee this pledge pays when the launch opens (the pledge less its shares). Nothing if it never opens. */
  fee: bigint;
  /** Founder LP units of the pool and their share of it; null while a side is under 5 % (it cannot open). */
  lp: bigint | null;
  lpShare: number | null;
  /** USDC the pledge's exit pays if Yes / No wins, with no later pledge or trade; null while a side is under 5 %. */
  ifYes: bigint | null;
  ifNo: bigint | null;
  /** The side under 5 % of the total after this pledge (the launch cannot open until it gets more), else null. */
  short: LaunchSide | null;
}

/** The exit of `yes` and `no` launch units on a just-graduated market resolved for `winner` (no later trading). */
function exitAt(m: venueLaunch.GraduatedMarket, winner: LaunchSide, yes: bigint, no: bigint): bigint {
  let s: venueLaunch.LaunchedMarketState = { ...m, status: VENUE_STATUS.RESOLVED, winner, resolvedAt: 0 };
  let total = 0n;
  for (const [side, units] of [[1, yes], [2, no]] as const) {
    if (units <= 0n) continue;
    try {
      const x = venueLaunch.exitPayout(s, side, units, { now: 0, winnerClaimPriority: 0 });
      total += x.total;
      s = x.after;
    } catch (e) {
      // An exit that pays nothing (a losing side whose LP slice rounds to 0) is refused, not paid.
      if (!(e instanceof venueLaunch.LaunchError && e.code === 'BelowMinTrade')) throw e;
    }
  }
  return total;
}

/**
 * The preview of pledging `yes` and `no` (micro-USDC) on a launch that holds `pledgedYes` / `pledgedNo` gross now,
 * with a threshold of `threshold`. Every figure is the program's integer math (the SDK twin), floored as it floors.
 */
export function pledgePreview(pledgedYes: bigint, pledgedNo: bigint, threshold: bigint, yes: bigint, no: bigint): PledgePreview {
  const Y = pledgedYes + yes;
  const N = pledgedNo + no;
  const sharesYes = venueLaunch.pledgeShares(yes);
  const sharesNo = venueLaunch.pledgeShares(no);
  const total = Y + N;
  const out: PledgePreview = {
    yes,
    no,
    before: venueLaunch.openYesBps(pledgedYes, pledgedNo),
    after: venueLaunch.openYesBps(Y, N),
    total,
    reaches: total >= threshold,
    sharesYes,
    sharesNo,
    fee: yes + no - sharesYes - sharesNo,
    lp: null,
    lpShare: null,
    ifYes: null,
    ifNo: null,
    short: null,
  };
  if (total > 0n) {
    if (Y * BPS < total * venueLaunch.LAUNCH_MIN_SIDE_BPS) out.short = 1;
    else if (N * BPS < total * venueLaunch.LAUNCH_MIN_SIDE_BPS) out.short = 2;
  }
  // Valued only as the launch could open: both sides at 5 % or more (below it the program refuses the graduation,
  // and its launch_lp_rate can overflow a u32).
  if (Y > 0n && N > 0n && out.short === null) {
    const g = venueLaunch.graduation(Y, N);
    const [rateYes, rateNo] = g.market.launchLpRate;
    const lp = venueLaunch.pledgeLp(yes, rateYes) + venueLaunch.pledgeLp(no, rateNo);
    out.lp = lp;
    out.lpShare = Number(lp) / Number(g.netTotal);
    out.ifYes = exitAt(g.market, 1, yes, no);
    out.ifNo = exitAt(g.market, 2, yes, no);
  }
  return out;
}

/** Why a pledge of `yes` and `no` cannot go now (in words), or null. */
export function pledgeProblem(l: Pick<VenueLaunch, 'status' | 'funding_deadline'>, yes: bigint, no: bigint, now: number): string | null {
  if (l.status === 'graduated') return 'This launch has opened its market, so it takes no more pledges.';
  if (l.status === 'cancelled') return 'This launch was cancelled, so it takes no more pledges.';
  if (l.status === 'expired' || now >= l.funding_deadline) return 'This launch has reached its funding deadline, so it takes no more pledges.';
  const min = venueLaunch.LAUNCH_MIN_PLEDGE;
  const small = (x: bigint) => x > 0n && x < min;
  if (small(yes) || small(no)) {
    return yes > 0n && no > 0n
      ? `Each side of a split is at least ${formatUsdc(min)}. Move the split, or pledge on one side.`
      : `A pledge is at least ${formatUsdc(min)}.`;
  }
  return null;
}

// ------------------------------------------------------------------ what a pledge is owed

/** The market a launch opened, as an exit reads it: its books (the API's detail) after the program's settle on use. */
export interface OpenedMarket {
  /** VENUE_STATUS after `advance` (the status the next instruction will see). */
  status: number;
  /** 1-based once resolved, else 0. */
  winner: number;
  resolvedAt: number;
  winnerClaimPriority: number;
  outcomeShares: readonly bigint[];
  outcomeCollateral: readonly bigint[];
  /** `market_credits` (the API's `collateral`). */
  marketCredits: bigint;
  refundsOwed: bigint;
  totalLp: bigint;
  founderLp: bigint;
  creatorFees: bigint;
  creatorPaid: bigint;
}

export type PledgeDue =
  /** The launch is not known here (not listed, or the read failed). */
  | { state: 'unknown' }
  /** Back 1:1 (before the relayer fee): while it funds, after its deadline below the threshold, or once cancelled. */
  | { state: 'withdraw'; amount: bigint; why: 'funding' | 'expired' | 'cancelled' }
  /** Its market is open, or not final yet: the pledge holds shares and LP until then. */
  | { state: 'open' }
  /** Resolved: winners claim first, and the exit opens at `opensAt`. */
  | { state: 'waiting'; opensAt: number }
  /** Final: the exit pays `amount` (before the relayer fee), its shares part and its LP part. */
  | { state: 'exit'; amount: bigint; sharesPaid: bigint; lpPaid: bigint; cancelled: boolean }
  /** Final, but the exit would pay nothing (the program refuses it). */
  | { state: 'nothing' };

/**
 * What `units` of a `side` launch note are owed at `now`. `m` is the market the launch opened (null while it is not
 * read, or before graduation). Its launch_lp_rate is the graduation's, which the launch's frozen totals give exactly.
 */
export function pledgeDue(l: VenueLaunch | null, m: OpenedMarket | null, side: LaunchSide, units: bigint, now: number): PledgeDue {
  if (!l) return { state: 'unknown' };
  if (l.status === 'funding' && now < l.funding_deadline) return { state: 'withdraw', amount: units, why: 'funding' };
  if (l.status === 'funding' || l.status === 'expired') return { state: 'withdraw', amount: units, why: 'expired' };
  if (l.status === 'cancelled') return { state: 'withdraw', amount: units, why: 'cancelled' };
  if (!m) return { state: 'open' };
  const resolved = m.status === VENUE_STATUS.RESOLVED;
  if (!resolved && m.status !== VENUE_STATUS.CANCELLED) return { state: 'open' };
  if (resolved && now < m.resolvedAt + m.winnerClaimPriority) return { state: 'waiting', opensAt: m.resolvedAt + m.winnerClaimPriority };
  const rate = venueLaunch.graduation(BigInt(l.pledged_yes), BigInt(l.pledged_no)).market.launchLpRate;
  try {
    const x = venueLaunch.exitPayout({ ...m, launchLpRate: rate }, side, units, { now, winnerClaimPriority: m.winnerClaimPriority });
    return { state: 'exit', amount: x.total, sharesPaid: x.sharesPaid, lpPaid: x.lpPaid, cancelled: !resolved };
  } catch (e) {
    if (e instanceof venueLaunch.LaunchError && e.code === 'BelowMinTrade') return { state: 'nothing' };
    throw e;
  }
}

/**
 * A pledge row's one action: a withdrawal (quiet while the launch still funds, since it gives the pledge up; a refund
 * once it closed or was cancelled) or the exit, with what it pays. Null while the pledge has nothing to do.
 */
export function pledgeAction(due: PledgeDue): { action: 'withdraw' | 'exit'; label: string; amount: bigint; refund: boolean; quiet: boolean } | null {
  if (due.state === 'withdraw') return { action: 'withdraw', label: 'Withdraw', amount: due.amount, refund: due.why !== 'funding', quiet: due.why === 'funding' };
  if (due.state === 'exit') return { action: 'exit', label: `Exit for ${formatUsdc(due.amount)}`, amount: due.amount, refund: false, quiet: false };
  return null;
}

/** What a pledge row says it is owed, in words. */
export function pledgeDueText(due: PledgeDue, l: VenueLaunch | null): string {
  switch (due.state) {
    case 'unknown':
      return 'Launch pledge.';
    case 'withdraw':
      if (due.why === 'cancelled') return 'The launch was cancelled: withdraw the pledge in full.';
      if (due.why === 'expired') return 'Funding closed below its threshold: withdraw the pledge in full.';
      return l
        ? `Funding: ${Math.floor(l.progress_bps / 100)}% of its ${formatUsdc(BigInt(l.threshold))} threshold pledged. You can withdraw it in full until its market opens.`
        : 'Funding: you can withdraw it in full until its market opens.';
    case 'open':
      return 'Its market is open: the pledge holds shares and liquidity, and exits once the market is resolved or cancelled.';
    case 'waiting':
      return `Resolved: winners claim first, and the exit opens at ${new Date(due.opensAt * 1000).toISOString().slice(11, 16)} UTC.`;
    case 'exit':
      return due.cancelled
        ? `The market was cancelled: exit for ${formatUsdc(due.amount)}, the shares' refund and the liquidity slice.`
        : `Final: exit for ${formatUsdc(due.amount)}, ${formatUsdc(due.sharesPaid)} for the shares and ${formatUsdc(due.lpPaid)} from the liquidity.`;
    case 'nothing':
      return 'Final: this pledge pays nothing (its side lost and its liquidity slice rounds to zero).';
  }
}

// ------------------------------------------------------------------ where a launch stands, in words

export interface LaunchStanding {
  state: 'funding' | 'ready' | 'graduated' | 'closed' | 'cancelled';
  title: string;
  detail: string;
}

/** Where a launch stands at `now`, and why it cannot open its market yet (the API's `graduate_reason`, §2.3). */
export function launchStanding(l: VenueLaunch, now: number): LaunchStanding {
  const labels = launchLabels(l);
  if (l.status === 'graduated') {
    return {
      state: 'graduated',
      title: 'Its market is open',
      detail: 'The pledges became its opening liquidity. Each pledge now holds shares and a slice of the pool, and exits from Portfolio once the market is resolved or cancelled.',
    };
  }
  if (l.status === 'cancelled') {
    return { state: 'cancelled', title: 'Cancelled', detail: 'This launch was cancelled before it opened. Every pledge can be withdrawn in full.' };
  }
  if (l.status === 'expired' || now >= l.funding_deadline) {
    return { state: 'closed', title: 'Funding closed', detail: 'It did not open its market by its funding deadline. Every pledge can be withdrawn in full.' };
  }
  if (l.can_graduate) {
    return {
      state: 'ready',
      title: 'Ready to open',
      detail: 'It has met its threshold with at least 5% on each side. The keeper opens its market at these odds within seconds; anyone can also send the graduation. Until then pledges still come in and can be withdrawn.',
    };
  }
  const needed = l.graduate_needed === null ? null : formatUsdc(BigInt(l.graduate_needed));
  const side = labels[(l.graduate_side ?? 1) - 1];
  let detail: string;
  switch (l.graduate_reason) {
    case 'below_threshold':
      detail = needed ? `It needs ${needed} more, on either side, before it can open its market.` : 'It is below its threshold, so it cannot open its market yet.';
      break;
    case 'side_below_min':
      detail = needed
        ? `${side} needs ${needed} more: each side must hold at least 5% of the pledges before it can open.`
        : 'Each side must hold at least 5% of the pledges before it can open.';
      break;
    case 'paused':
      detail = 'The venue has paused new markets, so it cannot open until the pause lifts. Pledges can still be withdrawn.';
      break;
    case 'market_exists':
      detail = 'A market with this text already exists, so this launch cannot open another. Pledges can be withdrawn in full.';
      break;
    default:
      detail = 'It cannot open its market yet.';
  }
  return { state: 'funding', title: 'Funding', detail };
}

/**
 * Whether a pledge part would read as a deposit this wallet made (public: wallet and amount). A USDC note from a
 * deposit, still unspent, of the same size as a part, or as a part with its relayer fee, links the two (§1).
 */
export function sameSizeDeposit(notes: readonly { kind: number; action: number; status: string; amount: bigint }[], parts: readonly bigint[], fee: bigint): boolean {
  const sizes = new Set(parts.filter((p) => p > 0n).flatMap((p) => [p, p + fee]));
  if (parts.filter((p) => p > 0n).length > 1) {
    const all = parts.reduce((s, p) => s + p, 0n);
    sizes.add(all).add(all + fee * 2n);
  }
  return notes.some((n) => n.kind === USDC_KIND && n.action === 0 && n.status !== 'spent' && n.amount > 0n && sizes.has(n.amount));
}
