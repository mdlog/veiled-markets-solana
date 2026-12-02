import { expect, test } from '@playwright/test'

/**
 * Against a running services API and real devnet data. Opt-in, because it needs the network:
 *   VITE_API_URL=http://localhost:8787 npx vite build --outDir dist-live   (any API port)
 *   npx vite preview --outDir dist-live --port 4174 &
 *   E2E_LIVE_URL=http://localhost:4174 npx playwright test live-api --project=desktop
 */
const LIVE = process.env.E2E_LIVE_URL
test.skip(!LIVE, 'set E2E_LIVE_URL to a build that points at a running services API')
test.use({ baseURL: LIVE })
test.describe.configure({ timeout: 120_000 })

test('the landing teaser reads real holders of a devnet market', async ({ page }) => {
  await page.goto('/')
  // The configured hero market while anyone holds it, else the deepest live market with holders.
  const teaser = page.getByRole('table', { name: /^Top holders of / })
  await expect(teaser).toBeVisible({ timeout: 45_000 })
  await expect(teaser.getByRole('row').nth(1)).toBeVisible()
})

test('markets come from the index, and a live one quotes every fee', async ({ page }) => {
  await page.goto('/markets?sort=liquidity')
  const list = page.getByRole('list', { name: 'Markets' })
  await expect(list.getByRole('listitem')).toHaveCount(24, { timeout: 30_000 })
  await expect(page.getByText(/Showing 24 of \d{2,}/)).toBeVisible()
  // F-05: devnet has no listed market yet, so the default view shows the ones the demo admin vetted (tagged Demo).
  await expect(page.getByRole('switch', { name: 'Open for private trading' })).toHaveAttribute('aria-checked', 'true')
  await expect(list.getByTestId('unlisted-tag')).toHaveCount(0)
  await expect(list.getByRole('listitem').first().getByText('Demo', { exact: true })).toBeVisible()
  await list.getByRole('listitem').first().getByRole('link').click()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  await page.getByLabel('Amount (USDC)').fill('5')
  const fees = page.getByTestId('fee-breakdown')
  await expect(fees.getByText('pm-AMM fee (2%)')).toBeVisible({ timeout: 20_000 })
  await expect(fees.getByText('0.0019 SOL')).toBeVisible()
  await expect(fees.getByText('Relayer fee (capped at 1.00 USDC)')).toBeVisible()
  await expect(page.getByTestId('buy-cap')).toContainText("10% of the market's liquidity")

  // Every other devnet market is public only until vetted.
  await page.goto('/markets?private=all&sort=liquidity')
  await expect(page.getByTestId('unlisted-tag').first()).toHaveText('Public market · not yet open for private trading', { timeout: 30_000 })
})

test('Radar opens on a market with real holders and the sample wallet dossier is real', async ({ page }) => {
  await page.goto('/radar')
  await expect(page.getByRole('table', { name: /^Holders of / })).toBeVisible({ timeout: 45_000 })
  await page.getByRole('tab', { name: 'By wallet' }).click()
  await page.getByRole('button', { name: 'A top devnet holder' }).click()
  await expect(page.getByText('7Da24CpktL9Cp4st1iQ3U4ZKHgsRYXXEJx5oGbgFWP1Z').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('table', { name: 'Positions held by this wallet' })).toBeVisible()
})

test('Trust states what is live on the cluster', async ({ page }) => {
  await page.goto('/trust')
  await expect(page.getByText(/Veiled program on devnet/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('link', { name: /Single-contributor setup/ }).first()).toBeVisible()
  // F-01: /v1/config's fee account is Treasury USDC.
  await expect(page.getByText(/fees to Treasury/)).toBeVisible()
  await expect(page.getByRole('rowheader', { name: 'Market creator (external markets)' })).toBeVisible()
})
