// LP payouts computed the way the venue computes them (act_add_liquidity and act_withdraw_lp), from a market read.
//
// NEAR-origin: src/lib/near/lp-math.ts. LP notes (kind 3) are a venue feature this Solana deployment does not serve
// yet: the liquidity panel is behind FEATURES.liquidity, and the reads it uses throw VenueUnavailableError.
import type { NearMarket } from './chain';

const big = (v: string | number | undefined | null) => BigInt(v ?? 0);
const sub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);

/** Collateral the LPs share once outcome `winner` (1-based) is final: winners' unredeemed shares and the
 *  unclaimed creator fees (NEAR's separate creator claim; a venue market has none) are set aside first. */
export function lpPoolIfResolved(m: NearMarket, winner: number): bigint {
  const owedToWinners = big(m.outcome_shares[winner - 1]);
  const creatorFees = m.creator_fees_claimed ? 0n : big(m.creator_fees);
  return sub(big(m.market_credits), owedToWinners + creatorFees);
}

/** Collateral the LPs share on a cancelled market: what is left after the traders' collateral. */
export function lpPoolIfCancelled(m: NearMarket): bigint {
  return sub(big(m.market_credits), big(m.trader_collateral));
}

/**
 * The creator fee not paid out yet, which only the creator's founder LP shares (market_ops.rs `lp_withdraw_split`):
 * 0 on a market without founder units (created before the founder tranche, or every founder unit withdrawn), and
 * never more than `pool`.
 */
export function unpaidCreatorFee(m: NearMarket, pool: bigint): bigint {
  if (big(m.founder_lp) === 0n) return 0n;
  const unpaid = sub(big(m.creator_fees), big(m.creator_paid));
  return unpaid < pool ? unpaid : pool;
}

/**
 * What LP_WITHDRAW pays for `lpShares` of LP class `lpClass` (0 regular, 1 the creator's founder LP) on a resolved or
 * cancelled market, or null while it cannot pay: every unit gets its share of the pool less the unpaid creator fee,
 * and a founder unit also its pro-rata part of that fee.
 */
export function lpWithdrawAmount(m: NearMarket, lpShares: bigint, lpClass = 0): bigint | null {
  const total = big(m.total_lp_shares);
  const founder = big(m.founder_lp);
  if (lpShares <= 0n || total === 0n) return null;
  if (lpShares > (lpClass === 1 ? founder : total - founder)) return null;
  let pool: bigint;
  if (m.status === 3) {
    if (!m.tally?.finalized) return null;
    pool = lpPoolIfResolved(m, m.tally.winning_outcome);
  } else if (m.status === 4) {
    pool = lpPoolIfCancelled(m);
  } else {
    return null;
  }
  const unpaid = unpaidCreatorFee(m, pool);
  const extra = lpClass === 1 ? (unpaid * lpShares) / founder : 0n;
  return (lpShares * (pool - unpaid)) / total + extra;
}

export interface AddLiquidityOutlook {
  /** LP shares minted for the deposit (amount × total LP shares ÷ sum of reserves). */
  lpShares: bigint;
  /** The depositor's fraction of all LP shares after the deposit, 0..1. */
  poolShare: number;
  /** For each outcome (index 0 = outcome 1): what the deposit would withdraw if that outcome won with the
   *  market's current positions, before any LP fees still to come. */
  payoutIfWins: bigint[];
}

export function addLiquidityOutlook(m: NearMarket, amount: bigint): AddLiquidityOutlook | null {
  const n = m.num_outcomes;
  const reserves = m.reserves.slice(0, n).map(big);
  const reserveSum = reserves.reduce((a, b) => a + b, 0n);
  const totalLp = big(m.total_lp_shares);
  if (amount <= 0n || reserveSum === 0n) return null;
  const lpShares = (amount * totalLp) / reserveSum;
  if (lpShares === 0n) return null;
  const after: NearMarket = {
    ...m,
    market_credits: String(big(m.market_credits) + amount),
    total_lp_shares: String(totalLp + lpShares),
  };
  const totalAfter = totalLp + lpShares;
  // Added units are regular: the creator fee is the creator's founder LP's, not theirs.
  const payoutIfWins = Array.from({ length: n }, (_, i) => {
    const pool = lpPoolIfResolved(after, i + 1);
    return (lpShares * (pool - unpaidCreatorFee(after, pool))) / totalAfter;
  });
  return { lpShares, poolShare: Number(lpShares) / Number(totalAfter), payoutIfWins };
}
