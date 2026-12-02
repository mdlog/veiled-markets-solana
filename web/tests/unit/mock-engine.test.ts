import { beforeEach, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { proveSpend, verifySpendProof, type VerificationKey } from '@veiled/sdk/prover'
import { mockChain } from '@/data/mock/chain'
import { MOCK_MARKETS } from '@/data/mock/fixtures'
import { mockMarkets } from '@/data/mock/source'
import { DataError } from '@/data/types'
import { fromHex } from '@/lib/hex'
import type { OnStep } from '@/private/engine'
import { unlockKeys } from '@/private/keys'
import { MockEngine } from '@/private/mock-engine'
import type { Prover } from '@/private/prover'
import { V2 } from './fixtures'

const build = (f: string) => fileURLToPath(new URL(`../../../circuits/build/${f}`, import.meta.url))
const vkey = JSON.parse(readFileSync(build('verification_key.json'), 'utf8')) as VerificationKey

/** Real Groth16 proving in Node (SDK prover) with the same artifacts the browser downloads. */
const nodeProver: Prover = async (inputs, opts) => {
  const t0 = Date.now()
  const { proof, proof256, publicSignals } = await proveSpend(inputs, {
    wasmUrl: build('spend_v2.wasm'),
    zkeyUrl: build('spend_v2_final.zkey'),
    singleThread: true,
    onProgress: (p) => opts?.onProgress?.({ stage: p.stage === 'witness' ? 'witness' : 'prove', pct: p.fraction }),
  })
  const verified = await verifySpendProof(vkey, publicSignals, proof)
  expect(verified).toBe(true)
  return { proof256, publicSignals, verified, ms: Date.now() - t0 }
}

const alice = V2.wallets.alice
const bob = V2.wallets.bob
const USDC = 1_000_000n
const steps: string[] = []
const on: OnStep = (e) => steps.push(e.step)

describe('mock engine with real proofs', () => {
  beforeEach(() => {
    mockChain.reset()
    steps.length = 0
  })

  it('deposits, buys, sells and withdraws; another browser recovers the same notes', async () => {
    const engine = new MockEngine(nodeProver)
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const wallet: string = alice.pubkey.base58

    await engine.deposit({ keys, wallet, amount: 100n * USDC }, on)
    let snap = await engine.sync(keys, wallet)
    expect(snap.balance).toBe(100n * USDC)
    expect(mockChain.get().poolEvents[0]).toMatchObject({ kind: 'deposit', wallet, amount: 100_000_000 })

    const market = mockMarkets()[0] as (typeof MOCK_MARKETS)[number]
    const buy = await engine.trade(
      { keys, wallet, market, action: 'buy', side: 'yes', amount: 40n * USDC, minOutput: 1n, fee: 50_000n, snapshot: snap },
      on,
    )
    expect(buy.signer).not.toBe(wallet)
    expect(buy.footprint.find((l) => l.label === 'Your wallet')?.value).toBe('Not in this transaction')
    expect(steps).toContain('prove')
    snap = await engine.sync(keys, wallet)
    expect(snap.balance).toBe(60n * USDC)
    const pos = snap.positions[0]
    expect(pos?.side).toBe('yes')
    expect(pos?.marketId).toBe(market.marketId)
    expect(pos && pos.shares > 40n * USDC).toBe(true) // price < 1: more shares than USDC
    expect(snap.history.map((h) => h.kind)).toEqual(['buy', 'deposit'])
    expect(snap.history[0]?.usdc).toBe(40n * USDC)

    // The buy moved the market's price up.
    expect((mockMarkets()[0]?.price ?? 0) > market.price).toBe(true)

    const half = (pos?.shares ?? 0n) / 2n
    await engine.trade(
      { keys, wallet, market: mockMarkets()[0]!, action: 'sell', side: 'yes', amount: half, minOutput: USDC, fee: 50_000n, snapshot: snap },
      on,
    )
    snap = await engine.sync(keys, wallet)
    expect(snap.balance > 60n * USDC).toBe(true)
    expect(snap.positions[0]?.shares).toBe((pos?.shares ?? 0n) - half)

    const before = snap.balance
    await engine.withdraw({ keys, wallet, amount: 30n * USDC, fee: 50_000n, snapshot: snap }, on)
    snap = await engine.sync(keys, wallet)
    expect(snap.balance).toBe(before - 30n * USDC)
    expect(mockChain.get().poolEvents[0]).toMatchObject({ kind: 'withdraw', wallet, amount: 30_000_000 - 50_000 })

    // F2: same wallet, fresh keys object (another browser): same notes. Another wallet: none.
    const again = await new MockEngine(nodeProver).sync(await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex)), wallet)
    expect(again.balance).toBe(snap.balance)
    expect(again.positions).toHaveLength(1)
    const other = await engine.sync(await unlockKeys(bob.pubkey.base58, fromHex(bob.signatureHex)), bob.pubkey.base58)
    expect(other.notes).toHaveLength(0)
  }, 120_000)

  it('leaves notes unspent when slippage protection trips', async () => {
    const engine = new MockEngine(nodeProver)
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const wallet: string = alice.pubkey.base58
    await engine.deposit({ keys, wallet, amount: 10n * USDC }, on)
    const snap = await engine.sync(keys, wallet)
    const err = await engine
      .trade(
        { keys, wallet, market: mockMarkets()[1]!, action: 'buy', side: 'no', amount: 10n * USDC, minOutput: 10_000n * USDC, fee: 50_000n, snapshot: snap },
        on,
      )
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DataError)
    expect((err as DataError).code).toBe('slippage')
    expect((await engine.sync(keys, wallet)).balance).toBe(10n * USDC)
    expect(mockChain.get().nullifiers).toHaveLength(0)
  }, 60_000)

  it('refuses a flagged wallet at screening and respects the pause', async () => {
    const engine = new MockEngine(nodeProver)
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const { MOCK_ADDRESSES } = await import('@/data/mock/fixtures')
    await expect(engine.deposit({ keys, wallet: MOCK_ADDRESSES.flagged, amount: USDC }, on)).rejects.toMatchObject({
      code: 'screening-refused',
    })
    mockChain.update((s) => {
      s.depositsPaused = true
    })
    await expect(engine.deposit({ keys, wallet: alice.pubkey.base58, amount: USDC }, on)).rejects.toMatchObject({
      code: 'deposits-paused',
    })
  })
})
