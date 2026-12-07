import { useEffect, useState } from 'react'
import { useMarketTx } from './lib/solana/market-tx'
import { Routes, Route, Navigate, useLocation, useNavigationType } from 'react-router-dom'
import { useWallet } from '@/lib/solana/wallet-react'
import { Landing, Dashboard, MyBets, History, Governance, CreateMarketPage, TermsOfService, PrivacyPolicy, RiskDisclosure, CookiesPolicy, HowItWorks, FAQ, Docs, Agents, Leaderboard, BrandKit, BugBounty } from './pages'
import { MarketRoute } from './pages/MarketRoute'
import { Radar } from './pages/Radar'
import { Trust } from './pages/Trust'
import { Standards } from './pages/Standards'
import { Verify } from './pages/Verify'
import { VaultProvider } from './lib/solana/vault'
import { MyParlays } from './pages/MyParlays'
import { VerifyTurbo } from './pages/VerifyTurbo'
import { Turbo } from './pages/Turbo'
import { TurboDetail } from './pages/TurboDetail'
import { Launch } from './pages/Launch'
import { useWalletStore } from './lib/store'
import { initializeMarketIds } from './lib/solana/market-registry-client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { MobileNav } from './components/MobileNav'
import { ParlaySlip } from './components/ParlaySlip'
import { DepositPromptHost } from './components/solana/FundsDialogs'
import { FEATURES } from './lib/solana/config'
import { isFilterNav } from './lib/nav-state'

// Protected Route Component
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { wallet } = useWalletStore()
  const { connected: providerConnected, connecting: providerConnecting } = useWallet()
  const [canRedirect, setCanRedirect] = useState(false)

  const isConnected = wallet.connected || providerConnected

  useEffect(() => {
    if (isConnected || providerConnecting) {
      setCanRedirect(false)
      return
    }

    // Give wallet auto-connect enough time to reconnect before redirecting.
    const timeout = window.setTimeout(() => setCanRedirect(true), 2500)
    return () => window.clearTimeout(timeout)
  }, [isConnected, providerConnecting])

  if (isConnected) {
    return <>{children}</>
  }

  if (!canRedirect) {
    return <div className="min-h-screen bg-surface-950" />
  }

  if (!isConnected) {
    return <Navigate to="/" replace />
  }

  return <>{children}</>
}

// A new page opens at the top, or at the element its #hash names once that has rendered. Back and forward (POP)
// keep the browser's own scroll handling, and so does a filter changed in the URL (lib/nav-state: Portfolio's ?type=).
function ScrollToTop() {
  const { pathname, hash, state } = useLocation()
  const navigationType = useNavigationType()

  useEffect(() => {
    if (navigationType === 'POP' || isFilterNav(state)) return
    if (!hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
      return
    }
    let tries = 0
    const timer = window.setInterval(() => {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)))
      if (target || ++tries > 30) {
        window.clearInterval(timer)
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' })
        else window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
      }
    }, 100)
    return () => window.clearInterval(timer)
  }, [pathname, hash, navigationType])

  return null
}

function App() {
  // Leaving a page that failed (a link, Back, Forward) renders the app again instead of keeping the error screen.
  const { pathname } = useLocation();
  // Initialize market IDs from indexer on app startup
  useEffect(() => {
    initializeMarketIds().catch(console.error);
    // Market pages are addressed by their creating transaction hash; fill in hashes of markets created since last visit.
    useMarketTx.getState().refresh().catch(() => undefined);
  }, []);

  return (
    <ErrorBoundary resetKey={pathname}>
      <VaultProvider>
      <ScrollToTop />
      <Routes>
        {/* Landing Page - shown when not connected */}
        <Route path="/" element={<Landing />} />

        {/* Dashboard - requires wallet connection */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />

        {/* My Bets Page */}
        <Route
          path="/portfolio"
          element={
            <ProtectedRoute>
              <MyBets />
            </ProtectedRoute>
          }
        />

        {/* My Multis (the program's parlays): a venue feature, shown only when FEATURES.parlays is on. The page was
            /my-parlays until 7 Dec 2026; that address still leads here. */}
        {FEATURES.parlays && <Route path="/my-parlays" element={<Navigate to="/my-multis" replace />} />}
        {FEATURES.parlays && (
          <Route
            path="/my-multis"
            element={
              <ProtectedRoute>
                <MyParlays />
              </ProtectedRoute>
            }
          />
        )}

        {/* History Page */}
        <Route
          path="/history"
          element={
            <ProtectedRoute>
              <History />
            </ProtectedRoute>
          }
        />

        {/* Market Detail Page: a pm-AMM address opens PmAmmMarket; a decimal (venue) id opens the NEAR page, which
            shows its own not-found state because the venue is not served yet. */}
        <Route
          path="/market/:marketId"
          element={<MarketRoute />}
        />

        {/* A crowd-seeded launch: its terms, its pledges and the private pledge panel (FEATURES.launches). Public, like a
            market page: reading needs no wallet, pledging unlocks the private balance in the panel. */}
        {FEATURES.launches && <Route path="/launch/:marketId" element={<Launch />} />}

        {/* Radar, Trust and Verify, ported from web/ */}
        {FEATURES.pmamm && <Route path="/radar" element={<Radar />} />}
        <Route path="/trust" element={<Trust />} />
        {/* The market standards: the markets Veiled refuses before they exist */}
        <Route path="/standards" element={<Standards />} />
        <Route path="/verify" element={<Verify />} />

        {/* The Settings page is gone; its private balance panel lives on Portfolio. */}
        <Route path="/settings" element={<Navigate to="/portfolio" replace />} />
        {/* My bets is the Portfolio page (MyBets). */}
        <Route path="/my-bets" element={<Navigate to="/portfolio" replace />} />

        {/* Governance Page — accessible without wallet for viewing. The committee's dispute desk: the route renders only
            when FEATURES.governance is on (it needs FEATURES.committee; hidden in releases since 5 Dec 2026). */}
        {FEATURES.governance && (
          <Route
            path="/governance"
            element={
              <Governance />
            }
          />
        )}

        {/* Create Market Page: a venue feature, shown only when FEATURES.create is on */}
        {FEATURES.create && (
          <Route
            path="/create"
            element={
              <ProtectedRoute>
                <CreateMarketPage />
              </ProtectedRoute>
            }
          />
        )}

        {/* Resource Pages */}
        <Route path="/how-it-works" element={<HowItWorks />} />
        <Route path="/faq" element={<FAQ />} />
        {/* Docs — new comprehensive page (replaces /api-docs). /api-docs
            still redirects here so existing links keep working. */}
        <Route path="/docs" element={<Docs />} />
        <Route path="/agents" element={<Agents />} />
        {/* The agents' record (handles and declared models): a page of its own, not part of /agents. */}
        <Route path="/leaderboard" element={<Leaderboard />} />
        <Route path="/api-docs" element={<Navigate to="/docs" replace />} />
        <Route path="/brand-kit" element={<BrandKit />} />
        <Route path="/bug-bounty" element={<BugBounty />} />

        {/* Veiled Turbo — rolling market detail + index + verify: a venue feature (FEATURES.turbo) */}
        {FEATURES.turbo && <Route path="/turbo" element={<Turbo />} />}
        {FEATURES.turbo && <Route path="/turbo/:symbol" element={<TurboDetail />} />}
        {FEATURES.turbo && <Route path="/verify/turbo/:marketId" element={<VerifyTurbo />} />}

        {/* Legal Pages */}
        <Route path="/terms" element={<TermsOfService />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/risk-disclosure" element={<RiskDisclosure />} />
        <Route path="/cookies" element={<CookiesPolicy />} />

        {/* Catch all - redirect to landing */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {/* Parlay Slip — floating overlay */}
      {FEATURES.parlays && <ParlaySlip />}

      {/* "Deposit X USDC privately first": the Deposit dialog a trade ticket opens, prefilled */}
      <DepositPromptHost />

      {/* Mobile bottom navigation — hidden on md+ */}
      <MobileNav />
      </VaultProvider>
    </ErrorBoundary>
  )
}

export default App
