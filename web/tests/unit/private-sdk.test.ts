// The web's private side on @veiled/sdk, checked against workstream A's fixtures (circuits/fixtures/v2.json).
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { bytesToNumberLE, numberToBytesLE } from '@noble/curves/abstract/utils'
import { sha512 } from '@noble/hashes/sha512'
import { exportViewingKey, importViewingKey, noteReceipt, scanNotes as sdkScan, verifyNoteReceipt } from '@veiled/sdk/wallet'
import type { TreeLeaf } from '@/data/types'
import { fromHex, toBase64, toHex } from '@/lib/hex'
import { scanNotes, selectNotes } from '@/private/engine'
import { UNLOCK_MESSAGE, needsDeterminismCheck, unlockKeys, wipe } from '@/private/keys'
import { V2 } from './fixtures'

const { alice, bob } = V2.wallets
const hexOf = (dec: string) => BigInt(dec).toString(16).padStart(64, '0')
const b64 = (hex: string | undefined) => (hex ? toBase64(fromHex(hex)) : '')

/** The fixture's tree as the indexer would serve it, plus the nullifiers its transacts spent. */
function fixtureChain() {
  const leaves: TreeLeaf[] = []
  const put = (l: Omit<TreeLeaf, 'slot'>) => {
    leaves[l.index] = { ...l, slot: 0 }
  }
  for (const d of Object.values(V2.deposits)) {
    put({ index: d.index, commitment: d.commitmentHex, memo: b64(d.memoHex), mintedAmount: 0, action: 0, market: null, side: 0, t: d.index })
    put({ index: d.index + 1, commitment: '0'.repeat(64), memo: '', mintedAmount: 0, action: 0, market: null, side: 0, t: d.index })
  }
  const spent = new Set<string>()
  for (const x of Object.values(V2.transacts)) {
    const nfs = [x.nf1Hex, x.nf2Hex]
    nfs.forEach((n) => spent.add(n))
    const i = x.insert.index
    const meta = { action: x.action, market: null, side: x.side ?? 0, t: i, nullifiers: nfs }
    put({ index: i, commitment: hexOf(x.insert.left), memo: b64(x.args.change_memo), mintedAmount: 0, ...meta })
    put({
      index: i + 1,
      commitment: hexOf(x.insert.right),
      memo: b64(x.args.new_memo),
      mintedAmount: x.minted ? Number(x.minted.assumedAmount) : 0,
      ...meta,
    })
  }
  return { leaves, spent }
}

describe('keys (SDK notes)', () => {
  it('unlocks with the fixture signature and derives the fixture keys', async () => {
    expect(UNLOCK_MESSAGE).toBe(V2.encoding.keyMessage)
    const k = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    expect(k.sk.toString()).toBe(alice.sk)
    expect(k.pk.toString()).toBe(alice.pk)
    expect(toHex(k.memoKey)).toBe(alice.memoKeyHex)
    expect(k.origin.toString()).toBe(alice.origin)
    const again = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    expect(again.keyId).toBe(k.keyId)
    expect(k.keyId).not.toBe((await unlockKeys(bob.pubkey.base58, fromHex(bob.signatureHex))).keyId)
  })

  it('refuses a signature that is not this wallet signing the unlock message', async () => {
    await expect(unlockKeys(bob.pubkey.base58, fromHex(alice.signatureHex))).rejects.toMatchObject({
      code: 'wallet-missing-feature',
    })
    await expect(unlockKeys(alice.pubkey.base58, new Uint8Array(64))).rejects.toMatchObject({
      code: 'wallet-missing-feature',
    })
  })

  it('accepts a wallet whose two unlock signatures match, once per session', async () => {
    const sig = fromHex(alice.signatureHex)
    expect(needsDeterminismCheck(alice.pubkey.base58)).toBe(true)
    await unlockKeys(alice.pubkey.base58, sig, sig.slice())
    expect(needsDeterminismCheck(alice.pubkey.base58)).toBe(false)
    expect(needsDeterminismCheck(bob.pubkey.base58)).toBe(true)
  })

  it('refuses a wallet that signs the unlock message non-deterministically (valid but different signatures)', async () => {
    // A valid ed25519 signature with a random nonce, as an MPC / threshold wallet may produce.
    const seed = fromHex(bob.ed25519SeedHex)
    const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(seed)
    const L = ed25519.CURVE.n
    const msg = new TextEncoder().encode(UNLOCK_MESSAGE)
    const r = bytesToNumberLE(crypto.getRandomValues(new Uint8Array(64))) % L
    const R = ed25519.ExtendedPoint.BASE.multiply(r).toRawBytes()
    const k = bytesToNumberLE(sha512(new Uint8Array([...R, ...pointBytes, ...msg]))) % L
    const randomized = new Uint8Array([...R, ...numberToBytesLE((r + k * scalar) % L, 32)])
    expect(ed25519.verify(randomized, msg, pointBytes)).toBe(true)

    await expect(unlockKeys(bob.pubkey.base58, fromHex(bob.signatureHex), randomized)).rejects.toMatchObject({
      code: 'wallet-missing-feature',
      message: expect.stringMatching(/differently each time/),
    })
    expect(needsDeterminismCheck(bob.pubkey.base58)).toBe(true)
  })

  it('wipes the memo key in place', async () => {
    const k = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const ref = k.memoKey
    wipe(k)
    expect(ref.every((b) => b === 0)).toBe(true)
    expect(k.sk).toBe(0n)
  })
})

describe('scan (SDK wallet) over the fixture tree', () => {
  it('finds exactly the notes each wallet owns, with spent status and history', async () => {
    const { leaves, spent } = fixtureChain()
    const a = scanNotes(await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex)), leaves, spent)
    const b = scanNotes(await unlockKeys(bob.pubkey.base58, fromHex(bob.signatureHex)), leaves, spent)
    const aliceIdx = a.notes.map((n) => n.index)
    const bobIdx = b.notes.map((n) => n.index)
    expect(aliceIdx.filter((i) => bobIdx.includes(i))).toEqual([])
    expect(aliceIdx).toContain(0)
    expect(aliceIdx).toContain(4)
    expect(bobIdx).toContain(2)

    // Every note marked spent is one a fixture transact consumed.
    for (const n of a.notes) expect(n.spent).toBe(spent.has(n.nullifier.toString(16).padStart(64, '0')))
    // The BUY's minted shares note: memo says 0, amount comes from the leaf.
    const minted = a.notes.find((n) => n.index === V2.transacts.BUY.insert.index + 1)
    expect(minted?.minted).toBe(true)
    expect(minted?.amount.toString()).toBe(V2.transacts.BUY.minted?.assumedAmount)

    // Balance = unspent USDC notes; history covers every pair that touched alice.
    const usdc = a.notes.filter((n) => n.kind === 1 && !n.spent).reduce((s, n) => s + n.amount, 0n)
    expect(a.balance).toBe(usdc)
    expect(a.history.map((h) => h.kind).sort()).toEqual(['buy', 'deposit', 'deposit', 'redeem', 'sell', 'withdraw'])
  })

  it('selects notes and explains shortfalls in plain language', async () => {
    const { leaves, spent } = fixtureChain()
    const a = scanNotes(await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex)), leaves, spent)
    expect(selectNotes(a.notes, 1, 1n, 0, 1n)).toHaveLength(1)
    expect(() => selectNotes(a.notes, 1, 1n, 0, a.balance + 1n)).toThrow(/too small/)
  })
})

describe('disclosure (SDK receipts and viewing keys)', () => {
  it('a receipt verifies against the leaf it names and nothing else', async () => {
    const { leaves, spent } = fixtureChain()
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const note = scanNotes(keys, leaves, spent).notes.find((n) => n.index === 0)
    expect(note).toBeDefined()
    if (!note) return
    const r = noteReceipt(keys, alice.pubkey.base58, note)
    expect(verifyNoteReceipt(r, note.commitment)).toBe(true)
    expect(verifyNoteReceipt({ ...r, amount: (BigInt(r.amount) + 1n).toString() }, note.commitment)).toBe(false)
    expect(verifyNoteReceipt({ ...r, wallet: bob.pubkey.hex }, note.commitment)).toBe(false)
    expect(() => noteReceipt(keys, bob.pubkey.base58, note)).toThrow(/origin/)
  })

  it('an exported viewing key reads the history but cannot compute nullifiers', async () => {
    const { leaves } = fixtureChain()
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const vk = importViewingKey(JSON.parse(JSON.stringify(exportViewingKey(keys))))
    const seen = sdkScan(
      vk,
      leaves.map((l) => ({ tree: l.tree ?? 0, index: l.index, commitment: BigInt('0x' + l.commitment), memo: fromHex(l.memo ? toHex(Uint8Array.from(atob(l.memo), (c) => c.charCodeAt(0))) : ''), mintedAmount: l.mintedAmount ? BigInt(l.mintedAmount) : null })),
    )
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((n) => n.nullifier === null && n.status === 'unknown')).toBe(true)
    expect(JSON.stringify(exportViewingKey(keys))).not.toContain(keys.sk.toString())
  })
})
