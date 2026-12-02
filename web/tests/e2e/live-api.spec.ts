import { expect, test } from '@playwright/test'

/**
 * Against a running services API and real devnet data. Opt-in, because it needs the network:
 *   VITE_API_URL=http://localhost:8787 npx vite build --outDir dist-live
 *   npx vite preview --outDir dist-live --port 4174 &
 *   E2E_LIVE_URL=http://localhost:4174 npx playwright test live-api --project=desktop
 */
const LIVE = process.env.E2E_LIVE_URL
test.skip(!LIVE, 'set E2E_LIVE_URL to a build that points at a running services API')
test.use({ baseURL: LIVE })
test.describe.configure({ timeout: 120_000 })

test('the landing teaser reads real holders of the devnet hero market', async ({ page }) => {
  await page.goto('/')
  const teaser = page.getByRole('table', { name: /Top holders of HRG NBA NYK@CHI/ })
  await expect(teaser).toBeVisible({ timeout: 30_000 })
  await expect(teaser.getByText(/^7Da24C/).first()).toBeVisible()
})

test('markets come from the index, and a live one quotes every fee', async ({ page }) => {
  await page.goto('/markets?sort=liquidity')
  const list = page.getByRole('list', { name: 'Markets' })
  await expect(list.getByRole('listitem')).toHaveCount(24, { timeout: 30_000 })
  await expect(page.getByText(/Showing 24 of \d{2,}/)).toBeVisible()
  // The deepest market Veiled can trade (some settle in another token: "Public only").
  await list.getByRole('listitem').filter({ hasNotText: 'Public only' }).first().getByRole('link').click()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  await page.getByLabel('Amount (USDC)').fill('5')
  const fees = page.getByTestId('fee-breakdown')
  await expect(fees.getByText('pm-AMM fee (2%)')).toBeVisible({ timeout: 20_000 })
  await expect(fees.getByText('0.0019 SOL')).toBeVisible()
})

test('Radar opens on the hero market and the sample wallet dossier is real', async ({ page }) => {
  await page.goto('/radar')
  await expect(page.getByRole('table', { name: /Holders of HRG NBA NYK@CHI/ })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('tab', { name: 'By wallet' }).click()
  await page.getByRole('button', { name: 'A top devnet holder' }).click()
  await expect(page.getByText('7Da24CpktL9Cp4st1iQ3U4ZKHgsRYXXEJx5oGbgFWP1Z').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('table', { name: 'Positions held by this wallet' })).toBeVisible()
})

test('Trust states what is live on the cluster', async ({ page }) => {
  await page.goto('/trust')
  await expect(page.getByText(/Veiled program on devnet/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('link', { name: /Single-contributor setup/ }).first()).toBeVisible()
})
