/** How many markets the dashboard list shows at first, and how many each page loaded adds (three grid rows on desktop). */
export const MARKETS_PER_PAGE = 12

/** How long the "Loading more markets" row shows before the next page appears. */
export const LOAD_MORE_DELAY_MS = 600

/** The markets shown once `pages` pages are loaded, and how many are left after them. */
export function marketPage<T>(markets: readonly T[], pages: number): { shown: T[]; remaining: number } {
  const shown = markets.slice(0, Math.max(1, pages) * MARKETS_PER_PAGE)
  return { shown, remaining: markets.length - shown.length }
}

/**
 * Loads the next page in two steps: `onLoading(true)` at once (the list shows its loading row), then after `delay`
 * `onPage()` and `onLoading(false)`. A request while a page is loading is ignored, so one scroll adds one page.
 */
export function createPageLoader(o: { onLoading: (loading: boolean) => void; onPage: () => void; delay?: number }) {
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    request() {
      if (timer) return
      o.onLoading(true)
      timer = setTimeout(() => {
        timer = null
        o.onPage()
        o.onLoading(false)
      }, o.delay ?? LOAD_MORE_DELAY_MS)
    },
    cancel() {
      if (!timer) return
      clearTimeout(timer)
      timer = null
      o.onLoading(false)
    },
  }
}
