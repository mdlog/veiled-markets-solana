// Turbo rounds as the NEAR turbo pages read them: the keeper's rounds (SOL, BTC, ETH and LINK on devnet) from
// /v1/venue/rounds, the latest price from /v1/venue/turbo/feeds, and private bets and claims (TURBO_BET 12, TURBO_CLAIM
// 13) through the engine. In demo mode (?source=mock) the same reads come from the demo rounds (mock/turbo.ts).
//
// NEAR-origin: the turbo oracle's /chain/symbol, /stream and /audit endpoints, and src/lib/near/turbo.ts. On NEAR a
// backend operator created and resolved each market; on Solana a keeper opens a round every `duration` seconds
// (`open_round`, baseline read on chain from the feed's price account) and anyone settles it from the same account
// (`settle_round`). The price account is a Chainlink feed since 6 Dec 2026 and was a Pyth account before
// (turbo-oracle.ts); a round keeps the oracle it opened with. A round is addressed by its TurboRound PDA, which is
// also the UI's market id; its kind-4 notes carry the round's asset id (the low 63 bits of sha256(symbol ‖ open_ts)).
import type { TurboFeed, TurboPrice, TurboRound, TurboRoundStatus } from '@veiled/sdk/api/types';
import { createApi, toDataError } from './api';
import { KIND } from './config';
import { DataError } from './errors';
import { getEngine } from './engine';
import { isLaunchNote } from './launch-notes';
import { isMockData } from './mode';
import { cachedView, invalidateViews } from './rpc';
import { mockTurboFeeds, mockTurboRound, mockTurboRounds } from './mock/turbo';
import { noteKeys, refreshNotes, type Note, type PrivateStep } from './private';
import { venueTurbo } from './venue-sdk';
import { orderTurboSymbols, turboOracle, type TurboOracle } from './turbo-oracle';

export type { TurboFeed, TurboPrice, TurboRound, TurboRoundStatus, TurboOracle };

const api = createApi();

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toDataError(e, path);
  }
}

const now = () => Math.floor(Date.now() / 1000);

/** A round or feed price as a number (`price × 10^expo`, from the exact decimal `value`; Chainlink: expo −8). */
export const pythNumber = (p: TurboPrice | null | undefined): number => (p ? Number(p.value) : 0);

/** 1 UP, 2 DOWN, as the NEAR pages name the sides. */
export type TurboSideName = 'UP' | 'DOWN';
export const sideNumber = (s: TurboSideName): 1 | 2 => (s === 'UP' ? 1 : 2);
export const sideName = (n: number): TurboSideName => (n === 2 ? 'DOWN' : 'UP');

// ------------------------------------------------------------------ reads

/**
 * The turbo feeds (one per symbol) with the latest on-chain price (the API caches it a few seconds), in the pages'
 * order (SOL, BTC, ETH, LINK, then any other). `oracle` is the API's, or derived from the feed id when it sends none.
 */
export function listTurboFeeds(): Promise<TurboFeedView[]> {
  if (isMockData()) return Promise.resolve(withOracle(mockTurboFeeds()));
  // Short: a Chainlink feed updates about every 3 s (Pyth Hermes about once a second), and the Turbo chart polls each second.
  return cachedView('turbo:feeds', 900, async () => withOracle((await call('/v1/venue/turbo/feeds', () => api.turboFeeds())).feeds));
}

/**
 * A feed as the API serves it, with its oracle always set. A Chainlink feed's `price` has conf 0 and a null
 * `verification` (Chainlink has neither), and no `live` price (Pyth Hermes serves Pyth feeds only).
 */
export type TurboFeedView = Omit<TurboFeed, 'price'> & {
  oracle: TurboOracle;
  price: (TurboPrice & { age_sec: number; verification: 'full' | 'partial' | null }) | null;
};

function withOracle(feeds: readonly (Omit<TurboFeed, 'price'> & { oracle?: string | null; price: TurboFeedView['price'] })[]): TurboFeedView[] {
  const order = orderTurboSymbols(feeds.map((f) => f.symbol));
  return feeds
    .map((f) => ({ ...f, oracle: turboOracle(f) }))
    .sort((a, b) => order.indexOf(a.symbol.toUpperCase()) - order.indexOf(b.symbol.toUpperCase()));
}

/** The symbols with an enabled feed (SOL, BTC, ETH and LINK on devnet), in the pages' order. */
export async function turboSymbols(): Promise<string[]> {
  return (await listTurboFeeds()).filter((f) => f.enabled).map((f) => f.symbol);
}

/** The oracle of a round (the API's `oracle`, else derived from its feed id): the one it opened and settles on. */
export const roundOracle = (r: Pick<TurboRound, 'price_account' | 'feed_id'> & { oracle?: string | null }): TurboOracle => turboOracle(r);

export interface TurboDisplayPrice {
  price: number;
  publishTime: number;
  /** The confidence interval in USD; 0 for Chainlink, which has none. */
  conf: number;
  /** live: Pyth Hermes (Pyth feeds only, about once a second); onchain: the price account the round opens and settles on. */
  source: 'live' | 'onchain';
  oracle: TurboOracle;
}

/**
 * The price to show for a feed. A Chainlink feed: its on-chain price (devnet updates it about every 3 s). A Pyth
 * feed: its live Pyth Hermes price when the API has one (the same Pyth feed, about once a second), else the on-chain
 * account's, which devnet updates about every 30–90 s. Null when neither is readable.
 */
export function turboDisplayPrice(f: (Omit<TurboFeed, 'price'> & { oracle?: string | null; price: TurboFeedView['price'] }) | undefined): TurboDisplayPrice | null {
  if (!f) return null;
  const oracle = turboOracle(f);
  const live = oracle === 'pyth' ? f.live ?? null : null;
  const p = live ?? f.price;
  if (!p) return null;
  return {
    price: pythNumber(p),
    publishTime: p.publish_time,
    conf: oracle === 'chainlink' ? 0 : Number(p.conf) * 10 ** p.expo,
    source: live ? 'live' : 'onchain',
    oracle,
  };
}

/** The latest price of a symbol (turboDisplayPrice), or null when the feed is unreadable. */
export async function readTurboPrice(symbol: string): Promise<TurboDisplayPrice | null> {
  return turboDisplayPrice((await listTurboFeeds()).find((x) => x.symbol === symbol.toUpperCase()));
}

/** Rounds, newest first (live ones from their accounts, closed ones from the index). */
export function listTurboRounds(f: { symbol?: string; status?: TurboRoundStatus; offset?: number; limit?: number } = {}): Promise<TurboRound[]> {
  if (isMockData()) return Promise.resolve(mockTurboRounds(f));
  const key = `turbo:rounds:${f.symbol ?? ''}:${f.status ?? ''}:${f.offset ?? 0}:${f.limit ?? ''}`;
  return cachedView(key, 3000, async () => (await call('/v1/venue/rounds', () => api.venueRounds(f))).rounds);
}

/** One round by PDA or 64-hex round id, or null when the API has none. */
export function readTurboRound(id: string): Promise<TurboRound | null> {
  if (isMockData()) return Promise.resolve(mockTurboRound(id));
  return cachedView(`turbo:round:${id}`, 2000, async () => {
    try {
      return await call(`/v1/venue/rounds/${id}`, () => api.venueRound(id));
    } catch (e) {
      if (e instanceof DataError && (e.code === 'not-found' || /round_not_found|not_a_turbo_round|bad_input/i.test(e.detail ?? ''))) return null;
      throw e;
    }
  });
}

/** Forget the cached turbo reads (after a bet or a claim). */
export function invalidateTurbo(): void {
  invalidateViews('turbo:');
}

// ------------------------------------------------------------------ the NEAR pages' "chained market"

/**
 * A round in the shape the NEAR turbo pages polled from the oracle's /chain/symbol: the round PDA as market id, the
 * on-chain baseline (the RoundOpened price), the close as the deadline, and the settled price once there is one.
 * `resolving` is a round past its close that nobody has settled yet.
 */
export interface ChainedMarket {
  market_id: string;
  symbol: string;
  baseline_price: number;
  deadline: string;
  deadline_ms: number;
  status: 'active' | 'resolving' | 'resolved' | 'cancelled';
  closing_price?: number;
  frozen_price?: number;
  /** The round as the API serves it. */
  round: TurboRound;
}

export function chainedOf(r: TurboRound, at = now()): ChainedMarket {
  const status = r.status === 'resolved' ? 'resolved' : r.status === 'cancelled' ? 'cancelled' : at >= r.close_ts ? 'resolving' : 'active';
  return {
    market_id: r.round,
    symbol: r.symbol,
    baseline_price: pythNumber(r.open_price),
    deadline: String(r.close_ts),
    deadline_ms: r.close_ts * 1000,
    status,
    ...(r.close_price ? { closing_price: pythNumber(r.close_price) } : {}),
    round: r,
  };
}

/**
 * The round a symbol's page shows: the newest one (the keeper opens a round as the previous one closes). A round past
 * its close stays until the next is open, so the page shows it settle.
 */
export async function currentTurboRound(symbol: string): Promise<ChainedMarket | null> {
  const rounds = await listTurboRounds({ symbol: symbol.toUpperCase(), limit: 3 });
  const at = now();
  const live = rounds.find((r) => r.status === 'active' && r.open_ts <= at && at < r.close_ts);
  const r = live ?? rounds[0];
  return r ? chainedOf(r, at) : null;
}

/**
 * How an ended round closed, for the result screen: its baseline, its on-chain close and the side the close favours
 * (the API's winner; else close > baseline is UP, a tie DOWN). Null while it has no close (active, or cancelled
 * unsettled). The keeper settles a round in the transaction that opens the next one, so this close is the next
 * round's baseline.
 */
export function turboClose(r: TurboRound | null | undefined): { baseline: number; closing: number; direction: 'UP' | 'DOWN' } | null {
  if (!r?.close_price) return null;
  const baseline = pythNumber(r.open_price);
  const closing = pythNumber(r.close_price);
  const direction = r.winner === 'up' ? 'UP' : r.winner === 'down' ? 'DOWN' : closing > baseline ? 'UP' : 'DOWN';
  return { baseline, closing, direction };
}

/** The symbol of a round (PDA or round id), or null when it is not a turbo round. */
export async function turboSymbolOf(id: string): Promise<string | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$|^[0-9a-f]{64}$/.test(id)) return null;
  return (await readTurboRound(id).catch(() => null))?.symbol ?? null;
}

// ------------------------------------------------------------------ payouts

/** What `stake` on `side` claims from a round now: the pari-mutuel payout, the stake on a cancel, else null. */
export function turboClaimable(r: TurboRound, side: number, stake: bigint): bigint | null {
  if (r.status === 'active') return null;
  try {
    return venueTurbo.turboClaimAmount({
      status: r.status === 'resolved' ? venueTurbo.TURBO_RESOLVED : venueTurbo.TURBO_CANCELLED,
      side,
      winningOutcome: r.winner === 'up' ? 1 : 2,
      stake,
      totalUp: BigInt(r.pools.up),
      totalDown: BigInt(r.pools.down),
      payoutPool: BigInt(r.pools.up) + BigInt(r.pools.down),
    });
  } catch {
    return null;
  }
}

/** What a stake is owed now, as Portfolio says it: open, won (the payout), lost, or refund (the stake back). */
export interface TurboDue {
  state: 'unknown' | 'open' | 'won' | 'lost' | 'refund';
  /** USDC micro-units claimable now (won or refund), else null. */
  amount: bigint | null;
}

/** `stake` on `side` (1 UP, 2 DOWN) of round `r`: what it is owed now (null round: the API does not have it yet). */
export function turboDue(r: TurboRound | null, side: number, stake: bigint): TurboDue {
  if (!r) return { state: 'unknown', amount: null };
  if (r.status === 'active') return { state: 'open', amount: null };
  const amount = turboClaimable(r, side, stake);
  if (r.status === 'cancelled') return { state: 'refund', amount: amount ?? stake };
  return amount === null ? { state: 'lost', amount: null } : { state: 'won', amount };
}

/** A turbo entry's result, as Portfolio's History says it. */
export type TurboResult = 'win' | 'lose' | 'refund' | 'open';

/**
 * How `side` (1 UP, 2 DOWN) of round `r` ended: win or lose once the round is settled (a tie is DOWN's), refund once
 * it was cancelled (no stake on the winning side, or not settled in its window), open before; null while unread. Read
 * from the side against the winner, so it holds for a claim entry too; `payout` is what `stake` takes back (null
 * when it takes nothing or the stake is unknown).
 */
export function turboResult(r: TurboRound | null | undefined, side: number, stake: bigint): { result: TurboResult; payout: bigint | null } | null {
  if (!r) return null;
  if (r.status === 'active') return { result: 'open', payout: null };
  const payout = stake > 0n ? turboClaimable(r, side, stake) : null;
  if (r.status === 'cancelled') return { result: 'refund', payout };
  const won = (r.winner === 'up' ? 1 : 2) === side;
  return { result: won ? 'win' : 'lose', payout: won ? payout : null };
}

/** What a winning side pays per unit of stake if the round closed now with these pools (before any new bet). */
export function turboOdds(r: Pick<TurboRound, 'pools'>, side: number, extra = 0n): number {
  const up = BigInt(r.pools.up) + (side === 1 ? extra : 0n);
  const down = BigInt(r.pools.down) + (side === 2 ? extra : 0n);
  const mine = side === 1 ? up : down;
  return mine === 0n ? 0 : Number(up + down) / Number(mine);
}

/** The net stake a bet of `amount` USDC holds after the relayer fee and the 0.5 % venue fee. */
export function turboNetStake(amount: bigint, relayerFee: bigint): bigint {
  const toVenue = amount - relayerFee;
  return toVenue >= venueTurbo.TURBO_MIN_TRADE ? venueTurbo.turboStake(toVenue) : 0n;
}

// ------------------------------------------------------------------ private actions

const stepOf = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : 'syncing';

/**
 * Bets `amount` USDC (from the private balance; the relayer fee comes off first) on a side of a round, privately: the
 * wallet signs nothing and is in no transaction. The plan binds the round's (symbol, open_ts).
 */
export async function betTurbo(p: { round: string; side: TurboSideName; amount: bigint; onStep?: (s: PrivateStep) => void }): Promise<{ txHash: string }> {
  const r = await readTurboRound(p.round);
  if (!r) throw new DataError('not-found', 'This turbo round is not on this cluster.');
  if (!r.betting_open || now() >= r.betting_deadline) throw new DataError('market-expired', 'Betting on this round has closed.', 'Bet on the next round.');
  const engine = await getEngine();
  p.onStep?.('unlocking');
  const keys = await noteKeys();
  p.onStep?.('syncing');
  const snapshot = await engine.sync(keys, keys.wallet);
  const res = await engine.turbo(
    { keys, wallet: keys.wallet, snapshot, action: 'bet', round: { address: r.round, assetId: r.asset_id, symbol: r.symbol, openTs: r.open_ts }, side: sideNumber(p.side), amount: p.amount },
    (e) => p.onStep?.(stepOf(e.step)),
  );
  invalidateTurbo();
  void refreshNotes(false).catch(() => undefined);
  p.onStep?.('done');
  return { txHash: res.signature };
}

/** The wallet's unspent stake notes (kind 4, launch pledges left out), optionally of one round (its PDA or asset id). */
export async function turboStakes(round?: TurboRound | null, unlock = false): Promise<Note[]> {
  const notes = await refreshNotes(unlock);
  return notes.filter(
    (n) =>
      n.kind === KIND.TURBO && n.status === 'unspent' && n.amount > 0n && !isLaunchNote(n) &&
      (!round || n.asset.toString() === round.asset_id || n.market === round.round),
  );
}

/** Claims every stake this wallet holds on `side` of a settled or cancelled round, privately. */
export async function claimTurbo(p: { round: string; side: TurboSideName; onStep?: (s: PrivateStep) => void }): Promise<{ txHash: string; stake: bigint; paid: bigint | null }> {
  const r = await readTurboRound(p.round);
  if (!r) throw new DataError('not-found', 'This turbo round is not on this cluster.');
  if (r.status === 'active') throw new DataError('market-expired', 'This round is not settled yet.', 'Claim once it is settled or cancelled.');
  const side = sideNumber(p.side);
  const engine = await getEngine();
  p.onStep?.('unlocking');
  const keys = await noteKeys();
  p.onStep?.('syncing');
  const snapshot = await engine.sync(keys, keys.wallet);
  const stake = snapshot.notes
    .filter((n) => n.kind === KIND.TURBO && n.status !== 'spent' && n.asset.toString() === r.asset_id && n.sub === side)
    .reduce((s, n) => s + n.amount, 0n);
  if (stake === 0n) throw new DataError('insufficient-balance', 'This wallet holds no unclaimed stake on that side of this round.');
  const paid = turboClaimable(r, side, stake);
  if (paid === null) throw new DataError('relayer-refused', 'This side lost the round, so the stake pays nothing.', 'Nothing was spent.');
  const res = await engine.turbo(
    { keys, wallet: keys.wallet, snapshot, action: 'claim', round: { address: r.round, assetId: r.asset_id, symbol: r.symbol, openTs: r.open_ts }, side, amount: stake },
    (e) => p.onStep?.(stepOf(e.step)),
  );
  invalidateTurbo();
  void refreshNotes(false).catch(() => undefined);
  p.onStep?.('done');
  return { txHash: res.signature, stake, paid };
}
