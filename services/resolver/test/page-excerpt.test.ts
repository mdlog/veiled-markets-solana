import { assert, describe, expect, it } from 'vitest';
import { PAGE_CHARS, cutMark, noteFigures, pageExcerpt, pageHeading } from '../src/page-excerpt.js';

/** A gauge feed as PEGELONLINE serves it: one reading every 15 minutes, oldest first. */
function feed(rows: number, value: (i: number) => number, start = Date.UTC(2026, 11, 1, 0, 0)): string {
  const out: string[] = [];
  for (let i = 0; i < rows; i++) {
    const t = new Date(start + i * 900_000).toISOString().slice(0, 19);
    out.push(`{"timestamp":"${t}+00:00","value":${value(i).toFixed(1)}}`);
  }
  return `[${out.join(',')}]`;
}

describe('noteFigures', () => {
  it('takes the dates, times and numbers a note states, the longest first', () => {
    expect(noteFigures('As of 2026-12-04 16:00 UTC the gauge read 98 cm, down from 106.5 cm; 45,145 voters (2.66%).'))
      .toEqual(['2026-12-04', '45,145', '106.5', '16:00', '2.66', '98']);
  });

  it('gives nothing for a note without figures, and never a figure twice', () => {
    expect(noteFigures('The minister resigned.')).toEqual([]);
    expect(noteFigures('98 cm, then 98 cm again')).toEqual(['98']);
  });
});

describe('pageExcerpt', () => {
  it('shows a page of up to 20,000 characters whole', () => {
    const page = feed(300, () => 100);
    expect(page.length).toBeLessThan(PAGE_CHARS);
    expect(pageExcerpt(page, 'the gauge read 98 cm')).toEqual({ text: page, shown: page.length, total: page.length });
    expect(pageHeading('https://x.test/a', pageExcerpt(page, ''))).toBe(`https://x.test/a (all ${page.length.toLocaleString('en-US')} characters of its text):`);
  });

  it('keeps the end of a long feed: the newest reading is the one an item reports (the Rhine items, 4 and 5 Dec 2026)', () => {
    const page = feed(1_200, (i) => (i === 1_199 ? 98 : 106));
    expect(page.length).toBeGreaterThan(PAGE_CHARS);
    // The first 8,000 characters, which the judge was shown before, do not hold it.
    expect(page.slice(0, 8_000)).not.toContain('"value":98.0');
    const e = pageExcerpt(page, 'WSV PEGELONLINE measured the Kaub gauge at 98 cm.');
    expect(e.text).toContain('"value":98.0');
    expect(e.total).toBe(page.length);
    expect(e.shown).toBeLessThanOrEqual(PAGE_CHARS);
    expect(e.text.endsWith(page.slice(-200))).toBe(true);
    expect(e.text.startsWith(page.slice(0, 200))).toBe(true);
  });

  it('finds the stretch that holds the note\'s figures in the middle of a long page', () => {
    // 2,000 rows; the reading the note reports is row 1,000, far from both ends.
    const page = feed(2_000, (i) => (i === 1_000 ? 87.5 : 120));
    const at = new Date(Date.UTC(2026, 11, 1) + 1_000 * 900_000).toISOString().slice(0, 16);
    const e = pageExcerpt(page, `At ${at.replace('T', ' ')} UTC the gauge read 87.5 cm (${at.slice(0, 10)}).`);
    expect(e.text).toContain(`{"timestamp":"${at}:00+00:00","value":87.5}`);
    expect(e.shown).toBeLessThanOrEqual(PAGE_CHARS);
    // Each cut is marked with what it leaves out, and what is shown plus what is cut is the whole page.
    const cuts = [...e.text.matchAll(/\[… ([\d,]+) characters not shown …\]/g)].map((m) => Number(m[1]!.replace(/,/g, '')));
    expect(cuts.length).toBeGreaterThanOrEqual(2);
    expect(e.shown + cuts.reduce((a, b) => a + b, 0)).toBe(page.length);
    expect(pageHeading('https://x.test/f', e)).toContain(`${e.shown.toLocaleString('en-US')} of the ${page.length.toLocaleString('en-US')} characters of its text`);
  });

  it('prefers the stretch that holds more of the note\'s figures', () => {
    // The date is on 96 rows; only one of them also has the value.
    const page = feed(3_000, (i) => (i === 1_500 ? 91.3 : 120));
    const day = new Date(Date.UTC(2026, 11, 1) + 1_500 * 900_000).toISOString().slice(0, 10);
    const e = pageExcerpt(page, `On ${day} the level was 91.3 cm.`);
    expect(e.text).toContain('"value":91.3');
  });

  it('every piece shown is a stretch of the page as it stands', () => {
    const page = feed(2_500, (i) => 100 + (i % 37));
    const e = pageExcerpt(page, 'Readings of 2026-12-09 and 2026-12-20, 117.0 and 133.0 cm.');
    for (const piece of e.text.split(/\n?\[… [\d,]+ characters not shown …\]\n?/)) expect(page).toContain(piece);
    expect(e.shown).toBe(PAGE_CHARS);
  });

  it('a note without figures gives the start and the end, half each', () => {
    const page = 'a'.repeat(30_000) + 'b'.repeat(30_000);
    const e = pageExcerpt(page, 'The minister resigned.');
    expect(e.text).toBe(`${'a'.repeat(10_000)}\n${cutMark(40_000)}\n${'b'.repeat(10_000)}`);
    expect(e.shown).toBe(PAGE_CHARS);
  });

  it('honours a smaller allowance', () => {
    const e = pageExcerpt('x'.repeat(5_000), '', 900);
    expect(e.shown).toBe(900);
    expect(e.text).toBe(`${'x'.repeat(450)}\n${cutMark(4_100)}\n${'x'.repeat(450)}`);
  });
});

describe('cuts never split a surrogate pair', () => {
  it('a page of emoji: every piece shown is whole characters, at every allowance', () => {
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    for (const lead of ['', 'a']) {
      const full = `${lead}${'😀'.repeat(15_000)} reading 2026-12-07 value 86.0 ${'😀'.repeat(15_000)}`;
      for (const max of [PAGE_CHARS, PAGE_CHARS - 1, 12_001, 12_003]) {
        const e = pageExcerpt(full, 'The gauge read 86.0 on 2026-12-07.', max);
        assert(!lone.test(e.text), `lead ${JSON.stringify(lead)}, max ${max}`);
        assert(e.shown <= max);
        assert(e.text.includes('value 86.0'));
      }
    }
  });
});

describe('a page longer than the 1 MB the resolver reads', () => {
  it('is introduced as the first part of the page, not as all of it or as reaching its end', () => {
    const whole = pageExcerpt('x'.repeat(500), '');
    expect(pageHeading('https://e.org/feed', whole, true)).toBe(
      "https://e.org/feed (the first 500 characters of its text; the page is longer than the 1 MB the resolver reads, so what follows that is not shown and the end shown here is not the page's end):",
    );
    const cut = pageExcerpt('x'.repeat(50_000), '');
    const h = pageHeading('https://e.org/feed', cut, true);
    expect(h).toMatch(/^https:\/\/e\.org\/feed \(20,000 of the first 50,000 characters of its text: their start, their end and the parts that mention the item's figures;/);
    expect(h).toMatch(/the end shown here is not the page's end\):$/);
    // Not truncated: as before.
    expect(pageHeading('https://e.org/feed', whole)).toBe('https://e.org/feed (all 500 characters of its text):');
  });
});
