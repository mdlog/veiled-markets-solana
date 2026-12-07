/** Formatting. Every amount carries its unit (DESIGN.md section 13). Raw amounts are 6-decimal base units. */

export const MICRO = 1_000_000

export function fromMicro(raw: number | bigint): number {
  return Number(raw) / MICRO
}

export function toMicro(units: number): number {
  return Math.round(units * MICRO)
}

const usd2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num2 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/** 12345678 -> "12.35 USDC" */
export function formatUsdc(raw: number | bigint, opts: { unit?: boolean; compact?: boolean } = {}): string {
  const v = fromMicro(raw)
  const s = opts.compact && Math.abs(v) >= 10_000 ? compact.format(v) : usd2.format(v)
  return opts.unit === false ? s : `${s} USDC`
}

/** A gain or a loss: 2210000 -> "+2.21 USDC", -590000 -> "−0.59 USDC" (a true minus sign), 0 -> "±0.00 USDC". */
export function formatUsdcChange(raw: number | bigint, opts: { unit?: boolean } = {}): string {
  const v = fromMicro(raw)
  const s = `${v > 0 ? '+' : v < 0 ? '−' : '±'}${usd2.format(Math.abs(v))}`
  return opts.unit === false ? s : `${s} USDC`
}

/** Outcome shares in base units -> "212.4 YES" */
export function formatShares(raw: number | bigint, side?: Side, opts: { unit?: boolean } = {}): string {
  const s = num2.format(fromMicro(raw))
  if (opts.unit === false || !side) return s
  return `${s} ${side === 'yes' ? 'YES' : 'NO'}`
}

/** 0.4712 -> "47.1¢" (price of one share that pays 1 USDC) */
export function formatCents(price: number): string {
  const c = price * 100
  if (c > 0 && c < 0.1) return '<0.1¢'
  if (c < 100 && c > 99.9) return '>99.9¢'
  return `${c.toFixed(1)}¢`
}

/** 0.4712 -> "47.1%" */
export function formatPct(p: number, digits = 1): string {
  return `${(p * 100).toFixed(digits)}%`
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`
}

/** Middle-truncate an address: "7xKX…9fGh" */
export function shortAddress(a: string, head = 4, tail = 4): string {
  if (a.length <= head + tail + 1) return a
  return `${a.slice(0, head)}…${a.slice(-tail)}`
}

export type Side = 'yes' | 'no'

export function sideLabel(side: Side): 'YES' | 'NO' {
  return side === 'yes' ? 'YES' : 'NO'
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** Relative time from a unix-seconds timestamp: "in 3 days", "5 minutes ago". */
export function relativeTime(tsSec: number, nowSec = Date.now() / 1000): string {
  const d = tsSec - nowSec
  const a = Math.abs(d)
  if (a < 60) return rtf.format(Math.round(d), 'second')
  if (a < 3600) return rtf.format(Math.round(d / 60), 'minute')
  if (a < 86400) return rtf.format(Math.round(d / 3600), 'hour')
  if (a < 86400 * 45) return rtf.format(Math.round(d / 86400), 'day')
  return rtf.format(Math.round(d / (86400 * 30)), 'month')
}

/** Compact countdown: "2d 4h", "3h 12m", "8m 03s", "ended" */
export function countdown(endSec: number, nowSec = Date.now() / 1000): string {
  let s = Math.floor(endSec - nowSec)
  if (s <= 0) return 'ended'
  const d = Math.floor(s / 86400)
  s -= d * 86400
  const h = Math.floor(s / 3600)
  s -= h * 3600
  const m = Math.floor(s / 60)
  s -= m * 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m ${String(s).padStart(2, '0')}s`
}

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
})

export function formatDate(tsSec: number): string {
  return dateFmt.format(new Date(tsSec * 1000))
}

/** Parse a user-typed USDC amount ("1,234.5") to base units; null if invalid. At most 6 decimals. */
export function parseAmount(input: string): number | null {
  const s = input.replace(/[,\s_]/g, '')
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null
  const [whole = '0', frac = ''] = s.split('.')
  if (frac.length > 6) return null
  const raw = Number(whole) * MICRO + Number((frac + '000000').slice(0, 6))
  return Number.isSafeInteger(raw) ? raw : null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "7 Dec 2026, 12:00 UTC": a moment to the minute, in UTC whatever the reader's zone (a market's times are UTC). */
export function utcMinute(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}
