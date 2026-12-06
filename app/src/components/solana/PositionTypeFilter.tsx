// Portfolio's type filters: a chip per type in a list (All always), each with its count, as a radio group (arrow keys,
// Home and End move the choice; one tab stop). TypeFilter is the chip group for any list of types:
//   PositionTypeFilter  the Positions and Claimable tabs, over the positions table (lib/solana/position-type)
//   HistoryTypeFilter   the History tab, over its entries: the same chips, and Cash (lib/solana/history-type)
// The choice is one ?type= on /portfolio, shared by the tabs (pages/MyBets.tsx).
import { useRef } from 'react'
import { cn } from '@/lib/utils'
import { POSITION_TYPES, type PositionCounts, type PositionFilter, type PositionType } from '@/lib/solana/position-type'
import { HISTORY_TYPES, type HistoryCounts, type HistoryFilter, type HistoryType } from '@/lib/solana/history-type'

/** Which list the filter is over: every position (Positions) or the claimable ones (Claimable). */
export type FilterView = 'all' | 'claimable'

export const FILTER_LABEL: Record<PositionFilter, string> = {
  all: 'All', markets: 'Markets', liquidity: 'Liquidity', turbo: 'Turbo', launches: 'Launches', evidence: 'Evidence', parlays: 'Parlays',
}

/** A type's empty state on the Positions tab: what would be listed under it, in one sentence. */
export const FILTER_EMPTY: Record<PositionType, string> = {
  markets: 'No market shares: the outcome shares you buy in a market show up under Markets.',
  liquidity: 'No liquidity: what you add to a market, and the creator liquidity of a market you open, shows up under Liquidity.',
  turbo: 'No turbo stakes: a stake on a turbo Up or Down round shows up under Turbo.',
  launches: 'No launch pledges: a pledge to a market launch shows up under Launches.',
  evidence: 'No evidence stakes: the stake on evidence you send to a market shows up under Evidence.',
  parlays: 'No parlay tickets: a parlay ticket you buy shows up under Parlays.',
}

/** A type's empty state on the Claimable tab: when a claim of that type would be listed, in one sentence. */
export const FILTER_EMPTY_CLAIM: Record<PositionType, string> = {
  markets: 'No market shares to claim: they show up under Markets once their market settles for your outcome or is cancelled.',
  liquidity: "No liquidity to claim: liquidity is withdrawn from its market's Liquidity tab, not claimed here.",
  turbo: 'No turbo stakes to claim: they show up under Turbo once their round settles your way or is refunded.',
  launches: 'No launch pledges to claim: they show up under Launches once their launch closes without opening, is cancelled, or its market is final.',
  evidence: 'No evidence stakes to claim: they show up under Evidence once their market resolves or is cancelled.',
  parlays: 'No parlay tickets to claim here: a ticket is claimed in My Parlays once every leg is final.',
}

/** The History tab's chip labels: the position types' own, and Cash. */
export const HISTORY_LABEL: Record<HistoryFilter, string> = { ...FILTER_LABEL, cash: 'Cash' }

/** A type's empty state on the History tab: what would be listed under it, in one sentence. */
export const HISTORY_EMPTY: Record<HistoryType, string> = {
  cash: 'No deposits or withdrawals: moving USDC into or out of your private balance shows up under Cash.',
  markets: 'No market trades: buying, selling, redeeming or refunding market shares shows up under Markets.',
  liquidity: 'No liquidity entries: adding or withdrawing liquidity, or opening a market, shows up under Liquidity.',
  turbo: 'No turbo entries: a bet on a turbo Up or Down round, or its claim, shows up under Turbo.',
  launches: 'No launch entries: a pledge to a market launch, or its withdrawal or exit, shows up under Launches.',
  evidence: 'No evidence entries: evidence you send to a market, or a claim on its stake, shows up under Evidence.',
  parlays: 'No parlay entries: buying a parlay ticket, or claiming one, shows up under Parlays.',
}

/** The chips shown over a list: All, then each of `types` with at least one entry, in that order. */
export function shownTypes<T extends string>(types: readonly T[], counts: Readonly<Record<'all' | T, number>>): ('all' | T)[] {
  return ['all', ...types.filter((t) => counts[t] > 0)]
}

/** The chips shown on Positions and Claimable. */
export const shownFilters = (counts: PositionCounts): PositionFilter[] => shownTypes(POSITION_TYPES, counts)

/** The chip an arrow key, Home or End moves the choice to (wrapping), or null for any other key. */
export function nextFilter<F extends string>(shown: readonly F[], current: F, key: string): F | null {
  if (shown.length === 0) return null
  const i = Math.max(0, shown.indexOf(current))
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown': return shown[(i + 1) % shown.length]
    case 'ArrowLeft':
    case 'ArrowUp': return shown[(i - 1 + shown.length) % shown.length]
    case 'Home': return shown[0]
    case 'End': return shown[shown.length - 1]
    default: return null
  }
}

const positionWords = (n: number, view: FilterView) => (view === 'claimable' ? `${n} to claim` : `${n} ${n === 1 ? 'position' : 'positions'}`)
const entryWords = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`

/**
 * A type filter over any list: All, then each of `types` the list has, with its count. `label` names the radio group
 * for screen readers; each chip is named by its label and `countWords` of its count ("Evidence, 2 positions").
 */
export function TypeFilter<T extends string>({ types, counts, value, onChange, labels, label, countWords, testId, className }: {
  /** Every type the list can have, in the order the chips go after All. */
  types: readonly T[]
  counts: Readonly<Record<'all' | T, number>>
  value: 'all' | T
  onChange: (f: 'all' | T) => void
  labels: Readonly<Record<'all' | T, string>>
  label: string
  countWords: (n: number) => string
  testId: string
  className?: string
}) {
  const shown = shownTypes(types, counts)
  const active = shown.includes(value) ? value : 'all'
  const chips = useRef(new Map<'all' | T, HTMLButtonElement>())
  const onKey = (e: React.KeyboardEvent) => {
    const to = nextFilter(shown, active, e.key)
    if (!to) return
    e.preventDefault()
    chips.current.get(to)?.focus()
    if (to !== active) onChange(to)
  }
  return (
    <div role="radiogroup" aria-label={label} className={cn('flex flex-wrap gap-2', className)} data-testid={testId}>
      {shown.map((t) => {
        const on = t === active
        return (
          <button
            key={t}
            ref={(el) => {
              if (el) chips.current.set(t, el)
              else chips.current.delete(t)
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`${labels[t]}, ${countWords(counts[t])}`}
            tabIndex={on ? 0 : -1}
            data-type={t}
            // Also on the checked chip: All clears a type the list has none of (and its line below).
            onClick={() => onChange(t)}
            onKeyDown={onKey}
            className={cn(
              'inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
              'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400',
              on
                ? 'border-brand-400/[0.2] bg-brand-400/[0.12] text-brand-400'
                : 'border-white/[0.04] bg-white/[0.02] text-surface-200 hover:bg-white/[0.04] hover:text-white',
            )}
          >
            {labels[t]}
            <span className="text-2xs tabular-nums opacity-70">{counts[t]}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The Positions and Claimable tabs' filter: "Position type", counted in positions (or claims on Claimable). */
export function PositionTypeFilter({ counts, value, onChange, view, className }: {
  counts: PositionCounts
  value: PositionFilter
  onChange: (f: PositionFilter) => void
  view: FilterView
  className?: string
}) {
  return (
    <TypeFilter
      types={POSITION_TYPES} counts={counts} value={value} onChange={onChange} labels={FILTER_LABEL} label="Position type"
      countWords={(n) => positionWords(n, view)} testId="position-type-filter" className={className}
    />
  )
}

/** The History tab's filter: "History type", Cash first, counted in entries. */
export function HistoryTypeFilter({ counts, value, onChange, className }: {
  counts: HistoryCounts
  value: HistoryFilter
  onChange: (f: HistoryFilter) => void
  className?: string
}) {
  return (
    <TypeFilter
      types={HISTORY_TYPES} counts={counts} value={value} onChange={onChange} labels={HISTORY_LABEL} label="History type"
      countWords={entryWords} testId="history-type-filter" className={className}
    />
  )
}

/**
 * The empty state of a filter whose type has nothing in its list (a link, Back or another tab named it, or its last
 * entry went), so the list falls back to All: what would be listed under it, and that everything is shown instead. A
 * live region that stays mounted, so the line is announced when it appears.
 */
function TypeEmpty({ testId, type, text }: { testId: string; type: string | null; text: string | null }) {
  return (
    <div role="status" data-testid={`${testId}-status`}>
      {type && text && (
        <p className="pt-3 text-xs text-surface-300" data-testid={`${testId}-empty`} data-type={type}>
          {text}
        </p>
      )}
    </div>
  )
}

export function PositionTypeEmpty({ type, view }: { type: PositionType | null; view: FilterView }) {
  const claim = view === 'claimable'
  const text = type && `${(claim ? FILTER_EMPTY_CLAIM : FILTER_EMPTY)[type]} ${claim ? 'Showing every claim.' : 'Showing every position.'}`
  return <TypeEmpty testId="position-type" type={type} text={text} />
}

export function HistoryTypeEmpty({ type }: { type: HistoryType | null }) {
  return <TypeEmpty testId="history-type" type={type} text={type && `${HISTORY_EMPTY[type]} Showing every entry.`} />
}
