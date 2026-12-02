// A stablecoin buy looks up the trader's private balance in the USDC slot (the one collateral Solana has).
//
// NEAR-origin: the same test checked two token slots; Solana has one, so the retired slot's case is gone.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOKEN } from './solana/config';

const spendableRecord = vi.fn(async (_token: number, _min: bigint) => 'record');
vi.mock('./solana/wallet-records', () => ({ spendableRecord }));

const { findTokenRecord } = await import('./private-stablecoin');

describe('findTokenRecord', () => {
  beforeEach(() => spendableRecord.mockClear());

  it('reads USDC from its slot', async () => {
    await findTokenRecord('USDCX', 100_000n);
    expect(spendableRecord).toHaveBeenCalledWith(TOKEN.USDCX, 100_000n);
    expect(TOKEN.USDCX).toBe(3);
  });
});
