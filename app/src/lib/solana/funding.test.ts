// A private trade (venue buy, turbo bet, parlay buy) spends private notes only and never deposits on its own. Short of
// private USDC, the ticket offers a separate public deposit first when the wallet holds the difference, and says how
// much of each the user holds when it does not. The live case that prompted this: 996.8 mUSDC public, under 1 private.
import { describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({ readPublicBalances: vi.fn() }));
vi.mock('./wallet', () => wallet);

import { checkFunding, fundingFor, fundingText, FundingShortError } from './funding';

const USDC = 1_000_000n;

describe('fundingFor', () => {
  it('is ok when the private balance covers the trade (the wallet is not read)', () => {
    const f = fundingFor(2n * USDC, 5n * USDC, null);
    expect(f.status).toBe('ok');
    expect(f.shortfall).toBe(0n);
    expect(fundingText(f)).toBe('');
  });

  it('offers a deposit first when the wallet holds the shortfall, rounded up to whole USDC', () => {
    // 1 USDC buy plus a 0.01 relayer fee, 0.2 private, 996.8 public.
    const f = fundingFor(1_010_000n, 200_000n, 996_800_000n);
    expect(f.status).toBe('deposit-first');
    expect(f.shortfall).toBe(810_000n);
    expect(f.deposit).toBe(USDC);
    const text = fundingText(f);
    expect(text).toContain('holds 0.20 USDC');
    expect(text).toContain('Your wallet holds 996.80 mUSDC (public)');
    expect(text).toContain('deposit 1.00 USDC first');
  });

  it('never offers less than the minimum deposit', () => {
    expect(fundingFor(1_300_000n, 1_000_000n, 50n * USDC, 2n * USDC).deposit).toBe(2n * USDC);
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
      'Creating this market spends 20.00 USDC from your private balance, which holds 5.00 USDC. Your wallet holds 50.00 mUSDC (public): deposit 15.00 USDC first, then come back to creating this market.',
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
  it('reads the public mUSDC through /v1/wallet/:address/balances', async () => {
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
