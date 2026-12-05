// A review of the live site found the Turbo price and countdown read twice by innerText and screen readers ("$56.67"
// came out as "5 5 6 6 . 6 6 7 8"): each rolling column kept its outgoing and incoming digit as text. The value is now
// the only text, once, and every painted glyph is hidden from screen readers.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FlipNumber, PriceFlip } from './FlipDigits';

/** The markup's text, as a reader gets it: tags and the inline keyframes dropped. */
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '');

describe('rolling digits', () => {
  it('a price reads as itself, once', () => {
    const html = renderToStaticMarkup(<PriceFlip value="$56.67" prevValue="$56.58" />);
    expect(text(html)).toBe('$56.67');
    expect(html).toContain('<span class="sr-only">$56.67</span>');
  });

  it('a price that got shorter keeps its padding out of the text', () => {
    expect(text(renderToStaticMarkup(<PriceFlip value="$9.99" prevValue="$10.01" />))).toBe('$9.99');
  });

  it('the countdown reads its two digits once', () => {
    const html = renderToStaticMarkup(<FlipNumber value="04" className="text-2xl" />);
    expect(text(html)).toBe('04');
  });

  it('every painted glyph is hidden from screen readers', () => {
    const html = renderToStaticMarkup(<PriceFlip value="$1,234.50" />);
    const glyphs = [...html.matchAll(/<span[^>]*data-glyph="[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(glyphs.length).toBeGreaterThan(0);
    for (const g of glyphs) expect(g).toContain('aria-hidden="true"');
  });
});
