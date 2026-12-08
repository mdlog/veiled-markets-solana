/** How many markets the dashboard list shows at first, and how many each "Load more" adds. */
export const MARKETS_PER_PAGE = 1

/** The markets shown once `pages` pages are loaded, and how many are left after them. */
export function marketPage<T>(markets: readonly T[], pages: number): { shown: T[]; remaining: number } {
  const shown = markets.slice(0, Math.max(1, pages) * MARKETS_PER_PAGE)
  return { shown, remaining: markets.length - shown.length }
}
