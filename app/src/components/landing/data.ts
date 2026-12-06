// Live data for the landing page: the pm-AMM markets from the services API, Turbo rounds and their Chainlink feed prices from the
// services API (/v1/venue/rounds, /v1/venue/turbo/feeds; FEATURES.turbo), and a few protocol facts read from chain. Every number shown on the landing page comes from here or is a fixed protocol fact.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useWallet } from '@/lib/solana/wallet-react'
import { useWalletModal } from '@/lib/solana/wallet-react-ui'
import { useWalletStore, type Market } from '@/lib/store'
import { useRealMarketsStore } from '@/lib/market-store'
import { dataSource } from '@/lib/solana'
import { treeRoot } from '@/lib/solana/tree-root'
import { accountUrl, RELAYER_ACCOUNT, SWAP_FEE_BPS, VEILED_CONTRACT } from '@/lib/solana/config'
import { currentTurboRound, readTurboPrice } from '@/lib/solana/turbo'

export const ORACLE_ACCOUNT = RELAYER_ACCOUNT
export const GITHUB_URL = 'https://github.com/mdlog/veiled-markets-solana'
export const LINKS = {
  contract: accountUrl(VEILED_CONTRACT),
  relayer: accountUrl(RELAYER_ACCOUNT),
  oracle: accountUrl(ORACLE_ACCOUNT),
  /** Turbo has no operator audit log on Solana: each round's two prices are on /verify/turbo/:round. */
  auditLog: '/turbo',
  github: GITHUB_URL,
}

/** "Launch app": opens the Solana wallet selector; once a wallet is connected the app takes over at /dashboard. */
export function useLaunchApp() {
  const navigate = useNavigate()
  const { wallet } = useWalletStore()
  const { connected: providerConnected, connecting } = useWallet() as { connected?: boolean; connecting?: boolean }
  const { setVisible } = useWalletModal()
  const [error, setError] = useState<string | null>(null)
  const isConnected = wallet.connected || !!providerConnected

  useEffect(() => {
    if (isConnected) {
      setVisible(false)
      navigate('/dashboard')
    }
  }, [isConnected, navigate, setVisible])

  const launch = useCallback(() => {
    setError(null)
    try {
      setVisible(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the wallet selector')
    }
  }, [setVisible])

  return { launch, connecting: !!connecting, error, isConnected }
}

export type LaunchApp = ReturnType<typeof useLaunchApp>

/** Open markets, busiest first. */
export function useLiveMarkets() {
  const { markets, fetchMarkets, isLoading, error } = useRealMarketsStore()

  useEffect(() => {
    if (markets.length === 0) void fetchMarkets()
  }, [markets.length, fetchMarkets])

  const open = useMemo(
    () =>
      markets
        .filter((m: Market) => m.status === 1 && m.timeRemaining !== 'Ended')
        .sort((a: Market, b: Market) => (b.totalVolume > a.totalVolume ? 1 : b.totalVolume < a.totalVolume ? -1 : 0)),
    [markets],
  )

  return {
    markets: open,
    loading: isLoading && markets.length === 0,
    failed: !!error && markets.length === 0,
    retry: fetchMarkets,
  }
}

/** The symbols devnet's keeper runs rounds for (veiled_venue TurboFeed on Chainlink: SOL/USD, BTC/USD, ETH/USD, LINK/USD). */
export const TURBO_SYMBOLS = ['SOL', 'BTC', 'ETH', 'LINK'] as const
export type TurboSymbol = (typeof TURBO_SYMBOLS)[number]

interface ChainRound {
  market_id: string
  symbol: string
  baseline_price: number
  deadline_ms: number
  status: string
}

export interface TurboRow {
  symbol: TurboSymbol
  /** Latest price of the round's price account (a Chainlink feed), or null before the first read. */
  price: number | null
  /** The open round's "price to beat". */
  baseline: number | null
  deadlineMs: number | null
  status: string | null
}

const isTurboSymbol = (s: string): s is TurboSymbol => (TURBO_SYMBOLS as readonly string[]).includes(s)

/** Open Turbo rounds (every 15 s) and their feeds' latest prices (every 4 s) from the API. Polling pauses in background tabs. */
export function useTurboBoard(): { rows: TurboRow[]; offline: boolean } {
  const [rounds, setRounds] = useState<Partial<Record<TurboSymbol, ChainRound>>>({})
  const [prices, setPrices] = useState<Partial<Record<TurboSymbol, number>>>({})
  const [roundsFailed, setRoundsFailed] = useState(false)

  useEffect(() => {
    let alive = true

    const loadRounds = () =>
      Promise.all(TURBO_SYMBOLS.map((s) => currentTurboRound(s)))
        .then((rows) => {
          if (!alive) return
          const next: Partial<Record<TurboSymbol, ChainRound>> = {}
          for (const r of rows) if (r && isTurboSymbol(r.symbol)) next[r.symbol] = r
          setRounds(next)
          setRoundsFailed(false)
        })
        .catch(() => {
          if (alive) setRoundsFailed(true)
        })

    const loadPrices = () =>
      Promise.all(
        TURBO_SYMBOLS.map((s) =>
          readTurboPrice(s)
            .then((q) => [s, q ? q.price : null] as const)
            .catch(() => [s, null] as const),
        ),
      ).then((entries) => {
        if (!alive) return
        setPrices((prev) => {
          const next = { ...prev }
          for (const [s, p] of entries) if (p !== null) next[s] = p
          return next
        })
      })

    const whenVisible = (fn: () => unknown) => () => {
      if (!document.hidden) void fn()
    }
    void loadRounds()
    void loadPrices()
    const roundTimer = window.setInterval(whenVisible(loadRounds), 15_000)
    const priceTimer = window.setInterval(whenVisible(loadPrices), 4_000)
    return () => {
      alive = false
      window.clearInterval(roundTimer)
      window.clearInterval(priceTimer)
    }
  }, [])

  const rows = useMemo(
    () =>
      TURBO_SYMBOLS.map((symbol) => ({
        symbol,
        price: prices[symbol] ?? null,
        baseline: rounds[symbol]?.baseline_price ?? null,
        deadlineMs: rounds[symbol]?.deadline_ms ?? null,
        status: rounds[symbol]?.status ?? null,
      })),
    [prices, rounds],
  )

  return { rows, offline: roundsFailed && Object.keys(prices).length === 0 }
}

export interface ProtocolFacts {
  /** Notes in the private pool's active Merkle tree. */
  notes: number | null
  /** pm-AMM's swap fee in percent, charged on the USDC leg of every buy and sell (split between its DAO and the
   *  market's creator). A fixed protocol fact: SWAP_FEE_BPS. */
  feePct: number
  /** The most the relayer may charge for one private action, in micro-USDC (the program's max_fee, /v1/config). */
  relayerMaxFee: number | null
}

export function useProtocolFacts(): ProtocolFacts {
  const [facts, setFacts] = useState<ProtocolFacts>({ notes: null, feePct: SWAP_FEE_BPS / 100, relayerMaxFee: null })

  useEffect(() => {
    let alive = true
    // Notes in the pool's tree (the indexer's root), and the program's relayer fee bound.
    Promise.allSettled([treeRoot(), dataSource().config()]).then(
      ([tree, config]) => {
        if (!alive) return
        const notes = tree.status === 'fulfilled' ? tree.value.nextIndex : NaN
        setFacts({
          notes: Number.isFinite(notes) ? notes : null,
          feePct: SWAP_FEE_BPS / 100,
          relayerMaxFee: config.status === 'fulfilled' ? config.value.maxFee : null,
        })
      },
    )
    return () => {
      alive = false
    }
  }, [])

  return facts
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const formatUsd = (n: number) => usd.format(n)

export const formatPct = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`

/** "4:05" style countdown, or null when the deadline has passed. */
export function formatClock(ms: number): string | null {
  if (ms <= 0) return null
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
