/**
 * Opt-in: the venue through the UI against the live devnet deployment (veiled_venue, the relayer, the indexer and the
 * services API), mirroring devnet.spec.ts. Not part of `npm run e2e`, and skipped unless both variables are set.
 *
 *   VENUE_DEVNET_URL=http://127.0.0.1:8799 VENUE_DEVNET_KEY=/path/to/devnet-web-tester.json \
 *     npx playwright test venue-devnet --project=desktop --workers=1
 *
 * VENUE_DEVNET_URL is a preview built with VITE_FEATURES=venueMarkets,create,liquidity,resolution,committee. The
 * tester's key is read from VENUE_DEVNET_KEY at test time and stays in this Node process: the injected Wallet Standard
 * wallet asks Node to sign through an exposed function. The key is never printed or written anywhere.
 *
 * Private steps (deposit aside) must never ask the wallet to sign and must not name its key; the public resolution
 * step (VENUE_DEVNET_VOTE_MARKET, a venue market whose trading has closed) is signed by the wallet and bonded.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { ed25519 } from '@noble/curves/ed25519'
import { Keypair, VersionedTransaction } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import { nav } from './wallet'

const URL_ = process.env.VENUE_DEVNET_URL
const KEY = process.env.VENUE_DEVNET_KEY
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com'
/**
 * A venue market (decimal id) open for trading, and the label of the outcome to buy. The default is the devnet smoke
 * market (outcomes "Above $250", "$200 to $250", "Below $200"); set VENUE_DEVNET_MARKET to one whose trading is open.
 */
const MARKET = process.env.VENUE_DEVNET_MARKET ?? '4009151831334233383'
const OUTCOME = process.env.VENUE_DEVNET_OUTCOME ?? 'Above $250'
/** Optional: a venue market whose trading has closed, and the outcome to cast one public bonded vote for. */
const VOTE_MARKET = process.env.VENUE_DEVNET_VOTE_MARKET ?? ''
const VOTE_OUTCOME = process.env.VENUE_DEVNET_VOTE_OUTCOME ?? OUTCOME
const exact = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
const OUT = process.env.VENUE_DEVNET_LOG ?? ''
const SHOTS = new URL('../../docs/port-screens/', import.meta.url)

test.skip(!URL_ || !KEY, 'set VENUE_DEVNET_URL and VENUE_DEVNET_KEY to run the venue against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

const shot = (page: Page, name: string) => page.screenshot({ path: new URL(`venue-devnet-${name}.png`, SHOTS).pathname })
const txCount = (page: Page) => page.evaluate(() => (window as unknown as { __txCount: number }).__txCount)

async function connectDevnet(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /^Launch app/ }).first().click()
  await page.getByRole('button', { name: /Devnet Test Wallet/ }).click()
  await page.waitForURL(/\/dashboard/)
  await nav(page, 'Portfolio')
}

/** Opens /market/<id> inside the running app, without a reload: the unlocked keys live in this tab's memory. */
async function openMarket(page: Page, id: string) {
  await page.evaluate((a) => {
    window.history.pushState({}, '', `/market/${a}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, id)
  await expect(page).toHaveURL(new RegExp(id))
}

async function installDevnetWallet(page: Page, kp: Keypair) {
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

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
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
async function accountsOf(signature: string): Promise<string[]> {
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

test('live devnet venue: private buy and sell on a venue market, then an optional public bonded vote', async ({ page }) => {
  test.setTimeout(900_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/v1/relay')) return
    const j = (await r.json().catch(() => ({}))) as { signature?: string }
    if (j.signature) {
      relays.push(j.signature)
      if (OUT) writeFileSync(OUT, JSON.stringify(relays, null, 2))
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('heading', { name: 'Private balance' })).toBeVisible({ timeout: 60_000 })

  // The venue market renders from /v1/venue/markets/:id: labels, prices and the public/bonded resolution notice.
  await openMarket(page, MARKET)
  // The header logo is an h1 too: the market title is the page's other one.
  await expect(page.getByRole('heading', { level: 1 }).filter({ hasNotText: 'Veiled Markets' }).first()).toBeVisible({ timeout: 60_000 })
  await shot(page, 'market')

  // MKT_BUY 1 mUSDC: proven here, signed by the relayer.
  const txBefore = await txCount(page)
  await page.getByRole('button', { name: exact(OUTCOME) }).first().click()
  await page.getByPlaceholder('0.00').first().fill('1')
  await page.getByRole('button', { name: `Buy ${OUTCOME} Shares` }).click()
  await expect(page.getByText('Shares Purchased!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(0)
  const buySig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(buySig)).not.toContain(me)

  // MKT_SELL part of it.
  await page.getByRole('button', { name: 'Buy More Shares' }).click()
  await page.getByRole('button', { name: 'Sell', exact: true }).click()
  await page.getByRole('button', { name: new RegExp(`${exact(OUTCOME).source}.*shares`) }).first().click()
  await page.getByPlaceholder('0.00').first().fill('0.3')
  await page.getByRole('button', { name: /^Sell for/ }).click()
  await expect(page.getByText('Shares Sold!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(1)
  const sellSig = relays.at(-1) ?? ''
  expect(sellSig).not.toBe(buySig)
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(sellSig)).not.toContain(me)

  if (!VOTE_MARKET) return
  // vote_outcome: public, bonded, signed by the wallet (one transaction).
  await openMarket(page, VOTE_MARKET)
  await page.getByRole('button', { name: 'Resolve', exact: true }).click()
  await expect(page.getByTestId('venue-public-notice')).toContainText('public and bonded')
  await page.getByRole('button', { name: exact(VOTE_OUTCOME) }).last().click()
  await page.getByRole('button', { name: new RegExp(`^Vote: ${exact(VOTE_OUTCOME).source.slice(1)} Wins`) }).click()
  await expect(page.getByText('Transaction Submitted')).toBeVisible({ timeout: 120_000 })
  expect(await txCount(page)).toBe(txBefore + 1)
  await shot(page, 'vote')
})
