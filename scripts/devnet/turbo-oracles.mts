// The price-account checks of turbo-feeds.mts, kept free of side effects so they can be run on captured bytes: the
// owner picks the oracle as on chain (the Pyth receiver or the Chainlink store), and the account must hold what the
// feed's settings promise. Each check returns a line for the log or throws.
import { PublicKey } from '@solana/web3.js';
import { CHAINLINK_STORE, chainlinkPriceUpdate, decodeTransmissions, isChainlinkFeed } from '../../services/keeper/src/chainlink.js';
import { PYTH_RECEIVER, decodePriceUpdate, formatPrice } from '../../services/keeper/src/pyth.js';

export { CHAINLINK_STORE, PYTH_RECEIVER };

/** What set_turbo_feed writes (TurboFeedParams plus the symbol). */
export interface FeedSettings {
  symbol: string;
  priceAccount: string;
  feedId: string;
  duration: number;
  closeWindow: number;
  enabled: boolean;
}

/** A Chainlink feed's settings: feed_id is the 32 bytes of its Transmissions account. */
export function chainlinkFeed(symbol: string, priceAccount: string, closeWindow = 30): FeedSettings {
  return { symbol, priceAccount, feedId: Buffer.from(new PublicKey(priceAccount).toBytes()).toString('hex'), duration: 300, closeWindow, enabled: true };
}

export const oracleOf = (f: FeedSettings): 'pyth' | 'chainlink' => (isChainlinkFeed(f.feedId, f.priceAccount) ? 'chainlink' : 'pyth');

/** The program's close-window floors (turbo/constants.rs): Chainlink 20 s, Pyth 60 s (150 s for Pyth BTC). */
export const CHAINLINK_MIN_CLOSE_WINDOW = 20;
/** open_round wants a baseline at most 60 s old; a Chainlink feed transmits every ~3 s, so older means it is down. */
export const CHAINLINK_MAX_AGE = 60;

export interface AccountRead {
  owner: PublicKey;
  data: Uint8Array;
}

/** Pyth: owned by the receiver, a PriceUpdateV2 carrying the feed id; its age is reported (stale only warns). */
export function checkPythAccount(f: FeedSettings, acc: AccountRead | null, nowSec: number): string {
  if (!acc) throw new Error(`${f.symbol}: price account ${f.priceAccount} not found`);
  if (acc.owner.toBase58() !== PYTH_RECEIVER) throw new Error(`${f.symbol}: price account owner is ${acc.owner.toBase58()}, not the Pyth receiver`);
  const u = decodePriceUpdate(acc.data);
  if (u.feedId !== f.feedId) throw new Error(`${f.symbol}: price account carries feed ${u.feedId}, not ${f.feedId}`);
  const age = nowSec - u.publishTime;
  const note = age > 120 ? '  ⚠ older than 120 s: the keeper reports it stale and opens nothing until it updates' : '';
  return `· ${f.symbol}: Pyth ${f.priceAccount} ${u.verification.level}, $${formatPrice(u.price, u.exponent)} ± ${formatPrice(u.conf, u.exponent)}, ${age} s old${note}`;
}

/**
 * Chainlink: owned by the store program, a Transmissions account (discriminator, version 2) whose description is
 * "<symbol> / USD", with a latest round that is fresh (≤ 60 s) and a positive answer that fits i64; feed_id must be
 * the account's bytes and close_window at least the program's 20 s floor.
 */
export function checkChainlinkAccount(f: FeedSettings, acc: AccountRead | null, nowSec: number): string {
  if (!isChainlinkFeed(f.feedId, f.priceAccount)) throw new Error(`${f.symbol}: a Chainlink feed's feed_id must be its price account's bytes`);
  if (f.closeWindow < CHAINLINK_MIN_CLOSE_WINDOW) throw new Error(`${f.symbol}: close_window ${f.closeWindow} is under the Chainlink floor ${CHAINLINK_MIN_CLOSE_WINDOW}`);
  if (!acc) throw new Error(`${f.symbol}: price account ${f.priceAccount} not found`);
  if (acc.owner.toBase58() !== CHAINLINK_STORE) throw new Error(`${f.symbol}: price account owner is ${acc.owner.toBase58()}, not the Chainlink store`);
  const decoded = (() => {
    try {
      // The discriminator, version 2, the ring; then the latest answer must fit i64.
      return { t: decodeTransmissions(acc.data), u: chainlinkPriceUpdate(f.priceAccount, acc.data) };
    } catch (e) {
      throw new Error(`${f.symbol}: ${f.priceAccount} is not a usable Transmissions account (${(e as Error).message})`);
    }
  })();
  const { t, u } = decoded;
  const want = `${f.symbol} / USD`;
  if (t.description !== want) throw new Error(`${f.symbol}: the Transmissions account describes "${t.description}", not "${want}"`);
  if (u.price <= 0n) throw new Error(`${f.symbol}: the latest answer ${u.price} is not positive`);
  const age = nowSec - u.publishTime;
  if (age > CHAINLINK_MAX_AGE) throw new Error(`${f.symbol}: the latest round (${t.latestRoundId}) is ${age} s old: not fresh (Chainlink devnet transmits every ~3 s)`);
  return `· ${f.symbol}: Chainlink ${f.priceAccount} "${t.description}" round ${t.latestRoundId}, $${formatPrice(u.price, u.exponent)} (${t.decimals} decimals), ${age} s old`;
}

/** The check of the feed's oracle (by the feed_id rule). */
export function checkPriceAccount(f: FeedSettings, acc: AccountRead | null, nowSec: number): string {
  return oracleOf(f) === 'chainlink' ? checkChainlinkAccount(f, acc, nowSec) : checkPythAccount(f, acc, nowSec);
}
