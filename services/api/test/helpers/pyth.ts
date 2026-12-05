// PriceUpdateV2 account bytes for tests (Full, 134 bytes as allocated on chain), built independently of
// src/venue/pyth.ts, and an RPC that serves one such account.
import { PublicKey } from '@solana/web3.js';
import { vi } from 'vitest';
import { PYTH_SOL_USD_ACCOUNT, PYTH_SOL_USD_FEED_ID } from '../../src/relayer/sol-price.js';
import { PYTH_RECEIVER } from '../../src/venue/program.js';
import { PYTH_PRICE_UPDATE_DISCRIMINATOR } from '../../src/venue/pyth.js';

export function priceUpdate(p: { price: bigint; publishTime: number; expo?: number; feedId?: string }): Buffer {
  const out = Buffer.alloc(134);
  out.set(PYTH_PRICE_UPDATE_DISCRIMINATOR, 0);
  out[40] = 1;
  Buffer.from(p.feedId ?? PYTH_SOL_USD_FEED_ID, 'hex').copy(out, 41);
  out.writeBigInt64LE(p.price, 73);
  out.writeBigUInt64LE(4_000_000n, 81);
  out.writeInt32LE(p.expo ?? -8, 89);
  out.writeBigInt64LE(BigInt(p.publishTime), 93);
  out.writeBigInt64LE(BigInt(p.publishTime - 1), 101);
  return out;
}

/** An RPC holding the SOL/USD account: `data` null = missing, an Error = the read fails. `reads` counts reads. */
export function pythChain(data: Buffer | null | Error, owner = PYTH_RECEIVER) {
  const env = { data, owner, reads: 0 };
  const rpc = {
    getAccountInfo: vi.fn(async (k: PublicKey) => {
      env.reads++;
      if (k.toBase58() !== PYTH_SOL_USD_ACCOUNT) throw new Error(`unexpected account ${k.toBase58()}`);
      if (env.data instanceof Error) throw env.data;
      return env.data ? { owner: new PublicKey(env.owner), data: env.data, lamports: 1, executable: false } : null;
    }),
  };
  return { env, rpc };
}
