// The extra market reads a market page shows beside the trade: fees and disputes.
//
// NEAR-origin: getMarketFees, getMarketDispute and diagnoseTransaction of src/lib/aleo-client.ts. On Solana the pm-AMM
// market record carries no fee or dispute ledgers (they are the venue's), so these answer "none", and a signature's
// diagnosis asks the cluster.

import { rpc } from './rpc';
import { RPC_URL } from './config';

export interface MarketFeesData {
  market_id: string;
  protocol_fees: bigint;
  creator_fees: bigint;
}

export interface DisputeDataResult {
  market_id: string;
  disputer: string;
  proposed_outcome: number;
  bond_amount: bigint;
  disputed_at: bigint;
}

/** The market's fee pots: pm-AMM pays its fee to the DAO and the creator directly, so nothing accrues here. */
export async function getMarketFees(marketId: string, _programId?: string): Promise<MarketFeesData | null> {
  return { market_id: marketId, protocol_fees: 0n, creator_fees: 0n };
}

/** A market's dispute: disputes are a venue feature that this deployment does not serve yet. */
export async function getMarketDispute(_marketId: string, _programId?: string): Promise<DisputeDataResult | null> {
  return null;
}

/** What the cluster says about a signature this browser sent. */
export async function diagnoseTransaction(txId: string): Promise<{ found: boolean; status: 'accepted' | 'rejected' | 'unknown'; message?: string }> {
  try {
    const answer = await rpc<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>(
      { url: RPC_URL },
      'getSignatureStatuses',
      [[txId], { searchTransactionHistory: true }],
    );
    const status = answer.value[0];
    if (!status?.confirmationStatus) return { found: false, status: 'unknown', message: 'Not on the cluster yet' };
    if (status.err) return { found: true, status: 'rejected', message: JSON.stringify(status.err) };
    return { found: true, status: 'accepted' };
  } catch (e) {
    return { found: false, status: 'unknown', message: e instanceof Error ? e.message : String(e) };
  }
}
