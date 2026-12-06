// Exact times as Portfolio shows them: seconds kept, the zone named, the UTC ISO for tooltips, and "time unknown"
// (never 1970) when the chain gave no block time. Zones are passed explicitly so the test reads the same anywhere.
import { describe, expect, it } from 'vitest'
import { exactTimeParts, exactTimeTitle, formatExactTime, isKnownTime, TIME_UNKNOWN, utcIso } from './exact-time'

/** 6 Dec 2026, 01:39:04 UTC, in unix seconds. */
const T = Date.UTC(2026, 11, 6, 1, 39, 4) / 1000

describe('formatExactTime', () => {
  it('writes the local date and time to the second, with the zone as an offset', () => {
    expect(formatExactTime(T, { timeZone: 'Asia/Makassar' })).toBe('6 Dec 2026, 09:39:04 GMT+8')
    expect(formatExactTime(T, { timeZone: 'Asia/Kolkata' })).toBe('6 Dec 2026, 07:09:04 GMT+5:30')
    // The local date can be the day before UTC's.
    expect(formatExactTime(T, { timeZone: 'America/New_York' })).toBe('5 Dec 2026, 20:39:04 GMT-5')
  })

  it('keeps every second, and writes midnight as 00', () => {
    expect(formatExactTime(T + 1, { timeZone: 'Asia/Makassar' })).toBe('6 Dec 2026, 09:39:05 GMT+8')
    expect(formatExactTime(T + 56, { timeZone: 'Asia/Makassar' })).toBe('6 Dec 2026, 09:40:00 GMT+8')
    expect(formatExactTime(Date.UTC(2026, 11, 6) / 1000, { timeZone: 'UTC' })).toBe('6 Dec 2026, 00:00:00 GMT')
  })

  it('names UTC itself GMT, whatever the engine calls a zero offset', () => {
    expect(exactTimeParts(T, { timeZone: 'UTC' })).toEqual({ date: '6 Dec 2026', time: '01:39:04', zone: 'GMT' })
    expect(exactTimeParts(T, { timeZone: 'Europe/London' })?.zone).toBe('GMT')
  })

  it("uses the visitor's own zone by default, and still names it", () => {
    expect(formatExactTime(T)).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}:\d{2} (GMT([+-]\d{1,2}(:\d{2})?)?|[A-Z]{2,5})$/)
  })

  it('says "time unknown" for a missing time, never 1970', () => {
    for (const t of [null, undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1e20]) {
      expect(formatExactTime(t)).toBe(TIME_UNKNOWN)
      expect(exactTimeParts(t)).toBeNull()
      expect(utcIso(t)).toBeNull()
      expect(isKnownTime(t)).toBe(false)
    }
    expect(TIME_UNKNOWN).toBe('time unknown')
  })
})

describe('utcIso and exactTimeTitle', () => {
  it('give the UTC time to the second for the tooltip', () => {
    expect(utcIso(T)).toBe('2026-12-06T01:39:04Z')
    expect(exactTimeTitle(T)).toBe('2026-12-06T01:39:04Z (UTC)')
    expect(isKnownTime(T)).toBe(true)
  })

  it('explain a missing time instead', () => {
    expect(exactTimeTitle(null)).toMatch(/no block time/)
    expect(exactTimeTitle(0)).not.toMatch(/1970/)
  })
})
