// ============================================================================
// TurboMarketPanel — 5-Minute UP/DOWN Market UI (Chainlink or Pyth price feed)
// ============================================================================
// NEAR-origin. On Solana the live price is the price account the keeper and
// the settler read (GET /v1/venue/turbo/feeds, polled): a Chainlink feed since
// 6 Dec 2026, a Pyth account before. The round (baseline, pools, betting
// deadline, status, oracle, close window) comes from /v1/venue/rounds/:id, and
// a bet or a claim is a private action through the relayer (TURBO_BET 12,
// TURBO_CLAIM 13: lib/solana/turbo.ts): the wallet signs nothing and is in no
// transaction.
//
// Layout matches the screenshot:
//   - Symbol logo + question
//   - Baseline ("Price To Beat") + current price
//   - Countdown timer (MM:SS until deadline)
//   - Live tick chart with baseline dashed line
//   - Two big buttons: BUY UP / BUY DOWN
//   - Recent trades feed (right side, optional)
//
// This is a self-contained component — wire it into a page like
// `/turbo/:marketId` or render directly inside MarketDetail when
// market.category === TURBO.
// ============================================================================

import { explorerTx } from '@/lib/solana/explorer'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { TrendingUp, TrendingDown, Loader2, CheckCircle2, ShoppingCart } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  fetchMarketCredits,
  fetchTurboPool,
  fetchTurboShareRecords,
  parseTurboShare,
  quotePayout,
  type ParsedTurboShare,
  type TurboPoolView,
  type TurboSide,
} from '@/lib/turbo-client'
import { useBetsStore, useWalletStore } from '@/lib/store'
import { useThemeInk } from '@/lib/theme-colors'
import { isChainTxId } from '@/lib/solana/config'
import { betTurbo, claimTurbo, readTurboPrice, readTurboRound, roundOracle, turboNetStake } from '@/lib/solana/turbo'
import { oracleName, type TurboOracle } from '@/lib/solana/turbo-oracle'
import { explainError } from '@/lib/solana/errors'
import { drawPriceAxis, easeToward, visibleCurve } from '@/lib/turbo-chart'
import { FlipNumber, PriceFlip } from '@/components/FlipDigits'
import { belowStakeWarning, belowStakeWarnings, winNowPayout } from '@/lib/turbo-payout'

/** The live line's tip trails the newest tick by this much, so it always has the next stretch of curve to slide along. */
const LIVE_LAG_MS = 1100
import { FundingNotice } from '@/components/solana/FundingNotice'
import { useFunding } from '@/lib/solana/funding'
import { usePrivateConfig } from '@/lib/solana/mode'
import { formatUsdc } from '@/lib/solana/format'
import { minSpend, pricedAt, quickAmountsFrom, relayFeeFor, spendError, useRelayerFees } from '@/lib/solana/relayer-fees'
import { venueTurbo } from '@/lib/solana/venue-sdk'
import { useVault } from '@/lib/solana/vault'
import { formatTurboDelta, formatTurboPrice, turboDeltaFloor } from '@/lib/turbo-price'

/** The least a turbo bet must stake once the relayer fee is off (TURBO_MIN_TRADE, micro-USDC). */
const TURBO_MIN_BET = Number(venueTurbo.TURBO_MIN_TRADE)

/** How a round settles: the oracle it opened with and its close window (seconds), from the round view. */
export interface SettleRule {
  oracle: TurboOracle
  closeWindow: number
}

/**
 * The settle rule in a sentence: the first price published at or after the close, which the program accepts up to
 * the close window after it. Generic until the round is read.
 */
export function settleText(rule: SettleRule | null): string {
  if (!rule) return 'The round settles from the first price published at or after the close, within its close window.'
  return `The round settles from the first ${oracleName(rule.oracle)} price published at or after the close; the program accepts one published up to ${rule.closeWindow} s after it.`
}

// Note: price data comes from the round's price account (a Chainlink feed, or
// Pyth for rounds opened before 6 Dec 2026; the API reads it on chain, cached a
// few seconds), the same account the round is settled from, so every user sees
// the price the program will read.

export const SYMBOL_LOGOS: Record<string, string> = {
  BTC: 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png',
  ETH: 'https://assets.coingecko.com/coins/images/279/small/ethereum.png',
  SOL: 'https://assets.coingecko.com/coins/images/4128/small/solana.png',
  DOGE: 'https://assets.coingecko.com/coins/images/5/small/dogecoin.png',
  XRP: 'https://assets.coingecko.com/coins/images/44/small/xrp-symbol-white-128.png',
  BNB: 'https://assets.coingecko.com/coins/images/825/small/bnb-icon2_2x.png',
  ADA: 'https://assets.coingecko.com/coins/images/975/small/cardano.png',
  AVAX: 'https://assets.coingecko.com/coins/images/12559/small/Avalanche_Circle_RedWhite_Trans.png',
  LINK: 'https://assets.coingecko.com/coins/images/877/small/chainlink-new-logo.png',
  DOT: 'https://assets.coingecko.com/coins/images/12171/small/polkadot.png',
}

export const SYMBOL_NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', DOGE: 'Dogecoin',
  XRP: 'XRP', BNB: 'BNB', ADA: 'Cardano', AVAX: 'Avalanche',
  LINK: 'Chainlink', DOT: 'Polkadot',
}

export type TurboSymbol = 'BTC' | 'ETH' | 'SOL' | 'DOGE' | 'XRP' | 'BNB' | 'ADA' | 'AVAX' | 'LINK' | 'DOT'

export interface TurboMarketPanelProps {
  marketId: string
  symbol: TurboSymbol
  baselinePrice: number  // human-readable USD
  deadlineMs: number     // unix ms
  status: 'active' | 'resolved' | 'cancelled'
  closingPrice?: number
  winningOutcome?: 'UP' | 'DOWN'
  /**
   * Optional override. If not provided, the panel uses useAleoTransaction
   * + the standard buy_up_down builder. Override only for tests/demos.
   */
  onBuy?: (side: TurboSide, amountMicro: bigint) => Promise<void>
  className?: string
  /**
   * When true, skip rendering the chart canvas and the "resolved summary"
   * block below it. Used by the sidebar embed in `TurboDetail` where the
   * trading panel sits in the right column alongside the main chart.
   */
  hideChart?: boolean
  /**
   * When true, skip rendering the Bet UI (buy UP/DOWN + amount input) and
   * the post-resolve Claim section. Used by the main chart embed in
   * `TurboDetail` — trading lives in the sidebar instead, so the chart
   * view stays read-only.
   */
  hideBetUI?: boolean
  /** Draw faint grid lines across the chart at each price label (default true). The dashboard hero turns them off. */
  showGrid?: boolean
  /** The Veiled Markets logo, faint, behind the price line (default true: every turbo chart carries it). */
  watermark?: boolean
  /**
   * Shown in the header row, right-aligned before the countdown (the dashboard hero's coin switcher). On a narrow
   * card the group wraps under the title instead of running into it.
   */
  headerAccessory?: ReactNode
}

interface PriceTick {
  t: number      // unix ms
  price: number  // USD
}

// ── localStorage tick cache ────────────────────────────────────────────────
// Why: the SSE stream that populates `ticks` only delivers live ticks. A
// refresh after the deadline lands during the LOCKED window where:
//   - SSE is already closed (backend stopped broadcasting at freeze)
//   - on-chain closing_price hasn't been confirmed yet
//   - our own in-memory ticks are gone
// Without persistence the chart can only be re-built as a 2-point synthetic
// line (baseline → frozen_price), which looks nothing like the real intraround
// path the user saw before refreshing. Persisting every tick (scoped by
// marketId) lets the full shape survive a refresh until the market rotates.
//
// Scope: 1 slot per symbol. Storing by marketId would cause unbounded growth
// as rolling markets chain; instead we overwrite when the marketId changes.
// On read we verify the stored marketId matches the one we're mounting with —
// mismatch = stale cache from a previous round, so we ignore it.
const TICK_CACHE_MAX = 200 // same cap as the in-memory buffer
const tickCacheKey = (symbol: string) => `turbo:ticks:${symbol}`

function readCachedTicks(symbol: string, marketId: string): PriceTick[] | null {
  try {
    const raw = localStorage.getItem(tickCacheKey(symbol))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { marketId?: string; ticks?: PriceTick[] }
    if (parsed?.marketId !== marketId) return null
    if (!Array.isArray(parsed.ticks) || parsed.ticks.length === 0) return null
    // Sanity-filter malformed entries
    return parsed.ticks.filter(
      (t): t is PriceTick =>
        t != null && typeof t.t === 'number' && typeof t.price === 'number',
    )
  } catch {
    return null
  }
}

function writeCachedTicks(symbol: string, marketId: string, ticks: PriceTick[]) {
  try {
    const trimmed = ticks.length > TICK_CACHE_MAX ? ticks.slice(-TICK_CACHE_MAX) : ticks
    localStorage.setItem(
      tickCacheKey(symbol),
      JSON.stringify({ marketId, ticks: trimmed }),
    )
  } catch {
    /* quota / privacy mode — silently skip, cache is best-effort */
  }
}

// ── TurboShare record persistence ──
// Wallet adapters don't reliably return output records, so we reconstruct
// the TurboShare plaintext from known inputs and save to localStorage.
// This lets the claim flow work without manual paste.
const SHARE_STORAGE_KEY = 'veiled_turbo_shares'


function loadTurboShareRecords(marketId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(SHARE_STORAGE_KEY) || '{}')
    const records: string[] = stored[marketId] || []
    // Filter out synthetic records (with _nonce: 0group) — those have invalid
    // commitments and snarkos rejects claims that use them.
    return records.filter(r => !r.includes('_nonce: 0group'))
  } catch { return [] }
}

/**
 * After a bet tx confirms, poll the wallet adapter's requestRecords API
 * until the new TurboShare record appears, then save plaintext to localStorage.
 */

// Canvas rounded-rect helper (used for the "Target" pill)
function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

export function TurboMarketPanel({
  marketId,
  symbol,
  baselinePrice,
  deadlineMs,
  status,
  closingPrice,
  winningOutcome,
  onBuy,
  className,
  hideChart = false,
  hideBetUI = false,
  showGrid = true,
  watermark = true,
  headerAccessory,
}: TurboMarketPanelProps) {
  const vault = useVault()
  const privateCfg = usePrivateConfig()
  // TURBO_BET: the relayer fee comes off first and at least 0.001 USDC must remain (TURBO_MIN_TRADE).
  const relayerFees = useRelayerFees()
  const betRelayFee = relayFeeFor(relayerFees, 'turbo_bet', privateCfg?.minFee ?? 0)
  const betMinMicro = minSpend(betRelayFee, TURBO_MIN_BET)
  const { wallet } = useWalletStore()
  const [pool, setPool] = useState<TurboPoolView | null>(null)
  const [marketCredits, setMarketCredits] = useState<bigint | null>(null)
  /** Wall-clock time at which the contract stops taking bets on this round (null until it is known). */
  const [betCloseMs, setBetCloseMs] = useState<number | null>(null)
  const [settleRule, setSettleRule] = useState<SettleRule | null>(null)
  const [shares, setShares] = useState<ParsedTurboShare[] | null>(null)
  const [pasteMode, setPasteMode] = useState(false)
  const [pastedRecord, setPastedRecord] = useState('')
  const [claimBusy, setClaimBusy] = useState(false)
  const [lastTxId, setLastTxId] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [txPhase, setTxPhase] = useState<'idle' | 'building' | 'submitting' | 'pending' | 'confirmed' | 'failed'>('idle')
  const [txSide, setTxSide] = useState<TurboSide | null>(null)
  // Hydrate from localStorage on mount so a refresh during LOCKED doesn't
  // reset the chart to a flat synthetic line. readCachedTicks verifies the
  // stored marketId matches ours — stale cache from a previous round is
  // discarded automatically.
  const [ticks, setTicks] = useState<PriceTick[]>(() => {
    const cached = readCachedTicks(symbol, marketId)
    return cached ?? []
  })
  const [currentPrice, setCurrentPrice] = useState<number | null>(() => {
    const cached = readCachedTicks(symbol, marketId)
    return cached && cached.length > 0 ? cached[cached.length - 1].price : null
  })
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000)),
  )
  const [chartType, setChartType] = useState<'line' | 'candle'>('line')
  const [betAmount, setBetAmount] = useState('1')
  const [busy, setBusy] = useState<null | 'UP' | 'DOWN'>(null)
  /**
   * Sidebar FAMM-style layout uses a 2-step flow: user picks UP/DOWN first
   * (stored here), enters amount, then clicks a main "Buy X Shares" button.
   * The compact row layout (used in the dashboard hero) bypasses this and
   * fires `handleBet` directly from the UP/DOWN buttons.
   */
  const [selectedSide, setSelectedSide] = useState<TurboSide | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Where the live line is drawn up to and the price range on screen, eased frame by frame (a ref: a frame must not
  // re-render the panel), and the canvas size its backing store was made for.
  const viewRef = useRef<{ upTo: number | null; yMin: number | null; yMax: number | null; w: number; h: number; dpr: number }>({
    upTo: null, yMin: null, yMax: null, w: 0, h: 0, dpr: 0,
  })
  const navigate = useNavigate()

  // ── Poll the feed's price for live ticks ──
  // STOP streaming once deadline passes — freeze chart at final price.
  const [frozen, setFrozen] = useState(false)
  const setFinalPrice = useState<number | null>(null)[1] // setter only, value comes from closingPrice prop

  // Track browser-frozen price (shown at countdown 00:00) separately from
  // the authoritative on-chain closing price. Display both so user can see
  // any gap transparently — this is the oracle snapshot, not manipulation.
  const [frozenAtDeadline, setFrozenAtDeadline] = useState<number | null>(null)

  // Capture browser's frozen price at the moment countdown reaches 0
  useEffect(() => {
    if (frozen && currentPrice != null && frozenAtDeadline == null) {
      setFrozenAtDeadline(currentPrice)
    }
  }, [frozen, currentPrice, frozenAtDeadline])

  // Freeze the chart the instant the local countdown reaches 0 — do NOT
  // wait for the on-chain closing price to arrive. Without this, the chart
  // keeps streaming for the ~20–60s it takes for the backend resolve tx to
  // confirm, which feels like the timer "ran past" the deadline.
  //
  // Guard against deadlineMs === 0 — that's the sentinel value the parent
  // uses while computeDeadlineMs() is still in-flight. Freezing during that
  // window would lock the panel to "PENDING" before the real deadline ever
  // ticks. Any positive value (including one in the past, e.g. user joined
  // mid-resolve) is valid and should trigger freeze.
  useEffect(() => {
    if (status !== 'active' || frozen || deadlineMs <= 0) return
    const msLeft = deadlineMs - Date.now()
    if (msLeft <= 0) {
      setFrozen(true)
      return
    }
    const id = setTimeout(() => setFrozen(true), msLeft)
    return () => clearTimeout(id)
  }, [deadlineMs, status, frozen])

  // When closingPrice prop arrives (authoritative on-chain value):
  //
  // - Always flip `frozen=true` and store it as the final price — this is
  //   the safety net for late-join scenarios (user opens the page after
  //   deadline, countdown never ran locally).
  //
  // - If `currentPrice` and `ticks` are empty, we're in a refresh/late-join
  //   state: the browser-side SSE never captured any live ticks, so there's
  //   nothing for the chart to render and "Final Price" shows "—". In that
  //   case, seed `currentPrice` from the closing price and synthesize a
  //   minimal 2-point line (baseline → closing) so the chart shows the
  //   actual move instead of an empty canvas.
  //
  // - In the normal flow (user watched the whole round), the live line ends at
  //   the last price polled before countdown=0. The round closes on the first
  //   oracle update at or after the close (and that same update is the next
  //   round's price to beat), so the line gets that close as its last point
  //   and "Final Price" shows it.
  useEffect(() => {
    if (closingPrice == null || closingPrice <= 0) return
    setFinalPrice(closingPrice)
    setFrozen(true)
    setCurrentPrice(closingPrice)
    setTicks((prev) => {
      if (prev.length > 0) {
        if (prev[prev.length - 1].price === closingPrice) return prev
        return [...prev, { t: Math.max(Date.now(), prev[prev.length - 1].t + 1), price: closingPrice }]
      }
      if (!baselinePrice || baselinePrice <= 0) {
        return [{ t: Date.now(), price: closingPrice }]
      }
      // Synthesize a smooth curve from baseline → closing so the chart
      // doesn't show a flat line on late-join/refresh. Create ~20 points
      // with slight randomness to look natural.
      const endT = deadlineMs > 0 ? deadlineMs : Date.now()
      const startT = endT - 5 * 60 * 1000
      const steps = 20
      const synth: PriceTick[] = []
      for (let i = 0; i <= steps; i++) {
        const progress = i / steps
        // Ease-in curve with small noise
        const eased = progress * progress
        const noise = (Math.random() - 0.5) * Math.abs(closingPrice - baselinePrice) * 0.15
        const price = baselinePrice + (closingPrice - baselinePrice) * eased + (i < steps ? noise : 0)
        synth.push({ t: startT + (endT - startT) * progress, price })
      }
      // Ensure last point is exact closing price
      synth[synth.length - 1].price = closingPrice
      return synth
    })
  }, [closingPrice, baselinePrice, deadlineMs])

  useEffect(() => {
    // Poll the API's price for the feed, not the oracle directly. The API is the
    // single source of truth for what price every user sees — ensures all
    // clients display identical prices regardless of their network latency.
    // Backend also controls when to stop broadcasting (at resolving phase),
    // so all charts freeze simultaneously.
    if (frozen || status === 'resolved' || status === 'cancelled') return

    // The feed's price, polled each second (readTurboPrice): a Chainlink feed's on-chain answer (devnet updates it
    // about every 3 s); for a Pyth feed the API's live Pyth Hermes price (about 1/s) when it has one, else the on-chain
    // account's (about every 30–90 s). The round still opens and settles on the account.
    let stopped = false
    const poll = async () => {
      try {
        const q = await readTurboPrice(symbol)
        if (stopped || !q || typeof q.price !== 'number') return
        setCurrentPrice(q.price)
        setTicks((prev) => {
          const next = [...prev, { t: Date.now(), price: q.price }]
          // A whole 5-minute round at one tick a second.
          const capped = next.length > 360 ? next.slice(-360) : next
          // Persist to localStorage so a refresh during LOCKED recovers the
          // real tick path instead of a flat baseline→frozen synthetic line.
          // Scoped by marketId; the next market_id will overwrite this slot.
          writeCachedTicks(symbol, marketId, capped)
          return capped
        })
      } catch {
        /* the next poll tries again */
      }
    }
    void poll()
    const id = setInterval(poll, 1000)
    return () => {
      stopped = true
      clearInterval(id)
    }
  }, [symbol, marketId, frozen, status])

  // ── Betting cutoff: the contract takes bets only during the first four fifths of a round ──
  useEffect(() => {
    if (marketId.startsWith('pending_')) return
    let cancelled = false
    readTurboRound(marketId)
      .then((t) => {
        if (cancelled || !t) return
        // The program refuses bets from close − duration / 5 (the round's betting_deadline, unix seconds).
        setBetCloseMs(t.betting_deadline * 1000)
        // The settle rule the panel explains: the round's own oracle and close window.
        setSettleRule({ oracle: roundOracle(t), closeWindow: t.close_window })
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [marketId])

  // ── Pool + market_payouts polling (for payout calc) ──
  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      // Skip fetch for pending market IDs (not yet on-chain)
      if (marketId.startsWith('pending_')) return
      try {
        const [p, mc] = await Promise.all([
          fetchTurboPool(marketId),
          fetchMarketCredits(marketId),
        ])
        if (!cancelled) {
          if (p) setPool(p)
          if (mc != null) setMarketCredits(mc)
        }
      } catch (err) {
        console.error('[turbo-pool] fetch error:', err)
      }
    }
    refresh()
    // Faster refresh while active so AMM quote stays fresh
    const id = setInterval(refresh, status === 'active' ? 8000 : 20000)
    return () => { cancelled = true; clearInterval(id) }
  }, [marketId, status])

  // ── Auto-fetch user shares when status flips terminal ──
  useEffect(() => {
    if (status === 'active') return
    let cancelled = false
    ;(async () => {
      try {
        const list = await fetchTurboShareRecords(marketId)
        if (!cancelled) setShares(list)
      } catch {
        if (!cancelled) setShares([])
      }
    })()
    return () => { cancelled = true }
  }, [marketId, status])

  // ── Countdown timer ──
  useEffect(() => {
    if (status !== 'active') return
    const id = setInterval(() => {
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000))
      setSecondsLeft(left)
    }, 250)
    return () => clearInterval(id)
  }, [deadlineMs, status])

  // Canvas colours for the current theme (the chart redraws when it changes).
  const themeColors = useThemeInk()

  // ── Draw chart (Polymarket Turbo style: right-axis price
  //    labels, bottom-axis time labels, dashed baseline with Target badge,
  //    orange line + soft fill, current-price dot + circle outline) ──
  //    While a round is live the chart is redrawn every animation frame: x is a tick's time, the line is a monotone
  //    curve through the prices, and its tip slides along that curve LIVE_LAG_MS behind the newest tick, so the line
  //    grows smoothly instead of jumping a step each second. Reduced motion, candles and a frozen round draw once.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || ticks.length < 2) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const live = chartType === 'line' && !frozen && status === 'active' && !reduceMotion
    const view = viewRef.current

    const draw = (now: number, dt: number) => {
      // The backing store is resized only when the box or the pixel ratio changes, not every frame.
      const dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      if (view.w !== rect.width || view.h !== rect.height || view.dpr !== dpr) {
        canvas.width = rect.width * dpr
        canvas.height = rect.height * dpr
        view.w = rect.width
        view.h = rect.height
        view.dpr = dpr
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.textBaseline = 'alphabetic'

      const w = rect.width
      const h = rect.height
      const PAD_RIGHT = 76   // room for right-axis price labels (wider for decimals)
      const PAD_BOTTOM = 22  // room for bottom-axis time labels
      const PAD_TOP = 12
      const PAD_LEFT = 6
      const plotW = w - PAD_LEFT - PAD_RIGHT
      const plotH = h - PAD_TOP - PAD_BOTTOM

      const prices = ticks.map((t) => t.price)
      const times = ticks.map((t) => t.t)
      const firstT = times[0]
      const lastT = times[times.length - 1]

      // The time the line is drawn up to: LIVE_LAG_MS behind now while live (eased, so a late tick slows the tip
      // instead of making it jump), the last tick otherwise.
      const upToTarget = live ? Math.min(now - LIVE_LAG_MS, lastT) : lastT
      view.upTo = live && view.upTo != null ? easeToward(view.upTo, upToTarget, dt, 250) : upToTarget
      const upTo = Math.max(firstT, Math.min(view.upTo, lastT))
      const curve = visibleCurve(ticks.map((t) => ({ x: t.t, y: t.price })), upTo)

      // The price range of what is drawn (the curve never leaves its prices), padded so the line does not sit on the
      // border; eased while live so the scale glides instead of jumping when a new high or low arrives.
      let minP = Math.min(baselinePrice, curve.head.y)
      let maxP = Math.max(baselinePrice, curve.head.y)
      for (let k = 0; k < ticks.length && ticks[k].t <= upTo; k++) {
        minP = Math.min(minP, ticks[k].price)
        maxP = Math.max(maxP, ticks[k].price)
      }
      const padRange = (maxP - minP || 1) * 0.15
      view.yMin = live && view.yMin != null ? easeToward(view.yMin, minP - padRange, dt, 350) : minP - padRange
      view.yMax = live && view.yMax != null ? easeToward(view.yMax, maxP + padRange, dt, 350) : maxP + padRange
      const yMin = view.yMin
      const yMax = view.yMax
      const yRange = yMax - yMin || 1

      // x is a tick's time, from the first tick to where the line is drawn up to.
      const tEnd = Math.max(upTo, firstT + 1)
      const xToCanvas = (t: number) => PAD_LEFT + ((t - firstT) / (tEnd - firstT)) * plotW
      const yToCanvas = (price: number) =>
        PAD_TOP + (1 - (price - yMin) / yRange) * plotH

      // Background — transparent (inherits dark container bg)
      ctx.clearRect(0, 0, w, h)

      // ── Right-aligned price labels, with grid lines unless the embed turns them off ──
      drawPriceAxis(ctx, { yMin, yMax, plotLeft: PAD_LEFT, plotWidth: plotW, toY: yToCanvas, gridLines: showGrid, ink: themeColors.ink })

      // ── Baseline (Target) — orange dashed line + label pill at top-right ──
      const baselineY = yToCanvas(baselinePrice)
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = '#f59e0b'   // amber-500
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.moveTo(PAD_LEFT, baselineY + 0.5)
      ctx.lineTo(PAD_LEFT + plotW, baselineY + 0.5)
      ctx.stroke()
      ctx.setLineDash([])

      // "Target ↑" pill at the top edge of the baseline, anchored right
      const targetText = 'Target'
      ctx.font = 'bold 10px ui-sans-serif, system-ui, sans-serif'
      const tW = ctx.measureText(targetText).width + 18
      const tH = 16
      const tX = PAD_LEFT + plotW - tW - 4
      const tY = Math.max(2, baselineY - tH - 2)
      roundRect(ctx, tX, tY, tW, tH, 8)
      ctx.fillStyle = 'rgba(245, 158, 11, 0.25)'  // amber, translucent
      ctx.fill()
      ctx.fillStyle = themeColors.amberText
      ctx.fillText(targetText, tX + 6, tY + 11)
      // Tiny up-arrow
      ctx.beginPath()
      ctx.moveTo(tX + tW - 9, tY + 11)
      ctx.lineTo(tX + tW - 5, tY + 5)
      ctx.lineTo(tX + tW - 1, tY + 11)
      ctx.closePath()
      ctx.fillStyle = themeColors.amberText
      ctx.fill()

      // ── Price line / candles ──
      // The price at the line's tip (candles: the last tick).
      const last = chartType === 'candle' ? prices[prices.length - 1] : curve.head.y
      const lineColor = '#f59e0b'           // orange

      if (chartType === 'candle') {
        // ── Candlestick chart ──
        // Use absolute 15-second buckets aligned to Unix epoch so bucket
        // boundaries never shift as new ticks arrive. Only the last open
        // candle changes; all closed candles are frozen.
        const CANDLE_INTERVAL_MS = 15_000

        // Align bucket start to epoch multiples of CANDLE_INTERVAL_MS
        const firstBucket = Math.floor(times[0] / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS
        const lastBucket = Math.floor(times[times.length - 1] / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS
        const totalSlots = Math.max(1, (lastBucket - firstBucket) / CANDLE_INTERVAL_MS + 1)

        // Build candles by fixed time bucket
        const candleMap = new Map<number, { o: number; h: number; l: number; c: number }>()
        for (let ti = 0; ti < times.length; ti++) {
          const bucket = Math.floor(times[ti] / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS
          const existing = candleMap.get(bucket)
          if (existing) {
            existing.h = Math.max(existing.h, prices[ti])
            existing.l = Math.min(existing.l, prices[ti])
            existing.c = prices[ti]
          } else {
            candleMap.set(bucket, { o: prices[ti], h: prices[ti], l: prices[ti], c: prices[ti] })
          }
        }

        // Convert to sorted array
        const candles = Array.from(candleMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([bucket, c]) => ({ ...c, bucket }))

        // Use total 5-min slots (20 candles) for consistent width
        const expectedSlots = Math.max(totalSlots, 20)
        const candleW = Math.max(4, Math.min(14, (plotW / expectedSlots) * 0.7))

        for (let ci = 0; ci < candles.length; ci++) {
          const c = candles[ci]
          // Position by slot index from firstBucket
          const slotIdx = (c.bucket - firstBucket) / CANDLE_INTERVAL_MS
          const x = PAD_LEFT + ((slotIdx + 0.5) / expectedSlots) * plotW
          const isUp = c.c >= c.o
          const color = isUp ? '#10b981' : '#f43f5e' // green / red

          // Wick (high-low line)
          ctx.strokeStyle = color
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(x, yToCanvas(c.h))
          ctx.lineTo(x, yToCanvas(c.l))
          ctx.stroke()

          // Body (open-close rect)
          const bodyTop = yToCanvas(Math.max(c.o, c.c))
          const bodyBot = yToCanvas(Math.min(c.o, c.c))
          const bodyH = Math.max(1, bodyBot - bodyTop)
          ctx.fillStyle = color
          ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH)

          // Highlight last candle with a border
          if (ci === candles.length - 1) {
            ctx.strokeStyle = themeColors.ink(0.3)
            ctx.lineWidth = 1
            ctx.strokeRect(x - candleW / 2, bodyTop, candleW, bodyH)
          }
        }
      } else {
        // ── Line chart with fill ──
        const fillTop = 'rgba(249, 115, 22, 0.18)'
        const fillBot = 'rgba(249, 115, 22, 0.0)'
        const grad = ctx.createLinearGradient(0, PAD_TOP, 0, PAD_TOP + plotH)
        grad.addColorStop(0, fillTop)
        grad.addColorStop(1, fillBot)

        // The monotone curve through the prices: rounded joins, never a high or a low that no tick had.
        const traceCurve = () => {
          ctx.moveTo(xToCanvas(curve.start.x), yToCanvas(curve.start.y))
          for (const sg of curve.segs) {
            ctx.bezierCurveTo(xToCanvas(sg.c1.x), yToCanvas(sg.c1.y), xToCanvas(sg.c2.x), yToCanvas(sg.c2.y), xToCanvas(sg.end.x), yToCanvas(sg.end.y))
          }
        }
        ctx.beginPath()
        traceCurve()
        ctx.lineTo(xToCanvas(curve.head.x), PAD_TOP + plotH)
        ctx.lineTo(xToCanvas(curve.start.x), PAD_TOP + plotH)
        ctx.closePath()
        ctx.fillStyle = grad
        ctx.fill()

        // Line
        ctx.beginPath()
        traceCurve()
        ctx.strokeStyle = lineColor
        ctx.lineWidth = 2
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        ctx.stroke()
      }

      // ── X-axis time labels (5 evenly spaced ticks) ──
      if (times.length >= 2) {
        ctx.fillStyle = themeColors.ink(0.35)
        ctx.font = '10px ui-monospace, SFMono-Regular, monospace'
        ctx.textAlign = 'center'
        const labels = 5
        for (let i = 0; i < labels; i++) {
          const at = firstT + (i / (labels - 1)) * (tEnd - firstT)
          const x = xToCanvas(at)
          const t = new Date(at)
          const label = t.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true,
          })
          ctx.fillText(label, x, h - 6)
        }
        ctx.textAlign = 'left'
      }

      // ── Current price dot + outer circle outline at the rightmost point ──
      const lastX = chartType === 'candle' ? PAD_LEFT + plotW : xToCanvas(curve.head.x)
      const lastY = yToCanvas(last)

      // Horizontal dashed line at current price level (color-coded vs baseline)
      const currentLineColor = last >= baselinePrice ? '#10b981' : '#f43f5e' // emerald-500 / rose-500
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = currentLineColor
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.moveTo(PAD_LEFT, lastY + 0.5)
      ctx.lineTo(PAD_LEFT + plotW, lastY + 0.5)
      ctx.stroke()
      ctx.setLineDash([])

      // Outer circle outline (the "ring" in the screenshot)
      ctx.beginPath()
      ctx.arc(lastX, lastY, 7, 0, Math.PI * 2)
      ctx.strokeStyle = lineColor
      ctx.lineWidth = 1.5
      ctx.stroke()
      // Filled inner dot
      ctx.beginPath()
      ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2)
      ctx.fillStyle = lineColor
      ctx.fill()
    }

    if (!live) {
      draw(Date.now(), Infinity)
      return
    }
    let raf = 0
    let prev = performance.now()
    const frame = (ts: number) => {
      const dt = Math.max(0, ts - prev)
      prev = ts
      draw(Date.now(), dt)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [ticks, baselinePrice, chartType, showGrid, themeColors, frozen, status])

  // ── Private funding: the bet spends private notes; short of them, deposit first (a separate public step) ──
  const betMicro = BigInt(Math.max(0, Math.round((parseFloat(betAmount) || 0) * 1_000_000)))
  const funding = useFunding(betMicro, vault.snapshot?.balance ?? null, wallet.address ?? null, BigInt(privateCfg?.minDeposit ?? 0))

  // ── Helpers ──
  const mins = Math.floor(secondsLeft / 60)
  const secs = secondsLeft % 60
  const isActive = status === 'active' && secondsLeft > 0
  // Re-evaluated on every countdown tick (the component re-renders each second while a round is active).
  const bettingOpen = isActive && (betCloseMs == null || Date.now() < betCloseMs)
  const direction =
    currentPrice == null
      ? null
      : currentPrice > baselinePrice
        ? 'UP'
        : currentPrice < baselinePrice
          ? 'DOWN'
          : 'EVEN'

  async function handleClaim(share: ParsedTurboShare) {
    setClaimBusy(true)
    setErrorMsg(null)
    try {
      if (status === 'cancelled') {
        // A cancelled round refunds the stake.
      } else if (status === 'resolved' && winningOutcome === share.side) {
        // Refresh pool + payouts state right before claim to ensure exact match
        const [freshPool, freshCredits] = await Promise.all([
          fetchTurboPool(marketId),
          fetchMarketCredits(marketId),
        ])
        if (freshCredits == null || freshPool == null) {
          throw new Error('Pool state not loaded yet — try again in a moment')
        }
        const totalWinning =
          winningOutcome === 'UP' ? freshPool.totalUpShares : freshPool.totalDownShares
        const payout = quotePayout(freshCredits, totalWinning, share.claimUnits)
        if (payout === 0n) throw new Error('Computed payout is zero')
      } else {
        throw new Error('Share is not eligible for claim')
      }

      // TURBO_CLAIM: every stake note on this side, spent privately; the relayer submits (the wallet signs nothing).
      const result = await claimTurbo({ round: marketId, side: share.side })
      const claimTxId = result.txHash || null
      setLastTxId(claimTxId)
      setShares((prev) => (prev ?? []).filter((x) => x.side !== share.side))

      // Mark bet as claimed in portfolio store so it moves out of Unredeemed tab
      const bets = useBetsStore.getState().userBets.filter(b => b.marketId === marketId && !b.claimed)
      for (const bet of bets) {
        useBetsStore.getState().markBetClaimed(bet.id)
      }
    } catch (err: any) {
      console.error('[turbo] claim failed:', err)
      setErrorMsg(explainError(err).title || err?.message || String(err))
    } finally {
      setClaimBusy(false)
    }
  }

  async function refreshShares() {
    try {
      let list = await fetchTurboShareRecords(marketId)

      // If wallet didn't return records, try localStorage fallback
      if (list.length === 0) {
        const saved = loadTurboShareRecords(marketId)
        for (const text of saved) {
          const parsed = parseTurboShare(text)
          if (parsed && parsed.quantity > 0n) {
            list.push(parsed)
          }
        }
      }

      setShares(list)
    } catch {
      // Last resort: try localStorage even if wallet threw
      const saved = loadTurboShareRecords(marketId)
      const fallback: ParsedTurboShare[] = []
      for (const text of saved) {
        const parsed = parseTurboShare(text)
        if (parsed && parsed.quantity > 0n) fallback.push(parsed)
      }
      setShares(fallback)
    }
  }

  function addPastedShare() {
    setErrorMsg(null)
    const parsed = parseTurboShare(pastedRecord.trim())
    if (!parsed) {
      setErrorMsg('Could not parse record. Expected a TurboShare Leo literal.')
      return
    }
    if (parsed.marketId !== marketId) {
      setErrorMsg(`Record is for a different market (${parsed.marketId.slice(0, 16)}…)`)
      return
    }
    setShares((prev) => {
      const next = [...(prev || [])]
      if (!next.find((s) => s.plaintext === parsed.plaintext)) next.push(parsed)
      return next
    })
    setPastedRecord('')
    setPasteMode(false)
  }

  async function handleBet(side: TurboSide) {
    if (!bettingOpen) return
    const amountAleo = parseFloat(betAmount)
    if (!Number.isFinite(amountAleo) || amountAleo <= 0) return
    const amountMicro = BigInt(Math.round(amountAleo * 1_000_000))
    const short = spendError(Number(amountMicro), betRelayFee, TURBO_MIN_BET)
    if (short) {
      setErrorMsg(short)
      return
    }
    setBusy(side)
    setTxSide(side)
    setTxPhase('building')
    setErrorMsg(null)
    setLastTxId(null)
    try {
      // Test override path
      if (onBuy) {
        await onBuy(side, amountMicro)
        return
      }
      // TURBO_BET from the private balance: a short balance is offered a separate deposit first (FundingNotice).
      if (funding && funding.status !== 'ok') throw new Error('Not enough private USDC for this bet. Deposit first, then bet.')
      setTxPhase('submitting')
      const result = await betTurbo({ round: marketId, side, amount: amountMicro })
      setLastTxId(result.txHash)
      setTxPhase('confirmed')
      useBetsStore.getState().addPendingBet({
        id: result.txHash,
        marketId,
        amount: amountMicro,
        outcome: side === 'UP' ? 'up' : 'down',
        placedAt: Date.now(),
        status: 'active',
        marketQuestion: `${SYMBOL_NAMES[symbol] || symbol} Up or Down`,
        tokenType: 'USDCX',
        // The stake note holds the net stake (after the relayer fee and the 0.5 % venue fee): its claim units.
        sharesReceived: turboNetStake(amountMicro, BigInt(betRelayFee)),
      })
      // betTurbo returns once the relayed transaction is confirmed: the bet is open, not pending.
      useBetsStore.getState().confirmPendingBet(result.txHash, result.txHash)
      void fetchTurboPool(marketId).then((p) => p && setPool(p))
    } catch (err: any) {
      console.error('[turbo] bet failed:', err)
      const e = explainError(err)
      setErrorMsg(e.detail ? `${e.title} ${e.detail}` : e.title || err?.message || String(err))
      setTxPhase('failed')
    } finally {
      setBusy(null)
    }
  }

  const showResolved = status === 'resolved' && closingPrice != null && winningOutcome
  const showCancelled = status === 'cancelled'

  return (
    <div
      className={cn(
        'rounded-2xl border border-surface-700/40 bg-surface-900/40 overflow-hidden flex flex-col',
        className,
      )}
    >
      {/* Header + Price bar — hidden in sidebar mode since info already visible in chart */}
      {!hideChart && (
      <div className="px-4 py-3 border-b border-surface-700/30 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <img
            src={SYMBOL_LOGOS[symbol]}
            alt={symbol}
            className="w-8 h-8 rounded-full"
            loading="lazy"
          />
          <button
            onClick={() => navigate(`/turbo/${symbol}`)}
            className="text-base font-bold text-white hover:text-amber-400 transition-colors text-left"
          >
            {SYMBOL_NAMES[symbol] || symbol} Up or Down — 5 Minutes
          </button>
        </div>

        <div className="ml-auto flex items-center gap-4 sm:gap-5">
        {headerAccessory}
        {/* A thin rule keeps the coin logos of the accessory apart from the countdown, so they don't read as one group. */}
        {headerAccessory && isActive && (
          <span aria-hidden="true" data-testid="turbo-header-divider" className="h-7 w-px shrink-0 bg-surface-700/60" />
        )}
        {isActive && (
          <div className="flex items-baseline gap-1 tabular-nums">
            <FlipNumber value={String(mins).padStart(2, '0')} className="text-2xl font-black text-rose-400" />
            <span className="text-[10px] text-surface-500 ml-0.5">MIN</span>
            <FlipNumber value={String(secs).padStart(2, '0')} className="text-2xl font-black text-rose-400 ml-1" />
            <span className="text-[10px] text-surface-500 ml-0.5">SECS</span>
          </div>
        )}
        {showResolved && (
          <div
            className={cn(
              'text-sm font-bold px-3 py-1 rounded-md',
              winningOutcome === 'UP'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-rose-500/15 text-rose-400',
            )}
          >
            {winningOutcome === 'UP' ? '↑ UP' : '↓ DOWN'} WON
          </div>
        )}
        {showCancelled && (
          <div className="text-xs text-amber-400 font-semibold px-3 py-1 rounded bg-amber-500/10">
            CANCELLED · REFUND
          </div>
        )}
        </div>
      </div>
      )}

      {/* Price headline row — hidden in sidebar mode */}
      {!hideChart && (
      <div className="px-4 py-2 border-b border-surface-700/20 bg-surface-900/30 flex items-center gap-4">

        <div>
          <div className="text-xs tracking-wider text-surface-400">
            Price to Beat
          </div>
          <div className="text-xl font-bold text-white tabular-nums">
            {formatTurboPrice(symbol, baselinePrice)}
          </div>
        </div>
        {/* Separator between "Price To Beat" and "Current Price".
            A live delta pill sits here — showing the $ gap between baseline
            and current price — in BOTH layout modes:
              - hero/chart mode (hideChart=false): pill acts as the vertical
                divider between the two side-by-side columns.
              - sidebar mode (hideChart=true): pill sits as a row between the
                stacked "Price To Beat" and "Current Price" sections, with a
                thin horizontal rule on each side to preserve the divider
                feel when the row is empty/frozen.
            Falls back to a plain divider when the market is frozen or the
            delta is too small to show, so the row doesn't jump. */}
        {(() => {
          const showPill =
            !frozen &&
            currentPrice != null &&
            Math.abs(currentPrice - baselinePrice) >= turboDeltaFloor(symbol, baselinePrice)
          const delta = currentPrice != null ? currentPrice - baselinePrice : 0
          const isUp = delta > 0
          const deltaText = formatTurboDelta(symbol, delta, baselinePrice)

          const pill = (
            <div
              className={cn(
                'flex items-center gap-1 px-2 py-1 rounded-md text-xs font-bold tabular-nums',
                isUp
                  ? 'bg-emerald-500/10 text-emerald-400 ring-1 ring-emerald-500/20'
                  : 'bg-rose-500/10 text-rose-400 ring-1 ring-rose-500/20',
              )}
              aria-label={`Delta from baseline: ${isUp ? '+' : '-'}${deltaText}`}
            >
              <span>{isUp ? '↑' : '↓'}</span>
              <span>{isUp ? '+' : '-'}{deltaText}</span>
            </div>
          )

          if (hideChart) {
            // Sidebar stacked mode — row with optional flanking rules.
            return (
              <div className="flex items-center gap-2 w-full">
                <div className="h-px flex-1 bg-surface-700/40" />
                {showPill ? pill : null}
                <div className="h-px flex-1 bg-surface-700/40" />
              </div>
            )
          }
          // Hero/chart mode — pill replaces the vertical divider, falls back
          // to a plain vertical line if delta isn't meaningful yet.
          return showPill ? pill : <div className="h-7 w-px bg-surface-700/40" />
        })()}
        <div>
          <div className="text-xs tracking-wider text-surface-400 flex items-center gap-1">
            {frozen ? 'Final Price' : 'Current Price'}
            {/* LOCKED only on the on-chain close; until it lands the number is the last live price. */}
            {frozen && (closingPrice != null && closingPrice > 0 ? (
              <span className="text-amber-400 ml-1">LOCKED</span>
            ) : (
              <span className="text-surface-500 ml-1 animate-pulse" data-testid="price-locking">LOCKING…</span>
            ))}
          </div>
          <div
            className={cn(
              'text-xl font-bold tabular-nums',
              direction === 'UP' && 'text-emerald-400',
              direction === 'DOWN' && 'text-rose-400',
              direction === 'EVEN' && 'text-white',
              direction == null && 'text-surface-500',
            )}
          >
            {/* Once the on-chain close is known it is the final price (the next round's price to beat); before
                that, the last live price. */}
            {(() => {
              const displayPrice = closingPrice != null && closingPrice > 0
                ? closingPrice
                : ticks.length > 0 ? ticks[ticks.length - 1].price : currentPrice
              const prevPrice = ticks.length > 1 ? ticks[ticks.length - 2].price : displayPrice
              if (displayPrice == null) return '—'
              const formatted = formatTurboPrice(symbol, displayPrice)
              const prevFormatted = formatTurboPrice(symbol, prevPrice ?? displayPrice)
              return <PriceFlip value={formatted} prevValue={prevFormatted} />
            })()}
          </div>
        </div>
      </div>
      )}

      {/* Chart */}
      {!hideChart && (
        <div className="px-3 py-2 flex-1 min-h-0 relative">
          {watermark && (
            // Behind the canvas (which clears to transparent), centred in the plot, never caught by the pointer.
            <img
              src="/logo-watermark.webp"
              alt=""
              aria-hidden="true"
              draggable={false}
              data-testid="chart-watermark"
              className="pointer-events-none select-none absolute left-1/2 top-1/2 h-[58%] max-h-60 w-auto -translate-x-1/2 -translate-y-1/2 opacity-[0.09] dark:opacity-[0.13]"
            />
          )}
          <canvas
            ref={canvasRef}
            className="relative w-full h-full block"
            style={{ width: '100%', minHeight: '180px' }}
          />
        </div>
      )}

      {/* Bet UI — two render modes:
          - hideChart=true  → FAMM-style vertical layout (sidebar embed)
          - hideChart=false → compact row layout (dashboard hero overlay)
          Both share handleBet, busy, betAmount, and selectedSide state. */}
      {!hideBetUI && isActive && !bettingOpen && (
        <div className="px-4 py-3 border-t border-surface-700/30 text-sm text-surface-400">
          Betting is closed for this round: the last fifth of a round takes no new bets. {settleText(settleRule)} If
          nobody bet on the winning side, it is cancelled and every stake is refunded.
        </div>
      )}
      {!hideBetUI && bettingOpen && (() => {
        const amountAleo = parseFloat(betAmount) || 0
        const amountMicro = Math.round(amountAleo * 1_000_000)
        // The relayer fee comes off first, then the venue's 0.5 % (turbo_bet mints amount − fee as the stake).
        const relayerFee = Math.min(betRelayFee, amountMicro)
        const fee = Math.floor((amountMicro - relayerFee) * 50 / 10000)
        const toPool = amountMicro - relayerFee - fee
        const belowMin = amountMicro > 0 && amountMicro < betMinMicro

        // Pool state for odds calculation
        const upTotal = Number(pool?.reserveUp ?? 0n) // total_up_amount in turbo pool
        const dnTotal = Number(pool?.reserveDown ?? 0n) // total_down_amount in turbo pool
        const totalPool = upTotal + dnTotal

        // What this bet pays back if its side wins now; below the bet while the other side is empty or thin.
        const sidePools = { UP: upTotal, DOWN: dnTotal }
        const upPayout = winNowPayout('UP', toPool, sidePools)
        const dnPayout = winNowPayout('DOWN', toPool, sidePools)
        const upPct = totalPool > 0 ? (upTotal / totalPool) * 100 : 50
        const dnPct = totalPool > 0 ? (dnTotal / totalPool) * 100 : 50

        // ═══ FAMM-STYLE VERTICAL LAYOUT (sidebar) ═══
        if (hideChart) {
          const activeSide = selectedSide
          const selectedPayout = activeSide === 'UP' ? upPayout : activeSide === 'DOWN' ? dnPayout : 0
          const selectedWarning = activeSide
            ? belowStakeWarning(activeSide, amountAleo, selectedPayout, activeSide === 'UP' ? dnTotal : upTotal)
            : null
          const showPendingOverlay = txPhase === 'submitting' || txPhase === 'pending'
          return (
            <div className="relative px-4 pb-5 pt-3 space-y-4">
              {/* Transaction Pending overlay */}
              {showPendingOverlay && (
                <div className="absolute inset-0 z-20 bg-surface-950/85 backdrop-blur-sm rounded-lg flex flex-col items-center justify-center p-6 gap-4">
                  <Loader2 className="w-10 h-10 animate-spin text-brand-400" />
                  <div className="text-center space-y-1">
                    <p className="text-base font-bold text-white">Transaction Pending</p>
                    <p className="text-sm text-surface-400">
                      Your {txSide} bet of {parseFloat(betAmount || '0').toFixed(2)} USDC has been submitted privately.
                    </p>
                    <p className="text-xs text-surface-500">
                      Proving in this browser, then the relayer submits it. This takes a few seconds.
                    </p>
                  </div>
                  {isChainTxId(lastTxId) && (
                    <a
                      href={explorerTx(lastTxId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-brand-300 hover:text-brand-200 underline"
                    >
                      View on explorer
                    </a>
                  )}
                  <button
                    onClick={() => setTxPhase('idle')}
                    className="mt-2 px-4 py-2 rounded-lg bg-surface-800 hover:bg-surface-700 text-sm text-surface-200 transition-colors"
                  >
                    Close & Continue
                  </button>
                </div>
              )}

              {/* TX status banner */}
              {txPhase !== 'idle' && (
                <div className={cn(
                  'rounded-lg px-3 py-2 text-xs flex items-center gap-2 border',
                  txPhase === 'building' && 'bg-surface-800/60 border-surface-700/40 text-surface-300',
                  txPhase === 'submitting' && 'bg-amber-500/10 border-amber-500/20 text-amber-300',
                  txPhase === 'pending' && 'bg-blue-500/10 border-blue-500/20 text-blue-300',
                  txPhase === 'confirmed' && 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300',
                  txPhase === 'failed' && 'bg-rose-500/10 border-rose-500/20 text-rose-300',
                )}>
                  {(txPhase === 'building' || txPhase === 'submitting' || txPhase === 'pending') && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                  )}
                  {txPhase === 'confirmed' && <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />}
                  {txPhase === 'failed' && <span className="text-sm flex-shrink-0">✕</span>}
                  <span className="flex-1 min-w-0">
                    {txPhase === 'building' && `Preparing ${txSide} bet…`}
                    {txPhase === 'submitting' && `Proving ${txSide} bet privately…`}
                    {txPhase === 'pending' && `Waiting for on-chain confirmation…`}
                    {txPhase === 'confirmed' && `${txSide} bet confirmed ✓`}
                    {txPhase === 'failed' && (errorMsg || 'Transaction failed')}
                  </span>
                  {isChainTxId(lastTxId) && (
                    <a
                      href={explorerTx(lastTxId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:opacity-80 flex-shrink-0"
                    >
                      View
                    </a>
                  )}
                </div>
              )}

              {/* Select Outcome */}
              <div>
                <label className="text-sm text-surface-400 mb-2 block">Select Outcome</label>
                <div className="grid grid-cols-2 gap-2">
                  {/* UP card */}
                  <button
                    disabled={busy != null || txPhase === 'submitting' || txPhase === 'pending'}
                    onClick={() => setSelectedSide('UP')}
                    className={cn(
                      'relative flex flex-col items-center justify-center py-3 rounded-xl font-bold transition-all overflow-hidden border',
                      selectedSide === 'UP'
                        ? 'bg-emerald-500/20 border-emerald-500/60 ring-2 ring-emerald-500/30'
                        : 'bg-emerald-500/[0.06] border-emerald-500/25 hover:bg-emerald-500/10',
                      (busy != null || txPhase === 'submitting' || txPhase === 'pending') && 'opacity-50 cursor-not-allowed pointer-events-none',
                    )}
                  >
                    {totalPool > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 bg-emerald-500/10"
                        style={{ width: `${upPct}%` }}
                      />
                    )}
                    {selectedSide === 'UP' && (
                      <CheckCircle2 className="absolute top-1.5 right-1.5 w-4 h-4 text-emerald-400" />
                    )}
                    <div className="relative flex items-center gap-1 text-[10px] text-surface-400 uppercase tracking-wider mb-0.5">
                      <TrendingUp className="w-3 h-3" /> Yes Up
                    </div>
                    <div className="relative text-xl font-bold text-emerald-400 tabular-nums">
                      {upPct.toFixed(0)}%
                    </div>
                  </button>

                  {/* DOWN card */}
                  <button
                    disabled={busy != null || txPhase === 'submitting' || txPhase === 'pending'}
                    onClick={() => setSelectedSide('DOWN')}
                    className={cn(
                      'relative flex flex-col items-center justify-center py-3 rounded-xl font-bold transition-all overflow-hidden border',
                      selectedSide === 'DOWN'
                        ? 'bg-rose-500/20 border-rose-500/60 ring-2 ring-rose-500/30'
                        : 'bg-rose-500/[0.06] border-rose-500/25 hover:bg-rose-500/10',
                      (busy != null || txPhase === 'submitting' || txPhase === 'pending') && 'opacity-50 cursor-not-allowed pointer-events-none',
                    )}
                  >
                    {totalPool > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 bg-rose-500/10"
                        style={{ width: `${dnPct}%` }}
                      />
                    )}
                    {selectedSide === 'DOWN' && (
                      <CheckCircle2 className="absolute top-1.5 right-1.5 w-4 h-4 text-rose-400" />
                    )}
                    <div className="relative flex items-center gap-1 text-[10px] text-surface-400 uppercase tracking-wider mb-0.5">
                      <TrendingDown className="w-3 h-3" /> Yes Down
                    </div>
                    <div className="relative text-xl font-bold text-rose-400 tabular-nums">
                      {dnPct.toFixed(0)}%
                    </div>
                  </button>
                </div>
              </div>

              {/* Amount input */}
              {selectedSide && (
                <div>
                  <label htmlFor="turbo-amount" className="text-sm text-surface-400 mb-2 block">Amount (USDC)</label>
                  <div className="relative">
                    <input
                      id="turbo-amount"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={betAmount}
                      onChange={(e) => setBetAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-4 py-3 pr-14 rounded-lg bg-surface-800/40 border border-surface-700/30 text-white text-base font-semibold tabular-nums focus:outline-none focus:border-brand-400/50"
                    />
                    <span className="absolute right-4 top-1/2 -translate-y-1/2 text-xs text-surface-400 font-medium">
                      USDC
                    </span>
                  </div>

                  {/* Quick amount buttons */}
                  <div className="flex flex-wrap gap-2 mt-3">
                    {quickAmountsFrom([1, 2, 5, 10, 25, 50], betMinMicro).map(v => (
                      <button
                        key={v}
                        onClick={() => setBetAmount(String(v))}
                        className={cn(
                          'px-3 py-1.5 rounded-lg text-xs font-medium transition-all active:scale-95',
                          parseFloat(betAmount) === v
                            ? 'bg-brand-400 text-on-accent'
                            : 'bg-white/[0.03] text-surface-400 hover:text-white hover:bg-white/[0.06]',
                        )}
                      >
                        {v}
                      </button>
                    ))}
                  </div>

                  {/* Info stack */}
                  <div className="mt-3 space-y-1 text-[11px] text-surface-500">
                    <div className="flex items-center justify-between">
                      <span title={pricedAt(relayerFees) ?? undefined}>Relayer fee</span>
                      <span className="tabular-nums text-surface-400">{(betRelayFee / 1_000_000).toFixed(4)} USDC</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Protocol Fee (0.5%)</span>
                      <span className="tabular-nums text-surface-400">{(fee / 1_000_000).toFixed(4)} USDC</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Minimum bet</span>
                      <span className={cn('tabular-nums', belowMin ? 'text-rose-400' : 'text-surface-400')}>{(betMinMicro / 1_000_000).toFixed(2)} USDC</span>
                    </div>
                    {belowMin && (
                      <p className="text-rose-400">Enter at least {formatUsdc(betMinMicro)}: the relayer fee comes off first.</p>
                    )}
                    {amountAleo > 0 && selectedPayout > 0 && (
                      <div className="flex items-center justify-between pt-1 border-t border-surface-700/30">
                        <span>Potential payout (if wins)</span>
                        <span
                          className={cn(
                            'tabular-nums font-bold',
                            activeSide === 'UP' ? 'text-emerald-400' : 'text-rose-400',
                          )}
                        >
                          {selectedPayout.toFixed(3)} USDC
                        </span>
                      </div>
                    )}
                    {selectedWarning && <p className="text-amber-400">{selectedWarning}</p>}
                  </div>
                </div>
              )}

              {/* Short of private USDC: deposit first (a separate public step), or both balances in words */}
              {selectedSide && <FundingNotice funding={funding} what="this bet" />}

              {/* Main submit button */}
              <button
                onClick={() => selectedSide && handleBet(selectedSide)}
                disabled={!selectedSide || busy != null || amountAleo <= 0 || belowMin || (funding != null && funding.status !== 'ok')}
                className={cn(
                  'w-full py-3.5 rounded-xl font-bold text-base transition-all flex items-center justify-center gap-2',
                  selectedSide && amountAleo > 0 && !belowMin && busy == null
                    ? selectedSide === 'UP'
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-on-accent active:scale-[0.98]'
                      : 'bg-rose-500 hover:bg-rose-400 text-on-accent active:scale-[0.98]'
                    : 'bg-white/[0.04] text-surface-500 cursor-not-allowed',
                )}
              >
                {busy != null ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Processing…
                  </>
                ) : !selectedSide ? (
                  'Select Outcome & Amount'
                ) : amountAleo <= 0 ? (
                  'Enter Amount'
                ) : belowMin ? (
                  `Minimum ${formatUsdc(betMinMicro)}`
                ) : (
                  <>
                    <ShoppingCart className="w-4 h-4" />
                    Bet {selectedSide} privately
                  </>
                )}
              </button>

              {/* Privacy notice */}
              <p className="text-[11px] text-surface-500 text-center leading-relaxed">
                Your bet is proved in this browser and relayed: the chain shows the round and the side's pool, never your wallet.
              </p>

              {/* Error / tx display */}
              {errorMsg && (
                <div className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
                  {errorMsg}
                </div>
              )}
              {lastTxId && (
                <div className="text-[11px] text-emerald-400 text-center">
                  Submitted:{' '}
                  <a
                    href={explorerTx(lastTxId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {lastTxId.slice(0, 16)}…
                  </a>
                </div>
              )}
            </div>
          )
        }

        // ═══ COMPACT ROW LAYOUT (dashboard hero) ═══
        return (
        <div className="px-4 pb-4 space-y-3">
          {/* Total pool tiny indicator */}
          {totalPool > 0 && (
            <div className="text-[10px] text-surface-500 text-center tabular-nums">
              Pool: {(totalPool / 1_000_000).toFixed(2)} USDC
            </div>
          )}

          {/* TX status banner */}
          {txPhase !== 'idle' && (
            <div className={cn(
              'rounded-lg px-3 py-2 text-xs flex items-center gap-2 border',
              txPhase === 'building' && 'bg-surface-800/60 border-surface-700/40 text-surface-300',
              txPhase === 'submitting' && 'bg-amber-500/10 border-amber-500/20 text-amber-300',
              txPhase === 'pending' && 'bg-blue-500/10 border-blue-500/20 text-blue-300',
              txPhase === 'confirmed' && 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300',
              txPhase === 'failed' && 'bg-rose-500/10 border-rose-500/20 text-rose-300',
            )}>
              {(txPhase === 'building' || txPhase === 'submitting' || txPhase === 'pending') && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              {txPhase === 'confirmed' && <CheckCircle2 className="w-3.5 h-3.5" />}
              {txPhase === 'failed' && <span className="text-sm">✕</span>}
              <span className="flex-1">
                {txPhase === 'building' && `Preparing ${txSide} bet…`}
                {txPhase === 'submitting' && `Proving ${txSide} bet privately…`}
                {txPhase === 'pending' && `Bet submitted! Waiting for on-chain confirmation…`}
                {txPhase === 'confirmed' && `${txSide} bet confirmed on-chain ✓`}
                {txPhase === 'failed' && (errorMsg || 'Transaction failed')}
              </span>
              {isChainTxId(lastTxId) && (
                <a
                  href={explorerTx(lastTxId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline hover:opacity-80"
                >
                  View
                </a>
              )}
            </div>
          )}

          {/* Amount input */}
          {/* Single row: buy UP + buy DOWN + amount input + chart toggle */}
          <div className="flex items-stretch gap-2 mt-8">
            {/* Buy UP */}
            <button
              disabled={busy != null || amountAleo <= 0 || belowMin}
              onClick={() => handleBet('UP')}
              className={cn(
                'group relative flex-1 flex flex-col items-center justify-center gap-0 py-1 rounded-lg font-bold transition-all overflow-hidden',
                'bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30',
                'disabled:opacity-50 disabled:cursor-not-allowed',
              )}
            >
              {totalPool > 0 && (
                <div
                  className="absolute inset-y-0 left-0 bg-emerald-500/10 transition-all duration-500"
                  style={{ width: `${upPct}%` }}
                />
              )}
              {totalPool > 0 && (
                <div className="absolute top-0.5 right-1.5 text-[8px] font-bold text-emerald-300/70 tabular-nums">
                  {upPct.toFixed(0)}%
                </div>
              )}
              <div className="relative flex items-center gap-1 text-emerald-400 leading-tight">
                {busy === 'UP' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <TrendingUp className="w-3 h-3" />
                )}
                <span className="text-[13px]">Bet UP</span>
              </div>
              {amountAleo > 0 && upPayout > 0 && (
                <div className="relative text-[10px] text-emerald-300/80 tabular-nums leading-tight">
                  If it wins now: {upPayout.toFixed(3)} (×{(upPayout / amountAleo).toFixed(2)})
                </div>
              )}
            </button>

            {/* Buy DOWN */}
            <button
              disabled={busy != null || amountAleo <= 0 || belowMin}
              onClick={() => handleBet('DOWN')}
              className={cn(
                'group relative flex-1 flex flex-col items-center justify-center gap-0 py-1 rounded-lg font-bold transition-all overflow-hidden',
                'bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30',
                'disabled:opacity-50 disabled:cursor-not-allowed',
              )}
            >
              {totalPool > 0 && (
                <div
                  className="absolute inset-y-0 left-0 bg-rose-500/10 transition-all duration-500"
                  style={{ width: `${dnPct}%` }}
                />
              )}
              {totalPool > 0 && (
                <div className="absolute top-0.5 right-1.5 text-[8px] font-bold text-rose-300/70 tabular-nums">
                  {dnPct.toFixed(0)}%
                </div>
              )}
              <div className="relative flex items-center gap-1 text-rose-400 leading-tight">
                {busy === 'DOWN' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <TrendingDown className="w-3 h-3" />
                )}
                <span className="text-[13px]">Bet DOWN</span>
              </div>
              {amountAleo > 0 && dnPayout > 0 && (
                <div className="relative text-[10px] text-rose-300/80 tabular-nums leading-tight">
                  If it wins now: {dnPayout.toFixed(3)} (×{(dnPayout / amountAleo).toFixed(2)})
                </div>
              )}
            </button>

            {/* Amount input + quick buttons — right side */}
            <div className="bg-surface-800/40 border border-surface-700/30 rounded-lg px-1.5 py-1 flex flex-col items-center justify-center gap-0.5 min-w-[78px]">
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={betAmount}
                onChange={(e) => setBetAmount(e.target.value)}
                className="w-12 bg-transparent text-xs text-white font-bold tabular-nums text-center focus:outline-none leading-tight"
                placeholder="1"
              />
              <span className="text-[8px] text-surface-400 leading-none">USDC</span>
              <div className="flex gap-0.5">
                {[1, 5, 10].map(v => (
                  <button
                    key={v}
                    onClick={() => setBetAmount(String(v))}
                    className="px-1 py-[1px] rounded bg-surface-700/40 text-[8px] text-surface-300 hover:bg-surface-700/60 transition-colors tabular-nums"
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>

            {/* Chart type toggle */}
            <div className="flex flex-col bg-surface-800/40 border border-surface-700/30 rounded-lg p-0.5 justify-center ml-auto">
              <button
                onClick={() => setChartType('line')}
                className={cn(
                  'px-2 py-0.5 rounded text-[10px] font-medium transition-all',
                  chartType === 'line'
                    ? 'bg-brand-400/20 text-brand-300'
                    : 'text-surface-500 hover:text-surface-300',
                )}
              >
                Line
              </button>
              <button
                onClick={() => setChartType('candle')}
                className={cn(
                  'px-2 py-0.5 rounded text-[10px] font-medium transition-all',
                  chartType === 'candle'
                    ? 'bg-brand-400/20 text-brand-300'
                    : 'text-surface-500 hover:text-surface-300',
                )}
              >
                Candle
              </button>
            </div>
          </div>

          {belowStakeWarnings(amountAleo, { UP: upPayout, DOWN: dnPayout }, sidePools).map((w) => (
            <p key={w} className="text-[11px] text-amber-400 leading-snug">{w}</p>
          ))}
          <FundingNotice funding={funding} what="this bet" />
          {errorMsg && (
            <div className="text-[11px] text-rose-400 bg-rose-500/10 rounded px-2 py-1">
              {errorMsg}
            </div>
          )}
          {lastTxId && (
            <div className="text-[11px] text-emerald-400">
              Submitted:{' '}
              <a
                href={explorerTx(lastTxId)}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {lastTxId.slice(0, 16)}…
              </a>
            </div>
          )}
        </div>
        )
      })()}

      {/* Resolved closing summary — lives with the chart (main area) */}
      {!hideChart && showResolved && (
        <div className="px-4 pb-4">
          <div className="bg-surface-900/60 rounded-lg p-3 text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-surface-400">Baseline:</span>
              <span className="text-white tabular-nums">{formatTurboPrice(symbol, baselinePrice)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-surface-400">Closing:</span>
              <span className="text-white tabular-nums">{formatTurboPrice(symbol, closingPrice!)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-surface-400">Move:</span>
              <span
                className={cn(
                  'tabular-nums font-semibold',
                  winningOutcome === 'UP' ? 'text-emerald-400' : 'text-rose-400',
                )}
              >
                {winningOutcome === 'UP' ? '+' : ''}
                {(((closingPrice! - baselinePrice) / baselinePrice) * 100).toFixed(3)}%
              </span>
            </div>
            <div className="pt-1 border-t border-surface-700/30 mt-1">
              <a
                href={`/verify/turbo/${marketId}`}
                className="text-blue-400/70 hover:text-blue-400 text-[11px]"
              >
                Verify on-chain attestation →
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Claim section (resolved or cancelled) — lives with the bet UI
          (sidebar) so the whole trading flow stays in one column. */}
      {!hideBetUI && (showResolved || showCancelled) && (
        <div className="px-4 pb-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-surface-400">
            <span>Your shares</span>
            <button
              onClick={refreshShares}
              className="text-blue-400/70 hover:text-blue-400 text-[11px]"
            >
              Refresh
            </button>
          </div>
          {shares == null && (
            <div className="text-[11px] text-surface-500 flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" /> Reading your private notes…
            </div>
          )}
          {shares != null && shares.length === 0 && !pasteMode && (
            <div className="text-[11px] text-surface-500">
              No private stake on this round in your notes. Unlock your private balance (Portfolio) to read them.
            </div>
          )}
          {pasteMode && (
            <div className="space-y-2">
              <textarea
                value={pastedRecord}
                onChange={(e) => setPastedRecord(e.target.value)}
                placeholder="{ owner: Solana address, market: address, side: 1, claim_units: ..., refund_amount: ..., share_nonce: ... }"
                className="w-full bg-surface-800/60 border border-surface-700/40 rounded-lg px-2 py-1 text-[10px] text-white font-mono h-20 focus:outline-none focus:border-surface-600"
              />
              <div className="flex gap-2">
                <button
                  onClick={addPastedShare}
                  className="px-3 py-1 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 text-[11px] font-semibold"
                >
                  Add
                </button>
                <button
                  onClick={() => { setPasteMode(false); setPastedRecord(''); setErrorMsg(null) }}
                  className="px-3 py-1 rounded bg-surface-800 text-surface-400 hover:bg-surface-700 text-[11px]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {shares?.map((s, i) => {
            const isWinner = showResolved && winningOutcome === s.side
            const isRefundable = showCancelled
            const eligible = isWinner || isRefundable
            const payout =
              isWinner && marketCredits != null && pool
                ? quotePayout(
                    marketCredits,
                    winningOutcome === 'UP' ? pool.totalUpShares : pool.totalDownShares,
                    s.claimUnits,
                  )
                : isRefundable
                  ? s.refundAmount
                  : 0n
            return (
              <div
                key={i}
                className="flex items-center justify-between gap-2 bg-surface-800/40 rounded-lg px-3 py-2 text-xs"
              >
                <div className="tabular-nums">
                  <span
                    className={cn(
                      'font-bold',
                      s.side === 'UP' ? 'text-emerald-400' : 'text-rose-400',
                    )}
                  >
                    {s.side}
                  </span>{' '}
                  <span className="text-surface-300">
                    {(Number(s.refundAmount) / 1_000_000).toFixed(3)} stake
                  </span>
                  {eligible && (
                    <span className="text-emerald-300 ml-2">
                      → {(Number(payout) / 1_000_000).toFixed(3)} USDC
                    </span>
                  )}
                </div>
                <button
                  disabled={!eligible || claimBusy}
                  onClick={() => handleClaim(s)}
                  className={cn(
                    'px-3 py-1 rounded font-semibold text-[11px] transition-colors',
                    eligible
                      ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                      : 'bg-surface-800 text-surface-600 cursor-not-allowed',
                  )}
                >
                  {claimBusy ? '…' : isRefundable ? 'Refund' : isWinner ? 'Claim' : 'Lost'}
                </button>
              </div>
            )
          })}
          {errorMsg && (
            <div className="text-[11px] text-rose-400 bg-rose-500/10 rounded px-2 py-1">
              {errorMsg}
            </div>
          )}
          {lastTxId && (
            <div className="text-[11px] text-emerald-400">
              Submitted:{' '}
              <a
                href={explorerTx(lastTxId)}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {lastTxId.slice(0, 16)}…
              </a>
            </div>
          )}
        </div>
      )}

    </div>
  )
}
