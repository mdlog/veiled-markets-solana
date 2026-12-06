// The turbo rounds' two oracles, as the venue program tells them apart: by the owner of the price account. The Pyth
// receiver owns `PriceUpdateV2` accounts (venue/pyth.ts), the Chainlink store owns `Transmissions` accounts
// (venue/chainlink.ts). A Chainlink TurboFeed's `feed_id` is its price account's own 32 bytes, so a feed (and a round,
// which copies price_account and feed_id at open) is classified without reading anything.
import type { PublicKey } from '@solana/web3.js';
import { CHAINLINK_STORE, ChainlinkParseError, isChainlinkFeed, parseTransmissions } from './chainlink.js';
import { PYTH_RECEIVER } from './program.js';
import { parsePriceUpdate, PythParseError } from './pyth.js';

export type OracleName = 'pyth' | 'chainlink';

/** The latest price of a turbo price account, whichever oracle owns it (the venue's view of it). */
export interface OraclePrice {
  oracle: OracleName;
  price: bigint;
  /** Chainlink: 0. */
  conf: bigint;
  /** Chainlink: −decimals. */
  expo: number;
  /** Unix seconds (Chainlink: the transmission's timestamp). */
  publishTime: number;
  /** Pyth: the guardian verification level (the venue refuses Partial); Chainlink: null. */
  verification: 'full' | 'partial' | null;
}

/** The latest price of a turbo price account, or why there is none. */
export type PriceRead = { ok: true; price: OraclePrice } | { ok: false; reason: 'missing' | 'unknown_oracle' | 'unparsable' };

/** 'chainlink' iff `feedId` is the 32 bytes of `priceAccount`, else 'pyth'. */
export function oracleOf(feedId: string, priceAccount: string | PublicKey): OracleName {
  return isChainlinkFeed(feedId, priceAccount) ? 'chainlink' : 'pyth';
}

/** The owner of a price account → its oracle, or null when it is neither. */
export function oracleOfOwner(owner: string): OracleName | null {
  return owner === PYTH_RECEIVER ? 'pyth' : owner === CHAINLINK_STORE ? 'chainlink' : null;
}

/** Reads a price account's latest price by its owner (null info = no account). */
export function readOraclePrice(info: { owner: PublicKey; data: Uint8Array } | null): PriceRead {
  if (!info) return { ok: false, reason: 'missing' };
  const oracle = oracleOfOwner(info.owner.toBase58());
  if (!oracle) return { ok: false, reason: 'unknown_oracle' };
  const data = Uint8Array.from(info.data);
  try {
    if (oracle === 'pyth') {
      const p = parsePriceUpdate(data);
      return { ok: true, price: { oracle, price: p.price, conf: p.conf, expo: p.expo, publishTime: p.publishTime, verification: p.verification } };
    }
    const c = parseTransmissions(data);
    return { ok: true, price: { oracle, price: c.answer, conf: 0n, expo: -c.decimals, publishTime: c.timestamp, verification: null } };
  } catch (e) {
    if (e instanceof PythParseError || e instanceof ChainlinkParseError) return { ok: false, reason: 'unparsable' };
    throw e;
  }
}
