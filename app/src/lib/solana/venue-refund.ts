// What a position on a cancelled venue market is refunded (MKT_REFUND), computed as the program computes it
// (market_ops.rs `refund`): pro rata within the outcome, q × outcome_collateral[o] / outcome_shares[o], floored. The
// ledger is the Market account's, read from the Solana RPC; the API's copy of the same account when the RPC fails
// (and in demo mode, which has no chain).
import { RPC_URL } from './config'
import { fromBase64 } from './hex'
import { isMockData } from './mode'
import { rpc } from './rpc'
import { readVenueMarket } from './venue'
import { decodeVenueAccount } from './venue-accounts'
import { venueMath } from './venue-sdk'

export interface RefundLedger {
  /** Per outcome: what its buyers paid in net of fees, less refunds already paid (micro-USDC). */
  outcomeCollateral: bigint[]
  /** Per outcome: the shares still outstanding. */
  outcomeShares: bigint[]
  /** Where the numbers came from. */
  from: 'chain' | 'api'
}

/** The refund for `shares` of `outcome` (1-based), or null when the ledger cannot pay it (no such shares). */
export function refundOf(shares: bigint, outcome: number, ledger: RefundLedger): bigint | null {
  const o = outcome - 1
  const outstanding = ledger.outcomeShares[o]
  const collateral = ledger.outcomeCollateral[o]
  if (outstanding === undefined || collateral === undefined || shares <= 0n || outstanding === 0n || shares > outstanding) return null
  return venueMath.refundProRata(shares, collateral, outstanding)
}

const big = (v: unknown) => BigInt(v as bigint | number | string)

/** The market's refund ledger: from its Market account on chain, else from the API. Null when neither answers. */
export async function readRefundLedger(marketId: string): Promise<RefundLedger | null> {
  const detail = await readVenueMarket(marketId).catch(() => null)
  if (!detail) return null
  const api: RefundLedger = { outcomeCollateral: detail.outcome_collateral.map(big), outcomeShares: detail.outcome_shares.map(big), from: 'api' }
  if (isMockData()) return api
  try {
    const r = await rpc<{ value: { data: [string, string] } | null }>({ url: RPC_URL, retries: 2 }, 'getAccountInfo', [detail.market, { encoding: 'base64', commitment: 'confirmed' }])
    if (!r.value) return api
    const d = decodeVenueAccount('Market', fromBase64(r.value.data[0]))
    const n = detail.n
    return {
      outcomeCollateral: (d.outcome_collateral as unknown[]).slice(0, n).map(big),
      outcomeShares: (d.outcome_shares as unknown[]).slice(0, n).map(big),
      from: 'chain',
    }
  } catch {
    return api
  }
}
