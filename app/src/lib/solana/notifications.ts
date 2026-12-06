// The header's notifications, worked out in this browser. Pure: what the bell lists is a function of this wallet's
// own decrypted positions (the vault's snapshot, only once the private balance is unlocked), the venue's public
// state (markets, launches, turbo rounds, read as whole lists by lib/solana/notifications-source.ts) and the
// watchlist kept in this browser. Nothing here reads the network.
//
// Each item is something the data backs now, so an item goes away by itself once it stops being true (a claim made,
// a market closed). What a position is owed comes from lib/solana/position-state, the same reading Portfolio's rows
// use.
//
//   personal  a position to claim or refund; a turbo round of yours that settled; a launch you pledged on that opened
//             its market, closed without opening, was cancelled, or whose exit is ready; a market you hold that
//             closes within the hour
//   public    a market on your watchlist that closes within the hour, resolved or was cancelled; a launch collecting
//             pledges
import type { VenueMarketSummary } from '@veiled/sdk/api/types';
import type { PositionView } from './engine';
import { KIND } from './config';
import { formatUsdc } from './format';
import { pledgeDue, type LaunchSide, type OpenedMarket } from './launch';
import { fundingLaunches, type VenueLaunch } from './launches';
import { isClaimable, launchPledgeState, pmAmmShareState, turboStakeState, TURBO_ASSET, venueShareState } from './position-state';
import { turboDue, type TurboRound } from './turbo';
import type { Market } from './types';
import { venueDisplay } from './venue';

/** A market that closes within this many seconds is "closing soon". */
export const CLOSING_SOON_SEC = 3_600;
/** News that asks for nothing (a launch opened, a watched market resolved) is listed for this long. */
export const RECENT_SEC = 7 * 86_400;
/** Where an item that asks for a claim, a refund, a withdrawal or an exit takes the wallet. */
export const CLAIMABLE_HREF = '/portfolio#claimable';

export type NotificationKind =
  | 'position-claim'
  | 'position-refund'
  | 'turbo-claim'
  | 'turbo-refund'
  | 'launch-opened'
  | 'launch-expired'
  | 'launch-cancelled'
  | 'launch-exit'
  | 'closing-soon'
  | 'watch-resolved'
  | 'watch-cancelled'
  | 'launch-new';

export interface AppNotification {
  /** Stable while the item stays true: the read state is kept by it. */
  id: string;
  kind: NotificationKind;
  /** personal: read from this wallet's notes; public: from the watchlist and the venue alone. */
  scope: 'personal' | 'public';
  /** Unix seconds: when it became true, from the data. Null when the data has no time for it. */
  time: number | null;
  /** One sentence, sentence case. */
  message: string;
  /** An app route. */
  href: string;
}

export interface NotificationInput {
  /** Unix seconds. */
  now: number;
  /** The unlocked wallet's positions (the vault's snapshot), or null while the private balance is locked. */
  positions: readonly PositionView[] | null;
  /** Every venue market (hidden and unlisted ones too), as /v1/venue/markets lists them. */
  venues: readonly VenueMarketSummary[];
  /** Every listed launch, whatever its status. */
  launches: readonly VenueLaunch[];
  /** The market each graduated launch opened, by market id, read for those whose market is final. */
  opened: ReadonlyMap<string, OpenedMarket>;
  /** The newest turbo rounds. */
  rounds: readonly TurboRound[];
  /** pm-AMM markets (shares still held there are claimed on Portfolio). */
  pmamm: readonly Market[];
  /** Venue market ids on this browser's watchlist. */
  watchlist: readonly string[];
  /** Whether to list launches still collecting pledges (FEATURES.launches). */
  newLaunches?: boolean;
  /** A time of day, as the messages say it (defaults to the browser's hh:mm). */
  clock?: (unixSec: number) => string;
}

/** A time of day in the browser's locale, hours and minutes. */
export const clockTime = (unixSec: number): string =>
  new Date(unixSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const quoted = (q: string) => `“${q}”`;

/** Whether a venue market still trades now (its phase when the API sends one, else its stored status). */
const trading = (s: VenueMarketSummary) => (s.phase ? s.phase === 'trading' : s.status === 'active');
/** Whether a venue market is final: resolved or cancelled. */
const final = (s: VenueMarketSummary) =>
  s.status === 'resolved' || s.status === 'cancelled' || s.phase === 'resolved' || s.phase === 'cancelled';
const closingSoon = (s: VenueMarketSummary, now: number) => trading(s) && s.close_ts > now && s.close_ts - now <= CLOSING_SOON_SEC;

/** A launch's question (its posted text, else its id). */
const launchQuestion = (l: VenueLaunch) => l.metadata?.question || `Launch #${l.market_id}`;

const isVenueShare = (p: PositionView) => p.kind === KIND.VENUE_SHARE && !!p.outcome;
const isVenueHolding = (p: PositionView) => p.kind === KIND.VENUE_SHARE || p.kind === KIND.LP;
const isPmAmm = (p: PositionView) => p.kind === undefined || p.kind === KIND.SHARE;
const isTurbo = (p: PositionView) => p.kind === KIND.TURBO && !p.launch;
const isPledge = (p: PositionView) => p.kind === KIND.TURBO && !!p.launch;

/** Every item the data backs now, newest first (an item without a time counts as now). */
export function deriveNotifications(input: NotificationInput): AppNotification[] {
  const { now, positions, watchlist } = input;
  const at = input.clock ?? clockTime;
  const venues = new Map(input.venues.map((v) => [v.market_id, v]));
  const launches = new Map(input.launches.map((l) => [l.market_id, l]));
  const out: AppNotification[] = [];
  const ids = new Set<string>();
  const push = (n: AppNotification) => {
    if (ids.has(n.id)) return;
    ids.add(n.id);
    out.push(n);
  };

  // ---- personal: only from the unlocked wallet's own positions
  const held = new Set<string>();
  if (positions) {
    const pmamm = new Map(input.pmamm.map((m) => [m.marketId, m]));
    const roundBy = new Map<string, TurboRound>();
    for (const r of input.rounds) {
      roundBy.set(r.round, r);
      roundBy.set(r.asset_id, r);
    }
    const pledges = new Map<string, { side: LaunchSide; units: bigint }[]>();

    for (const p of positions) {
      if (isVenueHolding(p)) held.add(p.marketId);
      if (isVenueShare(p)) {
        const s = venues.get(p.marketId);
        const state = venueShareState(s, p.outcome!);
        if (!s || !isClaimable(state)) continue;
        const question = quoted(venueDisplay(s).question);
        push(
          state === 'claim'
            ? {
                id: `claim:venue:${p.marketId}:${p.outcome}`, kind: 'position-claim', scope: 'personal', time: s.resolved_at,
                message: `You won on ${question}. Claim ${formatUsdc(p.shares)} in Portfolio.`, href: CLAIMABLE_HREF,
              }
            : {
                id: `refund:venue:${p.marketId}:${p.outcome}`, kind: 'position-refund', scope: 'personal', time: s.resolved_at,
                message: `${question} is cancelled. Claim your refund in Portfolio.`, href: CLAIMABLE_HREF,
              },
        );
      } else if (isPmAmm(p)) {
        const m = pmamm.get(p.marketId);
        if (!m || pmAmmShareState(m, p.side) !== 'claim') continue;
        push({
          id: `claim:pmamm:${p.marketId}:${p.side}`, kind: 'position-claim', scope: 'personal', time: null,
          message: `You won on ${quoted(m.name)}. Claim ${formatUsdc(p.shares)} in Portfolio.`, href: CLAIMABLE_HREF,
        });
      } else if (isTurbo(p)) {
        const r = roundBy.get(p.market ?? '') ?? roundBy.get(p.marketId);
        if (!r) continue;
        const side = p.outcome === 2 ? 2 : 1;
        const due = turboDue(r, side, p.shares);
        const state = turboStakeState(due);
        if (!isClaimable(state)) continue;
        const name = `${TURBO_ASSET[r.symbol] ?? r.symbol} Up or Down round`;
        push(
          state === 'claim'
            ? {
                id: `turbo:${r.round}:${side}`, kind: 'turbo-claim', scope: 'personal', time: r.close_ts,
                message: `You won your ${name}. Claim ${formatUsdc(due.amount ?? 0n)} in Portfolio.`, href: CLAIMABLE_HREF,
              }
            : {
                id: `turbo:${r.round}:${side}`, kind: 'turbo-refund', scope: 'personal', time: r.close_ts,
                message: `Your ${name} is cancelled. Claim your stake back in Portfolio.`, href: CLAIMABLE_HREF,
              },
        );
      } else if (isPledge(p)) {
        pledges.set(p.marketId, [...(pledges.get(p.marketId) ?? []), { side: p.outcome === 2 ? 2 : 1, units: p.shares }]);
      }
    }

    // Launch pledges: one item per launch, whichever sides the wallet pledged.
    for (const [id, sides] of pledges) {
      const l = launches.get(id);
      if (!l) continue;
      if (l.status === 'graduated') held.add(id);
      const m = input.opened.get(id) ?? null;
      const dues = sides.map((x) => pledgeDue(l, m, x.side, x.units, now));
      const question = quoted(launchQuestion(l));
      const withdraw = dues.find((d) => d.state === 'withdraw' && d.why !== 'funding');
      if (withdraw?.state === 'withdraw') {
        push(
          withdraw.why === 'cancelled'
            ? {
                id: `launch-cancelled:${id}`, kind: 'launch-cancelled', scope: 'personal', time: null,
                message: `${question} is cancelled. Withdraw your pledge in full in Portfolio.`, href: CLAIMABLE_HREF,
              }
            : {
                id: `launch-expired:${id}`, kind: 'launch-expired', scope: 'personal', time: l.funding_deadline,
                message: `${question} closed without opening its market. Withdraw your pledge in full in Portfolio.`, href: CLAIMABLE_HREF,
              },
        );
        continue;
      }
      const exits = dues.filter((d) => launchPledgeState(d, true) === 'claim');
      if (exits.length) {
        const amount = exits.reduce((s, d) => s + (d.state === 'exit' ? d.amount : 0n), 0n);
        push({
          id: `launch-exit:${id}`, kind: 'launch-exit', scope: 'personal',
          time: m && m.resolvedAt > 0 ? m.resolvedAt + m.winnerClaimPriority : null,
          message: `Your pledge on ${question} can exit for ${formatUsdc(amount)}. Exit in Portfolio.`, href: CLAIMABLE_HREF,
        });
        continue;
      }
      const s = venues.get(id);
      const recent = (l.graduated_at ?? 0) >= now - RECENT_SEC;
      if (l.status === 'graduated' && recent && !(s && final(s))) {
        push({
          id: `launch-opened:${id}`, kind: 'launch-opened', scope: 'personal', time: l.graduated_at,
          message: `${question} opened its market. Your pledge now holds shares and liquidity.`, href: `/market/${id}`,
        });
      }
    }

    // Markets the wallet holds (shares, liquidity, or a pledge that became both) that close within the hour.
    for (const id of held) {
      const s = venues.get(id);
      if (!s || !closingSoon(s, now)) continue;
      push({
        id: `closing:${id}`, kind: 'closing-soon', scope: 'personal', time: s.close_ts - CLOSING_SOON_SEC,
        message: `${quoted(venueDisplay(s).question)} closes at ${at(s.close_ts)}. You hold a position in it.`, href: `/market/${id}`,
      });
    }
  }

  // ---- public: the watchlist and the venue alone (no wallet, no unlock)
  for (const id of new Set(watchlist)) {
    const s = venues.get(id);
    if (!s) continue;
    const d = venueDisplay(s);
    const question = quoted(d.question);
    if (closingSoon(s, now)) {
      push({
        id: `closing:${id}`, kind: 'closing-soon', scope: 'public', time: s.close_ts - CLOSING_SOON_SEC,
        message: `${question} on your watchlist closes at ${at(s.close_ts)}.`, href: `/market/${id}`,
      });
      continue;
    }
    // A market the wallet holds says what it owes through its position instead.
    if (held.has(id)) continue;
    const recent = s.resolved_at === null || s.resolved_at >= now - RECENT_SEC;
    if (s.status === 'resolved' && s.winner !== null && recent) {
      push({
        id: `watch-resolved:${id}`, kind: 'watch-resolved', scope: 'public', time: s.resolved_at,
        message: `${question} on your watchlist resolved ${d.labels[s.winner - 1] ?? `outcome ${s.winner}`}.`, href: `/market/${id}`,
      });
    } else if (s.status === 'cancelled' && recent) {
      push({
        id: `watch-cancelled:${id}`, kind: 'watch-cancelled', scope: 'public', time: s.resolved_at,
        message: `${question} on your watchlist is cancelled.`, href: `/market/${id}`,
      });
    }
  }

  if (input.newLaunches) {
    const pledged = new Set((positions ?? []).filter(isPledge).map((p) => p.marketId));
    for (const l of fundingLaunches(input.launches, now)) {
      if (pledged.has(l.market_id)) continue;
      push({
        id: `launch-new:${l.market_id}`, kind: 'launch-new', scope: 'public', time: l.created_at,
        message: `New launch collecting pledges: ${quoted(launchQuestion(l))}.`, href: `/launch/${l.market_id}`,
      });
    }
  }

  return sortNewestFirst(out, (n) => n.time ?? now);
}

/** Newest first by `timeOf`; ties keep a stable order by id. */
export function sortNewestFirst<T extends { id: string }>(items: T[], timeOf: (n: T) => number): T[] {
  return items.sort((a, b) => timeOf(b) - timeOf(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
