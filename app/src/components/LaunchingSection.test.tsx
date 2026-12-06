// The Dashboard's Launching section: a card per listed launch still funding, with its question, the progress bar to
// its threshold, the odds its market would open at (Yes = Y / A) and the time left; nothing at all when no launch is
// funding. Each card links to the launch's page, where the pledge panel is.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { VenueLaunch } from '@/lib/solana/launches';
import { LaunchingCards } from './LaunchingSection';

const NOW = 1_765_000_000;
const U = 1_000_000;
const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'LaunchPda11111111111111111111111111111111111',
  market_id: '4009151831334233383',
  market: 'MarketPda11111111111111111111111111111111111',
  status: 'funding',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: { question: 'Will the launch open its market?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  standards: { status: 'passed', checked_at: NOW - 100 },
  pledged_yes: String(50 * U),
  pledged_no: String(55 * U),
  pledged: String(105 * U),
  threshold: String(100 * U),
  progress_bps: 10_000,
  open_yes_bps: 4_761,
  pledge_count: 4,
  close_ts: NOW + 3 * 86_400,
  resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400,
  created_at: NOW - 3_600,
  graduated_at: null,
  launch_fee: '0',
  proposer: '11111111111111111111111111111111',
  can_graduate: true,
  graduate_reason: null,
  graduate_needed: null,
  graduate_side: null,
  market_url: null,
  ...o,
});

const render = (launches: VenueLaunch[]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <LaunchingCards launches={launches} now={NOW} />
    </MemoryRouter>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

describe('LaunchingCards', () => {
  it('one card per funding launch: question, progress, opening odds, time left, status', () => {
    const html = render([
      launch(),
      launch({
        market_id: '77', metadata: { question: 'Will rain fall on the final?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: '' },
        pledged_yes: String(10 * U), pledged_no: String(20 * U), pledged: String(30 * U), progress_bps: 3_000, pledge_count: 1,
        can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: String(70 * U), funding_deadline: NOW + 600,
      }),
    ]);
    expect(html).toContain('data-testid="launching-section"');
    expect(html.match(/data-testid="launch-card"/g)).toHaveLength(2);
    const t = text(html);
    expect(t).toContain('Launching');
    expect(t).toContain('Pledge privately on a launch');
    // Closing soonest first.
    expect(t.indexOf('Will rain fall on the final?')).toBeLessThan(t.indexOf('Will the launch open its market?'));
    expect(t).toContain('Opens at Yes 47.6% · No 52.4%');
    expect(t).toContain('Opens at Yes 33.3% · No 66.7%');
    expect(t).toContain('105.00 USDC of 100.00 USDC · 4 pledges');
    expect(t).toContain('30.00 USDC of 100.00 USDC · 1 pledge');
    expect(t).toContain('1d 0h left');
    expect(t).toContain('10m 00s left');
    expect(t).toContain('Threshold met: ready to open its market');
    expect(t).toContain('70.00 USDC to go');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="30"');
    expect(html).toContain('style="width:30%"');
    // Each card is one link, to its launch page; no button on the card itself.
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toContain('href="/launch/77"');
    expect(html).toContain('href="/launch/4009151831334233383"');
    expect(html).not.toMatch(/<button/);
  });

  it('a launch with no pledges yet says so instead of odds', () => {
    const t = text(render([launch({ pledged_yes: '0', pledged_no: '0', pledged: '0', progress_bps: 0, open_yes_bps: null, pledge_count: 0, can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: String(100 * U) })]));
    expect(t).toContain('No pledges yet');
    expect(t).not.toContain('Opens at');
  });

  it('renders nothing when no listed launch is funding', () => {
    expect(render([])).toBe('');
    expect(render([launch({ status: 'graduated' }), launch({ status: 'expired', funding_deadline: NOW - 1 }), launch({ listed: false }), launch({ status: 'cancelled' })])).toBe('');
  });
});
