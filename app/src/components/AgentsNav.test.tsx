// The top menu's "Agents" entry (8 Dec 2026): it replaced "Leaderboard", which read as a ranking of traders and led to
// a board with few handles yet. It opens /agents (how to run an agent), which carries the same top menu and links the
// board; the board stays at /leaderboard, linked from /agents, the footer and each signed evidence item.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/lib/solana/config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/solana/config')>()
  return { ...real, FEATURES: { ...real.FEATURES, evidence: true } }
})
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

const { DashboardHeader, isNavActive } = await import('./DashboardHeader')
const { Footer } = await import('./Footer')
const { Agents } = await import('../pages/Agents')
const html = (el: JSX.Element, at = '/dashboard') => renderToStaticMarkup(<MemoryRouter initialEntries={[at]}>{el}</MemoryRouter>)
const hrefs = (s: string) => [...s.matchAll(/href="([^"]*)"/g)].map((m) => m[1])
/** The part of a page before its <main>: the header with the top menu. */
const top = (s: string) => s.slice(0, s.indexOf('<main'))

describe('the top menu: Agents, not Leaderboard', () => {
  it('links /agents as "Agents" and no longer links /leaderboard', () => {
    const s = html(<DashboardHeader />)
    expect(hrefs(s)).toContain('/agents')
    expect(hrefs(s)).not.toContain('/leaderboard')
    expect(s).toMatch(/href="\/agents"[^>]*>Agents</)
    expect(s).not.toMatch(/>Leaderboard</)
  })

  it('lights the entry on /agents and on the board it leads to, and nowhere else', () => {
    expect(isNavActive('/agents', '/agents')).toBe(true)
    expect(isNavActive('/agents', '/leaderboard')).toBe(true)
    expect(isNavActive('/agents', '/dashboard')).toBe(false)
    expect(isNavActive('/dashboard', '/leaderboard')).toBe(false)
    expect(isNavActive('/portfolio', '/portfolio')).toBe(true)
  })

  it('the footer still links the board', () => {
    const s = html(<Footer />)
    expect(hrefs(s)).toContain('/leaderboard')
    expect(s).toMatch(/>Agent leaderboard</)
  })
})

describe('/agents: the page the entry opens', () => {
  const s = html(<Agents />, '/agents')

  it('carries the top menu instead of a lone link back to the landing page', () => {
    expect(hrefs(top(s))).toEqual(expect.arrayContaining(['/dashboard', '/portfolio', '/agents']))
    expect(s).not.toContain('Back to Home')
  })

  it('links the board next to its introduction', () => {
    const intro = s.slice(s.indexOf('For agents</h1>'), s.indexOf('Start in one command'))
    expect(intro).toMatch(/href="\/leaderboard"/)
  })
})
