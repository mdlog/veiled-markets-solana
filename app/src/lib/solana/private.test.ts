// Unlocking the note keys (private.ts unlockKeys): the first unlock of a wallet in a browser asks for two signatures,
// to prove the wallet signs the key message the same way each time; it then keeps the key id (never the key or the
// signature), so an unlock after a reload asks for one. A key id that differs from the kept one is refused, and a
// browser whose storage is blocked keeps asking for two.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { PublicKey } from '@solana/web3.js'

const secret = ed25519.utils.randomPrivateKey()
const WALLET = new PublicKey(ed25519.getPublicKey(secret)).toBase58()

/** A deterministic Ed25519 signer (as Phantom, Solflare and Backpack) that counts its prompts. */
function signer() {
  const s = vi.fn(async (m: Uint8Array) => ed25519.sign(m, secret))
  return s
}

let store: Map<string, string>
const shim = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
}

/** A fresh copy of the module, as after a page reload (its in-memory state is gone; localStorage is not). */
async function reload() {
  vi.resetModules()
  return import('./private')
}

beforeEach(() => {
  store = new Map()
  vi.stubGlobal('localStorage', shim)
})
afterEach(() => vi.unstubAllGlobals())

describe('unlockKeys', () => {
  it('asks twice the first time, keeps only the key id, and once after a reload with the same keys', async () => {
    const first = signer()
    const a = await (await reload()).unlockKeys(WALLET, first)
    expect(first).toHaveBeenCalledTimes(2)
    const kept = [...store.entries()]
    expect(kept).toHaveLength(1)
    expect(kept[0]![0]).toMatch(new RegExp(`^veiled:key-check:v1:${WALLET}:[0-9a-f]{16}$`))
    expect(kept[0]![1]).toBe(a.keyId)
    expect(a.keyId).toMatch(/^[0-9a-f]{12}$/)

    const again = signer()
    const b = await (await reload()).unlockKeys(WALLET, again)
    expect(again).toHaveBeenCalledTimes(1)
    expect(b.keyId).toBe(a.keyId)
    expect(b.pk).toBe(a.pk)
  })

  it('within one page, an unlock after a lock asks once', async () => {
    const mod = await reload()
    await mod.unlockKeys(WALLET, signer())
    mod.lockKeys()
    const s = signer()
    await mod.unlockKeys(WALLET, s)
    expect(s).toHaveBeenCalledTimes(1)
  })

  it('refuses when the keys differ from the ones kept for this wallet, after one signature, and keeps nothing unlocked', async () => {
    const mod = await reload()
    await mod.unlockKeys(WALLET, signer())
    const [name] = [...store.keys()]
    store.set(name!, '000000000000')
    const fresh = await reload()
    const s = signer()
    await expect(fresh.unlockKeys(WALLET, s)).rejects.toMatchObject({ code: 'wallet-missing-feature' })
    expect(s).toHaveBeenCalledTimes(1)
    expect(fresh.cachedKeys()).toBeNull()
    expect(store.get(name!)).toBe('000000000000')
  })

  it('a second signature that does not verify is refused and nothing is kept', async () => {
    let n = 0
    const bad = vi.fn(async (m: Uint8Array) => (n++ === 0 ? ed25519.sign(m, secret) : new Uint8Array(64)))
    const mod = await reload()
    await expect(mod.unlockKeys(WALLET, bad)).rejects.toMatchObject({ code: 'wallet-missing-feature' })
    expect(store.size).toBe(0)
    expect(mod.cachedKeys()).toBeNull()
  })

  it('with storage blocked, every page asks for two signatures and still unlocks', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    for (let i = 0; i < 2; i++) {
      const s = signer()
      await (await reload()).unlockKeys(WALLET, s)
      expect(s).toHaveBeenCalledTimes(2)
    }
  })
})
