// The navigation state of a filter change kept in the URL (Portfolio's ?type=): the same page, in the same place. The
// app's ScrollToTop (App.tsx) leaves the scroll where it is for it, and Portfolio does not take it for a visit to
// #claimable (which opens its Claimable tab), since the filter keeps the URL's hash.
export const FILTER_NAV = { filterOnly: true } as const

export const isFilterNav = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { filterOnly?: unknown }).filterOnly === true
