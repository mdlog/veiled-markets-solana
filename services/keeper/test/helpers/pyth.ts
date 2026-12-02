// Builds `PriceUpdateV2` account bytes (134 bytes, as on chain) for tests, independently of src/pyth.ts.
import { PRICE_UPDATE_DISCRIMINATOR } from '../../src/pyth.js';

export const SOL_FEED_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
export const BTC_FEED_ID = 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';
export const ETH_FEED_ID = 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace';
export const SOL_PRICE_ACCOUNT = '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE';
export const BTC_PRICE_ACCOUNT = '4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo';

export interface PriceSpec {
  feedId?: string;
  price?: bigint;
  conf?: bigint;
  exponent?: number;
  publishTime: number;
  /** Partial verification with this many signatures; Full when absent. */
  partial?: number;
  postedSlot?: bigint;
}

export function encodePriceUpdate(p: PriceSpec): Uint8Array {
  const out = new Uint8Array(134);
  const v = new DataView(out.buffer);
  out.set(PRICE_UPDATE_DISCRIMINATOR, 0);
  out.fill(7, 8, 40); // write authority
  let m = 41;
  if (p.partial !== undefined) {
    out[40] = 0;
    out[41] = p.partial;
    m = 42;
  } else {
    out[40] = 1;
  }
  out.set(Buffer.from(p.feedId ?? SOL_FEED_ID, 'hex'), m);
  v.setBigInt64(m + 32, p.price ?? 7_220_847_169n, true);
  v.setBigUint64(m + 40, p.conf ?? 4_538_331n, true);
  v.setInt32(m + 48, p.exponent ?? -8, true);
  v.setBigInt64(m + 52, BigInt(p.publishTime), true);
  v.setBigInt64(m + 60, BigInt(p.publishTime - 1), true);
  v.setBigInt64(m + 68, p.price ?? 7_220_847_169n, true);
  v.setBigUint64(m + 76, p.conf ?? 4_538_331n, true);
  v.setBigUint64(m + 84, p.postedSlot ?? 528_650_744n, true);
  return out;
}
