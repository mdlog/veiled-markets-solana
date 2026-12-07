// The privacy side of the Deposit dialog: the standard amounts, how busy the pool is before a deposit, and the advice
// to wait after one. Rendered on the server as the other panel tests are.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PoolActivityResponse } from '@veiled/sdk/api/types';
import { DepositCrowd, StandardAmounts, WaitAdvice } from './DepositPrivacy';

const USDC = 1_000_000n;
const ACTIVITY: PoolActivityResponse = {
  as_of: 1_800_000_000,
  day: { window_s: 86_400, deposits: 9, depositors: 5, times: [] },
  month: { window_s: 2_592_000, deposits: 40, depositors: 12, amounts: [{ amount: '25000000', deposits: 3, depositors: 2 }] },
};

describe('StandardAmounts', () => {
  it('offers each standard amount as a button and marks the one typed', () => {
    const html = renderToStaticMarkup(<StandardAmounts amounts={[10n * USDC, 25n * USDC]} selected={25n * USDC} onPick={() => {}} />);
    // Not "Standard amounts": the field's label "Amount" must stay the only label with that word in the dialog.
    expect(html).toContain('aria-label="Standard deposits"');
    expect(html).not.toMatch(/aria-label="[^"]*[Aa]mount/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>10<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>25<\/button>/);
  });

  it('is not shown when the pool\'s bounds allow none', () => {
    expect(renderToStaticMarkup(<StandardAmounts amounts={[]} selected={null} onPick={() => {}} />)).toBe('');
  });
});

describe('DepositCrowd', () => {
  it('says how many deposits match the amount and how busy the last day was', () => {
    const html = renderToStaticMarkup(<DepositCrowd amount={25n * USDC} activity={ACTIVITY} own={[]} />);
    expect(html).toContain('Deposits are public.');
    expect(html).toContain('Deposits of 25.00 USDC, last 30 days');
    expect(html).toContain('3 from 2 wallets');
    expect(html).toContain('All deposits, last 24 hours');
    expect(html).toContain('9 from 5 wallets');
    expect(html).not.toContain('yours');
    expect(html).not.toContain('is not a standard amount');
  });

  it('says which of the counted deposits are the wallet\'s own', () => {
    const own = [{ t: ACTIVITY.as_of - 60, amount: 25n * USDC }];
    const html = renderToStaticMarkup(<DepositCrowd amount={25n * USDC} activity={ACTIVITY} own={own} />);
    expect(html).toContain('3 from 2 wallets, 1 of them yours');
    expect(html).toContain('9 from 5 wallets, 1 of them yours');
  });

  it('warns about an amount that is not standard', () => {
    const html = renderToStaticMarkup(<DepositCrowd amount={37_500_000n} activity={ACTIVITY} own={[]} />);
    expect(html).toContain('none yet');
    expect(html).toContain('37.50 USDC is not a standard amount.');
  });

  it('keeps the advice and drops the counts when the pool\'s activity is unknown', () => {
    const html = renderToStaticMarkup(<DepositCrowd amount={25n * USDC} activity={null} own={[]} />);
    expect(html).toContain('wait before your first private action');
    expect(html).not.toContain('last 30 days');
    expect(html).not.toContain('last 24 hours');
  });

  it('has no amount line before an amount is typed', () => {
    const html = renderToStaticMarkup(<DepositCrowd amount={null} activity={ACTIVITY} own={[]} />);
    expect(html).not.toContain('last 30 days');
    expect(html).toContain('9 from 5 wallets');
  });
});

describe('WaitAdvice', () => {
  it('tells the user to wait before the first private action', () => {
    const html = renderToStaticMarkup(<WaitAdvice />);
    expect(html).toContain('Wait before your first private action');
    expect(html).toContain('easy to match to it by time');
  });
});
