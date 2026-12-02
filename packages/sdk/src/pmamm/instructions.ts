// Decoders for the pm-AMM instructions an indexer cares about (Anchor: 8-byte discriminator + Borsh args).
import { PM_AMM_IX, SWAP_DIRECTIONS, type SwapDirection } from './constants.js';

const eq8 = (a: Uint8Array, b: Uint8Array) => a.length >= 8 && b.every((x, i) => a[i] === x);

export interface DecodedSwap {
  direction: SwapDirection;
  amountIn: bigint;
  minOutput: bigint;
}

/** `swap(direction: SwapDirection, amount_in: u64, min_output: u64)`; null for any other instruction. */
export function decodeSwapInstruction(data: Uint8Array): DecodedSwap | null {
  if (data.length < 8 + 1 + 8 + 8 || !eq8(data, PM_AMM_IX.swap)) return null;
  const dir = SWAP_DIRECTIONS[data[8]];
  if (!dir) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.length);
  return { direction: dir, amountIn: v.getBigUint64(9, true), minOutput: v.getBigUint64(17, true) };
}

/** Account positions inside pm-AMM `swap` (IDL order). */
export const SWAP_ACCOUNTS = {
  signer: 0,
  market: 1,
  collateralMint: 2,
  yesMint: 3,
  noMint: 4,
  vault: 5,
  userCollateral: 6,
  userYes: 7,
  userNo: 8,
  daoUsdc: 9,
  creatorUsdc: 10,
  tokenProgram: 11,
} as const;
