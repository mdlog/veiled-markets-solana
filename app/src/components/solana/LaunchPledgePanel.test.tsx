// The pledge panel of a launch: the preview from the SDK twin (the devnet numbers: 40 Yes on a launch at 10 / 55 opens
// it at 47.61 % and pays 58.9 if Yes, 19.0 if No), the split choices and auto-tune, the checks before a pledge, the
// unlock gate without a wallet, "two private actions" for a split, the wallet's own pledges with their withdrawal,
// and the privacy notes. Rendered on the server, as the other panel tests are.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { VenueLaunch } from '@/lib/solana/launches';

const vault = vi.hoisted(() => ({
  status: 'no-wallet' as string,
  wallet: null as string | null,
  snapshot: null as { balance: bigint; notes: unknown[] } | null,
  error: null,
  refresh: async () => undefined,
  unlock: async () => undefined,
}));
vi.mock('@/lib/solana/vault', () => ({ useVault: () => vault }));
vi.mock('@/lib/solana/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/mode')>()),
  usePrivateConfig: () => ({ minFee: 48_800, minDeposit: 1_000_000 }),
  usePrivateMode: () => 'sdk',
}));

import { LaunchPledgePanel, type LaunchPledgePanelProps } from './LaunchPledgePanel';

const NOW = 1_765_000_000;
const U = 1_000_000;
const launch = (o: Partial<VenueLaunch> = {}): VenueLaunch => ({
  address: 'LaunchPda11111111111111111111111111111111111',
  market_id: '5434802403434267666',
  market: 'MarketPda11111111111111111111111111111111111',
  status: 'funding',
  listed: true,
  metadata_hash: '09'.repeat(32),
  metadata: { question: 'Will ETH-USD close at or above $1,350?', outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' },
  standards: { status: 'passed', checked_at: NOW - 100 },
  pledged_yes: String(10 * U),
  pledged_no: String(55 * U),
  pledged: String(65 * U),
  threshold: String(100 * U),
  progress_bps: 6_500,
  open_yes_bps: 1_538,
  pledge_count: 2,
  close_ts: NOW + 3 * 86_400,
  resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400,
  created_at: NOW - 3_600,
  graduated_at: null,
  launch_fee: '0',
  proposer: '11111111111111111111111111111111',
  can_graduate: false,
  graduate_reason: 'below_threshold',
  graduate_needed: String(35 * U),
  graduate_side: null,
  market_url: null,
  ...o,
});

const render = (p: Partial<LaunchPledgePanelProps> = {}) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <LaunchPledgePanel launch={launch()} now={NOW} {...p} />
    </MemoryRouter>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const unlocked = (notes: unknown[] = [], balance = 200n * BigInt(U)) => {
  vault.status = 'ready';
  vault.wallet = 'Wallet1111111111111111111111111111111111111';
  vault.snapshot = { balance, notes };
};
const locked = () => {
  vault.status = 'no-wallet';
  vault.wallet = null;
  vault.snapshot = null;
};
const launchNote = (sub: number, amount: number) => ({ kind: 4, asset: 5434802403434267666n, sub, amount: BigInt(amount), status: 'unspent', action: 12, index: sub, tree: 0 });

describe('LaunchPledgePanel', () => {
  it('previews 40 on Yes with the twin: price before → after, shares, launch fee, both payouts; no wallet yet', () => {
    locked();
    const html = render({ initial: { amount: '40', yesBps: 10_000 } });
    const t = text(html);
    expect(t).toContain('Pledge privately');
    expect(t).toMatch(/Opening price Yes 15\.38% → 47\.61%/);
    expect(t).toContain('Yes part 40.00 USDC');
    expect(t).toContain('Shares you keep 38 Yes');
    expect(t).toContain('Launch fee (5%) 2.00 USDC');
    expect(t).toMatch(/If Yes wins 58\.9\d USDC \(\+18\.9\d\)/);
    expect(t).toMatch(/If No wins 19\.0\d USDC \(−2[01]\.\d\d\)/);
    expect(t).toContain('This pledge takes the launch to its threshold: the keeper then opens its market within seconds.');
    expect(t).toContain('Relayer fee 0.05 USDC');
    expect(t).toContain('From your private balance 40.05 USDC');
    expect(html).toContain('aria-pressed="true" data-testid="split-all-yes"');
    // No wallet: the unlock gate stands where the pledge button would.
    expect(t).toContain('Connect wallet');
    expect(html).not.toContain('data-testid="pledge-submit"');
    expect(t).toContain('What others can see');
    expect(t).toContain("Each pledge's side and amount are public. Your wallet is not");
    expect(t).toContain('A pledge right after a deposit of the same size links the two.');
  });

  it('a split is two private actions, each with its relayer fee', () => {
    unlocked();
    const t = text(render({ initial: { amount: '40', yesBps: 2_500 } }));
    expect(t).toContain('Yes 25% · No 75%');
    expect(t).toContain('Yes part 10.00 USDC');
    expect(t).toContain('No part 30.00 USDC');
    expect(t).toContain('Shares you keep 9.5 Yes · 28.5 No');
    expect(t).toContain('Relayer fees (2 private actions) 0.10 USDC');
    expect(t).toContain('From your private balance 40.10 USDC');
    expect(t).toContain('Pledge privately (2 private actions)');
    expect(t).toContain('A split is two private actions, one per side, each with its relayer fee.');
  });

  it('auto-tunes the split to a target opening price', () => {
    unlocked();
    const t = text(render({ launch: launch({ pledged_yes: String(50 * U), pledged_no: String(55 * U), open_yes_bps: 4_761 }), initial: { amount: '10', mode: 'auto', target: '50' } }));
    // (0.5 · 115 − 50) / 10 = 75 % on Yes, and the launch opens at 50 %.
    expect(t).toContain('Yes 75% · No 25%');
    expect(t).toMatch(/Opening price Yes 47\.61% → 50%/);
    expect(t).toContain('Open Yes at (5% to 95%)');
  });

  it('says what stops a pledge before any proof', () => {
    unlocked();
    const t = text(render({ initial: { amount: '1.5', yesBps: 5_000 } }));
    expect(t).toContain('Each side of a split is at least 1.00 USDC. Move the split, or pledge on one side.');
    expect(render({ initial: { amount: '1.5', yesBps: 5_000 } })).toMatch(/data-testid="pledge-submit"[^>]*disabled=""|disabled=""[^>]*data-testid="pledge-submit"/);
    // One side under 5 % of the pledges after it: no payout to show, and why.
    const short = text(render({ launch: launch({ pledged_yes: '0', pledged_no: String(100 * U), open_yes_bps: 0 }), initial: { amount: '2', yesBps: 10_000 } }));
    expect(short).toContain('Yes would hold under 5% of the pledges: the launch cannot open until that side gets more.');
    expect(short).toMatch(/If Yes wins — /);
  });

  it("the wallet's own pledges, each withdrawable while the launch funds", () => {
    unlocked([launchNote(1, 10 * U), launchNote(2, 30 * U)]);
    const html = render();
    const t = text(html);
    expect(t).toContain('Your pledges');
    expect(html.match(/data-testid="your-pledge"/g)).toHaveLength(2);
    expect(t).toContain('10.00 USDC on Yes');
    expect(t).toContain('30.00 USDC on No');
    expect(html.match(/>Withdraw</g)).toHaveLength(2);
    expect(t).toContain('A withdrawal pays the pledge back in full to your private balance, less the relayer fee');
  });

  it('a launch that opened its market takes no pledge; its pledges exit from Portfolio', () => {
    unlocked([launchNote(1, 40 * U)]);
    const graduated = launch({ status: 'graduated', pledged_yes: String(50 * U), pledged_no: String(55 * U), can_graduate: false, graduate_reason: 'not_funding', graduated_at: NOW - 600 });
    const html = render({ launch: graduated });
    const t = text(html);
    expect(html).toContain('data-open="false"');
    expect(t).toContain('Its market is open');
    expect(html).not.toContain('data-testid="pledge-amount"');
    expect(t).toContain('40.00 USDC on Yes');
    expect(html).toContain('href="/portfolio"');
    expect(html).not.toMatch(/>Withdraw</);
    locked();
    expect(text(render({ launch: graduated }))).toContain('Unlock your private balance to see your pledges on this launch.');
  });

  it('cancelled or past its deadline: no pledge, every pledge withdraws in full', () => {
    unlocked([launchNote(2, 25 * U)]);
    const t = text(render({ launch: launch({ status: 'cancelled', can_graduate: false, graduate_reason: 'not_funding' }) }));
    expect(t).toContain('Cancelled');
    expect(t).toContain('Withdraw yours in full below or from Portfolio.');
    const closed = render({ launch: launch({ funding_deadline: NOW - 1, graduate_reason: 'funding_closed' }) });
    expect(text(closed)).toContain('Funding closed');
    expect(closed.match(/>Withdraw</g)).toHaveLength(1);
  });
});
