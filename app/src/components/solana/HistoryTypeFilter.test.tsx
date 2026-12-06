// The History tab's type filter, the generalised chip group with History's types and words: a radio group named
// "History type" with All, Cash and each type the history has (none at 0), in the Positions order after Cash; counts in
// entries; one tab stop on the checked chip; arrow keys over the same chips; the empty state of a type with no entry, as
// a live region; and the copy (one plain sentence a type, sentence case). Positions' own filter is unchanged
// (PositionTypeFilter.test.tsx).
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { countHistoryTypes, HISTORY_TYPES, type HistoryCounts, type HistoryFilter } from '@/lib/solana/history-type';
import {
  FILTER_LABEL, HISTORY_EMPTY, HISTORY_LABEL, HistoryTypeEmpty, HistoryTypeFilter, nextFilter, shownTypes, TypeFilter,
} from './PositionTypeFilter';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

const COUNTS: HistoryCounts = { all: 9, cash: 3, markets: 2, liquidity: 0, turbo: 1, launches: 2, evidence: 0, parlays: 1 };

const chips = (value: HistoryFilter, counts = COUNTS) =>
  renderToStaticMarkup(<HistoryTypeFilter counts={counts} value={value} onChange={() => undefined} />);

/** Each chip's attributes, in order. */
const radios = (html: string) =>
  [...html.matchAll(/<button([^>]*)>/g)].map(([, a]) => ({
    type: /data-type="([^"]+)"/.exec(a)?.[1],
    checked: /aria-checked="true"/.test(a),
    tab: /tabindex="(-?\d)"/.exec(a)?.[1],
    name: /aria-label="([^"]+)"/.exec(a)?.[1],
    role: /role="([^"]+)"/.exec(a)?.[1],
  }));

describe('HistoryTypeFilter', () => {
  it('a radio group named "History type": All, Cash, then the types the history has, none at 0', () => {
    const html = chips('all');
    expect(html).toMatch(/^<div role="radiogroup" aria-label="History type" class="[^"]*flex-wrap[^"]*" data-testid="history-type-filter">/);
    const r = radios(html);
    expect(r.map((x) => x.type)).toEqual(['all', 'cash', 'markets', 'turbo', 'launches', 'parlays']);
    expect(r.every((x) => x.role === 'radio')).toBe(true);
    expect(text(html)).toBe('All 9 Cash 3 Markets 2 Turbo 1 Launches 2 Parlays 1');
  });

  it('every type in its place when the history has them all', () => {
    const all = { all: 7, cash: 1, markets: 1, liquidity: 1, turbo: 1, launches: 1, evidence: 1, parlays: 1 };
    expect(text(chips('all', all))).toBe('All 7 Cash 1 Markets 1 Liquidity 1 Turbo 1 Launches 1 Evidence 1 Parlays 1');
  });

  it('All shows even with no entries', () => {
    expect(radios(chips('all', countHistoryTypes([]))).map((x) => x.type)).toEqual(['all']);
  });

  it('each name carries the label and the count in entries', () => {
    expect(radios(chips('all')).map((x) => x.name)).toEqual([
      'All, 9 entries', 'Cash, 3 entries', 'Markets, 2 entries', 'Turbo, 1 entry', 'Launches, 2 entries', 'Parlays, 1 entry',
    ]);
  });

  it('the checked chip is the one tab stop; Cash can be checked', () => {
    const r = radios(chips('cash'));
    expect(r.filter((x) => x.checked).map((x) => x.type)).toEqual(['cash']);
    expect(r.map((x) => x.tab)).toEqual(['-1', '0', '-1', '-1', '-1', '-1']);
  });

  it('a value not shown checks All', () => {
    const r = radios(chips('evidence'));
    expect(r.filter((x) => x.checked).map((x) => x.type)).toEqual(['all']);
    expect(r[0].tab).toBe('0');
  });

  it('the same chips as Positions: classes, focus ring', () => {
    for (const [, a] of chips('all').matchAll(/<button([^>]*)>/g)) {
      expect(a).toContain('focus-visible:outline-2');
      expect(a).toContain('rounded-xl');
    }
  });

  it('arrow keys, Home and End move over the History chips, wrapping', () => {
    const shown = shownTypes(HISTORY_TYPES, COUNTS);
    expect(shown).toEqual(['all', 'cash', 'markets', 'turbo', 'launches', 'parlays']);
    expect(nextFilter(shown, 'all', 'ArrowRight')).toBe('cash');
    expect(nextFilter(shown, 'cash', 'ArrowLeft')).toBe('all');
    expect(nextFilter(shown, 'parlays', 'ArrowDown')).toBe('all');
    expect(nextFilter(shown, 'all', 'ArrowUp')).toBe('parlays');
    expect(nextFilter(shown, 'turbo', 'Home')).toBe('all');
    expect(nextFilter(shown, 'cash', 'End')).toBe('parlays');
    expect(nextFilter(shown, 'cash', 'Enter')).toBeNull();
  });
});

describe('TypeFilter (the generalised chip group)', () => {
  it('takes its types, labels, group name and count words as props', () => {
    const html = renderToStaticMarkup(
      <TypeFilter
        types={['b', 'a'] as const} counts={{ all: 3, a: 1, b: 2 }} value="a" onChange={() => undefined}
        labels={{ all: 'Every', a: 'Alpha', b: 'Beta' }} label="Letter" countWords={(n) => `${n} found`} testId="letters"
      />,
    );
    expect(html).toContain('aria-label="Letter"');
    expect(html).toContain('data-testid="letters"');
    expect(radios(html).map((x) => x.name)).toEqual(['Every, 3 found', 'Beta, 2 found', 'Alpha, 1 found']);
    expect(radios(html).filter((x) => x.checked).map((x) => x.type)).toEqual(['a']);
  });
});

describe('HistoryTypeEmpty', () => {
  it('a live region, empty while the type has entries', () => {
    expect(renderToStaticMarkup(<HistoryTypeEmpty type={null} />)).toBe('<div role="status" data-testid="history-type-status"></div>');
  });

  it('says what would be listed under the type, and that every entry is shown instead', () => {
    const html = renderToStaticMarkup(<HistoryTypeEmpty type="parlays" />);
    expect(html).toContain('data-testid="history-type-empty" data-type="parlays"');
    expect(text(html)).toBe(`${HISTORY_EMPTY.parlays} Showing every entry.`);
    expect(text(renderToStaticMarkup(<HistoryTypeEmpty type="cash" />))).toBe(`${HISTORY_EMPTY.cash} Showing every entry.`);
  });
});

describe('copy', () => {
  it('the labels: Positions’ own, and Cash', () => {
    expect(HISTORY_TYPES.map((t) => HISTORY_LABEL[t])).toEqual(['Cash', 'Markets', 'Liquidity', 'Turbo', 'Launches', 'Evidence', 'Parlays']);
    expect(HISTORY_LABEL.all).toBe('All');
    for (const t of HISTORY_TYPES) if (t !== 'cash') expect(HISTORY_LABEL[t]).toBe(FILTER_LABEL[t]);
  });

  it('one plain sentence per type: sentence case, one full stop, no exclamation mark, its chip named', () => {
    for (const t of HISTORY_TYPES) {
      const s = HISTORY_EMPTY[t];
      expect(s).toMatch(/^No [a-z]/);
      expect(s.endsWith('.')).toBe(true);
      expect(s.slice(0, -1)).not.toMatch(/[.!?]/);
      expect(s).not.toContain('!');
      expect(s).toContain(`under ${HISTORY_LABEL[t]}.`);
    }
  });
});
