// The venue on the demo data (?source=mock) with the venue flags on, through the NEAR pages:
//   1. private: create a Yes/No market (MKT_CREATE), buy, sell, add liquidity, let the venue admin cancel it
//      (Trust's demo controls) and withdraw the LP refund; every step is proven in the browser and relayed, and the
//      wallet signs nothing;
//   2. public: vote with a bond, wait out the vote and dispute windows (10 s each on the demo venue) and claim the
//      bond back; dispute a counted vote; send a dispute to the committee and vote on it from Governance (?committee=1
//      seats the test wallet on the demo committee).
//
// The default build (playwright.config.ts, port 4174) has the venue flags off, and smoke.spec.ts checks that. This
// spec builds its own preview with VITE_FEATURES on (port 4175) in beforeAll and stops it in afterAll. Set
// VENUE_E2E_URL to run it against a preview that is already up.
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { connect, expect, installWallet, nav, test } from './wallet'

const FLAGS = 'venueMarkets,create,liquidity,resolution,committee,governance'
const PORT = 4175
const EXTERNAL = process.env.VENUE_E2E_URL
const APP = fileURLToPath(new URL('../..', import.meta.url))
const OUT_DIR = 'node_modules/.venue-e2e-dist'
const SHOTS = fileURLToPath(new URL('../../docs/port-screens/', import.meta.url))

let server: ChildProcess | null = null

function run(cmd: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: APP, env: { ...process.env, ...env }, stdio: 'ignore' })
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited ${code}`))))
    p.on('error', reject)
  })
}

async function waitForServer(url: string, ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${url} did not come up`)
}

test.describe.configure({ mode: 'serial' })
test.use({ baseURL: EXTERNAL ?? `http://localhost:${PORT}` })

test.beforeAll(async () => {
  if (EXTERNAL) return
  test.setTimeout(300_000)
  // As `npm run build` (prebuild): the proving artifacts into public/zk, which the build copies to its output.
  await run('node', ['scripts/copy-zk.mjs'], {})
  await run('npx', ['vite', 'build', '--config', 'vite.config.ts', '--outDir', OUT_DIR, '--emptyOutDir'], { VITE_FEATURES: FLAGS })
  // Its own process group, so afterAll stops the preview and nothing else.
  server = spawn('npx', ['vite', 'preview', '--config', 'vite.config.ts', '--outDir', OUT_DIR, '--port', String(PORT), '--strictPort'], {
    cwd: APP,
    stdio: 'ignore',
    detached: true,
  })
  await waitForServer(`http://localhost:${PORT}/`, 60_000)
})

test.afterAll(() => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM')
    } catch {
      /* already gone */
    }
  }
  server = null
})

const signCount = (page: Page) => page.evaluate(() => (window as unknown as { __signCount: number }).__signCount)

const day = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Opens a market whose trading has closed from the dashboard's cards (Filters → Sort by: Needs Resolution). */
async function openMarket(page: Page, name: RegExp) {
  await nav(page, 'Markets')
  await page.getByRole('button', { name: 'Filters' }).click()
  await page.getByRole('button', { name: 'Needs Resolution' }).click()
  await page.getByRole('button', { name }).first().click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

/**
 * Goes to an app path without a reload, as a link would: a reload would drop `?source=mock` (read once, at load) and
 * lock the private balance, whose keys live in this tab's memory only.
 */
async function goInApp(page: Page, path: string) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await expect(page).toHaveURL(new RegExp(`${path}$`))
}

async function openTab(page: Page, name: string | RegExp) {
  await page.getByRole('button', { name, exact: typeof name === 'string' }).first().click()
}

/** The resolve panel's "Transaction Submitted" card, then back to the panel. */
async function submitted(page: Page) {
  await expect(page.getByText('Transaction Submitted')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
}

const QUESTION = 'Will Base post the most blobs to Ethereum of any rollup in January 2027?'

test('create a venue market privately, trade it, add and withdraw liquidity', async ({ page }) => {
  test.setTimeout(600_000)
  await installWallet(page)
  await page.goto('/?source=mock')
  await connect(page)

  // A private balance to create and trade from.
  await nav(page, 'Portfolio')
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByTestId('private-balance')).toHaveText('0.00 USDC')
  await page.getByRole('button', { name: 'Deposit', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await dialog.getByLabel('Amount').fill('200')
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'What the chain shows' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(page.getByTestId('private-balance')).toHaveText('200.00 USDC')
  const signsAfterDeposit = await signCount(page)

  // MKT_CREATE: a Yes/No question (the form offers no other outcomes), a category, the close time, the deadline and a
  // written source.
  // Create is not in the nav: the Markets page's New Market button opens it.
  await nav(page, 'Markets')
  await page.getByRole('button', { name: 'New Market' }).click()
  await page.getByRole('button', { name: /Write it yourself/ }).click()
  await page.getByLabel('Market Question *').fill(QUESTION)
  await page.getByLabel('Rules').fill('Resolves Yes if Base has the most blob-carrying transactions of any rollup in January 2027 on the source, else No.')
  await page.getByRole('button', { name: /AI & Tech/ }).click()
  await page.getByLabel('Resolution source *').fill('https://blobscan.com')
  const outcomes = page.getByTestId('venue-outcomes')
  await expect(outcomes).toContainText('Yes')
  await expect(outcomes).toContainText('No')
  await expect(outcomes.getByRole('button', { name: 'Add an outcome' })).toHaveCount(0)
  await page.getByRole('button', { name: /^Continue/ }).click()
  await page.getByLabel('Betting deadline date').fill(day(2))
  await page.getByLabel('Resolution deadline date').fill(day(4))
  await page.getByLabel('Initial liquidity').fill('30')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(page.getByText('Yes, No', { exact: true })).toBeVisible()
  await expect(page.getByText('Private: the Veiled pool creates it, not your wallet')).toBeVisible()
  await page.getByRole('checkbox').check()
  // More liquidity than the private balance holds: the review step says so (with a deposit) and Create stays shut,
  // instead of failing after the proof. Back to 30, the notice goes.
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByLabel('Initial liquidity').fill('300')
  await page.getByRole('button', { name: /^Continue/ }).click()
  const short = page.getByTestId('funding-notice')
  await expect(short).toContainText(/creating this market/i)
  await expect(short).toContainText('300.00 USDC')
  await expect(page.getByRole('button', { name: 'Create Market' })).toBeDisabled()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByLabel('Initial liquidity').fill('30')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(short).toBeHidden()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Create Market' }).click()
  await expect(page.getByText(/Market #\d+ is live\./)).toBeVisible({ timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)
  // The opening price: the success screen offers the AI forecaster's opening price (asked only on request).
  await expect(page.getByTestId('opening-price')).toContainText(/The market opens at 50(\.0)?% per outcome/)
  await expect(page.getByRole('button', { name: 'Ask the AI for an opening price' })).toBeVisible()
  await page.getByRole('button', { name: 'View market' }).click()
  await expect(page.getByRole('heading', { level: 1, name: QUESTION })).toBeVisible()
  const marketPath = new URL(page.url()).pathname

  // Before trading: the browser hashes the rules shown and finds that hash on the Market account and in the market id.
  const locked = page.getByTestId('locked-rules')
  await expect(locked).toHaveAttribute('data-state', 'locked', { timeout: 30_000 })
  await expect(locked).toContainText('Rules locked on chain')
  await locked.getByText('How this market settles').click()
  await expect(locked).toContainText('Bonded votes')
  await expect(locked).toContainText(/At least \d+ voters? must vote/)
  await expect(locked).toContainText('Settlement deadline')
  await expect(locked.getByTestId('locked-rules-ai')).toContainText('no evidence pot')
  await page.screenshot({ path: `${SHOTS}venue-market.png`, fullPage: false })

  // ?open=<bps>: the link the forecast gives. The banner names the next buy toward 60/40 and fills it in.
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, `${marketPath}?open=6000,4000`)
  const opening = page.getByTestId('opening-banner')
  await expect(opening).toContainText('Opening at the AI forecast: Yes 60%, No 40%')
  await expect(opening).toContainText(/Next: buy Yes with \d+\.\d\d m?USDC/)
  await opening.getByRole('button', { name: 'Fill in this buy' }).click()
  await expect(page.getByPlaceholder('0.00').first()).toHaveValue(/^\d+\.\d\d$/)
  await goInApp(page, marketPath)

  // MKT_BUY: 5 USDC on Yes, quoted by the relayer (a buy takes at most 20 % of the pool's 30 USDC at once).
  await page.getByRole('button', { name: /^Yes/ }).first().click()
  await page.getByPlaceholder('0.00').first().fill('5')
  await page.getByRole('button', { name: 'Buy Yes Shares' }).click()
  await expect(page.getByText('Shares Purchased!')).toBeVisible({ timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.screenshot({ path: `${SHOTS}venue-buy.png` })

  // MKT_SELL: back to the form, sell part of the position. The sell tab offers Yes and No with what is held of each;
  // nothing is held on No, so its button is off.
  await page.getByRole('button', { name: 'Buy More Shares' }).click()
  await page.getByRole('button', { name: 'Sell', exact: true }).click()
  const sides = page.getByTestId('sell-sides')
  await expect(sides.getByRole('button', { name: /^No.*0 shares held/ })).toBeDisabled()
  await sides.getByRole('button', { name: /^Yes.*shares held/ }).click()
  await page.getByPlaceholder('0.00').first().fill('2')
  await page.getByRole('button', { name: /^Sell for 2/ }).click()
  await expect(page.getByText('Shares Sold!')).toBeVisible({ timeout: 120_000 })

  // LP_ADD: 15 USDC; the creator's and LPs' fees are shown and stay with the LPs.
  await goInApp(page, marketPath)
  await openTab(page, 'Liquidity')
  await expect(page.getByText(/creator fee stays in the pool with the LP fee/)).toBeVisible()
  await expect(page.getByTestId('venue-pool-fees')).toBeVisible()
  await page.getByPlaceholder(/0\.00|Amount/).last().fill('15')
  await page.getByRole('button', { name: /^Add .*Liquidity|^Add 15/ }).last().click()
  await expect(page.getByText('Liquidity Added')).toBeVisible({ timeout: 120_000 })
  await page.screenshot({ path: `${SHOTS}venue-liquidity.png` })

  // The venue admin cancels the market (Trust's demo controls play the admin); LP_WITHDRAW then refunds the LPs.
  await nav(page, 'Trust')
  await page.getByTestId('venue-admin-cancel').filter({ hasText: QUESTION }).getByRole('button', { name: 'Cancel (venue admin)' }).click()
  await goInApp(page, marketPath)
  await openTab(page, /Withdraw LP|Liquidity/)
  await expect(page.getByRole('button', { name: 'Claim LP Refund' }).first()).toBeVisible()
  await page.getByRole('button', { name: /^(Claim LP Refund|Withdraw)/ }).last().click()
  await expect(page.getByText('LP Withdrawn')).toBeVisible({ timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)

  // Portfolio lists the venue notes by market name.
  await nav(page, 'Portfolio')
  await expect(page.getByText(QUESTION).first()).toBeVisible()

  // The market is cancelled: the Yes shares are refunded their part of what Yes buyers paid in, read from the
  // market account (q × outcome_collateral / outcome_shares), and the row says how much before the claim.
  const refundRow = page.locator('[data-testid="venue-position"][data-state="refund"]').filter({ hasText: QUESTION })
  await expect(refundRow).toContainText(/Cancelled: refund [\d,]+\.\d\d USDC/, { timeout: 30_000 })
  const due = (await refundRow.textContent())?.match(/Cancelled: refund ([\d,]+\.\d\d) USDC/)?.[1]
  expect(due).toBeTruthy()
  // The summary's Claimable counts the refund.
  const summary = page.getByRole('region', { name: 'Portfolio summary' })
  await expect(summary).toContainText(`${due} USDC`)
  await page.screenshot({ path: `${SHOTS}venue-refund-due.png` })
  // MKT_REFUND, privately: the shares' note is spent, so the row leaves the list and nothing is left to claim.
  await refundRow.getByRole('button', { name: `Claim ${due} USDC` }).click()
  await expect(page.locator('[data-testid="venue-position"]').filter({ hasText: QUESTION })).toHaveCount(0, { timeout: 120_000 })
  await expect(summary).toContainText('Nothing to claim right now')
  expect(await signCount(page)).toBe(signsAfterDeposit)
})

test('vote, dispute, claim a bond and decide a dispute as the committee', async ({ page }) => {
  test.setTimeout(300_000)
  await installWallet(page)
  await page.goto('/?source=mock&committee=1')
  await connect(page)

  // Vote on a market whose trading closed an hour ago. Voting is public and bonded, and says so.
  const SOL = /Where did SOL\/USD close on Sunday 29 November 2026\?/
  await openMarket(page, SOL)
  await openTab(page, 'Resolve')
  await expect(page.getByTestId('venue-public-notice')).toContainText('Voting and disputing are public and bonded')
  const close = page.getByRole('button', { name: 'Close Market' })
  if (await close.isVisible()) {
    await close.click()
    await submitted(page)
  }
  await page.getByLabel('Evidence link (optional)').fill('https://pyth.network/price-feeds/crypto-sol-usd')
  await page.getByRole('button', { name: /^\$200 to \$250/ }).last().click()
  await page.getByRole('button', { name: /^Vote: \$200 to \$250 Wins/ }).click()
  await submitted(page)
  await page.screenshot({ path: `${SHOTS}venue-vote.png` })

  // The vote window (10 s) and the dispute window (10 s) pass; the result stands and the voter's bond comes back.
  await page.waitForTimeout(22_000)
  await nav(page, 'Markets')
  await openMarket(page, SOL)
  await openTab(page, 'Resolve')
  await expect(page.getByText('Market Resolved')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: /^Claim 1 USDC Bond/ }).click()
  await submitted(page)

  // The settlement report: the same decision as a timeline, each step with its state.
  await openTab(page, 'Settlement report')
  const report = page.getByTestId('settlement-report')
  await expect(report.getByTestId('report-opened')).toHaveAttribute('data-state', 'done')
  await expect(report.getByTestId('report-close')).toHaveAttribute('data-state', 'done')
  await expect(report.getByTestId('report-votes')).toHaveAttribute('data-state', 'done')
  await expect(report.getByTestId('report-votes')).toContainText('the count gave $200 to $250')
  await expect(report.getByTestId('report-dispute')).toContainText('No one disputed the count.')
  await expect(report.getByTestId('report-committee')).toHaveAttribute('data-state', 'skipped')
  await expect(report.getByTestId('report-settled')).toContainText('Settled $200 to $250 by the bonded votes')
  await page.screenshot({ path: `${SHOTS}venue-settlement-report.png` })

  // A counted vote can be disputed for another outcome, with twice the bonds posted.
  const LOL = /Which team wins the 2026 League of Legends World Championship final\?/
  await openMarket(page, LOL)
  await openTab(page, 'Resolve')
  await page.getByRole('button', { name: /^Gen\.G/ }).last().click()
  await page.getByRole('button', { name: /^Dispute: Gen\.G \(6 USDC\)/ }).click()
  await submitted(page)
  await page.screenshot({ path: `${SHOTS}venue-dispute.png` })

  // Governance: send it to the committee, vote as a member, and see the public record.
  await nav(page, 'Govern')
  const desk = page.getByTestId('committee-desk')
  await expect(desk).toContainText('Your wallet is a member')
  const lol = desk.locator('li').filter({ hasText: 'League of Legends' })
  await lol.getByRole('button', { name: 'Send to committee' }).click()
  await expect(lol.getByRole('button', { name: 'Vote Gen.G' })).toBeVisible({ timeout: 30_000 })
  await lol.getByRole('button', { name: 'Vote Gen.G' }).click()
  await expect(lol).toContainText('Your vote: Gen.G', { timeout: 30_000 })
  await page.screenshot({ path: `${SHOTS}venue-committee.png` })
})
