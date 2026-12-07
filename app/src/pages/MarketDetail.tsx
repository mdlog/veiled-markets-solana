import { explorerAddress, explorerTx } from '@/lib/solana/explorer'
import { creatorDisplay, PRIVATE_CREATOR_NOTE } from '@/lib/market-creator'
import { closedPanelCopy } from '@/lib/market-closed-copy'
import { marketTimeRows } from '@/lib/market-info-times'
import { motion } from 'framer-motion'
import {
  ArrowLeft,
  Activity,
  Zap,
  Clock,
  TrendingUp,
  MessageSquare,
  FileText,
  ExternalLink,
  Bookmark,
  BookmarkCheck,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Info,
  Copy,
  Check,
  Droplets,
  Shield,
  Coins,
  ShoppingCart,
  TrendingDown,
  Wallet,
  RefreshCw,
  Ticket,
  ScrollText,
} from 'lucide-react'
import { useEffect, useState, useMemo, useRef } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useWalletStore, useBetsStore, type Market, outcomeToString } from '@/lib/store'
import { config } from '@/lib/config'
import { useAleoTransaction } from '@/hooks/useAleoTransaction'
import { useMarketGovernanceConfig } from '@/hooks/useMarketGovernanceConfig'
import { useRealMarketsStore } from '@/lib/market-store'
import {
  getCurrentBlockHeight,
  getMarketResolution,
  getProgramIdForMarket,
  getProgramIdForToken,
  MARKET_STATUS,
  type MarketResolutionData,
} from '@/lib/solana/market-client'
import { getMarketFees, getMarketDispute, diagnoseTransaction, type MarketFeesData, type DisputeDataResult } from '@/lib/solana/market-extras'
import { getMarketGovernanceConfig } from '@/lib/solana/governance-client'
import { buildBuySharesInputs, buildSellSharesInputs, buildMerkleProofsForAddress } from '@/lib/solana/share-inputs'
import { parlayLegBlocker, useParlayStore } from '@/lib/parlay-store'
import { OddsChart } from '@/components/OddsChart'
import { CryptoPriceChart } from '@/components/CryptoPriceChart'
// The private balance is read by the vault seam (lib/solana/private.ts); no record reader is needed on Solana.
import type { ParsedOutcomeShare } from '@/lib/solana/share-records'
import {
  calculateBuySharesOut,
  calculateBuyPriceImpact,
  calculateFees,
  calculateMinSharesOut,
  calculateAllPrices,
  calculateSellSharesNeeded,
  calculateSellNetTokens,
  calculateMaxTokensDesired,
  calculateSellPriceImpact,
  type AMMReserves,
} from '@/lib/amm'
import { DashboardHeader } from '@/components/DashboardHeader'
import { Footer } from '@/components/Footer'
import { ShareMenu } from '@/components/ShareMenu'
import { usePageTitle } from '@/hooks/usePageTitle'
import { marketShareText, shareUrlFor } from '@/lib/share'
import { OutcomeSelector } from '@/components/OutcomeSelector'
import { TokenIcon, TokenSelect } from '@/components/TokenSelect'
import { ProbabilityDonut } from '@/components/ProbabilityDonut'
import { LiquidityPanel } from '@/components/LiquidityPanel'
// DisputePanel removed in v33 — challenge integrated in ResolvePanel
import { CreatorFeesPanel } from '@/components/CreatorFeesPanel'
import { ResolvePanel } from '@/components/ResolvePanel'
import { cn, formatCredits, formatPercentage, getTokenSymbol, sanitizeUrl } from '@/lib/utils'
import { getLeadingOutcome, getOutcomeSummaryForBet } from '@/lib/market-outcomes'
import { getMarketThumbnail, isContainThumbnail, thumbnailFallback } from '@/lib/market-thumbnails'
import { MarketThumbIcon } from '@/components/MarketThumbIcon'
import { useLiveCountdown } from '@/hooks/useGlobalTicker'
import { Tooltip } from '@/components/ui/Tooltip'
import { StatusBadge, getStatusVariant } from '@/components/ui/StatusBadge'
import { devWarn } from '../lib/logger'
import { getTurboSymbolFromMarketId } from '@/lib/turbo-client'
import { TurboDetail } from './TurboDetail'
import type { TurboSymbol } from '@/components/TurboMarketPanel'
import { FEATURES, isChainTxId, txUrl as nearTxUrl, VEILED_CONTRACT as NEAR_CONTRACT_ID } from '@/lib/solana/config'
import { marketPath, useMarketPath, useMarketTx } from '@/lib/solana/market-tx'
import { nearId, routeMarketId } from '@/lib/solana/ids'

const nearIdOrSelf = (id: string) => {
  try { return nearId(id) } catch { return id }
}
import { PrivateStepText } from '@/components/PrivateStepText'
import { FundingNotice } from '@/components/solana/FundingNotice'
import { VenueTrades } from '@/components/solana/VenueTrades'
import { OpeningBanner } from '@/components/solana/OpeningPrice'
import { SettlementReport } from '@/components/solana/SettlementReport'
import { LockedRules } from '@/components/solana/LockedRules'
import { parseOpenTarget } from '@/lib/solana/opening'
import { EvidencePanel } from '@/components/EvidencePanel'
import { checkFunding, FundingShortError, useFunding, type Funding } from '@/lib/solana/funding'
import { useVault } from '@/lib/solana/vault'
import { usePrivateConfig } from '@/lib/solana/mode'
import { formatUsdc } from '@/lib/solana/format'
import { minSpend, pricedAt, quickAmountsFrom, relayFeeFor, useRelayerFees } from '@/lib/solana/relayer-fees'

const categoryNames: Record<number, string> = {
  1: 'Politics',
  2: 'Sports',
  3: 'Crypto',
  4: 'Culture',
  5: 'AI & Tech',
  6: 'Macro',
  7: 'Science',
  8: 'Climate',
}

const categoryColors: Record<number, string> = {
  1: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  2: 'bg-green-500/10 text-green-400 border-green-500/20',
  3: 'bg-brand-400/10 text-brand-400 border-brand-400/20',
  4: 'bg-pink-500/10 text-pink-400 border-pink-500/20',
  5: 'bg-purple-500/10 text-purple-400 border-purple-500/20',
  6: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  7: 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20',
  8: 'bg-teal-500/10 text-teal-400 border-teal-500/20',
}

type TradeStep = 'select' | 'processing' | 'pending' | 'success' | 'error'

const SLIPPAGE_PRESETS = [0.5, 1, 2, 5]

// Copyable Text Component
function CopyableText({ text, displayText }: { text: string; displayText?: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy:', err)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-white font-mono text-sm">
        {displayText || text}
      </span>
      <button
        onClick={handleCopy}
        className="p-1.5 rounded-lg bg-white/[0.03] hover:bg-white/[0.06] transition-colors"
        title="Copy to clipboard"
      >
        {copied ? (
          <Check className="w-3.5 h-3.5 text-yes-400" />
        ) : (
          <Copy className="w-3.5 h-3.5 text-surface-400" />
        )}
      </button>
    </div>
  )
}

// Status label component
function MarketStatusBadgeWrapper({ status }: { status: number }) {
  const variant = getStatusVariant(status, false)
  return <StatusBadge variant={variant} size="md" />
}

// ── Hero Description with Read More ──
function HeroDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const needsTruncation = text.length > 120

  return (
    <div className="mb-4">
      <p className={cn('text-sm text-surface-400 leading-relaxed', !expanded && needsTruncation && 'line-clamp-2')}>
        {text}
      </p>
      {needsTruncation && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="text-xs text-brand-400 hover:text-brand-300 mt-1 transition-colors"
        >
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
    </div>
  )
}

// ── Oracle source: a link when it is an http(s) URL (a long API query wraps), plain text otherwise ──
function OracleSource({ source }: { source?: string }) {
  const href = sanitizeUrl(source)
  if (!href) return <span className="text-sm text-white min-w-0 break-words">{source || 'On-chain verification'}</span>
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="flex items-center gap-2 min-w-0 flex-1 text-sm text-white hover:text-brand-300 transition-colors">
      <span className="min-w-0 break-all">{source}</span>
      <ExternalLink className="w-3.5 h-3.5 text-surface-500 ml-auto flex-shrink-0" />
    </a>
  )
}

// ── Vertical News Ticker ──
export function MarketNewsTicker({ markets, currentMarketId }: { markets: Market[]; currentMarketId: string }) {
  const navigate = useNavigate()
  const marketHref = useMarketPath()
  const otherMarkets = useMemo(
    () => markets.filter(m => m.id !== currentMarketId && m.status === 1),
    [markets, currentMarketId]
  )

  // Build ticker items — show leading outcome label + price
  const items = useMemo(() => {
    const list: Array<{ id: string; text: string; token: string; leadLabel: string; leadPercentage: number; styles: { dot: string; text: string }; thumb: { url: string; category: number } }> = []
    for (const m of otherMarkets) {
      const leadingOutcome = getLeadingOutcome(m)
      if (!leadingOutcome) continue
      const label = m.question.length > 50 ? m.question.slice(0, 50) + '...' : m.question
      list.push({
        id: m.id,
        text: label,
        token: m.tokenType ?? 'NEAR',
        leadLabel: leadingOutcome.label,
        leadPercentage: leadingOutcome.percentage,
        styles: leadingOutcome.styles,
        // The market's picture, as its card and the dashboard's Recent Activity show it.
        thumb: { url: getMarketThumbnail(m.question, m.category, m.thumbnailUrl), category: m.category },
      })
    }
    return list
  }, [otherMarkets])

  // Duplicate items for seamless loop
  const doubled = useMemo(() => [...items, ...items], [items])
  const itemHeight = 36 // px per item
  const totalHeight = items.length * itemHeight

  // After every hook: returning before them would change the hook count once the market list arrives (React throws).
  if (items.length === 0) return null

  return (
    <div className="mt-6 pt-5 border-t border-white/[0.04]">
      <p className="text-[10px] font-semibold text-surface-500 uppercase tracking-wider mb-3">Other Markets</p>
      <div
        className="relative overflow-hidden rounded-xl bg-white/[0.02] border border-white/[0.04]"
        style={{ height: Math.min(itemHeight * 4, totalHeight) }}
      >
        <div
          className="animate-ticker-up"
          style={{
            // @ts-ignore -- CSS custom property
            '--ticker-distance': `-${totalHeight}px`,
            animationDuration: `${items.length * 4}s`,
          } as React.CSSProperties}
        >
          {doubled.map((item, i) => (
            <button
              key={`${item.id}-${i}`}
              onClick={() => navigate(marketHref(item.id))}
              className="flex items-center gap-3 w-full px-3 text-left hover:bg-white/[0.03] transition-colors"
              style={{ height: itemHeight }}
            >
              <MarketThumbIcon url={item.thumb.url} category={item.thumb.category} className="h-6 w-6 rounded-md" testId="other-market-thumb" />
              <span className="flex-1 text-xs text-surface-300 truncate">{item.text}</span>
              <span className={cn('text-[11px] font-semibold shrink-0', item.styles.text)}>
                {item.leadLabel}
              </span>
              <span className={cn('text-xs font-bold tabular-nums shrink-0', item.styles.text)}>
                {formatPercentage(item.leadPercentage)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function MarketDetail() {
  const navigate = useNavigate()
  // The route param is the market's creating transaction hash (/market/<hash>) or, for older links, its id ("933" or
  // "933field"); an id is looked up in the UI spelling, so it opens without the market → hash index.
  const { marketId: routeParam } = useParams<{ marketId: string }>()
  // ?open=<bps,…>: the create page's link to open this market at the AI forecast (OpeningBanner).
  const [searchParams] = useSearchParams()
  // A market's page URL is its address (or a venue id): on Solana there is no transaction-hash addressing to resolve.
  const routeIsTx = false
  const [marketId, setMarketId] = useState<string | undefined>(() => (routeParam ? routeMarketId(routeParam) : undefined))
  const [routeNotFound, setRouteNotFound] = useState(false)
  const marketTxById = useMarketTx((s) => s.byId)
  useEffect(() => {
    setRouteNotFound(false)
    if (!routeParam) return
    setMarketId(routeMarketId(routeParam))
  }, [routeParam])
  const { wallet } = useWalletStore()
  const { addPendingBet, confirmPendingBet, removePendingBet } = useBetsStore()
  const { markets, fetchMarkets, addMarket, refreshMarket, isLoading: marketsLoading } = useRealMarketsStore()
  const { executeTransaction, pollTransactionStatus } = useAleoTransaction()

  // Turbo dispatch — /market/:marketId should transparently render the
  // TurboDetail view when the id belongs to the turbo contract. We probe
  // the turbo_markets mapping on mount (no wasted work for FAMM markets
  // since markets.find(…) also runs in parallel — whichever resolves
  // first wins). The probe is cheap: a single HTTP GET.
  const [turboSymbol, setTurboSymbol] = useState<string | null | 'loading'>('loading')
  useEffect(() => {
    if (!marketId) { setTurboSymbol(routeIsTx && !routeNotFound ? 'loading' : null); return }
    // Turbo is off: no probe (it would ask the Aleo-era turbo mapping about every venue id).
    if (!FEATURES.turbo) { setTurboSymbol(null); return }
    let cancelled = false
    ;(async () => {
      try {
        const sym = await getTurboSymbolFromMarketId(marketId)
        if (!cancelled) setTurboSymbol(sym)
      } catch {
        if (!cancelled) setTurboSymbol(null)
      }
    })()
    return () => { cancelled = true }
  }, [marketId, routeIsTx, routeNotFound])

  // Only the route's hash is shown as the creating transaction: the chain checked it (resolve). An id page's index link
  // is unchecked until the redirect below confirms it, and then the page is at /market/<hash>.
  const createTxHash = routeIsTx ? routeParam : undefined

  // An id link (/market/30field) moves to the market's transaction-hash URL once the chain confirms that hash; a link
  // the chain disproves is dropped (this effect then runs again without it), and one it cannot check yet stays put.
  useEffect(() => {
    if (!marketId || routeIsTx || turboSymbol !== null) return
    let hash: string | undefined
    try {
      hash = marketTxById[nearId(marketId)]
    } catch {
      return
    }
    if (!hash) {
      useMarketTx.getState().refresh([marketId])
      return
    }
    let cancelled = false
    useMarketTx.getState().confirm(marketId).then((checked) => {
      if (!cancelled && checked) navigate(`/market/${checked}`, { replace: true })
    })
    return () => { cancelled = true }
  }, [marketId, routeIsTx, turboSymbol, marketTxById]) // eslint-disable-line react-hooks/exhaustive-deps

  const [market, setMarket] = useState<Market | null>(null)
  const [selectedOutcome, setSelectedOutcome] = useState<number | null>(null)
  const [buyAmount, setBuyAmount] = useState('')
  const [slippage, setSlippage] = useState(1) // 1%
  const [step, setStep] = useState<TradeStep>('select')
  const [error, setError] = useState<string | null>(null)
  const [txId, setTxId] = useState<string | null>(null)
  const [liveExpired, setLiveExpired] = useState(false)

  // Additional data fetched on-demand
  const [resolution, setResolution] = useState<MarketResolutionData | null>(null)
  const [fees, setFees] = useState<MarketFeesData | null>(null)
  const [, setDispute] = useState<DisputeDataResult | null>(null)

  const [createdTimestamp, setCreatedTimestamp] = useState<string | null>(null)

  // The tabs card: chart/activity/discussion/rules, then the liquidity, resolve and creator-fee panels
  const [contentTab, setContentTab] = useState<'chart' | 'activity' | 'discussion' | 'rules' | 'report' | 'liquidity' | 'resolve' | 'fees'>('chart')

  // Sell shares state
  const [tradeMode, setTradeMode] = useState<'buy' | 'sell'>('buy')
  const [sellShareRecord, setSellShareRecord] = useState('')
  const [sellTokensDesired, setSellTokensDesired] = useState('')
  const [sellSlippage, setSellSlippage] = useState(2)
  const [sellStep, setSellStep] = useState<TradeStep>('select')
  const [sellError, setSellError] = useState<string | null>(null)
  const [sellTxId, setSellTxId] = useState<string | null>(null)
  const [walletShareRecords, setWalletShareRecords] = useState<ParsedOutcomeShare[]>([])
  const [isFetchingRecords, setIsFetchingRecords] = useState(false)
  const [fetchRecordError, setFetchRecordError] = useState<string | null>(null)

  // Bookmark state (the Share menu keeps its own)
  const [isBookmarked, setIsBookmarked] = useState(() => {
    const saved = localStorage.getItem('veiled_bookmarks')
    return saved ? (JSON.parse(saved) as string[]).includes(marketId || '') : false
  })
  // A /market/<hash> URL learns its market id after the page mounts.
  useEffect(() => {
    if (!marketId) return
    try {
      setIsBookmarked((JSON.parse(localStorage.getItem('veiled_bookmarks') || '[]') as string[]).includes(marketId))
    } catch { /* unreadable bookmarks */ }
  }, [marketId])

  // Ref for mobile scroll-to-trading
  const tradingPanelRef = useRef<HTMLDivElement>(null)
  const isWalletConnected = wallet.connected && Boolean(wallet.address)

  // Redirect handled by ProtectedRoute wrapper in App.tsx

  // Fetch markets if not loaded yet (e.g. page refresh directly on /market/:id)
  useEffect(() => {
    if (markets.length === 0) {
      fetchMarkets()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Find market
  useEffect(() => {
    const found = markets.find(m => m.id === marketId)
    if (found) {
      setMarket(found)
    }
  }, [marketId, markets])

  // A market the loaded list does not have yet (one created a moment ago, or a link to a newer venue market) is read
  // on its own, once, before the page says "Market Not Found". A venue market the list has is read again when the
  // page opens: its status moves without this tab (the clock, votes, a dispute, the admin).
  // The guard is a ref: the store updates these reads cause re-render the page before a state update would land.
  const lookupStarted = useRef<string | null>(null)
  const [lookedUp, setLookedUp] = useState<string | null>(null)
  useEffect(() => {
    if (!marketId || marketsLoading || markets.length === 0 || lookupStarted.current === marketId) return
    lookupStarted.current = marketId
    const listed = markets.find(m => m.id === marketId)
    if (listed) {
      if (listed.venue) void refreshMarket(marketId)
      setLookedUp(marketId)
      return
    }
    addMarket(marketId).finally(() => setLookedUp(marketId))
  }, [marketId, markets, marketsLoading, addMarket, refreshMarket])

  // Buys and sells the contract has counted for this market.
  const betCount = market?.totalBets ?? 0

  // Fetch created timestamp from explorer API
  useEffect(() => {
    if (!market?.transactionId) return
    const txId = market.transactionId
    if (!txId.startsWith('at1')) {
      setCreatedTimestamp(null)
      return
    }
    const fetchTimestamp = async () => {
      try {
        // Step 1: Find block hash from transaction ID
        const hashResp = await fetch(`${config.rpcUrl}/find/blockHash/${txId}`)
        if (!hashResp.ok) return
        const blockHash = (await hashResp.json()) as string
        if (!blockHash || typeof blockHash !== 'string') return

        // Step 2: Get block by hash → read timestamp from metadata
        const blockResp = await fetch(`${config.rpcUrl}/block/${blockHash.replace(/"/g, '')}`)
        if (!blockResp.ok) return
        const block = await blockResp.json()
        const ts = block?.header?.metadata?.timestamp
        if (ts && typeof ts === 'number') {
          const date = new Date(ts * 1000)
          setCreatedTimestamp(date.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))
        }
      } catch { /* silent */ }
    }
    fetchTimestamp()
  }, [market?.transactionId])

  // Fetch additional data (resolution, fees, dispute) when market loads
  useEffect(() => {
    if (!market?.id) return
    const fetchExtras = async () => {
      try {
        const [res, feesData, disputeData] = await Promise.all([
          getMarketResolution(market.id, getProgramIdForMarket((market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD', market.programId)),
          getMarketFees(market.id, getProgramIdForMarket((market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD', market.programId)),
          getMarketDispute(market.id, getProgramIdForMarket((market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD', market.programId)),
        ])
        if (res) setResolution(res)
        if (feesData) setFees(feesData)
        if (disputeData) setDispute(disputeData)
      } catch (err) {
        devWarn('[MarketDetail] Failed to fetch extras:', err)
      }
    }
    fetchExtras()
  }, [market?.id, market?.tokenType, market?.programId])

  // Live expiry check
  useEffect(() => {
    if (!market || market.status !== 1 || market.timeRemaining === 'Ended') return

    let cancelled = false
    const checkExpiry = async () => {
      try {
        const currentBlock = await getCurrentBlockHeight()
        if (!cancelled && market.deadline > 0n && currentBlock > market.deadline) {
          setLiveExpired(true)
        }
      } catch {
        // Ignore fetch errors
      }
    }

    checkExpiry()
    const interval = setInterval(checkExpiry, 30_000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [market?.id, market?.deadline, market?.status])

  const isExpired = market ? (liveExpired || market.timeRemaining === 'Ended' || market.status !== 1) : false
  // Once trading is over the panel names the market's stage (waiting for the result, resolved, cancelled).
  const closedCopy = closedPanelCopy(market?.status ?? 0)
  // Market Info's moments: created, trading closes/closed, and the last moment a venue market can be resolved.
  const times = market ? marketTimeRows(market, Math.floor(Date.now() / 1000)) : null
  const tokenType = (market?.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
  const marketProgramId = market ? getProgramIdForMarket(tokenType, market.programId) : getProgramIdForToken(tokenType)
  const governanceConfig = useMarketGovernanceConfig(tokenType)
  const totalFeePercent = Number(
    governanceConfig.protocolFeeBps + governanceConfig.creatorFeeBps + governanceConfig.lpFeeBps
  ) / 100
  // Buys pay only the protocol and creator fees; the LP fee is charged on sells (markets.rs act_buy / act_sell).
  const buyFeePercent = Number(governanceConfig.protocolFeeBps + governanceConfig.creatorFeeBps) / 100
  const feeSummary = `${buyFeePercent.toFixed(1)}% buy · ${totalFeePercent.toFixed(1)}% sell`
  // A venue market is created privately (no creator on chain): the Market Info card says so instead of "...".
  const creator = creatorDisplay(market?.creator)

  // Live countdown with seconds
  const liveTimeRemaining = useLiveCountdown(market?.deadlineTimestamp, market?.timeRemaining)

  // AMM price calculations
  const reserves: AMMReserves | null = useMemo(() => {
    if (!market) return null
    return {
      reserve_1: market.yesReserve,
      reserve_2: market.noReserve,
      reserve_3: market.reserve3 ?? 0n,
      reserve_4: market.reserve4 ?? 0n,
      num_outcomes: market.numOutcomes ?? 2,
    }
  }, [market])

  const prices = useMemo(() => {
    if (!reserves) return []
    return calculateAllPrices(reserves)
  }, [reserves])

  // Trade preview calculations
  const buyAmountMicro = useMemo(() => {
    const num = parseFloat(buyAmount) || 0
    return BigInt(Math.floor(num * 1_000_000))
  }, [buyAmount])
  // A private buy spends private notes only. Short of them, the ticket offers a separate public deposit first.
  const vault = useVault()
  const privateCfg = usePrivateConfig()
  // MKT_BUY: the relayer fee comes off the amount first and the venue's min_trade applies to the rest, so the smallest
  // buy is fee + min_trade (the relayer refuses less before anything is proved: out_amount > fee, BelowMinTrade).
  const relayerFees = useRelayerFees()
  const buyRelayFee = relayFeeFor(relayerFees, 'mkt_buy', privateCfg?.minFee ?? 0)
  const buyMinMicro = BigInt(minSpend(buyRelayFee, Number(governanceConfig.minTradeAmount)))
  const buyMeetsMinTrade = buyAmountMicro >= buyMinMicro
  const minDeposit = BigInt(privateCfg?.minDeposit ?? 0)
  const liveFunding = useFunding(buyAmountMicro, vault.snapshot?.balance ?? null, wallet.address ?? null, minDeposit)
  const [shortFunding, setShortFunding] = useState<Funding | null>(null)
  useEffect(() => setShortFunding(null), [buyAmountMicro])
  const funding = liveFunding ?? shortFunding

  const tradePreview = useMemo(() => {
    if (!reserves || !selectedOutcome || buyAmountMicro <= 0n) {
      return null
    }

    if (governanceConfig.pauseState || !buyMeetsMinTrade) {
      return null
    }

    // The market prices what reaches it: the amount less the relayer fee.
    const netIn = buyAmountMicro - BigInt(buyRelayFee)
    const sharesOut = calculateBuySharesOut(reserves, selectedOutcome, netIn, governanceConfig)
    const minShares = calculateMinSharesOut(sharesOut, slippage)
    const priceImpact = calculateBuyPriceImpact(reserves, selectedOutcome, netIn, governanceConfig)
    const feeBreakdown = calculateFees(netIn, governanceConfig)

    // Potential payout: winning shares redeem 1:1 (use minShares — matches on-chain record quantity)
    const potentialPayout = Number(minShares) / 1_000_000

    return {
      sharesOut,
      minShares,
      priceImpact,
      fees: feeBreakdown,
      potentialPayout,
    }
  }, [reserves, selectedOutcome, buyAmountMicro, slippage, governanceConfig, buyMeetsMinTrade, buyRelayFee])

  // ---- Sell computed values ----
  const parsedShareRecord = useMemo(() => {
    if (!sellShareRecord) return null
    const outcomeMatch = sellShareRecord.match(/outcome:\s*(\d+)u8/)
    const qtyMatch = sellShareRecord.match(/quantity:\s*(\d+)u128/)
    const marketMatch = sellShareRecord.match(/market_id:\s*(\d+field)/)
    if (!outcomeMatch || !qtyMatch) return null
    return {
      outcome: parseInt(outcomeMatch[1]),
      quantity: BigInt(qtyMatch[1]),
      marketId: marketMatch ? marketMatch[1] : null,
    }
  }, [sellShareRecord])

  // What the sell tab offers: one row per outcome held, the total over every share note of that outcome. The row's
  // record is the largest note's, carrying the total: the executor finds the note by its commitment and sells up to
  // everything held on that outcome, across notes.
  const heldByOutcome = useMemo(() => {
    const by = new Map<number, { outcome: number; quantity: bigint; top: bigint; plaintext: string }>()
    for (const rec of walletShareRecords) {
      const cur = by.get(rec.outcome)
      if (!cur) by.set(rec.outcome, { outcome: rec.outcome, quantity: rec.quantity, top: rec.quantity, plaintext: rec.plaintext })
      else {
        cur.quantity += rec.quantity
        if (rec.quantity > cur.top) { cur.top = rec.quantity; cur.plaintext = rec.plaintext }
      }
    }
    return [...by.values()]
      .sort((a, b) => a.outcome - b.outcome)
      .map((h) => ({ outcome: h.outcome, quantity: h.quantity, record: h.plaintext.replace(/quantity:\s*\d+u128/, `quantity: ${h.quantity}u128`) }))
  }, [walletShareRecords])

  const sellMaxTokens = useMemo(() => {
    if (!reserves || !parsedShareRecord || parsedShareRecord.quantity <= 0n) return 0n
    return calculateMaxTokensDesired(reserves, parsedShareRecord.outcome, parsedShareRecord.quantity, governanceConfig)
  }, [reserves, parsedShareRecord, governanceConfig])

  const sellTokensMicro = useMemo(() => {
    const num = parseFloat(sellTokensDesired) || 0
    return BigInt(Math.floor(num * 1_000_000))
  }, [sellTokensDesired])
  const sellMeetsMinTrade = sellTokensMicro >= governanceConfig.minTradeAmount

  const sellPreview = useMemo(() => {
    if (!reserves || !parsedShareRecord || sellTokensMicro <= 0n) return null
    if (governanceConfig.pauseState || !sellMeetsMinTrade) return null
    const sharesNeeded = calculateSellSharesNeeded(reserves, parsedShareRecord.outcome, sellTokensMicro, governanceConfig)
    if (sharesNeeded <= 0n) return null
    const maxSharesUsed = (sharesNeeded * BigInt(Math.floor((100 + sellSlippage) * 100))) / 10000n
    const netTokens = calculateSellNetTokens(sellTokensMicro, governanceConfig)
    const fees = calculateFees(sellTokensMicro, governanceConfig)
    const priceImpact = calculateSellPriceImpact(reserves, parsedShareRecord.outcome, sellTokensMicro, governanceConfig)
    return {
      sharesNeeded,
      maxSharesUsed,
      netTokens,
      fees,
      priceImpact,
      exceedsBalance: maxSharesUsed > parsedShareRecord.quantity,
    }
  }, [reserves, parsedShareRecord, sellTokensMicro, sellSlippage, governanceConfig, sellMeetsMinTrade])
  // MKT_SELL pays the relayer fee from the USDC it releases: a sale that does not release more is refused.
  const sellRelayFee = relayFeeFor(relayerFees, 'mkt_sell', privateCfg?.minFee ?? 0)
  const sellCoversFee = !sellPreview || sellPreview.netTokens > BigInt(sellRelayFee)

  // Sell handler
  const handleSellShares = async () => {
    if (!market || !parsedShareRecord || sellTokensMicro <= 0n || !sellPreview) return

    setSellStep('processing')
    setSellError(null)

    try {
      if (!wallet.address) {
        throw new Error('Connect your wallet before selling shares.')
      }

      if (sellPreview.exceedsBalance) {
        throw new Error(
          `Need ${formatCredits(sellPreview.maxSharesUsed)} shares (with ${sellSlippage}% slippage) but only have ${formatCredits(parsedShareRecord.quantity)}.`
        )
      }

      if (governanceConfig.pauseState) {
        throw new Error('Trading is currently paused by governance.')
      }

      if (!sellMeetsMinTrade) {
        throw new Error(
          `Minimum trade amount is ${(Number(governanceConfig.minTradeAmount) / 1_000_000).toFixed(6)} ${tokenSymbol}.`
        )
      }

      if (!sellCoversFee) {
        throw new Error(`This sale would not cover the ${formatUsdc(sellRelayFee)} relayer fee. Sell more.`)
      }

      const tokenType = (market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
      const sellProgramId = getProgramIdForToken(tokenType)
      const feeConfig = await getMarketGovernanceConfig(sellProgramId)
      // A venue sell spends a number of shares: the shares the typed amount needs (the relayer's quote sets the floor).
      const { functionName, inputs, programId } = buildSellSharesInputs(
        sellShareRecord,
        sellTokensMicro,
        market.venue ? sellPreview.sharesNeeded : sellPreview.maxSharesUsed,
        tokenType,
        feeConfig,
      )

      const result = await executeTransaction({
        program: programId,
        function: functionName,
        inputs,
        fee: 1.5,
      })

      if (result?.transactionId) {
        setSellTxId(result.transactionId)
        setSellStep('pending')

        // Record sell in My Bets
        const outcomeStr = outcomeToString(parsedShareRecord.outcome)
        addPendingBet({
          id: result.transactionId,
          marketId: market.id,
          amount: sellTokensMicro,
          outcome: outcomeStr,
          placedAt: Date.now(),
          status: 'pending',
          type: 'sell',
          marketQuestion: market.question,
          sharesSold: sellPreview.maxSharesUsed,
          tokensReceived: sellPreview.netTokens - BigInt(sellRelayFee),
          tokenType: market.tokenType || 'NEAR',
        })

        const sellTxId = result.transactionId
        pollTransactionStatus(sellTxId, async (status, onChainTxId) => {
          if (onChainTxId) setSellTxId(onChainTxId)
          if (status === 'confirmed') {
            confirmPendingBet(sellTxId, onChainTxId)
            setSellStep('success')
            // The pool moved: read the market again so the odds and liquidity on this page are current.
            void refreshMarket(market.id)
          } else if (status === 'failed') {
            removePendingBet(sellTxId)
            setSellError('Transaction failed on-chain.')
            setSellStep('error')
          } else {
            devWarn('[Sell] Transaction status still unknown, keeping sell pending:', sellTxId)
            setSellStep('pending')
          }
        }, 30, 10_000)
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      console.error('Sell failed:', err)
      setSellError(err instanceof Error ? err.message : 'Failed to sell shares')
      setSellStep('error')
    }
  }

  const resetSell = () => {
    setSellShareRecord('')
    setSellTokensDesired('')
    setSellStep('select')
    setSellError(null)
    setSellTxId(null)
    setWalletShareRecords([])
    setFetchRecordError(null)
  }

  const handleFetchRecords = async () => {
    if (!isWalletConnected) {
      setFetchRecordError('Connect your wallet to load private share positions for this market.')
      return
    }

    setIsFetchingRecords(true)
    setFetchRecordError(null)
    try {
      const { fetchOutcomeShareRecords } = await import('@/lib/solana/share-records')
      // Use correct program ID based on market token type
      const tokenType = market?.tokenType || 'USDCX'
      const programId = getProgramIdForToken(tokenType as 'NEAR' | 'USDCX' | 'USAD')
      const records = await fetchOutcomeShareRecords(programId, market?.id)
      setWalletShareRecords(records)
      if (records.length === 0) {
        setFetchRecordError('You hold no shares in this market. Buy first: selling sells shares you hold back to the pool.')
      }
    } catch (err) {
      console.error('[Sell] Failed to fetch records:', err)
      setFetchRecordError(err instanceof Error ? err.message : 'Failed to fetch records from wallet')
    } finally {
      setIsFetchingRecords(false)
    }
  }

  // Auto-fetch share records when switching to sell tab
  useEffect(() => {
    if (tradeMode === 'sell' && isWalletConnected && walletShareRecords.length === 0 && !isFetchingRecords && market) {
      handleFetchRecords()
    }
  }, [tradeMode, market?.id, isWalletConnected])

  // The tab says which market this is (the link card's title, kept after the app loads); a turbo id's page sets its own.
  usePageTitle(market?.question, !(turboSymbol && turboSymbol !== 'loading'))

  // Turbo dispatch: if the probe resolved a turbo symbol for this market_id,
  // render TurboDetail transparently. The /market/:marketId URL stays in the
  // browser bar — this is what unifies turbo + FAMM market links.
  if (turboSymbol && turboSymbol !== 'loading') {
    return <TurboDetail symbolOverride={turboSymbol as TurboSymbol} />
  }

  if (!market) {
    // If the turbo probe is still in flight, wait for it before deciding
    // "Market Not Found". Otherwise a turbo market_id briefly flashes the
    // not-found screen while the probe resolves.
    if (turboSymbol === 'loading') {
      return (
        <div className="min-h-screen bg-surface-950 flex flex-col">
          <DashboardHeader />
          <main className="flex-1 pt-20 flex items-center justify-center">
            <div className="skeleton h-6 w-48 rounded" />
          </main>
          <Footer />
        </div>
      )
    }
    // Still loading markets — show skeleton instead of "Not Found"
    if (marketsLoading || markets.length === 0 || (marketId && lookedUp !== marketId)) {
      return (
        <div className="min-h-screen bg-surface-950 flex flex-col">
          <DashboardHeader />
          <main className="flex-1 pt-20">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
              <div className="skeleton h-8 w-32 rounded-lg mb-6" />
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                <div className="lg:col-span-2 space-y-6">
                  {/* Header skeleton */}
                  <div className="glass-card p-6 space-y-4">
                    <div className="flex gap-2">
                      <div className="skeleton h-6 w-20 rounded-full" />
                      <div className="skeleton h-6 w-16 rounded-full" />
                    </div>
                    <div className="skeleton h-8 w-4/5 rounded" />
                    <div className="skeleton h-4 w-full rounded" />
                    <div className="skeleton h-4 w-2/3 rounded" />
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
                      {[...Array(4)].map((_, i) => <div key={i} className="skeleton h-16 rounded-xl" />)}
                    </div>
                  </div>
                  {/* Donut skeleton */}
                  <div className="glass-card p-6">
                    <div className="flex flex-col sm:flex-row items-center gap-6">
                      <div className="skeleton w-48 h-48 rounded-full flex-shrink-0" />
                      <div className="flex-1 space-y-3 w-full">
                        {[...Array(3)].map((_, i) => <div key={i} className="skeleton h-8 rounded-lg" />)}
                      </div>
                    </div>
                  </div>
                  {/* Pool breakdown skeleton */}
                  <div className="glass-card p-6 space-y-4">
                    <div className="skeleton h-5 w-32 rounded" />
                    {[...Array(2)].map((_, i) => <div key={i} className="skeleton h-8 rounded-lg" />)}
                  </div>
                </div>
                {/* Sidebar skeleton */}
                <div className="space-y-4">
                  <div className="glass-card p-6 space-y-4">
                    <div className="flex gap-2">
                      <div className="skeleton h-10 flex-1 rounded-lg" />
                      <div className="skeleton h-10 flex-1 rounded-lg" />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="skeleton h-20 rounded-xl" />
                      <div className="skeleton h-20 rounded-xl" />
                    </div>
                    <div className="skeleton h-12 rounded-xl" />
                    <div className="skeleton h-12 rounded-lg" />
                  </div>
                </div>
              </div>
            </div>
          </main>
          <Footer />
        </div>
      )
    }

    return (
      <div className="min-h-screen bg-surface-950 flex flex-col">
        <DashboardHeader />
        <main className="flex-1 pt-20 flex items-center justify-center">
          <div className="text-center">
            <AlertCircle className="w-12 h-12 text-surface-500 mx-auto mb-4" />
            <h2 className="text-xl font-semibold text-white mb-2">Market Not Found</h2>
            <p className="text-surface-400 mb-6">The market you're looking for doesn't exist.</p>
            <button onClick={() => navigate('/dashboard')} className="btn-primary">
              Back to Markets
            </button>
          </div>
        </main>
        <Footer />
      </div>
    )
  }

  const tokenSymbol = getTokenSymbol(tokenType)
  const isStablecoin = tokenType === 'USDCX' || tokenType === 'USAD'
  const numOutcomes = market.numOutcomes ?? 2
  const outcomeLabels = market.outcomeLabels ?? (numOutcomes === 2 ? ['Yes', 'No'] : Array.from({ length: numOutcomes }, (_, i) => `Outcome ${i + 1}`))
  const openTarget = market.venue ? parseOpenTarget(searchParams.get('open'), numOutcomes) : null

  // Buy shares via wallet
  const handleBuyShares = async () => {
    if (!market || !selectedOutcome || buyAmountMicro <= 0n || isExpired || !tradePreview) return

    setStep('processing')
    setError(null)
    let releaseSelectedRecord: (() => void) | null = null

    try {
      if (!wallet.address) {
        throw new Error('Connect your wallet before placing a trade.')
      }

      if (!market.venue) {
        throw new Error('This market cannot accept trades here. Open it from the markets list and try again.')
      }

      if (governanceConfig.pauseState) {
        throw new Error('Trading is currently paused by governance.')
      }

      // Pre-flight: Verify market deadline
      let currentBlock: bigint
      try {
        currentBlock = await getCurrentBlockHeight()
      } catch {
        throw new Error('Cannot verify market deadline - network error fetching block height.')
      }
      if (market.deadline > 0n && currentBlock > market.deadline) {
        throw new Error(`Market trading deadline has passed (current block: ${currentBlock}, deadline: ${market.deadline}).`)
      }

      // Pre-flight: Verify market status is ACTIVE
      if (market.status !== 1) {
        const statusNames: Record<number, string> = { 2: 'Closed', 3: 'Resolved', 4: 'Cancelled', 5: 'Pending Resolution' }
        throw new Error(`Market is ${statusNames[market.status] || 'not active'} (status: ${market.status}).`)
      }

      // Pre-flight: the relayer fee plus the venue's minimum trade
      if (!buyMeetsMinTrade) {
        throw new Error(`The smallest buy is ${formatUsdc(buyMinMicro)}: the relayer fee plus the market's minimum trade.`)
      }

      // Pre-flight: no public gas check. Private trades are relayed, and the relayer pays the gas.

      if (isStablecoin) {
        // The buy spends private notes only (the wallet's public mUSDC is never touched): check the private balance,
        // and when it is short, name both balances and offer the deposit as its own step.
        const { privateUsdcBalance } = await import('@/lib/solana/wallet-records')
        const held = await privateUsdcBalance()
        if (held !== null && buyAmountMicro > held) {
          throw new FundingShortError(await checkFunding(buyAmountMicro, held, wallet.address, minDeposit))
        }
      }

      // Build inputs
      let functionName: string
      let inputs: string[]

      {
        // The quote's shares and the slippage floor: the relayer refuses a fill below minShares.
        const expectedShares = tradePreview.sharesOut
        const result = buildBuySharesInputs(
          market.id,
          selectedOutcome,
          buyAmountMicro,
          expectedShares,
          tradePreview.minShares,
          tokenType as 'NEAR' | 'USDCX' | 'USAD',
        )
        functionName = result.functionName
        inputs = result.inputs

        // v29: USDCX private buy — append Token record + MerkleProof to inputs
        if (tokenType === 'USDCX') {
          const { findTokenRecord, reserveTokenRecord, releaseTokenRecord } = await import('@/lib/private-stablecoin')
          const tokenRecord = await findTokenRecord('USDCX', buyAmountMicro)
          if (tokenRecord) {
            if (!wallet.address) {
              throw new Error('Wallet address is unavailable. Please reconnect your wallet and try again.')
            }
            reserveTokenRecord('USDCX', tokenRecord)
            releaseSelectedRecord = () => releaseTokenRecord('USDCX', tokenRecord)
            inputs.push(tokenRecord)
            inputs.push(await buildMerkleProofsForAddress(wallet.address))
            devWarn('[Trade] USDCX PRIVATE buy — Token record + MerkleProof appended')
          } else {
            const { privateUsdcBalance } = await import('@/lib/solana/wallet-records')
            throw new FundingShortError(await checkFunding(buyAmountMicro, (await privateUsdcBalance()) ?? 0n, wallet.address, minDeposit))
          }
        }

        // USAD v8: private buy — append Token record + MerkleProof (same as USDCX)
        if (tokenType === 'USAD') {
          const { findTokenRecord, reserveTokenRecord, releaseTokenRecord } = await import('@/lib/private-stablecoin')
          const tokenRecord = await findTokenRecord('USAD', buyAmountMicro)
          if (tokenRecord) {
            if (!wallet.address) {
              throw new Error('Wallet address is unavailable. Please reconnect your wallet and try again.')
            }
            reserveTokenRecord('USAD', tokenRecord)
            releaseSelectedRecord = () => releaseTokenRecord('USAD', tokenRecord)
            inputs.push(tokenRecord)
            inputs.push(await buildMerkleProofsForAddress(wallet.address))
            devWarn('[Trade] USAD PRIVATE buy — Token record + MerkleProof appended')
          } else {
            throw new Error(
              `Not enough ${getTokenSymbol(tokenType)} for this trade (need ${Number(buyAmountMicro) / 1_000_000} ${getTokenSymbol(tokenType)}). ` +
              `Add ${getTokenSymbol(tokenType)} to your wallet or private balance (Portfolio) first.`
            )
          }
        }
      }

      devWarn('[Trade] Submitting:', { function: functionName, inputs: inputs.map((i, idx) => idx >= 6 ? `[${i.length} chars]` : i) })

      let result: any
      {
        // v7: Single TX — all bet inputs private, USAD uses transfer_public_as_signer
        const programId = getProgramIdForToken(tokenType)
        result = await executeTransaction({
          program: programId,
          function: functionName,
          inputs,
          fee: 1.5,
          recordIndices: [6],
        })
      }

      if (result?.transactionId) {
        const submittedTxId = result.transactionId

        addPendingBet({
          id: submittedTxId,
          marketId: market.id,
          amount: buyAmountMicro,
          outcome: outcomeToString(selectedOutcome ?? 1),
          placedAt: Date.now(),
          status: 'pending',
          marketQuestion: market.question,
          sharesReceived: tradePreview.minShares,  // matches on-chain OutcomeShare.quantity (= expected_shares)
          lockedMultiplier: tradePreview.potentialPayout / (Number(buyAmountMicro) / 1_000_000),
          tokenType: market.tokenType || 'NEAR',
        })

        setTxId(result.transactionId)
        setStep('pending')

        pollTransactionStatus(submittedTxId, async (status, onChainTxId) => {
          if (onChainTxId) setTxId(onChainTxId)

          if (status === 'confirmed') {
            confirmPendingBet(submittedTxId, onChainTxId)
            setStep('success')
            void refreshMarket(market.id)
          } else if (status === 'failed') {
            removePendingBet(submittedTxId)
            let diagMsg = 'Transaction failed.'
            try {
              let txDiagnosis: { found: boolean; status: string; message?: string } | null = null
              if (onChainTxId) {
                try { txDiagnosis = await diagnoseTransaction(onChainTxId) } catch {}
              }
              const txNote = onChainTxId ? `\n\nTransaction: ${onChainTxId}` : ''
              if (onChainTxId && txDiagnosis) {
                diagMsg = `Transaction was ${txDiagnosis.status === 'rejected' ? 'REJECTED (finalize aborted)' : 'failed'}.${txNote}`
              } else {
                diagMsg = 'Wallet could not complete this transaction. Please try again.' + txNote
              }
            } catch {
              diagMsg = 'Transaction failed. Could not diagnose the exact cause.'
            }
            setError(diagMsg)
            setStep('error')
          } else {
            devWarn('[Trade] Transaction status still unknown, keeping buy pending:', submittedTxId)
            setStep('pending')
          }
        }, 30, 10_000)
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      releaseSelectedRecord?.()
      if (err instanceof FundingShortError) {
        // Nothing was proved or sent: back to the ticket, which offers the deposit (or names both balances).
        setShortFunding(err.funding)
        setStep('select')
        return
      }
      console.error('Trade failed:', err)
      setError(err instanceof Error ? err.message : 'Failed to buy shares')
      setStep('error')
    }
  }

  const resetTrade = () => {
    setSelectedOutcome(null)
    setBuyAmount('')
    setStep('select')
    setError(null)
    setTxId(null)
  }

  // Only amounts that cover the relayer fee and the venue's minimum trade (0.24 to 0.45 USDC at SOL $57 to $150).
  const quickAmounts = quickAmountsFrom([0.5, 1, 2, 5, 10, 25], Number(buyMinMicro), 5)

  // Determine which panels to show based on market status
  // A cancelled market keeps the tab: its voters and disputer take their bonds back there.
  const showResolve = isExpired
    || market.status === MARKET_STATUS.CLOSED
    || market.status === MARKET_STATUS.PENDING_RESOLUTION
    || market.status === MARKET_STATUS.PENDING_FINALIZATION
    || market.status === MARKET_STATUS.RESOLVED
    || market.status === MARKET_STATUS.CANCELLED
  // v33: showDispute removed — challenge is in ResolvePanel
  const showCreatorFees = market.status === MARKET_STATUS.RESOLVED && fees && wallet.address === market.creator
  const canTrade = market.status === MARKET_STATUS.ACTIVE && !isExpired
  // v33: Show liquidity tab for ALL statuses — LP needs to see positions and withdraw
  const showLiquidity = true
  const contentTabs = [
    { id: 'chart' as const, label: 'Price Chart', icon: Activity },
    { id: 'activity' as const, label: 'Activity', icon: Zap },
    { id: 'discussion' as const, label: 'Discussion', icon: MessageSquare },
    { id: 'rules' as const, label: 'Rules', icon: FileText },
    ...(FEATURES.venueMarkets && market.venue ? [{ id: 'report' as const, label: 'Settlement report', icon: ScrollText }] : []),
    ...(showLiquidity && FEATURES.liquidity ? [{ id: 'liquidity' as const, label: canTrade ? 'Liquidity' : 'Withdraw LP', icon: Droplets }] : []),
    ...(showResolve && FEATURES.resolution ? [{ id: 'resolve' as const, label: 'Resolve', icon: CheckCircle2 }] : []),
    ...(showCreatorFees && FEATURES.resolution ? [{ id: 'fees' as const, label: 'Creator Fees', icon: Coins }] : []),
  ]
  // A tab that is no longer offered (the wallet that owns the creator fees disconnected) falls back to the chart.
  const shownTab = contentTabs.some((tab) => tab.id === contentTab) ? contentTab : 'chart'

  // Re-fetch market + resolution data after a resolution action
  const refreshExtras = async () => {
    if (!market?.id) return
    try {
      // Refresh markets to get updated status (e.g. ACTIVE → CLOSED)
      await fetchMarkets()
      const [res, feesData, disputeData] = await Promise.all([
        getMarketResolution(market.id, marketProgramId),
        getMarketFees(market.id, marketProgramId),
        getMarketDispute(market.id, marketProgramId),
      ])
      if (res) setResolution(res)
      if (feesData) setFees(feesData)
      if (disputeData) setDispute(disputeData)
    } catch (err) {
      devWarn('[MarketDetail] Failed to refresh extras:', err)
    }
  }

  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />

      <main className="flex-1 pt-20">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Back Button */}
          <motion.button
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            onClick={() => navigate('/dashboard')}
            className="flex items-center gap-2 text-surface-400 hover:text-white transition-colors mb-6"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Markets</span>
          </motion.button>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Main Content */}
            <div className="lg:col-span-2 space-y-6">
              {/* Market Header */}
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="glass-card p-6"
              >
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div className="flex items-center gap-3">
                    <span className={cn(
                      "px-3 py-1 text-sm font-medium rounded-full border",
                      categoryColors[market.category]
                    )}>
                      {categoryNames[market.category]}
                    </span>
                    <MarketStatusBadgeWrapper status={market.status} />
                    {market.tags?.map(tag => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 text-xs font-medium rounded-full bg-white/[0.04] text-surface-300 border border-white/[0.04]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <MarketStatusBadgeWrapper status={market.status} />
                  </div>
                </div>

                <div className="flex gap-3 mb-2">
                  {(() => {
                    const thumbUrl = getMarketThumbnail(market.question, market.category, market.thumbnailUrl)
                    const useContain = isContainThumbnail(thumbUrl)
                    return (
                      <div className={cn('w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-white/[0.06] bg-surface-800', useContain && 'p-1.5 flex items-center justify-center')}>
                        <img src={thumbUrl} alt="" className={cn('w-full h-full', useContain ? 'object-contain' : 'object-cover')} loading="lazy" onError={thumbnailFallback(market.category)} />
                      </div>
                    )
                  })()}
                  <h1 className="text-base md:text-lg font-semibold text-white leading-snug">
                    {market.question}
                  </h1>
                </div>

                {market.description && (
                  <HeroDescription text={market.description} />
                )}

                {/* Crypto Live Price Chart (keyed: it calls hooks after an early return, so a market-to-market move must remount it) */}
                <CryptoPriceChart
                  key={market.id}
                  question={market.question}
                  category={market.category}
                  className="mb-6"
                />

                {/* Stats */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="p-4 rounded-xl bg-white/[0.02]">
                    <div className="flex items-center gap-2 text-surface-400 text-sm mb-1">
                      <TrendingUp className="w-4 h-4" />
                      <span>Volume</span>
                    </div>
                    <p className="text-lg font-bold text-white">
                      {formatCredits(market.totalVolume)} {tokenSymbol}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-white/[0.02]">
                    <div className="flex items-center gap-2 text-surface-400 text-sm mb-1">
                      <Droplets className="w-4 h-4" />
                      <span>{(market.status === MARKET_STATUS.RESOLVED || market.status === MARKET_STATUS.CANCELLED) ? 'Remaining' : 'Liquidity'}</span>
                    </div>
                    <p className="text-lg font-bold text-white">
                      {formatCredits(
                        (market.status === MARKET_STATUS.RESOLVED || market.status === MARKET_STATUS.CANCELLED)
                          && market.remainingCredits !== undefined
                          ? market.remainingCredits
                          : (market.totalLiquidity ?? 0n)
                      )} {tokenSymbol}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-white/[0.02]">
                    <div className="flex items-center gap-2 text-surface-400 text-sm mb-1">
                      <Clock className="w-4 h-4" />
                      <span>Ends In</span>
                    </div>
                    <p className="text-lg font-bold text-white">
                      {liveTimeRemaining}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-white/[0.02]">
                    <div className="flex items-center gap-2 text-surface-400 text-sm mb-1">
                      <Info className="w-4 h-4" />
                      <span>Outcomes</span>
                    </div>
                    <p className="text-lg font-bold text-white">
                      {numOutcomes}
                    </p>
                  </div>
                </div>

                {/* Market News Ticker */}
                {markets.length > 1 && (
                  <MarketNewsTicker markets={markets} currentMarketId={market.id} />
                )}

                {/* Action buttons */}
                <div className="flex items-center gap-3 mt-6 pt-6 border-t border-white/[0.04]">
                  <ShareMenu
                    // The URL this page was checked at: its confirmed hash, else the id (never an unchecked index link).
                    url={shareUrlFor(createTxHash ? `/market/${createTxHash}` : marketPath(market.id, {}))}
                    title={market.question}
                    text={marketShareText({
                      question: market.question,
                      outcomeLabels,
                      prices: prices.length ? prices : market.outcomePrices,
                      state: market.status === MARKET_STATUS.RESOLVED ? 'resolved'
                        : market.status === MARKET_STATUS.CANCELLED ? 'cancelled'
                        : isExpired ? 'closed' : 'open',
                    })}
                  />
                  <button
                    onClick={() => {
                      const saved = JSON.parse(localStorage.getItem('veiled_bookmarks') || '[]') as string[]
                      const updated = isBookmarked ? saved.filter(id => id !== market.id) : [...saved, market.id]
                      localStorage.setItem('veiled_bookmarks', JSON.stringify(updated))
                      setIsBookmarked(!isBookmarked)
                    }}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs text-surface-400 hover:text-white hover:bg-white/[0.04] transition-all duration-200"
                  >
                    {isBookmarked ? <BookmarkCheck className="w-3.5 h-3.5 text-yellow-400" /> : <Bookmark className="w-3.5 h-3.5" />}
                    {isBookmarked ? 'Saved' : 'Watchlist'}
                  </button>
                </div>
              </motion.div>

              {/* Solana: the venue market's evidence pot, the AI forecast next to the price (EVIDENCE-DESIGN §5) */}
              {FEATURES.evidence && market.venue && (
                <EvidencePanel key={market.id} marketId={market.id} labels={outcomeLabels} prices={prices} />
              )}

              {/* ═══ CONTENT TABS: Price Chart | Activity | Discussion | Rules | Liquidity | Resolve | Creator Fees ═══ */}
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.1 }}
                className="glass-card overflow-hidden"
              >
                {/* Tab bar */}
                <div className="flex items-center gap-1 p-1.5 mx-4 mt-4 rounded-xl bg-white/[0.02] border border-white/[0.04] overflow-x-auto">
                  {contentTabs.map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setContentTab(tab.id)}
                      className={cn(
                        'flex flex-shrink-0 items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-all duration-200',
                        shownTab === tab.id
                          ? 'bg-white/[0.06] text-white'
                          : 'text-surface-500 hover:text-surface-300'
                      )}
                    >
                      <tab.icon className="w-3.5 h-3.5" />
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="p-4 lg:p-6">
                  {/* Price Chart tab */}
                  {shownTab === 'chart' && (
                    <div className="space-y-6">
                <h2 className="text-lg font-semibold text-white mb-4">Market Sentiment</h2>

                {/* Donut chart + pool data visualization */}
                <ProbabilityDonut
                  marketId={market.id}
                  numOutcomes={numOutcomes}
                  outcomeLabels={outcomeLabels}
                  prices={prices}
                  reserves={[market.yesReserve, market.noReserve, market.reserve3, market.reserve4].slice(0, market.numOutcomes)}
                  totalLiquidity={
                    (market.status === MARKET_STATUS.RESOLVED || market.status === MARKET_STATUS.CANCELLED)
                      && market.remainingCredits !== undefined
                      ? market.remainingCredits
                      : (market.totalLiquidity ?? 0n)
                  }
                  totalVolume={market.totalVolume}
                  tokenSymbol={getTokenSymbol(market.tokenType)}
                />

              {/* The pool: prices and the shares it holds */}
                <OddsChart
                  numOutcomes={numOutcomes}
                  outcomeLabels={outcomeLabels}
                  reserves={[market.yesReserve, market.noReserve, market.reserve3 || 0n, market.reserve4 || 0n].slice(0, numOutcomes)}
                  prices={prices}
                  totalVolume={market.totalVolume}
                  totalBets={betCount}
                  tokenSymbol={tokenSymbol}
                  className="rounded-xl border border-white/[0.04] p-5"
                />
                    </div>
                  )}

                  {/* Activity tab */}
                  {shownTab === 'activity' && (
                    <div className="space-y-4">
                      {(() => {
                        const { userBets, pendingBets } = useBetsStore.getState()
                        const marketBets = [...pendingBets, ...userBets]
                          .filter(b => b.marketId === market.id)
                          .sort((a, b) => b.placedAt - a.placedAt)

                        const getTimeAgo = (ts: number) => {
                          const diff = Date.now() - ts
                          if (diff < 60_000) return 'just now'
                          if (diff < 3600_000) return `${Math.floor(diff / 60_000)} min ago`
                          if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`
                          return `${Math.floor(diff / 86400_000)}d ago`
                        }

                        const hasVolume = market.totalVolume > 0n
                        const totalTraders = Math.max(betCount, market.totalBets || 0)
                        const otherTraders = Math.max(0, totalTraders - marketBets.length)
                        const volumeDisplay = (Number(market.totalVolume) / 1_000_000).toFixed(1)

                        return (
                          <>
                            {/* Your Trades */}
                            {marketBets.length > 0 && (
                              <>
                                <p className="text-2xs font-heading font-semibold text-surface-400 uppercase tracking-wider">Your Trades</p>
                                {marketBets.map((bet, i) => {
                                  const outcomeSummary = getOutcomeSummaryForBet(market, bet.outcome)
                                  const label = outcomeSummary?.label || bet.outcome.toUpperCase()
                                  const isSell = bet.type === 'sell'
                                  const amount = Number(bet.amount) / 1_000_000
                                  const shares = bet.sharesReceived ? Number(bet.sharesReceived) / 1_000_000 : amount
                                  const badgeText = isSell ? 'S' : String(outcomeSummary?.outcome ?? '?')
                                  const outcomeColor = outcomeSummary?.styles

                                  return (
                                    <motion.div key={bet.id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.04 }}
                                      className="flex items-center gap-4 px-4 py-3 rounded-xl bg-white/[0.01] hover:bg-white/[0.02] transition-colors duration-200">
                                      <div className={cn(
                                        'w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold',
                                        isSell
                                          ? 'bg-purple-500/10 text-purple-400'
                                          : outcomeColor
                                            ? `${outcomeColor.bg} ${outcomeColor.text}`
                                            : 'bg-white/[0.06] text-surface-300'
                                      )}>
                                        {badgeText}
                                      </div>
                                      <div className="flex-1 min-w-0">
                                        <p className="text-sm text-white">
                                          <span className="text-surface-400">You</span>
                                          {isSell ? ' sold ' : ' bought '}
                                          <span className={cn('font-semibold', outcomeColor?.text || 'text-white')}>
                                            {shares.toFixed(1)} {label}
                                          </span>
                                        </p>
                                        <p className="text-xs text-surface-500">{getTimeAgo(bet.placedAt)}</p>
                                      </div>
                                      <span className="text-sm font-heading font-medium text-white tabular-nums">
                                        {amount.toFixed(2)} {tokenSymbol}
                                      </span>
                                    </motion.div>
                                  )
                                })}
                              </>
                            )}

                            {/* Solana: a venue market's public (relayed) trades, from /v1/venue/markets/:id/trades */}
                            {FEATURES.venueMarkets && /^\d+$/.test(market.id) && (
                              <VenueTrades marketId={market.id} labels={outcomeLabels} />
                            )}

                            {/* Other traders info */}
                            {(hasVolume || otherTraders > 0) && (
                              <div className="rounded-xl p-4 mt-2" style={{ background: 'linear-gradient(135deg, rgba(201, 168, 76, 0.04), rgba(0, 220, 130, 0.02))', border: '1px solid rgba(201, 168, 76, 0.08)' }}>
                                <div className="flex items-center gap-3">
                                  <div className="w-10 h-10 rounded-xl bg-brand-400/[0.08] flex items-center justify-center flex-shrink-0">
                                    <Shield className="w-5 h-5 text-brand-400" />
                                  </div>
                                  <div className="flex-1">
                                    <p className="text-sm font-medium text-white">
                                      {otherTraders > 0
                                        ? `${otherTraders} other trader${otherTraders > 1 ? 's' : ''} bought shares in this market`
                                        : 'Other traders have bought shares in this market'}
                                    </p>
                                    <p className="text-xs text-surface-400 mt-0.5">
                                      Total volume: {volumeDisplay} {tokenSymbol} · All positions encrypted with ZK proofs
                                    </p>
                                  </div>
                                </div>
                              </div>
                            )}

                            {/* Empty state */}
                            {marketBets.length === 0 && !hasVolume && otherTraders === 0 && (
                              <div className="text-center py-12">
                                <Zap className="w-8 h-8 text-surface-500 mx-auto mb-3" />
                                <p className="text-sm text-surface-300 mb-1">No activity yet</p>
                                <p className="text-xs text-surface-500">Be the first to trade on this market</p>
                              </div>
                            )}
                          </>
                        )
                      })()}
                    </div>
                  )}

                  {/* Discussion tab */}
                  {shownTab === 'discussion' && (
                    <div className="text-center py-12">
                      <MessageSquare className="w-8 h-8 text-surface-500 mx-auto mb-3" />
                      <p className="text-sm text-surface-300 mb-1">Discussion coming soon</p>
                      <p className="text-xs text-surface-500">Community comments and analysis will appear here</p>
                    </div>
                  )}

                  {/* Settlement report tab (venue markets): the decision as a timeline, with its transactions and receipts */}
                  {shownTab === 'report' && <SettlementReport marketId={market.id} labels={outcomeLabels} />}

                  {/* Rules tab */}
                  {shownTab === 'rules' && (
                    <div className="space-y-6">
                      {FEATURES.venueMarkets && market.venue && <LockedRules marketId={market.id} />}
                      <div>
                        <h3 className="text-sm font-semibold text-white mb-2">Resolution Criteria</h3>
                        <p className="text-sm text-surface-400 leading-relaxed">
                          {market.description || 'No resolution criteria specified.'}
                        </p>
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-white mb-2">Oracle Source</h3>
                        <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
                          <Info className="w-4 h-4 text-brand-400 flex-shrink-0" />
                          <OracleSource source={market.resolutionSource} />
                        </div>
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-white mb-2">Market Details</h3>
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-surface-400">Token</span>
                            <span className="flex items-center gap-1.5 text-white font-medium"><TokenIcon token={tokenType} className="h-4 w-4" />{tokenSymbol}</span>
                          </div>
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-surface-400">Outcomes</span>
                            <span className="text-white font-medium">{numOutcomes}</span>
                          </div>
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-surface-400">Trading Fees</span>
                            <span className="text-white font-medium">{feeSummary}</span>
                          </div>
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-surface-400">Contract</span>
                            <a href={explorerAddress(NEAR_CONTRACT_ID)} target="_blank" rel="noopener noreferrer"
                              className="text-brand-400 hover:text-brand-300 flex items-center gap-1 text-xs">
                              {NEAR_CONTRACT_ID} <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      </div>
                      {market.tags && market.tags.length > 0 && (
                        <div>
                          <h3 className="text-sm font-semibold text-white mb-2">Tags</h3>
                          <div className="flex flex-wrap gap-2">
                            {market.tags.map(tag => (
                              <span key={tag} className="px-2.5 py-1 rounded-lg text-2xs bg-white/[0.03] border border-white/[0.04] text-surface-300">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Liquidity, Resolve and Creator Fees tabs (challenges are part of ResolvePanel since v33) */}
                  {shownTab === 'liquidity' && <LiquidityPanel market={market} />}
                  {shownTab === 'resolve' && (
                    <ResolvePanel
                      market={market}
                      resolution={resolution}
                      onResolutionChange={refreshExtras}
                    />
                  )}
                  {shownTab === 'fees' && fees && <CreatorFeesPanel market={market} fees={fees} />}
                </div>
              </motion.div>

            </div>

            {/* Trading Panel + Market Info (Right Sidebar) */}
            <div className="lg:col-span-1" ref={tradingPanelRef}>
              <div className="sticky top-28 space-y-4">
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.1 }}
                className="glass-card p-6"
              >
                {/* Buy/Sell Tab Toggle */}
                {!isExpired && canTrade && step === 'select' ? (
                  <div className="flex gap-2 mb-4">
                    <button
                      onClick={() => setTradeMode('buy')}
                      className={cn(
                        'flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-semibold transition-all',
                        tradeMode === 'buy'
                          ? 'bg-yes-500/20 text-yes-400 border border-yes-500/30'
                          : 'bg-white/[0.03] text-surface-400 hover:text-white border border-transparent'
                      )}
                    >
                      <ShoppingCart className="w-4 h-4" />
                      Buy
                    </button>
                    <button
                      onClick={() => setTradeMode('sell')}
                      className={cn(
                        'flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-semibold transition-all',
                        tradeMode === 'sell'
                          ? 'bg-no-500/20 text-no-400 border border-no-500/30'
                          : 'bg-white/[0.03] text-surface-400 hover:text-white border border-transparent'
                      )}
                    >
                      <TrendingDown className="w-4 h-4" />
                      Sell
                    </button>
                  </div>
                ) : (
                  <h2 className="text-lg font-semibold text-white mb-4">
                    {isExpired ? closedCopy.title : 'Buy Shares'}
                  </h2>
                )}

                {!isWalletConnected && step === 'select' && (
                  <div className="mb-4 rounded-xl border border-brand-500/20 bg-brand-500/8 px-4 py-3 text-sm text-brand-100">
                    You are viewing this market in read-only mode. Connect a wallet to trade, resolve, or inspect private positions from this page.
                  </div>
                )}

                {/* Expired State */}
                {isExpired && step === 'select' && (
                  <div className="text-center py-8">
                    <div className="w-16 h-16 rounded-full bg-white/[0.03] flex items-center justify-center mx-auto mb-4">
                      <Clock className="w-8 h-8 text-surface-500" />
                    </div>
                    <h3 className="text-lg font-bold text-white mb-2" data-testid="closed-heading">{closedCopy.heading}</h3>
                    <p className="text-surface-400 text-sm mb-4">
                      {closedCopy.body}
                    </p>
                    <button onClick={() => navigate('/dashboard')} className="btn-secondary w-full">
                      Browse Active Markets
                    </button>
                  </div>
                )}

                {/* Pending State */}
                {step === 'pending' && (
                  <div className="text-center py-8">
                    <Loader2 className="w-12 h-12 text-brand-400 animate-spin mx-auto mb-4" />
                    <h3 className="text-xl font-display font-bold text-white mb-2">Transaction Pending</h3>
                    <p className="text-surface-400 mb-2">
                      Your trade of {buyAmount} {tokenSymbol} has been submitted.
                    </p>
                    <p className="text-surface-400 text-sm mb-4">
                      Waiting for on-chain confirmation. This may take 1-3 minutes.
                    </p>
                    <button onClick={resetTrade} className="btn-secondary w-full text-sm">
                      Close & Place Another Trade
                    </button>
                  </div>
                )}

                {/* Success State */}
                {step === 'success' && (
                  <div className="text-center py-8">
                    <div className="w-16 h-16 rounded-full bg-yes-500/10 flex items-center justify-center mx-auto mb-4">
                      <CheckCircle2 className="w-8 h-8 text-yes-400" />
                    </div>
                    <h3 className="text-xl font-display font-bold text-white mb-2">Shares Purchased!</h3>
                    <p className="text-surface-400 mb-4">
                      You bought {outcomeLabels[(selectedOutcome ?? 1) - 1]} shares with {buyAmount} {tokenSymbol}.
                    </p>
                    {isChainTxId(txId) ? (
                      <>
                        <a
                          href={explorerTx(txId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 text-brand-400 hover:text-brand-300 mb-2"
                        >
                          <span>View Transaction</span>
                          <ExternalLink className="w-4 h-4" />
                        </a>
                        <p className="text-xs text-surface-500 mb-4">
                          It may take a few seconds to appear on Solana Explorer
                        </p>
                      </>
                    ) : txId ? (
                      <div className="mb-4">
                        <p className="text-xs text-surface-500 mb-2">
                          Transaction is being processed on the blockchain.
                        </p>
                      </div>
                    ) : null}
                    <button onClick={resetTrade} className="btn-primary w-full">
                      Buy More Shares
                    </button>
                  </div>
                )}

                {/* Error State */}
                {step === 'error' && (
                  <div className="text-center py-8">
                    <div className="w-16 h-16 rounded-full bg-no-500/10 flex items-center justify-center mx-auto mb-4">
                      <AlertCircle className="w-8 h-8 text-no-400" />
                    </div>
                    <h3 className="text-xl font-display font-bold text-white mb-2">Trade Failed</h3>
                    <p className="text-surface-400 mb-6 whitespace-pre-line text-left text-sm">{error}</p>
                    <button onClick={resetTrade} className="btn-primary w-full">
                      Try Again
                    </button>
                  </div>
                )}

                {/* Processing State */}
                {step === 'processing' && (
                  <div className="text-center py-8">
                    <Loader2 className="w-12 h-12 text-brand-400 animate-spin mx-auto mb-4" />
                    <h3 className="text-xl font-display font-bold text-white mb-2">Processing...</h3>
                    <p className="text-surface-400">
                      <PrivateStepText />
                    </p>
                  </div>
                )}

                {/* Trading Form */}
                {canTrade && step === 'select' && tradeMode === 'buy' && (
                  <>
                    {/* Before the first trade: the rules this market is locked to, checked in the browser against the chain */}
                    {FEATURES.venueMarkets && market.venue && <LockedRules marketId={market.id} compact />}
                    {openTarget && reserves && (
                      <OpeningBanner
                        target={openTarget}
                        labels={outcomeLabels}
                        reserves={[reserves.reserve_1, reserves.reserve_2, reserves.reserve_3, reserves.reserve_4].slice(0, numOutcomes)}
                        prices={prices}
                        unit={tokenSymbol}
                        onFill={(outcome, amount) => { setSelectedOutcome(outcome); setBuyAmount(amount.toFixed(2)) }}
                      />
                    )}
                    {/* Outcome Selection */}
                    <div className="mb-6">
                      <label className="text-sm text-surface-400 mb-2 block">Select Outcome</label>
                      <OutcomeSelector
                        numOutcomes={numOutcomes}
                        outcomeLabels={outcomeLabels}
                        prices={prices}
                        selectedOutcome={selectedOutcome}
                        onSelect={setSelectedOutcome}
                      />
                    </div>

                    {/* Amount Input */}
                    {selectedOutcome && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        className="mb-6"
                      >
                        <label className="text-sm text-surface-400 mb-2 block">Amount</label>
                        <div className="relative">
                          <input
                            type="number"
                            value={buyAmount}
                            onChange={(e) => setBuyAmount(e.target.value)}
                            placeholder="0.00"
                            className="input-field w-full pr-36 text-lg"
                            min="0"
                            step="0.1"
                          />
                          <TokenSelect marketToken={tokenType} className="absolute right-3 top-1/2 -translate-y-1/2" />
                        </div>

                        {/* Quick Amount Buttons */}
                        <div className="flex flex-wrap gap-2 mt-3">
                          {quickAmounts.map(amount => (
                            <button
                              key={amount}
                              onClick={() => setBuyAmount(amount.toString())}
                              className={cn(
                                "px-3 py-1.5 rounded-lg text-sm font-medium transition-all active:scale-95",
                                parseFloat(buyAmount) === amount
                                  ? "bg-brand-400 text-on-accent"
                                  : "bg-white/[0.03] text-surface-400 hover:text-white hover:bg-white/[0.06]"
                              )}
                            >
                              {amount}
                            </button>
                          ))}
                        </div>

                        {/* Slippage Tolerance */}
                        <div className="mt-4">
                          <Tooltip content="Maximum price change you'll accept between order and execution">
                            <label className="text-xs text-surface-500 mb-1.5 block cursor-help w-fit">
                              Slippage Tolerance
                            </label>
                          </Tooltip>
                          <div className="flex gap-2">
                            {SLIPPAGE_PRESETS.map(s => (
                              <button
                                key={s}
                                onClick={() => setSlippage(s)}
                                className={cn(
                                  'px-3 py-1 rounded-lg text-xs font-medium transition-all active:scale-95',
                                  slippage === s
                                    ? 'bg-brand-400/[0.12] text-brand-400 border border-brand-400/[0.2]'
                                    : 'bg-white/[0.03] text-surface-500 hover:text-surface-300'
                                )}
                              >
                                {s}%
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="mt-2 space-y-1">
                          {isWalletConnected && wallet.balance.public === 0n && wallet.balance.private === 0n && (
                            <div className="flex items-start gap-2 p-2 rounded-lg bg-yellow-500/10 border border-yellow-500/20 mb-1">
                              <AlertCircle className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0 mt-0.5" />
                              <p className="text-xs text-yellow-300 leading-relaxed">
                                You have no private balance yet. Deposit devnet USDC in Portfolio to trade.
                              </p>
                            </div>
                          )}
                          {isWalletConnected ? (
                            <p className="text-xs text-surface-500">
                              {isStablecoin
                                ? `${tokenSymbol} Balance: ${formatCredits(tokenType === 'USDCX' ? wallet.balance.usdcxPublic + wallet.balance.usdcxPrivate : wallet.balance.usadPublic + wallet.balance.usadPrivate)} ${tokenSymbol}`
                                : <>Private balance: {formatCredits(wallet.balance.private)} NEAR · Wallet: {formatCredits(wallet.balance.public)} NEAR</>
                              }
                            </p>
                          ) : (
                            <p className="text-xs text-surface-500">
                              Connect a wallet to see your available balance and submit an encrypted trade.
                            </p>
                          )}
                          <Tooltip content="A relayer submits your proof and pays the Solana fee and the rent of the two nullifier accounts in SOL, so your wallet never signs the trade. Its fee repays that SOL in USDC, plus a margin, and comes off the amount first." side="bottom">
                            <p className="text-xs text-surface-500 cursor-help w-fit">
                              Relayer fee: {formatUsdc(buyRelayFee)}{pricedAt(relayerFees) ? ` (${pricedAt(relayerFees)})` : ''}
                            </p>
                          </Tooltip>
                          <p className="text-xs text-surface-500">
                            Minimum buy: {formatUsdc(buyMinMicro)} (the relayer fee and a {formatUsdc(governanceConfig.minTradeAmount)} minimum trade)
                          </p>
                        </div>

                        {governanceConfig.pauseState && (
                          <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                            <AlertCircle className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0 mt-0.5" />
                            <p className="text-xs text-yellow-300 leading-relaxed">
                              Trading is currently paused by governance. Buy previews and submissions are temporarily disabled.
                            </p>
                          </div>
                        )}

                        {!governanceConfig.pauseState && buyAmountMicro > 0n && !buyMeetsMinTrade && (
                          <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                            <AlertCircle className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0 mt-0.5" />
                            <p className="text-xs text-yellow-300 leading-relaxed">
                              Enter at least {formatUsdc(buyMinMicro)}: the {formatUsdc(buyRelayFee)} relayer fee comes off first, and the market takes trades of {formatUsdc(governanceConfig.minTradeAmount)} or more.
                            </p>
                          </div>
                        )}
                      </motion.div>
                    )}

                    {/* Trade Preview */}
                    {tradePreview && selectedOutcome && (
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        className="p-4 rounded-xl bg-white/[0.02] mb-6"
                      >
                        <div className="flex justify-between mb-2">
                          <span className="text-surface-400 text-sm">Shares Received</span>
                          <span className="text-white font-medium text-sm">
                            {formatCredits(tradePreview.sharesOut)}
                          </span>
                        </div>
                        <div className="flex justify-between mb-2">
                          <span className="text-surface-400 text-sm">Min Shares (slippage)</span>
                          <span className="text-surface-300 font-medium text-sm">
                            {formatCredits(tradePreview.minShares)}
                          </span>
                        </div>
                        <div className="flex justify-between mb-2">
                          <span className="text-surface-400 text-sm">Price Impact</span>
                          <span className={cn(
                            'font-medium text-sm',
                            Math.abs(tradePreview.priceImpact) > 5 ? 'text-no-400' : 'text-surface-300'
                          )}>
                            {tradePreview.priceImpact > 0 ? '+' : ''}{tradePreview.priceImpact.toFixed(2)}%
                          </span>
                        </div>
                        <div className="flex justify-between mb-2">
                          <span className="text-surface-400 text-sm">Trading Fee ({buyFeePercent.toFixed(2)}%)</span>
                          <span className="text-surface-300 font-medium text-sm">
                            {formatCredits(tradePreview.fees.protocolFee + tradePreview.fees.creatorFee)} {tokenSymbol}
                          </span>
                        </div>
                        <div className="flex justify-between mb-2">
                          <span className="text-surface-400 text-sm">Relayer Fee</span>
                          <span className="text-surface-300 font-medium text-sm">
                            {formatUsdc(buyRelayFee)}
                          </span>
                        </div>
                        <div className="flex justify-between pt-2 border-t border-white/[0.06]">
                          <span className="text-surface-400 text-sm">Potential Payout (if wins)</span>
                          <span className="text-yes-400 font-bold text-sm">
                            {tradePreview.potentialPayout.toFixed(2)} {tokenSymbol}
                          </span>
                        </div>
                        {Math.abs(tradePreview.priceImpact) > 5 && (
                          <div className="mt-3 p-2 rounded-lg bg-no-500/10 border border-no-500/20">
                            <p className="text-xs text-no-400">
                              High price impact! Consider reducing trade size.
                            </p>
                          </div>
                        )}
                      </motion.div>
                    )}

                    {/* Short of private USDC: deposit first (a separate public step), or both balances in words */}
                    {isStablecoin && <FundingNotice funding={funding} className="mb-3" />}

                    {/* Buy Shares Button */}
                    <button
                      onClick={handleBuyShares}
                      disabled={!isWalletConnected || !selectedOutcome || buyAmountMicro <= 0n || governanceConfig.pauseState || !buyMeetsMinTrade}
                      className={cn(
                        "w-full py-4 rounded-xl font-bold text-lg transition-all flex items-center justify-center gap-2",
                        isWalletConnected && selectedOutcome && buyAmountMicro > 0n && !governanceConfig.pauseState && buyMeetsMinTrade
                          ? "bg-brand-400 hover:bg-brand-300 text-on-accent active:scale-[0.98]"
                          : "bg-white/[0.04] text-surface-500 cursor-not-allowed"
                      )}
                    >
                      <ShoppingCart className="w-5 h-5" />
                      {!isWalletConnected ? (
                        'Connect Wallet to Trade'
                      ) : governanceConfig.pauseState ? (
                        'Trading Paused'
                      ) : selectedOutcome && buyAmountMicro > 0n && !buyMeetsMinTrade ? (
                        `Minimum ${formatUsdc(buyMinMicro)}`
                      ) : selectedOutcome && buyAmountMicro > 0n ? (
                        `Buy ${outcomeLabels[selectedOutcome - 1]} Shares`
                      ) : (
                        'Select Outcome & Amount'
                      )}
                    </button>

                    {/* Add to Parlay Button */}
                    {FEATURES.parlays && selectedOutcome && market && market.status === 1 && (
                      <ParlayButton market={market} selectedOutcome={selectedOutcome} outcomeLabels={outcomeLabels} />
                    )}

                    {/* Privacy Notice */}
                    <p className="text-xs text-surface-500 text-center mt-4">
                      Your trade is encrypted with zero-knowledge proofs.
                      Only you can see your position.
                    </p>
                  </>
                )}

                {/* Sell Tab Content */}
                {canTrade && tradeMode === 'sell' && (
                  <>
                    {/* Sell: Select state */}
                    {sellStep === 'select' && (
                      <div className="space-y-4">
                        {/* Share Positions from Wallet */}
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <label className="text-sm text-surface-400">Sell which side</label>
                            {(walletShareRecords.length > 0 || isFetchingRecords) && (
                              <button
                                onClick={handleFetchRecords}
                                disabled={!isWalletConnected || isFetchingRecords}
                                className="flex items-center gap-1.5 text-xs text-brand-400 hover:text-brand-300 disabled:text-surface-600 transition-colors"
                              >
                                {isFetchingRecords ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <RefreshCw className="w-3 h-3" />
                                )}
                                {isFetchingRecords ? 'Loading...' : 'Refresh'}
                              </button>
                            )}
                          </div>

                          {/* Loading state */}
                          {isFetchingRecords && walletShareRecords.length === 0 && (
                            <div className="flex items-center justify-center py-6 rounded-xl bg-white/[0.02]">
                              <Loader2 className="w-5 h-5 text-brand-400 animate-spin mr-2" />
                              <span className="text-sm text-surface-400">Reading your private shares…</span>
                            </div>
                          )}

                          {/* One button per outcome: which side to sell, and how many shares of it are held */}
                          {!isFetchingRecords && isWalletConnected && (
                            <div className={cn('grid gap-2', numOutcomes === 2 ? 'grid-cols-2' : 'grid-cols-1')} data-testid="sell-sides">
                              {outcomeLabels.slice(0, numOutcomes).map((label, i) => {
                                const outcome = i + 1
                                const held = heldByOutcome.find((h) => h.outcome === outcome)
                                const isSelected = !!held && parsedShareRecord?.outcome === outcome
                                const tone = outcome === 1 ? 'yes' : outcome === 2 ? 'no' : 'brand'
                                const price = prices[i] ?? 1 / numOutcomes
                                return (
                                  <button
                                    key={outcome}
                                    type="button"
                                    disabled={!held}
                                    aria-pressed={isSelected}
                                    onClick={() => { if (held) { setSellShareRecord(held.record); setSellTokensDesired('') } }}
                                    className={cn(
                                      'rounded-xl border-2 p-3 text-left transition-all disabled:cursor-not-allowed disabled:opacity-50',
                                      isSelected
                                        ? tone === 'yes' ? 'border-yes-400 bg-yes-500/10' : tone === 'no' ? 'border-no-400 bg-no-500/10' : 'border-brand-400 bg-brand-500/10'
                                        : 'border-white/[0.08] bg-white/[0.02] hover:border-surface-600/60'
                                    )}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className={cn('flex items-center gap-1.5 text-sm font-semibold', tone === 'yes' ? 'text-yes-400' : tone === 'no' ? 'text-no-400' : 'text-white')}>
                                        {isSelected && <Check className="h-3.5 w-3.5" />}
                                        {label}
                                      </span>
                                      <span className="font-mono text-xs tabular-nums text-surface-400">{Math.round(price * 100)}¢</span>
                                    </div>
                                    <p className="mt-1 font-mono text-xs tabular-nums text-surface-300">
                                      {held ? `${formatCredits(held.quantity)} shares held` : '0 shares held'}
                                    </p>
                                  </button>
                                )
                              })}
                            </div>
                          )}

                          {!isFetchingRecords && isWalletConnected && heldByOutcome.length === 0 && (
                            <p className="mt-2 text-xs text-surface-500">
                              {fetchRecordError ?? 'You hold no shares in this market. Buy first: selling sells shares you hold back to the pool.'}
                            </p>
                          )}

                          {!isWalletConnected && (
                            <div className="p-4 rounded-xl bg-white/[0.02] text-center">
                              <Wallet className="w-6 h-6 text-surface-500 mx-auto mb-2" />
                              <p className="text-xs text-surface-400">Connect your wallet to see the shares you hold.</p>
                            </div>
                          )}
                        </div>

                        {/* Record Preview */}
                        {parsedShareRecord && (
                          <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="p-3 rounded-xl bg-white/[0.03] space-y-2"
                          >
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Outcome</span>
                              <span className="text-white font-medium">
                                {outcomeLabels[parsedShareRecord.outcome - 1] || `Outcome ${parsedShareRecord.outcome}`}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Your Shares</span>
                              <span className="text-white font-medium">
                                {formatCredits(parsedShareRecord.quantity)}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Most you can receive</span>
                              <span className="text-surface-300">
                                {formatCredits(sellMaxTokens)} {tokenSymbol}
                              </span>
                            </div>
                            {parsedShareRecord.marketId && parsedShareRecord.marketId !== market.id && (
                              <div className="flex items-start gap-2 p-2 rounded-lg bg-no-500/10 border border-no-500/20">
                                <AlertCircle className="w-3.5 h-3.5 text-no-400 flex-shrink-0 mt-0.5" />
                                <p className="text-xs text-no-400">This record belongs to a different market!</p>
                              </div>
                            )}
                          </motion.div>
                        )}

                        {/* Amount to Withdraw */}
                        {parsedShareRecord && parsedShareRecord.quantity > 0n && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                          >
                            <label className="text-sm text-surface-400 mb-2 block">
                              USDC to receive
                            </label>
                            <div className="relative">
                              <input
                                type="number"
                                value={sellTokensDesired}
                                onChange={(e) => setSellTokensDesired(e.target.value)}
                                placeholder="0.00"
                                className="input-field w-full pr-44 text-lg"
                                min="0"
                                step="0.1"
                              />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
                                <button
                                  onClick={() => setSellTokensDesired(
                                    (Number(sellMaxTokens) / 1_000_000).toString()
                                  )}
                                  className="text-xs text-brand-400 hover:text-brand-300"
                                >
                                  Max
                                </button>
                                <TokenSelect marketToken={tokenType} />
                              </div>
                            </div>

                            {/* Slippage */}
                            <div className="mt-3">
                              <label className="text-xs text-surface-500 mb-1.5 block">Slippage Tolerance</label>
                              <div className="flex gap-2">
                                {SLIPPAGE_PRESETS.map(s => (
                                  <button
                                    key={s}
                                    onClick={() => setSellSlippage(s)}
                                    className={cn(
                                      'px-3 py-1 rounded-lg text-xs font-medium transition-all',
                                      sellSlippage === s
                                        ? 'bg-brand-400/[0.12] text-brand-400 border border-brand-400/[0.2]'
                                        : 'bg-white/[0.03] text-surface-500 hover:text-surface-300'
                                    )}
                                  >
                                    {s}%
                                  </button>
                                ))}
                              </div>
                            </div>

                            <p className="text-xs text-surface-500 mt-3">
                              Minimum trade: {formatUsdc(governanceConfig.minTradeAmount)}; the {formatUsdc(sellRelayFee)} relayer fee comes out of the proceeds
                            </p>

                            {governanceConfig.pauseState && (
                              <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                                <AlertCircle className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0 mt-0.5" />
                                <p className="text-xs text-yellow-300 leading-relaxed">
                                  Trading is currently paused by governance. Selling is temporarily unavailable.
                                </p>
                              </div>
                            )}

                            {!governanceConfig.pauseState && sellTokensMicro > 0n && !sellMeetsMinTrade && (
                              <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                                <AlertCircle className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0 mt-0.5" />
                                <p className="text-xs text-yellow-300 leading-relaxed">
                                  Enter at least {(Number(governanceConfig.minTradeAmount) / 1_000_000).toFixed(6)} {tokenSymbol} to sell under the active governance config.
                                </p>
                              </div>
                            )}
                          </motion.div>
                        )}

                        {/* Sell Preview */}
                        {sellPreview && (
                          <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="p-4 rounded-xl bg-white/[0.02] space-y-2"
                          >
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Shares Used</span>
                              <span className="text-white font-medium">
                                {formatCredits(sellPreview.sharesNeeded)}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Max Shares (slippage)</span>
                              <span className="text-surface-300">
                                {formatCredits(sellPreview.maxSharesUsed)}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Trading Fee ({totalFeePercent.toFixed(2)}%)</span>
                              <span className="text-surface-300">
                                {formatCredits(sellPreview.fees.totalFees)} {tokenSymbol}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Price Impact</span>
                              <span className={cn(
                                'font-medium',
                                Math.abs(sellPreview.priceImpact) > 5 ? 'text-no-400' : 'text-surface-300'
                              )}>
                                {sellPreview.priceImpact.toFixed(2)}%
                              </span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span className="text-surface-400">Relayer Fee</span>
                              <span className="text-surface-300">
                                {formatUsdc(sellRelayFee)}
                              </span>
                            </div>
                            <div className="flex justify-between pt-2 border-t border-white/[0.06]">
                              <span className="text-surface-400 text-sm">You Receive</span>
                              <span className="text-yes-400 font-bold">
                                {formatCredits(sellCoversFee ? sellPreview.netTokens - BigInt(sellRelayFee) : 0n)} {tokenSymbol}
                              </span>
                            </div>
                            {!sellCoversFee && (
                              <div className="mt-2 p-2 rounded-lg bg-no-500/10 border border-no-500/20">
                                <p className="text-xs text-no-400">
                                  This sale would not cover the {formatUsdc(sellRelayFee)} relayer fee. Sell more.
                                </p>
                              </div>
                            )}
                            {sellPreview.exceedsBalance && (
                              <div className="mt-2 p-2 rounded-lg bg-no-500/10 border border-no-500/20">
                                <p className="text-xs text-no-400">
                                  Insufficient shares. Try a smaller amount.
                                </p>
                              </div>
                            )}
                            {Math.abs(sellPreview.priceImpact) > 5 && !sellPreview.exceedsBalance && (
                              <div className="mt-2 p-2 rounded-lg bg-no-500/10 border border-no-500/20">
                                <p className="text-xs text-no-400">
                                  High price impact! Consider reducing amount.
                                </p>
                              </div>
                            )}
                          </motion.div>
                        )}

                        {/* Sell Button */}
                        <button
                          onClick={handleSellShares}
                          disabled={!isWalletConnected || !parsedShareRecord || sellTokensMicro <= 0n || sellPreview?.exceedsBalance || governanceConfig.pauseState || !sellMeetsMinTrade || !sellCoversFee}
                          className={cn(
                            "w-full py-4 rounded-xl font-bold text-lg transition-all flex items-center justify-center gap-2",
                            isWalletConnected && parsedShareRecord && sellTokensMicro > 0n && !sellPreview?.exceedsBalance && !governanceConfig.pauseState && sellMeetsMinTrade && sellCoversFee
                              ? "bg-no-500 hover:bg-no-400 text-on-accent"
                              : "bg-white/[0.04] text-surface-500 cursor-not-allowed"
                          )}
                        >
                          <TrendingDown className="w-5 h-5" />
                          {!isWalletConnected
                            ? 'Connect Wallet to Sell'
                            : governanceConfig.pauseState
                            ? 'Trading Paused'
                            : parsedShareRecord && sellTokensMicro > 0n && !sellMeetsMinTrade
                              ? `Minimum ${(Number(governanceConfig.minTradeAmount) / 1_000_000).toFixed(6)} ${tokenSymbol}`
                              : parsedShareRecord && sellTokensMicro > 0n
                                ? `Sell for ${sellTokensDesired} ${tokenSymbol}`
                                : 'Select Position & Enter Amount'}
                        </button>

                        <p className="text-xs text-surface-500 text-center">
                          Shares are sold through the relayer, and the proceeds go to your private balance.
                        </p>
                      </div>
                    )}

                    {/* Sell: Processing */}
                    {sellStep === 'processing' && (
                      <div className="text-center py-8">
                        <Loader2 className="w-12 h-12 text-brand-400 animate-spin mx-auto mb-4" />
                        <h3 className="text-xl font-display font-bold text-white mb-2">Processing...</h3>
                        <p className="text-surface-400"><PrivateStepText fallback="Preparing your private trade…" /></p>
                      </div>
                    )}

                    {/* Sell: Pending */}
                    {sellStep === 'pending' && (
                      <div className="text-center py-8">
                        <Loader2 className="w-12 h-12 text-brand-400 animate-spin mx-auto mb-4" />
                        <h3 className="text-xl font-display font-bold text-white mb-2">Transaction Pending</h3>
                        <p className="text-surface-400 mb-4">
                          Waiting for on-chain confirmation. This may take 1-3 minutes.
                        </p>
                        <button onClick={resetSell} className="btn-secondary w-full text-sm">
                          Close
                        </button>
                      </div>
                    )}

                    {/* Sell: Success */}
                    {sellStep === 'success' && (
                      <div className="text-center py-8">
                        <div className="w-16 h-16 rounded-full bg-yes-500/10 flex items-center justify-center mx-auto mb-4">
                          <CheckCircle2 className="w-8 h-8 text-yes-400" />
                        </div>
                        <h3 className="text-xl font-display font-bold text-white mb-2">Shares Sold!</h3>
                        <p className="text-surface-400 mb-4">
                          You withdrew {sellTokensDesired} {tokenSymbol} from the pool.
                        </p>
                        {isChainTxId(sellTxId) && (
                          <a
                            href={explorerTx(sellTxId)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 text-brand-400 hover:text-brand-300 mb-4"
                          >
                            <span>View Transaction</span>
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        )}
                        <button onClick={resetSell} className="btn-primary w-full">
                          Done
                        </button>
                      </div>
                    )}

                    {/* Sell: Error */}
                    {sellStep === 'error' && (
                      <div className="text-center py-8">
                        <div className="w-16 h-16 rounded-full bg-no-500/10 flex items-center justify-center mx-auto mb-4">
                          <AlertCircle className="w-8 h-8 text-no-400" />
                        </div>
                        <h3 className="text-xl font-display font-bold text-white mb-2">Sell Failed</h3>
                        <p className="text-surface-400 mb-6 whitespace-pre-line text-left text-sm">{sellError}</p>
                        <button onClick={resetSell} className="btn-primary w-full">
                          Try Again
                        </button>
                      </div>
                    )}
                  </>
                )}
              </motion.div>

              {/* Market Information — below trading panel */}
              <div className="glass-card p-5">
                <h4 className="text-xs font-heading font-semibold text-surface-400 uppercase tracking-wider mb-4">Market Info</h4>
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Market ID</span>
                    <CopyableText text={nearIdOrSelf(market.id)} displayText={`#${nearIdOrSelf(market.id)}`} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Created</span>
                    {createTxHash ? (
                      <a href={nearTxUrl(createTxHash)} target="_blank" rel="noopener noreferrer"
                        className="flex items-center gap-1 text-xs font-medium text-brand-400 hover:text-brand-300 font-mono">
                        {createTxHash.slice(0, 6)}…{createTxHash.slice(-6)}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-xs font-medium text-white tabular-nums" data-testid="market-created">
                        {times?.created || createdTimestamp || 'On-chain'}
                      </span>
                    )}
                  </div>
                  {times?.rows.map((row) => (
                    <div key={row.testId} className="flex items-center justify-between" title={row.title}>
                      <span className="text-xs text-surface-500">{row.label}</span>
                      <span className="text-xs font-medium text-white tabular-nums" data-testid={row.testId}>
                        {row.value}
                      </span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Token</span>
                    <span className="flex items-center gap-1.5 text-xs font-medium text-white"><TokenIcon token={tokenType} className="h-4 w-4" />{tokenSymbol}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Creator</span>
                    {creator.kind === 'wallet' ? (
                      <a href={explorerAddress(creator.address)} target="_blank" rel="noopener noreferrer"
                        className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1">
                        {creator.short} <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-xs text-surface-300 cursor-help" title={PRIVATE_CREATOR_NOTE} data-testid="market-creator-private">Private</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Oracle</span>
                    <span className="text-xs text-white truncate max-w-[140px]">{market.resolutionSource || 'On-chain'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Fees</span>
                    <span className="text-xs text-white">{feeSummary}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-500">Contract</span>
                    <a href={explorerAddress(NEAR_CONTRACT_ID)} target="_blank" rel="noopener noreferrer"
                      className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1">
                      {NEAR_CONTRACT_ID} <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                {/* Verify On-Chain */}
                {isChainTxId(market.transactionId) && (
                  <a
                    href={nearTxUrl(market.transactionId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-4 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-brand-500/8 border border-brand-500/15 text-brand-400 hover:bg-brand-500/15 hover:border-brand-500/30 transition-all text-xs font-semibold"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Verify On-Chain</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
              </div>
            </div>
          </div>
        </div>
      </main>

      <Footer />

      {/* Mobile sticky trade CTA — only when market is active and tradeable */}
      {canTrade && (
        <div className="fixed bottom-0 left-0 right-0 z-40 lg:hidden p-4 bg-surface-950/90 backdrop-blur-xl border-t border-white/[0.04]">
          <div className="flex gap-3">
            <button
              onClick={() => {
                setTradeMode('buy')
                tradingPanelRef.current?.scrollIntoView({ behavior: 'smooth' })
              }}
              className="flex-1 btn-yes py-3 text-sm font-semibold"
            >
              <ShoppingCart className="w-4 h-4 inline mr-1.5" />
              Buy Shares
            </button>
            <button
              onClick={() => {
                setTradeMode('sell')
                tradingPanelRef.current?.scrollIntoView({ behavior: 'smooth' })
              }}
              className="flex-1 btn-no py-3 text-sm font-semibold"
            >
              <TrendingDown className="w-4 h-4 inline mr-1.5" />
              Sell Shares
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================================
// Parlay Button — Add selected outcome to parlay slip
// ============================================================================

function ParlayButton({ market, selectedOutcome, outcomeLabels }: {
  market: Market
  selectedOutcome: number
  outcomeLabels: string[]
}) {
  const { addLeg, getLegForMarket, removeLeg } = useParlayStore()
  const existingLeg = getLegForMarket(market.id)
  const isAdded = existingLeg?.outcome === selectedOutcome
  const isSwitchingOutcome = existingLeg && existingLeg.outcome !== selectedOutcome
  const label = outcomeLabels[selectedOutcome - 1] ?? `Outcome ${selectedOutcome}`
  const blocker = parlayLegBlocker(market)

  // A market that cannot be a leg says why; a leg of it already on the slip can still be taken off.
  if (blocker && !isAdded) {
    return (
      <p className="mt-2 flex items-start justify-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 text-xs text-surface-400">
        <Ticket className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{blocker}</span>
      </p>
    )
  }

  return (
    <button
      onClick={() => {
        if (isAdded) {
          removeLeg(market.id)
        } else {
          addLeg(market, selectedOutcome)
        }
      }}
      className={`w-full mt-2 py-2.5 rounded-xl text-sm font-semibold transition-all flex items-center justify-center gap-2 ${
        isAdded
          ? 'bg-brand-500/20 text-brand-400 border border-brand-500/30 hover:bg-red-500/20 hover:text-red-400 hover:border-red-500/30'
          : isSwitchingOutcome
            ? 'bg-brand-500/12 text-brand-300 border border-brand-500/20 hover:bg-brand-500/18 hover:border-brand-500/28'
          : 'bg-white/[0.04] text-surface-400 border border-white/[0.06] hover:bg-brand-500/10 hover:text-brand-400 hover:border-brand-500/20'
      }`}
    >
      <Ticket className="w-4 h-4" />
      {isAdded ? `Remove "${label}" from Parlay` : isSwitchingOutcome ? `Switch Parlay to "${label}"` : `Add "${label}" to Parlay`}
    </button>
  )
}
