// The evidence forecast chart's time axis (EvidencePanel): the time alone within one day, the day and the time once the
// chart crosses midnight, the day alone over three days or more.

export interface AxisFormat {
  /** BCP 47 locale; the browser's when left out. */
  locale?: string
  /** IANA zone; the browser's when left out. */
  timeZone?: string
}

const DAY = 86_400

type Mode = 'time' | 'day-time' | 'day'

function modeOf(from: number, to: number, f: AxisFormat): Mode {
  if (to - from >= 3 * DAY) return 'day'
  const day = (t: number) => new Date(t * 1000).toLocaleDateString(f.locale, { timeZone: f.timeZone })
  return day(from) === day(to) ? 'time' : 'day-time'
}

/** The label at time t (unix seconds) of a chart running from `from` to `to`. */
export function forecastTickLabel(t: number, from: number, to: number, f: AxisFormat = {}): string {
  const d = new Date(t * 1000)
  const date = () => d.toLocaleDateString(f.locale, { day: 'numeric', month: 'short', timeZone: f.timeZone })
  const time = () => d.toLocaleTimeString(f.locale, { hour: '2-digit', minute: '2-digit', timeZone: f.timeZone })
  switch (modeOf(from, to, f)) {
    case 'time':
      return time()
    case 'day':
      return date()
    default:
      return `${date()} ${time()}`
  }
}

/** The least room (px) between two labels: more for the longer day-and-time labels. */
export function forecastTickGap(from: number, to: number, f: AxisFormat = {}): number {
  return modeOf(from, to, f) === 'day-time' ? 70 : 40
}
