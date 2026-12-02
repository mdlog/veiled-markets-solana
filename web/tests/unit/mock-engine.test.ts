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
import { advanceDemoTree, MockEngine } from '@/private/mock-engine'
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

  it('spends notes in two trees as two private actions, and re-proves quietly after UnknownRoot', async () => {
    const engine = new MockEngine(nodeProver)
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const wallet: string = alice.pubkey.base58
    const events: { step: string; part?: { index: number; count: number } }[] = []
    const track: OnStep = (e) => events.push({ step: e.step, ...(e.part ? { part: e.part } : {}) })

    await engine.deposit({ keys, wallet, amount: 6n * USDC }, track)
    advanceDemoTree() // F-02: the active tree fills up; the next deposit lands in tree 1
    await engine.deposit({ keys, wallet, amount: 6n * USDC }, track)
    let snap = await engine.sync(keys, wallet)
    expect(snap.trees).toEqual([0, 1])
    expect(snap.notes.map((n) => [n.tree, n.index])).toEqual([[0, 0], [1, 0]])
    expect(new Set(snap.history.map((h) => h.id)).size).toBe(2)

    // 10 USDC needs both notes, which sit in different trees: two withdrawals, one fee each.
    events.length = 0
    const r = await engine.withdraw({ keys, wallet, amount: 10n * USDC, fee: 50_000n, snapshot: snap }, track)
    expect(r.signatures).toHaveLength(2)
    expect(r.footprint.find((l) => l.label === 'Private actions')?.value).toMatch(/^2,/)
    expect(events.filter((e) => e.step === 'confirm').map((e) => e.part)).toEqual([
      { index: 0, count: 2 },
      { index: 1, count: 2 },
    ])
    snap = await engine.sync(keys, wallet)
    expect(snap.balance).toBe(2n * USDC) // change of the second action
    expect(mockChain.get().poolEvents.filter((e) => e.kind === 'withdraw').map((e) => e.amount).reduce((a, b) => a + b, 0)).toBe(
      10_000_000 - 2 * 50_000,
    )

    // F-03: the pool moved on while the proof was built: the engine rebuilds it, shows "refresh", and succeeds.
    mockChain.update((s) => {
      s.staleNext = true
    })
    events.length = 0
    await engine.withdraw({ keys, wallet, amount: USDC, fee: 50_000n, snapshot: snap }, track)
    const order = events.map((e) => e.step)
    expect(order.filter((s) => s === 'refresh')).toHaveLength(1)
    expect(order.lastIndexOf('prove')).toBeGreaterThan(order.indexOf('refresh'))
    expect(order[order.length - 1]).toBe('confirm')
    expect((await engine.sync(keys, wallet)).balance).toBe(USDC)
  }, 120_000)

  it('refuses a private buy in an unlisted market or above the buy cap before any proof', async () => {
    const engine = new MockEngine(nodeProver)
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const wallet: string = alice.pubkey.base58
    await engine.deposit({ keys, wallet, amount: 50n * USDC }, on)
    const snap = await engine.sync(keys, wallet)
    const unlisted = mockMarkets().find((m) => !m.listed && !m.curated && m.pool && !m.resolved)
    expect(unlisted).toBeDefined()
    steps.length = 0
    await expect(
      engine.trade({ keys, wallet, market: unlisted!, action: 'buy', side: 'yes', amount: 5n * USDC, minOutput: 1n, fee: 50_000n, snapshot: snap }, on),
    ).rejects.toMatchObject({ code: 'market-unlisted' })
    const listed = mockMarkets().find((m) => m.listed && m.pool && !m.resolved)!
    const tiny = { ...listed, liquidity: 100 * 1_000_000 } // 10% cap = 10 USDC into the swap
    await expect(
      engine.trade({ keys, wallet, market: tiny, action: 'buy', side: 'yes', amount: 20n * USDC, minOutput: 1n, fee: 50_000n, snapshot: snap }, on),
    ).rejects.toMatchObject({ code: 'buy-too-large' })
    expect(steps).not.toContain('prove')
  })
})

