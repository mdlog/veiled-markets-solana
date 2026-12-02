import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Component, lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppShell, Page } from '@/components/AppShell'
import { Button, Notice, Skeleton } from '@/components/primitives'
import { DataError } from '@/data/types'
import { VaultProvider } from '@/private/vault'
import Landing from '@/pages/Landing'
// The two entry pages ship in the main chunk: their headers paint without waiting for another request.
import Markets from '@/pages/Markets'

const MarketDetail = lazy(() => import('@/pages/MarketDetail'))
const Portfolio = lazy(() => import('@/pages/Portfolio'))
const Radar = lazy(() => import('@/pages/Radar'))
const Trust = lazy(() => import('@/pages/Trust'))
const Verify = lazy(() => import('@/pages/Verify'))
const Docs = lazy(() => import('@/pages/Docs'))
const NotFound = lazy(() => import('@/pages/NotFound'))

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // A rate limit or a 404 does not get better by hammering it.
      retry: (n, e) => n < 2 && !(e instanceof DataError && (e.code === 'not-found' || e.code === 'rate-limited')),
    },
  },
})

class RouteBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  override render() {
    if (!this.state.error) return this.props.children
    return (
      <Page>
        <Notice
          tone="error"
          title="This page failed to load."
          detail={this.state.error.message}
          action={<Button size="sm" onClick={() => window.location.reload()}>Reload</Button>}
        >
          A new version may have been deployed, or the connection dropped. Reloading usually fixes it.
        </Notice>
      </Page>
    )
  }
}

function PageFallback() {
  return (
    <Page>
      <div aria-busy aria-label="Loading page" className="space-y-4">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-12 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    </Page>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <VaultProvider>
          <AppShell>
            <RouteBoundary>
              <Suspense fallback={<PageFallback />}>
                <Routes>
                  <Route path="/" element={<Landing />} />
                  <Route path="/markets" element={<Markets />} />
                  <Route path="/markets/:address" element={<MarketDetail />} />
                  <Route path="/portfolio" element={<Portfolio />} />
                  <Route path="/radar" element={<Radar />} />
                  <Route path="/trust" element={<Trust />} />
                  <Route path="/verify" element={<Verify />} />
                  <Route path="/docs" element={<Docs />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
            </RouteBoundary>
          </AppShell>
        </VaultProvider>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
