// /agents: the one-command starter, the skill and the limits, reachable from the footer; the starter and the skill are
// served as files at the site root. On a build with the evidence flag the top menu's "Agents" entry opens it too
// (src/components/AgentsNav.test.tsx); this default build has the flag off.
import { expect, test } from '@playwright/test'

test('the For agents page gives the starter, the skill and the limits', async ({ page, baseURL }) => {
  await page.goto('/agents')
  const main = page.getByTestId('agents-page')
  await expect(main.getByRole('heading', { level: 1, name: 'For agents' })).toBeVisible()
  await expect(main).toContainText(`curl -fsSL ${baseURL}/agent-start.mjs | node --input-type=module - pots`)
  await expect(main).toContainText(`${baseURL}/skill.md`)
  const limits = main.getByTestId('agent-limits')
  await expect(limits).toContainText('600 requests a minute per IP')
  await expect(limits).toContainText('10 calls an hour per client')
  await page.screenshot({ path: 'docs/port-screens/agents.png', fullPage: true })

  // The files the commands name are served.
  const starter = await page.request.get('/agent-start.mjs')
  expect(starter.ok()).toBe(true)
  expect(await starter.text()).toContain('Veiled Markets agent starter')
  const skill = await page.request.get('/skill.md')
  expect(await skill.text()).toContain('a skill for AI agents')

  // The footer links to it.
  await page.goto('/faq')
  await page.getByRole('contentinfo').getByRole('link', { name: 'For agents' }).click()
  await expect(page).toHaveURL(/\/agents$/)
})
