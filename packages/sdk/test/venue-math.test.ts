// Venue FPMM math twin vs the 2,400 differential vectors from veiled-fpmm (NEAR math.rs transcription),
// plus unit checks of the fee/ledger/refund/vote functions the vectors do not cover.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FpmmError, addLiquidity, buy, buyFeeSplit, collateralAfterSell, fee, fpmmBuy, lpPoolCancelled,
  lpPoolResolved, lpTokensOut, lpWithdrawSplit, pricesBps, refundLegacy, refundProRata, removeLiquidity, sell,
  sellFeeSplit, sellMaxTokens, trySell, voteWinner,
} from '../src/venue/math.js';

interface VecCase {
  fn: string; reserves: string[]; n: number; outcome?: number; amount?: string; shares?: string;
  minTokens?: string; totalLpShares?: string; expect: { ok?: string; error?: string };
}
const doc = JSON.parse(readFileSync(new URL('./vectors/venue-math.json', import.meta.url), 'utf8')) as { count: number; cases: VecCase[] };
const R = (c: VecCase): [bigint, bigint, bigint, bigint] => [BigInt(c.reserves[0]!), BigInt(c.reserves[1]!), BigInt(c.reserves[2]!), BigInt(c.reserves[3]!)];
const fmt = (r: readonly bigint[]) => `[${r.join(',')}]`;

describe('differential vectors (veiled-fpmm near_vectors.txt)', () => {
  it('all 2,400 cases match exactly', () => {
    expect(doc.count).toBe(2400);
    expect(doc.cases).toHaveLength(2400);
    let checked = 0;
    for (const [idx, c] of doc.cases.entries()) {
      let got: string;
      try {
        switch (c.fn) {
          case 'fpmm_buy': { const b = fpmmBuy(R(c), c.n, c.outcome!, BigInt(c.amount!)); got = `${b.sharesOut} ${fmt(b.reserves)}`; break; }
          case 'try_sell': { const s = trySell(R(c), c.n, c.outcome!, BigInt(c.amount!)); got = `${s.sharesNeeded} ${fmt(s.reserves)}`; break; }
          case 'sell_max_tokens': { const s = sellMaxTokens(R(c), c.n, c.outcome!, BigInt(c.shares!), BigInt(c.minTokens!)); got = `${s.tokens} ${s.sharesUsed} ${fmt(s.reserves)}`; break; }
          case 'add_liquidity': { const l = addLiquidity(R(c), c.n, BigInt(c.totalLpShares!), BigInt(c.amount!)); got = `${l.lpShares} ${fmt(l.reserves)}`; break; }
          case 'collateral_after_sell': got = fmt(collateralAfterSell(R(c), c.n, c.outcome!, BigInt(c.amount!))); break;
          case 'prices_bps': got = pricesBps(R(c), c.n).join(','); break;
          default: throw new Error(`unknown fn ${c.fn}`);
        }
      } catch (e) {
        if (!(e instanceof FpmmError)) throw e;
        expect(c.expect.error, `case ${idx} (${c.fn})`).toBe(e.code);
        checked++;
        continue;
      }
      expect(c.expect.ok, `case ${idx} (${c.fn})`).toBe(got);
      checked++;
    }
    expect(checked).toBe(2400);
  });
});

describe('fees, ledger, refunds, vote (not in the vectors)', () => {
  it('fee splits floor like NEAR', () => {
    expect(fee(10_000n, 50n)).toBe(50n);
    expect(buyFeeSplit(1_000_000n, 50n, 50n)).toEqual({ protocol: 5_000n, creator: 5_000n, lp: 0n, net: 990_000n });
    expect(sellFeeSplit(1_000_000n, 50n, 50n, 100n)).toEqual({ protocol: 5_000n, creator: 5_000n, lp: 10_000n, net: 980_000n });
    expect(() => buyFeeSplit(1_000n, 600n, 401n)).toThrowError(expect.objectContaining({ code: 'FeeTooHigh' }));
    expect(() => sellFeeSplit(1_000n, 500n, 500n, 1n)).toThrowError(expect.objectContaining({ code: 'FeeTooHigh' }));
  });

  it('buy/sell combine fees and pool math', () => {
    const b = buy([10_000n, 10_000n, 0n, 0n], 2, 1, 1_000n, 0n, 0n);
    expect(b).toMatchObject({ sharesOut: 1910n, reserves: [9_090n, 11_000n, 0n, 0n] });
    const s = sell([10_000n, 10_000n, 0n, 0n], 2, 1, 1_000n, 0n, 50n, 50n, 100n);
    expect(s.sell.tokens).toBeGreaterThan(0n);
    expect(s.fees.net).toBe(s.sell.tokens - s.fees.protocol - s.fees.creator - s.fees.lp);
    expect(() => sell([10_000n, 10_000n, 0n, 0n], 2, 5, 1n, 0n, 0n, 0n, 0n)).toThrowError(expect.objectContaining({ code: 'BadOutcome' }));
  });

  it('liquidity removal, LP pools and refunds', () => {
    expect(removeLiquidity(50n, 100n, 1_000n)).toBe(500n);
    expect(lpTokensOut(50n, 100n, 1_000n)).toBe(500n);
    expect(() => removeLiquidity(1n, 0n, 1n)).toThrowError(expect.objectContaining({ code: 'EmptyPool' }));
    expect(lpPoolResolved(1_000n, 300n, 100n, false)).toBe(600n);
    expect(lpPoolResolved(1_000n, 300n, 100n, true)).toBe(700n);
    expect(lpPoolCancelled(1_000n, 300n)).toBe(700n);
    expect(refundProRata(50n, 1_000n, 100n)).toBe(500n);
    expect(refundLegacy(50n, 1_000n, 100n)).toBe(500n);
    expect(() => refundProRata(101n, 1_000n, 100n)).toThrowError(expect.objectContaining({ code: 'Slippage' }));
  });

  it('lp_withdraw_split: the founder LP tranche (veiled_venue market_ops.rs)', () => {
    // 300 units, 200 of them founder units; 7 of creator fee unpaid; a pool of 1,000.
    const m = { totalLp: 300n, founderLp: 200n, creatorFees: 10n, creatorPaid: 3n };
    // Every unit shares the pool less the unpaid fee; a founder unit also takes 7 × lp / 200, floored.
    expect(lpWithdrawSplit(m, 0, 100n, 1_000n)).toEqual({ regular: 331n, extra: 0n });
    expect(lpWithdrawSplit(m, 1, 100n, 1_000n)).toEqual({ regular: 331n, extra: 3n });
    // The last founder units take all of what is unpaid.
    expect(lpWithdrawSplit({ ...m, totalLp: 100n, founderLp: 100n, creatorPaid: 6n }, 1, 100n, 1_000n)).toEqual({ regular: 996n, extra: 4n });
    // A market from before the tranche (founder_lp 0): the whole pool, no fee set aside, nothing extra.
    expect(lpWithdrawSplit({ ...m, founderLp: 0n }, 0, 100n, 1_000n)).toEqual({ regular: 333n, extra: 0n });
    expect(lpWithdrawSplit({ ...m, founderLp: 0n }, 1, 100n, 1_000n)).toEqual({ regular: 333n, extra: 0n });
    // The unpaid fee never exceeds the pool (a cancelled market whose LPs lost the rest).
    expect(lpWithdrawSplit(m, 1, 200n, 5n)).toEqual({ regular: 0n, extra: 5n });
    expect(() => lpWithdrawSplit({ ...m, totalLp: 0n }, 0, 1n, 1n)).toThrowError(expect.objectContaining({ code: 'EmptyPool' }));
  });

  it('vote_winner: highest bond, ties to the lower outcome', () => {
    expect(voteWinner([5n, 5n, 3n, 0n], 3)).toBe(1);
    expect(voteWinner([1n, 9n, 9n, 0n], 3)).toBe(2);
    expect(voteWinner([1n, 2n, 3n, 4n], 4)).toBe(4);
  });
});
