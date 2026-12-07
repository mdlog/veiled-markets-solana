/**
 * Ported from web/tests/e2e/wallet.ts; `connect` and `nav` follow this app's landing page and top bar.
 *
 * A Wallet Standard wallet injected before the app loads, so the flows run without a browser extension. It holds the
 * fixture wallet "alice" (circuits/fixtures/v2.json, throwaway keys) and answers signMessage with alice's real
 * ed25519 signature of the unlock message, so the app derives the fixture keys exactly as with Phantom.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ed25519 } from '@noble/curves/ed25519'
import { bytesToNumberLE, numberToBytesLE } from '@noble/curves/abstract/utils'
import { sha512 } from '@noble/hashes/sha512'
import { test as base, type Page } from '@playwright/test'

const V2 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../circuits/fixtures/v2.json', import.meta.url)), 'utf8')) as {
  encoding: { keyMessage: string }
  wallets: Record<'alice' | 'bob', { pubkey: { base58: string; hex: string }; signatureHex: string; ed25519SeedHex: string }>
}

export const ALICE = V2.wallets.alice.pubkey.base58
const hex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16))

/** A second valid signature over the unlock message with a random nonce (what an MPC wallet may return). */
function randomizedSignature(seedHex: string, message: string): string {
  const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(hex(seedHex))
  const L = ed25519.CURVE.n
  const msg = new TextEncoder().encode(message)
  const r = bytesToNumberLE(sha512(new TextEncoder().encode('e2e-nonce'))) % L
  const R = ed25519.ExtendedPoint.BASE.multiply(r).toRawBytes()
  const k = bytesToNumberLE(sha512(new Uint8Array([...R, ...pointBytes, ...msg]))) % L
  return Buffer.from([...R, ...numberToBytesLE((r + k * scalar) % L, 32)]).toString('hex')
}

export type WalletMode = 'ok' | 'decline' | 'nondeterministic'

export async function installWallet(page: Page, mode: WalletMode = 'ok') {
  const a = V2.wallets.alice
  await page.addInitScript(
    ({ address, pubkeyHex, sigHex, altSigHex, keyMessage, mode }) => {
      const bytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16))
      const chains = ['solana:devnet', 'solana:testnet', 'solana:localnet', 'solana:mainnet'] as const
      const account = {
        address,
        publicKey: bytes(pubkeyHex),
        chains,
        features: ['solana:signMessage', 'solana:signTransaction', 'solana:signAndSendTransaction'],
        label: 'Test',
      }
      let accounts: (typeof account)[] = []
      const listeners = new Set<(p: { accounts: (typeof account)[] }) => void>()
      let signCount = 0
      const icon =
        'data:image/svg+xml;base64,' +
        btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#8fc8ff"/></svg>')
      const wallet = {
        version: '1.0.0',
        name: 'Test Wallet',
        icon,
        chains,
        get accounts() {
          return accounts
        },
        features: {
          'standard:connect': {
            version: '1.0.0',
            connect: async () => {
              accounts = [account]
              listeners.forEach((l) => l({ accounts }))
              return { accounts }
            },
          },
          'standard:disconnect': {
            version: '1.0.0',
            disconnect: async () => {
              accounts = []
              listeners.forEach((l) => l({ accounts }))
            },
          },
          'standard:events': {
            version: '1.0.0',
            on: (_event: string, l: (p: { accounts: (typeof account)[] }) => void) => {
              listeners.add(l)
              return () => listeners.delete(l)
            },
          },
          'solana:signMessage': {
            version: '1.0.0',
            signMessage: async (...inputs: { message: Uint8Array }[]) => {
              ;(window as unknown as { __signCount: number }).__signCount = ++signCount
              if (mode === 'decline') throw new Error('User rejected the request.')
              return inputs.map(({ message }) => {
                if (new TextDecoder().decode(message) !== keyMessage) throw new Error('test wallet signs only the unlock message')
                const sig = mode === 'nondeterministic' && signCount % 2 === 0 ? altSigHex : sigHex
                return { signedMessage: message, signature: bytes(sig) }
              })
            },
          },
          'solana:signTransaction': {
            version: '1.0.0',
            supportedTransactionVersions: ['legacy', 0],
            signTransaction: async (...inputs: { transaction: Uint8Array }[]) => inputs.map((i) => ({ signedTransaction: i.transaction })),
          },
          'solana:signAndSendTransaction': {
            version: '1.0.0',
            supportedTransactionVersions: ['legacy', 0],
            signAndSendTransaction: async () => {
              throw new Error('not supported in tests')
            },
          },
        },
      }
      const register = (api: { register: (w: typeof wallet) => void }) => api.register(wallet)
      window.addEventListener('wallet-standard:app-ready', (e) => register((e as CustomEvent).detail))
      window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }))
    },
    {
      address: a.pubkey.base58,
      pubkeyHex: a.pubkey.hex,
      sigHex: a.signatureHex,
      altSigHex: randomizedSignature(a.ed25519SeedHex, V2.encoding.keyMessage),
      keyMessage: V2.encoding.keyMessage,
      mode,
    },
  )
}

/**
 * Connect the test wallet the way a visitor does in this app: "Launch app" on the landing page opens the wallet
 * picker, and once the wallet is connected the app opens /dashboard. Start the page at `/` (with ?source=mock).
 */
export async function connect(page: Page) {
  await page.getByRole('button', { name: /^Launch app/ }).first().click()
  await page.getByRole('button', { name: /Test Wallet/ }).click()
  await page.waitForURL(/\/dashboard/)
}

/**
 * Moves around the app by its nav (the top bar on desktop, the bottom bar on a phone), as a user does: keys live in
 * memory only, so a reload locks the vault.
 */
/** Pages the top menu no longer holds (Trust and Verify moved to the footer on 7 Dec 2026): reached by the footer's link. */
const FOOTER_PAGES: Record<string, string> = { Trust: '/trust', Verify: '/verify' }

export const nav = (page: Page, name: string) =>
  (FOOTER_PAGES[name]
    ? page.locator(`footer a[href="${FOOTER_PAGES[name]}"]`)
    : page.getByRole('navigation').getByRole('link', { name, exact: true })
  )
    .filter({ visible: true })
    .first()
    .click()

export const test = base.extend<{ wallet: void }>({
  wallet: [
    async ({ page }, use) => {
      await installWallet(page)
      await use()
    },
    { auto: false },
  ],
})
export { expect } from '@playwright/test'
