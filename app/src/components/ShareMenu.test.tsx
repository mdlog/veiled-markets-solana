// The Share menu: a button that opens Post on X, Share on Telegram, Copy link and, where the browser has a share sheet,
// More options… The X and Telegram items are links to their share pages, opened in a new tab without an opener.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ShareMenu } from './ShareMenu'

const URL_ = 'https://veiledmarkets.xyz/market/5434802403434267666'
const TEXT = 'Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)? Yes 47.6% on Veiled Markets, private prediction markets on Solana.'
const render = (open = true) => renderToStaticMarkup(<ShareMenu url={URL_} text={TEXT} title="Will ETH-USD close at or above $1,350?" defaultOpen={open} inline />)
const decode = (s: string) => s.replace(/&amp;/g, '&')
const hrefOf = (html: string, testid: string) => {
  const tag = new RegExp(`<a [^>]*data-testid="${testid}"[^>]*>`).exec(html)?.[0] ?? ''
  return { tag, href: decode(/href="([^"]*)"/.exec(tag)?.[1] ?? '') }
}

afterEach(() => vi.unstubAllGlobals())

describe('ShareMenu', () => {
  it('closed: one Share button that says it opens a menu', () => {
    const html = render(false)
    expect(html).toContain('data-testid="share-button"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toMatch(/>Share<\/button>/)
    expect(html).not.toContain('data-testid="share-menu"')
  })

  it('open: a menu of items, X and Telegram as new-tab links without an opener', () => {
    const html = render()
    expect(html).toContain('aria-expanded="true"')
    expect(html).toMatch(/role="menu"[^>]*aria-label="Share this page"|aria-label="Share this page"[^>]*role="menu"/)
    expect(html.match(/role="menuitem"/g)?.length).toBe(3)

    const x = hrefOf(html, 'share-x')
    expect(x.tag).toContain('target="_blank"')
    expect(x.tag).toContain('rel="noopener noreferrer"')
    const xu = new URL(x.href)
    expect(xu.origin + xu.pathname).toBe('https://x.com/intent/post')
    expect(xu.searchParams.get('text')).toBe(TEXT)
    expect(xu.searchParams.get('url')).toBe(URL_)

    const tg = hrefOf(html, 'share-telegram')
    expect(tg.tag).toContain('rel="noopener noreferrer"')
    const tu = new URL(tg.href)
    expect(tu.origin + tu.pathname).toBe('https://t.me/share/url')
    expect(tu.searchParams.get('url')).toBe(URL_)

    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('Post on X (opens in a new tab)')
    expect(text).toContain('Share on Telegram (opens in a new tab)')
    expect(text).toContain('Copy link')
    // No system sheet in this environment, so no item for it.
    expect(text).not.toContain('More options')
  })

  it('More options… where the browser has a share sheet', () => {
    vi.stubGlobal('navigator', { share: () => Promise.resolve() })
    const html = render()
    expect(html).toContain('data-testid="share-more"')
    expect(html).toContain('More options…')
    expect(html.match(/role="menuitem"/g)?.length).toBe(4)
  })

  it('a polite live region for the copy confirmation', () => {
    expect(render(false)).toMatch(/<span role="status" aria-live="polite" class="sr-only"><\/span>/)
  })
})
