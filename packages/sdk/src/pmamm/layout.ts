// Decoder for the pm-AMM `Market` account. Pure: bytes in, plain values out (pubkeys as base58 strings, integers as
// bigint), so the result serializes to JSON without a web3.js PublicKey and works with any copy of web3.js.
import { PublicKey } from '@solana/web3.js';
import { MARKET_ACCOUNT_SIZE, MARKET_DISCRIMINATOR, MARKET_OFFSETS as O } from './constants.js';

export interface PmAmmMarket {
  /** Market PDA (base58). Filled by the reader; `decodeMarket` sets it from its argument. */
  address: string;
  authority: string;
  marketId: bigint;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  startTs: number;
  endTs: number;
  /** I80F48 raw values (divide by 2^48). */
  lZero: bigint;
  reserveYes: bigint;
  reserveNo: bigint;
  lastAccrualTs: number;
  totalLpShares: bigint;
  resolved: boolean;
  /** 0 = unresolved, 1 = YES, 2 = NO. */
  winningSide: number;
  name: string;
  initialPriceBps: number;
  /** Multi-outcome group this market is a leg of, or null for a standalone binary market. */
  group: string | null;
}

const DEFAULT_PUBKEY = '11111111111111111111111111111111';

function key(d: Uint8Array, off: number): string {
  return new PublicKey(d.subarray(off, off + 32)).toBase58();
}

function u64(d: Uint8Array, off: number): bigint {
  return new DataView(d.buffer, d.byteOffset + off, 8).getBigUint64(0, true);
}

function i64(d: Uint8Array, off: number): number {
  return Number(new DataView(d.buffer, d.byteOffset + off, 8).getBigInt64(0, true));
}

function u128(d: Uint8Array, off: number): bigint {
  return u64(d, off) | (u64(d, off + 8) << 64n);
}

function u16(d: Uint8Array, off: number): number {
  return new DataView(d.buffer, d.byteOffset + off, 2).getUint16(0, true);
}

/** True when `data` is a current-layout pm-AMM market account. */
export function isMarketAccount(data: Uint8Array): boolean {
  if (data.length !== MARKET_ACCOUNT_SIZE) return false;
  for (let i = 0; i < 8; i++) if (data[i] !== MARKET_DISCRIMINATOR[i]) return false;
  return true;
}

/** Decodes a `Market` account; throws on a wrong discriminator or size. */
export function decodeMarket(address: string, data: Uint8Array): PmAmmMarket {
  if (!isMarketAccount(data)) throw new Error(`not a pm-AMM market account: ${address}`);
  const rawName = data.subarray(O.name, O.name + 64);
  let end = rawName.indexOf(0);
  if (end < 0) end = 64;
  const group = key(data, O.group);
  return {
    address,
    authority: key(data, O.authority),
    marketId: u64(data, O.marketId),
    collateralMint: key(data, O.collateralMint),
    yesMint: key(data, O.yesMint),
    noMint: key(data, O.noMint),
    vault: key(data, O.vault),
    startTs: i64(data, O.startTs),
    endTs: i64(data, O.endTs),
    lZero: u128(data, O.lZero),
    reserveYes: u128(data, O.reserveYes),
    reserveNo: u128(data, O.reserveNo),
    lastAccrualTs: i64(data, O.lastAccrualTs),
    totalLpShares: u128(data, O.totalLpShares),
    resolved: data[O.resolved] !== 0,
    winningSide: data[O.winningSide],
    name: new TextDecoder('utf-8', { fatal: false }).decode(rawName.subarray(0, end)),
    initialPriceBps: u16(data, O.initialPriceBps),
    group: group === DEFAULT_PUBKEY ? null : group,
  };
}
