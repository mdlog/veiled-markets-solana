// Opening a venue market at a forecast (src/venue/opening.ts): the planned buys, replayed through the program's twin
// (math.buy), land on the target; the venue's per-buy cap splits them; extreme targets are clamped.
import { describe, expect, it } from 'vitest';
import { type Reserves, buy, pricesBps } from '../src/venue/math.js';
import { clampTarget, planOpeningBuys } from '../src/venue/opening.js';

const FEES = { protocolBps: 50n, creatorBps: 50n };
const L = 50_000_000n; // 50 mUSDC per outcome, as the devnet demo markets
const fresh = (n: number): Reserves => [0, 1, 2, 3].map((k) => (k < n ? L : 0n)) as Reserves;

function replay(r: Reserves, n: number, buys: { outcome: number; amountIn: bigint }[]): Reserves {
  let cur = r;
  for (const b of buys) cur = buy(cur, n, b.outcome, b.amountIn, FEES.protocolBps, FEES.creatorBps).reserves;
  return cur;
}

describe('clampTarget', () => {
  it('normalises any scale to bps summing to 10,000', () => {
    expect(clampTarget([62, 38])).toEqual([6200, 3800]);
    expect(clampTarget([1, 1, 1])).toEqual([3334, 3333, 3333]);
  });
  it('raises a tiny probability to the floor and takes it from the others in proportion', () => {
    const t = clampTarget([97, 2, 1], 500);
    expect(t.reduce((a, b) => a + b, 0)).toBe(10_000);
    expect(t[1]).toBe(500);
    expect(t[2]).toBe(500);
    expect(t[0]).toBe(9000);
  });
  it('refuses bad input', () => {
    expect(() => clampTarget([1])).toThrow();
    expect(() => clampTarget([0, 0])).toThrow();
    expect(() => clampTarget([50, Number.NaN])).toThrow();
    expect(() => clampTarget([50, 50], 5000)).toThrow();
  });
});

describe('planOpeningBuys', () => {
  it('opens a binary market at 70 % with one buy of Yes, and replaying it gives the planned prices', () => {
    const p = planOpeningBuys(fresh(2), 2, [7000, 3000], FEES);
    expect(p.reached).toBe(true);
    expect(p.buys).toHaveLength(1);
    expect(p.buys[0]!.outcome).toBe(1);
    // (L + a)^2 / (L^2 + (L + a)^2) = 0.7 → a ≈ 0.5275 L, plus the 1 % buy fee.
    expect(Number(p.spend) / 1e6).toBeGreaterThan(26);
    expect(Number(p.spend) / 1e6).toBeLessThan(27.2);
    const after = pricesBps(replay(fresh(2), 2, p.buys), 2).map(Number);
    expect(after).toEqual(p.prices);
    expect(Math.abs(after[0]! - 7000)).toBeLessThanOrEqual(50);
  });

  it('buys No when the forecast is below the opening 50 %', () => {
    const p = planOpeningBuys(fresh(2), 2, [3500, 6500], FEES);
    expect(p.reached).toBe(true);
    expect(p.buys.every((b) => b.outcome === 2)).toBe(true);
  });

  it('plans nothing when the market already sits at the target', () => {
    const p = planOpeningBuys(fresh(2), 2, [5020, 4980], FEES);
    expect(p.buys).toEqual([]);
    expect(p.spend).toBe(0n);
    expect(p.reached).toBe(true);
  });

  it('splits the move under the venue cap (max_buy_bps 2,000 of the reserves): no buy exceeds it', () => {
    const p = planOpeningBuys(fresh(2), 2, [7000, 3000], { ...FEES, maxBuyBps: 2000 });
    expect(p.reached).toBe(true);
    expect(p.buys.length).toBeGreaterThan(1);
    let r = fresh(2);
    for (const b of p.buys) {
      const cap = ((r[0] + r[1]) * 2000n) / 10_000n;
      expect(b.amountIn).toBeLessThanOrEqual(cap);
      r = buy(r, 2, b.outcome, b.amountIn, FEES.protocolBps, FEES.creatorBps).reserves;
    }
    expect(pricesBps(r, 2).map(Number)).toEqual(p.prices);
  });

  it('reaches a 3-outcome and a 4-outcome target within the tolerance', () => {
    for (const [n, t] of [[3, [6000, 3000, 1000]], [4, [4000, 3000, 2000, 1000]]] as const) {
      const p = planOpeningBuys(fresh(n), n, t, { ...FEES, maxBuyBps: 2000 });
      expect(p.reached).toBe(true);
      const after = pricesBps(replay(fresh(n), n, p.buys), n).map(Number);
      after.forEach((x, i) => expect(Math.abs(x - t[i]!)).toBeLessThanOrEqual(50));
    }
  });

  it('stops at the spend cap and says the target was not reached', () => {
    const p = planOpeningBuys(fresh(2), 2, [9000, 1000], { ...FEES, maxSpend: 20_000_000n });
    expect(p.reached).toBe(false);
    expect(p.spend).toBeLessThanOrEqual(20_000_000n);
    expect(p.prices[0]!).toBeLessThan(9000);
    expect(p.prices[0]!).toBeGreaterThan(5000);
  });

  it('clamps an extreme forecast before planning', () => {
    const p = planOpeningBuys(fresh(2), 2, [10_000, 0], { ...FEES, minBps: 1000 });
    expect(p.target).toEqual([9000, 1000]);
    expect(p.reached).toBe(true);
  });

  it('reaches 300 random targets from random reserves (2 to 4 outcomes) under the venue cap, checked in the program twin', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    for (let c = 0; c < 300; c++) {
      const n = 2 + (c % 3);
      const r = [0, 1, 2, 3].map((k) => (k < n ? BigInt(Math.floor(20e6 + rnd() * 80e6)) : 0n)) as Reserves;
      const t = Array.from({ length: n }, () => 1 + rnd() * 9);
      const p = planOpeningBuys(r, n, t, { ...FEES, maxBuyBps: 2000, maxSpend: 10n ** 12n, maxBuys: 200 });
      const after = pricesBps(replay(r, n, p.buys), n).map(Number);
      expect(after, `case ${c}: n=${n} target=${p.target} got=${after}`).toEqual(p.prices);
      expect(p.reached, `case ${c}: n=${n} target=${p.target} got=${after}`).toBe(true);
    }
  });

  it('refuses a target of the wrong length', () => {
    expect(() => planOpeningBuys(fresh(2), 2, [5000, 3000, 2000], FEES)).toThrow();
  });
});
