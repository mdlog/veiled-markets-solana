// The Aleo-shaped inputs the liquidity panel builds, for the executor.
//
// NEAR-origin: buildAddLiquidityInputs, buildWithdrawLpResolvedInputs and buildClaimLpRefundInputs of
// src/lib/aleo-client.ts. On Solana LP is a venue action (LP_ADD / LP_WITHDRAW, kind 3) that this deployment does not
// serve yet: the inputs are built from the panel's own values, and the executor that runs them throws
// VenueUnavailableError. Nothing is faked.
import { nearId } from './ids';

/** `add_liquidity(market_id, amount_in, min_lp_shares)`. The token type is the one collateral (unused). */
export function buildAddLiquidityInputs(
  marketId: string,
  amountIn: bigint,
  expectedLp: bigint,
  _tokenType?: string,
  _wallet?: string | null,
): { functionName: string; inputs: string[] } {
  return { functionName: 'add_liquidity', inputs: [nearId(marketId), `${amountIn}u128`, `${(expectedLp * 99n) / 100n}u128`] };
}

/** `withdraw_lp_resolved(lp_token, min_tokens_out)`. */
export function buildWithdrawLpResolvedInputs(lpToken: string, minTokensOut: bigint, _tokenType?: string): { functionName: string; inputs: string[] } {
  return { functionName: 'withdraw_lp_resolved', inputs: [lpToken, `${minTokensOut}u128`] };
}

/** `claim_lp_refund(lp_token, min_tokens_out)`. */
export function buildClaimLpRefundInputs(lpToken: string, minTokensOut: bigint, _tokenType?: string): { functionName: string; inputs: string[] } {
  return { functionName: 'claim_lp_refund', inputs: [lpToken, `${minTokensOut}u128`] };
}
