// Every page of the app renders on the demo data (?source=mock), and the pm-AMM review fixes show where a visitor
// meets them. Runs on desktop and on a phone (playwright.config.ts).
//
// Ported from web/tests/e2e/smoke.spec.ts, on this app's pages: the landing page, the NEAR dashboard and Portfolio
// (behind the wallet), and the market, Radar, Trust and Verify pages ported from web.
import { expect, test, type Page } from '@playwright/test'
import { connect, installWallet, nav } from './wallet'

// The build defaults to the services API; these checks run on the deterministic demo data.
const mock = (path: string) => `${path}${path.includes('?') ? '&' : '?'}source=mock`

/** Page errors and console errors. A page with none rendered cleanly. */
function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return errors
}

// Pages anyone can open. The app's top bar carries its own h1 (the wordmark), so each page is found by its heading.
const PUBLIC_PAGES: [string, string | RegExp][] = [
  ['/', /Predict freely\.\s*Bet privately\./],
  ['/radar', 'Radar'],
  ['/trust', 'Trust & Safety'],
  ['/standards', 'Market standards'],
  ['/verify', 'Verify a disclosure'],
  ['/docs', 'Veiled Markets Documentation'],
  ['/how-it-works', 'How It Works'],
  ['/faq', 'Frequently Asked Questions'],
  ['/terms', 'Terms of Service'],
]

for (const [path, h1] of PUBLIC_PAGES) {
  test(`renders ${path}`, async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto(mock(path))
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(errors).toEqual([])
  })
}

test('an unknown path goes to the landing page', async ({ page }) => {
  await page.goto(mock('/nope'))
  await expect(page).toHaveURL(/\/(\?.*)?$/)
  await expect(page.getByRole('heading', { level: 1, name: /Predict freely/ })).toBeVisible()
})

test('venue features are off: their routes do not render and the nav does not list them', async ({ page }) => {
  for (const path of ['/turbo', '/governance', '/create', '/my-parlays']) {
    await page.goto(mock(path))
    await expect(page).not.toHaveURL(new RegExp(`${path}(\\?|$)`))
  }
  await page.goto(mock('/'))
  const nav = page.getByRole('navigation').first()
  await expect(nav.getByRole('link', { name: 'Turbo', exact: true })).toHaveCount(0)
})

test('the wallet opens the dashboard and Portfolio, with the pm-AMM markets', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await installWallet(page)
  await page.goto(mock('/'))
  await connect(page)
  // The NEAR market cards, with the pm-AMM venue badge and the listing state.
  await expect(page.getByText('pm-AMM · Spark').first()).toBeVisible()
  await expect(page.getByText('Open for private trading').first()).toBeVisible()
  await expect(page.getByTestId('unlisted-tag').first()).toHaveText('Public market · not yet open for private trading')
  await page.goto(mock('/my-bets'))
  await expect(page).toHaveURL(/\/(portfolio|\?|$)/)
  expect(errors).toEqual([])
})

test('an external market not yet vetted: tagged on its card and its page, buying off, selling still possible', async ({ page }) => {
  await installWallet(page)
  await page.goto(mock('/'))
  await connect(page)
  const card = page.locator('.market-card').filter({ hasText: /Florian Wirtz scores for Liverpool/ })
  await expect(card.getByTestId('unlisted-tag')).toHaveText('Public market · not yet open for private trading')
  await card.click()
  await expect(page.getByTestId('unlisted-tag')).toHaveText('Public market · not yet open for private trading')
  await expect(page.getByTestId('unlisted-notice').first()).toContainText('vetting its resolver, liquidity and time to expiry')
  await expect(page.getByTestId('unlisted-notice').first()).toContainText('Selling or redeeming shares you already hold always works')
  await expect(page.getByRole('radio', { name: 'Buy' })).toBeDisabled()
  await expect(page.getByRole('radio', { name: 'Sell' })).toHaveAttribute('aria-checked', 'true')
})

test('a paused pool says so before a deposit', async ({ page }) => {
  await installWallet(page)
  await page.goto('/?source=mock&paused=1')
  await connect(page)
  await nav(page, 'Portfolio')
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await page.getByRole('button', { name: 'Deposit', exact: true }).first().click()
  await expect(page.getByRole('dialog', { name: 'Deposit USDC' }).getByText('Deposits are paused.')).toBeVisible()
})

/** Opens the first live market tile of the landing page: market pages need no wallet. */
async function openLandingMarket(page: Page, name?: RegExp) {
  await page.goto(mock('/'))
  const tiles = page.locator('#markets').getByRole('link')
  await (name ? tiles.filter({ hasText: name }).first() : tiles.first()).click()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
}

test('market detail renders chart, depth, activity and the trade panel', async ({ page }) => {
  const errors = watchErrors(page)
  await openLandingMarket(page)
  await expect(page.getByText('pm-AMM · Spark').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Price' })).toBeVisible()
  await expect(page.getByText(/YES (rose|fell) from/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Depth' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Public activity' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
})

test('a decimal market id is a venue market: the NEAR page shows its not-found state', async ({ page }) => {
  await page.goto(mock('/market/933'))
  await expect(page.getByText(/not found/i).first()).toBeVisible()
})

test('a private buy shows its size cap and stops a larger order', async ({ page }) => {
  await openLandingMarket(page)
  await expect(page.getByTestId('buy-cap')).toContainText(/Largest private buy here: .* \(10% of the market's liquidity\)\./)
  await page.getByLabel('Amount (USDC)').fill('9999999')
  await expect(page.getByTestId('buy-cap')).toContainText('Too large for a private buy here.')
  await page.getByLabel('Amount (USDC)').fill('25')
  await expect(page.getByTestId('fee-breakdown').getByText('Relayer fee (capped at 1.00 USDC)')).toBeVisible()
})

test('Trust & Safety states PRD §6 with the review fixes and residual risks', async ({ page }) => {
  await page.goto(mock('/trust'))
  const table = page.getByRole('table', { name: 'Who sees what, who can do what, who cannot' })
  // Header, the six NEAR actors, and the venue's two (stage 3): its resolution committee and the turbo keeper.
  await expect(table.getByRole('row')).toHaveCount(9)
  await expect(table.getByRole('rowheader', { name: 'Market creator (external markets)' })).toBeVisible()
  await expect(table.getByRole('rowheader', { name: /^Venue resolution committee \(3 operator-held keys on devnet, quorum 2/ })).toBeVisible()
  await expect(table.getByRole('rowheader', { name: 'Turbo keeper (anyone may settle)' })).toBeVisible()
  await expect(table.getByText('change fees or the screening key only after a public timelock (72 h on mainnet)', { exact: false })).toBeVisible()
  await expect(table.getByText('take more than the capped fee; send fees anywhere but Treasury', { exact: false })).toBeVisible()
  await expect(table.getByText("Refuse an attestation for a specific wallet (this can block that wallet's exit: the compliance trade-off)")).toBeVisible()
  const limits = page.getByRole('region', { name: 'Known limits and residual risks' })
  await expect(limits.getByText('Pooled settlement is all-or-nothing per market')).toBeVisible()
  await expect(limits.getByText('An unresolved market locks its shares')).toBeVisible()
  await expect(page.getByTestId('review-fixes').getByRole('listitem')).toHaveCount(6)

  // F-04: a timelocked change is public before it can apply.
  const scheduled = page.getByTestId('scheduled-change')
  await expect(scheduled).toContainText('No change scheduled.')
  await expect(scheduled).toContainText('10 min before it can apply')
  await page.getByRole('button', { name: 'Schedule a fee cap change (admin)' }).click()
  await expect(scheduled).toContainText('Scheduled change: relayer fee cap 1.00 USDC → 0.50 USDC, takes effect at')
  await expect(scheduled).toContainText('at the earliest (in 10 minutes)')
  await page.getByRole('button', { name: 'Drop the scheduled change (admin)' }).click()
  await expect(scheduled).toContainText('No change scheduled.')
})
