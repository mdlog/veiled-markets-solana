// The Aleo-shaped inputs the venue panels build, for the executor.
//
// NEAR-origin: the build*Inputs helpers of src/lib/aleo-client.ts. On Solana the venue (votes, disputes, committee,
// LP) is not served by this deployment yet: each helper returns the same string list, and the executor that runs it
// throws VenueUnavailableError. Nothing is made up: the ids are the market's own.
import { nearId } from './ids';

/** `finalize_votes(market_id)`. */
export function buildFinalizeVotesInputs(marketId: string): string[] {
  return [`${nearId(marketId)}field`];
}

/** `close_market(market_id)`. */
export function buildCloseMarketInputs(marketId: string): string[] {
  return [`${nearId(marketId)}field`];
}

/** `vote_outcome(market_id, outcome, nonce, evidence?)`. */
export function buildSubmitOutcomeInputs(marketId: string, outcome: number, nonce: string, evidence?: string): string[] {
  return [`${nearId(marketId)}field`, `${outcome}u8`, nonce, ...(evidence ? [evidence] : [])];
}

/** `dispute_resolution(market_id, outcome)`. */
export function buildDisputeResolutionInputs(marketId: string, outcome: number): string[] {
  return [`${nearId(marketId)}field`, `${outcome}u8`];
}

/** `settle_market(market_id)`. */
export function buildResolveMarketInputs(marketId: string): string[] {
  return [`${nearId(marketId)}field`];
}

/** `cancel_market(market_id)`. */
export function buildCancelMarketInputs(marketId: string): string[] {
  return [`${nearId(marketId)}field`];
}

/** `dispute_resolution(market_id, outcome, bond, nonce)` (the bond is what the program requires). */
export function buildChallengeOutcomeInputs(marketId: string, outcome: number, bond: bigint, nonce: string): string[] {
  return [`${nearId(marketId)}field`, `${outcome}u8`, `${bond}u128`, nonce];
}
