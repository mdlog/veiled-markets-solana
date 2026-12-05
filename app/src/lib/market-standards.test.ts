// The market standards as the app names them: the same ids and titles as the resolver's list (it names a violated
// standard by id and title), the API's refusal sentence, and a venue market view's standards check.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  breaksStandardsMessage,
  checkedDate,
  formatViolated,
  isUnlisted,
  MARKET_STANDARDS,
  MarketStandardsError,
  standardsOf,
  violatedOf,
} from './market-standards';

const RESOLVER_LIST = fileURLToPath(new URL('../../../services/resolver/src/standards.ts', import.meta.url));
const DOC = fileURLToPath(new URL('../../../docs/solana/MARKET-STANDARDS.md', import.meta.url));

describe('MARKET_STANDARDS', () => {
  it('lists S1 to S7 in order, each with a title and a rule', () => {
    expect(MARKET_STANDARDS.map((s) => s.id)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']);
    for (const s of MARKET_STANDARDS) {
      expect(s.title.length, s.id).toBeGreaterThan(5);
      expect(s.rule, s.id).toMatch(/^No market .*\.$/);
    }
    expect(MARKET_STANDARDS[2].title).toBe('A crime against a named target');
  });

  // services/resolver/src/standards.ts is written in another worktree of this stage; until it is merged here, this
  // check has nothing to compare with and is skipped (the test name says so).
  const resolver = existsSync(RESOLVER_LIST);
  it.skipIf(!resolver)(
    resolver
      ? 'every id and title appears verbatim in services/resolver/src/standards.ts'
      : 'every id and title appears verbatim in services/resolver/src/standards.ts (skipped: that file does not exist in this checkout yet)',
    () => {
      const text = readFileSync(RESOLVER_LIST, 'utf8');
      expect(text).toMatch(/export const MARKET_STANDARDS\b/);
      expect(MARKET_STANDARDS.filter((s) => !text.includes(`'${s.id}'`) && !text.includes(`"${s.id}"`)).map((s) => s.id)).toEqual([]);
      expect(MARKET_STANDARDS.filter((s) => !text.includes(s.title)).map((s) => s.id)).toEqual([]);
    },
  );

  const doc = existsSync(DOC);
  it.skipIf(!doc)(
    doc
      ? 'every id and title appears verbatim in docs/solana/MARKET-STANDARDS.md'
      : 'every id and title appears verbatim in docs/solana/MARKET-STANDARDS.md (skipped: that file does not exist in this checkout yet)',
    () => {
      const text = readFileSync(DOC, 'utf8');
      expect(MARKET_STANDARDS.filter((s) => !text.includes(s.id) || !text.includes(s.title)).map((s) => s.id)).toEqual([]);
    },
  );
});

describe('violated standards', () => {
  it('violatedOf keeps known ids once, in S1–S7 order, with the canonical title', () => {
    const answer = [
      { id: 'S5', title: 'outcome controlled', why: '  The creator decides by posting.  ' },
      { id: 'S1', title: 'Death, injury or health of a named person', why: 'It asks whether a named singer dies.' },
      { id: 'S5', title: 'again', why: 'twice' },
      { id: 'S9', title: 'unknown', why: 'x' },
      { id: 3, title: 'bad id' },
      'S2',
      { id: 'S7' },
    ];
    expect(violatedOf(answer)).toEqual([
      { id: 'S1', title: 'Death, injury or health of a named person', why: 'It asks whether a named singer dies.' },
      { id: 'S5', title: 'An outcome a trader controls', why: 'The creator decides by posting.' },
      { id: 'S7', title: 'No public answer', why: '' },
    ]);
    expect(violatedOf(undefined)).toEqual([]);
    expect(violatedOf({ id: 'S1' })).toEqual([]);
    expect(violatedOf([{ id: 'S4', why: 'x'.repeat(400) }])[0].why).toHaveLength(300);
  });

  it("breaksStandardsMessage is the API's refusal sentence, listing every id and title", () => {
    const one = violatedOf([{ id: 'S1', why: '' }]);
    expect(breaksStandardsMessage(one)).toBe('This market breaks the market standards: S1 Death, injury or health of a named person.');
    const two = violatedOf([{ id: 'S3', why: '' }, { id: 'S1', why: '' }]);
    expect(formatViolated(two)).toBe('S1 Death, injury or health of a named person; S3 A crime against a named target');
    expect(breaksStandardsMessage([])).toBe('This market breaks the market standards.');
  });

  it('MarketStandardsError carries the list and says nothing was created', () => {
    const e = new MarketStandardsError(violatedOf([{ id: 'S6', why: 'Sexual content about a real person.' }]));
    expect(e.code).toBe('breaks-standards');
    expect(e.violated.map((v) => v.id)).toEqual(['S6']);
    expect(e.message).toBe('This market breaks the market standards: S6 Sexual or hateful content.');
  });
});

describe('standardsOf', () => {
  it('reads a passed check with its time; anything else is not passed', () => {
    expect(standardsOf({ standards: { status: 'passed', checked_at: 1_796_558_400 } })).toEqual({ passed: true, checkedAt: 1_796_558_400 });
    expect(standardsOf({ standards: { status: 'passed', checked_at: null } })).toEqual({ passed: true, checkedAt: null });
    for (const view of [{ standards: { status: 'unchecked', checked_at: null } }, { standards: null }, {}, null, 'passed']) {
      expect(standardsOf(view)).toEqual({ passed: false, checkedAt: null });
    }
  });

  it('isUnlisted is a view with no market text', () => {
    expect(isUnlisted({ metadata: null, listed: false })).toBe(true);
    expect(isUnlisted({ listed: false, metadata: { question: 'x' } })).toBe(true);
    expect(isUnlisted({ metadata: { question: 'Will it rain in Jakarta on 7 December 2026?' }, listed: true })).toBe(false);
    expect(isUnlisted(null)).toBe(false);
  });

  it('checkedDate is the UTC date', () => {
    expect(checkedDate(1_796_558_400)).toBe('6 December 2026');
    expect(checkedDate(Date.UTC(2026, 11, 6, 23, 59) / 1000)).toBe('6 December 2026');
  });
});
