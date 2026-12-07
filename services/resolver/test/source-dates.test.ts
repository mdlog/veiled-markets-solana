// The newest date in a source's text, and the note when it is long past (source-dates.ts): ISO and day-first dates,
// impossible dates and far-future ones left out, the 180-day threshold, and the real case it was written for (DVK's
// ZIURS turnout file, which still held the 2022 template the day after the 2026 vote).
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { STALE_AFTER_DAYS, newestDate, staleNote, staleSource } from '../src/source-dates.js';

const NOW = new Date('2026-12-07T05:00:00Z');
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

test('finds ISO dates (with or without a time) and day-first dates with dots, and keeps the newest', () => {
  assert.equal(iso(newestDate('"datum":"2022-11-08T13:25:00Z" and 2021-01-02', NOW)), '2022-11-08');
  assert.equal(iso(newestDate('Objavljeno 8.11.2022, posodobljeno 06. 12. 2026', NOW)), '2026-12-06');
  assert.equal(iso(newestDate('no dates here, only 1698642 voters and 0.4646', NOW)), null);
});

test('leaves out impossible dates, slashed dates and dates more than a year ahead', () => {
  assert.equal(iso(newestDate('2022-13-40 and 31.02.2024 and 11/08/2026', NOW)), null);
  assert.equal(iso(newestDate('next vote 2030-05-01; last update 2022-11-08', NOW)), '2022-11-08');
  assert.equal(iso(newestDate('schedule to 2027-06-30; seen 2022-11-08', NOW)), '2027-06-30');
});

test(`stale when the newest date is more than ${STALE_AFTER_DAYS} days old; the note names the date and the days`, () => {
  assert.equal(staleSource('updated 2026-06-10', NOW), null);
  assert.deepEqual(staleSource('updated 2026-06-09', NOW), { newest: '2026-06-09', days: 181 });
  assert.equal(staleSource('no date', NOW), null);
  assert.equal(staleNote(null, NOW), '');
  assert.equal(staleNote('updated 2026-12-01', NOW), '');
});

test('DVK\'s ZIURS turnout file as the AI read it on 7 Dec 2026 is stale', () => {
  const ziurs = '{"datum":"2022-11-08T13:25:00Z","cas_udelezba":"19:00","slovenija":{"upr_red":1698627,"upr":1698642,"gl":789192,"prc":0.4646}}';
  assert.deepEqual(staleSource(ziurs, NOW), { newest: '2022-11-08', days: 1490 });
  assert.match(staleNote(ziurs, NOW), /^The newest date written in the source text is 2022-11-08, 1,490 days before the current time\./);
});
