// The evidence forecast chart's time axis: a label says the day as soon as the chart spans more than one day, so
// "11:12 PM" then "11:58 PM" can no longer be two different days that read as the same evening.
import { describe, expect, it } from 'vitest';
import { forecastTickLabel, forecastTickGap } from './forecast-axis';

const at = (iso: string) => Date.parse(iso) / 1000;
const opts = { locale: 'en-GB', timeZone: 'UTC' };

describe('forecastTickLabel', () => {
  it('shows the time alone while the chart stays within one day', () => {
    const from = at('2026-12-04T08:00:00Z');
    const to = at('2026-12-04T20:00:00Z');
    expect(forecastTickLabel(at('2026-12-04T15:58:00Z'), from, to, opts)).toBe('15:58');
  });

  it('adds the day when the chart crosses midnight, even within 24 hours', () => {
    const from = at('2026-12-03T15:12:00Z');
    const to = at('2026-12-04T23:04:00Z');
    expect(forecastTickLabel(from, from, to, opts)).toBe('3 Dec 15:12');
    expect(forecastTickLabel(at('2026-12-04T15:58:00Z'), from, to, opts)).toBe('4 Dec 15:58');
    expect(forecastTickLabel(at('2026-12-04T01:00:00Z'), at('2026-12-03T22:00:00Z'), at('2026-12-04T02:00:00Z'), opts)).toBe('4 Dec 01:00');
  });

  it('shows the date alone over three days or more', () => {
    const from = at('2026-12-03T15:12:00Z');
    const to = at('2026-12-09T12:00:00Z');
    expect(forecastTickLabel(at('2026-12-05T06:00:00Z'), from, to, opts)).toBe('5 Dec');
  });

  it('leaves more room between the longer labels', () => {
    expect(forecastTickGap(at('2026-12-04T08:00:00Z'), at('2026-12-04T20:00:00Z'), opts)).toBe(40);
    expect(forecastTickGap(at('2026-12-03T15:12:00Z'), at('2026-12-04T23:04:00Z'), opts)).toBeGreaterThan(40);
  });
});
