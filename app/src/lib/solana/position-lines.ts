// The Dashboard's Your positions widget (components/solana/YourPositions.tsx), line by line. It lists what Portfolio
// lists: the unlocked vault's private positions (PositionView[], read from this wallet's notes, the same in any
// browser), not the bet records the legacy store keeps in this browser's storage. Newest first, by when each was opened
// or last added to (lib/solana/position-times); named as its Portfolio row names it (lib/solana/position-names);
// tagged by Portfolio's type classifier (lib/solana/position-type); a click goes where its Portfolio row goes.
//
// Pure: the widget passes what it has read (venue names, pm-AMM markets, turbo rounds, launches, evidence items).
// A line whose name is still being read is `pending`: the widget draws placeholder bars, never a name that changes.
import { getMarketThumbnail } from '@/lib/market-thumbnails';
import { KIND } from './config';
import type { PositionView } from './engine';
import { formatShares, formatUsdc, sideLabel } from './format';
import { pledgeDue } from './launch';
import type { VenueLaunch } from './launches';
import {
  launchLabels, launchQuestion, launchSide, lpSide, turboSide, venueMarketName, venueSide, type VenueName,
} from './position-names';
import { pmAmmShareState, positionKey, turboStakeState, venueShareState, type RowState } from './position-state';
import { POSITION_TYPE_TAG, positionType, type PositionType } from './position-type';
import { turboDue, type TurboRound } from './turbo';
import type { Market } from './types';
import type { VaultStatus } from './vault';

/** Lines shown before "Show all". */
export const POSITIONS_SHOWN = 3;

/** The colour of a line's side: an outcome's (1 Yes green, 2 No coral, 3 purple, 4 yellow), liquidity's, or none. */
export type SideTone = 'outcome1' | 'outcome2' | 'outcome3' | 'outcome4' | 'lp';

export interface PositionLine {
  /** Portfolio's row key (lib/solana/position-state positionKey). */
  key: string;
  type: PositionType;
  /** The type in a word: Market, Liquidity, Turbo, Launch, Evidence, Parlay. */
  tag: string;
  /** Its name or side is still being read: the widget shows placeholder bars instead (name and side are empty). */
  pending: boolean;
  /** The question, as its Portfolio row names it. */
  name: string;
  /** The side held (an outcome label, YES or NO, UP or DOWN, LP units, a pledge's side); null when it has none. */
  side: string | null;
  tone: SideTone | null;
  /** What is held, as Portfolio's Size column says it (shares and LP units with their unit). */
  size: string;
  /** What it is worth now, as Portfolio's Value column says it; null when Portfolio needs a read the widget skips. */
  value: string | null;
  /** Where its Portfolio row goes: its market, turbo round or launch page, or Portfolio filtered to its type. */
  href: string;
  /** The market's logo (getMarketThumbnail) and the category its fallback image is; null: no market (a parlay). */
  thumb: { url: string; category: number } | null;
  /** Unix seconds it was opened or last added to (0 when unknown: listed last). */
  time: number;
}

/** What the widget has read to name its lines. */
export interface LineSources {
  /** Venue markets by decimal id (useVenueNameList); null until the first read is done. */
  venues: ReadonlyMap<string, VenueName> | null;
  /** pm-AMM markets by market id (useMarkets); null until read. */
  pmamm: ReadonlyMap<string, Market> | null;
  /** Turbo rounds by PDA: null when the API has none; absent while not read. */
  rounds: ReadonlyMap<string, TurboRound | null>;
  /** Launches by market id: null when the API has none; absent while not read. */
  launches: ReadonlyMap<string, VenueLaunch | null>;
  /** An evidence item's venue market id by item id: null when not found; absent while not read. */
  evidence: ReadonlyMap<string, string | null>;
  /** The Dashboard's markets by id and by address: the category and custom logo the market cards show. */
  listed?: ReadonlyMap<string, { category: number; thumbnailUrl?: string }>;
  /** The build's flags (lib/solana/config FEATURES): a page that is off is not linked. */
  features: { turbo: boolean; launches: boolean; venueMarkets: boolean };
  /** Unix seconds (a launch pledge's withdrawal depends on its funding deadline). */
  now: number;
}

/** Unix seconds a position was last opened or added to (lib/solana/position-times); 0 when unknown. */
export const positionTime = (p: Pick<PositionView, 'times'>): number => (p.times ? Math.max(p.times.opened, p.times.lastAdded ?? 0) : 0);

/** Newest first; positions with no known time last, in the order the vault lists them. */
export function newestFirst(positions: readonly PositionView[]): PositionView[] {
  return positions
    .map((p, i) => ({ p, i, t: positionTime(p) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.p);
}

/**
 * Where a position stands for the widget: `open` (its market or round still runs, or it is not read yet), `owed`
 * (settled for it: a claim or a refund waits in Portfolio), or `over` (settled against it: worth nothing). A losing
 * turbo stake or outcome share is never spent, so its note stays in the vault for good; the widget lists open positions
 * only, counts the owed ones in one line, and leaves the lost ones to Portfolio's History.
 */
export type LineStatus = 'open' | 'owed' | 'over';

const statusOf = (s: RowState): LineStatus => (s === 'claim' || s === 'refund' ? 'owed' : s === 'lost' ? 'over' : 'open');

/** A position's LineStatus from what the widget has read (turbo rounds, venue markets, pm-AMM markets). */
export function lineStatus(p: PositionView, src: Pick<LineSources, 'venues' | 'pmamm' | 'rounds'>): LineStatus {
  switch (positionType(p)) {
    case 'turbo': {
      const round = p.market;
      if (!round || !src.rounds.has(round)) return 'open';
      return statusOf(turboStakeState(turboDue(src.rounds.get(round) ?? null, p.outcome === 2 ? 2 : 1, p.shares)));
    }
    case 'markets':
      if (p.kind === KIND.VENUE_SHARE) return src.venues ? statusOf(venueShareState(src.venues.get(p.marketId), p.outcome ?? 0)) : 'open';
      return src.pmamm ? statusOf(pmAmmShareState(src.pmamm.get(p.marketId), p.side)) : 'open';
    default:
      return 'open';
  }
}

/** What the widget shows: nothing, the locked line (with the vault's step while it unlocks), or the lines. */
export type PositionsWidget =
  | { view: 'hidden' }
  | { view: 'locked'; busy: 'unlocking' | 'syncing' | null }
  /** `total` open positions, `shown` of them, `more` behind Show all; `owed`: settled positions waiting for a claim. */
  | { view: 'list'; total: number; shown: PositionView[]; more: number; owed: number };

/**
 * The widget for the vault as it is: hidden with no wallet; the locked line until the private balance is unlocked and
 * read; else the open positions, newest first, the first POSITIONS_SHOWN unless expanded, and how many settled ones
 * wait for a claim. Hidden when there is neither (lost positions are never listed). `status` defaults to open.
 */
export function positionsWidget(
  vault: { status: VaultStatus; snapshot: { positions: readonly PositionView[] } | null },
  expanded: boolean,
  status: (p: PositionView) => LineStatus = () => 'open',
): PositionsWidget {
  if (vault.status === 'no-wallet') return { view: 'hidden' };
  if (vault.status !== 'ready' || !vault.snapshot) {
    return { view: 'locked', busy: vault.status === 'unlocking' || vault.status === 'syncing' ? vault.status : null };
  }
  const all = newestFirst(vault.snapshot.positions);
  const open: PositionView[] = [];
  let owed = 0;
  for (const p of all) {
    const s = status(p);
    if (s === 'open') open.push(p);
    else if (s === 'owed') owed += 1;
  }
  if (open.length === 0 && owed === 0) return { view: 'hidden' };
  const shown = expanded ? open : open.slice(0, POSITIONS_SHOWN);
  return { view: 'list', total: open.length, shown, more: Math.max(0, open.length - POSITIONS_SHOWN), owed };
}

/**
 * What lines need read to be named: turbo rounds (PDA), launches (market id) and evidence items (item id). The widget
 * reads every held round (to leave settled ones out) and only the shown lines' launches and items.
 */
export function lineReads(shown: readonly PositionView[]): { rounds: string[]; launches: string[]; evidence: string[] } {
  const rounds = new Set<string>();
  const launches = new Set<string>();
  const evidence = new Set<string>();
  for (const p of shown) {
    const t = positionType(p);
    if (t === 'turbo' && p.market) rounds.add(p.market);
    else if (t === 'launches') launches.add(p.marketId);
    else if (t === 'evidence') evidence.add(p.marketId);
  }
  return { rounds: [...rounds], launches: [...launches], evidence: [...evidence] };
}

const outcomeTone = (outcome: number): SideTone => (outcome === 2 ? 'outcome2' : outcome === 3 ? 'outcome3' : outcome === 4 ? 'outcome4' : 'outcome1');

/** "SOL Up or Down, 5-minute round": the round's length from its open and close. */
export function turboName(r: Pick<TurboRound, 'symbol' | 'open_ts' | 'close_ts'>): string {
  const minutes = Math.round((r.close_ts - r.open_ts) / 60);
  return minutes > 0 ? `${r.symbol} Up or Down, ${minutes}-minute round` : `${r.symbol} Up or Down round`;
}

type Base = Pick<PositionLine, 'key' | 'type' | 'tag' | 'time'>;

/** The market's logo as the market cards show it: the Dashboard's custom image and category when listed there. */
function thumbOf(src: LineSources, question: string, keys: readonly string[], category: number | undefined): PositionLine['thumb'] {
  const listed = keys.map((k) => src.listed?.get(k)).find((x) => x !== undefined);
  const c = listed?.category || category || 99;
  return { url: getMarketThumbnail(question, c, listed?.thumbnailUrl), category: c };
}

function pending(base: Base, size: string): PositionLine {
  return { ...base, pending: true, name: '', side: null, tone: null, size, value: null, href: `/portfolio?type=${base.type}`, thumb: null };
}

const usdc = (micro: number | bigint | null): string | null => (micro === null ? null : formatUsdc(micro));

/** One position's line: its name, side, size, value, link and logo, as its Portfolio row shows them. */
export function positionLine(p: PositionView, src: LineSources): PositionLine {
  const type = positionType(p);
  const base: Base = { key: positionKey(p), type, tag: POSITION_TYPE_TAG[type], time: positionTime(p) };
  const line = (o: Omit<PositionLine, keyof Base | 'pending'>): PositionLine => ({ ...base, pending: false, ...o });

  switch (type) {
    case 'markets': {
      const size = `${formatShares(p.shares)} shares`;
      if (p.kind === KIND.VENUE_SHARE) {
        // VenueRow: 1 USDC a share once it won, 0 once lost, the refund (a ledger read: not shown) once cancelled.
        if (!src.venues) return pending(base, size);
        const v = src.venues.get(p.marketId);
        const outcome = p.outcome ?? 0;
        const state = venueShareState(v, outcome);
        const price = v ? (v.status === 'resolved' && v.winner !== null ? (v.winner === outcome ? 1 : 0) : (v.prices[outcome - 1] ?? null)) : null;
        const value = state === 'lost' ? 0 : state === 'refund' || price === null ? null : Number(p.shares) * price;
        const name = venueMarketName(v, p.marketId);
        return line({
          name, side: venueSide(v, outcome), tone: outcomeTone(outcome), size, value: usdc(value),
          href: `/market/${p.marketId}`, thumb: thumbOf(src, name, [p.marketId], v?.category),
        });
      }
      // PmAmmRow: the pool's price while it trades, 1 or 0 once settled.
      if (!src.pmamm) return pending(base, size);
      const m = src.pmamm.get(p.marketId);
      const state = pmAmmShareState(m, p.side);
      const price = !m ? null : m.resolved ? (state === 'claim' ? 1 : 0) : p.side === 'yes' ? m.price : 1 - m.price;
      const value = state === 'lost' ? 0 : price === null ? null : Number(p.shares) * price;
      const name = m?.name ?? `Market #${p.marketId}`;
      return line({
        name, side: sideLabel(p.side), tone: p.side === 'no' ? 'outcome2' : 'outcome1', size, value: usdc(value),
        href: m ? `/market/${m.address}` : `/portfolio?type=${type}`, thumb: thumbOf(src, name, m ? [m.address, p.marketId] : [p.marketId], undefined),
      });
    }
    case 'liquidity': {
      // LpRow: withdrawn from the market's Liquidity tab; Portfolio shows no value for it.
      const size = `${formatShares(p.shares)} units`;
      if (!src.venues) return pending(base, size);
      const v = src.venues.get(p.marketId);
      const name = venueMarketName(v, p.marketId);
      return line({
        name, side: lpSide(p), tone: 'lp', size, value: null, href: `/market/${p.marketId}`, thumb: thumbOf(src, name, [p.marketId], v?.category),
      });
    }
    case 'turbo': {
      // TurboRow: the round's symbol and what it owes the stake (won or refunded), from the round read.
      const size = formatUsdc(p.shares);
      const round = p.market ?? '';
      if (round && !src.rounds.has(round)) return pending(base, size);
      const r = round ? src.rounds.get(round) ?? null : null;
      const due = turboDue(r, p.outcome === 2 ? 2 : 1, p.shares);
      return line({
        name: r ? turboName(r) : 'Turbo round', side: turboSide(p.outcome), tone: p.outcome === 2 ? 'outcome2' : 'outcome1', size,
        value: usdc(due.amount), href: src.features.turbo && round ? `/verify/turbo/${round}` : `/portfolio?type=${type}`,
        thumb: thumbOf(src, r ? `${r.symbol} Up or Down` : 'Turbo', [], 3),
      });
    }
    case 'launches': {
      // LaunchRow: the launch's question and labels (its market's once it opened); while it funds, after its deadline or
      // once cancelled, the pledge withdraws 1:1. The exit of an opened market needs its Market account: not shown.
      const size = formatUsdc(p.shares);
      if (!src.launches.has(p.marketId) || !src.venues) return pending(base, size);
      const l = src.launches.get(p.marketId) ?? null;
      const v = src.venues.get(p.marketId);
      const due = pledgeDue(l, null, p.outcome === 2 ? 2 : 1, p.shares, src.now);
      const name = launchQuestion(l, v, p.marketId);
      const opened = l?.status === 'graduated' && src.features.venueMarkets;
      return line({
        name, side: `Pledge on ${launchSide(launchLabels(l, v), p.outcome)}`, tone: p.outcome === 2 ? 'outcome2' : 'outcome1', size,
        value: due.state === 'withdraw' ? formatUsdc(due.amount) : null,
        href: opened ? `/market/${p.marketId}` : src.features.launches && l ? `/launch/${p.marketId}` : `/portfolio?type=${type}`,
        thumb: thumbOf(src, name, [p.marketId], v?.category ?? l?.metadata?.category),
      });
    }
    case 'evidence': {
      // EvidenceRow: the stake on an item (the note's asset) sent to a venue market; its payout needs the pot: not shown.
      const size = formatUsdc(p.shares);
      const itemId = p.marketId;
      if (!src.evidence.has(itemId) || !src.venues) return pending(base, size);
      const marketId = src.evidence.get(itemId) ?? null;
      const v = marketId ? src.venues.get(marketId) : undefined;
      const question = marketId ? venueMarketName(v, marketId) : null;
      return line({
        name: question ? `Evidence stake on “${question}”` : `Evidence stake on item ${itemId.slice(0, 8)}…`, side: null, tone: null, size,
        value: null, href: `/portfolio?type=${type}`, thumb: thumbOf(src, question ?? '', marketId ? [marketId] : [], v?.category),
      });
    }
    case 'parlays':
      // ParlayRow: the ticket pays its size if every leg wins; claimed from My Parlays.
      return line({ name: 'Parlay ticket', side: null, tone: null, size: formatUsdc(p.shares), value: null, href: `/portfolio?type=${type}`, thumb: null });
  }
}
