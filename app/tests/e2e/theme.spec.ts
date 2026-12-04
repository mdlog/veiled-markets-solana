// The two themes: light by default, a top-bar button switches to dark, and the choice survives a reload.
import { expect, test } from '@playwright/test'
import { connect, installWallet } from './wallet'

const themeOf = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'))
const bodyBackground = (page: import('@playwright/test').Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor)

test('light by default; the top-bar button switches to dark and back, and the choice is kept', async ({ page }) => {
  await installWallet(page)
  await page.goto('/?source=mock')
  expect(await themeOf(page)).toBe('light')
  await connect(page)
  expect(await themeOf(page)).toBe('light')
  expect(await bodyBackground(page)).toBe('rgb(244, 245, 247)')

  await page.getByRole('button', { name: 'Switch to dark theme' }).click()
  expect(await themeOf(page)).toBe('dark')
  expect(await bodyBackground(page)).toBe('rgb(11, 13, 18)')

  // theme-init.js applies the saved choice before the app loads.
  await page.reload()
  expect(await themeOf(page)).toBe('dark')

  await page.goto('/dashboard?source=mock')
  await page.getByRole('button', { name: 'Switch to light theme' }).click()
  expect(await themeOf(page)).toBe('light')
  await page.reload()
  expect(await themeOf(page)).toBe('light')
})

test('a visitor whose browser kept the old forced dark setting gets the light default', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('veiled-markets-ui', JSON.stringify({ state: { theme: 'dark', sidebarOpen: true }, version: 0 }))
  })
  await page.goto('/?source=mock')
  expect(await themeOf(page)).toBe('light')
})
