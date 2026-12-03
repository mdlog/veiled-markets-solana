// Opening a venue market at a forecast, with no program change: a new FPMM market starts at 1/n per outcome, and
// ordinary buys move it. This plans the buys (amounts before fees, as MKT_BUY takes them) that bring the prices to a
// target, typically the AI forecaster's "house" forecast the evidence pot also starts from (resolver POST /forecast).
//
// A binary target takes buys of one outcome. With 3 or 4 outcomes a buy of outcome i raises p_i and lowers the others
// unevenly, so the amounts are solved together (buyOrder, solveAmounts). Each outcome's amount is then split into buys
// under the venue's max_buy_bps. When the spend cap cannot reach the target, the plan goes as far toward it as it can. Pure bigint math on the program's twin (math.ts).
import { type Reserves, MAX_OUTCOMES, buy, pricesBps } from './math.js';

export interface OpeningBuy {
  /** 1-based outcome, as MKT_BUY's side. */
  outcome: number;
  /** Collateral in, before the buy fee (micro-USDC). */
  amountIn: bigint;
  sharesOut: bigint;
}

export interface OpeningPlan {
  buys: OpeningBuy[];
  /** Total collateral in, before fees. */
  spend: bigint;
  /** The target used, after clamping (bps, summing to 10,000). */
  target: number[];
  /** Prices after the buys (bps). */
  prices: number[];
  reserves: Reserves;
  /** Every price within the tolerance of its target. */
  reached: boolean;
}

export interface OpeningOptions {
  /** Buy fees of the market (bps). */
  protocolBps: bigint;
  creatorBps: bigint;
  /** The most the buys may spend together (micro-USDC). Default: 4 × the mean reserve. */
  maxSpend?: bigint;
  /** Each target is clamped to at least this (bps); an extreme price costs without bound. Default 500 (5 %). */
  minBps?: number;
  /** Close enough (bps). Default 50. */
  toleranceBps?: number;
  /** Buys of less than this are skipped (micro-USDC). Default 100,000 (0.1 mUSDC, the devnet venue's min_trade). */
  minBuy?: bigint;
  /** The venue's max_buy_bps: one buy takes at most this share of the sum of the reserves, so a larger move is split. */
  maxBuyBps?: number;
  /** The most buys to plan. Default 24. */
  maxBuys?: number;
}

const BPS = 10_000;

/** `target` clamped to [minBps, 10,000 − (n−1)·minBps] and renormalised to sum to exactly 10,000 (largest remainder). */
export function clampTarget(target: readonly number[], minBps = 500): number[] {
  const n = target.length;
  if (n < 2 || n > MAX_OUTCOMES) throw new Error(`a target needs 2 to ${MAX_OUTCOMES} outcomes`);
  if (!target.every((t) => Number.isFinite(t) && t >= 0)) throw new Error('each target must be a number ≥ 0');
  if (!(minBps >= 0 && minBps * n < BPS)) throw new Error('minBps is too large for this many outcomes');
  const total = target.reduce((a, b) => a + b, 0);
  if (!(total > 0)) throw new Error('the target is all zeros');
  // Raise the small ones to the floor, then share what is left among the rest in proportion.
  const floor = new Set<number>();
  for (;;) {
    const restTotal = target.reduce((a, t, i) => (floor.has(i) ? a : a + t), 0);
    const left = BPS - floor.size * minBps;
    const low = target.findIndex((t, i) => !floor.has(i) && (t / restTotal) * left < minBps);
    if (low < 0) break;
    floor.add(low);
  }
  const restTotal = target.reduce((a, t, i) => (floor.has(i) ? a : a + t), 0);
  const left = BPS - floor.size * minBps;
  const exact = target.map((t, i) => (floor.has(i) ? minBps : (t / restTotal) * left));
  const out = exact.map(Math.floor);
  let rest = BPS - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    out[i]!++;
    rest--;
  }
  return out;
}

const buyOnce = (r: Reserves, n: number, outcome: number, amountIn: bigint, o: OpeningOptions) => buy(r, n, outcome, amountIn, o.protocolBps, o.creatorBps);

/**
 * Which outcomes to buy, in what order, and a first guess of the collateral (after fees) each takes. FPMM prices are
 * proportional to 1/r_k and every buy keeps the product of the reserves, so the target's reserves are r'_k = c/p_k with
 * c = (Π r_k · Π p_k)^(1/n). A sequence of buys adds the same collateral A to every reserve and takes shares s_k ≥ 0
 * out of the bought ones: r'_k = r_k + A − s_k. The least A is max_k (r'_k − r_k); that outcome is never bought.
 */
function buyOrder(r: Reserves, n: number, want: number[]): { order: number[]; guess: number[] } {
  const rs = r.slice(0, n).map(Number);
  const ps = want.map((w) => w / BPS);
  const logC = (rs.reduce((a, x) => a + Math.log(x), 0) + ps.reduce((a, x) => a + Math.log(x), 0)) / n;
  const target = ps.map((p) => Math.exp(logC) / p);
  const A = Math.max(...target.map((t, k) => t - rs[k]!));
  const s = target.map((t, k) => rs[k]! + A - t);
  const bought = s
    .map((v, k) => ({ outcome: k + 1, v }))
    .filter((x) => x.v > 1e-9 * Math.max(...rs))
    .sort((a, b) => b.v - a.v || a.outcome - b.outcome);
  const total = bought.reduce((acc, x) => acc + x.v, 0);
  return { order: bought.map((x) => x.outcome), guess: bought.map((x) => (A * x.v) / total) };
}

/** A float replica of the buys (fees off the top, then fpmm_buy), for the solver; the plan is checked in bigint after. */
function floatPrices(r: number[], order: number[], gross: number[], keep: number): number[] {
  const cur = [...r];
  order.forEach((outcome, j) => {
    const a = Math.max(0, gross[j]!) * keep;
    if (a <= 0) return;
    const i = outcome - 1;
    let x = cur[i]!;
    for (let k = 0; k < cur.length; k++) {
      if (k === i) continue;
      x = (x * cur[k]!) / (cur[k]! + a);
      cur[k] = cur[k]! + a;
    }
    cur[i] = x;
  });
  const inv = cur.map((x) => 1 / x);
  const total = inv.reduce((a, b) => a + b, 0);
  return inv.map((v) => (v / total) * BPS);
}

/** Solves A·x = b for a small square system (Gaussian elimination with partial pivoting); null when singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const m = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < m; c++) {
    let piv = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = 0; r < m; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= m; k++) M[r]![k] = M[r]![k]! - f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[m]! / M[i]![i]!);
}

/**
 * The amount (before fees) per outcome of `order` whose buys, in that order, end at `want`: Newton's method on the
 * float replica with a finite-difference Jacobian and a backtracking step. Buys of different outcomes do not commute
 * and a final price is not monotone in one amount alone, so the amounts are solved together.
 */
function solveAmounts(r: Reserves, n: number, order: number[], want: number[], guessNet: number[], o: OpeningOptions): bigint[] {
  const rs = r.slice(0, n).map(Number);
  const keep = 1 - Number(o.protocolBps + o.creatorBps) / BPS;
  const residual = (x: number[]) => {
    const p = floatPrices(rs, order, x, keep);
    return order.map((outcome) => p[outcome - 1]! - want[outcome - 1]!);
  };
  const norm = (f: number[]) => Math.max(...f.map(Math.abs));
  let x = guessNet.map((g) => g / keep);
  let f = residual(x);
  for (let it = 0; it < 80 && norm(f) > 0.05; it++) {
    const scale = x.reduce((a, b) => a + b, 0) + rs.reduce((a, b) => a + b, 0) / n;
    const J = order.map(() => order.map(() => 0));
    x.forEach((_, j) => {
      const h = Math.max(1, scale * 1e-7);
      const xh = [...x];
      xh[j] = xh[j]! + h;
      const fh = residual(xh);
      fh.forEach((v, i) => { J[i]![j] = (v - f[i]!) / h; });
    });
    const step = solveLinear(J, f.map((v) => -v));
    if (!step) break;
    let t = 1;
    let next = x.map((v, j) => Math.max(0, v + t * step[j]!));
    let fn = residual(next);
    while (norm(fn) >= norm(f) && t > 1e-6) {
      t /= 2;
      next = x.map((v, j) => Math.max(0, v + t * step[j]!));
      fn = residual(next);
    }
    if (norm(fn) >= norm(f)) break;
    x = next;
    f = fn;
  }
  return x.map((v) => BigInt(Math.max(0, Math.round(v))));
}

const sumOf = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

/** The buys that move `reserves` (an n-outcome FPMM) to `target` (bps per outcome, any scale; clamped first). */
export function planOpeningBuys(reserves: Reserves, n: number, target: readonly number[], o: OpeningOptions): OpeningPlan {
  if (target.length !== n) throw new Error(`the target has ${target.length} values for ${n} outcomes`);
  const want = clampTarget(target, o.minBps ?? 500);
  const tol = o.toleranceBps ?? 50;
  const minBuy = o.minBuy ?? 100_000n;
  const mean = reserves.slice(0, n).reduce((a, b) => a + b, 0n) / BigInt(n);
  const cap = o.maxSpend ?? 4n * mean;
  const start = pricesBps(reserves, n).map(Number);
  const near = (p: number[], t: number[]) => p.every((x, i) => Math.abs(x - t[i]!) <= tol);

  let order: number[] = [];
  let amounts: bigint[] = [];
  if (!near(start, want)) {
    const plan = buyOrder(reserves, n, want);
    order = plan.order;
    amounts = solveAmounts(reserves, n, order, want, plan.guess, o);
    if (sumOf(amounts) > cap) {
      // Too dear: go as far toward the target as the spend allows (the largest λ of start + λ·(target − start)).
      let lo = 0;
      let hi = 1;
      let best = order.map(() => 0n);
      for (let s = 0; s < 30; s++) {
        const lambda = (lo + hi) / 2;
        const t = start.map((p, i) => p + lambda * (want[i]! - p));
        const step = buyOrder(reserves, n, t);
        const a = step.order.join() === order.join() ? solveAmounts(reserves, n, order, t, step.guess, o) : null;
        if (a && sumOf(a) <= cap) { lo = lambda; best = a; } else hi = lambda;
      }
      amounts = best;
    }
  }

  // Split each outcome's amount into buys the venue takes (max_buy_bps of the reserves at that moment). Consecutive
  // buys of one outcome compose like a single buy of their sum, so the split keeps the end state (up to rounding).
  let r = [...reserves] as Reserves;
  const buys: OpeningBuy[] = [];
  order.forEach((outcome, j) => {
    let left = amounts[j]!;
    while (left >= minBuy && buys.length < (o.maxBuys ?? 24)) {
      const sum = r.slice(0, n).reduce((a, b) => a + b, 0n);
      const perBuy = o.maxBuyBps === undefined ? left : (sum * BigInt(o.maxBuyBps)) / 10_000n;
      const amountIn = left < perBuy ? left : perBuy;
      if (amountIn < minBuy) break;
      const b = buyOnce(r, n, outcome, amountIn, o);
      buys.push({ outcome, amountIn, sharesOut: b.sharesOut });
      r = b.reserves;
      left -= amountIn;
    }
  });
  const prices = pricesBps(r, n).map(Number);
  return { buys, spend: sumOf(buys.map((b) => b.amountIn)), target: want, prices, reserves: r, reached: near(prices, want) };
}
