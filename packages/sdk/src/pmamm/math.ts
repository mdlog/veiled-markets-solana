// Current state and exact swap quotes for a pm-AMM market, fee included.
//
// Adapted from the pm-AMM team's `examples/helpers/pm-amm-helpers.ts` (MIT, https://predict-pm-amm.dev/helpers/), which
// reproduces the program's swap math to <0.01% of `simulateTransaction`. Stored reserves date from `lastAccrualTs`
// and every swap accrues first (L_eff = L0·√(T−t)), so quotes rescale the reserves to `now` exactly like the program;
// quoting the raw reserves over-promises and a tight `minOutput` then fails with SlippageExceeded (6007).
// The curve primitives (Φ, φ, I80F48) come from `@pm-amm/sdk/math` so we use the same numerics as pm-AMM's own SDK.
import { capitalPhi, i80f48ToNumber, phi, poolValue } from '@pm-amm/sdk/math';
import { NO, SWAP_FEE_BPS, YES, type SideCode, type SwapDirection } from './constants.js';
import type { PmAmmMarket } from './layout.js';

/** The program clamps the sell-side z to ±5.9. */
const Z_CLAMP = 5.9;

export const nowSecs = (): number => Math.floor(Date.now() / 1000);

export interface MarketState {
  /** YES / NO reserves rescaled to `now`, raw 6-dp units. */
  x: number;
  y: number;
  lEff: number;
  /** YES price in [0, 1]; once resolved, 1 or 0 for the winner. */
  price: number;
  /** Pool value V = L_eff·φ(Φ⁻¹(P)), raw 6-dp units (the curve's notion of liquidity). */
  poolValue: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  /** 1 = YES, 2 = NO, null while unresolved. */
  winner: SideCode | null;
}

/** State of a market as the program would see it at `now` (after accrual). */
export function marketState(m: PmAmmMarket, now: number = nowSecs()): MarketState {
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(m.endTs - now, 0);
  const lEff = lZero * Math.sqrt(Math.max(m.endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(m.endTs - m.lastAccrualTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * scale;
  const y = i80f48ToNumber(m.reserveNo) * scale;
  const winner: SideCode | null = m.winningSide === YES ? YES : m.winningSide === NO ? NO : null;
  const price = winner ? (winner === YES ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  const pv = !winner && lEff > 0 && price > 0 && price < 1 ? poolValue(price, lEff) : 0;
  return { x, y, lEff, price, poolValue: pv, secondsLeft, expired: secondsLeft === 0, resolved: m.resolved, winner };
}

// ---- the pm-AMM curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L ----

const base = (u: number): number => u * capitalPhi(u) + phi(u);

/** Solves f(u) = target by bisection (f monotonic). */
function solveU(f: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const xFromY = (y: number, L: number): number => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number): number => x + solveU((v) => base(v) - v, x / L, false) * L;
const clampZ = (z: number): number => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));

/** Gross curve output for `dIn` (raw units, after the input fee) and the YES price after the trade. */
function curve(s: MarketState, dir: SwapDirection, dIn: number): { out: number; priceAfter: number } {
  const { x, y, lEff: L } = s;
  const p = (xx: number, yy: number) => capitalPhi((yy - xx) / L);
  switch (dir) {
    case 'usdcToYes': {
      const x2 = xFromY(y + dIn, L);
      return { out: dIn + (x - x2), priceAfter: p(x2, y + dIn) };
    }
    case 'usdcToNo': {
      const y2 = yFromX(x + dIn, L);
      return { out: dIn + (y - y2), priceAfter: p(x + dIn, y2) };
    }
    case 'yesToUsdc': {
      const z = clampZ((y - x - dIn) / L);
      return { out: y - L * base(z), priceAfter: capitalPhi(z) };
    }
    case 'noToUsdc': {
      const z = clampZ((y - x + dIn) / L);
      return { out: x - L * (base(z) - z), priceAfter: capitalPhi(z) };
    }
    case 'yesToNo': {
      const y2 = yFromX(x + dIn, L);
      return { out: y - y2, priceAfter: p(x + dIn, y2) };
    }
    case 'noToYes': {
      const x2 = xFromY(y + dIn, L);
      return { out: x - x2, priceAfter: p(x2, y + dIn) };
    }
  }
}

export interface SwapQuote {
  direction: SwapDirection;
  amountIn: bigint;
  /** What the trader receives, raw 6-dp units, net of pm-AMM's 2% fee. */
  out: bigint;
  /** pm-AMM fee charged on the USDC leg, raw units. */
  fee: bigint;
  /** Average fill price in USDC per share, fees included (buy: amountIn / out; sell: out / amountIn). */
  avgPrice: number;
  /** YES price before and after the trade. */
  priceBefore: number;
  priceAfter: number;
}

export class MarketClosedError extends Error {
  constructor(readonly reason: 'resolved' | 'expired' | 'no_liquidity') {
    super(reason === 'no_liquidity' ? 'market has no liquidity: pm-AMM cannot fill a swap' : `market is ${reason}: pm-AMM accepts no swaps`);
  }
}

/**
 * Exact quote for pm-AMM `swap(direction, amountIn, minOutput)` at `now`. `amountIn` in raw 6-dp units
 * (5_000_000n = 5 USDC or 5 outcome tokens). Throws MarketClosedError once the market is resolved or expired.
 */
export function quoteSwap(m: PmAmmMarket, direction: SwapDirection, amountIn: bigint, now: number = nowSecs()): SwapQuote {
  if (amountIn < 0n) throw new RangeError('amountIn must be >= 0');
  const s = marketState(m, now);
  if (s.resolved) throw new MarketClosedError('resolved');
  if (s.expired) throw new MarketClosedError('expired');
  if (!(s.lEff > 0) || !(s.x > 0) || !(s.y > 0)) throw new MarketClosedError('no_liquidity');
  const usdcIn = direction === 'usdcToYes' || direction === 'usdcToNo';
  const usdcOut = direction === 'yesToUsdc' || direction === 'noToUsdc';
  const amt = Number(amountIn);
  const feeIn = usdcIn ? Math.floor((amt * SWAP_FEE_BPS) / 10_000) : 0;
  const c = amt > 0 ? curve(s, direction, amt - feeIn) : { out: 0, priceAfter: s.price };
  const gross = Math.max(Math.floor(c.out), 0);
  const feeOut = usdcOut ? Math.floor((gross * SWAP_FEE_BPS) / 10_000) : 0;
  const out = gross - feeOut;
  return {
    direction,
    amountIn,
    out: BigInt(out),
    fee: BigInt(feeIn + feeOut),
    // USDC per share: what a buy paid, what a sell received (shares per share for YES<->NO).
    avgPrice: amt > 0 && out > 0 ? (usdcIn ? amt / out : out / amt) : 0,
    priceBefore: s.price,
    priceAfter: amt > 0 ? c.priceAfter : s.price,
  };
}

/** `minOutput` for a quote with `slippageBps` tolerance (default 1%). */
export function minOutput(out: bigint, slippageBps = 100): bigint {
  if (slippageBps < 0 || slippageBps > 10_000) throw new RangeError('slippageBps must be in [0, 10000]');
  return (out * BigInt(10_000 - slippageBps)) / 10_000n;
}

/** Buy `side` with `usdcIn` raw USDC (pm-AMM fee included in the quote). */
export function quoteBuy(m: PmAmmMarket, side: SideCode, usdcIn: bigint, now?: number): SwapQuote {
  return quoteSwap(m, side === YES ? 'usdcToYes' : 'usdcToNo', usdcIn, now);
}

/** Sell `sharesIn` raw outcome tokens of `side` for USDC (pm-AMM fee included in the quote). */
export function quoteSell(m: PmAmmMarket, side: SideCode, sharesIn: bigint, now?: number): SwapQuote {
  return quoteSwap(m, side === YES ? 'yesToUsdc' : 'noToUsdc', sharesIn, now);
}

/** Price of one share of `side` at `now` (YES price, or 1 − YES price). */
export function sidePrice(state: MarketState, side: SideCode): number {
  return side === YES ? state.price : 1 - state.price;
}
