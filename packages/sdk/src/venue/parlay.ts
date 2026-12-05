// Parlay quote/payout math, ported from NEAR `parlay.rs` (placement/quote paths) with the older SDK
// helpers in `sdk/src/parlay.ts` / `contract-math.ts` where they agree. Pure bigint, no I/O.
// Odds are basis points of stake: 25_000 = 2.5x (ODDS_PRECISION = 10_000).

import type { Reserves } from './math.js';

export const PARLAY_MIN_LEGS = 2;
export const PARLAY_MAX_LEGS = 4;
export const ODDS_PRECISION = 10_000n;
export const FEE_DENOMINATOR = 10_000n;
/** 100x per leg. */
export const MAX_LEG_ODDS = 1_000_000n;
/** The pool must hold 110% of open obligations after accepting a parlay. */
export const SAFETY_BPS = 11_000n;
/** Default per-ticket cap: 1% of the thinnest leg's pool depth (the K-1 fix). */
export const DEFAULT_LEG_PAYOUT_BPS = 100n;
const WEIGHT_SCALE = 1_000_000_000_000_000_000_000_000_000_000n; // 1e30, NEAR parlay.rs WEIGHT_SCALE

export const PARLAY_ACTIVE = 1;
export const PARLAY_WON = 2;
export const PARLAY_LOST = 3;
export const PARLAY_CANCELLED = 4;
export const LEG_PENDING = 0;
export const LEG_WON = 1;
export const LEG_LOST = 2;
export const LEG_CANCELLED = 3;

export type ParlayErrorCode =
  | 'LegCount' | 'DuplicateLeg' | 'LegOdds' | 'CombinedOdds' | 'MaxPayout' | 'PoolCapacity' | 'LegLiquidity' | 'MinStake' | 'BadOutcome' | 'Slippage'
  | 'Overflow' | 'LegOddsTooLow' | 'LegExposure';
export class ParlayError extends Error {
  readonly code: ParlayErrorCode;
  constructor(code: ParlayErrorCode) {
    super(code);
    this.name = 'ParlayError';
    this.code = code;
  }
}
const fail = (code: ParlayErrorCode): never => { throw new ParlayError(code); };
/** The ticket's payout is a u64 on chain (math.rs `payout_of`). */
const U64_MAX = (1n << 64n) - 1n;

/**
 * NEAR ParlayGlobals::default(): min stake, max single payout, 2% fee on wins, 1000x combined cap; and the house's
 * risk settings (`set_parlay_risk`), 0 on a pool that never set them: no margin (fair odds), no aggregate cap.
 */
export interface ParlayConfig {
  minStake: bigint;
  maxPayout: bigint;
  feeBps: bigint;
  maxCombinedOddsBps: bigint;
  legPayoutBps: bigint;
  /** ParlayGlobals.leg_margin_bps: each leg is sold at `odds × (10,000 − margin) / 10,000`, floored. */
  legMarginBps: bigint;
  /** ParlayGlobals.leg_exposure_cap_bps: the open tickets on one leg market pay at most this share of its depth; 0 = no cap. */
  legExposureCapBps: bigint;
}
export const DEFAULT_PARLAY_CONFIG: ParlayConfig = {
  minStake: 100_000n,
  maxPayout: 100_000_000_000n,
  feeBps: 200n,
  maxCombinedOddsBps: 10_000_000n,
  legPayoutBps: DEFAULT_LEG_PAYOUT_BPS,
  legMarginBps: 0n,
  legExposureCapBps: 0n,
};
/** The house margin per leg may never exceed 20 % (constants.rs `MAX_LEG_MARGIN_BPS`, `set_parlay_risk`). */
export const MAX_LEG_MARGIN_BPS = 2_000n;

/** Depth of a leg's pool: n * smallest active reserve (NEAR leg_depth). */
export function legDepth(reserves: Reserves, n: number): bigint {
  let min: bigint | null = null;
  for (let k = 0; k < n; k++) if (min === null || reserves[k]! < min) min = reserves[k]!;
  return (min ?? 0n) * BigInt(n);
}

/**
 * Leg odds from the pool (NEAR leg_odds_bps): odds_i = sum_k(1/r_k) / (1/r_i) in bps, computed with
 * WEIGHT_SCALE-scaled inverse reserves, floored exactly where NEAR floors.
 */
export function legOddsBps(reserves: Reserves, n: number, outcome: number): bigint {
  if (!Number.isInteger(n) || n < 2 || n > 4 || !Number.isInteger(outcome) || outcome < 1 || outcome > n) fail('BadOutcome');
  const w: bigint[] = [];
  let total = 0n;
  for (let k = 0; k < n; k++) {
    const rk = reserves[k]! > 1n ? reserves[k]! : 1n;
    const wk = WEIGHT_SCALE / rk;
    w.push(wk);
    total += wk;
  }
  const wi = w[outcome - 1]! > 1n ? w[outcome - 1]! : 1n;
  return (total * ODDS_PRECISION) / wi;
}

/** Combined odds: multiply leg by leg, flooring at each step (NEAR combine_odds / Aleo calculate_combined_odds). */
export function combineOdds(oddsBps: readonly bigint[]): bigint {
  if (oddsBps.length === 0) fail('LegCount');
  let acc = oddsBps[0]!;
  for (let i = 1; i < oddsBps.length; i++) acc = (acc * oddsBps[i]!) / ODDS_PRECISION;
  return acc;
}

/**
 * The odds a leg is sold at (math.rs `margin_odds`): `odds × (10,000 − marginBps) / 10,000`, floored in the pool's
 * favour. A margin of 0 is the fair odds exactly.
 */
export function marginOdds(oddsBps: bigint, marginBps: bigint): bigint {
  const keep = ODDS_PRECISION - marginBps;
  return (oddsBps * (keep > 0n ? keep : 0n)) / ODDS_PRECISION;
}

/** A leg market's aggregate cap (math.rs `exposure_cap`): `depth × capBps / 10,000`, floored. */
export function legExposureCap(depth: bigint, capBps: bigint): bigint {
  return (depth * capBps) / ODDS_PRECISION;
}

/** One priced leg: `oddsBps` after the house margin (what the ticket stores and pays). */
export interface PricedLeg { marketId: bigint; outcome: number; oddsBps: bigint; depth: bigint }
export interface ParlayLegInput {
  marketId: bigint;
  outcome: number;
  reserves: Reserves;
  numOutcomes: number;
  /**
   * The market's own payout cap in bps of its depth (`Market.parlay_leg_cap_bps`); undefined or 0 = the pool's
   * default (`config.legPayoutBps`). Read `reserves` as the program prices them: the slot snapshot when the market
   * traded in the current slot (`snap_slot`), else the live reserves (K-1).
   */
  capBps?: bigint;
  /**
   * `Market.parlay_exposure`: Σ payout of the open (ACTIVE) tickets on this market, which the aggregate cap
   * (`config.legExposureCapBps`) bounds together with this ticket's payout. Undefined = 0.
   */
  exposure?: bigint;
}

export interface ParlayQuote {
  legs: PricedLeg[];
  combinedOddsBps: bigint;
  potentialPayout: bigint;
  feeIfWon: bigint;
  netIfWon: bigint;
  /** Largest stake the pool, max payout, leg caps and aggregate caps accept for these legs right now (NEAR quote_parlay). */
  maxStake: bigint;
}

export interface QuoteParlayInput {
  stake: bigint;
  legs: readonly ParlayLegInput[];
  /** House pool balance and open exposure for the stake token. */
  pool: bigint;
  exposure: bigint;
  config?: Partial<ParlayConfig>;
}

function resolveConfig(c?: Partial<ParlayConfig>): ParlayConfig {
  return { ...DEFAULT_PARLAY_CONFIG, ...(c ?? {}) };
}

/**
 * Prices legs from their pools and validates count/duplicates/odds (NEAR price_legs, minus market status), each sold
 * at its fair odds less `marginBps` (math.rs `price_leg`): the fair odds must be above 1x and at most 100x
 * (`LegOdds`), and the margined odds still above 1x (`LegOddsTooLow`).
 */
export function priceLegs(legs: readonly ParlayLegInput[], marginBps = 0n): PricedLeg[] {
  if (legs.length < PARLAY_MIN_LEGS || legs.length > PARLAY_MAX_LEGS) fail('LegCount');
  const seen = new Set<bigint>();
  const out: PricedLeg[] = [];
  for (const l of legs) {
    if (seen.has(l.marketId)) fail('DuplicateLeg');
    seen.add(l.marketId);
    const fair = legOddsBps(l.reserves, l.numOutcomes, l.outcome);
    if (fair <= ODDS_PRECISION || fair > MAX_LEG_ODDS) fail('LegOdds');
    const oddsBps = marginOdds(fair, marginBps);
    if (oddsBps <= ODDS_PRECISION) fail('LegOddsTooLow');
    out.push({ marketId: l.marketId, outcome: l.outcome, oddsBps, depth: legDepth(l.reserves, l.numOutcomes) });
  }
  return out;
}

const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/**
 * The tightest leg bound, times 10_000: min over the legs of depth_i × cap_i (cap_i the leg's own cap, else
 * `legPayoutBps`). With one cap for every leg this is NEAR's `depth of the thinnest leg × leg_payout_bps`.
 */
function legBound(inputs: readonly ParlayLegInput[], legs: readonly PricedLeg[], cfg: ParlayConfig): bigint {
  let bound: bigint | null = null;
  for (let i = 0; i < legs.length; i++) {
    const own = inputs[i]?.capBps;
    const cap = own !== undefined && own > 0n ? own : cfg.legPayoutBps;
    const b = legs[i]!.depth * cap;
    bound = bound === null ? b : minBig(bound, b);
  }
  return bound ?? 0n;
}

/**
 * The most one more ticket on these legs may pay under the aggregate cap (math.rs `exposure_room`): the smallest
 * `cap_i − exposure_i` over the legs, 0 where a market is at or over its cap; null without an aggregate cap.
 */
export function exposureRoom(inputs: readonly ParlayLegInput[], legs: readonly PricedLeg[], capBps: bigint): bigint | null {
  if (capBps === 0n) return null;
  let room: bigint | null = null;
  for (let i = 0; i < legs.length; i++) {
    const left = legExposureCap(legs[i]!.depth, capBps) - (inputs[i]?.exposure ?? 0n);
    const r = left > 0n ? left : 0n;
    room = room === null ? r : minBig(room, r);
  }
  return room ?? 0n;
}

/**
 * The exact quote NEAR `quote_parlay` gives: combined odds, payout, fee on a win, and max_stake from
 * the pool-capacity, max-payout and thinnest-leg caps (same floor order as NEAR), and the aggregate room of every
 * leg market. The legs are priced with the house margin.
 */
export function quoteParlay(input: QuoteParlayInput): ParlayQuote {
  const cfg = resolveConfig(input.config);
  const legs = priceLegs(input.legs, cfg.legMarginBps);
  const combined = combineOdds(legs.map((l) => l.oddsBps));
  if (combined > cfg.maxCombinedOddsBps) fail('CombinedOdds');
  const payout = (input.stake * combined) / ODDS_PRECISION;
  // math.rs `payout_of`: a payout above u64 is refused here, in the quote, so before slippage and max_payout.
  if (payout > U64_MAX) fail('Overflow');
  const fee = (payout * cfg.feeBps) / FEE_DENOMINATOR;
  const bound = legBound(input.legs, legs, cfg);
  // Largest s with (exposure + s*c) * 1.1 <= pool + s (NEAR quote_parlay comment).
  const roomRaw = input.pool * ODDS_PRECISION - input.exposure * SAFETY_BPS;
  const room = roomRaw > 0n ? roomRaw : 0n;
  const perStakeRaw = (combined * SAFETY_BPS) / ODDS_PRECISION - ODDS_PRECISION;
  const perStake = perStakeRaw > 1n ? perStakeRaw : 1n;
  const byPool = room / perStake;
  const byCap = (cfg.maxPayout * ODDS_PRECISION) / combined;
  const byLeg = ((bound / FEE_DENOMINATOR) * ODDS_PRECISION) / combined;
  // Largest s with s × c ≤ room × 10,000 (as byLeg), so the payout fits the aggregate room of every leg.
  const aggRoom = exposureRoom(input.legs, legs, cfg.legExposureCapBps);
  const byAgg = aggRoom === null ? null : (aggRoom * ODDS_PRECISION) / combined;
  const maxStake = minBig(minBig(byPool, byCap), byLeg);
  return {
    legs,
    combinedOddsBps: combined,
    potentialPayout: payout,
    feeIfWon: fee,
    netIfWon: payout - fee,
    maxStake: byAgg === null ? maxStake : minBig(maxStake, byAgg),
  };
}

export interface CheckParlayInput extends QuoteParlayInput {
  /** Caller's slippage bound: payout must be at least this (NEAR ERR_SLIPPAGE). */
  minPayout?: bigint;
}

/**
 * Every acceptance check of NEAR `act_parlay_buy`, in NEAR's order, returning the quote when accepted:
 * min stake, leg pricing (with the house margin), combined-odds cap, slippage, max_payout, pool >= 110% of exposure
 * after the stake lands, payout <= every leg's cap of its depth, then every leg market's open tickets plus this one
 * within the aggregate cap (veiled_venue `parlay::math::check_parlay_buy`; the shared vectors are
 * test/vectors/parlay.json).
 */
export function checkParlayBuy(input: CheckParlayInput): ParlayQuote {
  const cfg = resolveConfig(input.config);
  if (input.stake < cfg.minStake) fail('MinStake');
  const quote = quoteParlay(input); // prices legs, enforces combined cap
  if (input.minPayout !== undefined && quote.potentialPayout < input.minPayout) fail('Slippage');
  if (quote.potentialPayout > cfg.maxPayout) fail('MaxPayout');
  const exposure = input.exposure + quote.potentialPayout;
  const pool = input.pool + input.stake;
  if (pool * ODDS_PRECISION < exposure * SAFETY_BPS) fail('PoolCapacity');
  if (quote.potentialPayout * FEE_DENOMINATOR > legBound(input.legs, quote.legs, cfg)) fail('LegLiquidity');
  const room = exposureRoom(input.legs, quote.legs, cfg.legExposureCapBps);
  if (room !== null && quote.potentialPayout > room) fail('LegExposure');
  return quote;
}

/** What a won ticket pays after the win fee; a cancelled ticket refunds the stake (NEAR act_parlay_claim). */
export function parlayClaimAmount(status: number, payout: bigint, stake: bigint, feeBps: bigint = DEFAULT_PARLAY_CONFIG.feeBps): bigint {
  if (status === PARLAY_WON) {
    const fee = (payout * feeBps) / FEE_DENOMINATOR;
    return payout - fee;
  }
  if (status === PARLAY_CANCELLED) return stake;
  return fail('Slippage');
}

/** Settlement from leg states (NEAR settle_status): any lost -> lost; any pending -> active; any cancelled -> cancelled; else won. */
export function parlaySettleStatus(legStates: readonly number[]): number {
  if (legStates.includes(LEG_LOST)) return PARLAY_LOST;
  if (legStates.includes(LEG_PENDING)) return PARLAY_ACTIVE;
  if (legStates.includes(LEG_CANCELLED)) return PARLAY_CANCELLED;
  return PARLAY_WON;
}
