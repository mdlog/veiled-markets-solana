// What kind of position a Portfolio row is: market shares, liquidity, a turbo stake, a launch pledge, an evidence stake
// or a parlay ticket. Pure: Portfolio's positions table (components/solana/PrivateAccount.tsx) picks each row's
// component by it, and its type filter (components/solana/PositionTypeFilter.tsx, ?type= on /portfolio) counts and
// filters by it, so a row always sits under the chip that counts it.
import { KIND } from './config';
import type { PositionView } from './engine';

export type PositionType = 'markets' | 'liquidity' | 'turbo' | 'launches' | 'evidence' | 'parlays';
/** A filter: every position, or one type. */
export type PositionFilter = 'all' | PositionType;

/** The types in the order the filter lists them. */
export const POSITION_TYPES: readonly PositionType[] = ['markets', 'liquidity', 'turbo', 'launches', 'evidence', 'parlays'];

/** One position's type in a word, as the Dashboard's Your positions widget tags its lines. */
export const POSITION_TYPE_TAG: Record<PositionType, string> = {
  markets: 'Market', liquidity: 'Liquidity', turbo: 'Turbo', launches: 'Launch', evidence: 'Evidence', parlays: 'Parlay',
};

/**
 * A position's type, by its note kind:
 *   markets    venue outcome shares (kind 6 with an outcome) and pm-AMM shares (kind 2, the default, and any other kind)
 *   liquidity  venue LP units (kind 3, either class: 1 is the creator's founder LP), and a kind-6 note with no outcome
 *   launches   a launch pledge: a kind-4 note minted with a Launch as its venue account (`launch`)
 *   turbo      any other kind-4 note: a turbo stake
 *   evidence   kind 7
 *   parlays    kind 5
 */
export function positionType(p: Pick<PositionView, 'kind' | 'outcome' | 'launch'>): PositionType {
  switch (p.kind) {
    case KIND.TURBO: return p.launch ? 'launches' : 'turbo';
    case KIND.EVIDENCE: return 'evidence';
    case KIND.PARLAY: return 'parlays';
    case KIND.LP: return 'liquidity';
    case KIND.VENUE_SHARE: return p.outcome ? 'markets' : 'liquidity';
    default: return 'markets';
  }
}

export type PositionCounts = Record<PositionFilter, number>;

/** How many positions of each type, and in all. */
export function countPositionTypes(positions: readonly Pick<PositionView, 'kind' | 'outcome' | 'launch'>[]): PositionCounts {
  const counts: PositionCounts = { all: positions.length, markets: 0, liquidity: 0, turbo: 0, launches: 0, evidence: 0, parlays: 0 };
  for (const p of positions) counts[positionType(p)]++;
  return counts;
}

/** A `?type=` value as a type, or null when it names none (missing, 'all', or unknown). */
export function readPositionType(raw: string | null | undefined): PositionType | null {
  return POSITION_TYPES.find((t) => t === raw) ?? null;
}

/** The filter a `?type=` value selects: its type while there is at least one such position, else all. */
export function selectedFilter(raw: string | null | undefined, counts: PositionCounts): PositionFilter {
  const t = readPositionType(raw);
  return t && counts[t] > 0 ? t : 'all';
}
