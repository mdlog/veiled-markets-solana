// The relayer's fee for each private action now (GET /v1/relayer/fees), for the forms that take an amount. A private
// action whose amount does not exceed its fee is refused on chain (out_amount > fee), and a venue buy, a create or a
// turbo bet also needs its minimum once the fee is off. Since 5 Dec 2026 devnet prices the fee as mainnet will (the SOL
// the relayer spends, rent included, at Pyth's SOL/USD plus a 20 % margin): tens of cents, not the 0.01 floor. These
// forms show it and stop an amount it would swallow before anything is proved.
//
// The quote at submit time stays the authority: this table is the same pricing without a market or an amount (it
// leaves out a token account the relayer might create, which only a withdrawal or a pm-AMM trade can need).
import { useEffect, useState } from 'react';
import type { RelayerFeesResponse } from '@veiled/sdk/api/types';
import { readRelayerFeeTable } from './api';
import { formatUsdc } from './format';
import { mockConfig } from './mock/source';
import { currentPrivateMode, usePrivateMode } from './mode';

export interface RelayerFees {
  /** The SOL/USD price the fees are priced at; null in the demo pool. */
  solUsd: number | null;
  /** `pyth`, `hermes`, `fixed`, `last`, `fallback`, or `demo` (the demo pool charges its floor). */
  source: RelayerFeesResponse['sol_usd_source'] | 'demo';
  /** The floor every fee respects (micro-USDC). */
  minFee: number;
  /** Per action name (mkt_buy, turbo_bet, parlay_buy, …), micro-USDC, capped at max_fee. */
  fee: Record<string, number>;
  /** Actions the relayer refuses at this price, with the reason (create_fee_above_max). */
  refused: Record<string, string>;
}

export function adaptRelayerFees(r: RelayerFeesResponse): RelayerFees {
  const fee: Record<string, number> = {};
  const refused: Record<string, string> = {};
  for (const [name, a] of Object.entries(r.actions)) {
    fee[name] = Number(a.fee);
    if (a.refused) refused[name] = a.refused;
  }
  return { solUsd: r.sol_usd, source: r.sol_usd_source, minFee: Number(r.min_fee), fee, refused };
}

/** The demo pool charges its minimum fee for every action (mock/source.ts quoteFor). */
export const demoRelayerFees = (minFee: number): RelayerFees => ({ solUsd: null, source: 'demo', minFee, fee: {}, refused: {} });

/** The fee of `action`; the floor when the table lacks it (the demo pool, an API before 5 Dec 2026). */
export function relayFeeFor(fees: RelayerFees | null | undefined, action: string, floor = 0): number {
  return fees?.fee[action] ?? Math.max(fees?.minFee ?? 0, floor);
}

/**
 * The smallest amount (micro-USDC) a spend accepts: above the relayer fee and, once the fee is off, at least
 * `minAfterFee` (the venue's min_trade for a buy, its min_liquidity for a create, turbo's minimum bet). Rounded up
 * to the cent, so the amount the form shows is one the relayer accepts.
 */
export function minSpend(fee: number, minAfterFee = 0): number {
  return Math.ceil((fee + Math.max(minAfterFee, 1)) / 10_000) * 10_000;
}

/** Why `amount` cannot be spent, or null. */
export function spendError(amount: number, fee: number, minAfterFee = 0): string | null {
  if (amount <= 0) return null;
  const min = minSpend(fee, minAfterFee);
  if (amount >= min) return null;
  return minAfterFee > 0
    ? `Enter at least ${formatUsdc(min)}: the ${formatUsdc(fee)} relayer fee comes off first, and ${formatUsdc(minAfterFee)} must remain.`
    : `Enter at least ${formatUsdc(min)}: the relayer fee is ${formatUsdc(fee)}.`;
}

/** The quick amounts (whole USDC) a form offers: those at or above its minimum, at most `count` of them. */
export function quickAmountsFrom(candidates: readonly number[], minMicro: number, count = candidates.length): number[] {
  return candidates.filter((v) => v * 1_000_000 >= minMicro).slice(0, count);
}

/** "SOL at $57.56 (Pyth)": what the fee was priced at, for the line under a form. */
export function pricedAt(fees: RelayerFees | null | undefined): string | null {
  if (!fees || fees.solUsd === null || fees.source === 'demo') return null;
  if (fees.solUsd === 0) return 'devnet floor';
  const from = fees.source === 'pyth' || fees.source === 'hermes' ? 'Pyth' : fees.source === 'fixed' ? 'fixed' : 'last known';
  return `SOL at $${fees.solUsd.toFixed(2)} (${from})`;
}

let cached: { at: number; value: Promise<RelayerFees | null> } | null = null;
const TTL_MS = 30_000;

/** The table, read at most every 30 s; null when this API has no relayer or no such route. */
export function readRelayerFees(): Promise<RelayerFees | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  const value = currentPrivateMode()
    .then((mode) => (mode === 'mock' ? demoRelayerFees(mockConfig().minFee) : readRelayerFeeTable().then(adaptRelayerFees)))
    .catch(() => null);
  cached = { at: Date.now(), value };
  return value;
}

/** Drops the cached table (tests). */
export const resetRelayerFees = () => {
  cached = null;
};

/** React hook: the table, read again every minute (the price behind it is cached a minute by the API). */
export function useRelayerFees(): RelayerFees | null {
  const mode = usePrivateMode();
  const [fees, setFees] = useState<RelayerFees | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void readRelayerFees().then((f) => live && setFees(f));
    read();
    const t = setInterval(read, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [mode]);
  return fees;
}
