// Turbo on the demo data (?source=mock) with the turbo flag on, through the NEAR turbo pages:
//   1. the board (/turbo) and a round (/turbo/SOL) read the demo /v1/venue/rounds and /turbo/feeds;
//   2. a short private balance never deposits on its own: with both balances short the ticket says how much of each
//      the user holds; with the wallet holding the difference it offers "Deposit X USDC privately first", which opens
//      the Deposit dialog prefilled (the one wallet-signed step);
//   3. TURBO_BET (12) is proved in the browser and relayed: the wallet signs nothing; the stake note (kind 4) shows in
//      Portfolio as an Up or Down bet;
//   4. the venue admin cancels the round (Trust's demo controls); the stake's row in Portfolio says "Refunded: claim
//      the stake back" and TURBO_CLAIM (13) refunds it there, privately;
//   5. VerifyTurbo shows a settled round's two Pyth prices, read on chain, with the round and Pyth account links.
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
/** The SOL/USD Pyth receiver account the devnet feed reads (solana/programs/veiled_venue/REPORT.md). */
const SOL_PYTH = '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE'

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

  // The board: one live round per feed (SOL and BTC on devnet).
  await goInApp(page, '/turbo')
  await expect(page.getByRole('heading', { name: 'Veiled Turbo' })).toBeVisible()
  await expect(page.getByText('2 active')).toBeVisible({ timeout: 30_000 })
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

  // The wallet holds the difference: the ticket offers a separate deposit first, and the bet waits for it.
  await page.getByLabel('Amount (USDC)').fill('2')
  await expect(notice).toHaveAttribute('data-status', 'deposit-first')
  await expect(notice).toContainText('Your wallet holds 1,000.00 mUSDC (public): deposit 2.00 USDC first')
  await expect(page.getByRole('button', { name: 'Bet UP privately' })).toBeDisabled()
  expect(await signCount(page)).toBe(signsAtStart)
  await notice.getByRole('button', { name: 'Deposit 2.00 USDC privately first' }).click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await expect(dialog.getByLabel('Amount')).toHaveValue('2')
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

  // The stake note (kind 4) is an Up or Down bet in Portfolio; the private balance spent the 2 USDC.
  await nav(page, 'Portfolio')
  await expect(page.getByText('Solana Up or Down').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC', { timeout: 30_000 })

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

  // My Bets' Refund opens the claim modal. It reads the notes once when it opens and then holds still: reading the
  // notes signals "notes changed", and Portfolio's refresh on that signal must not make the modal read them again
  // (it did, every second or two, so the modal flickered between "Fetching..." and its records).
  await page.getByRole('button', { name: /^Unredeemed/ }).click()
  await page.getByRole('button', { name: 'Refund', exact: true }).first().click({ timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Claim Refund' })).toBeVisible()
  await page.waitForTimeout(2_000)
  await page.evaluate(() => {
    const w = window as unknown as { __fetching: number }
    w.__fetching = 0
    let was = document.body.innerText.includes('Fetching...')
    new MutationObserver(() => {
      const now = document.body.innerText.includes('Fetching...')
      if (now && !was) w.__fetching++
      was = now
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await page.waitForTimeout(8_000)
  expect(await page.evaluate(() => (window as unknown as { __fetching: number }).__fetching)).toBe(0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Claim Refund' })).toBeHidden()
  await row.getByRole('button', { name: 'Claim refund' }).click()
  await expect
    .poll(async () => ((await row.count()) === 0 ? 'gone' : await row.getAttribute('data-state')), { timeout: 120_000 })
    .toMatch(/^(claimed|gone)$/)
  expect(await signCount(page)).toBe(signsAfterDeposit)
  // The stake is back in the private balance (it was 0.00 after the bet).
  await expect(page.getByTestId('private-balance')).not.toHaveText('0.00 USDC', { timeout: 60_000 })
  // My Bets no longer offers the claim: the bet record is marked paid.
  await page.getByRole('button', { name: /^Unredeemed/ }).click()
  await expect(page.getByText('No unredeemed bets')).toBeVisible({ timeout: 30_000 })

  // VerifyTurbo: a settled round's baseline and close, read on chain from the Pyth account, with both links.
  await goInApp(page, '/turbo/SOL')
  await page.getByRole('button', { name: 'History' }).first().click()
  const verify = page.locator('a[href^="/verify/turbo/"]').first()
  await expect(verify).toBeVisible({ timeout: 30_000 })
  const href = (await verify.getAttribute('href'))!
  await goInApp(page, href)
  await expect(page.getByText('Verify Turbo Market')).toBeVisible()
  await expect(page.getByText(/create · SOL/i).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/resolve · SOL/i).first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Pyth price account' }).first()).toHaveAttribute('href', new RegExp(SOL_PYTH))
  await expect(page.getByRole('link', { name: 'Round account' }).first()).toHaveAttribute('href', new RegExp(href.split('/').pop()!))
  await page.screenshot({ path: `${SHOTS}turbo-verify.png` })
})
