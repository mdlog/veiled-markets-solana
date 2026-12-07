// Parlays on the demo data (?source=mock) with the venue and parlay flags on, through the NEAR parlay pages:
//   1. a private venue buy short of private USDC offers "Deposit X USDC privately first" and never deposits on its own;
//   2. two approved legs (/v1/venue/parlay/legs) go on the slip from their market pages; the slip quotes them live;
//   3. the slip offers a deposit first (the Deposit dialog prefilled, over the slip), then PARLAY_BUY (14) is proved in
//      the browser and relayed: the wallet signs nothing; My Parlays lists the ticket (a kind-5 note plus
//      /tickets/:address) and the house pool, read only;
//   4. the venue admin cancels both legs (Trust's demo controls), the ticket is cancelled, and PARLAY_CLAIM (15)
//      refunds the stake, privately.
//
// The default build has these flags off (smoke.spec.ts); this spec builds its own preview with them on (port 4177).
// Set PARLAY_E2E_URL to run it against a preview that is already up.
import type { Page } from '@playwright/test'
import { depositInDialog, goInApp, SHOTS, signCount, useFlagPreview } from './flag-preview'
import { connect, expect, installWallet, nav, test } from './wallet'

useFlagPreview({ flags: 'venueMarkets,resolution,committee,parlays', port: 4177, outDir: 'node_modules/.parlay-e2e-dist', externalEnv: 'PARLAY_E2E_URL' })

const CHAIN = 'Which chain settles the most stablecoin volume in December 2026?'
const MODEL = 'Will an open-weights model top the LMArena text leaderboard before February 2027?'

async function openMarket(page: Page, question: string) {
  await nav(page, 'Markets')
  // The question in the market list: not the hero carousel above it (a slide can be mid-animation), and not the
  // row's middle, where the parlay quick-add buttons sit.
  await page.getByTestId('venue-section').getByRole('heading', { level: 3, name: question }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: question })).toBeVisible()
}

test('buy a two-leg parlay privately after a deposit it offered, then refund it when both legs are cancelled', async ({ page }) => {
  test.setTimeout(600_000)
  await installWallet(page)
  await page.goto('/?source=mock')
  await connect(page)

  await nav(page, 'Portfolio')
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  const signsAtStart = await signCount(page)

  // A venue buy with nothing private: the ticket offers a deposit first (the smallest standard amount that covers the
  // 5 USDC) and buys nothing on its own.
  await openMarket(page, CHAIN)
  await page.getByRole('button', { name: /^Solana/ }).first().click()
  await page.getByPlaceholder('0.00').first().fill('5')
  const buyNotice = page.getByTestId('funding-notice')
  await expect(buyNotice).toHaveAttribute('data-status', 'deposit-first')
  await expect(buyNotice.getByRole('button', { name: 'Deposit 10.00 USDC privately first' })).toBeVisible()
  expect(await signCount(page)).toBe(signsAtStart)

  // Two approved legs, from their market pages. Adding a leg shows the slip's badge, not the drawer: the drawer
  // covers the right of the page, where the trade panel is (devnet finding: it took the next market's outcome clicks).
  const slip = page.locator('aside').filter({ hasText: 'Build your slip' })
  const badge = page.getByRole('button', { name: /Multi Slip/ })
  await page.getByRole('button', { name: 'Add "Solana" to Multi' }).click()
  await expect(badge).toContainText('1 leg')
  await expect(slip).toBeHidden()
  await expect(page.getByRole('button', { name: 'Remove "Solana" from Multi' })).toBeVisible()
  // The drawer opens from its badge, and a page change closes it again.
  await badge.click()
  await expect(slip).toBeVisible()
  await goInApp(page, '/dashboard')
  await expect(slip).toBeHidden()
  await openMarket(page, MODEL)
  await page.getByRole('button', { name: /^Yes/ }).first().click()
  await page.getByRole('button', { name: 'Add "Yes" to Multi' }).click()
  await expect(slip).toBeHidden()

  // The slip: a live quote, and a deposit offered first (a standard amount that covers the stake plus the relayer fee).
  await badge.click()
  await expect(slip).toBeVisible()
  await expect(slip).toContainText('2 legs')
  await slip.getByPlaceholder('0.00').fill('1')
  const notice = slip.getByTestId('funding-notice')
  await expect(notice).toHaveAttribute('data-status', 'deposit-first', { timeout: 30_000 })
  await expect(notice).toContainText('Your wallet holds 1,000.00 mUSDC (public)')
  await expect(slip.getByRole('button', { name: /Continue to Checkout/ })).toBeDisabled()
  await page.screenshot({ path: `${SHOTS}parlay-slip.png` })
  const offer = notice.getByRole('button', { name: /^Deposit [\d.]+ USDC privately first$/ })
  const amount = (await offer.textContent())!.match(/Deposit ([\d.]+) USDC/)![1]!
  await offer.click()
  await expect(page.getByRole('dialog', { name: 'Deposit USDC' }).getByLabel('Amount')).toHaveValue(String(Number(amount)))
  await depositInDialog(page, { prompted: true })
  // The demo deposit is simulated (nothing to sign); on devnet it is the one transaction the wallet signs.
  const signsAfterDeposit = await signCount(page)
  await expect(notice).toBeHidden({ timeout: 30_000 })

  // PARLAY_BUY: proved here, relayed; the wallet signs nothing.
  await slip.getByRole('button', { name: /Continue to Checkout/ }).click()
  await page.getByRole('button', { name: 'Place 2-leg multi' }).click()
  await expect(page.getByText('Multi confirmed!')).toBeVisible({ timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.getByRole('button', { name: 'Done', exact: true }).click()

  // My Multis: the ticket (its note and /tickets/:address) and the house pool, read only.
  await goInApp(page, '/my-multis')
  await expect(page.getByRole('heading', { name: 'My Multis' })).toBeVisible()
  await expect(page.getByText(/2[- ]leg/i).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('parlay-pool')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}parlay-ticket.png`, fullPage: true })

  // The venue admin cancels both leg markets; a ticket with every leg cancelled refunds its stake.
  await nav(page, 'Trust')
  for (const q of [CHAIN, MODEL]) {
    await page.getByTestId('venue-admin-cancel').filter({ hasText: q }).getByRole('button', { name: 'Cancel (venue admin)' }).click()
    await expect(page.getByTestId('venue-admin-cancel').filter({ hasText: q })).toHaveCount(0)
  }

  // PARLAY_CLAIM refunds the stake, privately.
  // Multis are not in the nav: Portfolio links My Multis.
  await nav(page, 'Portfolio')
  await page.getByRole('link', { name: 'My Multis' }).first().click()
  // A cancelled ticket is no longer Active: the Claimable tile counts it, and All lists it.
  await expect(page.getByText('1 ticket', { exact: true })).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: /^All/ }).click()
  await page.getByRole('button', { name: 'Claim Refund' }).first().click({ timeout: 60_000 })
  await page.getByRole('button', { name: /^Claim [\d.,]+ USDC/ }).click({ timeout: 30_000 })
  await expect(page.getByText('Stake refunded')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByText('The payout is a private USDC note in your balance: the wallet signed nothing.')).toBeVisible()
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.screenshot({ path: `${SHOTS}parlay-claim.png` })
})
