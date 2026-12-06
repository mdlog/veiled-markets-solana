// The header's notifications, worked out in this browser. Pure: what the bell lists is a function of this wallet's
// own decrypted positions (the vault's snapshot, only once the private balance is unlocked), the venue's public
// state (markets, launches, turbo rounds, read as whole lists by lib/solana/notifications-source.ts) and the
// watchlist kept in this browser. Nothing here reads the network.
//
// Each item is something the data backs now, so an item goes away by itself once it stops being true (a claim made,
// a market closed). What a position is owed comes from lib/solana/position-state, the same reading Portfolio's rows
// use.
//
// Portfolio reads each held turbo round, launch and evidence item by id, where the bell reads whole lists (the newest
// turbo rounds only). Once Portfolio has been opened in this tab, its claimable rows are merged in too
// (lib/solana/portfolio-claims, in memory): one item per claim the bell's own lists do not already give, under the id
// the bell gives the same claim, and only while the wallet still holds that position at that size.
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
import type { PortfolioClaim } from './portfolio-claims';
import {
  isClaimable, launchPledgeState, pmAmmShareState, positionKey, turboStakeState, TURBO_ASSET, venueShareState, type Owed,
} from './position-state';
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
  /**
   * What Portfolio's rows found owed this session, for this wallet (lib/solana/portfolio-claims); none until Portfolio
   * is opened. Each is listed only while `positions` holds its position at the same size.
   */
  portfolio?: readonly PortfolioClaim[];
  /** A time of day, as the messages say it (defaults to the browser's hh:mm). */
  clock?: (unixSec: number) => string;
}

/** A time of day in the browser's locale, hours and minutes. */
export const clockTime = (unixSec: number): string =>
  new Date(unixSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const quoted = (q: string) => `“${q}”`;

// ---- the owed items, worded once: the bell's own lists and Portfolio's claims make them the same way, same ids

const venueItem = (marketId: string, outcome: number, state: Owed, question: string, shares: bigint, time: number | null): AppNotification =>
  state === 'claim'
    ? {
        id: `claim:venue:${marketId}:${outcome}`, kind: 'position-claim', scope: 'personal', time,
        message: `You won on ${quoted(question)}. Claim ${formatUsdc(shares)} in Portfolio.`, href: CLAIMABLE_HREF,
      }
    : {
        id: `refund:venue:${marketId}:${outcome}`, kind: 'position-refund', scope: 'personal', time,
        message: `${quoted(question)} is cancelled. Claim your refund in Portfolio.`, href: CLAIMABLE_HREF,
      };

const pmAmmItem = (marketId: string, side: 'yes' | 'no', name: string, shares: bigint): AppNotification => ({
  id: `claim:pmamm:${marketId}:${side}`, kind: 'position-claim', scope: 'personal', time: null,
  message: `You won on ${quoted(name)}. Claim ${formatUsdc(shares)} in Portfolio.`, href: CLAIMABLE_HREF,
});

const turboItem = (round: string, side: 1 | 2, state: Owed, symbol: string, amount: bigint, time: number | null): AppNotification => {
  const name = `${TURBO_ASSET[symbol] ?? symbol} Up or Down round`;
  return state === 'claim'
    ? {
        id: `turbo:${round}:${side}`, kind: 'turbo-claim', scope: 'personal', time,
        message: `You won your ${name}. Claim ${formatUsdc(amount)} in Portfolio.`, href: CLAIMABLE_HREF,
      }
    : {
        id: `turbo:${round}:${side}`, kind: 'turbo-refund', scope: 'personal', time,
        message: `Your ${name} is cancelled. Claim your stake back in Portfolio.`, href: CLAIMABLE_HREF,
      };
};

const launchWithdrawItem = (id: string, why: 'expired' | 'cancelled', question: string, time: number | null): AppNotification =>
  why === 'cancelled'
    ? {
        id: `launch-cancelled:${id}`, kind: 'launch-cancelled', scope: 'personal', time,
        message: `${quoted(question)} is cancelled. Withdraw your pledge in full in Portfolio.`, href: CLAIMABLE_HREF,
      }
    : {
        id: `launch-expired:${id}`, kind: 'launch-expired', scope: 'personal', time,
        message: `${quoted(question)} closed without opening its market. Withdraw your pledge in full in Portfolio.`, href: CLAIMABLE_HREF,
      };

const launchExitItem = (id: string, question: string, amount: bigint, time: number | null): AppNotification => ({
  id: `launch-exit:${id}`, kind: 'launch-exit', scope: 'personal', time,
  message: `Your pledge on ${quoted(question)} can exit for ${formatUsdc(amount)}. Exit in Portfolio.`, href: CLAIMABLE_HREF,
});

/** An evidence stake's claim (only Portfolio reads evidence items, so only its claims make these). */
const evidenceItem = (itemId: string, state: Owed, question: string, amount: bigint | null, time: number | null): AppNotification =>
  state === 'claim'
    ? {
        id: `claim:evidence:${itemId}`, kind: 'position-claim', scope: 'personal', time,
        message: `Your evidence on ${quoted(question)} pays out. Claim ${amount === null ? 'it' : formatUsdc(amount)} in Portfolio.`, href: CLAIMABLE_HREF,
      }
    : {
        id: `refund:evidence:${itemId}`, kind: 'position-refund', scope: 'personal', time,
        message: `${quoted(question)} is cancelled. Claim your evidence stake back in Portfolio.`, href: CLAIMABLE_HREF,
      };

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
    // The positions an owed item was listed for from the lists: Portfolio's claim for one of them adds nothing.
    const listed = new Set<string>();
    const pmamm = new Map(input.pmamm.map((m) => [m.marketId, m]));
    const roundBy = new Map<string, TurboRound>();
    for (const r of input.rounds) {
      roundBy.set(r.round, r);
      roundBy.set(r.asset_id, r);
    }
    const pledges = new Map<string, { side: LaunchSide; units: bigint; key: string }[]>();

    for (const p of positions) {
      if (isVenueHolding(p)) held.add(p.marketId);
      if (isVenueShare(p)) {
        const s = venues.get(p.marketId);
        const state = venueShareState(s, p.outcome!);
        if (!s || !isClaimable(state)) continue;
        listed.add(positionKey(p));
        push(venueItem(p.marketId, p.outcome!, state, venueDisplay(s).question, p.shares, s.resolved_at));
      } else if (isPmAmm(p)) {
        const m = pmamm.get(p.marketId);
        if (!m || pmAmmShareState(m, p.side) !== 'claim') continue;
        listed.add(positionKey(p));
        push(pmAmmItem(p.marketId, p.side, m.name, p.shares));
      } else if (isTurbo(p)) {
        const r = roundBy.get(p.market ?? '') ?? roundBy.get(p.marketId);
        if (!r) continue;
        const side = p.outcome === 2 ? 2 : 1;
        const due = turboDue(r, side, p.shares);
        const state = turboStakeState(due);
        if (!isClaimable(state)) continue;
        listed.add(positionKey(p));
        push(turboItem(r.round, side, state, r.symbol, due.amount ?? 0n, r.close_ts));
      } else if (isPledge(p)) {
        pledges.set(p.marketId, [...(pledges.get(p.marketId) ?? []), { side: p.outcome === 2 ? 2 : 1, units: p.shares, key: positionKey(p) }]);
      }
    }

    // Launch pledges: one item per launch, whichever sides the wallet pledged.
    for (const [id, sides] of pledges) {
      const l = launches.get(id);
      if (!l) continue;
      if (l.status === 'graduated') held.add(id);
      const m = input.opened.get(id) ?? null;
      const dues = sides.map((x) => pledgeDue(l, m, x.side, x.units, now));
      const withdraw = dues.find((d) => d.state === 'withdraw' && d.why !== 'funding');
      if (withdraw?.state === 'withdraw' && withdraw.why !== 'funding') {
        for (const x of sides) listed.add(x.key);
        push(launchWithdrawItem(id, withdraw.why, launchQuestion(l), withdraw.why === 'cancelled' ? null : l.funding_deadline));
        continue;
      }
      const exits = dues.filter((d) => launchPledgeState(d, true) === 'claim');
      if (exits.length) {
        const amount = exits.reduce((s, d) => s + (d.state === 'exit' ? d.amount : 0n), 0n);
        for (const x of sides) listed.add(x.key);
        push(launchExitItem(id, launchQuestion(l), amount, m && m.resolvedAt > 0 ? m.resolvedAt + m.winnerClaimPriority : null));
        continue;
      }
      const s = venues.get(id);
      const recent = (l.graduated_at ?? 0) >= now - RECENT_SEC;
      if (l.status === 'graduated' && recent && !(s && final(s))) {
        push({
          id: `launch-opened:${id}`, kind: 'launch-opened', scope: 'personal', time: l.graduated_at,
          message: `${quoted(launchQuestion(l))} opened its market. Your pledge now holds shares and liquidity.`, href: `/market/${id}`,
        });
      }
    }

    // What Portfolio's rows found owed that the lists above did not give (an older turbo round, a market or launch
    // the lists leave out, an evidence stake): one item each, a launch's sides in one, while the wallet holds them.
    if (input.portfolio?.length) {
      const holding = new Map(positions.map((p) => [positionKey(p), p.shares]));
      const launchClaims = new Map<string, Extract<PortfolioClaim, { type: 'launch' }>[]>();
      for (const c of input.portfolio) {
        if (holding.get(c.key) !== c.shares || listed.has(c.key)) continue;
        switch (c.type) {
          case 'venue': push(venueItem(c.marketId, c.outcome, c.state, c.question, c.shares, c.time)); break;
          case 'pmamm': push(pmAmmItem(c.marketId, c.side, c.name, c.shares)); break;
          case 'turbo': push(turboItem(c.round, c.side, c.state, c.symbol, c.amount, c.time)); break;
          case 'evidence': push(evidenceItem(c.itemId, c.state, c.question, c.amount, c.time)); break;
          case 'launch': launchClaims.set(c.marketId, [...(launchClaims.get(c.marketId) ?? []), c]); break;
        }
      }
      // As for the lists: a withdrawal (any side) says it for the launch, else the sides' exits add up.
      for (const [id, cs] of launchClaims) {
        const withdraw = cs.find((c) => c.due !== 'exit');
        if (withdraw && withdraw.due !== 'exit') {
          push(launchWithdrawItem(id, withdraw.due, withdraw.question, withdraw.time));
        } else {
          push(launchExitItem(id, cs[0]!.question, cs.reduce((s, c) => s + c.amount, 0n), cs.find((c) => c.time !== null)?.time ?? null));
        }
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
