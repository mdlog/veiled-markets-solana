// The two themes: light by default, a top-bar button switches to dark (in the app and on the landing page), and the
// choice survives a reload.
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

test('the landing page follows the theme: light by default, and its own switch turns it dark', async ({ page }) => {
  await page.goto('/?source=mock')
  const landing = page.locator('.vl').first()
  const background = () => landing.evaluate((el) => getComputedStyle(el).backgroundColor)
  const headline = () => page.locator('#hero-title').evaluate((el) => getComputedStyle(el).color)
  expect(await themeOf(page)).toBe('light')
  expect(await background()).toBe('rgb(244, 245, 247)')
  expect(await headline()).toBe('rgb(21, 23, 28)')

  await page.getByRole('banner').getByRole('button', { name: 'Switch to dark theme' }).click()
  expect(await themeOf(page)).toBe('dark')
  // The page as it was designed.
  expect(await background()).toBe('rgb(7, 8, 11)')
  expect(await headline()).toBe('rgb(243, 239, 230)')

  await page.reload()
  expect(await background()).toBe('rgb(7, 8, 11)')
})

test('a visitor whose browser kept the old forced dark setting gets the light default', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('veiled-markets-ui', JSON.stringify({ state: { theme: 'dark', sidebarOpen: true }, version: 0 }))
  })
  await page.goto('/?source=mock')
  expect(await themeOf(page)).toBe('light')
})
