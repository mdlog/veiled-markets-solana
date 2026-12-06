// Portfolio's type filter: a chip per type of position the wallet holds (All always), each with its count, as a radio
// group (arrow keys, Home and End move the choice; one tab stop). The Positions and Claimable tabs both show it above
// the positions table; the choice is ?type= on /portfolio (pages/MyBets.tsx). Types come from lib/solana/position-type.
import { useRef } from 'react'
import { cn } from '@/lib/utils'
import { POSITION_TYPES, type PositionCounts, type PositionFilter, type PositionType } from '@/lib/solana/position-type'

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

/** The chips shown: All, then each type with at least one position, in the filter's order. */
export const shownFilters = (counts: PositionCounts): PositionFilter[] => ['all', ...POSITION_TYPES.filter((t) => counts[t] > 0)]

/** The chip an arrow key, Home or End moves the choice to (wrapping), or null for any other key. */
export function nextFilter(shown: readonly PositionFilter[], current: PositionFilter, key: string): PositionFilter | null {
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

const countWords = (n: number, view: FilterView) => (view === 'claimable' ? `${n} to claim` : `${n} ${n === 1 ? 'position' : 'positions'}`)

export function PositionTypeFilter({ counts, value, onChange, view, className }: {
  counts: PositionCounts
  value: PositionFilter
  onChange: (f: PositionFilter) => void
  view: FilterView
  className?: string
}) {
  const shown = shownFilters(counts)
  const active = shown.includes(value) ? value : 'all'
  const chips = useRef(new Map<PositionFilter, HTMLButtonElement>())
  const onKey = (e: React.KeyboardEvent) => {
    const to = nextFilter(shown, active, e.key)
    if (!to) return
    e.preventDefault()
    chips.current.get(to)?.focus()
    if (to !== active) onChange(to)
  }
  return (
    <div role="radiogroup" aria-label="Position type" className={cn('flex flex-wrap gap-2', className)} data-testid="position-type-filter">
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
            aria-label={`${FILTER_LABEL[t]}, ${countWords(counts[t], view)}`}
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
            {FILTER_LABEL[t]}
            <span className="text-2xs tabular-nums opacity-70">{counts[t]}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * The empty state of a filter whose type has nothing in this list (a link or Back named it, or its last position
 * went), so the list falls back to All: what would be listed under it, and that every row is shown instead. A live
 * region that stays mounted, so the line is announced when it appears.
 */
export function PositionTypeEmpty({ type, view }: { type: PositionType | null; view: FilterView }) {
  return (
    <div role="status" data-testid="position-type-status">
      {type && (
        <p className="pt-3 text-xs text-surface-300" data-testid="position-type-empty" data-type={type}>
          {(view === 'claimable' ? FILTER_EMPTY_CLAIM : FILTER_EMPTY)[type]} {view === 'claimable' ? 'Showing every claim.' : 'Showing every position.'}
        </p>
      )}
    </div>
  )
}
