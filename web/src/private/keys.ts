/**
 * Note keys for one unlocked session (ARCHITECTURE section 3), from @veiled/sdk/notes.
 *
 * The wallet signs KEY_MESSAGE once (no transaction). ed25519 is deterministic, so the same wallet derives the same
 * keys in any browser (PRD F2). The signature is checked first: a wallet that signs some other format would derive
 * keys it could never recover. Keys live in memory only and are zeroed on lock; nothing is written to storage.
 */
import { KEY_MESSAGE } from '@veiled/sdk/constants'
import { deriveKeys, keyMessageBytes, origin as originOf, verifyKeySignature } from '@veiled/sdk/notes'
import { DataError } from '@/data/types'
import { toHex } from '@/lib/hex'

export const UNLOCK_MESSAGE = KEY_MESSAGE
export const unlockMessageBytes = keyMessageBytes

export interface VaultKeys {
  sk: bigint
  pk: bigint
  /** 32-byte memo key; also the viewing key for disclosure. */
  memoKey: Uint8Array
  /** origin of the wallet these keys belong to */
  origin: bigint
  wallet: string
  /** Short public id of this key set: the same wallet shows the same id on every device. */
  keyId: string
}

/** Wallets whose signatures were checked deterministic in this session (memory only, never persisted). */
const deterministic = new Set<string>()

export const needsDeterminismCheck = (wallet: string) => !deterministic.has(wallet)

function refuse(): never {
  throw new DataError(
    'wallet-missing-feature',
    'Your wallet returned a signature Veiled cannot use to recover your balance.',
    'Use a wallet that signs plain messages (Phantom, Solflare, Backpack, MetaMask). Hardware wallets often cannot.',
  )
}

/**
 * Keys from the unlock signature. On the first unlock of a wallet in this session the caller passes a second
 * signature over the same message: both must verify and be identical (PRD F2). A wallet that signs
 * non-deterministically (some MPC / threshold wallets) would derive different keys next time and lose the balance,
 * so it is refused; there is never a silent fallback to random keys.
 */
export async function unlockKeys(wallet: string, signature: Uint8Array, second?: Uint8Array): Promise<VaultKeys> {
  if (signature.length !== 64 || !verifyKeySignature(wallet, signature)) refuse()
  if (second !== undefined) {
    if (second.length !== 64 || !verifyKeySignature(wallet, second)) refuse()
    if (!signature.every((b, i) => b === second[i])) {
      throw new DataError(
        'wallet-missing-feature',
        'This wallet signs the same message differently each time, so a private balance made with it could not be recovered later.',
        'Nothing was unlocked. Use Phantom, Solflare or Backpack, which sign deterministically. Some MPC or threshold wallets do not.',
      )
    }
    deterministic.add(wallet)
  }
  const k = deriveKeys(signature)
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`veiled-key-id:${k.pk.toString()}`)),
  )
  return { sk: k.sk, pk: k.pk, memoKey: k.memoKey, origin: originOf(wallet), wallet, keyId: toHex(digest).slice(0, 12) }
}

/** Zero the memo key in place and drop the spend key; called on lock, disconnect and account change. */
export function wipe(keys: VaultKeys | null) {
  if (!keys) return
  keys.memoKey.fill(0)
  ;(keys as { sk: bigint }).sk = 0n
}
