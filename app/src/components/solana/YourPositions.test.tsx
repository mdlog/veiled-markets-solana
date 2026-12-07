// The Dashboard's Your positions widget, rendered on the server as the other panel tests are: locked, it is one line
// with the unlock; unlocked with no position it renders nothing; unlocked, it lists the newest three (with Show all)
// and draws a placeholder for a line whose name is still being read, never a name it would change later.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { PositionView } from '@/lib/solana/engine';
import type { PositionLine } from '@/lib/solana/position-lines';

const state = vi.hoisted(() => ({ vault: { status: 'locked', snapshot: null, error: null } as Record<string, unknown> }));
vi.mock('@/lib/solana/vault', () => ({ useVault: () => ({ ...state.vault, unlock: async () => undefined }) }));

import { LockedLine, OwedLine, PositionLineList, YourPositions } from './YourPositions';

const render = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const pos = (o: Partial<PositionView>): PositionView => ({ marketId: '1', market: null, side: 'yes', shares: 5_000_000n, notes: [], ...o });

describe('YourPositions', () => {
  it('locked: one line with the unlock, and View all to Portfolio', () => {
    state.vault = { status: 'locked', snapshot: null, error: null };
    const html = render(<YourPositions markets={[]} />);
    expect(html).toContain('Your positions</h3>');
    expect(html).toContain('Unlock your private balance to see your positions');
    expect(html).toContain('>Unlock</button>');
    expect(html).toContain('href="/portfolio"');
    expect(html).not.toContain('data-testid="your-position"');
  });

  it('locked after a failed unlock: the reason, and the unlock again', () => {
    state.vault = { status: 'error', snapshot: null, error: { title: 'The wallet declined the signature.' } };
    const html = render(<YourPositions markets={[]} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('The wallet declined the signature.');
    expect(html).toContain('>Unlock</button>');
  });

  it('no wallet, or unlocked with no position: nothing at all', () => {
    state.vault = { status: 'no-wallet', snapshot: null, error: null };
    expect(render(<YourPositions markets={[]} />)).toBe('');
    state.vault = { status: 'ready', snapshot: { positions: [] }, error: null };
    expect(render(<YourPositions markets={[]} />)).toBe('');
  });

  it('unlocked: the count, the newest three and Show all for the rest', () => {
    const positions = [1, 2, 3, 4, 5].map((t) => pos({ kind: 5, marketId: String(t), market: `Ticket${t}`, times: { opened: t, lastAdded: null } }));
    state.vault = { status: 'ready', snapshot: { positions }, error: null };
    const html = render(<YourPositions markets={[]} />);
    expect(html).toContain('Your positions<span class="tabular-nums"> (5)</span>');
    expect(html.match(/data-testid="your-position"/g)).toHaveLength(3);
    expect(html).toContain('Show all (2 more)');
  });

  it('settled positions waiting for a claim: one line to Portfolio\'s Claimable tab', () => {
    const one = render(<OwedLine count={1} first />);
    expect(one).toContain('href="/portfolio#claimable"');
    expect(one).toContain('1 settled position to claim');
    expect(one).toContain('Claim in Portfolio');
    expect(render(<OwedLine count={3} first={false} />)).toContain('3 settled positions to claim');
  });

  it('the busy steps of an unlock in progress', () => {
    expect(render(<LockedLine busy="unlocking" onUnlock={() => undefined} />)).toContain('Waiting for the wallet signature…');
    expect(render(<LockedLine busy="syncing" onUnlock={() => undefined} />)).toContain('Reading your private notes…');
    expect(render(<LockedLine busy="syncing" onUnlock={() => undefined} />)).toContain('disabled=""');
  });
});

describe('PositionLineList', () => {
  const line = (o: Partial<PositionLine>): PositionLine => ({
    key: 'k', type: 'markets', tag: 'Market', pending: false, name: 'Will SOL close above $250 on Friday?', side: 'Yes', tone: 'outcome1',
    size: '5 shares', value: '3.00 USDC', href: '/market/21', thumb: { url: 'https://assets.coingecko.com/coins/images/4128/small/solana.png', category: 3 }, time: 0,
    ...o,
  });

  it('each line: a link to where its Portfolio row goes, the logo, question, side in its colour, size, value and tag', () => {
    const html = render(<PositionLineList lines={[line({})]} />);
    expect(html).toContain('href="/market/21"');
    expect(html).toContain('src="https://assets.coingecko.com/coins/images/4128/small/solana.png"');
    expect(html).toContain('object-contain');
    expect(html).toContain('Will SOL close above $250 on Friday?');
    expect(html).toMatch(/bg-yes-400\/15 text-yes-400[^"]*">Yes</);
    expect(html).toContain('5 shares<span class="text-surface-200"> · 3.00 USDC</span>');
    expect(html).toContain('data-testid="position-tag">Market<');
  });

  it('a line still being read: placeholder bars, no name, no side, no logo', () => {
    const html = render(<PositionLineList lines={[line({ pending: true, name: '', side: null, tone: null, value: null, thumb: null, href: '/portfolio?type=markets' })]} />);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('skeleton');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('Will SOL');
    expect(html).toContain('href="/portfolio?type=markets"');
  });

  it('a parlay ticket: the ticket icon instead of a market logo, no side', () => {
    const html = render(<PositionLineList lines={[line({ type: 'parlays', tag: 'Parlay', name: 'Parlay ticket', side: null, tone: null, value: null, thumb: null, href: '/portfolio?type=parlays' })]} />);
    expect(html).not.toContain('<img');
    expect(html).toContain('lucide-ticket');
    expect(html).toContain('href="/portfolio?type=parlays"');
    expect(html).not.toContain('font-mono font-bold');
  });
});
