// A turbo round is pari-mutuel: the winners share both sides' pools. With nothing (or too little) on the other side, a
// win pays back only the bet less the relayer fee and the 0.5% venue fee, so the panel's "if it wins now" quote is
// below the bet (×0.95 for 1 USDC on an empty round). The quote alone reads like odds, so the panel says it in words,
// and only when the payout is below the bet.

export type TurboBetSide = 'UP' | 'DOWN'

const otherSide = (side: TurboBetSide): TurboBetSide => (side === 'UP' ? 'DOWN' : 'UP')

/**
 * What a bet that puts `stake` on `side` (micro-USDC, after the relayer fee and the venue fee) pays back if that side
 * wins now, in USDC: its share of both pools with it added. `pool` is what each side holds already (micro-USDC).
 */
export function winNowPayout(side: TurboBetSide, stake: number, pool: Record<TurboBetSide, number>): number {
  const sideTotal = pool[side] + stake
  if (!(stake > 0) || sideTotal <= 0) return 0
  return ((stake / sideTotal) * (pool.UP + pool.DOWN + stake)) / 1_000_000
}

/**
 * The warning for a bet of `amount` on `side` that would pay back `payout` if it won now (both in USDC), or null when
 * it would pay back at least the bet. `oppositePool` is what is already staked on the other side (any unit; only
 * whether it is empty matters).
 */
export function belowStakeWarning(side: TurboBetSide, amount: number, payout: number, oppositePool: number): string | null {
  if (!(amount > 0) || !(payout > 0) || payout >= amount) return null
  const other = otherSide(side)
  return oppositePool > 0
    ? `Too little is on ${other} yet to cover the fees, so if ${side} wins now you get back less than you bet. It pays more as others bet ${other}.`
    : `Nobody has bet ${other} yet, so if ${side} wins now you get back less than you bet (fees). It pays more as others bet ${other}.`
}

/**
 * The warnings for both buttons at once (the compact row): one sentence when both sides would pay back less than the
 * bet, otherwise the one side's warning, or none.
 */
export function belowStakeWarnings(
  amount: number,
  payout: Record<TurboBetSide, number>,
  pool: Record<TurboBetSide, number>,
): string[] {
  const up = belowStakeWarning('UP', amount, payout.UP, pool.DOWN)
  const down = belowStakeWarning('DOWN', amount, payout.DOWN, pool.UP)
  if (up && down) {
    return [
      pool.UP > 0 || pool.DOWN > 0
        ? 'Too little is bet yet to cover the fees, so whichever side wins now, you get back less than you bet. It pays more as others bet.'
        : 'Nobody has bet yet, so whichever side wins now, you get back less than you bet (fees). It pays more as others bet on the other side.',
    ]
  }
  return [up, down].filter((w): w is string => w != null)
}
