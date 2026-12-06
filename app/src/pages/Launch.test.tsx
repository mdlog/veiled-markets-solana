// The launch page (/launch/:id): the question and rules (checked against the Launch account), the status, the progress
// to the threshold, the per-side totals, the implied opening odds, the time left, the pledge count and why it cannot
// open yet; once it opened, the way to its market; cancelled or closed, that pledges withdraw in full. The pledge
// panel has its own test (components/solana/LaunchPledgePanel.test.tsx), so it is a stub here.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { VenueLaunch } from '@/lib/solana/launches';
import type { RulesLock } from '@/lib/solana/rules-lock';

const flags = vi.hoisted(() => ({ venueMarkets: true }));
vi.mock('@/lib/solana/config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/solana/config')>();
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => (k === 'venueMarkets' ? flags.venueMarkets : t[k as keyof typeof t]) }) };
});
vi.mock('@/components/solana/LaunchPledgePanel', () => ({ LaunchPledgePanel: () => <aside data-testid="pledge-panel-stub" /> }));

import { LaunchView, ProposedBanner } from './Launch';

const NOW = 1_796_517_151 + 3_600;
const U = 1_000_000;
/** The first devnet launch as /v1/venue/launches/5434802403434267666 served it after its graduation. */
const live = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'HYsURaN8cDp1e2QB3CRhQwkNZRAusFjgeCtgSrZc4UAR',
  market_id: '5434802403434267666',
  market: '97nbrwFrM53bnQ9KLBrSaRk8gJN8CCaZwMHrTCTrwtZd',
  status: 'graduated',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: {
    question: 'Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: 'Resolves Yes if the Coinbase ETH-USD daily candle for 7 December 2026 closes at or above $1,350.',
    category: 3,
    resolutionSource: 'https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400',
  },
  standards: { status: 'passed', checked_at: NOW - 86_400 },
  pledged_yes: String(50 * U),
  pledged_no: String(55 * U),
  pledged: String(105 * U),
  threshold: String(100 * U),
  progress_bps: 10_000,
  open_yes_bps: 4_761,
  pledge_count: 4,
  close_ts: 1_796_601_600,
  resolution_deadline: 1_796_601_600 + 7 * 86_400,
  funding_deadline: 1_796_520_828,
  created_at: 1_796_510_000,
  graduated_at: 1_796_517_151,
  launch_fee: String(5_250_000),
  proposer: '11111111111111111111111111111111',
  can_graduate: false,
  graduate_reason: 'not_funding',
  graduate_needed: null,
  graduate_side: null,
  market_url: '/v1/venue/markets/97nbrwFrM53bnQ9KLBrSaRk8gJN8CCaZwMHrTCTrwtZd',
  ...o,
});
const locked: RulesLock = { state: 'locked', computed: 'ab'.repeat(32), onChain: 'ab'.repeat(32), idMatches: true, detail: 'The rules shown hash to the metadata hash stored on the Launch account, and to this market id.' };

const render = (l: VenueLaunch, lock: RulesLock | null = locked, now = NOW) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <LaunchView launch={l} now={now} lock={lock} rules={null} />
    </MemoryRouter>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('LaunchView', () => {
  it('a graduated launch: its market is open at the odds the pledges set, with a link to it', () => {
    const html = render(live());
    const t = text(html);
    expect(t).toContain('Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?');
    expect(html).toContain('data-testid="launch-status"');
    expect(t).toContain('Market open');
    expect(t).toContain('Pledged 105.00 USDC of 100.00 USDC');
    expect(t).toContain('Yes 50.00 USDC No 55.00 USDC');
    expect(t).toContain('Opened at Yes 47.61% No 52.39%');
    expect(t).toContain('Pledges 4');
    expect(t).toContain('Its market is open');
    expect(t).toContain('The launch fee was 5.25 USDC (5% of the pledges)');
    expect(html).toMatch(/<a [^>]*href="\/market\/5434802403434267666"[^>]*data-testid="launch-market-link"|data-testid="launch-market-link"[^>]*href="\/market\/5434802403434267666"/);
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain('data-testid="pledge-panel-stub"');
  });

  it('without venue markets in this build, no link to a market page that would not render', () => {
    flags.venueMarkets = false;
    expect(render(live())).not.toContain('launch-market-link');
    flags.venueMarkets = true;
  });

  it('funding: progress, time left and why it cannot open yet', () => {
    const t = text(
      render(
        live({
          status: 'funding', pledged_yes: String(40 * U), pledged_no: String(25 * U), pledged: String(65 * U), progress_bps: 6_500, open_yes_bps: 6_153,
          pledge_count: 2, graduated_at: null, launch_fee: '0', can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: String(35 * U), market_url: null,
          funding_deadline: NOW + 2 * 3_600 + 5 * 60,
        }),
      ),
    );
    expect(t).toContain('Funding');
    expect(t).toContain('Opens at Yes 61.53% No 38.47%');
    expect(t).toContain('Time left 2h 5m');
    expect(t).toContain('65% pledged');
    expect(t).toContain('It needs 35.00 USDC more, on either side, before it can open its market.');
    expect(t).not.toContain('Go to the market');
  });

  it('cancelled or past its deadline: every pledge withdraws in full', () => {
    expect(text(render(live({ status: 'cancelled', graduated_at: null })))).toContain('This launch was cancelled before it opened. Every pledge can be withdrawn in full.');
    const closed = text(render(live({ status: 'expired', graduated_at: null, launch_fee: '0' })));
    expect(closed).toContain('Funding closed');
    expect(closed).toContain('Every pledge can be withdrawn in full.');
  });

  it('the rules: locked to the Launch account, with the source and the standards check', () => {
    const html = render(live());
    expect(html).toContain('data-testid="launch-rules" data-state="locked"');
    const t = text(html);
    expect(t).toContain('Rules locked on chain');
    expect(t).toContain('stored on the Launch account');
    expect(t).toContain('Source: https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400');
    expect(t).toContain('Checked against the market standards');
    expect(html).toContain('Launch account');
    const mismatch = render(live(), { ...locked, state: 'mismatch', detail: 'The rules shown do not hash to the hash stored on chain. Do not pledge on them.' });
    expect(text(mismatch)).toContain('Rules do not match the chain');
    expect(render(live(), null)).toContain('Checking the rules…');
  });

  it('a launch with no pledges yet shows no odds', () => {
    const t = text(render(live({ status: 'funding', pledged_yes: '0', pledged_no: '0', pledged: '0', progress_bps: 0, open_yes_bps: null, pledge_count: 0, graduated_at: null, funding_deadline: NOW + 86_400 })));
    expect(t).toContain('Opens at — No pledges yet');
  });
});

describe('ProposedBanner', () => {
  const proposed = { signature: 'Sig111', explorer: 'https://explorer.solana.com/tx/Sig111?cluster=devnet', status: 'confirmed' as const };
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('just proposed: the transaction, and an invitation to pledge first', () => {
    const html = renderToStaticMarkup(<ProposedBanner proposed={proposed} landed onClose={() => {}} />);
    expect(text(html)).toContain('Your launch is proposed.');
    expect(text(html)).toContain('Be the first to pledge: your pledge sets the opening odds');
    expect(html).toContain('href="https://explorer.solana.com/tx/Sig111?cluster=devnet"');
    expect(html).toContain('aria-label="Dismiss"');
  });

  it('sent but not on the API yet: waiting for the confirmation', () => {
    const html = renderToStaticMarkup(<ProposedBanner proposed={{ ...proposed, status: 'sent' }} landed={false} />);
    expect(text(html)).toContain('Your launch was sent and is waiting for confirmation.');
    expect(text(html)).toContain('It shows here once the network confirms it');
    expect(html).not.toContain('aria-label="Dismiss"');
  });
});
