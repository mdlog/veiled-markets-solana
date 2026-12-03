// venue-refund.ts: a cancelled market's refund, as market_ops.rs `refund` computes it, from the Market account.
import { describe, expect, it } from 'vitest'
import { fromBase64 } from './hex'
import { decodeVenueAccount } from './venue-accounts'
import { refundOf, type RefundLedger } from './venue-refund'

/** The devnet Market account of the US payrolls market (FHMx1V…), read on 3 December 2026 after its opening buy. */
const ACCOUNT = '277VNwDjxpr2KxVTo3U7bfsCAQAAwJkHAgAAAACX8hcBAAAAAAAAAAAAAAAAAAAAAAAAAABwyfoCAAAAAAAAAAAAAAAACDWKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApp+8AAAAAAAAAAAAAAAAAAAAAAAAAAAAINYoAAAAAACmxhQMAAAAAsbIAAAAAAACxsgAAAAAAAAAAAAAAAAAAvYURawAAAAAAAAAAAAAAAECrEmsAAAAAwOUbawAAAABftaqxN8pKLFiZM3o34BYN9XNXqpywQRPtO3WjUxUr9rhkfQEAAAAAuGR9AQAAAAAAAAAAAAAAAAAAAAAAAAAA5OCIHwAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACDWKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='

const ledger = (c: bigint[], s: bigint[]): RefundLedger => ({ outcomeCollateral: c, outcomeShares: s, from: 'chain' })

describe('refundOf', () => {
  it('pays each share of an outcome its pro-rata part of what that outcome took in, floored', () => {
    const l = ledger([30_000_000n, 9_000_000n], [45_000_000n, 18_000_000n])
    expect(refundOf(15_000_000n, 1, l)).toBe(10_000_000n)
    expect(refundOf(18_000_000n, 2, l)).toBe(9_000_000n)
    // 1 share of 7 against 10 collateral: 1.428…, floored.
    expect(refundOf(1n, 1, ledger([10n, 0n], [7n, 0n]))).toBe(1n)
  })

  it('has no refund for shares the ledger does not hold', () => {
    const l = ledger([30_000_000n, 0n], [45_000_000n, 0n])
    expect(refundOf(1n, 2, l)).toBeNull()
    expect(refundOf(46_000_000n, 1, l)).toBeNull()
    expect(refundOf(0n, 1, l)).toBeNull()
    expect(refundOf(1n, 3, l)).toBeNull()
  })

  it('reads the ledger from a real Market account: the No side holds the opening buy, net of fees', () => {
    const d = decodeVenueAccount('Market', fromBase64(ACCOUNT))
    const l = ledger((d.outcome_collateral as bigint[]).slice(0, 2).map(BigInt), (d.outcome_shares as bigint[]).slice(0, 2).map(BigInt))
    expect(l.outcomeCollateral[0]).toBe(0n)
    // The opening buy spent 9.159034 mUSDC; the relayer's fee and the venue's 1 % (protocol 0.5 % + creator 0.5 %) are not
    // collateral, so what the No side holds is a little under 99 % of it (9.057544 mUSDC on chain).
    expect(l.outcomeCollateral[1]).toBe(9_057_544n)
    expect(l.outcomeCollateral[1]!).toBeLessThan((9_159_034n * 99n) / 100n)
    const all = l.outcomeShares[1]!
    expect(all).toBeGreaterThan(0n)
    // Every No share together is refunded exactly the No collateral.
    expect(refundOf(all, 2, l)).toBe(l.outcomeCollateral[1])
  })
})
