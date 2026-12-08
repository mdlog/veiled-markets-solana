// The owner asked for room between the coin logos at the top of the Turbo chart (the dashboard hero's coin switcher)
// and the countdown: they sat 16 px apart and read as one cluster. A thin divider with a wider gap on each side now
// separates them; a page without the switcher (the Turbo page) keeps its header as it was.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

vi.hoisted(() => {
  const data = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as Storage
})

// The header is under test, not the private balance: a locked vault.
vi.mock('@/lib/solana/vault', () => ({ useVault: () => ({ status: 'locked', snapshot: null }) }))

import { TurboMarketPanel } from './TurboMarketPanel'

const render = (accessory?: boolean, status: 'active' | 'resolved' = 'active') =>
  renderToStaticMarkup(
    <MemoryRouter>
      <TurboMarketPanel
        marketId="round-1"
        symbol="SOL"
        baselinePrice={60}
        deadlineMs={Date.now() + 125_000}
        status={status}
        winningOutcome="UP"
        hideBetUI
        headerAccessory={accessory ? <div data-testid="coin-switch" /> : undefined}
      />
    </MemoryRouter>,
  )

describe('Turbo chart header', () => {
  it('puts a divider between the coin switcher and the countdown', () => {
    const html = render(true)
    const sw = html.indexOf('data-testid="coin-switch"')
    const divider = html.indexOf('data-testid="turbo-header-divider"')
    const timer = html.indexOf('MIN</span>')
    expect(sw).toBeGreaterThan(-1)
    expect(timer).toBeGreaterThan(-1)
    expect(divider).toBeGreaterThan(sw)
    expect(divider).toBeLessThan(timer)
  })

  it('draws no divider without a coin switcher', () => {
    expect(render(false)).not.toContain('turbo-header-divider')
  })

  it('draws no divider once the round has no countdown', () => {
    expect(render(true, 'resolved')).not.toContain('turbo-header-divider')
  })
})
