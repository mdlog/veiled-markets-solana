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
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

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

  // MKT_SELL part of it: 0.5 USDC, above the relayer fee (priced at Pyth's SOL/USD, 0.34 at SOL $150) it pays.
  await page.getByRole('button', { name: 'Buy More Shares' }).click()
  await page.getByRole('button', { name: 'Sell', exact: true }).click()
  await page.getByRole('button', { name: new RegExp(`${exact(OUTCOME).source}.*shares`) }).first().click()
  await page.getByPlaceholder('0.00').first().fill('0.5')
  await page.getByRole('button', { name: /^Sell for/ }).click()
  await expect(page.getByText('Shares Sold!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(1)
  const sellSig = relays.at(-1) ?? ''
  expect(sellSig).not.toBe(buySig)
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(sellSig)).not.toContain(me)

  if (!VOTE_MARKET) return
  // close_market (when no one has closed it since its deadline), then vote_outcome: public, signed by the wallet,
  // one transaction each; the vote is bonded.
  await openMarket(page, VOTE_MARKET)
  await page.getByRole('button', { name: 'Resolve', exact: true }).click()
  await expect(page.getByTestId('venue-public-notice')).toContainText('public and bonded')
  let signed = 0
  const close = page.getByRole('button', { name: 'Close Market', exact: true })
  if (await close.isVisible()) {
    await close.click()
    await expect(page.getByText('Transaction Submitted')).toBeVisible({ timeout: 120_000 })
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    signed++
  }
  await page.getByRole('button', { name: exact(VOTE_OUTCOME) }).last().click({ timeout: 180_000 })
  await page.getByRole('button', { name: new RegExp(`^Vote: ${exact(VOTE_OUTCOME).source.slice(1)} Wins`) }).click()
  await expect(page.getByText('Transaction Submitted')).toBeVisible({ timeout: 120_000 })
  expect(await txCount(page)).toBe(txBefore + signed + 1)
  await shot(page, 'vote')
})

/**
 * Opt-in as well (VENUE_DEVNET_CREATE=1): what a new user does on the live site. A public deposit, signed by the wallet,
 * then a private MKT_CREATE from the Create page and a private buy on the new market. Only the deposit asks the wallet
 * to sign; the create and the buy are relayer-signed and never name the wallet. It creates a real devnet market, so
 * its question comes from VENUE_DEVNET_CREATE_QUESTION (with a default worth trading).
 */
const CREATE = process.env.VENUE_DEVNET_CREATE === '1'
const CREATE_QUESTION =
  process.env.VENUE_DEVNET_CREATE_QUESTION ?? 'Will the Pyth SOL/USD price published closest to 00:00 UTC on 31 Dec 2026 be above $80?'
const CREATE_DEPOSIT = process.env.VENUE_DEVNET_CREATE_DEPOSIT ?? '40'

test('live devnet venue: deposit, create a market privately, then buy on it', async ({ page }) => {
  test.skip(!CREATE, 'set VENUE_DEVNET_CREATE=1 to create a devnet market through the UI')
  test.setTimeout(900_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/v1/relay')) return
    // A refused relay says why in its body; the UI shows only "The relayer refused this transaction".
    if (r.status() >= 400) console.log(`relay ${r.status()}: ${(await r.text().catch(() => '')).slice(0, 500)}`)
    const j = (await r.json().catch(() => ({}))) as { signature?: string }
    if (j.signature) relays.push(j.signature)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  const balance = page.getByTestId('private-balance')
  await expect(balance).toBeVisible({ timeout: 60_000 })
  const before = await balance.innerText()

  // Deposit: public, one wallet-signed transaction. The balance follows once the indexer serves the leaf.
  const txBeforeDeposit = await txCount(page)
  await page.getByRole('button', { name: 'Deposit', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await dialog.getByLabel('Amount').fill(CREATE_DEPOSIT)
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(dialog.getByText('Deposit confirmed')).toBeVisible({ timeout: 300_000 })
  expect(await txCount(page)).toBe(txBeforeDeposit + 1)
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(balance).not.toHaveText(before, { timeout: 120_000 })
  const txAfterDeposit = await txCount(page)

  // MKT_CREATE: proven here, relayer-signed, with 20 mUSDC of the creator's liquidity.
  const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
  await nav(page, 'Markets')
  await page.getByRole('button', { name: 'New Market' }).click()
  await page.getByRole('button', { name: /Write it yourself/ }).click()
  await page.getByLabel('Market Question *').fill(CREATE_QUESTION)
  await page
    .getByLabel('Rules')
    .fill('Resolves Yes if the Pyth SOL/USD price published closest to the stated time is above the stated level, read on chain from the Pyth price account; otherwise No.')
  await page.getByRole('button', { name: /Crypto/ }).click()
  await page.getByLabel('Resolution source *').fill('https://www.pyth.network/price-feeds/crypto-sol-usd')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await page.getByLabel('Betting deadline date').fill(process.env.VENUE_DEVNET_CREATE_CLOSE ?? date(27))
  await page.getByLabel('Resolution deadline date').fill(process.env.VENUE_DEVNET_CREATE_RESOLVE ?? date(30))
  await page.getByLabel('Initial liquidity').fill('20')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(page.getByText('Private: the Veiled pool creates it, not your wallet')).toBeVisible()
  await page.getByRole('checkbox').check()
  const relaysBeforeCreate = relays.length
  await page.getByRole('button', { name: 'Create Market' }).click()
  await expect(page.getByText(/Market #\d+ is live\./)).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBeforeCreate)
  const createSig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txAfterDeposit)
  expect(await accountsOf(createSig)).not.toContain(me)
  await shot(page, 'created')

  // The new market's page, and a private 1 mUSDC buy of Yes on it.
  await page.getByRole('button', { name: 'View market' }).click()
  await expect(page.getByRole('heading', { level: 1, name: CREATE_QUESTION })).toBeVisible({ timeout: 120_000 })
  await page.getByRole('button', { name: exact('Yes') }).first().click()
  await page.getByPlaceholder('0.00').first().fill('1')
  await page.getByRole('button', { name: 'Buy Yes Shares' }).click()
  await expect(page.getByText('Shares Purchased!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBeforeCreate + 1)
  const buySig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txAfterDeposit)
  expect(await accountsOf(buySig)).not.toContain(me)
  await shot(page, 'created-buy')
  const marketPath = new URL(page.url()).pathname
  const lpSig = await lpAdd(page, relays, me)
  console.log(JSON.stringify({ market: marketPath, create: createSig, buy: buySig, lpAdd: lpSig }))
})

/**
 * Opt-in (VENUE_DEVNET_CREATE_AI=1), against a build with aiResolver on and the resolver holding a model key: the
 * "Describe it to AI" path. The AI drafts the question, rules, a source the resolver can read and both deadlines; the
 * source check passes; the AI review scores it; the create is private as above. It spends the tester's private
 * balance (20 mUSDC of liquidity, 1 mUSDC buy) and two of the resolver's daily AI calls.
 */
const CREATE_AI = process.env.VENUE_DEVNET_CREATE_AI === '1'
const AI_IDEA = process.env.VENUE_DEVNET_AI_IDEA ?? 'Will SOL be above $70 at 00:00 UTC on 31 December 2026?'

test('live devnet venue: describe a market to AI, create it privately, then buy on it', async ({ page }) => {
  test.skip(!CREATE_AI, 'set VENUE_DEVNET_CREATE_AI=1 to create a devnet market from an AI draft')
  test.setTimeout(900_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/v1/relay')) return
    if (r.status() >= 400) console.log(`relay ${r.status()}: ${(await r.text().catch(() => '')).slice(0, 500)}`)
    const j = (await r.json().catch(() => ({}))) as { signature?: string }
    if (j.signature) relays.push(j.signature)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toBeVisible({ timeout: 60_000 })
  const txBefore = await txCount(page)

  // The draft: one sentence in, a full market out (the AI takes ~15 s).
  await nav(page, 'Markets')
  await page.getByRole('button', { name: 'New Market' }).click()
  await page.getByRole('button', { name: /Describe it to AI/ }).click()
  await page.getByLabel('Market idea').fill(AI_IDEA)
  await page.getByRole('button', { name: 'Generate with AI' }).click()
  const question = page.getByLabel('Market Question *')
  await expect(question).not.toHaveValue('', { timeout: 120_000 })
  const drafted = await question.inputValue()
  // With aiResolver on the field is 'Resolution source URL *' (the resolver must be able to read it).
  const source = await page.getByLabel(/^Resolution source/).inputValue()
  expect(source).toMatch(/^https:\/\//)
  // The resolver read the drafted source (SourceCheckPanel), so the market can be published.
  await expect(page.getByText(/^(A known data source|The resolver can read this page)/)).toBeVisible({ timeout: 60_000 })
  await shot(page, 'ai-draft')
  await page.getByRole('button', { name: /^Continue/ }).click()

  // The draft set both deadlines; only the liquidity is the creator's.
  await expect(page.getByLabel('Betting deadline date')).not.toHaveValue('')
  await page.getByLabel('Initial liquidity').fill('20')
  await page.getByRole('button', { name: /^Continue/ }).click()

  // The AI review: Create opens when every score is 7 or more.
  await expect(page.getByText('Private: the Veiled pool creates it, not your wallet')).toBeVisible()
  await page.getByRole('button', { name: 'Run AI review' }).click()
  // Create opens once the review passes, unless the private balance is short: then the review step offers the deposit
  // (public, one wallet signature) and Create opens after it.
  const create = page.getByRole('button', { name: 'Create Market' })
  const short = page.getByTestId('funding-notice')
  await expect.poll(async () => (await short.isVisible()) || (await create.isEnabled()), { timeout: 180_000 }).toBe(true)
  let deposits = 0
  if (await short.isVisible()) {
    await short.getByRole('button', { name: /privately first/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
    await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
    await expect(dialog.getByText('Deposit confirmed')).toBeVisible({ timeout: 300_000 })
    await dialog.getByRole('button', { name: 'Close', exact: true }).first().click()
    await expect(short).toBeHidden({ timeout: 120_000 })
    deposits = 1
  }
  expect(await txCount(page)).toBe(txBefore + deposits)
  await expect(create).toBeEnabled({ timeout: 180_000 })
  await shot(page, 'ai-review')
  const relaysBefore = relays.length
  await create.click()
  await expect(page.getByText(/Market #\d+ is live\./)).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBefore)
  const createSig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore + deposits)
  expect(await accountsOf(createSig)).not.toContain(me)

  await page.getByRole('button', { name: 'View market' }).click()
  await expect(page.getByRole('heading', { level: 1, name: drafted })).toBeVisible({ timeout: 120_000 })
  await page.getByRole('button', { name: exact('Yes') }).first().click()
  await page.getByPlaceholder('0.00').first().fill('1')
  await page.getByRole('button', { name: 'Buy Yes Shares' }).click()
  await expect(page.getByText('Shares Purchased!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBefore + 1)
  const buySig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore + deposits)
  expect(await accountsOf(buySig)).not.toContain(me)
  await shot(page, 'ai-created-buy')
  console.log(JSON.stringify({ market: new URL(page.url()).pathname, question: drafted, source, create: createSig, buy: buySig }))
})

/** LP_ADD of 11 mUSDC (the 10 mUSDC minimum counts after the relayer fee) from the market page's Liquidity tab: private, relayer-signed, the wallet not asked. */
async function lpAdd(page: Page, relays: string[], me: string): Promise<string> {
  const txBefore = await txCount(page)
  const before = relays.length
  await page.getByRole('button', { name: 'Liquidity', exact: true }).first().click()
  await expect(page.getByTestId('venue-pool-fees')).toBeVisible({ timeout: 60_000 })
  await page.getByLabel('Liquidity amount').fill('11')
  await page.getByRole('button', { name: /^Add .*Liquidity|^Add 10/ }).last().click()
  await expect(page.getByText('Liquidity Added')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(before)
  const sig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(sig)).not.toContain(me)
  await shot(page, 'lp-add')
  return sig
}

/** Opt-in (VENUE_DEVNET_LP_MARKET=<id>): LP_ADD alone, on a venue market that is open for trading. */
test('live devnet venue: private LP add on a venue market', async ({ page }) => {
  const market = process.env.VENUE_DEVNET_LP_MARKET ?? ''
  test.skip(!market, 'set VENUE_DEVNET_LP_MARKET to add liquidity to a devnet venue market')
  test.setTimeout(600_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const relays: string[] = []
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/v1/relay')) return
    if (r.status() >= 400) console.log(`relay ${r.status()}: ${(await r.text().catch(() => '')).slice(0, 500)}`)
    const j = (await r.json().catch(() => ({}))) as { signature?: string }
    if (j.signature) relays.push(j.signature)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toBeVisible({ timeout: 60_000 })
  await openMarket(page, market)
  await expect(page.getByRole('heading', { level: 1 }).filter({ hasNotText: 'Veiled Markets' }).first()).toBeVisible({ timeout: 60_000 })
  console.log(JSON.stringify({ market, lpAdd: await lpAdd(page, relays, kp.publicKey.toBase58()) }))
})
