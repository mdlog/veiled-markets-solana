// What kind of entry a line of Portfolio's History is: cash in or out of the private balance, a market trade, liquidity,
// a turbo bet, a launch pledge, an evidence stake or a parlay ticket. Pure: the History tab's type filter
// (components/solana/PositionTypeFilter.tsx, the same chips as Positions, plus Cash) counts and filters by it.
//
// The filter is the ?type= on /portfolio that Positions and Claimable read too, so a type picked on one tab stays
// picked on the others while their lists have it. Cash is History's own: Positions reads ?type=cash as All
// (readPositionType does not know it).
import type { HistoryEntry } from './engine';
import { POSITION_TYPES, type PositionType } from './position-type';

export type HistoryType = 'cash' | PositionType;
/** A filter: every entry, or one type. */
export type HistoryFilter = 'all' | HistoryType;

/** The types in the order the filter lists them: Cash, then the position types in their own order. */
export const HISTORY_TYPES: readonly HistoryType[] = ['cash', ...POSITION_TYPES];

/** What the classifier reads of an entry: its action, and the flags the scan set from the note it touched. */
export type HistoryFacts = Pick<HistoryEntry, 'kind' | 'venue' | 'outcome' | 'turbo' | 'launch' | 'parlay' | 'evidence'>;

/**
 * An entry's type. The flags (set from the note the transaction minted or spent) win over the action where they
 * disagree, since launches go through the turbo action codes:
 *   launches   `launch` (a pledge, a withdrawal or an exit: TURBO_BET or TURBO_CLAIM on a Launch or the market it opened)
 *   parlays    `parlay`, or a parlay_* action
 *   evidence   `evidence`, or an evidence_* action (commit, claim, advance)
 *   turbo      `turbo`, or a turbo_* action with no launch
 *   liquidity  lp_add, lp_withdraw, and create (opening a market seeds the creator's liquidity, the founder LP note
 *              that Positions lists under Liquidity)
 *   markets    buy, sell, redeem and refund of market shares, pm-AMM and venue
 *   cash       deposit and withdraw
 * A `venue` entry is a market's shares or LP units, never cash: its action says which, or else its note (an outcome is
 * shares, none is LP units).
 */
export function historyType(e: HistoryFacts): HistoryType {
  if (e.launch) return 'launches';
  if (e.parlay) return 'parlays';
  if (e.evidence) return 'evidence';
  if (e.turbo) return 'turbo';
  const byKind = kindType(e.kind);
  if (e.venue && byKind !== 'markets' && byKind !== 'liquidity') return e.outcome ? 'markets' : 'liquidity';
  return byKind;
}

function kindType(kind: HistoryEntry['kind']): HistoryType {
  switch (kind) {
    case 'deposit':
    case 'withdraw':
      return 'cash';
    case 'lp_add':
    case 'lp_withdraw':
    case 'create':
      return 'liquidity';
    case 'turbo_bet':
    case 'turbo_claim':
      return 'turbo';
    case 'parlay_buy':
    case 'parlay_claim':
      return 'parlays';
    case 'evidence_commit':
    case 'evidence_claim':
    case 'evidence_advance':
      return 'evidence';
    default:
      // buy, sell, redeem, refund
      return 'markets';
  }
}

export type HistoryCounts = Record<HistoryFilter, number>;

/** How many entries of each type, and in all. */
export function countHistoryTypes(entries: readonly HistoryFacts[]): HistoryCounts {
  const counts: HistoryCounts = { all: entries.length, cash: 0, markets: 0, liquidity: 0, turbo: 0, launches: 0, evidence: 0, parlays: 0 };
  for (const e of entries) counts[historyType(e)]++;
  return counts;
}

/** The entries a filter shows, in their order: all of them, or those of its type. */
export function filterHistory<E extends HistoryFacts>(entries: E[], filter: HistoryFilter): E[] {
  return filter === 'all' ? entries : entries.filter((e) => historyType(e) === filter);
}

/** A `?type=` value as a history type, or null when it names none (missing, 'all', or unknown). */
export function readHistoryType(raw: string | null | undefined): HistoryType | null {
  return HISTORY_TYPES.find((t) => t === raw) ?? null;
}

/** The filter a `?type=` value selects on History: its type while there is at least one such entry, else all. */
export function selectedHistoryFilter(raw: string | null | undefined, counts: HistoryCounts): HistoryFilter {
  const t = readHistoryType(raw);
  return t && counts[t] > 0 ? t : 'all';
}

/**
 * The search string with `?type=` set to a filter (All removes it), every other parameter kept: what a chip on any of
 * Portfolio's tabs writes to the URL.
 */
export function withTypeParam(search: string, filter: HistoryFilter): string {
  const q = new URLSearchParams(search);
  if (filter === 'all') q.delete('type');
  else q.set('type', filter);
  const s = q.toString();
  return s ? `?${s}` : '';
}
