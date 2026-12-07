// The newest date in a source's text, and the note when it is long past (source-dates.ts): ISO and day-first dates,
// impossible dates and far-future ones left out, the 180-day threshold, and the real case it was written for (DVK's
// ZIURS turnout file, which still held the 2022 template the day after the 2026 vote).
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { STALE_AFTER_DAYS, UNIX_TIMES_MAX, newestDate, staleNote, staleSource, unixTimes, unixTimesNote } from '../src/source-dates.js';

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

test('numbers that read as Unix times: seconds and milliseconds within five years, each once, in time order', () => {
  // Coinbase's daily candles as read on 7 Dec 2026: the row of 7 December was taken for that of 4, 5 and 6 December.
  const candles = '[[1796688000,56.56,56.56,56.56,56.56,0],[1796601600,59.1,62.94,61.15,59.21,2396233.06691847],[1796601600,1,1,1,1,1]]';
  assert.deepEqual(unixTimes(candles, NOW).map((t) => [t.written, t.at.toISOString()]), [
    ['1796601600', '2026-12-07T00:00:00.000Z'],
    ['1796688000', '2026-12-08T00:00:00.000Z'],
  ]);
  assert.deepEqual(unixTimes('{"t":1796619600000}', NOW).map((t) => t.at.toISOString()), ['2026-12-07T05:00:00.000Z']);
  // Not times: other lengths, a fraction's digits, a longer number, a time more than five years away.
  for (const text of ['179660160', '17966016001', '0.1796601600', '2396233066', '1500000000', '12345678901234']) {
    assert.deepEqual(unixTimes(text, NOW), [], text);
  }
  assert.equal(unixTimes('at 1796601600.5 exactly', NOW).length, 1, 'seconds with a fraction');
});

test('at most 16 of them get a line: the ones nearest the current time', () => {
  const day = 86_400;
  const base = 1796601600; // 7 Dec 2026 00:00 UTC
  const text = Array.from({ length: 40 }, (_, i) => base - i * day).join(',');
  const got = unixTimes(text, NOW);
  assert.equal(got.length, UNIX_TIMES_MAX);
  assert.equal(got.at(-1)!.written, String(base));
  assert.equal(got[0]!.written, String(base - 15 * day));
});

test('the note names each with its weekday and UTC time, and is empty without any', () => {
  assert.equal(
    unixTimesNote('[[1796601600,59.1]]', NOW),
    'Numbers in the text above that read as Unix times, with their calendar time (worked out by the resolver: these lines are not part of the text, so they are never its characters):\n1796601600 = Monday 2026-12-07 00:00:00 UTC',
  );
  assert.equal(unixTimesNote('Kp 2.67 at 2026-12-07T18:00', NOW), '');
  assert.equal(unixTimesNote(null, NOW), '');
  assert.equal(unixTimesNote('1796601600', new Date('never')), '');
});
