// Private crowd-seeded launches (docs/solana/LAUNCH-DESIGN.md §2): the bigint twin of veiled_venue `launch/math.rs`,
// integer for integer, plus the `Launch` account decoder and the graduation gate. Pure, no I/O.
//   graduation  fee_s = floor(S·500/1e4) per side; Y' = Y − fee_Y, N' = N − fee_N, A' = Y' + N'
//               reserves = snap_reserves = [N', Y'], outcome_shares = [Y', N'], outcome_collateral = [Y'²/A', N'²/A']
//               trader_collateral = refunds_owed = Σ outcome_collateral, market_credits = total_lp = founder_lp = A'
//               protocol_fees = fee_Y + fee_N, launch_lp_rate[s] = lp_half[s]·1e8 / S, lp_half = [A'/2, A' − A'/2]
//   exit        shares(u) = floor(u·9,500/1e4); lp(u, s) = floor(u·launch_lp_rate[s] / 1e8), founder LP class
// Every division floors, as the program's u128 arithmetic does.
import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';
import { equalBytes } from '../bytes.js';
import { Reader } from '../program/borsh.js';
import { fee as fpmmFee, lpWithdrawSplit, refundProRata, type Reserves } from './math.js';

export const LAUNCH_SEED = 'launch';
/** `Launch.status`. Expiry is never written: a FUNDING launch past its funding deadline is expired. */
export const LAUNCH_FUNDING = 1;
export const LAUNCH_GRADUATED = 2;
export const LAUNCH_CANCELLED = 3;
/** Pledge sides: the note's sub and the index + 1 of `Launch.pledged`. */
export const LAUNCH_YES = 1;
export const LAUNCH_NO = 2;
/** The launch fee, taken from each side at graduation only. */
export const LAUNCH_FEE_BPS = 500n;
/** Each side must hold at least this share of the gross total to graduate. */
export const LAUNCH_MIN_SIDE_BPS = 500n;
/** The smallest pledge (micro-USDC). */
export const LAUNCH_MIN_PLEDGE = 1_000_000n;
/** The smallest threshold `propose_launch` accepts (micro-USDC). */
export const LAUNCH_MIN_THRESHOLD = 100_000_000n;
/** `funding_deadline − now` at propose, seconds. */
export const LAUNCH_MIN_FUNDING = 3_600;
export const LAUNCH_MAX_FUNDING = 14 * 86_400;
/** `launch_lp_rate` is LP units per pledged micro-USDC, × this. */
export const LP_RATE_ONE = 100_000_000n;
/** `8 + Launch::INIT_SPACE`. */
export const LAUNCH_ACCOUNT_BYTES = 190;
/** `VenueConfig.paused` bit that stops propose, pledge and graduate (`PAUSE_CREATE`). Withdraw and exit never pause. */
export const PAUSE_CREATE = 2;

const BPS = 10_000n;

/** The smallest threshold `propose_launch` accepts: 100 USDC, and enough that its 5 % covers the creation fee. */
export function minThreshold(creationFee: bigint): bigint {
  const covering = (creationFee * BPS) / LAUNCH_FEE_BPS;
  return covering > LAUNCH_MIN_THRESHOLD ? covering : LAUNCH_MIN_THRESHOLD;
}
const U32_MAX = 0xffff_ffffn;
const U64_MAX = (1n << 64n) - 1n;
/** Market status codes the twin writes or reads (constants.rs STATUS_*). */
const STATUS_ACTIVE = 1;
const STATUS_RESOLVED = 3;
const STATUS_CANCELLED = 4;

/** The program's VenueError names where the twin refuses as it does; BadAccount is the decoder's own. */
export type LaunchErrorCode =
  | 'BadAccount' | 'BadOutcome' | 'LaunchSideTooSmall' | 'Overflow' | 'MarketMismatch' | 'NotFinal' | 'LaunchExitTooEarly'
  | 'InsufficientCollateral' | 'NothingToWithdraw' | 'BelowMinTrade';

export class LaunchError extends Error {
  readonly code: LaunchErrorCode;
  constructor(code: LaunchErrorCode, message: string = code) {
    super(message);
    this.name = 'LaunchError';
    this.code = code;
  }
}
const fail = (code: LaunchErrorCode, message?: string): never => {
  throw new LaunchError(code, message);
};
const sideIndex = (side: number): 0 | 1 => (side === LAUNCH_YES ? 0 : side === LAUNCH_NO ? 1 : fail('BadOutcome', 'side must be 1 (Yes) or 2 (No)'));

// ------------------------------------------------------------------ account

/** The `Launch` account (fields in the program's order; times are Unix seconds). */
export interface LaunchAccount {
  /** At byte offset 8, where `Market.id` sits: the id the graduated Market gets. */
  marketId: bigint;
  bump: number;
  /** LAUNCH_FUNDING, LAUNCH_GRADUATED or LAUNCH_CANCELLED. */
  status: number;
  metadataHash: Uint8Array;
  closeTs: bigint;
  resolutionDeadline: bigint;
  /** Pledges and graduation stop here. */
  fundingDeadline: bigint;
  /** Gross micro-USDC needed to graduate. */
  threshold: bigint;
  /** Gross pledged per side now: [Yes, No]. Frozen at graduation. */
  pledged: [bigint, bigint];
  pledgeCount: number;
  /** The payer of `propose_launch` (the API's relayer when proposed through it). */
  proposer: PublicKey;
  createdAt: bigint;
  /** 0 until graduated. */
  graduatedAt: bigint;
  /** Booked at graduation; 0 before. */
  launchFee: bigint;
}

/** Anchor's account discriminator, sha256("account:Launch")[0..8]. */
export const launchAccountDiscriminator = (): Uint8Array => sha256(new TextEncoder().encode('account:Launch')).slice(0, 8);

/** True for bytes that carry the Launch discriminator and the account's exact size. */
export function isLaunchAccount(data: Uint8Array): boolean {
  return data.length === LAUNCH_ACCOUNT_BYTES && equalBytes(data.subarray(0, 8), launchAccountDiscriminator());
}

/** Decodes a Launch account's data (190 bytes, discriminator checked; throws LaunchError('BadAccount') otherwise). */
export function decodeLaunch(data: Uint8Array): LaunchAccount {
  if (!isLaunchAccount(data)) fail('BadAccount', `not a Launch account (${LAUNCH_ACCOUNT_BYTES} bytes with its discriminator)`);
  const r = new Reader(data, 8);
  return {
    marketId: r.u64(),
    bump: r.u8(),
    status: r.u8(),
    metadataHash: r.fixed(32),
    closeTs: r.i64(),
    resolutionDeadline: r.i64(),
    fundingDeadline: r.i64(),
    threshold: r.u64(),
    pledged: [r.u64(), r.u64()],
    pledgeCount: r.u32(),
    proposer: new PublicKey(r.fixed(32)),
    createdAt: r.i64(),
    graduatedAt: r.i64(),
    launchFee: r.u64(),
  };
}

/** `Market.launch_lp_rate`: the last 8 bytes of a 472-byte Market account, two little-endian u32. `[0, 0]` = not launched. */
export function marketLaunchLpRate(data: Uint8Array): [bigint, bigint] {
  if (data.length < 8) fail('BadAccount', 'not a Market account');
  const v = new DataView(data.buffer, data.byteOffset + data.length - 8, 8);
  return [BigInt(v.getUint32(0, true)), BigInt(v.getUint32(4, true))];
}

// ------------------------------------------------------------------ pledges and opening odds

/** Gross pledged on both sides. */
export const launchTotal = (l: Pick<LaunchAccount, 'pledged'>): bigint => l.pledged[0] + l.pledged[1];

/** The implied opening Yes odds in basis points, `floor(Y·1e4 / (Y + N))`; null before any pledge. */
export function openYesBps(yes: bigint, no: bigint): number | null {
  const a = yes + no;
  return a === 0n ? null : Number((yes * BPS) / a);
}

/** How far a launch is to its threshold, in bps, capped at 10,000. */
export function progressBps(pledged: bigint, threshold: bigint): number {
  if (threshold <= 0n) return 10_000;
  const p = (pledged * BPS) / threshold;
  return Number(p > BPS ? BPS : p);
}

/** The shares one pledged unit holds after the launch fee, the same on both sides: `floor(u·9,500/1e4)`. */
export function pledgeShares(units: bigint): bigint {
  return (units * (BPS - LAUNCH_FEE_BPS)) / BPS;
}

/** The founder LP units `units` of a side's pledge hold: `floor(u·rate / 1e8)`. */
export function pledgeLp(units: bigint, rate: bigint): bigint {
  return (units * rate) / LP_RATE_ONE;
}

// ------------------------------------------------------------------ graduation

/** The Market fields `market_ops::create` + `seed_launch` set from the pledges (n = 2), and the launch's own numbers. */
export interface Graduation {
  /** A = Y + N. */
  gross: bigint;
  /** fee_Y + fee_N: the Market's `protocol_fees`, the Launch's `launch_fee`. */
  launchFee: bigint;
  fees: [bigint, bigint];
  /** [Y', N']. */
  net: [bigint, bigint];
  /** A' = Y' + N'. */
  netTotal: bigint;
  /** Each side's half of the pool's LP: [A'/2, A' − A'/2]. */
  lpHalf: [bigint, bigint];
  market: GraduatedMarket;
}

/** Every Market field the graduation writes (the rest are create's zeros); names as the API's VenueMarket. */
export interface GraduatedMarket {
  n: 2;
  status: number;
  winner: 0;
  reserves: Reserves;
  snapReserves: Reserves;
  totalLp: bigint;
  founderLp: bigint;
  creatorPaid: bigint;
  outcomeShares: Reserves;
  outcomeCollateral: Reserves;
  traderCollateral: bigint;
  refundsOwed: bigint;
  marketCredits: bigint;
  protocolFees: bigint;
  creatorFees: bigint;
  lpFees: bigint;
  trades: bigint;
  launchLpRate: [bigint, bigint];
}

const u64 = (v: bigint): bigint => (v < 0n || v > U64_MAX ? fail('Overflow') : v);

/**
 * `graduate_launch`'s Market from the frozen pledges `yes` (Y) and `no` (N), gross micro-USDC. Both sides must be
 * non-empty (the graduation gate asks for 5 % each; this only refuses what the math cannot divide by).
 */
export function graduation(yes: bigint, no: bigint): Graduation {
  if (yes <= 0n || no <= 0n) fail('LaunchSideTooSmall', 'both sides need a pledge');
  u64(yes);
  u64(no);
  const feeY = fpmmFee(yes, LAUNCH_FEE_BPS);
  const feeN = fpmmFee(no, LAUNCH_FEE_BPS);
  const y = yes - feeY;
  const n = no - feeN;
  const a = u64(y + n);
  const launchFee = feeY + feeN;
  const collateral: Reserves = [(y * y) / a, (n * n) / a, 0n, 0n];
  const owed = collateral[0] + collateral[1];
  const lpHalf: [bigint, bigint] = [a / 2n, a - a / 2n];
  const rate = (half: bigint, gross: bigint): bigint => {
    const r = (half * LP_RATE_ONE) / gross;
    return r > U32_MAX ? fail('Overflow', 'launch_lp_rate does not fit a u32') : r;
  };
  const reserves: Reserves = [n, y, 0n, 0n];
  return {
    gross: yes + no,
    launchFee,
    fees: [feeY, feeN],
    net: [y, n],
    netTotal: a,
    lpHalf,
    market: {
      n: 2,
      status: STATUS_ACTIVE,
      winner: 0,
      reserves,
      snapReserves: [...reserves],
      totalLp: a,
      founderLp: a,
      creatorPaid: 0n,
      outcomeShares: [y, n, 0n, 0n],
      outcomeCollateral: collateral,
      traderCollateral: owed,
      refundsOwed: owed,
      marketCredits: a,
      protocolFees: launchFee,
      creatorFees: 0n,
      lpFees: 0n,
      trades: 0n,
      launchLpRate: [rate(lpHalf[0], yes), rate(lpHalf[1], no)],
    },
  };
}

/** Why `graduate_launch` would refuse now, in the program's order. */
export type GraduateBlock = 'not_funding' | 'funding_closed' | 'paused' | 'below_threshold' | 'side_below_min';
export type GraduateCheck =
  | { ok: true }
  | {
      ok: false;
      reason: GraduateBlock;
      /** below_threshold: micro-USDC still to pledge (either side); side_below_min: to pledge on `side`. */
      needed?: bigint;
      side?: 1 | 2;
    };

/**
 * The graduation gate (`graduate_launch`): FUNDING, `now < funding_deadline`, creation not paused, `Σ pledged ≥
 * threshold`, and each side at least 5 % of the total (`pledged[s]·1e4 ≥ Σ·500`).
 */
export function canGraduate(
  launch: Pick<LaunchAccount, 'status' | 'fundingDeadline' | 'threshold' | 'pledged'>,
  cfg: { paused: number },
  now: bigint | number,
): GraduateCheck {
  const t = BigInt(now);
  if (launch.status !== LAUNCH_FUNDING) return { ok: false, reason: 'not_funding' };
  if (t >= launch.fundingDeadline) return { ok: false, reason: 'funding_closed' };
  if (cfg.paused & PAUSE_CREATE) return { ok: false, reason: 'paused' };
  const total = launchTotal(launch);
  if (total < launch.threshold) return { ok: false, reason: 'below_threshold', needed: launch.threshold - total };
  for (const side of [LAUNCH_YES, LAUNCH_NO] as const) {
    const s = launch.pledged[side - 1]!;
    if (s * BPS < total * LAUNCH_MIN_SIDE_BPS) {
      // The least x with (s + x)·1e4 ≥ (total + x)·500.
      const gap = total * LAUNCH_MIN_SIDE_BPS - s * BPS;
      const step = BPS - LAUNCH_MIN_SIDE_BPS;
      return { ok: false, reason: 'side_below_min', side, needed: (gap + step - 1n) / step };
    }
  }
  return { ok: true };
}

// ------------------------------------------------------------------ propose (`propose_launch`, §2.2)

/** MKT_CREATE's bounds on a market's times (program `constants.rs`), which `propose_launch` applies to the launch's. */
export const CREATE_CLOSE_MIN_DELAY = 3_600;
export const CREATE_CLOSE_MAX_DELAY = 366 * 86_400;
export const CREATE_RESOLUTION_MAX_DELAY = 90 * 86_400;
/**
 * `propose_launch` lands a little after it is checked or built, and the funding window must still be at least an hour
 * when it does: the devnet script builds its times with this margin, and the API refuses a funding deadline closer
 * than `LAUNCH_MIN_FUNDING + LAUNCH_LAND_MARGIN_SEC` from its clock.
 */
export const LAUNCH_LAND_MARGIN_SEC = 120;

/** A proposal's terms (`LaunchParams` without the hash): Unix seconds, and the threshold in micro-USDC. */
export interface LaunchTerms {
  fundingDeadline: number;
  closeTs: number;
  resolutionDeadline: number;
  threshold: bigint;
}

/**
 * Why `propose_launch` would refuse terms (its checks after the hash and the PDAs, in its order), with the bound
 * crossed: `min` / `max` are Unix seconds for the times, micro-USDC for the threshold.
 */
export type LaunchTermsProblem =
  | { code: 'bad_launch_times'; reason: 'funding_too_short' | 'funding_too_long'; min: number; max: number }
  | { code: 'bad_create_times'; reason: 'close_too_soon' | 'close_too_far' | 'resolution_too_soon' | 'resolution_too_far'; min: number; max: number }
  | { code: 'bad_launch_threshold'; reason: 'threshold_too_low'; min: bigint };

/**
 * The program's checks on a proposal's terms (launch/instructions.rs `handle_propose_launch`), as they stand when it
 * lands `marginSec` after `now` at the latest: `funding_deadline − now ∈ [1 h, 14 d]`; `close_ts ≥ funding_deadline +
 * CREATE_CLOSE_MIN_DELAY` and `close_ts − now ≤ CREATE_CLOSE_MAX_DELAY`; `resolution_deadline − close_ts ∈ [2 ×
 * vote_window + dispute_window, CREATE_RESOLUTION_MAX_DELAY]`; `threshold ≥ minThreshold(creation_fee)`. Only the
 * funding window's floor moves against the proposer as the clock runs, so only it takes the margin. Null = accepted.
 */
export function checkLaunchTerms(
  t: LaunchTerms,
  o: { now: number; marginSec?: number; creationFee: bigint; voteWindow: number; disputeWindow: number },
): LaunchTermsProblem | null {
  const margin = o.marginSec ?? LAUNCH_LAND_MARGIN_SEC;
  const fundingMin = o.now + LAUNCH_MIN_FUNDING + margin;
  const fundingMax = o.now + LAUNCH_MAX_FUNDING;
  if (t.fundingDeadline < fundingMin) return { code: 'bad_launch_times', reason: 'funding_too_short', min: fundingMin, max: fundingMax };
  if (t.fundingDeadline > fundingMax) return { code: 'bad_launch_times', reason: 'funding_too_long', min: fundingMin, max: fundingMax };
  const closeMin = t.fundingDeadline + CREATE_CLOSE_MIN_DELAY;
  const closeMax = o.now + CREATE_CLOSE_MAX_DELAY;
  if (t.closeTs < closeMin) return { code: 'bad_create_times', reason: 'close_too_soon', min: closeMin, max: closeMax };
  if (t.closeTs > closeMax) return { code: 'bad_create_times', reason: 'close_too_far', min: closeMin, max: closeMax };
  const resolutionMin = t.closeTs + 2 * o.voteWindow + o.disputeWindow;
  const resolutionMax = t.closeTs + CREATE_RESOLUTION_MAX_DELAY;
  if (t.resolutionDeadline < resolutionMin) return { code: 'bad_create_times', reason: 'resolution_too_soon', min: resolutionMin, max: resolutionMax };
  if (t.resolutionDeadline > resolutionMax) return { code: 'bad_create_times', reason: 'resolution_too_far', min: resolutionMin, max: resolutionMax };
  const min = minThreshold(o.creationFee);
  if (t.threshold < min) return { code: 'bad_launch_threshold', reason: 'threshold_too_low', min };
  return null;
}

/**
 * The funding deadline a client sends for a window of `windowSec` from `now`: kept at least `1 h + 2 × marginSec`
 * ahead (the API's land margin, plus as much again for the request and a client clock a little behind) and at most
 * `14 d − marginSec` (a client clock a little ahead), so a 1-hour or a 14-day window is not refused at the edge.
 */
export function launchFundingDeadline(now: number, windowSec: number, marginSec = LAUNCH_LAND_MARGIN_SEC): number {
  const lo = LAUNCH_MIN_FUNDING + 2 * marginSec;
  const hi = LAUNCH_MAX_FUNDING - marginSec;
  return now + Math.min(Math.max(Math.round(windowSec), lo), hi);
}

/** The launch's state as the API names it: a FUNDING launch past its deadline is expired. */
export type LaunchState = 'funding' | 'graduated' | 'expired' | 'cancelled';
export function launchState(launch: Pick<LaunchAccount, 'status' | 'fundingDeadline'>, now: bigint | number): LaunchState {
  if (launch.status === LAUNCH_GRADUATED) return 'graduated';
  if (launch.status === LAUNCH_CANCELLED) return 'cancelled';
  return BigInt(now) >= launch.fundingDeadline ? 'expired' : 'funding';
}

// ------------------------------------------------------------------ exit (LAUNCH_EXIT, §2.4)

/** The Market fields an exit reads, after the program's settle on use (status and winner moved with the clock). */
export interface LaunchedMarketState {
  status: number;
  /** 1-based once resolved, else 0. */
  winner: number;
  /** When the winner was set: the winner-claim priority window runs from it. */
  resolvedAt: number | bigint;
  outcomeShares: readonly bigint[];
  outcomeCollateral: readonly bigint[];
  marketCredits: bigint;
  refundsOwed: bigint;
  totalLp: bigint;
  founderLp: bigint;
  creatorFees: bigint;
  creatorPaid: bigint;
  launchLpRate: readonly [bigint, bigint];
}

export interface ExitPayout {
  /** shares(u), and what they pay: 1:1 for the winner, the refund ledger's pro rata on a cancel, else 0. */
  shares: bigint;
  sharesPaid: bigint;
  /** lp(u, s), and what `lp_withdraw` pays for them (0 when its split pays nothing: the program then skips it). */
  lp: bigint;
  lpPaid: bigint;
  /** USDC the exit pays (before the relayer fee). */
  total: bigint;
  /** The market's books after the exit, for the next one. */
  after: LaunchedMarketState;
}

/**
 * What LAUNCH_EXIT of `units` of a `side` launch note pays now (`launch/execute.rs` exit, in its order). `m` must
 * already be settled to now (`advanceMarket`). On a resolved market the whole exit waits for the winners-first window;
 * then the shares part (`redeem` for the winner, `refund` on a cancel; skipped when it pays 0), then the founder LP
 * slice out of what that leaves (`lp_withdraw`, skipped when its split pays 0); an exit paying nothing is refused.
 * Throws LaunchError with the program's refusal.
 */
export function exitPayout(m: LaunchedMarketState, side: number, units: bigint, o: { now: number | bigint; winnerClaimPriority: number | bigint }): ExitPayout {
  const k = sideIndex(side);
  if (m.launchLpRate[0] === 0n && m.launchLpRate[1] === 0n) fail('MarketMismatch', 'this market did not come from a launch');
  if (units <= 0n) fail('BelowMinTrade');
  const resolved = m.status === STATUS_RESOLVED;
  if (!resolved && m.status !== STATUS_CANCELLED) fail('NotFinal', 'the market is not resolved or cancelled yet');
  if (resolved && BigInt(o.now) < BigInt(m.resolvedAt) + BigInt(o.winnerClaimPriority)) {
    fail('LaunchExitTooEarly', 'an exit waits for the winner-claim priority window');
  }
  const shares = pledgeShares(units);
  const lp = pledgeLp(units, m.launchLpRate[k]);
  const after: LaunchedMarketState = { ...m, outcomeShares: [...m.outcomeShares], outcomeCollateral: [...m.outcomeCollateral] };
  const os = after.outcomeShares as bigint[];
  const oc = after.outcomeCollateral as bigint[];
  let sharesPaid = 0n;
  if (shares > 0n && resolved) {
    // market_ops::redeem, the winner only
    if (side === m.winner) {
      if (os[k]! < shares || after.marketCredits < shares) fail('InsufficientCollateral');
      os[k] = os[k]! - shares;
      after.marketCredits -= shares;
      sharesPaid = shares;
    }
  } else if (shares > 0n) {
    // market_ops::refund, skipped when the pro-rata refund is 0
    const refund = refundProRata(shares, oc[k]!, os[k]!);
    if (refund > 0n) {
      if (os[k]! < shares || after.marketCredits < refund) fail('InsufficientCollateral');
      oc[k] = oc[k]! - refund;
      os[k] = os[k]! - shares;
      after.marketCredits -= refund;
      after.refundsOwed = after.refundsOwed > refund ? after.refundsOwed - refund : 0n;
      sharesPaid = refund;
    }
  }
  // market_ops::lp_withdraw of the founder class, on what the shares part left
  let lpPaid = 0n;
  if (lp > 0n) {
    // lp_pool_resolved / lp_pool_cancelled, saturating
    const reserved = resolved ? os[m.winner - 1]! : after.refundsOwed;
    const pool = after.marketCredits > reserved ? after.marketCredits - reserved : 0n;
    const split = lpWithdrawSplit(after, 1, lp, pool);
    const out = split.regular + split.extra;
    if (out > 0n) {
      if (after.totalLp <= 0n || lp > after.founderLp) fail('NothingToWithdraw');
      if (after.marketCredits < out) fail('InsufficientCollateral');
      after.marketCredits -= out;
      after.totalLp -= lp;
      after.founderLp -= lp;
      after.creatorPaid += split.extra;
      lpPaid = out;
    }
  }
  const total = sharesPaid + lpPaid;
  if (total <= 0n) fail('BelowMinTrade', 'the exit pays nothing');
  return { shares, sharesPaid, lp, lpPaid, total, after };
}
