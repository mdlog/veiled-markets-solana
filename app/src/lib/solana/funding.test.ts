// A private trade (venue buy, turbo bet, parlay buy) spends private notes only and never deposits on its own. Short of
// private USDC, the ticket offers a separate public deposit first when the wallet holds the difference, and says how
// much of each the user holds when it does not. The live case that prompted this: 996.8 mUSDC public, under 1 private.
import { describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({ readPublicBalances: vi.fn() }));
vi.mock('./wallet', () => wallet);

import { checkFunding, fundingFor, fundingText, FundingShortError, oneActionFunding } from './funding';

const USDC = 1_000_000n;

describe('fundingFor', () => {
  it('is ok when the private balance covers the trade (the wallet is not read)', () => {
    const f = fundingFor(2n * USDC, 5n * USDC, null);
    expect(f.status).toBe('ok');
    expect(f.shortfall).toBe(0n);
    expect(fundingText(f)).toBe('');
  });

  it('offers a deposit first when the wallet holds the shortfall: the smallest standard amount that covers it', () => {
    // 1 USDC buy plus a 0.01 relayer fee, 0.2 private, 996.8 public. A deposit of exactly the shortfall, followed by
    // the trade, would point at the wallet; 10 USDC looks like every other deposit of 10 USDC.
    const f = fundingFor(1_010_000n, 200_000n, 996_800_000n);
    expect(f.status).toBe('deposit-first');
    expect(f.shortfall).toBe(810_000n);
    expect(f.deposit).toBe(10n * USDC);
    const text = fundingText(f);
    expect(text).toContain('holds 0.20 USDC');
    expect(text).toContain('Your wallet holds 996.80 mUSDC (public)');
    expect(text).toContain('deposit 10.00 USDC first');
  });

  it('offers the next standard amount for a larger shortfall', () => {
    expect(fundingFor(20n * USDC, 5n * USDC, 50n * USDC).deposit).toBe(25n * USDC);
    expect(fundingFor(70n * USDC, 5n * USDC, 500n * USDC).deposit).toBe(100n * USDC);
  });

  it('rounds up to whole USDC when the wallet holds less than the standard amount, or none covers the shortfall', () => {
    expect(fundingFor(1_010_000n, 200_000n, 5n * USDC).deposit).toBe(USDC);
    expect(fundingFor(150_400_000n, 0n, 996n * USDC).deposit).toBe(151n * USDC);
  });

  it('never offers less than the minimum deposit', () => {
    expect(fundingFor(1_300_000n, 1_000_000n, 5n * USDC, 2n * USDC).deposit).toBe(2n * USDC);
    expect(fundingFor(1_300_000n, 1_000_000n, 500n * USDC, 20n * USDC).deposit).toBe(25n * USDC);
  });

  it('offers just the shortfall when the wallet holds it but not the rounded amount', () => {
    const f = fundingFor(2_300_000n, USDC, 1_400_000n);
    expect(f.status).toBe('deposit-first');
    expect(f.deposit).toBe(1_300_000n);
  });

  it('is short when the wallet cannot cover the shortfall, and says how much of each the user holds', () => {
    const f = fundingFor(5n * USDC, 200_000n, 500_000n);
    expect(f.status).toBe('short');
    expect(f.deposit).toBeNull();
    expect(fundingText(f)).toBe('Not enough USDC for this trade: it needs 5.00 USDC. You hold 0.20 USDC private and 0.50 mUSDC in your wallet (public).');
  });

  it('names the action it funds: a market create, not a trade', () => {
    const first = fundingFor(20n * USDC, 5n * USDC, 50n * USDC);
    expect(fundingText(first, 'mUSDC', 'creating this market')).toBe(
      'Creating this market spends 20.00 USDC from your private balance, which holds 5.00 USDC. Your wallet holds 50.00 mUSDC (public): deposit 25.00 USDC first, then come back to creating this market.',
    );
    const short = fundingFor(20n * USDC, 5n * USDC, 0n);
    expect(fundingText(short, 'mUSDC', 'creating this market')).toMatch(/^Not enough USDC for creating this market: it needs 20\.00 USDC\./);
  });

  it('is short when the wallet balance could not be read', () => {
    const f = fundingFor(5n * USDC, 0n, null);
    expect(f.status).toBe('short');
    expect(fundingText(f)).toContain('an unknown amount of mUSDC');
  });

  it('is short when the wallet holds the shortfall but less than the minimum deposit', () => {
    expect(fundingFor(1_300_000n, USDC, 400_000n, USDC).status).toBe('short');
  });

  it('FundingShortError carries the funding and its words', () => {
    const f = fundingFor(5n * USDC, 0n, 0n);
    const e = new FundingShortError(f);
    expect(e.funding).toBe(f);
    expect(e.message).toBe(fundingText(f));
  });
});

describe('checkFunding', () => {
  it('reads the public mUSDC of the connected wallet', async () => {
    wallet.readPublicBalances.mockResolvedValueOnce({ lamports: 1n, usdc: 996_800_000n, usdcAccount: true });
    const f = await checkFunding(1_010_000n, 200_000n, 'Wallet1111111111111111111111111111111111111');
    expect(wallet.readPublicBalances).toHaveBeenCalledWith('Wallet1111111111111111111111111111111111111');
    expect(f.status).toBe('deposit-first');
  });

  it('treats an unreadable wallet as unknown, not as empty', async () => {
    wallet.readPublicBalances.mockRejectedValueOnce(new Error('503'));
    const f = await checkFunding(USDC, 0n, 'Wallet1111111111111111111111111111111111111');
    expect(f.publicBalance).toBeNull();
    expect(f.status).toBe('short');
  });

  it('does not read anything without a wallet', async () => {
    wallet.readPublicBalances.mockClear();
    expect((await checkFunding(USDC, 0n, null)).status).toBe('short');
    expect(wallet.readPublicBalances).not.toHaveBeenCalled();
  });
});

// A market create is one private action, and a proof spends at most two notes of one tree. A balance spread over many
// small notes covers the total but not the action (the live case: "would need 5 private actions" after a day of tests).
describe('oneActionFunding', () => {
  const note = (amount: bigint, index: number, tree = 0) => ({ tree, index, kind: 1, asset: 1n, sub: 0, amount, status: 'unspent' });
  const five = [0, 1, 2, 3, 4].map((i) => note(5n * USDC, i));

  it('is ok when one action (two notes of one tree) covers it', () => {
    const f = oneActionFunding(20n * USDC, [note(30n * USDC, 0)], 0, 1000n * USDC);
    expect(f.status).toBe('ok');
    expect(f.spread).toBeUndefined();
  });

  it('sizes the deposit against the largest note when the balance is spread over small notes', () => {
    const f = oneActionFunding(20n * USDC, five, 0, 1000n * USDC);
    expect(f.status).toBe('deposit-first');
    // The deposit lands as one note in the active tree; the create then spends it with the largest note (5): 15 are
    // missing, and 25 is the smallest standard amount that covers them.
    expect(f.deposit).toBe(25n * USDC);
    expect(f.privateBalance).toBe(5n * USDC);
    expect(f.spread).toBe(25n * USDC);
    expect(fundingText(f, 'mUSDC', 'creating this market')).toBe(
      'Creating this market spends 20.00 USDC in one private action, which combines at most two notes. Your private balance holds 25.00 USDC, spread over smaller notes (the largest is 5.00 USDC). Your wallet holds 1,000.00 mUSDC (public): deposit 25.00 USDC first, then come back to creating this market.',
    );
  });

  it('ignores spent notes, other note kinds and notes in an older tree than the active one', () => {
    const notes = [
      { ...note(50n * USDC, 0), status: 'spent' },
      { ...note(50n * USDC, 1), kind: 6 },
      note(18n * USDC, 2, 0),
    ];
    // Tree 1 is the active one: a deposit there cannot pair with the note in tree 0.
    const f = oneActionFunding(20n * USDC, notes, 1, 1000n * USDC);
    expect(f.deposit).toBe(25n * USDC);
    expect(oneActionFunding(20n * USDC, notes, 0, 1000n * USDC).deposit).toBe(10n * USDC);
  });

  it('is short when the wallet cannot cover the deposit either', () => {
    const f = oneActionFunding(20n * USDC, five, 0, 3n * USDC);
    expect(f.status).toBe('short');
    expect(fundingText(f, 'mUSDC', 'creating this market')).toMatch(/^Not enough USDC in one place for creating this market/);
  });
});
