// Exact times in Portfolio: when a position was opened and when each history entry happened, from the block time of
// the transaction that made the note (GET /v1/tree `block_time`). Shown in the visitor's own time zone to the second,
// with the zone named ("6 Dec 2026, 09:39:04 GMT+8"), the UTC ISO time in a tooltip, and "time unknown" when the
// chain gave none (never 1 Jan 1970).
//
// Every time here is unix SECONDS, like the notes' and history entries' `t` (lib/solana/engine.ts) and
// format.relativeTime. 0, null, undefined or anything not a positive finite number means unknown.
export const TIME_UNKNOWN = 'time unknown'
/** The tooltip of a time the chain did not give. */
export const TIME_UNKNOWN_TITLE = 'The chain gave no block time for this transaction.'

/** The last second a JavaScript Date can hold. */
const MAX_DATE_SEC = 8.64e12

/** True for a usable unix-seconds time. */
export function isKnownTime(t: number | null | undefined): t is number {
  return typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= MAX_DATE_SEC
}

export interface ExactTimeOptions {
  /** An IANA zone ("Asia/Makassar"); default: the visitor's own. */
  timeZone?: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** One formatter per zone: the parts, in English, with 24-hour time to the second and the zone as an offset. */
function formatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? ''
  let f = formatters.get(key)
  if (!f) {
    const base: Intl.DateTimeFormatOptions = {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }
    try {
      f = new Intl.DateTimeFormat('en-US', { ...base, timeZoneName: 'shortOffset' })
    } catch {
      // A browser from before 'shortOffset' (Safari < 15.4): its short zone name ("GMT+8" for most zones, "PST" in the US).
      f = new Intl.DateTimeFormat('en-US', { ...base, timeZoneName: 'short' })
    }
    formatters.set(key, f)
  }
  return f
}

/** "GMT+0" (and "GMT-0", "UTC") read as "GMT"; every other label as the engine gives it ("GMT+8", "GMT+5:30"). */
const zoneLabel = (z: string) => (/^(GMT|UTC)([+-]0(:00)?)?$/.test(z) ? 'GMT' : z)

/** A time's pieces: date "6 Dec 2026", time "09:39:04", zone "GMT+8"; null when unknown. */
export function exactTimeParts(t: number | null | undefined, opts: ExactTimeOptions = {}): { date: string; time: string; zone: string } | null {
  if (!isKnownTime(t)) return null
  const parts = Object.fromEntries(formatter(opts.timeZone).formatToParts(new Date(t * 1000)).map((p) => [p.type, p.value]))
  // Some engines still write midnight as 24 with h23 asked for; it is 00.
  const hour = parts.hour === '24' ? '00' : parts.hour
  return {
    date: `${parts.day} ${parts.month} ${parts.year}`,
    time: `${hour}:${parts.minute}:${parts.second}`,
    zone: zoneLabel(parts.timeZoneName ?? ''),
  }
}

/** "6 Dec 2026, 09:39:04 GMT+8": the visitor's (or `timeZone`'s) date and time to the second, with the zone. */
export function formatExactTime(t: number | null | undefined, opts: ExactTimeOptions = {}): string {
  const p = exactTimeParts(t, opts)
  return p ? `${p.date}, ${p.time} ${p.zone}`.trim() : TIME_UNKNOWN
}

/** "2026-12-06T01:39:04Z": the UTC time to the second, for `<time dateTime>` and tooltips; null when unknown. */
export function utcIso(t: number | null | undefined): string | null {
  return isKnownTime(t) ? new Date(Math.floor(t) * 1000).toISOString().replace('.000Z', 'Z') : null
}

/** The tooltip of a time: "2026-12-06T01:39:04Z (UTC)", or why there is none. */
export function exactTimeTitle(t: number | null | undefined): string {
  const iso = utcIso(t)
  return iso ? `${iso} (UTC)` : TIME_UNKNOWN_TITLE
}
