// Which oracle prices a turbo feed or round, and what the turbo pages need to say about it.
//
// veiled_venue reads a round's price from the price account its feed names, and picks the oracle by that account's
// owner: the Pyth receiver (a PriceUpdateV2) or the Chainlink store program (a `Transmissions` account). Turbo ran on
// Pyth until 6 Dec 2026 and on Chainlink Data Feeds from then on; a round keeps the oracle it opened with, so a
// round opened before the switch still settles and verifies on Pyth.
//
// The API names it (`oracle` on each feed of /v1/venue/turbo/feeds and on each round view). An older API leaves it
// out; then it is derived the way the keeper does: a Chainlink feed's `feed_id` is the hex of its price account's own
// 32 bytes, while a Pyth feed id is Pyth's id, which no account address equals.
import type { TurboRound } from '@veiled/sdk/api/types';
import { decodeBase58 } from './base58';
import { RPC_URL } from './config';
import { fromBase64, toHex } from './hex';
import { rpc } from './rpc';

export type TurboOracle = 'pyth' | 'chainlink';

/** A round view with the API's `oracle` (absent from an older API: use turboOracle). */
export type TurboRoundView = TurboRound & { oracle?: TurboOracle };

/** Owner of every Pyth PriceUpdateV2 account (the Pyth receiver program). */
export const PYTH_RECEIVER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
/** Owner of every Chainlink `Transmissions` account (the chainlink-solana store program, devnet and mainnet). */
export const CHAINLINK_STORE = 'HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny';
/** Chainlink Data Feeds on Solana: the docs page and the feed address list. */
export const CHAINLINK_DOCS_URL = 'https://docs.chain.link/data-feeds/solana';
export const CHAINLINK_FEEDS_URL = 'https://docs.chain.link/data-feeds/price-feeds/addresses?network=solana';
/** The day turbo moved from Pyth to Chainlink (rounds opened before it are Pyth rounds). */
export const CHAINLINK_SWITCH_DATE = '6 Dec 2026';

/** The Chainlink feed accounts turbo reads on devnet (Chainlink's Solana devnet feed list). */
export const CHAINLINK_DEVNET_FEEDS: Readonly<Record<string, string>> = {
  SOL: '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR',
  BTC: '6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe',
  ETH: '669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P',
  LINK: 'HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv',
};

/** Seconds a round's open price may be old when the round opens (the program's BASELINE_MAX_AGE). */
export const OPEN_PRICE_MAX_AGE = 60;

/** Anything that names a price account and a feed id: a turbo feed or a round view, with the API's `oracle` if any. */
export interface OracleSource {
  oracle?: string | null;
  price_account: string;
  feed_id: string;
}

/** True when `feedId` (64 hex, with or without 0x) is the hex of `priceAccount`'s 32 bytes: a Chainlink feed. */
export function isChainlinkFeed(feedId: string, priceAccount: string): boolean {
  const id = feedId.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(id)) return false;
  try {
    const bytes = decodeBase58(priceAccount);
    return bytes.length === 32 && toHex(bytes) === id;
  } catch {
    return false;
  }
}

/** The oracle of a feed or round: the API's `oracle` when it sends one, else derived from its feed id. */
export function turboOracle(x: OracleSource): TurboOracle {
  if (x.oracle === 'pyth' || x.oracle === 'chainlink') return x.oracle;
  return isChainlinkFeed(x.feed_id, x.price_account) ? 'chainlink' : 'pyth';
}

/** The oracle's name as the pages print it. */
export const oracleName = (o: TurboOracle): string => (o === 'chainlink' ? 'Chainlink' : 'Pyth');

/** "Chainlink", "Pyth", or "Chainlink and Pyth" for a set of feeds (each name once, Chainlink first). */
export function oraclesName(list: readonly TurboOracle[]): string {
  const names = (['chainlink', 'pyth'] as const).filter((o) => list.includes(o)).map(oracleName);
  return names.length ? names.join(' and ') : 'Chainlink';
}

// ------------------------------------------------------------------ symbols

/** The order the turbo pages list symbols in; any other symbol follows, in the order it came. */
export const TURBO_SYMBOL_ORDER: readonly string[] = ['SOL', 'BTC', 'ETH', 'LINK'];

/** `symbols` in TURBO_SYMBOL_ORDER first, then the rest in their own order, each once (upper case). */
export function orderTurboSymbols(symbols: readonly string[]): string[] {
  const seen = [...new Set(symbols.map((s) => s.toUpperCase()))];
  const known = TURBO_SYMBOL_ORDER.filter((s) => seen.includes(s));
  return [...known, ...seen.filter((s) => !TURBO_SYMBOL_ORDER.includes(s))];
}

/** "SOL", "SOL and BTC", "SOL, BTC, ETH and LINK". */
export function listSymbols(symbols: readonly string[]): string {
  if (symbols.length <= 1) return symbols.join('');
  return `${symbols.slice(0, -1).join(', ')} and ${symbols[symbols.length - 1]}`;
}

// ------------------------------------------------------------------ the Chainlink feed account

/**
 * A Chainlink `Transmissions` account (store program, version 2), as far as the verify page reads it. Layout (Anchor
 * account, packed, little-endian): 0 discriminator [8] · 8 version u8 · 9 state u8 · 10 owner [32] · 42 proposed owner
 * [32] · 74 writer [32] · 106 description [32] · 138 decimals u8 · 139 flagging threshold u32 · 143 latest round id
 * u32 · 147 granularity u8 · 148 live length u32 · 152 live cursor u32 · 156 historical cursor u32 · 200 the live
 * ring, live length × 48 bytes (slot u64 +0 · timestamp u32 +8 · answer i128 +16). The latest answer is
 * ring[(live cursor + live length − 1) % live length]. The same layout the keeper and the program decode.
 */
export interface ChainlinkFeedAccount {
  version: number;
  /** "SOL / USD". */
  description: string;
  decimals: number;
  latestRoundId: number;
  /** How many answers the account keeps (1 on the devnet feeds turbo reads: only the latest). */
  liveLength: number;
  /** Null while the feed never reported. */
  latest: { slot: bigint; timestamp: number; answer: bigint } | null;
}

/** sha256("account:Transmissions")[..8]. */
export const TRANSMISSIONS_DISCRIMINATOR = Uint8Array.of(0x60, 0xb3, 0x45, 0x42, 0x80, 0x81, 0x49, 0x75);
const HEADER_LEN = 200;
const TRANSMISSION_LEN = 48;

/** Decodes a Chainlink `Transmissions` account, or throws when the bytes are not one. */
export function decodeChainlinkFeed(data: Uint8Array): ChainlinkFeedAccount {
  if (data.length < HEADER_LEN) throw new Error('Not a Chainlink feed account: too short.');
  if (!TRANSMISSIONS_DISCRIMINATOR.every((b, i) => data[i] === b)) throw new Error('Not a Chainlink feed account: wrong discriminator.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = data[8];
  if (version !== 2) throw new Error(`Unknown Chainlink feed account version ${version}.`);
  const description = new TextDecoder().decode(data.subarray(106, 138)).replace(/\0+$/, '');
  const decimals = data[138];
  const latestRoundId = view.getUint32(143, true);
  const liveLength = view.getUint32(148, true);
  const liveCursor = view.getUint32(152, true);
  if (liveLength === 0 || data.length < HEADER_LEN + liveLength * TRANSMISSION_LEN) throw new Error('Chainlink feed account: bad ring.');
  let latest: ChainlinkFeedAccount['latest'] = null;
  if (latestRoundId !== 0) {
    const at = HEADER_LEN + ((liveCursor + liveLength - 1) % liveLength) * TRANSMISSION_LEN;
    const lo = view.getBigUint64(at + 16, true);
    const hi = view.getBigInt64(at + 24, true);
    latest = { slot: view.getBigUint64(at, true), timestamp: view.getUint32(at + 8, true), answer: (hi << 64n) + lo };
  }
  return { version, description, decimals, latestRoundId, liveLength, latest };
}

/** `answer × 10^−decimals` as a number. */
export const chainlinkNumber = (answer: bigint, decimals: number): number => Number(answer) / 10 ** decimals;

export interface ChainlinkFeedRead {
  address: string;
  /** The account's owner as the RPC reports it (CHAINLINK_STORE for a real feed). */
  owner: string;
  feed: ChainlinkFeedAccount | null;
  /** Why `feed` is null (missing account, not a Chainlink account). */
  error: string | null;
}

/** Reads a Chainlink feed account from the Solana RPC now (getAccountInfo), straight from this browser. */
export async function readChainlinkFeed(address: string, url = RPC_URL): Promise<ChainlinkFeedRead> {
  const r = await rpc<{ value: { owner: string; data: [string, string] } | null }>({ url, retries: 2 }, 'getAccountInfo', [
    address,
    { encoding: 'base64', commitment: 'confirmed' },
  ]);
  if (!r?.value) return { address, owner: '', feed: null, error: 'The account does not exist on this cluster.' };
  const owner = r.value.owner;
  if (owner !== CHAINLINK_STORE) return { address, owner, feed: null, error: 'The account is not owned by the Chainlink store program.' };
  try {
    return { address, owner, feed: decodeChainlinkFeed(fromBase64(r.value.data[0])), error: null };
  } catch (e) {
    return { address, owner, feed: null, error: (e as Error).message };
  }
}
