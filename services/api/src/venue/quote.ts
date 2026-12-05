// What a venue action does to a market, computed with the SDK's FPMM math twin (packages/sdk/src/venue/math.ts, the
// port of `veiled-fpmm`, checked against the program's vectors), so a quote equals what the program will compute on
// the same Market state. Each rule below mirrors `veiled_venue` market_ops.rs; a refusal carries a stable code.
import { FpmmError, venueMath, type VenueReserves } from '../sdk.js';
import { VENUE_STATUS, type VenueConfigInfo, type VenueMarket } from './program.js';

export type VenueQuoteAction = 'buy' | 'sell' | 'redeem' | 'refund' | 'lp_add' | 'lp_withdraw';
export const VENUE_QUOTE_ACTIONS: readonly VenueQuoteAction[] = ['buy', 'sell', 'redeem', 'refund', 'lp_add', 'lp_withdraw'];

/** A refusal the program would also make (or a quote that cannot be priced), with a stable API code. */
export class VenueQuoteError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface VenueQuote {
  action: VenueQuoteAction;
  /** Outcome 1..n; null for the LP actions. */
  outcome: number | null;
  /** What enters the venue: USDC (buy, lp_add), shares (sell, redeem, refund) or LP units (lp_withdraw). */
  amountIn: bigint;
  /** What the venue pays out: shares (buy), LP units (lp_add), or USDC after the venue's fees (the others). */
  out: bigint;
  /** sell: the USDC the shares release before the venue's fees; null otherwise. */
  gross: bigint | null;
  /** Venue fees taken by this action (micro-USDC): protocol + creator on a buy, the three on a sell. */
  fees: { protocol: bigint; creator: bigint; lp: bigint };
  pricesBefore: number[];
  pricesAfter: number[];
  reservesAfter: VenueReserves;
  /** USDC per share of this trade (buy: in / shares; sell: net / shares); null for the other actions. */
  avgPrice: number | null;
}

const fail = (code: string, message: string, details?: Record<string, unknown>): never => {
  throw new VenueQuoteError(code, message, details);
};

/** The FPMM math's refusals, as the program maps them (market_ops.rs `fpmm_err`). */
function math<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (!(e instanceof FpmmError)) throw e;
    switch (e.code) {
      case 'BadOutcome':
        return fail('bad_outcome', 'the outcome is not one of this market');
      case 'PoolDepleted':
      case 'PoolUnderflow':
      case 'EmptyPool':
        return fail('insufficient_liquidity', 'the market does not hold enough liquidity for this trade');
      case 'Slippage':
        return fail('slippage_exceeded', 'the trade cannot meet its minimum output at the current price');
      case 'FeeTooHigh':
        return fail('venue_misconfigured', 'the venue fees exceed the 10% ceiling');
      default:
        return fail('math_error', `the market maker math refused this trade (${e.code})`);
    }
  }
}

const U64_MAX = (1n << 64n) - 1n;
/** The program narrows every result to u64 (`width`, Overflow): so does the quote. */
const u64 = (v: bigint): bigint => (v > U64_MAX ? fail('math_error', 'the result does not fit a u64 (the program refuses it)') : v);

const bps = (r: VenueReserves, n: number): number[] => venueMath.pricesBps(r, n).map(Number);
const ratio = (num: bigint, den: bigint): number | null => (den === 0n ? null : Number((num * 1_000_000n) / den) / 1_000_000);

function requireOutcome(m: VenueMarket, outcome: number | null): number {
  if (outcome === null || !Number.isInteger(outcome) || outcome < 1 || outcome > m.n) {
    fail('bad_side', `outcome must be 1..${m.n} for this market`, { n: m.n });
  }
  return outcome as number;
}

/** LP withdraw's pool (market_ops.rs `lp_withdraw`): what the LPs share on a resolved or cancelled market. */
export function lpPool(m: VenueMarket, cfg: VenueConfigInfo, now: number): bigint {
  if (m.status === VENUE_STATUS.RESOLVED) {
    const unlock = m.resolvedAt + cfg.winnerClaimPriority;
    if (now < unlock) fail('lp_withdraw_locked', 'winners claim first: LP withdrawals open after the claim-priority window', { opens_at: unlock });
    if (m.winner < 1 || m.winner > m.n) fail('market_not_resolved', 'the market has no winner');
    return venueMath.lpPoolResolved(m.marketCredits, m.outcomeShares[m.winner - 1]!, 0n, true);
  }
  if (m.status === VENUE_STATUS.CANCELLED) return venueMath.lpPoolCancelled(m.marketCredits, m.refundsOwed);
  return fail('market_not_settled', 'LP units can be withdrawn only once the market is resolved or cancelled');
}

/**
 * The venue's answer to `amountIn` of `action` on market `m` now. Throws VenueQuoteError for anything the program would
 * refuse on this state (status, outcome, minimums, caps, collateral).
 */
export function quoteVenue(
  m: VenueMarket,
  cfg: VenueConfigInfo,
  /** `lpClass`: lp_withdraw's LP class, the spent note's sub (0 regular, 1 founder: the creator's); default 0. */
  q: { action: VenueQuoteAction; outcome: number | null; amountIn: bigint; now: number; lpClass?: number },
): VenueQuote {
  const { action, amountIn } = q;
  const n = m.n;
  const before = bps(m.reserves, n);
  const zero = { protocol: 0n, creator: 0n, lp: 0n };
  if (amountIn <= 0n) fail('bad_amount', 'amount must be > 0');
  const base = { action, amountIn, pricesBefore: before, gross: null, avgPrice: null };

  switch (action) {
    case 'buy': {
      const outcome = requireOutcome(m, q.outcome);
      if (m.status !== VENUE_STATUS.ACTIVE) fail('market_closed', 'the market is not open for trading');
      if (amountIn < cfg.minTrade) fail('below_min_trade', `a trade must be at least ${cfg.minTrade} micro-USDC`, { min_trade: cfg.minTrade.toString() });
      const liquidity = m.reserves.reduce((a, b) => a + b, 0n);
      if (amountIn * 10_000n > BigInt(cfg.maxBuyBps) * liquidity) {
        const cap = (BigInt(cfg.maxBuyBps) * liquidity) / 10_000n;
        fail('buy_too_large', `this market accepts at most ${cap} micro-USDC per buy (${cfg.maxBuyBps / 100}% of its reserves)`, { max_amount_in: cap.toString() });
      }
      const r = math(() => venueMath.buy(m.reserves, n, outcome, amountIn, BigInt(cfg.protocolFeeBps), BigInt(cfg.creatorFeeBps)));
      if (u64(r.sharesOut) <= 0n) fail('amount_too_small', 'this buy returns no shares');
      return {
        ...base, outcome, out: r.sharesOut, fees: { protocol: r.fees.protocol, creator: r.fees.creator, lp: 0n },
        pricesAfter: bps(r.reserves, n), reservesAfter: r.reserves, avgPrice: ratio(amountIn, r.sharesOut),
      };
    }
    case 'sell': {
      const outcome = requireOutcome(m, q.outcome);
      if (m.status !== VENUE_STATUS.ACTIVE) fail('market_closed', 'the market is not open for trading');
      const r = math(() =>
        venueMath.sell(m.reserves, n, outcome, amountIn, 0n, BigInt(cfg.protocolFeeBps), BigInt(cfg.creatorFeeBps), BigInt(cfg.lpFeeBps)),
      );
      const released = u64(r.sell.tokens);
      if (released < cfg.minTrade) fail('below_min_trade', `this sale releases ${released} micro-USDC, below the ${cfg.minTrade} minimum`, { min_trade: cfg.minTrade.toString() });
      if (m.marketCredits < released) fail('insufficient_collateral', 'the market does not hold enough collateral for this sale');
      return {
        ...base, outcome, out: r.fees.net, gross: released, fees: { protocol: r.fees.protocol, creator: r.fees.creator, lp: r.fees.lp },
        pricesAfter: bps(r.sell.reserves, n), reservesAfter: r.sell.reserves, avgPrice: ratio(r.fees.net, amountIn),
      };
    }
    case 'redeem': {
      const outcome = requireOutcome(m, q.outcome);
      if (m.status !== VENUE_STATUS.RESOLVED) fail('market_not_resolved', 'the market is not resolved');
      if (outcome !== m.winner) fail('losing_side', 'only the winning outcome can be redeemed', { winner: m.winner });
      if (m.outcomeShares[outcome - 1]! < amountIn || m.marketCredits < amountIn) fail('insufficient_collateral', 'more shares than the market owes');
      return { ...base, outcome, out: amountIn, fees: zero, pricesAfter: before, reservesAfter: m.reserves };
    }
    case 'refund': {
      const outcome = requireOutcome(m, q.outcome);
      if (m.status !== VENUE_STATUS.CANCELLED) fail('market_not_cancelled', 'refunds open only on a cancelled market');
      const shares = m.outcomeShares[outcome - 1]!;
      if (shares < amountIn) fail('insufficient_collateral', 'more shares than the market owes');
      const out = math(() => venueMath.refundProRata(amountIn, m.outcomeCollateral[outcome - 1]!, shares));
      if (out <= 0n) fail('amount_too_small', 'this refund pays nothing');
      if (m.marketCredits < out) fail('insufficient_collateral', 'the market does not hold this refund');
      return { ...base, outcome, out, fees: zero, pricesAfter: before, reservesAfter: m.reserves };
    }
    case 'lp_add': {
      if (m.status !== VENUE_STATUS.ACTIVE) fail('market_closed', 'liquidity can be added only while the market is open');
      if (amountIn < cfg.minLiquidity) {
        fail('below_min_liquidity', `liquidity must be at least ${cfg.minLiquidity} micro-USDC`, { min_liquidity: cfg.minLiquidity.toString() });
      }
      const r = math(() => venueMath.addLiquidity(m.reserves, n, m.totalLp, amountIn));
      if (u64(r.lpShares) <= 0n) fail('amount_too_small', 'this deposit mints no LP units');
      return { ...base, outcome: null, out: r.lpShares, fees: zero, pricesAfter: bps(r.reserves, n), reservesAfter: r.reserves };
    }
    case 'lp_withdraw': {
      // market_ops.rs `lp_withdraw`: a class withdraws at most its own units (founder: `founder_lp`, 0 on a market
      // from before the founder tranche; regular: the rest), and a founder unit also takes its part of the unpaid
      // creator fee (`lp_withdraw_split`).
      const cls = q.lpClass ?? 0;
      if (cls !== 0 && cls !== 1) fail('bad_side', 'side is the LP class for lp_withdraw: 0 (regular) or 1 (founder, the creator\'s LP)');
      if (m.totalLp === 0n) fail('nothing_to_withdraw', 'more LP units than the market has');
      const units = cls === 1 ? m.founderLp : m.totalLp > m.founderLp ? m.totalLp - m.founderLp : 0n;
      if (amountIn > units) {
        fail('nothing_to_withdraw', cls === 1 ? 'more founder LP units than the market has' : 'more regular LP units than the market has', {
          units: units.toString(),
        });
      }
      const pool = lpPool(m, cfg, q.now);
      const split = math(() => venueMath.lpWithdrawSplit(m, cls, amountIn, pool));
      const out = u64(u64(split.regular) + u64(split.extra));
      if (out <= 0n) fail('amount_too_small', 'these LP units are worth nothing');
      if (m.marketCredits < out) fail('insufficient_collateral', 'the market does not hold this payout');
      return { ...base, outcome: null, out, fees: zero, pricesAfter: before, reservesAfter: m.reserves };
    }
    default:
      return fail('bad_action', `unknown venue action ${String(action)}`);
  }
}

/** Prices (0..1) of every outcome from the program's `prices_bps`. */
export function pricesOf(m: VenueMarket): number[] {
  return bps(m.reserves, m.n).map((b) => b / 10_000);
}

/** A slippage band under `out` (floor), as min_output. */
export function withSlippage(out: bigint, slippageBps: number): bigint {
  return (out * BigInt(10_000 - slippageBps)) / 10_000n;
}
