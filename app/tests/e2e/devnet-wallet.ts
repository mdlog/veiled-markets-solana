/**
 * The injected devnet tester wallet for the opt-in devnet specs (turbo-devnet, parlay-devnet), as venue-devnet.spec.ts
 * has it (that spec keeps its own copy). The tester's key is read by the spec from a path given in the environment and
 * stays in the Node process: the page asks Node to sign through exposed functions. Nothing here prints or writes it.
 *
 * `__signCount` counts message signatures (the unlock), `__txCount` transaction signatures (a deposit, a public vote):
 * a private step must leave `__txCount` unchanged, and its relayed transaction must not name the wallet.
 */
import { ed25519 } from '@noble/curves/ed25519'
import { VersionedTransaction, type Keypair } from '@solana/web3.js'
import type { Page } from '@playwright/test'
import { nav } from './wallet'

const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com'

export const txCount = (page: Page) => page.evaluate(() => (window as unknown as { __txCount: number }).__txCount)

/** Collects the signatures the relayer returns for this page's private actions (POST /v1/relay). */
export function collectRelays(page: Page): string[] {
  const relays: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/v1/relay')) return
    const j = (await r.json().catch(() => ({}))) as { signature?: string }
    if (j.signature) relays.push(j.signature)
  })
  return relays
}

/** Goes to an app path without a reload: the unlocked keys live in this tab's memory. */
export async function goInApp(page: Page, path: string) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

export async function connectDevnet(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /^Launch app/ }).first().click()
  await page.getByRole('button', { name: /Devnet Test Wallet/ }).click()
  await page.waitForURL(/\/dashboard/)
  await nav(page, 'Portfolio')
}

export async function installDevnetWallet(page: Page, kp: Keypair) {
  await page.exposeFunction('__devnetSignMessage', (b64: string) =>
    Buffer.from(ed25519.sign(Buffer.from(b64, 'base64'), kp.secretKey.slice(0, 32))).toString('base64'),
  )
  await page.exposeFunction('__devnetSignTransaction', (b64: string) => {
    const tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'))
    tx.sign([kp])
    return Buffer.from(tx.serialize()).toString('base64')
  })
  await page.addInitScript(
    ({ address, pubkeyB64 }) => {
      const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
      const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
      const w = window as unknown as {
        __devnetSignMessage(b: string): Promise<string>
        __devnetSignTransaction(b: string): Promise<string>
        __signCount: number
        __txCount: number
      }
      w.__signCount = 0
      w.__txCount = 0
      const chains = ['solana:devnet'] as const
      const account = { address, publicKey: unb64(pubkeyB64), chains, features: ['solana:signMessage', 'solana:signTransaction'], label: 'Devnet tester' }
      let accounts: (typeof account)[] = []
      const listeners = new Set<(p: { accounts: (typeof account)[] }) => void>()
      const wallet = {
        version: '1.0.0',
        name: 'Devnet Test Wallet',
        icon: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#e8c46b"/></svg>'),
        chains,
        get accounts() {
          return accounts
        },
        features: {
          'standard:connect': { version: '1.0.0', connect: async () => ((accounts = [account]), listeners.forEach((l) => l({ accounts })), { accounts }) },
          'standard:disconnect': { version: '1.0.0', disconnect: async () => { accounts = []; listeners.forEach((l) => l({ accounts })) } },
          'standard:events': { version: '1.0.0', on: (_e: string, l: (p: { accounts: (typeof account)[] }) => void) => (listeners.add(l), () => listeners.delete(l)) },
          'solana:signMessage': {
            version: '1.0.0',
            signMessage: async (...inputs: { message: Uint8Array }[]) =>
              Promise.all(
                inputs.map(async ({ message }) => {
                  w.__signCount++
                  return { signedMessage: message, signature: unb64(await w.__devnetSignMessage(b64(message))) }
                }),
              ),
          },
          'solana:signTransaction': {
            version: '1.0.0',
            supportedTransactionVersions: ['legacy', 0],
            signTransaction: async (...inputs: { transaction: Uint8Array }[]) =>
              Promise.all(
                inputs.map(async ({ transaction }) => {
                  w.__txCount++
                  return { signedTransaction: unb64(await w.__devnetSignTransaction(b64(transaction))) }
                }),
              ),
          },
        },
      }
      const register = (api: { register: (x: typeof wallet) => void }) => api.register(wallet)
      window.addEventListener('wallet-standard:app-ready', (e) => register((e as CustomEvent).detail))
      window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }))
    },
    { address: kp.publicKey.toBase58(), pubkeyB64: Buffer.from(kp.publicKey.toBytes()).toString('base64') },
  )
}

export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    const j = (await r.json().catch(() => ({ error: { code: r.status } }))) as { result: T; error?: { code?: number } }
    if ((r.status === 429 || j.error?.code === 429) && attempt < 8) {
      await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)))
      continue
    }
    if (j.error) throw new Error(JSON.stringify(j.error))
    return j.result
  }
}

/** Every account a transaction touches, including those loaded from lookup tables. */
export async function accountsOf(signature: string): Promise<string[]> {
  for (let i = 0; i < 20; i++) {
    const tx = await rpc<{
      transaction: { message: { accountKeys: (string | { pubkey: string })[] } }
      meta: { loadedAddresses?: { writable: string[]; readonly: string[] } }
    } | null>('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }])
    if (tx) {
      const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey))
      return [...keys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])]
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error(`transaction ${signature} not found`)
}
