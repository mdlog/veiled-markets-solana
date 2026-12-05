// FPMM math twin (NEAR-PORT §2.2/§5.2 I-7): a bigint port of solana/crates/veiled-fpmm, which is itself an
// integer-for-integer port of NEAR `math.rs` / `markets.rs`. Same floor division, same order of operations,
// same checked u128 arithmetic: an operation that would overflow u128 in Rust fails here with
// FpmmError('Overflow') instead of wrapping or growing beyond 128 bits.

export const MAX_OUTCOMES = 4;
export const MAX_BISECTION_STEPS = 128;
export const FEE_DENOMINATOR = 10_000n;
export const MAX_TOTAL_FEE_BPS = 1_000n;

const U128_MAX = (1n << 128n) - 1n;

/** The typed error union mirroring Rust `FpmmError` (each variant names the NEAR panic it replaces). */
export type FpmmErrorCode =
  | 'BadOutcome' | 'PoolDepleted' | 'PoolUnderflow' | 'EmptyPool' | 'Slippage' | 'Overflow' | 'FeeTooHigh';

export class FpmmError extends Error {
  readonly code: FpmmErrorCode;
  constructor(code: FpmmErrorCode) {
    super(code);
    this.name = 'FpmmError';
    this.code = code;
  }
}

const fail = (code: FpmmErrorCode): never => { throw new FpmmError(code); };

function chk(v: bigint): bigint {
  if (v < 0n || v > U128_MAX) fail('Overflow');
  return v;
}
const add = (a: bigint, b: bigint): bigint => chk(a + b);
const sub = (a: bigint, b: bigint): bigint => chk(a - b);
const mul = (a: bigint, b: bigint): bigint => chk(a * b);
const satMul = (a: bigint, b: bigint): bigint => { const v = a * b; return v > U128_MAX ? U128_MAX : v; };
const satAdd = (a: bigint, b: bigint): bigint => { const v = a + b; return v > U128_MAX ? U128_MAX : v; };
const satSub = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);

function checkReserves(r: readonly bigint[]): void {
  for (const v of r) chk(v);
}

/** Four reserves, one per outcome; slots >= n are inactive and stay 0, as on NEAR. */
export type Reserves = [bigint, bigint, bigint, bigint];

export interface BuyResult { sharesOut: bigint; reserves: Reserves }
export interface SellResult { sharesNeeded: bigint; reserves: Reserves }
export interface MaxSellResult { tokens: bigint; sharesUsed: bigint; reserves: Reserves }
export interface AddedLiquidityResult { lpShares: bigint; reserves: Reserves }
export interface Fees { protocol: bigint; creator: bigint; lp: bigint; net: bigint }
export interface BuyOutcome { sharesOut: bigint; reserves: Reserves; fees: Fees }
export interface SellOutcome { sell: MaxSellResult; fees: Fees }

function outcomeIndex(n: number, outcome: number): number {
  if (!Number.isInteger(n) || n < 2 || n > MAX_OUTCOMES || !Number.isInteger(outcome) || outcome < 1 || outcome > n) {
    fail('BadOutcome');
  }
  return outcome - 1;
}
function checkN(n: number): void {
  if (!Number.isInteger(n) || n < 2 || n > MAX_OUTCOMES) fail('BadOutcome');
}

/** Rust `fee`: amount * bps / 10_000, floored. */
export function fee(amount: bigint, bps: bigint): bigint {
  chk(amount); chk(bps);
  return mul(amount, bps) / FEE_DENOMINATOR;
}

function checkBps(a: bigint, b: bigint, c: bigint): void {
  if (add(add(a, b), c) > MAX_TOTAL_FEE_BPS) fail('FeeTooHigh');
}

/** Rust `buy_fee_split`: protocol + creator off the top, no LP fee on a buy. */
export function buyFeeSplit(amountIn: bigint, protocolBps: bigint, creatorBps: bigint): Fees {
  checkBps(protocolBps, creatorBps, 0n);
  const protocol = fee(amountIn, protocolBps);
  const creator = fee(amountIn, creatorBps);
  return { protocol, creator, lp: 0n, net: sub(sub(amountIn, protocol), creator) };
}

/** Rust `sell_fee_split`: protocol + creator + LP off the released collateral. */
export function sellFeeSplit(amountOut: bigint, protocolBps: bigint, creatorBps: bigint, lpBps: bigint): Fees {
  checkBps(protocolBps, creatorBps, lpBps);
  const protocol = fee(amountOut, protocolBps);
  const creator = fee(amountOut, creatorBps);
  const lp = fee(amountOut, lpBps);
  return { protocol, creator, lp, net: sub(sub(sub(amountOut, protocol), creator), lp) };
}

/** Rust `fpmm_buy` (NEAR math.rs:13). `a` is collateral after fees. */
export function fpmmBuy(r: Reserves, n: number, outcome: number, a: bigint): BuyResult {
  const i = outcomeIndex(n, outcome);
  checkReserves(r); chk(a);
  let x = r[i]!;
  for (let k = 0; k < MAX_OUTCOMES; k++) {
    if (k !== i && k < n) x = mul(x, r[k]!) / add(r[k]!, a);
  }
  if (x === 0n) fail('PoolDepleted');
  const sharesOut = sub(add(r[i]!, a), x);
  const out: Reserves = [0n, 0n, 0n, 0n];
  for (let k = 0; k < n; k++) out[k] = k === i ? x : add(r[k]!, a);
  return { sharesOut, reserves: out };
}

/** Rust `try_sell` (NEAR math.rs:35): shares burned for `p` collateral leaving the pool. */
export function trySell(r: Reserves, n: number, outcome: number, p: bigint): SellResult {
  const i = outcomeIndex(n, outcome);
  checkReserves(r); chk(p);
  let x = r[i]!;
  const out: Reserves = [0n, 0n, 0n, 0n];
  for (let k = 0; k < n; k++) {
    if (k !== i) {
      if (r[k]! <= p) fail('PoolUnderflow');
      x = mul(x, r[k]!) / (r[k]! - p);
      out[k] = r[k]! - p;
    }
  }
  const sharesNeeded = add(x - r[i]!, p);
  out[i] = x;
  return { sharesNeeded, reserves: out };
}

/** Rust `sell_max_tokens` (NEAR math.rs:61): bisection over [min_tokens, min_{k!=i} r_k - 1]. */
export function sellMaxTokens(r: Reserves, n: number, outcome: number, shares: bigint, minTokens: bigint): MaxSellResult {
  const i = outcomeIndex(n, outcome);
  checkReserves(r); chk(shares); chk(minTokens);
  let cap = U128_MAX;
  for (let k = 0; k < n; k++) if (k !== i && r[k]! < cap) cap = r[k]!;
  if (cap === 0n) fail('PoolUnderflow');
  cap -= 1n;
  const fits = (p: bigint): SellResult => {
    let s: SellResult;
    try { s = trySell(r, n, outcome, p); } catch { fail('Slippage'); }
    if (s!.sharesNeeded <= shares) return s!;
    return fail('Slippage');
  };
  if (minTokens > cap) fail('Slippage');
  fits(minTokens);
  let lo = minTokens;
  let hi = cap;
  let steps = 0;
  while (lo < hi) {
    if (steps >= MAX_BISECTION_STEPS) fail('Overflow');
    steps += 1;
    const mid = lo + (hi - lo + 1n) / 2n; // div_ceil(2), as in Rust
    let ok = true;
    try { fits(mid); } catch { ok = false; }
    if (ok) lo = mid; else hi = mid - 1n;
  }
  const s = fits(lo);
  return { tokens: lo, sharesUsed: s.sharesNeeded, reserves: s.reserves };
}

/** Rust `add_liquidity` (NEAR math.rs:119): rounding dust lands in the last active reserve. */
export function addLiquidity(r: Reserves, n: number, totalLpShares: bigint, amount: bigint): AddedLiquidityResult {
  checkN(n);
  checkReserves(r); chk(totalLpShares); chk(amount);
  let total = 0n;
  for (const v of r) total = add(total, v);
  if (total === 0n) fail('EmptyPool');
  const lpShares = mul(amount, totalLpShares) / total;
  const out: Reserves = [...r];
  let added = 0n;
  const last = n - 1;
  for (let k = 0; k < last; k++) {
    const a = mul(amount, r[k]!) / total;
    out[k] = add(out[k]!, a);
    added = add(added, a);
  }
  out[last] = add(out[last]!, sub(amount, added));
  return { lpShares, reserves: out };
}

/** Rust `remove_liquidity` (NEAR markets.rs:1345 inline): lp * pool / total_lp, floored. */
export function removeLiquidity(lpShares: bigint, totalLpShares: bigint, pool: bigint): bigint {
  chk(lpShares); chk(totalLpShares); chk(pool);
  if (totalLpShares === 0n) fail('EmptyPool');
  return mul(lpShares, pool) / totalLpShares;
}

/** Rust `lp_tokens_out`: same formula as removeLiquidity. */
export function lpTokensOut(lpShares: bigint, totalLpShares: bigint, pool: bigint): bigint {
  return removeLiquidity(lpShares, totalLpShares, pool);
}

/** Rust `prices_bps` (NEAR math.rs:147), including the r_k/1000+1 approximation and saturating weights. */
export function pricesBps(r: Reserves, n: number): bigint[] {
  checkN(n);
  checkReserves(r);
  const weights: bigint[] = [];
  for (let i = 0; i < n; i++) {
    let acc = 1n;
    for (let k = 0; k < n; k++) {
      if (k !== i) acc = satMul(acc, (r[k]! > 1n ? r[k]! : 1n) / 1000n + 1n);
    }
    weights.push(acc);
  }
  let total = 0n;
  for (const w of weights) total = add(total, w);
  const denom = total > 1n ? total : 1n;
  return weights.map((w) => mul(w, FEE_DENOMINATOR) / denom);
}

/** Rust `collateral_after_sell` (NEAR math.rs:85). */
export function collateralAfterSell(oc: Reserves, n: number, outcome: number, p: bigint): Reserves {
  const i = outcomeIndex(n, outcome);
  checkReserves(oc); chk(p);
  const out: Reserves = [...oc];
  const own = p < out[i]! ? p : out[i]!;
  out[i] = out[i]! - own;
  let rest = p - own;
  if (rest === 0n) return out;
  let others = 0n;
  for (let k = 0; k < n; k++) if (k !== i) others = add(others, out[k]!);
  if (rest >= others) {
    for (let k = 0; k < n; k++) if (k !== i) out[k] = 0n;
    return out;
  }
  const before: Reserves = [...out];
  for (let k = 0; k < n; k++) {
    if (k !== i) out[k] = out[k]! - (mul(rest, before[k]!) / others);
  }
  let taken = 0n;
  for (let k = 0; k < n; k++) if (k !== i) taken = add(taken, before[k]! - out[k]!);
  rest -= taken;
  for (let k = 0; k < n; k++) {
    if (k !== i) {
      const take = rest < out[k]! ? rest : out[k]!;
      out[k] = out[k]! - take;
      rest -= take;
    }
  }
  return out;
}

/** Rust `lp_pool_resolved` (NEAR markets.rs:1333), saturating. */
export function lpPoolResolved(marketCredits: bigint, winningShares: bigint, creatorFees: bigint, creatorFeesClaimed: boolean): bigint {
  const reserved = satAdd(winningShares, creatorFeesClaimed ? 0n : creatorFees);
  return satSub(marketCredits, reserved);
}

/** Rust `lp_pool_cancelled` (NEAR markets.rs:1342), saturating. */
export function lpPoolCancelled(marketCredits: bigint, traderCollateral: bigint): bigint {
  return satSub(marketCredits, traderCollateral);
}

/**
 * `veiled_venue` market_ops.rs `lp_withdraw_split` (the founder LP tranche): what `lp` units of LP class `side` (0
 * regular, 1 founder: the creator's MKT_CREATE units) are paid out of `pool`. Every unit gets `lp × (pool − unpaid) /
 * totalLp`; a founder unit also `unpaid × lp / founderLp`, where `unpaid = min(creatorFees − creatorPaid, pool)`, or 0
 * when `founderLp` is 0 (a market created before the tranche: every unit shares the whole pool, as before).
 */
export function lpWithdrawSplit(
  m: { totalLp: bigint; founderLp: bigint; creatorFees: bigint; creatorPaid: bigint },
  side: number,
  lp: bigint,
  pool: bigint,
): { regular: bigint; extra: bigint } {
  const owed = m.founderLp > 0n ? satSub(m.creatorFees, m.creatorPaid) : 0n;
  const unpaid = owed < pool ? owed : pool;
  const regular = lpTokensOut(lp, m.totalLp, pool - unpaid);
  const extra = side === 1 && m.founderLp > 0n ? mul(unpaid, lp) / m.founderLp : 0n;
  return { regular, extra };
}

/** Rust `refund_pro_rata` (NEAR markets.rs:1299): q * collateral / outcome_shares, floored. */
export function refundProRata(q: bigint, collateral: bigint, outcomeShares: bigint): bigint {
  chk(q); chk(collateral); chk(outcomeShares);
  if (outcomeShares === 0n || q > outcomeShares) fail('Slippage');
  return mul(q, collateral) / outcomeShares;
}

/** Rust `refund_legacy` (NEAR markets.rs:1312). */
export function refundLegacy(q: bigint, traderCollateral: bigint, outstandingShares: bigint): bigint {
  chk(q); chk(traderCollateral); chk(outstandingShares);
  if (outstandingShares === 0n || q > outstandingShares) fail('Slippage');
  return mul(q, traderCollateral) / outstandingShares;
}

/** Rust `vote_winner` (NEAR math.rs:136): highest bond, ties to the lower outcome. Returns 1-based. */
export function voteWinner(bonds: Reserves, n: number): number {
  checkReserves(bonds);
  const eff = Math.min(Math.max(Math.trunc(n), 0), MAX_OUTCOMES);
  let best = 0;
  for (let k = 1; k < eff; k++) if (bonds[k]! > bonds[best]!) best = k;
  return best + 1;
}

/** Rust `buy` (NEAR act_buy): fees off the top, then fpmmBuy with what is left. */
export function buy(r: Reserves, n: number, outcome: number, amountIn: bigint, protocolBps: bigint, creatorBps: bigint): BuyOutcome {
  const fees = buyFeeSplit(amountIn, protocolBps, creatorBps);
  const b = fpmmBuy(r, n, outcome, fees.net);
  return { sharesOut: b.sharesOut, reserves: b.reserves, fees };
}

/** Rust `sell` (NEAR act_sell): sellMaxTokens, then all three fees off the released collateral. */
export function sell(
  r: Reserves, n: number, outcome: number, shares: bigint, minTokens: bigint,
  protocolBps: bigint, creatorBps: bigint, lpBps: bigint,
): SellOutcome {
  const s = sellMaxTokens(r, n, outcome, shares, minTokens);
  if (s.sharesUsed === 0n) fail('Slippage');
  const fees = sellFeeSplit(s.tokens, protocolBps, creatorBps, lpBps);
  return { sell: s, fees };
}

// Camel-case aliases matching the Rust snake_case public names, for callers transcribing Rust code.
// (No separate implementations: these are the same functions.)
export const fpmm_buy = fpmmBuy;
export const try_sell = trySell;
export const sell_max_tokens = sellMaxTokens;
export const add_liquidity = addLiquidity;
export const remove_liquidity = removeLiquidity;
export const collateral_after_sell = collateralAfterSell;
export const prices_bps = pricesBps;
export const vote_winner = voteWinner;
export const buy_fee_split = buyFeeSplit;
export const sell_fee_split = sellFeeSplit;
export const lp_pool_resolved = lpPoolResolved;
export const lp_pool_cancelled = lpPoolCancelled;
export const lp_tokens_out = lpTokensOut;
export const lp_withdraw_split = lpWithdrawSplit;
export const refund_pro_rata = refundProRata;
export const refund_legacy = refundLegacy;
