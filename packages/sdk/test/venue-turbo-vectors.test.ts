// Turbo vectors shared with the Solana program: solana/tests/tests/turbo_round.rs replays this same file against
// veiled_venue on LiteSVM (bets, settles, claims, close), so the program and turbo.ts give the same numbers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TURBO_CANCELLED, TURBO_RESOLVED, bettingDeadline, closeTurboRound, turboClaimAmount, turboFee, turboPayout,
  turboStake, turboWinner,
} from '../src/venue/turbo.js';
import { assetIdFromHash, roundId } from '../src/venue/ids.js';

interface Bet { side: number; amountIn: string; stake: string; fee: string }
interface RoundClaim { side: number; stake: string; payout?: string; error?: string }
interface RoundCase {
  name: string; bets: Bet[]; baseline: string; close: string; winner: number; status: number; poolUp: string;
  poolDown: string; feePot: string; payoutPool: string; winningStake: string; claims: RoundClaim[]; sweptAtClose: string;
}
interface Doc {
  roundIds: { symbol: string; openTs: string; roundId: string; assetId: string }[];
  fees: { amountIn: string; fee?: string; stake?: string; error?: string }[];
  bettingDeadlines: { openTs: string; closeTs: string; bettingDeadline: string }[];
  winners: { baseline: string; close: string; winner: number }[];
  payouts: { stake: string; payoutPool: string; winningStake: string; payout: string }[];
  claims: { status: number; side: number; winningOutcome: number; stake: string; totalUp: string; totalDown: string; payoutPool: string; payout?: string; error?: string }[];
  rounds: RoundCase[];
}
const doc = JSON.parse(readFileSync(new URL('./vectors/turbo.json', import.meta.url), 'utf8')) as Doc;
const B = (s: string): bigint => BigInt(s);

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('turbo vectors (shared with the program)', () => {
  it('round id = sha256(symbol || open_ts i64 LE) and its asset id', () => {
    for (const v of doc.roundIds) {
      const id = roundId(v.symbol, B(v.openTs));
      expect(hex(id)).toBe(v.roundId);
      expect(assetIdFromHash(id)).toBe(B(v.assetId));
    }
  });

  it('bet fee and stake', () => {
    expect(doc.fees.length).toBeGreaterThan(5);
    for (const f of doc.fees) {
      if (f.error) {
        expect(() => turboStake(B(f.amountIn))).toThrowError(expect.objectContaining({ code: f.error }));
        continue;
      }
      expect(turboFee(B(f.amountIn))).toBe(B(f.fee!));
      expect(turboStake(B(f.amountIn))).toBe(B(f.stake!));
    }
  });

  it('betting deadline, winner and payout', () => {
    for (const d of doc.bettingDeadlines) expect(bettingDeadline(B(d.openTs), B(d.closeTs))).toBe(B(d.bettingDeadline));
    for (const w of doc.winners) expect(turboWinner(B(w.baseline), B(w.close))).toBe(w.winner);
    for (const p of doc.payouts) expect(turboPayout(B(p.stake), B(p.payoutPool), B(p.winningStake))).toBe(B(p.payout));
  });

  it('claims', () => {
    for (const c of doc.claims) {
      const input = { status: c.status, side: c.side, winningOutcome: c.winningOutcome, stake: B(c.stake), totalUp: B(c.totalUp), totalDown: B(c.totalDown), payoutPool: B(c.payoutPool) };
      if (c.error) expect(() => turboClaimAmount(input)).toThrowError(expect.objectContaining({ code: c.error }));
      else expect(turboClaimAmount(input)).toBe(B(c.payout!));
    }
  });

  it('whole rounds: pools, close, every claim and what the close sweeps', () => {
    expect(doc.rounds.length).toBeGreaterThanOrEqual(4);
    for (const r of doc.rounds) {
      let up = 0n; let down = 0n; let fees = 0n;
      for (const b of r.bets) {
        expect(turboFee(B(b.amountIn))).toBe(B(b.fee));
        expect(turboStake(B(b.amountIn))).toBe(B(b.stake));
        if (b.side === 1) up += B(b.stake); else down += B(b.stake);
        fees += B(b.fee);
      }
      expect([up, down, fees]).toEqual([B(r.poolUp), B(r.poolDown), B(r.feePot)]);
      const close = closeTurboRound(B(r.baseline), B(r.close), up, down);
      expect(close.winner).toBe(r.winner);
      expect(close.status).toBe(r.status);
      expect(close.payoutPool).toBe(B(r.payoutPool));
      expect(r.status === TURBO_RESOLVED ? close.winningStake : 0n).toBe(B(r.winningStake));
      let paid = 0n;
      for (const c of r.claims) {
        const input = { status: close.status, side: c.side, winningOutcome: close.winner, stake: B(c.stake), totalUp: up, totalDown: down, payoutPool: close.payoutPool };
        if (c.error) {
          expect(() => turboClaimAmount(input)).toThrowError(expect.objectContaining({ code: c.error }));
        } else {
          const got = turboClaimAmount(input);
          expect(got).toBe(B(c.payout!));
          paid += got;
        }
      }
      // The vault keeps the floor rounding; the close sweeps it with the fee pot (a cancelled round refunds stakes).
      expect(up + down + fees - paid).toBe(B(r.sweptAtClose));
      if (r.status === TURBO_CANCELLED) expect(paid).toBe(up + down);
    }
  });
});
