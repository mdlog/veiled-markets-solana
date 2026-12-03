// The pm-AMM facts on the NEAR market cards: venue badge, listing state, the 10 % buy cap and the fee ceiling.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Market } from '@/lib/store';
import { openForPrivateBuy, OPEN_LABEL, UNLISTED_LABEL } from '@/lib/solana/listing';
import { PMAMM_VENUE_LABEL, VenueTags } from './VenueTags';

const card = (o: Partial<Market>) => ({ address: 'EhJ6UBkL2Tqco8f5qFyjfB6zqmDyFg9AKiTEtgKVhE6L', tradable: true, ...o }) as Market;
const html = (m: Market) => renderToStaticMarkup(<VenueTags market={m} />);

describe('VenueTags', () => {
  it('shows the venue, open for private trading, the buy cap and the relayer fee ceiling', () => {
    const out = html(card({ curated: true, listed: true, maxBuy: 6_390_280_000 }));
    expect(out).toContain(PMAMM_VENUE_LABEL);
    expect(out).toContain(OPEN_LABEL);
    expect(out).toContain('Max private buy 6,390.28 USDC');
    expect(out).toContain('Relayer fee ≤ 1.00 USDC');
    expect(out).not.toContain('unlisted-tag');
  });

  it('tags an external market that is not listed yet', () => {
    const out = html(card({ curated: false, listed: false }));
    expect(out).toContain('data-testid="unlisted-tag"');
    expect(out).toContain(UNLISTED_LABEL);
    expect(out).not.toContain('Max private buy');
  });

  it('renders nothing for a market without a pm-AMM address', () => {
    expect(html(card({ address: undefined }))).toBe('');
  });

  it('renders nothing for a venue market, which has an address (its Market PDA) but is not on pm-AMM', () => {
    expect(html(card({ venue: true, listed: true }))).toBe('');
  });
});

describe('openForPrivateBuy on the store market', () => {
  it('is open when listed or curated, and never when the market is not tradable through Veiled', () => {
    expect(openForPrivateBuy(card({ listed: true }))).toBe(true);
    expect(openForPrivateBuy(card({ curated: true }))).toBe(true);
    expect(openForPrivateBuy(card({}))).toBe(false);
    expect(openForPrivateBuy(card({ listed: true, tradable: false }))).toBe(false);
  });
});
