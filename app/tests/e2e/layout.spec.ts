// The page body lines up with the header: Portfolio, Trust and Verify use the header's own content width and padding
// (lib/layout.ts PAGE_CONTAINER), so the logo and the page's first column start on the same line.
import { connect, expect, installWallet, nav, test } from './wallet'
import type { Page } from '@playwright/test'

/** The content box (inside the padding) of an element: its left and right edges in px. */
async function contentEdges(page: Page, testId: string): Promise<[number, number]> {
  const el = page.getByTestId(testId).first()
  await expect(el).toBeVisible()
  return el.evaluate((d) => {
    const s = getComputedStyle(d)
    const b = d.getBoundingClientRect()
    return [Math.round(b.left + parseFloat(s.paddingLeft)), Math.round(b.right - parseFloat(s.paddingRight))] as [number, number]
  })
}

for (const width of [1920, 1360, 390]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } })

    for (const path of ['/trust', '/verify']) {
      test(`${path} lines up with the header`, async ({ page }) => {
        await page.goto(path)
        expect(await contentEdges(page, 'page-body')).toEqual(await contentEdges(page, 'app-header-inner'))
      })
    }

    test('/portfolio lines up with the header', async ({ page }) => {
      await installWallet(page)
      await page.goto('/')
      await connect(page)
      await nav(page, 'Portfolio')
      await expect(page).toHaveURL(/\/portfolio/)
      expect(await contentEdges(page, 'page-body')).toEqual(await contentEdges(page, 'app-header-inner'))
    })
  })
}
