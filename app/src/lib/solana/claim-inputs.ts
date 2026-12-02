// The claim helpers the winnings modal and portfolio read.
//
// NEAR-origin: getMarketCredits, getRedeemFunction and getRefundFunction of src/lib/aleo-client.ts. On Solana a
// winning share note is redeemed privately (REDEEM, action 3) and the program mints USDC; the "credits" left in a
// market are its vault collateral, which /v1/markets reports. One collateral, so there is one function name.

import { marketSummary } from './api';

/** The collateral left in a market's vault, micro-USDC, or null when the API cannot say. */
export async function getMarketCredits(marketId: string, _programId?: string): Promise<bigint | null> {
  try {
    const m = await marketSummary(marketId);
    return m.liquidity === null ? null : BigInt(Math.round(Number(m.liquidity)));
  } catch {
    return null;
  }
}

/** The function that redeems a winning share note. */
export const getRedeemFunction = (_tokenType?: string): string => 'redeem_shares';

/** The function that refunds a share note of a cancelled market (venue action: not served yet). */
export const getRefundFunction = (_tokenType?: string): string => 'claim_refund';
