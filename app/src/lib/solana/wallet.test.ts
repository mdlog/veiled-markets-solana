// The wallet balances the NEAR store reads: SOL in the 6-decimal unit its formatters use, mUSDC in micro units.
import { describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ lamports: 0, tokenAmounts: [] as string[] }));
vi.mock('@solana/web3.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@solana/web3.js')>();
  class Connection {
    getBalance = async () => rpc.lamports;
    getParsedTokenAccountsByOwner = async () => ({
      value: rpc.tokenAmounts.map((amount) => ({ account: { data: { parsed: { info: { tokenAmount: { amount } } } } } })),
    });
  }
  return { ...real, Connection };
});

import { fetchPublicBalance, fetchUsdcxPublicBalance, LAMPORTS_PER_MICRO_SOL } from './wallet';
import { formatCredits } from '../utils';

const OWNER = 'AQA4tV3bkDgnFWjb5ow8Xy9JqHDTiyRGnTWzZGTbiz8i';

describe('wallet balances', () => {
  it('reads SOL as micro-SOL (lamports / 1000), so formatCredits shows SOL', async () => {
    rpc.lamports = 1_500_000_000;
    const micro = await fetchPublicBalance(OWNER);
    expect(LAMPORTS_PER_MICRO_SOL).toBe(1000n);
    expect(micro).toBe(1_500_000n);
    expect(formatCredits(micro)).toBe('1.50');
  });

  it('sums the mUSDC token accounts in micro units, and reads 0 without one', async () => {
    rpc.tokenAmounts = ['2500000', '500000'];
    expect(await fetchUsdcxPublicBalance(OWNER)).toBe(3_000_000n);
    rpc.tokenAmounts = [];
    expect(await fetchUsdcxPublicBalance(OWNER)).toBe(0n);
  });
});
