/**
 * Opt-in: a crowd-seeded launch through the UI against the live devnet deployment (veiled_venue's launch minimal cut,
 * the relayer, the indexer and the services API), mirroring turbo-devnet.spec.ts. Not part of `npm run e2e`, and
 * skipped unless all three variables are set.
 *
 *   LAUNCH_DEVNET_URL=http://127.0.0.1:8799 LAUNCH_DEVNET_KEY=/path/to/devnet-web-tester.json \
 *   LAUNCH_DEVNET_ID=<market id of a launch still funding> \
 *     npx playwright test launch-devnet --config playwright.devnet.config.ts --project=desktop --workers=1
 *
 * LAUNCH_DEVNET_URL is a preview built with VITE_FEATURES=launches (the release flags include it); LAUNCH_DEVNET_API
 * is the API it talks to, when that is not its own origin (https://veiledmarkets.xyz for a local preview). LAUNCH_DEVNET_ID
 * names a launch that is funding, with at least a few minutes before its deadline: propose one with
 * `node scripts/devnet/run.mjs venue-launch …`. The tester's key is read from LAUNCH_DEVNET_KEY at test time and stays
 * in this Node process (see devnet-wallet.ts); it is never printed or written anywhere. The tester needs at least
 * LAUNCH_DEVNET_AMOUNT private USDC plus the relayer fee (default 1 on LAUNCH_DEVNET_SIDE, yes): this spec does not
 * deposit (devnet.spec.ts does), and a short balance fails with the panel's words.
 *
 * The pledge (TURBO_BET 12 on the Launch PDA) must not ask the wallet to sign, and its relayed transaction must name
 * the Launch, not the wallet. The pledge then shows in Portfolio's private positions as a pledge, withdrawable while
 * the launch funds; the spec withdraws it there (TURBO_CLAIM 13 on the Launch), privately too, so the launch's totals
 * end where they began. A launch that reaches its threshold meanwhile is graduated only by the script, so the
 * withdrawal still goes through.
 */
import { readFileSync } from 'node:fs'
import { Keypair } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import { nav } from './wallet'
import { accountsOf, collectRelays, connectDevnet, goInApp, installDevnetWallet, txCount } from './devnet-wallet'

const URL_ = process.env.LAUNCH_DEVNET_URL
const KEY = process.env.LAUNCH_DEVNET_KEY
const ID = process.env.LAUNCH_DEVNET_ID
const AMOUNT = process.env.LAUNCH_DEVNET_AMOUNT ?? '1'
const SIDE = process.env.LAUNCH_DEVNET_SIDE === 'no' ? 'no' : 'yes'
/** The services API the preview talks to (its /v1), when it is not the preview's own origin. */
const API = (process.env.LAUNCH_DEVNET_API ?? URL_ ?? '').replace(/\/$/, '')
/** Seconds the pledge and its withdrawal need before the funding deadline: two proofs made in this browser, relayed. */
const MARGIN = Number(process.env.LAUNCH_DEVNET_MARGIN ?? 600)
const SHOTS = new URL('../../docs/port-screens/', import.meta.url)

test.skip(!URL_ || !KEY || !ID, 'set LAUNCH_DEVNET_URL, LAUNCH_DEVNET_KEY and LAUNCH_DEVNET_ID to run a launch pledge against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

const shot = (page: Page, name: string) => page.screenshot({ path: new URL(`launch-devnet-${name}.png`, SHOTS).pathname, fullPage: true })
const now = () => Math.floor(Date.now() / 1000)

interface LaunchRead {
  address: string
  status: string
  funding_deadline: number
  pledged_yes: string
  pledged_no: string
  pledge_count: number
  metadata: { question: string; outcomeLabels: string[] } | null
}

test('live devnet launch: a private pledge from the launch page, the pledge in Portfolio, and its withdrawal', async ({ page }) => {
  test.setTimeout(1_200_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const read = async (): Promise<LaunchRead> => (await (await page.request.get(`${API}/v1/venue/launches/${ID}`)).json()) as LaunchRead

  // The launch must take pledges for long enough: funding, its deadline at least MARGIN away.
  const before = await read()
  expect(before.status, `launch ${ID} is ${before.status}: pick one that is funding`).toBe('funding')
  expect(before.funding_deadline - now(), `launch ${ID} closes too soon`).toBeGreaterThan(MARGIN)
  const labels = before.metadata?.outcomeLabels?.length === 2 ? before.metadata.outcomeLabels : ['Yes', 'No']
  const label = SIDE === 'no' ? labels[1]! : labels[0]!

  const relays = collectRelays(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  // The launch page: its question, its status, its rules checked against the Launch account.
  await goInApp(page, `/launch/${ID}`)
  if (before.metadata?.question) await expect(page.getByRole('heading', { name: before.metadata.question })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('launch-status')).toHaveText(/Funding|Ready to open/)
  await expect(page.getByTestId('launch-rules')).toHaveAttribute('data-state', 'locked', { timeout: 60_000 })
  await shot(page, 'page')

  // The pledge, on one side: one private action, proved here and relayed.
  const panel = page.getByTestId('launch-pledge-panel')
  await panel.getByTestId('pledge-amount').fill(AMOUNT)
  await panel.getByTestId(SIDE === 'no' ? 'split-all-no' : 'split-all-yes').click()
  await expect(panel.getByTestId('pledge-split')).toContainText(`${label} 100%`)
  await expect(panel.getByTestId('pledge-preview')).toBeVisible()
  await page.waitForTimeout(2000)
  const notice = panel.getByTestId('funding-notice')
  if (await notice.isVisible()) throw new Error(`fund the tester's private balance first: ${await notice.textContent()}`)
  const txBefore = await txCount(page)
  const relaysBefore = relays.length
  await panel.getByTestId('pledge-submit').click()
  await expect(panel.getByTestId('pledge-receipts')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBefore)
  const pledgeSig = relays.at(-1) ?? ''
  // No wallet signature, and the relayed transaction names the Launch, never the wallet.
  expect(await txCount(page)).toBe(txBefore)
  const accounts = await accountsOf(pledgeSig)
  expect(accounts).not.toContain(me)
  expect(accounts).toContain(before.address)
  await expect(panel.getByTestId('pledge-receipts')).toContainText('Not in this transaction')
  await shot(page, 'pledged')

  // The launch's public totals moved by the pledge (the API reads the Launch account).
  await expect
    .poll(async () => {
      const l = await read()
      return BigInt(SIDE === 'no' ? l.pledged_no : l.pledged_yes) - BigInt(SIDE === 'no' ? before.pledged_no : before.pledged_yes)
    }, { timeout: 120_000 })
    .toBeGreaterThan(0n)

  // Portfolio: the launch note (kind 4) is a pledge on its side, withdrawable while the launch funds.
  await nav(page, 'Portfolio')
  const row = page.locator(`[data-testid="launch-position"][data-market="${ID}"]`)
  await expect(row).toContainText(`Pledge on ${label}`, { timeout: 120_000 })
  await expect(row).toHaveAttribute('data-due', 'withdraw', { timeout: 60_000 })
  await shot(page, 'portfolio')

  // The withdrawal, from the row: TURBO_CLAIM on the Launch, proved here and relayed, the wallet not named.
  const withdrawBefore = relays.length
  await row.getByRole('button', { name: 'Withdraw' }).click()
  await expect
    .poll(async () => ((await row.count()) === 0 ? 'gone' : await row.getAttribute('data-due')), { timeout: 300_000 })
    .toMatch(/^(claimed|gone)$/)
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(withdrawBefore)
  expect(await txCount(page)).toBe(txBefore)
  const withdrawal = await accountsOf(relays.at(-1) ?? '')
  expect(withdrawal).not.toContain(me)
  expect(withdrawal).toContain(before.address)
  await shot(page, 'withdrawn')
})
