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
