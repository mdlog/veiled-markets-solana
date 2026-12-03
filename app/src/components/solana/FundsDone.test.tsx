// After a deposit or a withdrawal the dialog says it is finished: a primary Done button (it used to leave a dim,
// disabled Deposit button and only the ×), and the private balance as the vault rescans for the new note.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const vault = vi.hoisted(() => ({ snapshot: null as { balance: bigint } | null }));
vi.mock('@/lib/solana/vault', () => ({ useVault: () => vault }));
vi.mock('@/lib/solana/mode', () => ({ usePrivateConfig: () => null, usePrivateMode: () => 'sdk' }));

import { FundsDone } from './FundsDialogs';

const render = (before: bigint | null, label?: string) => renderToStaticMarkup(<FundsDone before={before} label={label} onDone={() => {}} />);

describe('FundsDone', () => {
  it('shows a primary Done button', () => {
    vault.snapshot = { balance: 10_000_000n };
    const html = render(0n);
    expect(html).toMatch(/<button[^>]*>Done<\/button>/);
  });

  it('says the balance is updating until the vault sees the new note', () => {
    vault.snapshot = { balance: 0n };
    const html = render(0n);
    expect(html).toContain('data-updated="false"');
    expect(html).toContain('Updating your private balance…');
  });

  it('then shows the new private balance', () => {
    vault.snapshot = { balance: 10_000_000n };
    const html = render(0n);
    expect(html).toContain('data-updated="true"');
    expect(html).toContain('Private balance: <span class="font-mono text-white">10.00 USDC</span>');
  });

  it('goes back to the trade when a ticket opened the deposit', () => {
    vault.snapshot = { balance: 3_000_000n };
    expect(render(1_000_000n, 'Back to your trade')).toMatch(/<button[^>]*>Back to your trade<\/button>/);
  });

  it('does not show 0 for a locked balance', () => {
    vault.snapshot = null;
    expect(render(0n)).toContain('Your private balance is locked: unlock it to see the new total.');
  });
});
