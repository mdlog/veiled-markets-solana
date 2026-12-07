/**
 * Ported from web/tests/e2e/devnet.spec.ts; connecting, the nav and opening a market follow this app's pages.
 *
 * Opt-in: the full private flow through the UI against the live devnet deployment (real program, relayer, indexer and
 * screening). Not part of `npm run e2e`.
 *
 *   DEVNET_URL=http://127.0.0.1:8798 DEVNET_KEY=/path/to/devnet-web-tester.json \
 *     npx playwright test devnet --project=desktop --workers=1
 *
 * The tester's key is read from DEVNET_KEY at test time and stays in this Node process: the injected Wallet Standard
 * wallet asks Node to sign through an exposed function. The key is never printed or written anywhere.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { ed25519 } from '@noble/curves/ed25519'
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import { nav } from './wallet'

const URL_ = process.env.DEVNET_URL
const KEY = process.env.DEVNET_KEY
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com'
const MARKET = process.env.DEVNET_MARKET ?? 'aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C'
const OUT = process.env.DEVNET_LOG ?? ''
/** Resume after a finished BUY: DEVNET_BUY_SIG=<signature> skips the deposit and the buy. */
const BUY_SIG = process.env.DEVNET_BUY_SIG ?? ''
const MUSDC = '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const SHOTS = new URL('../../docs/screenshots/', import.meta.url)

test.skip(!URL_ || !KEY, 'set DEVNET_URL and DEVNET_KEY to run against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

/** Connect the way a visitor does in this app ("Launch app" on the landing page), then open Portfolio. */
async function connectDevnet(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /^Launch app/ }).first().click()
  await page.getByRole('button', { name: /Devnet Test Wallet/ }).click()
  await page.waitForURL(/\/dashboard/)
  await nav(page, 'Portfolio')
}

/** Opens /market/<address> inside the running app, without a reload: the unlocked keys live in this tab's memory. */
async function openMarket(page: Page, address: string) {
  await page.evaluate((a) => {
    window.history.pushState({}, '', `/market/${a}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, address)
  await expect(page).toHaveURL(new RegExp(address))
}
const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: new URL(`devnet-${name}.png`, SHOTS).pathname, fullPage })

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
      const account = {
        address,
        publicKey: unb64(pubkeyB64),
        chains,
        features: ['solana:signMessage', 'solana:signTransaction'],
        label: 'Devnet tester',
      }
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
    // The public devnet RPC rate-limits: back off and try again.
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

test('live devnet: unlock, deposit, private buy, sell, withdraw to origin', async ({ page }) => {
  test.setTimeout(900_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const sigs: { step: string; signature: string }[] = []
  const log = (step: string, signature: string) => {
    sigs.push({ step, signature })
    if (OUT) writeFileSync(OUT, JSON.stringify(sigs, null, 2))
  }
  page.on('response', async (r) => {
    try {
      const req = r.request()
      if (req.method() !== 'POST') return
      if (r.url().includes('/v1/relay')) {
        const j = (await r.json()) as { signature?: string }
        if (j.signature) log('relay', j.signature)
      } else if (r.url().includes('/register')) {
        const j = (await r.json()) as { signature?: string }
        if (j.signature) log('register', j.signature)
      } else if ((req.postData() ?? '').includes('"sendTransaction"')) {
        const j = (await r.json()) as { result?: string }
        if (j.result) log('deposit', j.result)
      }
    } catch {
      // not JSON
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)

  await connectDevnet(page)
  // Live program: no demo banner.
  await expect(page.getByText('The Veiled program is not live here yet', { exact: false })).toHaveCount(0)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })
  const before = (await page.getByTestId('private-balance').textContent()) ?? ''
  let buySig = BUY_SIG
  if (!buySig) {
  // Deposit 5 mUSDC: the one transaction the wallet signs.
  await page.getByRole('button', { name: 'Deposit', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  const amount = process.env.DEVNET_DEPOSIT ?? '5'
  // The wallet's public mUSDC (read from the Solana RPC, not the Veiled API), its SOL and the private balance are shown before
  // anything is signed.
  await expect(dialog.getByTestId('wallet-usdc')).toContainText(/[1-9][\d,]*\.\d\d mUSDC/, { timeout: 60_000 })
  await expect(dialog.getByTestId('wallet-usdc')).toContainText('(public)')
  await expect(dialog.getByTestId('wallet-sol')).toContainText('Private balance:')
  await dialog.getByLabel('Amount').fill(amount)
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'What the chain shows' }).getByText(`Deposit ${Number(amount).toFixed(2)} USDC into the Veiled pool`)).toBeVisible({ timeout: 120_000 })
  // Finished: every step green (Confirming included), the new balance once the indexer has the leaf, and Done.
  await expect(dialog.locator('[data-step="confirm"]')).toHaveAttribute('data-reached', 'true')
  await expect(dialog.getByTestId('balance-update')).toContainText('Private balance:', { timeout: 120_000 })
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByTestId('private-balance')).not.toHaveText(before, { timeout: 120_000 })
  if (process.env.DEVNET_DEPOSIT_ONLY) return

  // Private BUY 1 mUSDC of YES on the listed external market.
  // Keys live in memory only: move by links, as a user does.
  await openMarket(page, MARKET)
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  await expect(page.getByText(/^Private: /)).toBeVisible({ timeout: 60_000 })
  await page.getByLabel('Amount (USDC)').fill('1')
  await expect(page.getByTestId('fee-breakdown')).toBeVisible({ timeout: 60_000 })
  await shot(page, 'market-ticket')
  const txBefore = await page.evaluate(() => (window as unknown as { __txCount: number }).__txCount)
  await page.getByRole('button', { name: 'Buy YES privately' }).click()
  const progress = page.getByRole('progressbar', { name: 'Private action progress' })
  await expect(progress).toBeVisible()
  await expect(page.getByText('Prove in this browser')).toBeVisible()
  await page.waitForTimeout(1500)
  await progress.scrollIntoViewIfNeeded()
  await shot(page, 'progress')
  await expect(page.getByText('What only you see')).toBeVisible({ timeout: 300_000 })
  await expect(page.getByText(/Veiled pool bought YES with/)).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { __txCount: number }).__txCount)).toBe(txBefore)
  buySig = sigs.filter((s) => s.step === 'relay').at(-1)?.signature ?? ''
  expect(buySig).not.toBe('')
  } else {
    await openMarket(page, MARKET)
    await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  }

  // SELL the YES shares just bought.
  let sellSig = process.env.DEVNET_SELL_SIG ?? ''
  if (!sellSig) {
    // A finished buy shows its receipt with Done, which brings the form back.
    const done = page.getByTestId('trade-done').getByRole('button', { name: 'Done', exact: true })
    if (await done.isVisible()) await done.click()
    await page.getByRole('radio', { name: 'Sell' }).click()
    await page.getByRole('button', { name: /^Held: / }).click()
    await page.getByRole('button', { name: 'Sell YES privately' }).click()
    await expect(page.getByText(/Veiled pool sold .* YES/)).toBeVisible({ timeout: 300_000 })
    sellSig = sigs.filter((s) => s.step === 'relay').at(-1)?.signature ?? ''
    expect(sellSig).not.toBe(buySig)
  }

  // The tester's key is in neither private trade.
  for (const s of [buySig, sellSig]) expect(await accountsOf(s)).not.toContain(me)

  // WITHDRAW to the origin wallet.
  await nav(page, 'Portfolio')
  await expect(page.getByTestId('private-balance')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Withdraw', exact: true }).first().click()
  const wd = page.getByRole('dialog', { name: 'Withdraw to your wallet' })
  await wd.getByLabel('Amount').fill('3')
  await wd.getByRole('button', { name: 'Withdraw', exact: true }).click()
  await expect(wd.getByRole('region', { name: 'What the chain shows' }).getByText(/Veiled pool paid .* to your wallet/)).toBeVisible({ timeout: 300_000 })
  await expect(wd.locator('[data-step="confirm"]')).toHaveAttribute('data-reached', 'true')
  await expect(wd.getByTestId('balance-update')).toContainText('Private balance:', { timeout: 120_000 })
  await wd.getByRole('button', { name: 'Done', exact: true }).click()
  const wdSig = sigs.filter((s) => s.step === 'relay').at(-1)?.signature ?? ''
  // The withdrawal pays the origin wallet's mUSDC account (its ATA), the only place this wallet appears again.
  const [ata] = PublicKey.findProgramAddressSync(
    [kp.publicKey.toBytes(), new PublicKey(TOKEN_PROGRAM).toBytes(), new PublicKey(MUSDC).toBytes()],
    new PublicKey(ATA_PROGRAM),
  )
  expect(await accountsOf(wdSig)).toContain(ata.toBase58())
  await shot(page, 'portfolio-after-withdraw')
})

/** Screenshots of the live pool: a held private position, Radar's pool row and "Find the wallet", Trust. */
test('live devnet: screenshots with a held private position', async ({ page }) => {
  test.skip(!process.env.DEVNET_SHOTS, 'set DEVNET_SHOTS=1')
  test.setTimeout(600_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const sigs: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && r.url().includes('/v1/relay')) {
      const j = (await r.json().catch(() => ({}))) as { signature?: string }
      if (j.signature) {
        sigs.push(j.signature)
        if (OUT) writeFileSync(OUT, JSON.stringify(sigs, null, 2))
      }
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  if (process.env.DEVNET_BUY !== '0') {
    await openMarket(page, MARKET)
    await expect(page.getByText(/^Private: /)).toBeVisible({ timeout: 60_000 })
    await page.getByLabel('Amount (USDC)').fill(process.env.DEVNET_BUY ?? '1')
    await expect(page.getByTestId('fee-breakdown')).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(1000)
    await shot(page, 'market-ticket')
    await page.getByRole('button', { name: 'Buy YES privately' }).click()
    const progress = page.getByRole('progressbar', { name: 'Private action progress' })
    await expect(page.getByText('Prove in this browser')).toBeVisible()
    await page.waitForTimeout(1500)
    await progress.scrollIntoViewIfNeeded()
    await shot(page, 'progress')
    await expect(page.getByText('What only you see')).toBeVisible({ timeout: 300_000 })
    // No demo labels on the live private path.
    await expect(page.getByText(/simulated|demo pool/i)).toHaveCount(0)
    await page.getByRole('region', { name: 'Your position here' }).scrollIntoViewIfNeeded().catch(() => undefined)
    await shot(page, 'trade-done')
  }

  if (process.env.DEVNET_PORTFOLIO !== '0') {
    await nav(page, 'Portfolio')
    await expect(page.getByRole('table', { name: 'Your private positions' })).toBeVisible({ timeout: 120_000 })
    await page.waitForTimeout(1500)
    await shot(page, 'portfolio')
  }

  await nav(page, 'Radar')
  await page.getByLabel('Market', { exact: true }).selectOption(MARKET)
  // The public devnet RPC rate-limits the API now and then: retry the way a user would.
  const pool = page.getByRole('img', { name: 'Veiled pool' }).first()
  for (let i = 0; i < 8 && !(await pool.isVisible()); i++) {
    const retry = page.getByRole('button', { name: 'Retry' })
    if (await retry.isVisible()) await retry.click()
    await page.waitForTimeout(4000)
  }
  await expect(pool).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Find the wallet' }).first().click()
  await expect(page.getByText('The signer was the relayer.')).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(1000)
  await shot(page, 'radar')

  await nav(page, 'Trust')
  await expect(page.getByTestId('scheduled-change')).not.toContainText('Reading scheduled changes', { timeout: 60_000 })
  await page.waitForTimeout(1500)
  await shot(page, 'trust', true)
})

test('live devnet: a wallet with no mUSDC is stopped before it signs, then gets test mUSDC', async ({ page }) => {
  test.skip(!process.env.DEVNET_EMPTY, 'set DEVNET_EMPTY=1')
  test.setTimeout(300_000)
  // A fresh wallet, in memory only: no mUSDC account and no SOL.
  const kp = Keypair.generate()
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  await page.getByRole('button', { name: 'Deposit', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  const funds = dialog.getByTestId('wallet-usdc')
  await expect(funds).toContainText('0.00 mUSDC', { timeout: 60_000 })
  await expect(funds).toContainText('Your wallet holds 0.00 mUSDC (public).')
  await dialog.getByLabel('Amount').fill('5')
  // Port: the dialog disables Deposit with the reason in words, instead of a check after the click.
  await expect(dialog.getByRole('button', { name: 'Deposit', exact: true })).toBeDisabled()
  await expect(dialog.getByTestId('deposit-reason')).toContainText('less than this deposit')
  await shot(page, 'deposit-no-musdc')

  await dialog.getByRole('button', { name: 'Get test mUSDC' }).click()
  await expect(funds).toContainText('1,000.00 mUSDC', { timeout: 120_000 })
  await expect(funds).toContainText('The pm-AMM devnet faucet sent test mUSDC')

  // Still no SOL: the dialog names it before anything is signed (Deposit stays disabled), and the wallet is never
  // asked to sign.
  await expect(dialog.getByTestId('deposit-reason-sol')).toContainText('Your wallet needs a little devnet SOL for the network fee.', { timeout: 60_000 })
  await expect(dialog.getByRole('button', { name: 'Deposit', exact: true })).toBeDisabled()
  await expect(dialog.getByText(/reverted/i)).toHaveCount(0)
  await shot(page, 'deposit-needs-sol')
  expect(await page.evaluate(() => (window as unknown as { __txCount: number }).__txCount)).toBe(0)
})
