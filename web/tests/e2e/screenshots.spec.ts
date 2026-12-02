import { devices, type Page } from '@playwright/test'
import { connect, expect, installWallet, test } from './wallet'

/**
 * Screenshots for the README and the submission (docs/screenshots/), in system Chrome (`channel: 'chrome'`).
 * Opt-in: `npm run screenshots`. With E2E_LIVE_URL set (a build pointing at a running services API) the pages show
 * real devnet markets and holders; without it they show the demo data.
 */
const SHOTS = process.env.SCREENSHOTS === '1'
const LIVE = process.env.E2E_LIVE_URL
test.skip(!SHOTS, 'set SCREENSHOTS=1 (npm run screenshots)')
if (LIVE) test.use({ baseURL: LIVE })
test.describe.configure({ mode: 'serial', timeout: 240_000 })

const dir = 'docs/screenshots'
const q = LIVE ? '' : '?source=mock'
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click()
const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: `${dir}/${name}.png`, fullPage })
const settle = (page: Page) => page.waitForLoadState('networkidle').catch(() => undefined)

test('public pages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${q}`)
  await expect(page.getByRole('table', { name: /Top holders of/ })).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '01-landing')

  await nav(page, 'Markets')
  await page.getByRole('radio', { name: /Live/ }).click()
  await expect(page.getByRole('list', { name: 'Markets' })).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '02-markets')

  await nav(page, 'Radar')
  await expect(page.getByRole('table', { name: /Holders of/ })).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '03-radar-market')

  await page.getByRole('tab', { name: 'By wallet' }).click()
  await page.getByRole('button', { name: LIVE ? 'A top devnet holder' : 'A known trader' }).click()
  await expect(page.getByRole('table', { name: 'Positions held by this wallet' })).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '04-radar-wallet')

  await nav(page, 'Trust')
  await expect(page.getByRole('heading', { name: 'Trust & Safety' })).toBeVisible()
  // F-04: the demo admin proposes a lower fee cap; it waits out the public delay, visible to anyone.
  await page.getByRole('button', { name: 'Schedule a fee cap change (admin)' }).click()
  await expect(page.getByTestId('scheduled-change')).toContainText('Scheduled change:')
  await settle(page)
  await shot(page, '10-trust', true)
  await page.getByTestId('scheduled-change').scrollIntoViewIfNeeded()
  await settle(page)
  await shot(page, '17-trust-timelock')
  await page.getByRole('button', { name: 'Drop the scheduled change (admin)' }).click()

  // F-05: a public market that is not yet open for private trading, and why.
  await page.goto(`/markets${q ? `${q}&` : '?'}private=all&sort=liquidity`)
  const unlisted = page.getByRole('list', { name: 'Markets' }).getByRole('listitem').filter({ has: page.getByTestId('unlisted-tag') }).first()
  await unlisted.getByRole('link').click()
  await expect(page.getByTestId('unlisted-notice')).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '14-market-unlisted')
})

test('private flow: unlock, deposit, buy with a fee breakdown and a browser proof, Radar shows only the pool', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await installWallet(page)
  await page.goto(`/portfolio${q}`)
  await connect(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  await page.getByRole('button', { name: 'Deposit' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await dialog.getByLabel('Amount').fill('100')
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'What the chain shows' })).toBeVisible()
  await shot(page, '05-deposit-receipt')
  await dialog.getByRole('button', { name: 'Close' }).click()

  // The deepest market Veiled can trade.
  await nav(page, 'Markets')
  const list = page.getByRole('list', { name: 'Markets' })
  await expect(list).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Sort').selectOption('liquidity').catch(() => undefined)
  await list.getByRole('listitem').filter({ hasNotText: 'Public only' }).first().getByRole('link').click()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  const marketUrl = page.url()
  await page.getByLabel('Amount (USDC)').fill('25')
  await expect(page.getByTestId('fee-breakdown')).toBeVisible({ timeout: 20_000 })
  await settle(page)
  await shot(page, '06-market-quote-fees')

  await page.getByRole('button', { name: 'Buy YES privately' }).click()
  const progress = page.getByRole('progressbar', { name: 'Private action progress' })
  await expect(progress).toBeVisible()
  await expect(page.getByText(/Prove in this browser/)).toBeVisible()
  await page.waitForFunction(
    () => Number(document.querySelector('[aria-label="Private action progress"]')?.getAttribute('aria-valuenow')) >= 45,
    undefined,
    { timeout: 60_000 },
  )
  await page.getByRole('region', { name: 'Trade privately' }).scrollIntoViewIfNeeded()
  await shot(page, '07-proof-progress')
  await expect(page.getByText('What only you see')).toBeVisible({ timeout: 90_000 })
  await page.getByRole('region', { name: 'What the chain shows' }).scrollIntoViewIfNeeded()
  await shot(page, '08-trade-receipt')

  const address = marketUrl.split('/markets/')[1]?.split('?')[0] ?? ''
  await nav(page, 'Radar')
  await page.getByRole('tab', { name: 'By market' }).click()
  await page.getByLabel('Market', { exact: true }).selectOption(address)
  await expect(page.getByRole('img', { name: 'Veiled pool' }).first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Find the wallet' }).click()
  await expect(page.getByText('The signer was the relayer.')).toBeVisible()
  await shot(page, '09-radar-veil-find-the-wallet', true)

  await nav(page, 'Portfolio')
  await expect(page.getByTestId('private-balance')).toHaveText('75.00 USDC')
  await settle(page)
  await shot(page, '11-portfolio', true)
})

test('notes in two trees: a split trade, and a stale proof refreshed quietly', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await installWallet(page)
  await page.goto(`/portfolio${q}`)
  await connect(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  const deposit = async (amount: string) => {
    await page.getByRole('button', { name: 'Deposit' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
    await dialog.getByLabel('Amount').fill(amount)
    await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
    await expect(dialog.getByRole('region', { name: 'What the chain shows' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
  }
  await deposit('12')
  await nav(page, 'Trust')
  await page.getByRole('button', { name: /Roll over the note tree/ }).click()
  await page.getByRole('button', { name: 'Make the next proof go stale' }).click()
  await nav(page, 'Portfolio')
  await deposit('12')
  await expect(page.getByTestId('multi-tree')).toBeVisible()

  await nav(page, 'Markets')
  const list = page.getByRole('list', { name: 'Markets' })
  await expect(list).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Sort').selectOption('liquidity').catch(() => undefined)
  await list.getByRole('listitem').first().getByRole('link').click()
  await page.getByLabel('Amount (USDC)').fill('20')
  await expect(page.getByTestId('split-notice')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('fee-breakdown')).toBeVisible()
  await settle(page)
  await page.getByTestId('split-notice').scrollIntoViewIfNeeded()
  await shot(page, '15-split-trade')
  await page.getByRole('button', { name: 'Buy YES privately' }).click()
  await expect(page.getByTestId('refreshing-proof')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('progressbar', { name: 'Private action progress' }).scrollIntoViewIfNeeded()
  await shot(page, '16-refreshing-proof')
  await expect(page.getByText('What only you see')).toBeVisible({ timeout: 120_000 })
})

test('mobile', async ({ browser }) => {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], ...(LIVE ? { baseURL: LIVE } : { baseURL: 'http://localhost:4173' }) })
  const page = await ctx.newPage()
  await page.goto(`/${q}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await settle(page)
  await shot(page, '12-mobile-landing')
  await page.goto(`/radar${q}`)
  await expect(page.getByRole('table', { name: /Holders of/ })).toBeVisible({ timeout: 30_000 })
  await settle(page)
  await shot(page, '13-mobile-radar')
  await ctx.close()
})
