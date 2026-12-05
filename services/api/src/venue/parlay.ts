// Parlays as the program prices, accepts and pays them (veiled_venue src/parlay/execute.rs and math.rs): the order of
// PARLAY_BUY's checks with the program's error names, the K-1 pricing reserves, the leg caps, and what PARLAY_CLAIM
// pays once every leg is settled on use. The odds and payout arithmetic is the SDK twin (packages/sdk/src/venue/
// parlay.ts), which math.rs mirrors step for step; the one case the twin does not refuse as the program does (a payout
// above u64, `Overflow`) is checked here.
import { parlayMath } from '../sdk.js';
import { advanceMarket } from './advance.js';
import {
  PARLAY, VENUE_PAUSE, VENUE_STATUS, type ParlayGlobalsAccount, type ParlayTicketAccount, type VenueConfigInfo, type VenueMarket,
} from './program.js';

type Reserves = [bigint, bigint, bigint, bigint];

/**
 * The program's refusals of a parlay buy or claim (VenueError names, plus `veiled`'s ParlayTicketMismatch), each with
 * the relayer's error code and a message a client can show.
 */
export const PARLAY_ERRORS: Record<string, [string, string]> = {
  Paused: ['venue_paused', 'parlay buys are paused on the venue'],
  ParlayDisabled: ['parlay_disabled', 'the parlay pool is not taking tickets'],
  ParlayMinStake: ['parlay_min_stake', 'the stake is below the pool minimum'],
  ParlayLegCount: ['parlay_leg_count', 'a ticket has 2 to 4 legs'],
  MarketMismatch: ['not_a_venue_market', 'a leg is not a venue market'],
  ParlayDuplicateLeg: ['parlay_duplicate_leg', 'two legs are on the same market'],
  ParlayLegNotApproved: ['parlay_leg_not_approved', 'a leg market is not approved for parlays'],
  ParlayLegClosed: ['parlay_leg_closed', 'a leg market is not open for trading'],
  BadOutcome: ['bad_outcome', 'a leg outcome is not one of its market\'s outcomes'],
  ParlayLegOdds: ['parlay_leg_odds', 'a leg\'s odds must be above 1x and at most 100x'],
  ParlayCombinedOdds: ['parlay_combined_odds', 'the combined odds exceed the pool maximum'],
  Overflow: ['parlay_overflow', 'the payout does not fit a u64'],
  Slippage: ['slippage_exceeded', 'the payout is below min_output (the odds moved): quote again and prove again'],
  ParlayMaxPayout: ['parlay_max_payout', 'the payout exceeds the pool\'s max_payout'],
  ParlayPoolCapacity: ['parlay_pool_capacity', 'the pool would hold less than 110% of its exposure'],
  ParlayLegLiquidity: ['parlay_leg_liquidity', 'the payout exceeds a leg\'s cap of its depth'],
  ParlayLegOddsTooLow: ['parlay_leg_odds_too_low', 'a leg\'s odds after the house margin are not above 1x (its outcome is near certain)'],
  ParlayLegExposure: ['parlay_leg_exposure', 'the open tickets on a leg market would pay more than its aggregate cap: lower the stake'],
  ParlayBadTicket: ['parlay_ticket_mismatch', 'the account is not the ticket of these legs and nullifier'],
  ParlayTicketMismatch: ['parlay_ticket_mismatch', 'the ticket account is not the PDA of these legs, outcomes and nf1'],
  ParlayTicketExists: ['parlay_ticket_exists', 'the ticket already exists'],
  ParlayBadGlobals: ['parlay_not_initialized', 'the parlay globals are missing or not the venue\'s'],
  ParlayLegAccounts: ['parlay_leg_accounts', 'the leg accounts are not the ticket\'s (count, order or market)'],
  ParlayNotFinal: ['parlay_not_final', 'a leg is not final yet: claim once every leg is resolved or cancelled'],
  TicketLost: ['ticket_lost', 'a leg lost: the ticket pays nothing'],
  ParlayAlreadyClaimed: ['parlay_already_claimed', 'the ticket was already claimed'],
  ParlayAlreadySettled: ['parlay_already_settled', 'the ticket is already settled'],
  ParlayWrongAmount: ['parlay_wrong_amount', 'a claim spends the whole ticket note (out_amount = the payout)'],
  BelowMinTrade: ['below_min_trade', 'the claim pays nothing'],
};
export type ParlayErrorName = keyof typeof PARLAY_ERRORS;

/** The SDK twin's ParlayError codes as the program names them (math.rs `Refusal::error`). */
const TWIN_TO_PROGRAM: Record<string, ParlayErrorName> = {
  LegCount: 'ParlayLegCount',
  DuplicateLeg: 'ParlayDuplicateLeg',
  LegOdds: 'ParlayLegOdds',
  CombinedOdds: 'ParlayCombinedOdds',
  MaxPayout: 'ParlayMaxPayout',
  PoolCapacity: 'ParlayPoolCapacity',
  LegLiquidity: 'ParlayLegLiquidity',
  MinStake: 'ParlayMinStake',
  BadOutcome: 'BadOutcome',
  Slippage: 'Slippage',
  Overflow: 'Overflow',
  LegOddsTooLow: 'ParlayLegOddsTooLow',
  LegExposure: 'ParlayLegExposure',
};

/** execute.rs `pricing_reserves` (K-1): the snapshot when the market traded in `slot`, else the live reserves. */
export const pricingReserves = (m: VenueMarket, slot: number): Reserves => [...(m.snapSlot === slot ? m.snapReserves : m.reserves)] as Reserves;

/** execute.rs `leg_cap`: the market's own cap (bps of depth), else the pool's default. */
export const legCapBps = (m: VenueMarket, g: ParlayGlobalsAccount): number => (m.parlayLegCapBps === 0 ? g.defaultLegCapBps : m.parlayLegCapBps);

/** The largest payout one ticket may have with this leg in it: `depth × cap / 10,000`, floored (`payout × 10,000 ≤ depth × cap`). */
export const legMaxPayout = (depth: bigint, capBps: number): bigint => (depth * BigInt(capBps)) / PARLAY.ODDS_PRECISION;

/**
 * What one more ticket may still pay on this market under the aggregate cap (math.rs `exposure_cap` less
 * `Market.parlay_exposure`, 0 when at or over it); null when the pool has no aggregate cap.
 */
export function legExposureRoom(depth: bigint, exposure: bigint, g: Pick<ParlayGlobalsAccount, 'legExposureCapBps'>): bigint | null {
  if (g.legExposureCapBps === 0) return null;
  const cap = parlayMath.legExposureCap(depth, BigInt(g.legExposureCapBps));
  return cap > exposure ? cap - exposure : 0n;
}

/** A leg is open for a buy: ACTIVE and before its close time, less the relayer's margin (the buy lands later). */
export const legOpen = (m: VenueMarket, now: number, marginSec: number): boolean => m.status === VENUE_STATUS.ACTIVE && now < m.closeTs - marginSec;

/**
 * One outcome of an approved leg at the read slot: its fair odds, the odds a ticket gets (less the house margin), and
 * whether a buy may back it (fair odds above 1x and at most 100x, and still above 1x after the margin).
 */
export function outcomeOdds(m: VenueMarket, slot: number, marginBps = 0): { outcome: number; fairOddsBps: bigint; oddsBps: bigint; eligible: boolean }[] {
  const r = pricingReserves(m, slot);
  return Array.from({ length: m.n }, (_, i) => {
    const fairOddsBps = parlayMath.legOddsBps(r, m.n, i + 1);
    const oddsBps = parlayMath.marginOdds(fairOddsBps, BigInt(marginBps));
    const eligible = fairOddsBps > parlayMath.ODDS_PRECISION && fairOddsBps <= parlayMath.MAX_LEG_ODDS && oddsBps > parlayMath.ODDS_PRECISION;
    return { outcome: i + 1, fairOddsBps, oddsBps, eligible };
  });
}

/** One leg of a slip: the id and outcome asked for, and the Market at its PDA (null when there is none). */
export interface SlipLeg {
  marketId: bigint;
  outcome: number;
  market: VenueMarket | null;
}

/** A priced leg as the ticket would store it (odds after the house margin), with its cap and aggregate room. */
export interface PricedSlipLeg {
  marketId: bigint;
  outcome: number;
  oddsBps: bigint;
  depth: bigint;
  capBps: number;
  maxPayout: bigint;
  /** `Market.parlay_exposure`: what the open tickets on this market already pay. */
  exposure: bigint;
  /** What this ticket may pay on this market under the aggregate cap; null without one. */
  exposureRoom: bigint | null;
}

export interface SlipQuote {
  legs: PricedSlipLeg[];
  combinedOddsBps: bigint;
  payout: bigint;
  feeIfWon: bigint;
  netIfWon: bigint;
  /** math.rs `quote.max_stake`: the largest stake the pool, max_payout, the leg caps and the aggregate caps accept now. */
  maxStake: bigint;
}

export interface SlipCheck {
  /** The first error PARLAY_BUY would fail with now, in the program's order; null when it would be accepted. */
  refusal: ParlayErrorName | null;
  /** The leg (0-based) the refusal is about, when it is about one. */
  leg: number | null;
  /** The quote (math.rs `quote`), when the legs can be priced at all (null on LegCount, DuplicateLeg, BadOutcome, LegOdds, CombinedOdds, Overflow). */
  quote: SlipQuote | null;
}

/**
 * PARLAY_BUY's checks in execute.rs `buy` order, with the venue's error names: the pause, the pool enabled, the stake
 * minimum, the leg count; per leg the market (PDA), not twice, approved, ACTIVE and open; then the pricing in math.rs
 * order (outcome, leg odds, the odds after the house margin, combined odds, overflow, slippage, max payout, pool
 * capacity, leg cap, aggregate cap). Legs are priced on the K-1 reserves of `slot`. The quote is returned whenever
 * the legs price, even when an earlier check refuses (the numbers then say what the program would compute once the
 * refusal is gone).
 */
export function checkSlip(p: {
  cfg: Pick<VenueConfigInfo, 'paused'>;
  g: ParlayGlobalsAccount;
  legs: readonly SlipLeg[];
  stake: bigint;
  minPayout: bigint;
  now: number;
  slot: number;
  marginSec: number;
}): SlipCheck {
  const { g, legs } = p;
  const quote = priceSlip(g, legs, p.stake, p.slot);
  const refuse = (refusal: ParlayErrorName, leg: number | null = null): SlipCheck => ({ refusal, leg, quote: quote.ok ? quote.quote : null });
  if (p.cfg.paused & VENUE_PAUSE.PARLAY) return refuse('Paused');
  if (!g.enabled) return refuse('ParlayDisabled');
  if (p.stake < g.minStake) return refuse('ParlayMinStake');
  if (legs.length < PARLAY.MIN_LEGS || legs.length > PARLAY.MAX_LEGS) return refuse('ParlayLegCount');
  for (const [i, l] of legs.entries()) {
    if (!l.market) return refuse('MarketMismatch', i);
    if (legs.slice(0, i).some((o) => o.market?.id === l.market!.id)) return refuse('ParlayDuplicateLeg', i);
    if (!l.market.parlayLeg) return refuse('ParlayLegNotApproved', i);
    if (!legOpen(l.market, p.now, p.marginSec)) return refuse('ParlayLegClosed', i);
  }
  if (!quote.ok) return { refusal: quote.refusal, leg: quote.leg, quote: null };
  const q = quote.quote;
  // math.rs check_buy after `quote`: slippage, max payout, the pool at 110 % of its exposure, the tightest leg cap.
  if (q.payout < p.minPayout) return refuse('Slippage');
  if (q.payout > g.maxPayout) return refuse('ParlayMaxPayout');
  if ((g.pool + p.stake) * PARLAY.ODDS_PRECISION < (g.exposure + q.payout) * PARLAY.SAFETY_BPS) return refuse('ParlayPoolCapacity');
  const tight = q.legs.reduce((best, l, i) => (l.depth * BigInt(l.capBps) < q.legs[best]!.depth * BigInt(q.legs[best]!.capBps) ? i : best), 0);
  if (q.payout * PARLAY.ODDS_PRECISION > q.legs[tight]!.depth * BigInt(q.legs[tight]!.capBps)) return refuse('ParlayLegLiquidity', tight);
  // The aggregate cap: each leg market's open tickets plus this one (math.rs `exposure_room`, the tightest leg).
  const rooms = q.legs.map((l) => l.exposureRoom);
  if (rooms.every((r) => r !== null)) {
    const least = rooms.reduce((best, r, i) => (r! < rooms[best]! ? i : best), 0);
    if (q.payout > rooms[least]!) return refuse('ParlayLegExposure', least);
  }
  return { refusal: null, leg: null, quote: q };
}

type Priced = { ok: true; quote: SlipQuote } | { ok: false; refusal: ParlayErrorName; leg: number | null };

/** math.rs `price_legs` then `quote` (the twin's quoteParlay), on the K-1 reserves of `slot`. */
function priceSlip(g: ParlayGlobalsAccount, legs: readonly SlipLeg[], stake: bigint, slot: number): Priced {
  if (legs.length < PARLAY.MIN_LEGS || legs.length > PARLAY.MAX_LEGS) return { ok: false, refusal: 'ParlayLegCount', leg: null };
  if (legs.some((l) => !l.market)) return { ok: false, refusal: 'MarketMismatch', leg: legs.findIndex((l) => !l.market) };
  const inputs = legs.map((l) => ({
    marketId: l.market!.id,
    outcome: l.outcome,
    reserves: pricingReserves(l.market!, slot),
    numOutcomes: l.market!.n,
    capBps: BigInt(legCapBps(l.market!, g)),
    exposure: l.market!.parlayExposure,
  }));
  const margin = BigInt(g.legMarginBps);
  // The leg a pricing refusal is about: the first leg that fails on its own, in slip order (price_legs' loop).
  const legOf = (code: string): number | null => {
    if (code === 'DuplicateLeg') return inputs.findIndex((l, i) => inputs.slice(0, i).some((o) => o.marketId === l.marketId));
    if (code !== 'BadOutcome' && code !== 'LegOdds' && code !== 'LegOddsTooLow') return null;
    return inputs.findIndex((l) => {
      try {
        const o = parlayMath.legOddsBps(l.reserves, l.numOutcomes, l.outcome);
        return o <= parlayMath.ODDS_PRECISION || o > parlayMath.MAX_LEG_ODDS || parlayMath.marginOdds(o, margin) <= parlayMath.ODDS_PRECISION;
      } catch {
        return true;
      }
    });
  };
  let q: ReturnType<typeof parlayMath.quoteParlay>;
  try {
    q = parlayMath.quoteParlay({
      stake,
      legs: inputs,
      pool: g.pool,
      exposure: g.exposure,
      config: {
        minStake: g.minStake,
        maxPayout: g.maxPayout,
        feeBps: BigInt(g.feeBps),
        maxCombinedOddsBps: g.maxCombinedOddsBps,
        legPayoutBps: BigInt(g.defaultLegCapBps),
        legMarginBps: margin,
        legExposureCapBps: BigInt(g.legExposureCapBps),
      },
    });
  } catch (e) {
    if (e instanceof parlayMath.ParlayError) return { ok: false, refusal: TWIN_TO_PROGRAM[e.code] ?? 'Overflow', leg: legOf(e.code) };
    throw e;
  }
  return {
    ok: true,
    quote: {
      legs: q.legs.map((l, i) => {
        const capBps = Number(inputs[i]!.capBps);
        const exposure = inputs[i]!.exposure;
        return {
          marketId: l.marketId, outcome: l.outcome, oddsBps: l.oddsBps, depth: l.depth, capBps, maxPayout: legMaxPayout(l.depth, capBps),
          exposure, exposureRoom: legExposureRoom(l.depth, exposure, g),
        };
      }),
      combinedOddsBps: q.combinedOddsBps,
      payout: q.potentialPayout,
      feeIfWon: q.feeIfWon,
      netIfWon: q.netIfWon,
      maxStake: q.maxStake,
    },
  };
}

// ---- claims ----

/** One leg of a ticket as a claim settles it now: the market's status after `advance`, and the leg's state. */
export interface SettledLeg {
  status: number | null;
  winner: number;
  state: number;
}

/** What PARLAY_CLAIM would do with a ticket now. */
export interface ClaimCheck {
  /** Each leg after `advance` at `now` (null for a leg whose market could not be read). */
  legs: SettledLeg[];
  /** The ticket's status after the claim's settle on use (the stored one when it is already settled). */
  status: number;
  /** What the claim pays (micro-USDC) and the win fee kept, when it would succeed. */
  paid: bigint | null;
  fee: bigint | null;
  /** The program error the claim would fail with now (null = it would pay). */
  refusal: ParlayErrorName | null;
}

/** math.rs `leg_state`: from the market as it stands after `advance`. */
export function legState(status: number, winner: number, outcome: number): number {
  if (status === VENUE_STATUS.CANCELLED) return PARLAY.LEG_CANCELLED;
  if (status === VENUE_STATUS.RESOLVED) return winner === outcome ? PARLAY.LEG_WON : PARLAY.LEG_LOST;
  return PARLAY.LEG_PENDING;
}

/** math.rs `claim_amount`: won pays the payout less the ticket's fee (fixed at buy); cancelled refunds the stake. */
export function claimAmount(t: Pick<ParlayTicketAccount, 'payout' | 'stake' | 'feeBps'>, status: number): { paid: bigint; fee: bigint } | null {
  if (status === PARLAY.WON) {
    const fee = (t.payout * BigInt(t.feeBps)) / PARLAY.ODDS_PRECISION;
    return { paid: t.payout - fee, fee };
  }
  if (status === PARLAY.CANCELLED) return { paid: t.stake, fee: 0n };
  return null;
}

/**
 * execute.rs `claim`, before the transfer: claimed once; an ACTIVE ticket settles every leg on use (`advance`, then
 * `settle_status`), a lost leg refuses (TicketLost) and a pending one too (ParlayNotFinal); a ticket settled earlier is
 * claimed as it stands. `legMarkets` are the ticket's leg markets in order, read now (null = not readable).
 */
export function checkClaim(t: ParlayTicketAccount, legMarkets: readonly (VenueMarket | null)[], cfg: Pick<VenueConfigInfo, 'minVoters' | 'disputeWindow' | 'disputedTimeout'>, now: number): ClaimCheck {
  let error: ParlayErrorName | null = null;
  const legs: SettledLeg[] = t.legs.map((l, i) => {
    const m = legMarkets[i];
    if (!m || m.id !== l.marketId) {
      error ??= 'ParlayLegAccounts';
      return { status: null, winner: 0, state: PARLAY.LEG_PENDING };
    }
    const a = advanceMarket(m, cfg, now);
    if (a.error) error ??= a.error;
    return { status: a.status, winner: a.winner, state: legState(a.status, a.winner, l.outcome) };
  });
  const result = (status: number, refusal: ParlayErrorName | null): ClaimCheck => {
    const amount = refusal ? null : claimAmount(t, status);
    if (!refusal && (!amount || amount.paid === 0n)) return { legs, status, paid: null, fee: null, refusal: amount ? 'BelowMinTrade' : 'TicketLost' };
    return { legs, status, paid: amount?.paid ?? null, fee: amount?.fee ?? null, refusal };
  };
  if (t.claimed) return result(t.status, 'ParlayAlreadyClaimed');
  if (t.status !== PARLAY.ACTIVE) return result(t.status, t.status === PARLAY.LOST ? 'TicketLost' : null);
  // Settle on use: every leg must be the ticket's and readable, then parlaySettleStatus over the leg states.
  if (error) return result(t.status, error);
  const status = parlayMath.parlaySettleStatus(legs.map((l) => l.state));
  if (status === PARLAY.LOST) return result(status, 'TicketLost');
  if (status === PARLAY.ACTIVE) return result(status, 'ParlayNotFinal');
  return result(status, null);
}
