// The extra market reads a market page shows beside the trade: fees and disputes.
//
// NEAR-origin: getMarketFees, getMarketDispute and diagnoseTransaction of src/lib/aleo-client.ts. On Solana the pm-AMM
// market record carries no fee or dispute ledgers (they are the venue's), so these answer "none", and a signature's
// diagnosis asks the cluster.

import { rpc } from './rpc';
import { FEATURES, RPC_URL, SECONDS_PER_TICK } from './config';

export interface MarketFeesData {
  market_id: string;
  protocol_fees: bigint;
  creator_fees: bigint;
  /** Venue markets: the LP fee pot (sells pay it). */
  lp_fees?: bigint;
}

export interface DisputeDataResult {
  market_id: string;
  disputer: string;
  proposed_outcome: number;
  bond_amount: bigint;
  disputed_at: bigint;
}

/**
 * The market's fee pots. pm-AMM pays its fee to the DAO and the creator directly, so nothing accrues; a venue market
 * accrues protocol, creator and LP fees (LP_WITHDRAW pays them: the LP fee to every LP, the creator fee to the
 * creator's founder LP, the Creator LP).
 */
export async function getMarketFees(marketId: string, _programId?: string): Promise<MarketFeesData | null> {
  if (FEATURES.venueMarkets && /^\d+$/.test(marketId)) {
    const { readVenueMarket } = await import('./venue');
    const d = await readVenueMarket(marketId).catch(() => null);
    if (d) return { market_id: marketId, protocol_fees: BigInt(d.fees.protocol), creator_fees: BigInt(d.fees.creator), lp_fees: BigInt(d.fees.lp) };
  }
  return { market_id: marketId, protocol_fees: 0n, creator_fees: 0n };
}

/** A venue market's dispute, from its Market account (null for pm-AMM markets and undisputed ones). */
export async function getMarketDispute(marketId: string, _programId?: string): Promise<DisputeDataResult | null> {
  if (!FEATURES.venueMarkets || !/^\d+$/.test(marketId)) return null;
  const { readVenueMarket, readVenueState } = await import('./venue');
  const d = await readVenueMarket(marketId).catch(() => null);
  const m = d ? await readVenueState(d.market) : null;
  if (!m || !m.disputer) return null;
  return { market_id: marketId, disputer: m.disputer, proposed_outcome: m.disputeOutcome, bond_amount: m.disputeBond, disputed_at: BigInt(Math.floor(m.disputedAt / SECONDS_PER_TICK)) };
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
