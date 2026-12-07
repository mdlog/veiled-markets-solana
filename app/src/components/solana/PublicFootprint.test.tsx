// Portfolio's "What the chain shows about this wallet": the wallet's deposits and withdrawals, from its own notes. It
// asks the API for nothing: a dossier read would send the wallet's address to the server that relays its private
// actions, which could then pair the address with the IP behind them.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { HistoryEntry } from '@/lib/solana/engine';

const asked = vi.hoisted(() => ({ wallets: [] as (string | undefined)[] }));
vi.mock('@/lib/solana/vault', () => ({ useVault: () => ({ status: 'ready', refresh: async () => undefined }) }));
vi.mock('@/lib/solana/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/mode')>()),
  usePrivateConfig: () => ({ minFee: 48_800, minDeposit: 1_000_000 }),
  usePrivateMode: () => 'sdk',
}));
vi.mock('@/lib/solana/market-hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/market-hooks')>()),
  useRadarWallet: (wallet: string | undefined) => {
    asked.wallets.push(wallet);
    return { data: { wallet, positions: [], poolEvents: [{ kind: 'deposit', amount: 999_000_000, t: 0, signature: 'FromTheApi' }] }, isLoading: false, error: null, refetch: () => undefined };
  },
}));

import { PublicFootprint } from './PrivateAccount';

const WALLET = 'AQA4tV3bkDgnFWjb5ow8Xy9JqHDTiyRGnTWzZGTbiz8i';
const entry = (o: Partial<HistoryEntry>): HistoryEntry => ({ id: 'x', t: 1_796_000_000, kind: 'deposit', usdc: 0n, shares: 0n, leafIndex: 0, tree: 0, ...o });
const render = (history: HistoryEntry[]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <PublicFootprint wallet={WALLET} history={history} />
    </MemoryRouter>,
  );

describe('PublicFootprint', () => {
  it('lists the deposits and withdrawals of the wallet\'s own notes', () => {
    const html = render([
      entry({ id: 'd1', kind: 'deposit', usdc: 25_000_000n, signature: 'Dep1' }),
      entry({ id: 'w1', kind: 'withdraw', usdc: 10_000_000n, signature: 'Wd1' }),
      entry({ id: 'b1', kind: 'buy', usdc: 7_000_000n, signature: 'Buy1' }),
    ]);
    expect(html).toContain('Deposited 25.00 USDC');
    expect(html).toContain('Withdrew (relayer fee included) 10.00 USDC');
    expect(html).not.toContain('7.00 USDC');
  });

  it('never asks the API for the wallet\'s dossier', () => {
    asked.wallets = [];
    const html = render([entry({ id: 'd1', usdc: 25_000_000n, signature: 'Dep1' })]);
    expect(asked.wallets).toEqual([]);
    expect(html).not.toContain('999.00 USDC');
  });

  it('says so when the wallet has made no deposit or withdrawal', () => {
    expect(render([])).toContain('No deposits or withdrawals yet.');
  });
});
