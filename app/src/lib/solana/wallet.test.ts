// The wallet balances the NEAR store reads: SOL in the 6-decimal unit its formatters use, mUSDC in micro units, both
// from GET /v1/wallet/:address/balances (not the RPC).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const served = vi.hoisted(() => ({ sol: '0', usdc: '0', usdc_account: true, calls: [] as string[] }));
vi.mock('./api', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api')>();
  return {
    ...real,
    createApi: () => ({
      walletBalances: async (address: string) => {
        served.calls.push(address);
        return { address, sol: served.sol, usdc: served.usdc, usdc_mint: 'mint', usdc_account: served.usdc_account, read_at: 0 };
      },
    }),
  };
});

import { fetchPublicBalance, fetchUsdcxPublicBalance, invalidatePublicBalances, LAMPORTS_PER_MICRO_SOL, readPublicBalances } from './wallet';
import { formatCredits } from '../utils';
import { USDC_MINT } from './config';

const OWNER = 'AQA4tV3bkDgnFWjb5ow8Xy9JqHDTiyRGnTWzZGTbiz8i';

describe('wallet balances', () => {
  beforeEach(() => {
    invalidatePublicBalances();
    served.calls = [];
  });

  it('reads SOL as micro-SOL (lamports / 1000), so formatCredits shows SOL', async () => {
    served.sol = '1500000000';
    const micro = await fetchPublicBalance(OWNER);
    expect(LAMPORTS_PER_MICRO_SOL).toBe(1000n);
    expect(micro).toBe(1_500_000n);
    expect(formatCredits(micro)).toBe('1.50');
  });

  it('reads mUSDC in micro units from the API, and 0 for a mint that is not the pool\'s', async () => {
    served.usdc = '3000000';
    expect(await fetchUsdcxPublicBalance(OWNER)).toBe(3_000_000n);
    expect(await fetchUsdcxPublicBalance(OWNER, USDC_MINT)).toBe(3_000_000n);
    expect(await fetchUsdcxPublicBalance(OWNER, 'test_usad_stablecoin.aleo')).toBe(0n);
  });

  it('asks the API once per wallet while the read is fresh, and again after invalidation', async () => {
    served.sol = '10';
    served.usdc = '20';
    const a = await readPublicBalances(OWNER);
    await readPublicBalances(OWNER);
    expect(a).toEqual({ lamports: 10n, usdc: 20n, usdcAccount: true });
    expect(served.calls).toEqual([OWNER]);
    invalidatePublicBalances(OWNER);
    await readPublicBalances(OWNER);
    expect(served.calls).toEqual([OWNER, OWNER]);
  });
});
