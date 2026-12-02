// Turbo pari-mutuel math, ported from NEAR `turbo.rs` (see NEAR-PORT N-27..N-29). Pure bigint, no I/O.
// On Solana times are unix seconds; the NEAR tick constants that were durations become second-based
// durations at the program layer — the payout arithmetic below is time-free.

export const TURBO_UP = 1;
export const TURBO_DOWN = 2;
export const TURBO_ACTIVE = 1;
export const TURBO_RESOLVED = 2;
export const TURBO_CANCELLED = 3;
export const TURBO_FEE_BPS = 50n;
export const TURBO_MIN_TRADE = 1_000n;
/** Bets close in the last fifth of a round (NEAR BET_CUTOFF_DIVISOR). */
export const BET_CUTOFF_DIVISOR = 5n;
export const FEE_DENOMINATOR = 10_000n;

export type TurboErrorCode = 'BadSide' | 'MinTrade' | 'NotWinner' | 'PoolExhausted' | 'BadStatus' | 'Amount';
export class TurboError extends Error {
  readonly code: TurboErrorCode;
  constructor(code: TurboErrorCode) {
    super(code);
    this.name = 'TurboError';
    this.code = code;
  }
}
const fail = (code: TurboErrorCode): never => { throw new TurboError(code); };

/** Fee on a bet: amount_in * 50 / 10_000, floored (NEAR turbo.rs:333). */
export function turboFee(amountIn: bigint): bigint {
  return (amountIn * TURBO_FEE_BPS) / FEE_DENOMINATOR;
}

/** Net stake credited to a side: amount_in - fee. Throws MinTrade below TURBO_MIN_TRADE. */
export function turboStake(amountIn: bigint): bigint {
  if (amountIn < TURBO_MIN_TRADE) fail('MinTrade');
  return amountIn - turboFee(amountIn);
}

/** Winner of a closed round: UP only on a strictly higher close; a tie goes DOWN (NEAR turbo.rs:310). */
export function turboWinner(baselinePrice: bigint, closingPrice: bigint): 1 | 2 {
  return closingPrice > baselinePrice ? TURBO_UP : TURBO_DOWN;
}

/** First moment at which bets are no longer taken: deadline - duration/5 (NEAR betting_deadline). */
export function bettingDeadline(createdAt: bigint, deadline: bigint): bigint {
  return deadline - (deadline - createdAt) / BET_CUTOFF_DIVISOR;
}

export interface TurboClose {
  winner: 1 | 2;
  /** TURBO_RESOLVED when the winning side has stake, else TURBO_CANCELLED (every bettor refunds). */
  status: 2 | 3;
  payoutPool: bigint;
  winningStake: bigint;
}

/** NEAR close_turbo_round: snapshots payout_pool = total_up + total_down. */
export function closeTurboRound(baselinePrice: bigint, closingPrice: bigint, totalUp: bigint, totalDown: bigint): TurboClose {
  const winner = turboWinner(baselinePrice, closingPrice);
  const winningStake = winner === TURBO_UP ? totalUp : totalDown;
  return {
    winner,
    status: winningStake > 0n ? TURBO_RESOLVED : TURBO_CANCELLED,
    payoutPool: totalUp + totalDown,
    winningStake,
  };
}

/** Pari-mutuel payout: stake * payout_pool / winning_stake, floored (NEAR turbo.rs:368). */
export function turboPayout(stake: bigint, payoutPool: bigint, winningStake: bigint): bigint {
  if (stake <= 0n) fail('Amount');
  if (winningStake < stake) fail('Amount');
  return (stake * payoutPool) / winningStake;
}

export interface TurboClaimInput {
  status: number;
  /** The note's side (1 UP / 2 DOWN). */
  side: number;
  winningOutcome: number;
  stake: bigint;
  totalUp: bigint;
  totalDown: bigint;
  payoutPool: bigint;
}

/**
 * What a turbo note claims (NEAR act_turbo_claim): a winner gets the pari-mutuel payout, a cancelled
 * round refunds the stake, a loser fails with NotWinner, an open round with BadStatus.
 */
export function turboClaimAmount(input: TurboClaimInput): bigint {
  const { status, side, winningOutcome, stake, totalUp, totalDown, payoutPool } = input;
  if (side !== TURBO_UP && side !== TURBO_DOWN) fail('BadSide');
  if (stake <= 0n) fail('Amount');
  if (status === TURBO_RESOLVED) {
    if (side !== winningOutcome) fail('NotWinner');
    const winning = winningOutcome === TURBO_UP ? totalUp : totalDown;
    const payout = turboPayout(stake, payoutPool, winning);
    if (payout <= 0n) fail('Amount');
    return payout;
  }
  if (status === TURBO_CANCELLED) return stake;
  return fail('BadStatus');
}
