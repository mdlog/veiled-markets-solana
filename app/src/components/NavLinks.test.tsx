// Trust (/trust) and Verify (/verify) are not in the app's top menu since 7 Dec 2026: the pages stay, and the footer
// links them ("Trust & Safety", "Verify a disclosure"), as does the landing page's footer.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/lib/solana/wallet-react', () => ({ useWallet: () => ({ disconnect: async () => {}, wallet: null }) }))
vi.mock('@/lib/solana/vault', () => ({ useVault: () => ({ status: 'locked' }) }))
vi.mock('@/lib/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/store')>()),
  useWalletStore: () => ({
    wallet: { connected: false, connecting: false, address: null, balance: { public: 0n, private: 0n } },
    refreshBalance: async () => {},
    balanceStatus: 'idle',
    balanceError: null,
    lastBalanceRefreshAt: null,
  }),
}))
vi.mock('./NotificationBell', () => ({ NotificationBell: () => null }))

const { DashboardHeader } = await import('./DashboardHeader')
const { Footer } = await import('./Footer')
const { LandingFooter } = await import('./landing/LandingFooter')
const html = (el: JSX.Element) => renderToStaticMarkup(<MemoryRouter initialEntries={['/dashboard']}>{el}</MemoryRouter>)
const hrefs = (s: string) => [...s.matchAll(/href="([^"]*)"/g)].map((m) => m[1])

describe('Trust and Verify: in the footer, not the top menu', () => {
  it('the top menu keeps Markets and Portfolio, without /trust or /verify', () => {
    const links = hrefs(html(<DashboardHeader />))
    expect(links).toContain('/dashboard')
    expect(links).toContain('/portfolio')
    expect(links).not.toContain('/trust')
    expect(links).not.toContain('/verify')
  })

  it('the app footer and the landing footer link both pages', () => {
    for (const s of [html(<Footer />), html(<LandingFooter />)]) {
      expect(hrefs(s)).toEqual(expect.arrayContaining(['/trust', '/verify']))
    }
    expect(html(<Footer />)).toMatch(/>Trust &amp; Safety</)
    expect(html(<Footer />)).toMatch(/>Verify a disclosure</)
  })
})
