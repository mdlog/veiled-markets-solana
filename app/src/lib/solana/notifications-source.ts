// The public venue state the header's notifications are worked out from (lib/solana/notifications.ts).
//
// Privacy rule: no request here depends on what the wallet holds. It reads whole lists (every venue market, every
// listed launch, the newest turbo rounds, the pm-AMM markets) and the books of every graduated launch whose market is
// final, all of them, never only the wallet's. The wallet's positions are matched to these lists in the browser, so
// the API sees the same requests from every visitor. There is no endpoint for notifications and nothing is posted.
import type { VenueMarketSummary } from '@veiled/sdk/api/types';
import { cachedRead } from './chain';
import { FEATURES } from './config';
import { dataSource } from './index';
import type { OpenedMarket } from './launch';
import { readAllLaunches, readOpenedMarket, type VenueLaunch } from './launches';
import { listTurboRounds, type TurboRound } from './turbo';
import type { Market } from './types';
import { listVenueMarkets } from './venue';

/**
 * How many of the newest turbo rounds are read (one page; the keeper opens a SOL and a BTC round every 5 minutes). An
 * older round of the wallet's is listed once Portfolio has read it by id (lib/solana/portfolio-claims): no request here.
 */
export const TURBO_ROUNDS_READ = 200;

/** What one read returned; null where a read failed (the caller keeps what it had). */
export interface NotificationSources {
  venues: VenueMarketSummary[] | null;
  launches: VenueLaunch[] | null;
  opened: Map<string, OpenedMarket> | null;
  rounds: TurboRound[] | null;
  pmamm: Market[] | null;
}

const orNull = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
const isFinal = (s: VenueMarketSummary | undefined) =>
  !!s && (s.status === 'resolved' || s.status === 'cancelled' || s.phase === 'resolved' || s.phase === 'cancelled');

/**
 * Reads the lists. `unlocked` adds the reads only personal items use (turbo rounds, pm-AMM markets and the books of
 * final launch markets): whether the private balance is unlocked, which says nothing about what it holds.
 */
export async function readNotificationSources(o: { unlocked: boolean }): Promise<NotificationSources> {
  const [venues, launches, rounds, pmamm] = await Promise.all([
    FEATURES.venueMarkets ? orNull(listVenueMarkets({ includeHidden: true })) : Promise.resolve([]),
    FEATURES.launches ? orNull(readAllLaunches()) : Promise.resolve([]),
    o.unlocked && FEATURES.turbo ? orNull(listTurboRounds({ limit: TURBO_ROUNDS_READ })) : Promise.resolve([]),
    o.unlocked ? orNull(cachedRead('markets:ui', 5_000, () => dataSource().markets())) : Promise.resolve([]),
  ]);
  let opened: Map<string, OpenedMarket> | null = new Map();
  if (o.unlocked && launches && venues) {
    const byId = new Map(venues.map((v) => [v.market_id, v]));
    const final = launches.filter((l) => l.status === 'graduated' && isFinal(byId.get(l.market_id)));
    const books = await Promise.all(final.map((l) => orNull(readOpenedMarket(l))));
    opened = new Map();
    for (const [i, l] of final.entries()) {
      const m = books[i];
      if (m) opened.set(l.market_id, m);
    }
  } else if (o.unlocked) {
    opened = null;
  }
  return { venues, launches, opened, rounds, pmamm };
}
