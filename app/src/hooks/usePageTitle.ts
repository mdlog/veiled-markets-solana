// The browser tab's title for a page with its own subject (a market's question, a launch's, a turbo symbol): set once
// the subject is known, back to the site's title when the page is left. serve-web.mjs writes the same title into the
// HTML of a market, launch or turbo link (its link card), and the app set no title before, so without this a page
// reached from such a link would keep the question in the tab after moving on.
import { useEffect } from 'react'

export const SITE_TITLE = 'Veiled Markets | Private prediction markets on Solana'

/**
 * "<subject> | Veiled Markets" while mounted, once `subject` is known (until then the title is left as it is); the
 * site's title after. `enabled: false` leaves the title to another component (a page that renders another page).
 */
export function usePageTitle(subject: string | null | undefined, enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const s = subject?.replace(/\s+/g, ' ').trim()
    if (s) document.title = `${s} | Veiled Markets`
    return () => {
      document.title = SITE_TITLE
    }
  }, [subject, enabled])
}
