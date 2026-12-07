/**
 * A preview of the app built with venue flags on, for the specs of features the default build leaves off (turbo,
 * parlays). Call `useFlagPreview` at the top of a spec: beforeAll builds the app with VITE_FEATURES into its own
 * output folder and serves it on its own port, afterAll stops that server (its process group, nothing else). Set
 * `externalEnv` in the environment to run the spec against a preview that is already up.
 *
 * Same steps as venue-flow.spec.ts (which keeps its own copy).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, test } from './wallet'

const APP = fileURLToPath(new URL('../..', import.meta.url))
export const SHOTS = fileURLToPath(new URL('../../docs/port-screens/', import.meta.url))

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

export function useFlagPreview(o: { flags: string; port: number; outDir: string; externalEnv: string }) {
  const external = process.env[o.externalEnv]
  let server: ChildProcess | null = null
  test.describe.configure({ mode: 'serial' })
  // An action that cannot happen fails within a minute instead of waiting out the whole test.
  test.use({ baseURL: external ?? `http://localhost:${o.port}`, actionTimeout: 60_000 })

  test.beforeAll(async () => {
    if (external) return
    test.setTimeout(300_000)
    // As `npm run build` (prebuild): the proving artifacts into public/zk, which the build copies to its output.
    await run('node', ['scripts/copy-zk.mjs'], {})
    await run('npx', ['vite', 'build', '--config', 'vite.config.ts', '--outDir', o.outDir, '--emptyOutDir'], { VITE_FEATURES: o.flags })
    server = spawn('npx', ['vite', 'preview', '--config', 'vite.config.ts', '--outDir', o.outDir, '--port', String(o.port), '--strictPort'], {
      cwd: APP,
      stdio: 'ignore',
      detached: true,
    })
    await waitForServer(`http://localhost:${o.port}/`, 60_000)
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
}

/** How many times the test wallet has been asked to sign (wallet.ts counts every request). */
export const signCount = (page: Page) => page.evaluate(() => (window as unknown as { __signCount: number }).__signCount)

/**
 * Goes to an app path without a reload, as a link would: a reload would drop `?source=mock` (read once, at load) and
 * lock the private balance, whose keys live in this tab's memory only.
 */
export async function goInApp(page: Page, path: string) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[?]/g, '\\?')}$`))
}

/**
 * Deposits through the Deposit dialog that is open, then leaves it. The deposit is the one wallet-signed step. A dialog
 * a trade ticket opened ("Deposit X USDC privately first") comes prefilled and ends with "Back to your trade".
 */
export async function depositInDialog(page: Page, o: { amount?: string; prompted?: boolean } = {}) {
  const dialog = page.getByRole('dialog', { name: 'Deposit USDC' })
  await expect(dialog).toBeVisible()
  if (o.amount) await dialog.getByLabel('Amount').fill(o.amount)
  await dialog.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'What the chain shows' })).toBeVisible({ timeout: 60_000 })
  // Finished: every step is green (the last, Confirming, included), the balance shows the new note, and the Deposit
  // button has become the way out.
  await expect(dialog.locator('[data-step="confirm"]')).toHaveAttribute('data-reached', 'true')
  await expect(dialog.getByTestId('balance-update')).toContainText('Private balance:', { timeout: 60_000 })
  // The next private action should not follow the deposit at once: the dialog says so before the way out.
  await expect(dialog.getByText('Wait before your first private action')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Deposit', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: o.prompted ? 'Back to your trade' : 'Done', exact: true }).click()
  await expect(dialog).toBeHidden()
}
