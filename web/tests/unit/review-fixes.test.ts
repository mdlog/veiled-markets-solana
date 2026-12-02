/** ARCHITECTURE §12 "security review fixes" as the web app applies them (F-01 … F-06). */
import { describe, expect, it } from 'vitest'
import { adaptConfig, adaptMarket, adaptQuote, adaptTree } from '@/data/api-adapter'
import { assertPrivateBuy, boundFee, maxPrivateBuy, MAX_FEE_CEILING, openForPrivateBuy } from '@/data/listing'
import { MOCK_MARKETS } from '@/data/mock/fixtures'
import { DataError, type Market } from '@/data/types'
import { cn } from '@/lib/cn'
import { partsFor } from '@/private/engine'
import type { OwnedNote } from '@/private/engine'
import { isUnknownRoot } from '@/private/sdk-compat'
import { selectInputs } from '@/private/selection'
import { feeFor, validUntilFor } from '@/private/sdk-engine'
import { receiptTree } from '@/pages/Verify'

const USDC = 1_000_000n
const note = (tree: number, index: number, amount: bigint, kind = 1): OwnedNote =>
  ({
    tree, index, kind, asset: 1n, sub: 0, amount, commitment: BigInt(tree * 1000 + index), blinding: 1n, nullifier: 1n,
    status: 'unspent', minted: false, spent: false, action: 0, market: null, t: 0,
  }) as OwnedNote
const usdc = { kind: 1, asset: 1n, sub: 0 }
const base = MOCK_MARKETS.find((m) => m.pool && !m.resolved) as Market

describe('F-05 listing and the private buy cap', () => {
  it('opens curated and admin-listed markets for private buys, never foreign collateral', () => {
    expect(openForPrivateBuy({ ...base, curated: true, listed: false })).toBe(true)
    expect(openForPrivateBuy({ ...base, curated: false, listed: true })).toBe(true)
    expect(openForPrivateBuy({ ...base, curated: false, listed: false })).toBe(false)
    expect(openForPrivateBuy({ ...base, curated: false, listed: undefined })).toBe(false)
    expect(openForPrivateBuy({ ...base, curated: true, listed: true, tradable: false })).toBe(false)
  })

  it('caps a buy at max_buy_bps of the market vault, or the API figure when given', () => {
    const m = { ...base, liquidity: 500 * 1_000_000 }
    expect(maxPrivateBuy(m, undefined)).toBe(50_000_000) // default 10 %
    expect(maxPrivateBuy(m, { maxBuyBps: 500 })).toBe(25_000_000)
    expect(maxPrivateBuy({ ...m, vaultLiquidity: 200 * 1_000_000 }, { maxBuyBps: 1000 })).toBe(20_000_000)
    expect(maxPrivateBuy({ ...m, maxBuy: 7 }, { maxBuyBps: 1000 })).toBe(7)
  })

  it('stops an unlisted or oversized buy with a plain message', () => {
    const m = { ...base, curated: false, listed: false }
    expect(() => assertPrivateBuy(m, undefined, 1)).toThrow(/not yet open for private buys/)
    const open = { ...base, curated: true, liquidity: 100 * 1_000_000 }
    expect(() => assertPrivateBuy(open, { maxBuyBps: 1000 }, 10_000_000)).not.toThrow()
    try {
      assertPrivateBuy(open, { maxBuyBps: 1000 }, 10_000_001)
      throw new Error('expected a refusal')
    } catch (e) {
      expect(e).toBeInstanceOf(DataError)
      expect((e as DataError).code).toBe('buy-too-large')
      expect((e as DataError).message).toBe('A private buy here can put at most 10.00 USDC into the market.')
    }
  })
})

describe('F-01 capped fees to Treasury', () => {
  it('binds the quote, never below min_fee, never above max_fee or 1 USDC', () => {
    expect(boundFee(300_000, { minFee: 100_000, maxFee: 1_000_000 })).toBe(300_000)
    expect(boundFee(50_000, { minFee: 100_000, maxFee: 1_000_000 })).toBe(100_000)
    expect(boundFee(2_000_000, { minFee: 100_000, maxFee: 1_000_000 })).toBe(1_000_000)
    expect(boundFee(2_000_000, { minFee: 0, maxFee: 5_000_000 })).toBe(MAX_FEE_CEILING)
    expect(feeFor(400_000n, 100_000n, { maxFee: 1_000_000 })).toBe(400_000n)
    expect(() => feeFor(1_200_000n, 0n, { maxFee: 1_000_000 })).toThrow(/above the 1.00 USDC fee cap/)
  })

  it('valid_until stays inside the program window (I-07)', () => {
    const now = 1_000_000
    expect(validUntilFor(now + 600, {}, now)).toBe(BigInt(now + 600))
    expect(validUntilFor(now + 99_999, {}, now)).toBe(BigInt(now + 3_540))
    expect(validUntilFor(0, { maxValidFor: 900 }, now)).toBe(BigInt(now + 600))
  })

  it('reads fee_account (Treasury), max_fee, max_buy_bps, min_deposit and the active tree from /v1/config', () => {
    const cfg = adaptConfig({
      cluster: 'devnet', cluster_code: 1, program_id: 'P', deployed: true, usdc_mint: 'U', pmamm_program: 'A',
      dao_usdc: null, screening_signer: null, active_tree: 2, max_valid_for: 3600,
      pdas: { config: 'C', tree: 'T', authority: 'Au', pool_usdc: 'PU', treasury_usdc: 'TR' },
      fees: { min_fee: '50000', max_fee: '750000' },
      caps: { max_deposit: '1', wallet_cap_24h: '1', tvl_cap: '1', tvl: '0', min_deposit: '2000000', max_buy_bps: 500 },
      deposits_paused: false,
      relayer: { enabled: true, paused: false, fee_payer: 'R', fee_account: 'TR', min_fee: '60000' },
      alts: [],
    } as never)
    expect(cfg).toMatchObject({ relayerFeeAccount: 'TR', treasuryUsdc: 'TR', maxFee: 750_000, maxBuyBps: 500, minDeposit: 2_000_000, activeTree: 2, minFee: 60_000, configTimelockSec: 600 })
    const pre = adaptConfig({ ...(cfg as object), cluster: 'devnet', fees: { min_fee: null, max_fee: null }, caps: null, relayer: { enabled: false, paused: false, fee_payer: null, fee_account: null, min_fee: '0' }, pdas: null, alts: [] } as never)
    expect(pre).toMatchObject({ maxFee: MAX_FEE_CEILING, maxBuyBps: 1000, minDeposit: 1_000_000, activeTree: 0 })
  })

  it('reads listing and the buy cap from markets and quotes', () => {
    const m = adaptMarket({ ...wireMarket, listed: false, buy_cap: '12345', liquidity: '900' } as never)
    expect(m).toMatchObject({ listed: false, maxBuy: 12345, vaultLiquidity: 900 })
    const q = adaptQuote({ relayer_fee: '1', pmamm_fee: '0', amount: '1', expected_output: '1', listed: false, buy_cap: '77', max_fee: '1000000' } as never, 'M', 'yes')
    expect(q).toMatchObject({ listed: false, buyCap: 77, maxFee: 1_000_000 })
  })
})

describe('F-02 trees roll over', () => {
  it('keys leaves by (tree, index)', () => {
    const [a, b] = adaptTree({ tree: 3, from: 0, next: 2, complete: true, leaves: [
      { tree: 3, index: 0, commitment: '00', memo: '', minted_amount: '0', action: 0, market: null, side: 0, slot: 1, signature: 's', finalized: true },
      { index: 1, commitment: '00', memo: '', minted_amount: '0', action: 0, market: null, side: 0, slot: 1, signature: 's', finalized: true },
    ] } as never)
    expect([a?.tree, a?.index, b?.tree, b?.index]).toEqual([3, 0, 3, 1])
  })

  it('one proof spends notes of one tree; otherwise the order splits, one action per tree', () => {
    const notes = [note(0, 0, 6n * USDC), note(1, 0, 6n * USDC)]
    expect(selectInputs(notes, usdc, 5n * USDC)).toMatchObject({ kind: 'ready', notes: [{ amount: 6n * USDC }] })
    const split = selectInputs(notes, usdc, 10n * USDC)
    expect(split.kind).toBe('split')
    if (split.kind !== 'split') return
    expect(split.reason).toBe('several-trees')
    expect(split.parts.map((p) => [p.tree, p.amount])).toEqual([[0, 6n * USDC], [1, 4n * USDC]])
    expect(selectInputs(notes, usdc, 13n * USDC)).toMatchObject({ kind: 'insufficient', shortfall: USDC })
  })

  it('more than two notes in one tree also split, and dust that cannot pay its fee is refused plainly', () => {
    const three = [note(0, 0, 3n * USDC), note(0, 2, 3n * USDC), note(0, 4, 3n * USDC)]
    const s = selectInputs(three, usdc, 8n * USDC)
    expect(s).toMatchObject({ kind: 'split', reason: 'more-than-two-notes' })
    expect(partsFor(three, 1, 1n, 0, 8n * USDC, 50_000n)).toHaveLength(2)
    const dust = [note(0, 0, 5n * USDC), note(1, 0, 10_000n)]
    expect(() => partsFor(dust, 1, 1n, 0, 5n * USDC + 10_000n, 50_000n)).toThrow(/too small to pay their own relayer fee/)
    // A small last part borrows from the one before it, so both can pay their fee.
    const fit = selectInputs([note(0, 0, 6n * USDC), note(1, 0, 6n * USDC)], usdc, 6n * USDC + 10_000n, { minPart: 50_000n })
    expect(fit.kind === 'split' && fit.parts.map((p) => p.amount)).toEqual([6n * USDC + 10_000n - 50_001n, 50_001n])
  })

  it('the local mirror (trade panel preview) matches the SDK selection', async () => {
    const sdk = (await import('@veiled/sdk/wallet')) as unknown as Record<string, unknown>
    if (typeof sdk.selectInputs !== 'function') return // SDK before multi-tree selection
    const sdkSelect = sdk.selectInputs as (n: unknown, c: unknown, a: bigint) => { status: string; tree?: number; parts?: { tree: number; amount: bigint }[] }
    let seed = 7
    const rnd = (k: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % k)
    for (let round = 0; round < 300; round++) {
      const notes = Array.from({ length: 1 + rnd(7) }, (_, i) => note(rnd(3), i * 2, BigInt(1 + rnd(9)) * USDC))
      const amount = BigInt(1 + rnd(40)) * USDC / 2n
      const mine = selectInputs(notes, usdc, amount)
      const theirs = sdkSelect(notes, usdc, amount)
      expect(mine.kind).toBe(theirs.status)
      if (mine.kind === 'ready') expect(mine.tree).toBe(theirs.tree)
      if (mine.kind === 'split') expect(mine.parts.map((p) => [p.tree, p.amount])).toEqual(theirs.parts?.map((p) => [p.tree, p.amount]))
    }
  })

  it('reads a receipt’s tree, and treats a receipt without one as tree 0', () => {
    expect(receiptTree({ tree: 4 } as never)).toBe(4)
    expect(receiptTree({} as never)).toBe(0)
  })
})

describe('F-03 re-prove on UnknownRoot', () => {
  it("treats the relayer's unknown_root, the program's UnknownRoot and the demo pool's stale root as re-provable", () => {
    expect(isUnknownRoot(new DataError('stale-root', 'The pool moved on while your proof was built.'))).toBe(true)
    expect(isUnknownRoot({ code: 'unknown_root', message: 'root not recent' })).toBe(true)
    expect(isUnknownRoot(new Error('Program log: AnchorError ... Error Code: UnknownRoot'))).toBe(true)
    expect(isUnknownRoot({ logs: ['Program log: Error Code: UnknownRoot'] })).toBe(true)
    expect(isUnknownRoot(new DataError('slippage', 'moved'))).toBe(false)
    expect(isUnknownRoot(new Error('blockhash not found'))).toBe(false)
  })
})

describe('contrast fix', () => {
  it('keeps a text colour next to a theme font size', () => {
    expect(cn('bg-lamp text-ink-0', 'h-12 px-6 text-body')).toContain('text-ink-0')
    expect(cn('text-ivory', 'text-body-sm')).toBe('text-ivory text-body-sm')
    expect(cn('text-muted', 'text-ivory')).toBe('text-ivory')
  })
})

const wireMarket = {
  address: 'M', market_id: '9', name: 'Q', authority: 'A', yes_mint: 'Y', no_mint: 'N', start_ts: 0, end_ts: 9_999_999_999,
  price_yes: 0.5, pool_value: 1000, resolved: false, winning_side: 0, curated: false, registered: true, tradable: true,
  status: 'live',
}
