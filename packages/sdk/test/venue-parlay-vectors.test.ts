// Parlay vectors shared with the Solana program: solana/tests/tests/parlay_venue.rs replays this same file against
// veiled_venue (its host math, `parlay::math::check_parlay_buy`, and PARLAY_BUY on LiteSVM with the markets' reserves
// written in), so the program and parlay.ts give the same odds, payouts, fees and refusals.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PARLAY_CONFIG, type ParlayConfig, checkParlayBuy, parlayClaimAmount, parlaySettleStatus, quoteParlay,
} from '../src/venue/parlay.js';
import type { Reserves } from '../src/venue/math.js';

interface Leg { marketId: string; outcome: number; reserves: string[]; numOutcomes: number; capBps?: string; exposure?: string }
interface Expect { error?: string; legOddsBps?: string[]; combinedOddsBps?: string; payout?: string; feeIfWon?: string; netIfWon?: string; maxStake?: string }
interface BuyCase { name: string; stake: string; pool: string; exposure: string; minPayout: string; config?: Record<string, string>; legs: Leg[]; expect: Expect }
interface Doc {
  defaults: Record<string, string>;
  buys: BuyCase[];
  claims: { status: number; payout: string; stake: string; feeBps: string; paid: string }[];
  settle: { legStates: number[]; status: number }[];
}
const doc = JSON.parse(readFileSync(new URL('./vectors/parlay.json', import.meta.url), 'utf8')) as Doc;
const B = (s: string): bigint => BigInt(s);

function input(c: BuyCase) {
  const config: Partial<ParlayConfig> = Object.fromEntries(Object.entries(c.config ?? {}).map(([k, v]) => [k, B(v)]));
  return {
    stake: B(c.stake),
    pool: B(c.pool),
    exposure: B(c.exposure),
    minPayout: B(c.minPayout),
    config,
    legs: c.legs.map((l) => ({
      marketId: B(l.marketId),
      outcome: l.outcome,
      reserves: l.reserves.map(B) as unknown as Reserves,
      numOutcomes: l.numOutcomes,
      ...(l.capBps !== undefined ? { capBps: B(l.capBps) } : {}),
      ...(l.exposure !== undefined ? { exposure: B(l.exposure) } : {}),
    })),
  };
}

describe('parlay vectors (shared with the program)', () => {
  it('the defaults are NEAR ParlayGlobals::default()', () => {
    expect(Object.fromEntries(Object.entries(DEFAULT_PARLAY_CONFIG).map(([k, v]) => [k, String(v)]))).toEqual(doc.defaults);
  });

  it('every buy gives the recorded odds, payout, fee and max stake, or the recorded refusal', () => {
    expect(doc.buys.length).toBeGreaterThan(40);
    const refusals = new Set<string>();
    for (const c of doc.buys) {
      if (c.expect.error) {
        refusals.add(c.expect.error);
        expect(() => checkParlayBuy(input(c)), c.name).toThrowError(expect.objectContaining({ code: c.expect.error }));
        continue;
      }
      const q = checkParlayBuy(input(c));
      expect(q.legs.map((l) => String(l.oddsBps)), c.name).toEqual(c.expect.legOddsBps);
      expect(String(q.combinedOddsBps), c.name).toBe(c.expect.combinedOddsBps);
      expect(String(q.potentialPayout), c.name).toBe(c.expect.payout);
      expect(String(q.feeIfWon), c.name).toBe(c.expect.feeIfWon);
      expect(String(q.netIfWon), c.name).toBe(c.expect.netIfWon);
      expect(String(q.maxStake), c.name).toBe(c.expect.maxStake);
      // The quote alone agrees with the checked buy.
      expect(quoteParlay(input(c)).potentialPayout).toBe(q.potentialPayout);
    }
    // Every refusal of the twin is exercised.
    expect([...refusals].sort()).toEqual(
      ['BadOutcome', 'CombinedOdds', 'DuplicateLeg', 'LegCount', 'LegExposure', 'LegLiquidity', 'LegOdds', 'LegOddsTooLow', 'MaxPayout', 'MinStake', 'PoolCapacity', 'Slippage'],
    );
  });

  it('a market cap of 0 is the default cap', () => {
    const c = doc.buys.find((b) => b.name.startsWith('NEAR behaviour: two even legs'))!;
    const withZero = { ...input(c), legs: input(c).legs.map((l) => ({ ...l, capBps: 0n })) };
    expect(checkParlayBuy(withZero).maxStake).toBe(B(c.expect.maxStake!));
  });

  it('claims and settlement', () => {
    for (const c of doc.claims) expect(String(parlayClaimAmount(c.status, B(c.payout), B(c.stake), B(c.feeBps)))).toBe(c.paid);
    for (const s of doc.settle) expect(parlaySettleStatus(s.legStates)).toBe(s.status);
  });
});
