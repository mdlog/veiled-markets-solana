// Turbo on the demo data (?source=mock) with the turbo flag on, through the NEAR turbo pages:
//   1. the board (/turbo) and a round (/turbo/SOL) read the demo /v1/venue/rounds and /turbo/feeds;
//   2. a short private balance never deposits on its own: with both balances short the ticket says how much of each
//      the user holds; with the wallet holding the difference it offers "Deposit X USDC privately first", which opens
//      the Deposit dialog prefilled (the one wallet-signed step);
//   3. TURBO_BET (12) is proved in the browser and relayed: the wallet signs nothing; the stake note (kind 4) shows in
//      Portfolio as an Up or Down bet;
//   4. the venue admin cancels the round (Trust's demo controls); the stake's row in Portfolio says "Refunded: claim
//      the stake back" and TURBO_CLAIM (13) refunds it there, privately;
//   5. VerifyTurbo shows a settled round's two Chainlink prices, read on chain, with the round and feed account links.
//
// Demo rounds last 90 s and take bets until 18 s before their close; the test waits for a fresh round before it bets.
// The default build has the turbo flag off (smoke.spec.ts); this spec builds its own preview with it on (port 4176).
// Set TURBO_E2E_URL to run it against a preview that is already up.
import type { Page } from '@playwright/test'
import { depositInDialog, goInApp, SHOTS, signCount, useFlagPreview } from './flag-preview'
import { connect, expect, installWallet, nav, test } from './wallet'

useFlagPreview({ flags: 'turbo,parlays', port: 4176, outDir: 'node_modules/.turbo-e2e-dist', externalEnv: 'TURBO_E2E_URL' })

/** The demo round length (lib/solana/mock/turbo.ts MOCK_TURBO_DURATION); rounds start on multiples of it. */
const ROUND = 90
/** The SOL/USD Chainlink feed account the devnet feed reads (lib/solana/turbo-oracle.ts CHAINLINK_DEVNET_FEEDS). */
const SOL_CHAINLINK = '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR'

/** Waits, away from the round page, until the current demo round is at most `maxElapsed` seconds old. */
async function freshRound(page: Page, maxElapsed: number) {
  const elapsed = (Date.now() / 1000) % ROUND
  if (elapsed > maxElapsed) await page.waitForTimeout(Math.ceil((ROUND - elapsed + 1) * 1000))
}

async function openRound(page: Page, maxElapsed: number) {
  await nav(page, 'Portfolio')
  await freshRound(page, maxElapsed)
  await goInApp(page, '/turbo/SOL')
  await expect(page.getByRole('button', { name: /Yes Up/ }).first()).toBeVisible({ timeout: 30_000 })
}

test('bet on a turbo round privately after a deposit it offered, refund it, and verify a settled round', async ({ page }) => {
  test.setTimeout(600_000)
  await installWallet(page)
  await page.goto('/?source=mock')
  await connect(page)

  await nav(page, 'Portfolio')
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  const signsAtStart = await signCount(page)

  // The board: one live round per feed (SOL, BTC, ETH and LINK on devnet, on Chainlink feeds).
  await goInApp(page, '/turbo')
  await expect(page.getByRole('heading', { name: 'Veiled Turbo' })).toBeVisible()
  await expect(page.getByText(/4 open/)).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: `${SHOTS}turbo-board.png` })

  // Both balances short: 2,000 USDC with nothing private and 1,000 mUSDC in the wallet. The ticket says so; no bet.
  await openRound(page, 40)
  await page.getByRole('button', { name: /Yes Up/ }).first().click()
  await page.getByLabel('Amount (USDC)').fill('2000')
  const notice = page.getByTestId('funding-notice')
  await expect(notice).toHaveAttribute('data-status', 'short')
  await expect(notice).toContainText('Not enough USDC for this bet: it needs 2,000.00 USDC. You hold 0.00 USDC private and 1,000.00 mUSDC in your wallet (public).')
  await expect(notice.getByRole('button')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Bet UP privately' })).toBeDisabled()

  // The wallet holds the difference: the ticket offers a separate deposit first (the smallest standard amount that
  // covers it: a deposit of exactly the shortfall would point at the wallet), and the bet waits for it.
  await page.getByLabel('Amount (USDC)').fill('2')
  await expect(notice).toHaveAttribute('data-status', 'deposit-first')
  await expect(notice).toContainText('Your wallet holds 1,000.00 mUSDC (public): deposit 10.00 USDC first')
  await expect(page.getByRole('button', { name: 'Bet UP privately' })).toBeDisabled()
  expect(await signCount(page)).toBe(signsAtStart)
  await notice.getByRole('button', { name: 'Deposit 10.00 USDC privately first' }).click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await expect(dialog.getByLabel('Amount')).toHaveValue('10')
  // The standard amount is marked, and the dialog says what the deposit hides among.
  await expect(dialog.getByRole('group', { name: 'Standard deposits' }).getByRole('button', { name: '10', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByTestId('deposit-crowd')).toContainText('Deposits are public.')
  await expect(dialog).toContainText('Your private balance is 2.00 USDC short for this bet.')
  await expect(dialog.getByTestId('wallet-usdc')).toContainText('1,000.00 mUSDC')
  await page.screenshot({ path: `${SHOTS}turbo-deposit-first.png` })
  await depositInDialog(page, { prompted: true })
  // The demo deposit is simulated (nothing to sign); on devnet it is the one transaction the wallet signs.
  const signsAfterDeposit = await signCount(page)
  await expect(notice).toBeHidden()

  // TURBO_BET on a fresh round: proved here, relayed; the wallet signs nothing.
  await openRound(page, 8)
  await page.getByRole('button', { name: /Yes Up/ }).first().click()
  await page.getByLabel('Amount (USDC)').fill('2')
  await expect(page.getByTestId('funding-notice')).toBeHidden()
  await page.getByRole('button', { name: 'Bet UP privately' }).click()
  await expect(page.getByText('Submitted:')).toBeVisible({ timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.screenshot({ path: `${SHOTS}turbo-bet.png` })

  // The stake note (kind 4) is an Up or Down bet in Portfolio; the private balance spent 2 of the 10 USDC.
  await nav(page, 'Portfolio')
  await expect(page.getByTestId('turbo-position').first()).toContainText('Solana Up or Down', { timeout: 30_000 })
  await expect(page.getByTestId('private-balance')).toHaveText('8.00 USDC', { timeout: 30_000 })

  // The venue admin cancels the round before its settle (Trust's demo controls play the admin).
  await nav(page, 'Trust')
  await page.getByTestId('turbo-admin-cancel').filter({ hasText: 'SOL round' }).getByRole('button', { name: 'Cancel round (venue admin)' }).click()
  await expect(page.getByTestId('turbo-admin-cancel')).toHaveCount(0)

  // TURBO_CLAIM refunds the stake (less the 0.5 % venue fee and the relayer fee it was placed with), privately, from
  // the stake's row in Portfolio's private positions, which says what is due.
  await nav(page, 'Portfolio')
  const row = page.getByTestId('turbo-position').first()
  await expect(row).toHaveAttribute('data-state', 'refund', { timeout: 60_000 })
  await expect(row).toContainText(/Refunded: claim the stake back \(\d+\.\d\d USDC\)\./)
  await row.scrollIntoViewIfNeeded()
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${SHOTS}turbo-refund-due.png` })

  // The refund is the one claim in Portfolio: the summary counts it, and the Claimable tab lists the same row (the
  // page has one list of positions, so a claim no longer shows up in two places).
  const summary = page.getByRole('region', { name: 'Portfolio summary' })
  await expect(summary).toContainText('Claim 1 position')
  await summary.getByRole('button', { name: 'Claim 1 position' }).click()
  await expect(page.getByRole('tab', { name: /^Claimable/ })).toHaveAttribute('aria-selected', 'true')
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Claim refund' }).click()
  await expect
    .poll(async () => ((await row.count()) === 0 ? 'gone' : await row.getAttribute('data-state')), { timeout: 120_000 })
    .toMatch(/^(claimed|gone)$/)
  expect(await signCount(page)).toBe(signsAfterDeposit)
  // The stake is back in the private balance (it was 8.00 after the bet).
  await expect(page.getByTestId('private-balance')).not.toHaveText('8.00 USDC', { timeout: 60_000 })
  // Nothing is left to claim.
  await expect(page.getByText('Nothing to claim', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(summary).toContainText('Nothing to claim right now')

  // VerifyTurbo: a settled round's baseline and close, read on chain from the Chainlink feed account, with both links.
  await goInApp(page, '/turbo/SOL')
  await page.getByRole('button', { name: 'History' }).first().click()
  const verify = page.locator('a[href^="/verify/turbo/"]').first()
  await expect(verify).toBeVisible({ timeout: 30_000 })
  const href = (await verify.getAttribute('href'))!
  await goInApp(page, href)
  await expect(page.getByText('Verify Turbo Market')).toBeVisible()
  await expect(page.getByText(/create · SOL/i).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/resolve · SOL/i).first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Chainlink feed account' }).first()).toHaveAttribute('href', new RegExp(SOL_CHAINLINK))
  await expect(page.getByRole('link', { name: 'Round account' }).first()).toHaveAttribute('href', new RegExp(href.split('/').pop()!))
  await page.screenshot({ path: `${SHOTS}turbo-verify.png` })
})
