// The liquidity panel's LP estimates under the founder tranche (market_ops.rs `lp_withdraw_split`), and its LP list
// (one entry per LP class: regular LP_ADD units, or the creator's founder units shown as Creator LP).
import { describe, expect, it } from 'vitest';
import type { NearMarket } from './chain';
import { addLiquidityOutlook, lpWithdrawAmount, unpaidCreatorFee } from './lp-math';
import { lpTokensOf } from './lp-records';
import type { Note } from './private';

const USDC = 1_000_000n;

/** A cancelled two-outcome market: 160 USDC of credits, 30 owed to traders, 150 LP units, 0.4 USDC creator fee. */
function cancelled(over: Partial<NearMarket> = {}): NearMarket {
  return {
    status: 4,
    num_outcomes: 2,
    tally: null,
    market_credits: String(160n * USDC),
    trader_collateral: String(30n * USDC),
    outcome_shares: ['0', '0', '0', '0'],
    reserves: [String(75n * USDC), String(75n * USDC), '0', '0'],
    total_lp_shares: String(150n * USDC),
    creator_fees: String(400_000n),
    creator_fees_claimed: true,
    founder_lp: String(100n * USDC),
    creator_paid: '0',
    ...over,
  } as NearMarket;
}

describe('LP withdraw estimate (founder tranche)', () => {
  it('pays the unpaid creator fee to the Creator LP alone', () => {
    const m = cancelled();
    const pool = 130n * USDC;
    expect(unpaidCreatorFee(m, pool)).toBe(400_000n);
    expect(lpWithdrawAmount(m, 50n * USDC, 0)).toBe((50n * USDC * (pool - 400_000n)) / (150n * USDC));
    expect(lpWithdrawAmount(m, 100n * USDC, 1)).toBe((100n * USDC * (pool - 400_000n)) / (150n * USDC) + 400_000n);
    // Half the founder units: half the fee.
    expect(lpWithdrawAmount(m, 50n * USDC, 1)).toBe((50n * USDC * (pool - 400_000n)) / (150n * USDC) + 200_000n);
  });

  it('keeps each class within its own units', () => {
    const m = cancelled();
    expect(lpWithdrawAmount(m, 50n * USDC + 1n, 0)).toBeNull();
    expect(lpWithdrawAmount(m, 100n * USDC + 1n, 1)).toBeNull();
  });

  it('counts only the fee not yet paid, and never more than the pool', () => {
    expect(unpaidCreatorFee(cancelled({ creator_paid: '150000' }), 130n * USDC)).toBe(250_000n);
    expect(unpaidCreatorFee(cancelled({ market_credits: String(30n * USDC + 100_000n) }), 100_000n)).toBe(100_000n);
  });

  it('prices every unit alike on a market from before the tranche, or one the API reports without it', () => {
    const pool = 130n * USDC;
    for (const m of [cancelled({ founder_lp: '0' }), cancelled({ founder_lp: undefined, creator_paid: undefined })]) {
      expect(unpaidCreatorFee(m, pool)).toBe(0n);
      expect(lpWithdrawAmount(m, 50n * USDC, 0)).toBe((50n * USDC * pool) / (150n * USDC));
      expect(lpWithdrawAmount(m, USDC, 1)).toBeNull();
    }
  });

  it('leaves the creator fee out of what added liquidity would withdraw', () => {
    const open = cancelled({ status: 1, trader_collateral: '0', outcome_shares: [String(20n * USDC), String(10n * USDC), '0', '0'] });
    const outlook = addLiquidityOutlook(open, 15n * USDC)!;
    const legacy = addLiquidityOutlook({ ...open, founder_lp: '0' }, 15n * USDC)!;
    expect(outlook.lpShares).toBe(15n * USDC);
    outlook.payoutIfWins.forEach((x, i) => expect(x).toBeLessThan(legacy.payoutIfWins[i]!));
  });
});

describe('LP list (one entry per class)', () => {
  const note = (sub: number, amount: bigint, commitment: bigint, status: Note['status'] = 'unspent', asset = 42n): Note =>
    ({ tree: 0, index: Number(commitment), commitment, kind: 3, asset, sub, amount, blinding: 1n, nullifier: 1n, status, minted: true, market: null }) as Note;

  it('groups the market LP notes by class, regular first, and drops spent and other markets', () => {
    const list = lpTokensOf(
      [note(1, 100n, 11n), note(0, 20n, 12n), note(0, 30n, 13n), note(0, 99n, 14n, 'spent'), note(0, 7n, 15n, 'unspent', 43n), { ...note(0, 5n, 16n), kind: 6 } as Note],
      '42',
      'wallet',
    );
    expect(list.map((t) => [t.lpClass, t.lpShares])).toEqual([[0, 50n], [1, 100n]]);
    // The record names the class's largest note: the executor finds its class from it and spends the whole class.
    expect(list[0]!.lpNonce).toBe('13');
    expect(list[1]!.plaintext).toContain('_nonce: 11group.public');
  });
});
