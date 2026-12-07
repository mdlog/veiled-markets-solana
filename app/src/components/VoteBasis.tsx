// What a vote of the AI resolver (or a team reading) rests on, from its receipt: the characters of the source it
// quotes, from when the result is final under the market's rules, and when the source was read. The resolver, not the
// model, checked the quote against the text it read and the time against the clock before the vote went out.
import type { VoteBasis as Basis } from '@/lib/solana/evidence'

export function VoteBasis({ basis, className = '' }: { basis: Basis | null; className?: string }) {
  if (!basis) return null
  const rows: Array<{ label: string; value: string; quote?: boolean }> = [
    ...(basis.quote
      ? [{ label: 'Quoted from the source', value: basis.quote, quote: true }]
      : basis.sourceShows
        ? [{ label: 'The source shows', value: basis.sourceShows }]
        : []),
    ...(basis.finalAt ? [{ label: 'Result final from', value: basis.finalAt }] : []),
    basis.readings.length > 1
      ? { label: 'Two readings agreed', value: basis.readings.join(' and ') }
      : { label: 'One reading', value: basis.readings[0] ?? '' },
  ]
  return (
    <dl className={`space-y-1.5 text-xs ${className}`} data-testid="vote-basis">
      {rows.map((r) => (
        <div key={r.label} className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[10.5rem_1fr]">
          <dt className="text-surface-300">{r.label}</dt>
          <dd className={r.quote ? 'break-words font-mono text-[0.6875rem] leading-relaxed text-white' : 'tabular-nums text-surface-200'}>{r.value}</dd>
        </div>
      ))}
    </dl>
  )
}
