// A block time as Portfolio shows it (lib/solana/exact-time): the visitor's local date and time to the second with
// the zone, the UTC ISO time in the tooltip, and "time unknown" when the chain gave none. The date and the time each
// stay on one line, so a narrow screen breaks the text between them.
import { relativeTime } from '@/lib/solana/format'
import { exactTimeParts, exactTimeTitle, TIME_UNKNOWN, utcIso } from '@/lib/solana/exact-time'

/** `t`: unix seconds (0, null or undefined when unknown). `relative`: lead with "2 hours ago · ". */
export function ExactTime({ t, relative, className }: { t: number | null | undefined; relative?: boolean; className?: string }) {
  const p = exactTimeParts(t)
  if (!p || typeof t !== 'number') return <span className={className} title={exactTimeTitle(t)}>{TIME_UNKNOWN}</span>
  return (
    <time dateTime={utcIso(t) ?? undefined} title={exactTimeTitle(t)} className={className}>
      {relative && <span className="whitespace-nowrap">{relativeTime(t)} ·</span>}
      {relative && ' '}
      <span className="whitespace-nowrap">{p.date},</span> <span className="whitespace-nowrap">{p.time} {p.zone}</span>
    </time>
  )
}
