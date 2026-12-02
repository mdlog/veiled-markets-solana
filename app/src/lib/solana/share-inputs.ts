// The Aleo-shaped inputs a buy or a sell builds, for the executor.
//
// NEAR-origin: buildBuySharesInputs, buildSellSharesInputs and buildMerkleProofsForAddress of src/lib/aleo-client.ts.
// On Solana the input is the pool's notes, which the executor selects itself (lib/solana/executor.ts reads the market,
// the keys and the notes from these arguments), so the string list carries the market, outcome and amounts and the
// proof is built in the browser. Nothing here is a fake proof.

import { nearId } from './ids';
import { VEILED_PROGRAM } from './config';

/** `buy_shares_private(market_id, outcome, amount_in, expected_shares, min_shares_out)`. */
export function buildBuySharesInputs(
  marketId: string,
  outcome: number,
  amountIn: bigint,
  expectedShares: bigint,
  minSharesOut: bigint,
  _tokenType: 'NEAR' | 'USDCX' | 'USAD' = 'USDCX',
  _creditsRecord?: string,
): { functionName: string; inputs: string[]; programId: string } {
  return {
    functionName: 'buy_shares_private',
    inputs: [nearId(marketId), `${outcome}u8`, `${amountIn}u128`, `${expectedShares}u128`, `${minSharesOut}u128`],
    programId: VEILED_PROGRAM,
  };
}

/** `sell_shares(share_record, tokens_desired, max_shares_used)`: the record names the note to spend. */
export function buildSellSharesInputs(
  shareRecord: string,
  tokensDesired: bigint,
  maxSharesUsed: bigint,
  _tokenType: 'NEAR' | 'USDCX' | 'USAD' = 'USDCX',
  _feeConfig?: unknown,
): { functionName: string; inputs: string[]; programId: string } {
  return {
    functionName: 'sell_shares',
    inputs: [shareRecord, `${tokensDesired}u128`, `${maxSharesUsed}u128`],
    programId: VEILED_PROGRAM,
  };
}

/** The Merkle proof of a wallet's notes: the executor reads the notes from the indexer tree instead. */
export function buildMerkleProofsForAddress(_walletAddress: string): string {
  return 'solana-notes';
}

/** The default Merkle proofs the older forms passed: unused on Solana. */
export function buildDefaultMerkleProofs(): string {
  return 'solana-notes';
}

export function buildDefaultFlattenedMerkleProofs(): { siblings: string[]; leafIndex: number }[] {
  return [];
}
