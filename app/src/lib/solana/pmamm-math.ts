// pm-AMM curve maths, for depth charts, local quotes and the demo pool.
//
// NEAR-origin: copied once from web/src/data/pmamm-math.ts (which is itself a port of the published pm-AMM helpers,
// https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts). Pure float64 for display and sizing; the program does the
// real integer maths. The only change is that the swap fee comes from this app's own constants, not web's config.
//
// Curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L, with L = L₀·√(T−t). Price P = Φ((y−x)/L).
import { capitalPhi, phi, phiInv } from '@pm-amm/sdk/math';
import { SWAP_FEE_BPS } from './config';

export { SWAP_FEE_BPS };
/** The collateral mint has 6 decimals: one USDC is 1,000,000 base units. */
export const MICRO = 1_000_000;
/**
 * Reserves in the NEAR app are micro units of the pool's token. The pm-AMM curve works in the same 6-decimal base
 * units, so a reserve is used as it is; this factor exists so a future 9-decimal quote token has one place to change.
 */
export const USDC_RESERVE_SCALE = 1;

const Z_CLAMP = 5.9;

export type SwapDirection = 'usdcToYes' | 'usdcToNo' | 'yesToUsdc' | 'noToUsdc';

export interface PoolState {
  lZero: number;
  reserveYes: number;
  reserveNo: number;
  lastAccrualTs: number;
}

export interface PoolNow {
  x: number;
  y: number;
  lEff: number;
  price: number;
  secondsLeft: number;
}

type Side = 'yes' | 'no';

/** Pool state rescaled to `now` the way the program accrues before every swap. */
export function poolNow(pool: PoolState, endTs: number, nowSec = Math.floor(Date.now() / 1000)): PoolNow {
  const secondsLeft = Math.max(endTs - nowSec, 0);
  const lEff = pool.lZero * Math.sqrt(Math.max(endTs - nowSec, 1));
  const lLast = pool.lZero * Math.sqrt(Math.max(endTs - pool.lastAccrualTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = pool.reserveYes * scale;
  const y = pool.reserveNo * scale;
  const price = lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  return { x, y, lEff, price, secondsLeft };
}

/** Pool value V(P) = L·φ(Φ⁻¹(P)); equals L·φ(u) with u = (y−x)/L. Base units. */
export function poolValue(s: PoolNow): number {
  if (s.lEff <= 0) return 0;
  return s.lEff * phi((s.y - s.x) / s.lEff);
}

const base = (u: number) => u * capitalPhi(u) + phi(u);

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
const xFromY = (y: number, L: number) => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number) => x + solveU((v) => base(v) - v, x / L, false) * L;
const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));

/** Gross curve output and the YES price after the swap, for `dIn` base units after the input fee. */
function curve(s: PoolNow, dir: SwapDirection, dIn: number): { out: number; priceAfter: number } {
  const { x, y, lEff: L } = s;
  switch (dir) {
    case 'usdcToYes': {
      const y2 = y + dIn;
      const x2 = xFromY(y2, L);
      return { out: dIn + (x - x2), priceAfter: capitalPhi((y2 - x2) / L) };
    }
    case 'usdcToNo': {
      const x2 = x + dIn;
      const y2 = yFromX(x2, L);
      return { out: dIn + (y - y2), priceAfter: capitalPhi((y2 - x2) / L) };
    }
    case 'yesToUsdc': {
      const z = clampZ((y - x - dIn) / L);
      return { out: y - L * base(z), priceAfter: capitalPhi(z) };
    }
    case 'noToUsdc': {
      const z = clampZ((y - x + dIn) / L);
      return { out: x - L * (base(z) - z), priceAfter: capitalPhi(z) };
    }
  }
}

export interface SwapQuote {
  /** What the trader receives, base units, net of the pm-AMM fee. */
  out: number;
  /** pm-AMM fee on the USDC leg, base units. */
  fee: number;
  avgPrice: number;
  priceBefore: number;
  priceAfter: number;
  impact: number;
}

export function direction(action: 'buy' | 'sell', side: Side): SwapDirection {
  if (action === 'buy') return side === 'yes' ? 'usdcToYes' : 'usdcToNo';
  return side === 'yes' ? 'yesToUsdc' : 'noToUsdc';
}

/** Exact quote for a swap of `amountIn` base units. Throws if the pool cannot trade (expired). */
export function quoteSwap(
  pool: PoolState,
  endTs: number,
  dir: SwapDirection,
  amountIn: number,
  nowSec = Math.floor(Date.now() / 1000),
): SwapQuote {
  const s = poolNow(pool, endTs, nowSec);
  if (s.secondsLeft === 0) throw new Error('Market has ended: pm-AMM accepts no swaps after end time.');
  const usdcIn = dir === 'usdcToYes' || dir === 'usdcToNo';
  const feeIn = usdcIn ? Math.floor((amountIn * SWAP_FEE_BPS) / 10_000) : 0;
  const c = curve(s, dir, amountIn - feeIn);
  const gross = Math.max(Math.floor(c.out), 0);
  const feeOut = usdcIn ? 0 : Math.floor((gross * SWAP_FEE_BPS) / 10_000);
  const out = gross - feeOut;
  // Average price per share in USDC: buys pay amountIn for `out` shares; sells receive `out` for amountIn shares.
  const avgPrice = amountIn > 0 && out > 0 ? (usdcIn ? amountIn / out : out / amountIn) : 0;
  const sidePrice = (p: number) => (dir === 'usdcToYes' || dir === 'yesToUsdc' ? p : 1 - p);
  const before = sidePrice(s.price);
  const after = sidePrice(c.priceAfter);
  return {
    out,
    fee: feeIn + feeOut,
    avgPrice,
    priceBefore: s.price,
    priceAfter: c.priceAfter,
    impact: before > 0 ? (after - before) / before : 0,
  };
}

/** Least output the trader accepts at `slippageBps` tolerance. */
export function minOutput(out: number, slippageBps: number): number {
  return Math.floor((out * (10_000 - slippageBps)) / 10_000);
}

/** Points for the depth chart: YES price after buying each size of YES (right) and NO (left). Sizes in base units. */
export function depthCurve(pool: PoolState, endTs: number, sizes: number[], nowSec = Math.floor(Date.now() / 1000)): { size: number; yesAfter: number; noAfter: number }[] {
  return sizes.map((size) => {
    const yes = quoteSwap(pool, endTs, 'usdcToYes', size, nowSec);
    const no = quoteSwap(pool, endTs, 'usdcToNo', size, nowSec);
    return { size, yesAfter: yes.priceAfter, noAfter: no.priceAfter };
  });
}

/** A price the UI can show: clamped to [0, 1] (a resolved market can read exactly 0 or 1). */
export const markPrice = (p: number): number => Math.min(1, Math.max(0, p));

/**
 * A pool state with YES price `price` and pool value `value` (micro-USDC) as of `nowSec`. The services API reports
 * price and pool value, not reserves; this rebuilds an equivalent curve so depth and local quotes can be drawn.
 */
export function poolFrom(price: number, value: number, endTs: number, nowSec = Math.floor(Date.now() / 1000)): PoolState {
  const u = phiInv(Math.min(0.995, Math.max(0.005, price)));
  // V = L·φ(u)  =>  L = V / φ(u)
  const L = value / phi(u);
  const x = L * (u * capitalPhi(u) + phi(u) - u);
  const y = L * (u * capitalPhi(u) + phi(u));
  return { lZero: L / Math.sqrt(Math.max(endTs - nowSec, 1)), reserveYes: x, reserveNo: y, lastAccrualTs: nowSec };
}

/** The pool after a swap of `amountIn` base units (the demo pool books its trades this way). */
export function applySwap(pool: PoolState, endTs: number, dir: SwapDirection, amountIn: number, nowSec = Math.floor(Date.now() / 1000)): PoolState {
  const s = poolNow(pool, endTs, nowSec);
  const L = s.lEff;
  let x2 = s.x;
  let y2 = s.y;
  if (dir === 'usdcToYes' || dir === 'usdcToNo') {
    const dIn = amountIn - Math.floor((amountIn * SWAP_FEE_BPS) / 10_000);
    if (dir === 'usdcToYes') {
      y2 = s.y + dIn;
      x2 = xFromY(y2, L);
    } else {
      x2 = s.x + dIn;
      y2 = yFromX(x2, L);
    }
  } else {
    const gross = Math.max(curve(s, dir, amountIn).out, 0);
    if (dir === 'yesToUsdc') {
      x2 = s.x + amountIn - gross;
      y2 = s.y - gross;
    } else {
      y2 = s.y + amountIn - gross;
      x2 = s.x - gross;
    }
  }
  return { lZero: pool.lZero, reserveYes: x2, reserveNo: y2, lastAccrualTs: nowSec };
}
