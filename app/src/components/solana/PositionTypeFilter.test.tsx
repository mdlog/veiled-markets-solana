// Portfolio's type filter, as rendered: a named radio group with All and each held type (none at 0), its count in the
// chip and in the name, one tab stop on the checked chip; arrow keys, Home and End move the choice (wrapping); the empty
// state of a type with nothing in the list, as a live region; and the copy (one plain sentence, sentence case).
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { countPositionTypes, POSITION_TYPES, type PositionCounts, type PositionFilter } from '@/lib/solana/position-type';
import { FILTER_NAV, isFilterNav } from '@/lib/nav-state';
import {
  FILTER_EMPTY, FILTER_EMPTY_CLAIM, FILTER_LABEL, nextFilter, PositionTypeEmpty, PositionTypeFilter, shownFilters, type FilterView,
} from './PositionTypeFilter';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

const COUNTS: PositionCounts = { all: 6, markets: 3, liquidity: 0, turbo: 0, launches: 1, evidence: 2, parlays: 0 };

const chips = (value: PositionFilter, counts = COUNTS, view: FilterView = 'all') =>
  renderToStaticMarkup(<PositionTypeFilter counts={counts} value={value} onChange={() => undefined} view={view} />);

/** Each chip's attributes, in order. */
const radios = (html: string) =>
  [...html.matchAll(/<button([^>]*)>/g)].map(([, a]) => ({
    type: /data-type="([^"]+)"/.exec(a)?.[1],
    checked: /aria-checked="true"/.test(a),
    tab: /tabindex="(-?\d)"/.exec(a)?.[1],
    name: /aria-label="([^"]+)"/.exec(a)?.[1],
    role: /role="([^"]+)"/.exec(a)?.[1],
  }));

describe('PositionTypeFilter', () => {
  it('a radio group named "Position type": All, then the types held, none with a count of 0', () => {
    const html = chips('all');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Position type"');
    const r = radios(html);
    expect(r.map((x) => x.type)).toEqual(['all', 'markets', 'launches', 'evidence']);
    expect(r.every((x) => x.role === 'radio')).toBe(true);
    expect(text(html)).toBe('All 6 Markets 3 Launches 1 Evidence 2');
  });

  it('All shows even with nothing held', () => {
    expect(radios(chips('all', countPositionTypes([]))).map((x) => x.type)).toEqual(['all']);
  });

  it('the checked chip is the one tab stop', () => {
    const r = radios(chips('evidence'));
    expect(r.filter((x) => x.checked).map((x) => x.type)).toEqual(['evidence']);
    expect(r.map((x) => x.tab)).toEqual(['-1', '-1', '-1', '0']);
  });

  it('a value not shown checks All', () => {
    const r = radios(chips('turbo'));
    expect(r.filter((x) => x.checked).map((x) => x.type)).toEqual(['all']);
    expect(r[0].tab).toBe('0');
  });

  it('each name carries the label and the count: positions, or claims on Claimable', () => {
    expect(radios(chips('all')).map((x) => x.name)).toEqual(['All, 6 positions', 'Markets, 3 positions', 'Launches, 1 position', 'Evidence, 2 positions']);
    const claims = radios(chips('all', { ...COUNTS, all: 2, markets: 1, launches: 0, evidence: 1 }, 'claimable'));
    expect(claims.map((x) => x.name)).toEqual(['All, 2 to claim', 'Markets, 1 to claim', 'Evidence, 1 to claim']);
  });

  it('a visible focus ring on every chip', () => {
    for (const [, a] of chips('all').matchAll(/<button([^>]*)>/g)) expect(a).toContain('focus-visible:outline-2');
  });

  it('chips wrap on narrow screens', () => {
    expect(chips('all')).toMatch(/role="radiogroup"[^>]*class="[^"]*flex-wrap/);
  });
});

describe('nextFilter (arrow keys, Home, End)', () => {
  const shown = shownFilters(COUNTS);

  it('the chips shown, in order', () => {
    expect(shown).toEqual(['all', 'markets', 'launches', 'evidence']);
  });

  it('right and down go to the next chip, wrapping at the end', () => {
    expect(nextFilter(shown, 'all', 'ArrowRight')).toBe('markets');
    expect(nextFilter(shown, 'markets', 'ArrowDown')).toBe('launches');
    expect(nextFilter(shown, 'evidence', 'ArrowRight')).toBe('all');
  });

  it('left and up go to the previous chip, wrapping at the start', () => {
    expect(nextFilter(shown, 'launches', 'ArrowLeft')).toBe('markets');
    expect(nextFilter(shown, 'markets', 'ArrowUp')).toBe('all');
    expect(nextFilter(shown, 'all', 'ArrowLeft')).toBe('evidence');
  });

  it('Home and End go to the first and last chip', () => {
    expect(nextFilter(shown, 'launches', 'Home')).toBe('all');
    expect(nextFilter(shown, 'markets', 'End')).toBe('evidence');
  });

  it('other keys do nothing; a value not shown moves from All', () => {
    expect(nextFilter(shown, 'markets', 'Enter')).toBeNull();
    expect(nextFilter(shown, 'markets', 'a')).toBeNull();
    expect(nextFilter(shown, 'turbo', 'ArrowRight')).toBe('markets');
  });
});

describe('PositionTypeEmpty', () => {
  it('a live region, empty while the type has positions', () => {
    const html = renderToStaticMarkup(<PositionTypeEmpty type={null} view="all" />);
    expect(html).toBe('<div role="status" data-testid="position-type-status"></div>');
  });

  it("says what would be listed under the type, and that everything is shown instead", () => {
    const html = renderToStaticMarkup(<PositionTypeEmpty type="evidence" view="all" />);
    expect(html).toContain('role="status"');
    expect(text(html)).toBe(`${FILTER_EMPTY.evidence} Showing every position.`);
    const claim = renderToStaticMarkup(<PositionTypeEmpty type="turbo" view="claimable" />);
    expect(text(claim)).toBe(`${FILTER_EMPTY_CLAIM.turbo} Showing every claim.`);
  });
});

describe('copy', () => {
  it('a label for each chip, in sentence case', () => {
    expect(Object.values(FILTER_LABEL)).toEqual(['All', 'Markets', 'Liquidity', 'Turbo', 'Launches', 'Evidence', 'Parlays']);
  });

  it('one plain sentence per type and list: sentence case, one full stop, no exclamation mark', () => {
    for (const t of POSITION_TYPES) {
      for (const s of [FILTER_EMPTY[t], FILTER_EMPTY_CLAIM[t]]) {
        expect(s).toMatch(/^No [a-z]/);
        expect(s.endsWith('.')).toBe(true);
        expect(s.slice(0, -1)).not.toMatch(/[.!?]/);
        expect(s).not.toContain('!');
        // It names where such a position is listed: its chip (or My Parlays, or the market's Liquidity tab).
        expect(s).toContain(FILTER_LABEL[t]);
      }
    }
  });
});

describe('the filter navigation state', () => {
  it('marks a filter change, and nothing else', () => {
    expect(isFilterNav(FILTER_NAV)).toBe(true);
    expect(isFilterNav(null)).toBe(false);
    expect(isFilterNav(undefined)).toBe(false);
    expect(isFilterNav({})).toBe(false);
    expect(isFilterNav({ filterOnly: 'yes' })).toBe(false);
  });
});
