// Evidence pots and the AI resolver's vote on the demo data (?source=mock) with the evidence flag on:
//   1. the dashboard lists the venue markets first, then the pm-AMM markets under their own heading;
//   2. the demo market (it closes 3 minutes after the page loads) shows the AI forecast next to the market price and
//      its evidence; "Send evidence" offers a deposit first, then EVIDENCE_COMMIT (16) is proved in the browser and
//      relayed: the wallet signs nothing; the text goes to the API only after the commit;
//   3. the demo judge reads it (pending, then "New information" with the forecast move), Portfolio shows what the stake
//      would pay for each outcome and takes the advance (EVIDENCE_CLAIM of a tenth of the stake before the result);
//      the resolved Fed market shows the AI's vote with its receipt and the revealed texts;
//   4. at the close the form goes away, the demo AI votes (the vote card links its receipt), the market resolves, and
//      EVIDENCE_CLAIM (17) pays the rest: the stake plus its share of the pot, less the advance.
//
// The default build has the evidence flag off (smoke.spec.ts); this spec builds its own preview with it on (port 4178).
// Set EVIDENCE_E2E_URL to run it against a preview that is already up.
import type { Page } from '@playwright/test'
import { depositInDialog, goInApp, SHOTS, signCount, useFlagPreview } from './flag-preview'
import { connect, expect, installWallet, nav, test } from './wallet'

useFlagPreview({ flags: 'venueMarkets,resolution,evidence', port: 4178, outDir: 'node_modules/.evidence-e2e-dist', externalEnv: 'EVIDENCE_E2E_URL' })

const DEMO = 'Will SOL/USD be above $120 when this demo market closes?'
const FED = /Will the Fed cut rates/
const NOTE = 'Pyth shows SOL/USD at $141 at noon UTC today, well above $120, with an hour of trading left.'
const SOURCE = 'https://pyth.network/price-feeds/crypto-sol-usd'

const money = (s: string | null) => Number((s ?? '').replace(/[^\d.]/g, ''))

async function openFromDashboard(page: Page, name: string | RegExp, resolved = false) {
  await nav(page, 'Markets')
  if (resolved) {
    await page.getByRole('button', { name: 'Filters' }).click()
    await page.getByRole('button', { name: 'Needs Resolution' }).click()
  }
  await page.getByRole('button', { name }).first().click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

test('send evidence privately, see it judged, then claim its share once the AI-voted market resolves', async ({ page }) => {
  test.setTimeout(600_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await installWallet(page)
  await page.goto('/?source=mock')
  const loadedAt = Date.now()
  await connect(page)

  // 1. A venue build lists Veiled's own markets only: the pm-AMM integration is sunset (FEATURES.pmamm off), so there
  // is no pm-AMM section and no Radar.
  const venue = page.getByTestId('venue-section')
  await expect(venue.getByRole('button', { name: DEMO }).first()).toBeVisible()
  await expect(page.getByTestId('pm-amm-section')).toHaveCount(0)
  await expect(page.getByText('pm-AMM · Spark')).toHaveCount(0)
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Radar' })).toHaveCount(0)

  // 2. The demo market: the forecast, the seeded item, the send form (it closes 3 minutes after the load, so send first).
  await openFromDashboard(page, DEMO)
  const demoPath = new URL(page.url()).pathname
  const panel = page.getByTestId('evidence-panel')
  await expect(panel.getByRole('heading', { name: 'AI forecast and evidence' })).toBeVisible()
  await expect(panel.getByTestId('evidence-ai-0')).toHaveText('AI 62%')
  await expect(panel.getByTestId('evidence-item')).toHaveCount(1)
  await expect(panel.getByTestId('evidence-item').first()).toHaveAttribute('data-verdict', '1')
  await expect(panel.getByTestId('evidence-move').first()).toHaveText('50% to 62%')
  // Right after the verdict: what the item gains or loses on its stake for each outcome, as the pot stands now.
  await expect(panel.getByTestId('evidence-payout').first()).toHaveText(/^If Yes wins \+[\d.]+\s*If No wins −[\d.]+$/)
  await expect(panel.getByText('The text is hidden until the cutoff.')).toBeVisible()
  await expect(panel.getByTestId('evidence-receipt').first()).toHaveAttribute('href', /\/v1\/evidence\/receipts\/[0-9a-f]{64}$/)

  await panel.getByRole('button', { name: 'Send evidence' }).click()
  await panel.getByRole('button', { name: 'Unlock private balance' }).click()
  const form = panel.getByRole('form', { name: 'Send evidence' })
  await form.getByLabel('What did you find?').fill(NOTE)
  await form.getByLabel('Source link 1 (optional)').fill('http://not-secure.example')
  await expect(form.getByRole('alert')).toHaveText('Links must start with https://.')
  await form.getByLabel('Source link 1 (optional)').fill(SOURCE)
  await expect(form.getByRole('alert')).toHaveCount(0)
  const cost = form.getByTestId('evidence-cost')
  await expect(cost).toContainText('Your stake5.00 USDC')
  await expect(cost).toContainText(/Relayer fee[\d.]+ USDC/)
  const [, fee, total] = /Relayer fee([\d.]+) USDC.*From your private balance([\d.]+) USDC/.exec((await cost.textContent()) ?? '')!
  expect(Number(total)).toBeCloseTo(5 + Number(fee), 2)
  const notice = form.getByTestId('funding-notice')
  await expect(notice).toHaveAttribute('data-status', 'deposit-first', { timeout: 30_000 })
  await expect(form.getByRole('button', { name: 'Send evidence' })).toBeDisabled()
  await panel.screenshot({ path: `${SHOTS}evidence-send.png` })
  await notice.getByRole('button', { name: /^Deposit [\d.]+ USDC privately first$/ }).click()
  await depositInDialog(page, { prompted: true })
  const signsAfterDeposit = await signCount(page)
  await expect(notice).toBeHidden({ timeout: 30_000 })

  // EVIDENCE_COMMIT: proved here, relayed; the wallet signs nothing.
  await form.getByRole('button', { name: 'Send evidence' }).click()
  const sent = panel.getByTestId('evidence-sent')
  await expect(sent).toContainText('Sent as #1.', { timeout: 120_000 })
  expect(await signCount(page)).toBe(signsAfterDeposit)
  expect(Date.now() - loadedAt).toBeLessThan(170_000)
  const mine = panel.getByTestId('evidence-item').filter({ hasText: 'Yours' })
  await expect(mine).toHaveAttribute('data-index', '1')
  // Its sender sees the text before the cutoff; nobody else does.
  await expect(mine.getByTestId('evidence-content')).toContainText(NOTE)
  await expect(mine.getByTestId('evidence-content')).toContainText('Only you see this until the cutoff.')
  // 3. The demo judge: pending, then new information that moves Yes from 62% to 77%.
  await expect(mine).toHaveAttribute('data-verdict', '1', { timeout: 30_000 })
  await expect(mine.getByTestId('evidence-move')).toHaveText('62% to 77%')
  await expect(mine.getByTestId('evidence-payout')).toContainText(/If Yes wins \+[\d.]+/)
  await expect(mine.getByTestId('evidence-payout')).toContainText(/If No wins −[\d.]+/)
  await expect(panel.getByTestId('evidence-ai-0')).toHaveText('AI 77%')
  await panel.screenshot({ path: `${SHOTS}evidence-judged.png` })

  // Portfolio: the stake as a private position, with what it would pay for each outcome.
  await nav(page, 'Portfolio')
  const row = page.getByTestId('evidence-position')
  await expect(row).toHaveAttribute('data-state', 'open', { timeout: 30_000 })
  await expect(row).toContainText('Evidence #1: new information')
  await expect(row).toContainText(/If it resolved now, it would pay: Yes [\d.]+ USDC \(\+[\d.]+\), No [\d.]+ USDC \(−[\d.]+\)\./)
  // The advance (design §3.5): a tenth of the stake now, as the evidence was judged new; the claim pays the rest.
  await expect(row).toContainText('An advance of 0.50 USDC is yours to take now; the claim pays the rest.')
  const take = row.getByRole('button', { name: /^Take advance [\d.]+ USDC$/ })
  // What arrives: the advance less the relayer fee (the demo relayer charges more than devnet's).
  const advance = money(await take.textContent())
  expect(advance).toBeGreaterThan(0)
  expect(advance).toBeLessThan(0.5)
  const beforeAdvance = money(await page.getByTestId('private-balance').textContent())
  await take.click()
  // Balances are shown to the cent, so a sum of two rounded amounts can be a cent off.
  await expect(row).toContainText('0.50 USDC of that came already as the advance; the claim pays the rest.', { timeout: 120_000 })
  await expect(row.getByRole('button', { name: /^Take advance/ })).toHaveCount(0)
  await expect.poll(async () => money(await page.getByTestId('private-balance').textContent()), { timeout: 30_000 }).toBeCloseTo(beforeAdvance + advance, 1)
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page.getByText('Sent evidence').first()).toBeVisible()
  await expect(page.getByText('Evidence advance').first()).toBeVisible({ timeout: 30_000 })

  // The resolved Fed market: the AI's vote with its receipt, and every text public after the cutoff.
  await openFromDashboard(page, FED, true)
  const fed = page.getByTestId('evidence-panel')
  await expect(fed.getByTestId('evidence-closed')).toContainText('every text is public now')
  // Newest first: the first item's text, public now, is the last in the list.
  await expect(fed.getByTestId('evidence-content').filter({ hasText: 'CME FedWatch' })).toBeVisible()
  await page.getByRole('button', { name: 'Resolve', exact: true }).first().click()
  const fedVote = page.getByTestId('ai-vote')
  await expect(fedVote.getByTestId('ai-vote-outcome')).toHaveText('No')
  await expect(fedVote.getByTestId('ai-vote-receipt')).toHaveAttribute('href', /\/v1\/ai\/receipts\/[0-9a-f]{64}$/)
  await expect(fedVote).toContainText('97% sure')
  await fedVote.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${SHOTS}evidence-ai-vote.png` })

  // 4. The demo market closes: no more sends; the demo AI votes Yes with a receipt.
  await goInApp(page, demoPath)
  await expect(panel.getByTestId('evidence-closed')).toBeVisible({ timeout: Math.max(5_000, 200_000 - (Date.now() - loadedAt)) })
  await expect(panel.getByRole('button', { name: 'Send evidence' })).toHaveCount(0)
  await expect(panel.getByTestId('evidence-content').first()).toBeVisible()
  await page.getByRole('button', { name: 'Resolve', exact: true }).first().click()
  const vote = page.getByTestId('ai-vote')
  await expect(vote.getByTestId('ai-vote-outcome')).toHaveText('Yes', { timeout: 30_000 })
  await expect(vote.getByTestId('ai-vote-receipt')).toHaveAttribute('href', /\/v1\/ai\/receipts\/[0-9a-f]{64}$/)

  // The vote and dispute windows pass (10 s each on the demo venue); Yes wins; the stake and its share are claimed.
  await nav(page, 'Portfolio')
  await expect(row).toHaveAttribute('data-state', 'claim', { timeout: 90_000 })
  await expect(row).toContainText(/Resolved: your evidence pays [\d.]+ USDC more \(0\.50 USDC came as the advance\)\./)
  const before = money(await page.getByTestId('private-balance').textContent())
  const claim = row.getByRole('button', { name: /^Claim [\d.]+ USDC$/ })
  const receive = money(await claim.textContent())
  // The rest and the advance make the payout: more than the stake, as the evidence moved the forecast toward Yes.
  const rest = Number(/Resolved: your evidence pays ([\d.]+) USDC more/.exec((await row.textContent()) ?? '')?.[1])
  expect(rest + 0.5).toBeGreaterThan(5)
  expect(receive).toBeGreaterThan(0)
  expect(receive).toBeLessThan(rest)
  await row.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${SHOTS}evidence-claim.png` })
  await claim.click()
  // As turbo-flow: the row says "Claimed" until the refreshed notes drop the spent stake, then it is gone (it can go
  // between the count and the read, so the read is short and a vanished row counts as gone).
  await expect
    .poll(async () => ((await row.count()) === 0 ? 'gone' : await row.getAttribute('data-state', { timeout: 2_000 }).catch(() => 'gone')), { timeout: 120_000 })
    .toMatch(/^(claimed|gone)$/)
  expect(await signCount(page)).toBe(signsAfterDeposit)
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page.getByText('Evidence claim').first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => money(await page.getByTestId('private-balance').textContent()), { timeout: 30_000 }).toBeCloseTo(before + receive, 1)
  expect(errors).toEqual([])
})
