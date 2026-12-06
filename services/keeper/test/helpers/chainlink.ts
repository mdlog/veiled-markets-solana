// Builds Chainlink `Transmissions` account bytes for tests, independently of src/chainlink.ts (the layout is spelled
// out again here, after chainlink-solana's store program and the devnet captures in
// solana/crates/veiled-chainlink/fixtures/).
import { PublicKey } from '@solana/web3.js';

/** The chainlink-solana store program (owner of every Transmissions account). */
export const STORE = 'HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny';
/** Devnet Transmissions accounts. */
export const CL_SOL = '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR';
export const CL_BTC = '6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe';
export const CL_ETH = '669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P';
export const CL_LINK = 'HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv';

/** A Chainlink TurboFeed's feed_id: the price account's 32 bytes, as hex. */
export const clFeedId = (account: string): string => Buffer.from(new PublicKey(account).toBytes()).toString('hex');

export interface TransmissionSpec {
  /** Unix seconds (u32). */
  timestamp: number;
  answer?: bigint;
  slot?: bigint;
  decimals?: number;
  description?: string;
  version?: number;
  /** 0 = no round yet. */
  latestRoundId?: number;
  liveLength?: number;
  liveCursor?: number;
  /** Ring slots to fill besides the latest one (index → transmission). */
  others?: Array<{ index: number; timestamp: number; answer: bigint; slot?: bigint }>;
}

export function encodeTransmissions(t: TransmissionSpec): Uint8Array {
  const liveLength = t.liveLength ?? 1;
  const liveCursor = t.liveCursor ?? 0;
  const out = new Uint8Array(200 + liveLength * 48);
  const v = new DataView(out.buffer);
  out.set([0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75], 0);
  out[8] = t.version ?? 2;
  out[9] = 1; // FLAGGED, as every devnet feed
  out.fill(3, 10, 42); // owner
  out.fill(5, 74, 106); // writer
  out.set(Buffer.from(t.description ?? 'SOL / USD', 'utf8'), 106);
  out[138] = t.decimals ?? 8;
  v.setUint32(143, t.latestRoundId ?? 42_295_935, true);
  out[147] = 1; // granularity
  v.setUint32(148, liveLength, true);
  v.setUint32(152, liveCursor, true);
  const put = (index: number, timestamp: number, answer: bigint, slot: bigint) => {
    const o = 200 + index * 48;
    v.setBigUint64(o, slot, true);
    v.setUint32(o + 8, timestamp, true);
    v.setBigUint64(o + 16, BigInt.asUintN(64, answer), true);
    v.setBigUint64(o + 24, BigInt.asUintN(64, answer >> 64n), true);
  };
  for (const o of t.others ?? []) put(o.index, o.timestamp, o.answer, o.slot ?? 1n);
  if (liveLength > 0) put((liveCursor + liveLength - 1) % liveLength, t.timestamp, t.answer ?? 5_831_903_208n, t.slot ?? 530_023_696n);
  return out;
}
