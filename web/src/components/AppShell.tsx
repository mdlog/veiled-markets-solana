import { BookOpen, LayoutGrid, MoreHorizontal, Radar, ShieldCheck, Wallet as WalletIcon } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { config, CONSTANTS } from '@/config'
import { usePrivateConfig, usePrivateMode } from '@/private/mode'
import { cn } from '@/lib/cn'
import { walletStore } from '@/wallet/store'
import { LogoMark } from './glyphs'
import { SetupBadge } from './primitives'
import { WalletButton } from './WalletButton'

const WalletBridge = lazy(() => import('@/wallet/bridge'))

/** Mounts the wallet adapter after first paint (or at once when someone reaches for Connect). */
function WalletRoot() {
  const [load, setLoad] = useState(false)
  useEffect(() => {
    const off = walletStore.onLoadRequest(() => setLoad(true))
    // Not in the first second: evaluating the adapter (web3.js) is a long task that would hold back the page's
    // largest paint on slow devices. Reaching for Connect loads it at once.
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    const id = window.setTimeout(() => (ric ? ric(() => setLoad(true), { timeout: 3000 }) : setLoad(true)), 1200)
    return () => {
      off()
      clearTimeout(id)
    }
  }, [])
  return load ? (
    <Suspense fallback={null}>
      <WalletBridge />
    </Suspense>
  ) : null
}

const NAV = [
  { to: '/markets', label: 'Markets' },
  { to: '/radar', label: 'Radar' },
  { to: '/portfolio', label: 'Portfolio' },
  { to: '/trust', label: 'Trust' },
  { to: '/docs', label: 'Docs' },
]

function TopBar() {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ink-0/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-page items-center gap-6 px-5 sm:px-8">
        <Link to="/" className="flex items-center gap-2.5 rounded-ctl" aria-label="Veiled Markets home">
          <LogoMark />
          <span className="font-serif text-[1.35rem] leading-none text-ivory">Veiled</span>
        </Link>
        <nav aria-label="Main" className="hidden md:block">
          <ul className="flex items-center gap-1">
            {NAV.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  className={({ isActive }) =>
                    cn('rounded-ctl px-3 py-2 text-body-sm font-medium transition-colors', isActive ? 'text-ivory' : 'text-muted hover:text-ivory')
                  }
                >
                  {({ isActive }) => (
                    <span className="relative">
                      {n.label}
                      {isActive && <span aria-hidden className="absolute -bottom-[21px] left-0 right-0 h-[2px] bg-lamp" />}
                    </span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden rounded-stamp border border-line-strong px-1.5 py-1 font-mono text-tag uppercase text-muted sm:inline-block" title="Solana cluster">
            {config.cluster}
          </span>
          <WalletButton />
        </div>
      </div>
    </header>
  )
}

function Banners() {
  const cfg = usePrivateConfig()
  const mode = usePrivateMode()
  const demo = mode === 'mock' || config.dataSource === 'mock'
  return (
    <>
      {demo && (
        <div className="border-b border-line bg-ink-1">
          <p className="mx-auto max-w-page px-5 py-2 text-caption text-muted sm:px-8">
            <span className="mr-2 font-mono text-tag uppercase text-warn">Demo</span>
            {config.dataSource === 'mock'
              ? 'Markets are demo data shaped like devnet pm-AMM. '
              : `Markets, prices and holders are live ${cfg?.cluster ?? 'devnet'} pm-AMM. The Veiled program is not live here yet, so `}
            {config.dataSource === 'mock' ? 'Private actions' : 'private actions'} run real proofs in your browser against a
            demo pool; nothing is sent to a cluster.{' '}
            <Link to="/trust#limits" className="text-day underline underline-offset-2 hover:decoration-2">
              What this means
            </Link>
          </p>
        </div>
      )}
      {cfg?.depositsPaused && (
        <div role="status" className="border-b border-warn/30 bg-warn/[0.07]">
          <p className="mx-auto max-w-page px-5 py-2 text-body-sm text-ivory sm:px-8">
            <span className="font-semibold text-warn">Deposits are paused.</span> Trades and withdrawals still work; your
            balance is safe and only your wallet can withdraw it.{' '}
            <Link to="/trust#controls" className="text-day underline underline-offset-2 hover:decoration-2">
              Why
            </Link>
          </p>
        </div>
      )}
    </>
  )
}

function Footer() {
  return (
    <footer className="mt-24 border-t border-line pb-24 md:pb-0">
      <div className="mx-auto grid max-w-page gap-8 px-5 py-10 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="space-y-3">
          <div className="flex items-center gap-2.5">
            <LogoMark className="h-6 w-6" />
            <span className="font-serif text-xl text-ivory">Veiled Markets</span>
          </div>
          <p className="max-w-sm text-body-sm text-muted">
            Trade any Solana prediction market without showing your hand. Markets stay public; positions stay yours.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SetupBadge />
            <span className="inline-flex items-center rounded-stamp border border-line-strong px-1.5 py-1 font-mono text-tag uppercase text-muted">Unaudited</span>
          </div>
        </div>
        <nav aria-label="Product">
          <p className="mb-3 font-mono text-tag uppercase text-muted">Product</p>
          <ul className="space-y-2 text-body-sm">
            <li><Link className="text-text hover:text-ivory" to="/markets">Markets</Link></li>
            <li><Link className="text-text hover:text-ivory" to="/radar">Radar</Link></li>
            <li><Link className="text-text hover:text-ivory" to="/portfolio">Portfolio</Link></li>
            <li><Link className="text-text hover:text-ivory" to="/verify">Verify a disclosure</Link></li>
          </ul>
        </nav>
        <nav aria-label="Trust">
          <p className="mb-3 font-mono text-tag uppercase text-muted">Trust</p>
          <ul className="space-y-2 text-body-sm">
            <li><Link className="text-text hover:text-ivory" to="/trust">Trust &amp; Safety</Link></li>
            <li><Link className="text-text hover:text-ivory" to="/docs">How it works</Link></li>
            <li>
              <a className="font-mono text-ledger text-text hover:text-ivory" href={`https://explorer.solana.com/address/${CONSTANTS.veiledProgram}?cluster=devnet`} target="_blank" rel="noreferrer">
                Program {CONSTANTS.veiledProgram.slice(0, 6)}…
              </a>
            </li>
          </ul>
        </nav>
      </div>
    </footer>
  )
}

/** A small disclosure menu (no popper library: it always opens upward from the tab bar). */
function MoreMenu({ className }: { className: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { pathname } = useLocation()
  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div ref={ref} className="relative flex flex-1">
      <button type="button" className={className} aria-expanded={open} aria-controls="more-menu" onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal aria-hidden className="h-5 w-5" strokeWidth={1.75} />
        More
      </button>
      {open && (
        <ul id="more-menu" className="absolute bottom-[calc(100%+8px)] right-2 z-50 w-56 rounded-panel border border-line-strong bg-ink-2 p-1 shadow-dialog">
          {[
            { to: '/trust', label: 'Trust & Safety', icon: ShieldCheck },
            { to: '/verify', label: 'Verify a disclosure', icon: ShieldCheck },
            { to: '/docs', label: 'Docs', icon: BookOpen },
          ].map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link to={to} className="flex h-11 items-center gap-2 rounded-ctl px-3 text-body-sm text-text hover:bg-white/5 hover:text-ivory">
                <Icon aria-hidden className="h-4 w-4" />
                {label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function MobileTabBar() {
  const items = [
    { to: '/markets', label: 'Markets', icon: LayoutGrid },
    { to: '/radar', label: 'Radar', icon: Radar },
    { to: '/portfolio', label: 'Portfolio', icon: WalletIcon },
  ]
  const tab = 'flex h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium'
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-ink-0/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
      <ul className="flex">
        {items.map(({ to, label, icon: Icon }) => (
          <li key={to} className="flex flex-1">
            <NavLink to={to} className={({ isActive }) => cn(tab, isActive ? 'text-lamp' : 'text-muted')}>
              <Icon aria-hidden className="h-5 w-5" strokeWidth={1.75} />
              {label}
            </NavLink>
          </li>
        ))}
        <li className="flex flex-1">
          <MoreMenu className={cn(tab, 'text-muted')} />
        </li>
      </ul>
    </nav>
  )
}

function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (hash) {
      const el = document.getElementById(hash.slice(1))
      if (el) {
        el.scrollIntoView()
        return
      }
    }
    window.scrollTo(0, 0)
  }, [pathname, hash])
  return null
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only z-50 rounded-ctl bg-lamp px-3 py-2 text-ink-0 focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>
      <ScrollToTop />
      <WalletRoot />
      <TopBar />
      <Banners />
      {/* At least a screen tall, so the footer starts below the fold and never jumps as data arrives (CLS). */}
      <main id="main" tabIndex={-1} className="min-h-screen flex-1 focus:outline-none">
        {children}
      </main>
      <Footer />
      <MobileTabBar />
    </div>
  )
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto w-full max-w-page px-5 pt-10 sm:px-8 sm:pt-14', className)}>{children}</div>
}

export function PageHeader({ overline, title, children, actions }: { overline?: ReactNode; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
      <div className="max-w-2xl">
        {overline && <p className="mb-3 font-mono text-tag uppercase text-muted">{overline}</p>}
        <h1 className="font-serif text-display-lg text-ivory">{title}</h1>
        {children && <div className="mt-4 text-body text-text">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}
