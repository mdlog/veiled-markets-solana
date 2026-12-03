import { describe, expect, it } from 'vitest';
import { formMinLiquidity } from './governance-client';

// The relayer takes its fee from the amount first, and the venue checks what reaches the pool against its minimum
// (services/api venue/quote.ts lp_add: `amountIn < cfg.minLiquidity`). A form that asked for exactly the venue's
// minimum was refused with below_min_liquidity.
describe('formMinLiquidity', () => {
  it('asks for the venue minimum plus the relayer fee floor', () => {
    expect(formMinLiquidity(10_000_000n, 10_000)).toBe(10_010_000n);
  });
  it('is the venue minimum when the relayer charges nothing', () => {
    expect(formMinLiquidity(10_000_000n, 0)).toBe(10_000_000n);
  });
});
