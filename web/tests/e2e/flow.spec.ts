import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { ALICE, connect, expect, installWallet, test } from './wallet'

// Keys live in memory only, so a reload locks the vault: move around the app the way a user does, by links.
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click()

test.describe.configure({ mode: 'serial' })

test('unlock, deposit, buy privately, see the veil on Radar, withdraw, disclose', async ({ page }) => {
  test.setTimeout(150_000)
  await installWallet(page)
  await page.goto('/portfolio?source=mock')
  await connect(page)

  // F2: the first unlock asks for the signature twice and checks the wallet is deterministic.
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('heading', { name: 'Private balance' })).toBeVisible()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  expect(await page.evaluate(() => (window as unknown as { __signCount: number }).__signCount)).toBe(2)

  // F3: deposit (public by design).
  await page.getByRole('button', { name: 'Deposit' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await dialog.getByLabel('Amount').fill('100')
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  const depositReceipt = dialog.getByRole('region', { name: 'What the chain shows' })
  await expect(depositReceipt.getByText('Deposit 100.00 USDC into the Veiled pool')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('100.00 USDC')
  await expect(page.getByText('Deposited 100.00 USDC').first()).toBeVisible()

  // F4: private buy with a real Groth16 proof built in the browser worker.
  await nav(page, 'Markets')
  await page.getByRole('list', { name: 'Markets' }).getByRole('link').first().click()
  await expect(page.getByRole('heading', { name: 'Trade privately' })).toBeVisible()
  const marketUrl = page.url()
  await expect(page.getByText(/^Private: 100\.00 USDC$/)).toBeVisible()
  // The soonest-ending demo market is not registered with Veiled yet: the relayer registers it, the wallet never signs.
  await expect(page.getByText('The relayer registers it on the first private trade')).toBeVisible()
  await page.getByLabel('Amount (USDC)').fill('25')
  // §12: every fee by who takes it, with the nullifier rent the relayer pays in SOL and charges in USDC.
  const fees = page.getByTestId('fee-breakdown')
  await expect(fees.getByText('pm-AMM fee (2%)')).toBeVisible()
  await expect(fees.getByText('Network rent: 2 nullifier accounts')).toBeVisible()
  await expect(fees.getByText('0.0019 SOL')).toBeVisible()
  const buy = page.getByRole('button', { name: 'Buy YES privately' })
  await expect(buy).toBeEnabled()
  const signsBefore = await page.evaluate(() => (window as unknown as { __signCount: number }).__signCount)
  await buy.click()
  const progress = page.getByRole('progressbar', { name: 'Private action progress' })
  await expect(progress).toBeVisible()
  await expect(page.getByText('Relayer registers this market (simulated)')).toBeVisible()
  await expect(page.getByText('What only you see')).toBeVisible({ timeout: 60_000 })
  await expect(progress).toHaveAttribute('aria-valuenow', '100')
  await expect(page.getByText('Not in this transaction')).toBeVisible()
  await expect(page.getByText(/Veiled pool bought .* YES for/)).toBeVisible()
  await expect(page.getByText(/Proof built in this browser/)).toBeVisible()
  // Neither the registration nor the trade asked the wallet for anything.
  expect(await page.evaluate(() => (window as unknown as { __signCount: number }).__signCount)).toBe(signsBefore)

  // The position shows on the market page (lamplight) and the trade in public activity (as the pool).
  await expect(page.getByRole('region', { name: 'Your position here' }).getByText(/worth/)).toBeVisible()

  // F8: Radar shows the pool, never the wallet; "Find the wallet" ends at the relayer.
  const address = marketUrl.split('/markets/')[1] ?? ''
  await nav(page, 'Radar')
  await page.getByLabel('Market', { exact: true }).selectOption(address)
  await expect(page.getByRole('img', { name: 'Veiled pool' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Find the wallet' }).click()
  await expect(page.getByText('The signer was the relayer.')).toBeVisible()
  await page.getByRole('tab', { name: 'By wallet' }).click()
  await page.getByLabel('Wallet address').fill(ALICE)
  await page.getByRole('button', { name: 'Look up' }).click()
  await expect(page.getByText('No pm-AMM positions held directly by this wallet.')).toBeVisible()
  await expect(page.getByText('Deposited 100.00 USDC')).toBeVisible()

  // Portfolio: balance went down by the buy; the position is listed.
  await nav(page, 'Portfolio')
  await expect(page.getByTestId('private-balance')).toHaveText('75.00 USDC')
  await expect(page.getByRole('table', { name: 'Your private positions' }).getByRole('row')).toHaveCount(2)

  // F9: download a receipt and check it on /verify.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Receipt' }).first().click()])
  const receipt = await readFile((await dl.path()) ?? '', 'utf8')

  // F7: withdraw, only to the origin wallet.
  await page.getByRole('button', { name: 'Withdraw' }).click()
  const wd = page.getByRole('dialog', { name: 'Withdraw to your wallet' })
  await expect(wd.getByText('Recipient (fixed)')).toBeVisible()
  await wd.getByLabel('Amount').fill('10')
  await wd.getByRole('button', { name: 'Withdraw', exact: true }).click()
  // The relayer fee covers two nullifier accounts' rent (~0.0019 SOL) and the transaction fee, charged in USDC.
  await expect(wd.getByText('Network rent: 2 nullifier accounts, paid by the relayer')).toBeVisible()
  await expect(wd.getByRole('region', { name: 'What the chain shows' }).getByText('Veiled pool paid 9.65 USDC to your wallet')).toBeVisible({ timeout: 60_000 })
  await wd.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('65.00 USDC')

  await page.getByRole('contentinfo').getByRole('link', { name: 'Verify a disclosure' }).click()
  await page.getByLabel('Receipt or history file (JSON)').fill(receipt)
  await page.getByRole('button', { name: 'Check against chain' }).click()
  await expect(page.getByText('This note exists on chain and came from this wallet.')).toBeVisible()
  const tampered = receipt.replace(/"amount": "(\d+)"/, (_m, a: string) => `"amount": "${BigInt(a) + 1n}"`)
  await page.getByLabel('Receipt or history file (JSON)').fill(tampered)
  await page.getByRole('button', { name: 'Check against chain' }).click()
  await expect(page.getByRole('heading', { name: 'Does not verify' })).toBeVisible()
})

test('a declined signature unlocks nothing and says what to do', async ({ page }) => {
  await installWallet(page, 'decline')
  await page.goto('/portfolio?source=mock')
  await connect(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('alert')).toContainText('You declined the signature, so nothing was unlocked.')
  await expect(page.getByRole('img', { name: 'Hidden until unlocked' }).first()).toBeVisible()
})

test('a wallet that signs non-deterministically is refused, never given random keys', async ({ page }) => {
  await installWallet(page, 'nondeterministic')
  await page.goto('/portfolio?source=mock')
  await connect(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('alert')).toContainText('signs the same message differently each time')
  await expect(page.getByRole('alert')).toContainText('Phantom, Solflare or Backpack')
  await expect(page.getByTestId('private-balance')).toHaveCount(0)
})

test('notes in two trees: the trade runs as two private actions, and a stale proof refreshes quietly', async ({ page }) => {
  test.setTimeout(180_000)
  await installWallet(page)
  await page.goto('/portfolio?source=mock')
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
  await deposit('6')

  // Demo controls: the active tree fills up and the pool opens the next one; the next proof will meet UnknownRoot.
  await nav(page, 'Trust')
  await page.getByRole('button', { name: /Roll over the note tree/ }).click()
  await expect(page.getByRole('button', { name: 'Roll over the note tree (now #1)' })).toBeVisible()
  await page.getByRole('button', { name: 'Make the next proof go stale' }).click()

  await nav(page, 'Portfolio')
  await deposit('6')
  await expect(page.getByTestId('private-balance')).toHaveText('12.00 USDC')
  await expect(page.getByTestId('multi-tree')).toContainText('Your notes sit in trees #0 and #1')

  await nav(page, 'Markets')
  await page.getByRole('list', { name: 'Markets' }).getByRole('link').first().click()
  await page.getByLabel('Amount (USDC)').fill('10')
  await expect(page.getByText('This trade needs 2 private actions')).toBeVisible()
  await expect(page.getByTestId('fee-breakdown')).toContainText('× 2')
  await page.getByRole('button', { name: 'Buy YES privately' }).click()
  await expect(page.getByTestId('split-progress')).toHaveText('Private action 1 of 2')
  await expect(page.getByTestId('refreshing-proof')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByTestId('split-progress')).toHaveText('Private action 2 of 2', { timeout: 90_000 })
  await expect(page.getByText('What only you see')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByText(/^2, one after another/)).toBeVisible()
  await nav(page, 'Portfolio')
  await expect(page.getByTestId('private-balance')).toHaveText('2.00 USDC')
})
