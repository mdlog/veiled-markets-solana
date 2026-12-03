/**
 * Opt-in: parlays through the UI against the live devnet deployment (the venue's parlay pool, the relayer, the indexer
 * and the services API), mirroring venue-devnet.spec.ts and scripts/devnet/parlay-smoke.mts. Not part of
 * `npm run e2e`, and skipped unless both variables are set.
 *
 *   PARLAY_DEVNET_URL=http://127.0.0.1:8799 PARLAY_DEVNET_KEY=/path/to/devnet-web-tester.json \
 *     npx playwright test parlay-devnet --project=desktop --workers=1
 *
 * PARLAY_DEVNET_URL is a preview built with VITE_FEATURES=venueMarkets,parlays. The tester's key is read from
 * PARLAY_DEVNET_KEY at test time and stays in this Node process (see devnet-wallet.ts); it is never printed or written
 * anywhere. The tester needs PARLAY_DEVNET_STAKE private USDC plus the relayer fee (default stake 1): this spec does
 * not deposit (devnet.spec.ts does), and a short balance fails with the slip's words.
 *
 * The legs are the first two the app reads from /v1/venue/parlay/legs (outcome 1 of each), or PARLAY_DEVNET_LEGS as
 * "<market id>:<outcome label>,<market id>:<outcome label>". PARLAY_BUY (14) must not ask the wallet to sign, and its
 * relayed transaction must not name the wallet. With PARLAY_DEVNET_CLAIM=1 the spec also claims the first claimable
 * ticket in My Parlays (PARLAY_CLAIM 15), privately.
 */
import { readFileSync } from 'node:fs'
import { Keypair } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import type { ParlayLeg } from '@veiled/sdk/api/types'
import { nav } from './wallet'
import { accountsOf, collectRelays, connectDevnet, goInApp, installDevnetWallet, txCount } from './devnet-wallet'

const URL_ = process.env.PARLAY_DEVNET_URL
const KEY = process.env.PARLAY_DEVNET_KEY
const STAKE = process.env.PARLAY_DEVNET_STAKE ?? '1'
const LEGS = process.env.PARLAY_DEVNET_LEGS ?? ''
const CLAIM = !!process.env.PARLAY_DEVNET_CLAIM
const SHOTS = new URL('../../docs/port-screens/', import.meta.url)
/**
 * The trade panel's outcome button, all of its name: "<label> $0.46" or "<label> 31% $0.31". A bare `^<label>` also
 * matched the moving "Other Markets" list ("SOL > $73 on …", "SOL $69-$77 Yes 56.2%") on a market whose outcome is SOL.
 */
const outcomeButton = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\d+(\\.\\d+)?%)? \\$\\d+(\\.\\d+)?$`)

test.skip(!URL_ || !KEY, 'set PARLAY_DEVNET_URL and PARLAY_DEVNET_KEY to run parlays against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

const shot = (page: Page, name: string) => page.screenshot({ path: new URL(`parlay-devnet-${name}.png`, SHOTS).pathname })

/** The newest /v1/venue/parlay/legs answer this page read. */
function watchLegs(page: Page): { latest: ParlayLeg[] } {
  const seen = { latest: [] as ParlayLeg[] }
  page.on('response', async (r) => {
    if (r.request().method() !== 'GET' || !r.url().includes('/v1/venue/parlay/legs')) return
    const j = (await r.json().catch(() => null)) as { legs?: ParlayLeg[] } | null
    if (j?.legs?.length) seen.latest = j.legs
  })
  return seen
}

test('live devnet parlay: two approved legs, a private buy, and the ticket in My Parlays', async ({ page }) => {
  test.setTimeout(900_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays = collectRelays(page)
  const legs = watchLegs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  // The legs: from the environment, or the first two approved ones the app read.
  await nav(page, 'Markets')
  let picks = LEGS.split(',').filter(Boolean).map((s) => {
    const [id, ...label] = s.split(':')
    return { id: id!, label: label.join(':') }
  })
  if (picks.length < 2) {
    await expect.poll(() => legs.latest.length, { timeout: 60_000 }).toBeGreaterThan(1)
    picks = legs.latest.slice(0, 2).map((l) => ({ id: l.market_id, label: l.metadata?.outcomeLabels[0] ?? 'Outcome 1' }))
  }
  for (const p of picks) {
    await goInApp(page, `/market/${p.id}`)
    await expect(page.getByRole('heading', { level: 1 }).filter({ hasNotText: 'Veiled Markets' }).first()).toBeVisible({ timeout: 60_000 })
    await page.getByRole('button', { name: outcomeButton(p.label) }).first().click()
    await page.getByRole('button', { name: `Add "${p.label}" to Parlay` }).click()
    // The slip shows as its badge: the drawer would cover the next market's trade panel.
    await expect(page.locator('aside').filter({ hasText: 'Build your slip' })).toBeHidden()
  }

  // The slip quotes the legs live; the tester's private balance covers the stake (no deposit here).
  await page.getByRole('button', { name: /Parlay Slip/ }).click()
  const slip = page.locator('aside').filter({ hasText: 'Build your slip' })
  await slip.getByPlaceholder('0.00').fill(STAKE)
  const checkout = slip.getByRole('button', { name: /Continue to Checkout/ })
  await page.waitForTimeout(3000)
  const notice = slip.getByTestId('funding-notice')
  if (await notice.isVisible()) throw new Error(`fund the tester's private balance first: ${await notice.textContent()}`)
  await expect(checkout).toBeEnabled({ timeout: 60_000 })
  await shot(page, 'slip')

  // PARLAY_BUY: proven here, signed by the relayer.
  const txBefore = await txCount(page)
  await checkout.click()
  await page.getByRole('button', { name: 'Place 2-leg parlay' }).click()
  await expect(page.getByText('Parlay confirmed!')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(0)
  const buySig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(buySig)).not.toContain(me)
  await page.getByRole('button', { name: 'Done', exact: true }).click()

  // My Parlays: the ticket (its kind-5 note and /tickets/:address) and the house pool, read only.
  await goInApp(page, '/my-parlays')
  await expect(page.getByRole('heading', { name: 'My Parlays' })).toBeVisible()
  await expect(page.getByTestId('parlay-pool')).toBeVisible({ timeout: 60_000 })
  await shot(page, 'tickets')

  if (!CLAIM) return
  const claim = page.getByRole('button', { name: /^Claim (Winnings|Refund)$/ }).first()
  await claim.click({ timeout: 60_000 })
  await page.getByRole('button', { name: /^Claim [\d.,]+ USDC/ }).click({ timeout: 60_000 })
  await expect(page.getByText(/Winnings claimed|Stake refunded/)).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(1)
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(relays.at(-1) ?? '')).not.toContain(me)
  await shot(page, 'claim')
})
