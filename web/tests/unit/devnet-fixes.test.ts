/** Bugs found on the live devnet path (2 Dec 2026). */
import { describe, expect, it } from 'vitest'
import { feeParts } from '@/data/fees'

describe('live devnet fixes', () => {
  it('installs a Buffer global before the program client loads (browsers have none)', async () => {
    const { ensureBuffer, loadProgram } = await import('@/lib/buffer-global')
    const browserLike: { Buffer?: { from?: unknown } } = {}
    ensureBuffer(browserLike)
    expect(typeof browserLike.Buffer?.from).toBe('function')
    const existing = { Buffer: 'kept' }
    ensureBuffer(existing)
    expect(existing.Buffer).toBe('kept')
    const program = await loadProgram()
    const ix = program.screeningInstruction({
      signer: '11111111111111111111111111111112',
      signature: new Uint8Array(64),
      subject: '11111111111111111111111111111112',
      expiresAt: 1n,
      cluster: 1,
    })
    expect(ix.data.length).toBe(16 + 32 + 64 + 89)
  })

  it('splits a capped relayer fee so its parts add up to what is charged', () => {
    // devnet: network costs 0.29 USDC, fee capped at 0.20
    expect(feeParts(290_000, 200_000)).toEqual({ charged: 200_000, margin: 0, uncharged: 90_000 })
    expect(feeParts(50_000, 200_000)).toEqual({ charged: 50_000, margin: 150_000, uncharged: 0 })
    const p = feeParts(120_000, 200_000)
    expect(p.charged + p.margin).toBe(200_000)
  })
})
