// The wallet balances the NEAR store reads: SOL in the 6-decimal unit its formatters use, mUSDC in micro units. Both
// come from the Solana RPC, read by this browser: the wallet's address is never sent to the Veiled API for a balance
// (the operator's server would see it next to the IP that later relays private actions).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const served = vi.hoisted(() => ({
  lamports: 0,
  /** Raw amounts of the wallet's token accounts of the pool's mint. */
  accounts: [] as string[],
  rpcCalls: [] as { url: string; method: string; params: unknown[] }[],
  apiCalls: [] as string[],
}));
vi.mock('./rpc', async (importOriginal) => {
  const real = await importOriginal<typeof import('./rpc')>();
  return {
    ...real,
    rpc: async (opts: { url: string }, method: string, params: unknown[]) => {
      served.rpcCalls.push({ url: opts.url, method, params });
      if (method === 'getBalance') return { value: served.lamports };
      if (method === 'getTokenAccountsByOwner') {
        return { value: served.accounts.map((amount) => ({ account: { data: { parsed: { info: { tokenAmount: { amount } } } } } })) };
      }
      throw new Error(`unexpected RPC method ${method}`);
    },
  };
});
vi.mock('./api', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api')>();
  return {
    ...real,
    createApi: () => ({
      walletBalances: async (address: string) => {
        served.apiCalls.push(address);
        return { address, sol: '777', usdc: '777', usdc_mint: 'mint', usdc_account: true, read_at: 0 };
      },
    }),
  };
});

import { fetchPublicBalance, fetchUsdcxPublicBalance, invalidatePublicBalances, LAMPORTS_PER_MICRO_SOL, readPublicBalances } from './wallet';
import { formatCredits } from '../utils';
import { RPC_URL, USDC_MINT } from './config';

const OWNER = 'AQA4tV3bkDgnFWjb5ow8Xy9JqHDTiyRGnTWzZGTbiz8i';

describe('wallet balances', () => {
  beforeEach(() => {
    invalidatePublicBalances();
    served.lamports = 0;
    served.accounts = [];
    served.rpcCalls = [];
    served.apiCalls = [];
  });

  it('reads SOL as micro-SOL (lamports / 1000), so formatCredits shows SOL', async () => {
    served.lamports = 1_500_000_000;
    const micro = await fetchPublicBalance(OWNER);
    expect(LAMPORTS_PER_MICRO_SOL).toBe(1000n);
    expect(micro).toBe(1_500_000n);
    expect(formatCredits(micro)).toBe('1.50');
  });

  it('reads mUSDC in micro units over every token account of the mint, and 0 for a mint that is not the pool\'s', async () => {
    served.accounts = ['2000000', '1000000'];
    expect(await fetchUsdcxPublicBalance(OWNER)).toBe(3_000_000n);
    expect(await fetchUsdcxPublicBalance(OWNER, USDC_MINT)).toBe(3_000_000n);
    expect(await fetchUsdcxPublicBalance(OWNER, 'test_usad_stablecoin.aleo')).toBe(0n);
  });

  it('says when the wallet has no token account of the mint yet', async () => {
    served.lamports = 5;
    expect(await readPublicBalances(OWNER)).toEqual({ lamports: 5n, usdc: 0n, usdcAccount: false });
  });

  it('asks the Solana RPC, not the Veiled API: the address goes to no server of ours', async () => {
    served.lamports = 10;
    served.accounts = ['20'];
    expect(await readPublicBalances(OWNER)).toEqual({ lamports: 10n, usdc: 20n, usdcAccount: true });
    expect(served.apiCalls).toEqual([]);
    expect(served.rpcCalls.map((c) => c.method).sort()).toEqual(['getBalance', 'getTokenAccountsByOwner']);
    expect(served.rpcCalls.every((c) => c.url === RPC_URL)).toBe(true);
    const tokens = served.rpcCalls.find((c) => c.method === 'getTokenAccountsByOwner')!;
    expect(tokens.params.slice(0, 2)).toEqual([OWNER, { mint: USDC_MINT }]);
  });

  it('asks once per wallet while the read is fresh, and again after invalidation', async () => {
    await readPublicBalances(OWNER);
    await readPublicBalances(OWNER);
    expect(served.rpcCalls).toHaveLength(2);
    invalidatePublicBalances(OWNER);
    await readPublicBalances(OWNER);
    expect(served.rpcCalls).toHaveLength(4);
  });
});
