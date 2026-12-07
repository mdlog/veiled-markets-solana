// What a vote of the AI resolver rests on, as its card and the settlement report show it.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { VoteBasis } from './VoteBasis';

const FULL = {
  sourceShows: '13:00+01:00: 89 cm',
  quote: '"timestamp": "2026-12-07T13:00:00+01:00", "value": 89.0',
  finalAt: '7 Dec 2026, 12:00 UTC',
  readings: ['7 Dec 2026, 12:22 UTC', '7 Dec 2026, 12:32 UTC'],
};

describe('VoteBasis', () => {
  it('shows the quote as the source has it, from when the result is final, and the two readings that agreed', () => {
    const html = renderToStaticMarkup(<VoteBasis basis={FULL} />);
    expect(html).toContain('data-testid="vote-basis"');
    expect(html).toContain('Quoted from the source');
    expect(html).toContain('&quot;timestamp&quot;: &quot;2026-12-07T13:00:00+01:00&quot;, &quot;value&quot;: 89.0');
    expect(html).toContain('Result final from');
    expect(html).toContain('7 Dec 2026, 12:00 UTC');
    expect(html).toContain('Two readings agreed');
    expect(html).toContain('7 Dec 2026, 12:22 UTC and 7 Dec 2026, 12:32 UTC');
  });

  it('says so when the vote rests on one reading, and falls back to the answer\'s own words without a quote', () => {
    const html = renderToStaticMarkup(<VoteBasis basis={{ ...FULL, quote: null, finalAt: null, readings: ['7 Dec 2026, 12:32 UTC'] }} />);
    expect(html).toContain('The source shows');
    expect(html).toContain('13:00+01:00: 89 cm');
    expect(html).not.toContain('Quoted from the source');
    expect(html).not.toContain('Result final from');
    expect(html).toContain('One reading');
    expect(html).toContain('7 Dec 2026, 12:32 UTC');
  });

  it('renders nothing for a receipt without these facts', () => {
    expect(renderToStaticMarkup(<VoteBasis basis={null} />)).toBe('');
  });
});
