import { expect, test } from '@playwright/test'

// The build defaults to the services API; these checks run on the deterministic demo data.
const mock = (path: string) => `${path}${path.includes('?') ? '&' : '?'}source=mock`

const PAGES: [string, RegExp][] = [
  ['/', /Trade the market/],
  ['/markets', /^Markets$/],
  ['/radar', /^Radar$/],
  ['/portfolio', /^Portfolio$/],
  ['/trust', /Trust & Safety/],
  ['/verify', /Verify a disclosure/],
  ['/docs', /How Veiled works/],
  ['/nope', /not on the record/],
]

for (const [path, h1] of PAGES) {
  test(`renders ${path}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(mock(path))
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    // The setup level is stated on every page until the ceremony is done.
    await expect(page.getByRole('link', { name: /Single-contributor setup/ }).first()).toBeVisible()
    await expect(page.getByText(/Private actions run real proofs/)).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(errors).toEqual([])
  })
}

test('market detail renders chart, depth, activity and the trade panel', async ({ page }) => {
  await page.goto(mock('/markets'))
  await page.getByRole('list', { name: 'Markets' }).getByRole('link').first().click()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Price' })).toBeVisible()
  await expect(page.getByText(/YES (rose|fell) from/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Public activity' })).toBeVisible()
})

test('a paused pool says so everywhere', async ({ page }) => {
  await page.goto(mock('/markets?paused=1'))
  await expect(page.getByText('Deposits are paused.')).toBeVisible()
})

// ARCHITECTURE §12 security review fixes, as a visitor sees them (no wallet needed).
test('markets open for private trading are the default view; vetted-only buys are explained', async ({ page }) => {
  await page.goto(mock('/markets'))
  const open = page.getByRole('switch', { name: 'Open for private trading' })
  await expect(open).toHaveAttribute('aria-checked', 'true')
  const cards = page.getByRole('list', { name: 'Markets' })
  await expect(cards.getByRole('listitem').first()).toBeVisible()
  await expect(cards.getByTestId('unlisted-tag')).toHaveCount(0)
  await expect(page.getByText(/public markets? not yet open for private trading/)).toBeVisible()

  await open.click()
  await expect(open).toHaveAttribute('aria-checked', 'false')
  const unlisted = cards.getByRole('listitem').filter({ has: page.getByTestId('unlisted-tag') }).first()
  await expect(unlisted.getByText('Public market · not yet open for private trading')).toBeVisible()

  // Market detail: the tag, why, and selling what you hold stays possible (buy is off).
  await unlisted.getByRole('link').click()
  await expect(page.getByTestId('unlisted-tag')).toHaveText('Public market · not yet open for private trading')
  await expect(page.getByTestId('unlisted-notice')).toContainText('vetting its resolver, liquidity and time to expiry')
  await expect(page.getByTestId('unlisted-notice')).toContainText('Selling or redeeming shares you already hold always works')
  await expect(page.getByRole('radio', { name: 'Buy' })).toBeDisabled()
  await expect(page.getByRole('radio', { name: 'Sell' })).toHaveAttribute('aria-checked', 'true')
})

test('a private buy shows its size cap and stops a larger order', async ({ page }) => {
  await page.goto(mock('/markets'))
  await page.getByRole('list', { name: 'Markets' }).getByRole('link').first().click()
  await expect(page.getByTestId('buy-cap')).toContainText(/Largest private buy here: .* \(10% of the market's liquidity\)\./)
  await page.getByLabel('Amount (USDC)').fill('9999999')
  await expect(page.getByTestId('buy-cap')).toContainText('Too large for a private buy here.')
  await page.getByLabel('Amount (USDC)').fill('25')
  await expect(page.getByTestId('fee-breakdown').getByText('Relayer fee (capped at 1.00 USDC)')).toBeVisible()
})

test('Trust & Safety states PRD §6 with the review fixes and residual risks', async ({ page }) => {
  await page.goto(mock('/trust'))
  const table = page.getByRole('table', { name: 'Who sees what, who can do what, who cannot' })
  await expect(table.getByRole('row')).toHaveCount(7)
  await expect(table.getByRole('rowheader', { name: 'Market creator (external markets)' })).toBeVisible()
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
