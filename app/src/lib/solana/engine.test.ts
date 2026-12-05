// Engine wiring: the private engine's pure helpers and its class are wired to the Solana config.
import { describe, expect, it } from 'vitest';
import { SdkEngine, feeFor, validUntilFor, toHex, shareOf, splitLine, venueSpend, USDC_MINT, VEILED_PROGRAM } from './engine';

describe('sdk engine wiring', () => {
  it('exposes the engine class bound to the devnet program and mint', () => {
    expect(typeof SdkEngine).toBe('function');
    expect(VEILED_PROGRAM).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(USDC_MINT).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it('keeps the quoted fee at or above the floor and refuses a quote above the cap', () => {
    expect(feeFor(300n, 100n, { maxFee: 400 })).toBe(300n);
    expect(feeFor(50n, 100n, { maxFee: 400 })).toBe(100n);
    expect(() => feeFor(500n, 100n, { maxFee: 400 })).toThrow(/above the 400 fee cap/);
  });

  it('computes a valid-until no further than the config allows', () => {
    const now = 1_700_000_000;
    expect(validUntilFor(now + 120, { maxValidFor: 3600 }, now)).toBe(BigInt(now + 120));
    expect(validUntilFor(now + 10_000, { maxValidFor: 60 }, now)).toBe(BigInt(now));
    expect(validUntilFor(now, { maxValidFor: 3600 }, now)).toBe(BigInt(now + 600));
  });

  it('spends the LP class an LP withdrawal names: regular (sub 0) or the creator LP (sub 1), never both', () => {
    const market = { address: 'pda', marketId: '42', name: 'm' };
    expect(venueSpend({ action: 'lp_withdraw', market, outcome: 0 })).toEqual({ kind: 3, asset: 42n, sub: 0 });
    expect(venueSpend({ action: 'lp_withdraw', market, outcome: 1 })).toEqual({ kind: 3, asset: 42n, sub: 1 });
    expect(venueSpend({ action: 'sell', market, outcome: 2 })).toEqual({ kind: 6, asset: 42n, sub: 2 });
  });

  it('formats hex, shares and footprint splits', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
    expect(shareOf(100n, 25n, 50n)).toBe(50n);
    expect(splitLine(3).length).toBeGreaterThan(0);
  });
});
