/**
 * Opt-in: turbo through the UI against the live devnet deployment (veiled_venue's keeper rounds, the relayer, the
 * indexer and the services API), mirroring venue-devnet.spec.ts. Not part of `npm run e2e`, and skipped unless both
 * variables are set.
 *
 *   TURBO_DEVNET_URL=http://127.0.0.1:8799 TURBO_DEVNET_KEY=/path/to/devnet-web-tester.json \
 *     npx playwright test turbo-devnet --project=desktop --workers=1
 *
 * TURBO_DEVNET_URL is a preview built with VITE_FEATURES=turbo (and parlays, if the same preview serves
 * parlay-devnet). The tester's key is read from TURBO_DEVNET_KEY at test time and stays in this Node process (see
 * devnet-wallet.ts); it is never printed or written anywhere. The tester needs at least TURBO_DEVNET_AMOUNT private
 * USDC (default 1): this spec does not deposit (devnet.spec.ts does), and a short balance fails with the ticket's words.
 *
 * TURBO_BET (12) must not ask the wallet to sign, and its relayed transaction must not name the wallet. With
 * TURBO_DEVNET_SETTLE=1 the spec also waits for the round to settle (the keeper, or anyone, within its window), and
 * the stake's row in Portfolio's private positions says what is due ("Won: claim …", "Refunded: claim the stake
 * back …") and claims it there, privately (TURBO_CLAIM 13): no wallet signature, the wallet not named.
 *
 * Most devnet rounds have no bets. The keeper settles them all the same, and the program then marks a round with no
 * stake on the winning side `cancelled` (every stake refunds, settle_round in turbo/instructions.rs), so History
 * lists settled rounds of both kinds, the refunded ones labelled "No winning stake · refunded". A lone tester's bet
 * therefore wins (its side closed ahead) or is refunded; it cannot lose.
 */
import { readFileSync } from 'node:fs'
import { Keypair } from '@solana/web3.js'
import { expect, test, type Page } from '@playwright/test'
import type { TurboRound } from '@veiled/sdk/api/types'
import { nav } from './wallet'
import { accountsOf, collectRelays, connectDevnet, goInApp, installDevnetWallet, txCount } from './devnet-wallet'

const URL_ = process.env.TURBO_DEVNET_URL
const KEY = process.env.TURBO_DEVNET_KEY
const SYMBOL = process.env.TURBO_DEVNET_SYMBOL ?? 'SOL'
const AMOUNT = process.env.TURBO_DEVNET_AMOUNT ?? '1'
const SETTLE = !!process.env.TURBO_DEVNET_SETTLE
/** Seconds the bet needs before the betting deadline: the proof is made in this browser, then relayed. */
const MARGIN = Number(process.env.TURBO_DEVNET_MARGIN ?? 150)
const SHOTS = new URL('../../docs/port-screens/', import.meta.url)
const NAMES: Record<string, string> = { SOL: 'Solana', BTC: 'Bitcoin' }

test.skip(!URL_ || !KEY, 'set TURBO_DEVNET_URL and TURBO_DEVNET_KEY to run turbo against devnet')
test.use({ baseURL: URL_, actionTimeout: 90_000 })

const shot = (page: Page, name: string) => page.screenshot({ path: new URL(`turbo-devnet-${name}.png`, SHOTS).pathname })
const now = () => Math.floor(Date.now() / 1000)

/** The newest /v1/venue/rounds answer this page read for the symbol. */
function watchRounds(page: Page): { latest: TurboRound[] } {
  const seen = { latest: [] as TurboRound[] }
  page.on('response', async (r) => {
    if (r.request().method() !== 'GET' || !/\/v1\/venue\/rounds\?/.test(r.url()) || !r.url().includes(`symbol=${SYMBOL}`)) return
    const j = (await r.json().catch(() => null)) as { rounds?: TurboRound[] } | null
    if (j?.rounds?.length) seen.latest = j.rounds
  })
  return seen
}

/** Opens /turbo/<symbol> on a round that takes bets for at least MARGIN more seconds (waiting for the next if not). */
async function openBettableRound(page: Page, rounds: { latest: TurboRound[] }): Promise<TurboRound> {
  for (let i = 0; i < 4; i++) {
    await nav(page, 'Portfolio')
    await goInApp(page, `/turbo/${SYMBOL}`)
    await expect(page.getByRole('button', { name: /Yes Up/ })).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => rounds.latest.length, { timeout: 30_000 }).toBeGreaterThan(0)
    const live = rounds.latest.find((r) => r.status === 'active' && r.open_ts <= now() && now() < r.close_ts)
    if (live && live.betting_deadline - now() >= MARGIN) return live
    // Wait for the keeper's next round (it opens one right after the close).
    const wait = live ? live.close_ts - now() + 20 : 30
    await nav(page, 'Portfolio')
    await page.waitForTimeout(wait * 1000)
  }
  throw new Error(`no ${SYMBOL} round took bets for ${MARGIN} s more: is the keeper running?`)
}

test('live devnet turbo: a private bet on a keeper round, the stake in Portfolio, and a settled round verified', async ({ page }) => {
  test.setTimeout(1_500_000)
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY ?? '', 'utf8')) as number[]))
  const me = kp.publicKey.toBase58()
  const relays = collectRelays(page)
  const rounds = watchRounds(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await installDevnetWallet(page, kp)
  await connectDevnet(page)
  await page.getByRole('button', { name: 'Unlock private balance' }).click()
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible({ timeout: 60_000 })

  // The board reads /v1/venue/rounds: one live round per feed.
  await goInApp(page, '/turbo')
  await expect(page.getByRole('heading', { name: 'Veiled Turbo' })).toBeVisible()
  await expect(page.getByText(/[1-9]\d* (?:active|open)\b/)).toBeVisible({ timeout: 60_000 })
  await shot(page, 'board')

  // TURBO_BET: proven here, signed by the relayer.
  const round = await openBettableRound(page, rounds)
  const txBefore = await txCount(page)
  await page.getByRole('button', { name: /Yes Up/ }).click()
  await page.getByLabel('Amount (USDC)').fill(AMOUNT)
  const notice = page.getByTestId('funding-notice')
  await page.waitForTimeout(2000)
  if (await notice.isVisible()) throw new Error(`fund the tester's private balance first: ${await notice.textContent()}`)
  await page.getByRole('button', { name: 'Bet UP privately' }).click()
  await expect(page.getByText('Submitted:')).toBeVisible({ timeout: 300_000 })
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(0)
  const betSig = relays.at(-1) ?? ''
  expect(await txCount(page)).toBe(txBefore)
  const accounts = await accountsOf(betSig)
  expect(accounts).not.toContain(me)
  expect(accounts).toContain(round.round)
  await shot(page, 'bet')

  // The stake note (kind 4) is an Up or Down bet in Portfolio.
  await nav(page, 'Portfolio')
  await expect(page.locator(`[data-testid="turbo-position"][data-round="${round.round}"]`)).toContainText(`${NAMES[SYMBOL] ?? SYMBOL} Up or Down`, { timeout: 60_000 })

  // VerifyTurbo: a settled round's prices, read on chain from its price account (Chainlink; Pyth before 6 Dec 2026), with both links. The
  // newest settled round (History polls every 30 s), with a bet or not.
  await goInApp(page, `/turbo/${SYMBOL}`)
  await page.getByRole('button', { name: 'History' }).first().click()
  const verify = page.locator('a[href^="/verify/turbo/"]').first()
  await expect(verify).toBeVisible({ timeout: 90_000 })
  await goInApp(page, (await verify.getAttribute('href'))!)
  await expect(page.getByText('Verify Turbo Market')).toBeVisible()
  await expect(page.getByText(new RegExp(`resolve · ${SYMBOL}`, 'i')).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('link', { name: /^(Chainlink feed|Pyth price) account$/ }).first()).toHaveAttribute('href', new RegExp(round.price_account))
  await shot(page, 'verify')

  if (!SETTLE) return
  // After the close and its settle window (the keeper settles within it; an unsettled round is cancelled after it).
  await page.waitForTimeout(Math.max(0, round.close_ts + round.close_window + 15 - now()) * 1000)
  // The tester's own round on VerifyTurbo: settled, and either paid UP/DOWN or refunded (no stake on the winner).
  await goInApp(page, `/verify/turbo/${round.round}`)
  await expect(page.getByText(new RegExp(`(resolve|cancel) · ${SYMBOL}`, 'i')).first()).toBeVisible({ timeout: 120_000 })
  await shot(page, 'verify-own')

  // Portfolio's private positions: the stake's row says what is due and claims it right there, privately (TURBO_CLAIM
  // 13, proved here and relayed). The row reads the round every 20 s until it is settled.
  await nav(page, 'Portfolio')
  const row = page.locator(`[data-testid="turbo-position"][data-round="${round.round}"]`)
  await expect(row).toHaveAttribute('data-state', /^(won|refund|lost)$/, { timeout: 180_000 })
  const state = await row.getAttribute('data-state')
  if (state === 'lost') {
    // A lone tester cannot lose (see the header); with other bettors on the round it can.
    await expect(row).toContainText('Lost: this side pays nothing.')
    return
  }
  await expect(row).toContainText(state === 'won' ? 'Won: claim' : 'Refunded: claim the stake back')
  await shot(page, 'due')
  const relaysBefore = relays.length
  await row.getByRole('button', { name: /^Claim/ }).click()
  // Claimed: the row says so, or it is gone once the vault's rescan sees the spent note.
  await expect
    .poll(async () => ((await row.count()) === 0 ? 'gone' : await row.getAttribute('data-state')), { timeout: 300_000 })
    .toMatch(/^(claimed|gone)$/)
  await expect.poll(() => relays.length, { timeout: 60_000 }).toBeGreaterThan(relaysBefore)
  expect(await txCount(page)).toBe(txBefore)
  expect(await accountsOf(relays.at(-1) ?? '')).not.toContain(me)
  await shot(page, 'claim')
})
