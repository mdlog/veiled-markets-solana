// The dashboard hero's coin switcher: one button per turbo coin showing the coin's own logo (no ticker text, no dot),
// the shown coin pressed and ringed, a coin without an open round saying so in its tooltip.
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { HeroCoinSwitch } from './DashboardHero'
import { SYMBOL_LOGOS } from './TurboMarketPanel'

const render = (active: string, open: (s: string) => boolean = () => true) =>
  renderToStaticMarkup(<HeroCoinSwitch symbols={['SOL', 'BTC', 'ETH', 'LINK']} active={active} open={open} onPick={() => undefined} />)

describe('HeroCoinSwitch', () => {
  it('shows each coin by its logo, in order, with its name for screen readers', () => {
    const html = render('BTC')
    expect([...html.matchAll(/data-symbol="(\w+)"/g)].map((m) => m[1])).toEqual(['SOL', 'BTC', 'ETH', 'LINK'])
    for (const s of ['SOL', 'BTC', 'ETH', 'LINK']) expect(html).toContain(`src="${SYMBOL_LOGOS[s]}"`)
    expect([...html.matchAll(/aria-label="(\w+)"/g)].map((m) => m[1])).toEqual(['Solana', 'Bitcoin', 'Ethereum', 'Chainlink'])
    // No ticker text and no status dot: the buttons hold only the logos.
    expect(html.replace(/<[^>]+>/g, '')).toBe('')
  })

  it('presses the coin shown', () => {
    const html = render('LINK')
    expect([...html.matchAll(/data-symbol="(\w+)"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-symbol="(\w+)"/g)].map((m) => m[1] ?? m[2])).toEqual(['LINK'])
    expect((html.match(/aria-pressed="false"/g) ?? []).length).toBe(3)
  })

  it('says in the tooltip when a coin has no round open', () => {
    const html = render('SOL', (s) => s !== 'ETH')
    expect(html).toContain('title="Ethereum: no round open right now"')
    expect(html).toContain('title="Solana"')
  })
})
