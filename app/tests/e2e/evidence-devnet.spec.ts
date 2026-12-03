/**
 * Opt-in: evidence pots and the AI resolver's vote through the UI against the live devnet deployment (veiled_venue's
 * pots, the relayer, the indexer, the services API and the judge loop), mirroring venue-devnet.spec.ts. Not part of
 * `npm run e2e`, and skipped unless the variables below are set.
 *
 *   EVIDENCE_DEVNET_URL=http://127.0.0.1:8799 EVIDENCE_DEVNET_KEY=/path/to/devnet-web-tester.json \
 *   EVIDENCE_DEVNET_MARKET=<venue market id with an open pot> \
 *     npx playwright test evidence-devnet --config playwright.devnet.config.ts --project=desktop --workers=1
 *
 * EVIDENCE_DEVNET_URL is a preview built with VITE_FEATURES=venueMarkets,resolution,evidence and VITE_AI_VOTER set.
 * The tester's key is read from EVIDENCE_DEVNET_KEY at test time and stays in this Node process (devnet-wallet.ts); it
 * is never printed or written anywhere. The tester needs the pot's stake plus the relayer fee in private USDC: this
 * spec does not deposit (devnet.spec.ts does), and a short balance fails with the form's words.
 *
 * EVIDENCE_COMMIT (16) must not ask the wallet to sign, its relayed transaction must not name the wallet, and the text
 * must reach the API (POST /v1/evidence/:marketId/content) only after the relayer returned the commit's signature.
 * Optional, each on its own:
 *   EVIDENCE_DEVNET_JUDGE=1       wait (up to EVIDENCE_DEVNET_JUDGE_MINUTES, default 10) for the judge's verdict;
 *   EVIDENCE_DEVNET_VOTE_MARKET   a venue market the AI resolver has voted on: its vote card and receipt link;
 *   EVIDENCE_DEVNET_CLAIM=1       claim, from Portfolio, the first evidence stake whose market has resolved
 *   EVIDENCE_DEVNET_SEND=0        skip the send (claim or check the vote card only)
 *                                 (EVIDENCE_CLAIM 17: no wallet signature, the wallet not named).
 */
import { readFileSync } from 'node:fs'
import { Keypair } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import { nav } from './wallet'
import { accountsOf, collectRelays, connectDevnet, goInApp, installDevnetWallet, txCount } from './devnet-wallet'

const URL_ = process.env.EVIDENCE_DEVNET_URL
const KEY = process.env.EVIDENCE_DEVNET_KEY
const MARKET = process.env.EVIDENCE_DEVNET_MARKET ?? ''
const JUDGE = process.env.EVIDENCE_DEVNET_JUDGE === '1'
const JUDGE_MINUTES = Number(process.env.EVIDENCE_DEVNET_JUDGE_MINUTES ?? 10)
const VOTE_MARKET = process.env.EVIDENCE_DEVNET_VOTE_MARKET ?? ''
const CLAIM = process.env.EVIDENCE_DEVNET_CLAIM === '1'
/** EVIDENCE_DEVNET_SEND=0 skips the send (e.g. to claim, or to check the vote card, on a market already resolved). */
const SEND = process.env.EVIDENCE_DEVNET_SEND !== '0'
const NOTE =
  process.env.EVIDENCE_DEVNET_NOTE ??
  'The Pyth SOL/USD feed on devnet published a price at the time of this test; the linked page shows the live value.'
const LINK = process.env.EVIDENCE_DEVNET_LINK ?? 'https://www.pyth.network/price-feeds/crypto-sol-usd'
const SHOTS = new URL('../../docs/port-screens/', import.meta.url)

test.skip(!URL_ || !KEY || !MARKET, 'set EVIDENCE_DEVNET_URL, EVIDENCE_DEVNET_KEY and EVIDENCE_DEVNET_MARKET to run evidence against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

const shot = (page: Page, name: string) => page.screenshot({ path: new URL(`evidence-devnet-${name}.png`, SHOTS).pathname, fullPage: true })

/** When this page's relays answered and when it posted evidence text, in order. */
function watchOrder(page: Page): { relayedAt: number[]; postedAt: number[] } {
  const seen = { relayedAt: [] as number[], postedAt: [] as number[] }
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST') return
    if (r.url().includes('/v1/relay') && r.ok()) seen.relayedAt.push(Date.now())
  })
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/v1\/evidence\/[^/]+\/content$/.test(r.url())) seen.postedAt.push(Date.now())
  })
  return seen
}

test('live devnet evidence: a private send to a pot, its verdict, the AI vote card and a private claim', async ({ page }) => {
  test.setTimeout(1_800_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays = collectRelays(page)
  const order = watchOrder(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  if (SEND) {
  // The pot's panel: the AI forecast next to the market price, the evidence so far, and the form while it is open.
  await goInApp(page, `/market/${MARKET}`)
  const panel = page.getByTestId('evidence-panel')
  await expect(panel.getByRole('heading', { name: 'AI forecast and evidence' })).toBeVisible({ timeout: 90_000 })
  const before = await panel.getByTestId('evidence-item').count()
  await shot(page, 'panel')

  // EVIDENCE_COMMIT: proven here, signed by the relayer; then the text goes to the API.
  const txBefore = await txCount(page)
  await panel.getByRole('button', { name: 'Send evidence' }).click()
  const form = panel.getByRole('form', { name: 'Send evidence' })
  await form.getByLabel('What did you find?').fill(NOTE)
  await form.getByLabel('Source link 1 (optional)').fill(LINK)
  await expect(form.getByTestId('evidence-cost')).toContainText(/Relayer fee[\d.]+ USDC/, { timeout: 60_000 })
  await page.waitForTimeout(2000)
  const notice = form.getByTestId('funding-notice')
  if (await notice.isVisible()) throw new Error(`fund the tester's private balance first: ${await notice.textContent()}`)
  await form.getByRole('button', { name: 'Send evidence' }).click()
  const sent = panel.getByTestId('evidence-sent')
  await expect(sent).toBeVisible({ timeout: 300_000 })
  await expect(sent).not.toContainText('has not reached the judge yet')
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(0)
  const commitSig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(commitSig)).not.toContain(me)
  // The settled rule: commit on chain first, post the text only after it confirmed.
  expect(order.postedAt.length).toBeGreaterThan(0)
  expect(order.postedAt[0]!).toBeGreaterThanOrEqual(order.relayedAt.at(-1)!)
  const mine = panel.getByTestId('evidence-item').filter({ hasText: 'Yours' }).first()
  await expect(panel.getByTestId('evidence-item')).toHaveCount(before + 1, { timeout: 120_000 })
  await expect(mine.getByTestId('evidence-content')).toContainText(NOTE.slice(0, 40))
  await shot(page, 'sent')
  console.log(JSON.stringify({ market: MARKET, commit: commitSig, index: await mine.getAttribute('data-index') }))

  if (JUDGE) {
    // The judge loop reads items in order; a verdict other than pending (0) comes with the forecast before and after.
    await expect(mine).not.toHaveAttribute('data-verdict', '0', { timeout: JUDGE_MINUTES * 60_000 })
    await expect(mine.getByTestId('evidence-receipt')).toHaveAttribute('href', /\/v1\/evidence\/receipts\/[0-9a-f]{64}$/)
    await shot(page, 'judged')
  }

  // Portfolio: the stake is a private position with what it would pay for each outcome.
  await nav(page, 'Portfolio')
  await expect(page.getByTestId('evidence-position').first()).toBeVisible({ timeout: 120_000 })
  }

  if (VOTE_MARKET) {
    await goInApp(page, `/market/${VOTE_MARKET}`)
    await page.getByRole('button', { name: 'Resolve', exact: true }).first().click()
    const vote = page.getByTestId('ai-vote')
    await expect(vote).toBeVisible({ timeout: 90_000 })
    const href = await vote.getByTestId('ai-vote-receipt').getAttribute('href')
    expect(href).toMatch(/\/v1\/ai\/receipts\/[0-9a-f]{64}$/)
    // The receipt is public: the API serves it.
    const r = await page.request.get(new URL(href!, URL_).toString())
    expect(r.ok()).toBe(true)
    await vote.scrollIntoViewIfNeeded()
    await shot(page, 'ai-vote')
  }

  if (!CLAIM) return
  // EVIDENCE_CLAIM from Portfolio's row: proved here, relayed; no wallet signature, the wallet not named.
  await nav(page, 'Portfolio')
  const row = page.locator('[data-testid="evidence-position"][data-state="claim"], [data-testid="evidence-position"][data-state="refund"]').first()
  await expect(row).toBeVisible({ timeout: 180_000 })
  const relaysBefore = relays.length
  // Pin the row by its item: once claimed it reads "claimed" or leaves Portfolio (the spent note leaves the snapshot).
  const pinned = page.locator(`[data-testid="evidence-position"][data-item="${await row.getAttribute('data-item')}"]`)
  await row.getByRole('button', { name: /^Claim [\d.,]+ USDC$/ }).click()
  await expect
    .poll(async () => (await pinned.count()) === 0 || (await pinned.first().getAttribute('data-state')) === 'claimed', { timeout: 300_000 })
    .toBe(true)
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBefore)
  const claimSig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(claimSig)).not.toContain(me)
  await shot(page, 'claimed')
  console.log(JSON.stringify({ claim: claimSig }))
})
