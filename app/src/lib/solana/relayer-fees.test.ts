// The relayer fee each amount form shows and the smallest amount it accepts (relayer-fees.ts): an amount the fee would
// swallow (out_amount > fee on chain, min_trade, min_liquidity or turbo's minimum after the fee) is stopped before
// anything is proved. Numbers are the relayer's at SOL $57.56 (the devnet Pyth price on 5 Dec 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelayerFeesResponse } from '@veiled/sdk/api/types';

const env = vi.hoisted(() => ({ mode: 'solana' as 'solana' | 'mock', table: null as unknown, fails: false, reads: 0 }));
vi.mock('./mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mode')>()),
  currentPrivateMode: async () => env.mode,
}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  readRelayerFeeTable: async () => {
    env.reads++;
    if (env.fails) throw new Error('404 not_found');
    return env.table;
  },
}));
vi.mock('./mock/source', async (importOriginal) => ({ ...(await importOriginal<typeof import('./mock/source')>()), mockConfig: () => ({ minFee: 10_000 }) }));

import {
  adaptRelayerFees, minSpend, pricedAt, quickAmountsFrom, readRelayerFees, relayFeeFor, resetRelayerFees, spendError,
} from './relayer-fees';

const row = (fee: number, refused: string | null = null) => ({ fee: String(fee), network_cost_usdc: '0', rent_lamports: '0', tx_fee_lamports: '0', refused });
const TABLE: RelayerFeesResponse = {
  sol_usd: 57.56, sol_usd_source: 'pyth', sol_usd_publish_time: 1_796_400_000, margin_bps: 2000, min_fee: '10000', max_fee: '200000',
  actions: { mkt_buy: row(131_522), mkt_sell: row(131_522), turbo_bet: row(131_522), parlay_buy: row(200_000, 'create_fee_above_max'), mkt_create: row(200_000, 'create_fee_above_max') },
};

beforeEach(() => {
  resetRelayerFees();
  Object.assign(env, { mode: 'solana', table: TABLE, fails: false, reads: 0 });
});

describe('the smallest amount a private action accepts', () => {
  it('a venue buy: the fee plus min_trade (0.1), rounded up to the cent', () => {
    expect(minSpend(131_522, 100_000)).toBe(240_000);
    // At SOL $70 and $150 (technical reference "Costs and infrastructure").
    expect(minSpend(159_947, 100_000)).toBe(260_000);
    expect(minSpend(342_742, 100_000)).toBe(450_000);
  });

  it('a create: the fee plus min_liquidity; a turbo bet: the fee plus 0.001; with no minimum, above the fee', () => {
    expect(minSpend(510_731, 10_000_000)).toBe(10_520_000);
    expect(minSpend(131_522, 1_000)).toBe(140_000);
    expect(minSpend(10_000)).toBe(20_000);
    expect(minSpend(0, 100_000)).toBe(100_000);
  });

  it('spendError names the minimum and why; nothing for an empty or large enough amount', () => {
    expect(spendError(0, 131_522, 100_000)).toBeNull();
    expect(spendError(240_000, 131_522, 100_000)).toBeNull();
    expect(spendError(200_000, 131_522, 100_000)).toBe('Enter at least 0.24 USDC: the 0.13 USDC relayer fee comes off first, and 0.10 USDC must remain.');
    expect(spendError(100_000, 131_522)).toBe('Enter at least 0.14 USDC: the relayer fee is 0.13 USDC.');
  });

  it('quick amounts below the minimum are not offered', () => {
    expect(quickAmountsFrom([0.5, 1, 2, 5, 10, 25], 240_000, 5)).toEqual([0.5, 1, 2, 5, 10]);
    expect(quickAmountsFrom([0.5, 1, 2, 5, 10, 25], 520_000, 5)).toEqual([1, 2, 5, 10, 25]);
    expect(quickAmountsFrom([1, 2, 5], 10_520_000)).toEqual([]);
  });
});

describe('the relayer fee table', () => {
  it('adapts GET /v1/relayer/fees: fees per action, the refused ones, the price it was taken at', async () => {
    const f = (await readRelayerFees())!;
    expect(f).toMatchObject({ solUsd: 57.56, source: 'pyth', minFee: 10_000, refused: { parlay_buy: 'create_fee_above_max', mkt_create: 'create_fee_above_max' } });
    expect(relayFeeFor(f, 'mkt_buy')).toBe(131_522);
    expect(relayFeeFor(f, 'turbo_bet', 10_000)).toBe(131_522);
    expect(pricedAt(f)).toBe('SOL at $57.56 (Pyth)');
    expect(pricedAt(adaptRelayerFees({ ...TABLE, sol_usd: 150, sol_usd_source: 'fallback' }))).toBe('SOL at $150.00 (last known)');
    expect(pricedAt(adaptRelayerFees({ ...TABLE, sol_usd: 0, sol_usd_source: 'fixed' }))).toBe('devnet floor');
  });

  it('is read once per 30 s however many forms ask', async () => {
    await Promise.all([readRelayerFees(), readRelayerFees(), readRelayerFees()]);
    expect(env.reads).toBe(1);
  });

  it('an API without the route (or without a relayer): no table, and each form falls back to the floor it knows', async () => {
    env.fails = true;
    expect(await readRelayerFees()).toBeNull();
    expect(relayFeeFor(null, 'mkt_buy', 10_000)).toBe(10_000);
  });

  it('the demo pool charges its minimum fee for everything, and names no price', async () => {
    env.mode = 'mock';
    const f = (await readRelayerFees())!;
    expect(env.reads).toBe(0);
    expect(relayFeeFor(f, 'mkt_buy')).toBe(10_000);
    expect(relayFeeFor(f, 'mkt_create')).toBe(10_000);
    expect(pricedAt(f)).toBeNull();
  });
});
