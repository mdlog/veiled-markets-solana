// Market constants the pages read before the program's config arrives.
//
// NEAR-origin: the constants of src/lib/aleo-client.ts (FEES, MIN_TRADE_AMOUNT, MIN_LIQUIDITY,
// WINNER_CLAIM_PRIORITY_BLOCKS, CHALLENGE_WINDOW_BLOCKS). On Solana the fees come from /v1/quote and the program's
// Config; the resolution windows belong to the venue release, so their defaults stay as the NEAR app had them.

/** One tick is four seconds (SECONDS_PER_TICK). */
export const WINNER_CLAIM_PRIORITY_BLOCKS = 2_880n; // ~3.2 h
export const CHALLENGE_WINDOW_BLOCKS = 2_880n; // ~12 hours at the NEAR testnet's short windows

export const FEES = {
  PROTOCOL_FEE_BPS: 50n, // 0.5% per trade (venue)
  CREATOR_FEE_BPS: 50n,
  LP_FEE_BPS: 100n,
  TOTAL_FEE_BPS: 200n,
  FEE_DENOMINATOR: 10_000n,
};

/** pm-AMM's own swap fee on the USDC leg, in basis points. */
export const PMAMM_FEE_BPS = 200n;

export const MIN_TRADE_AMOUNT = 1_000n;
export const MIN_DISPUTE_BOND = 1_000_000n;
export const MIN_LIQUIDITY = 10_000n;
