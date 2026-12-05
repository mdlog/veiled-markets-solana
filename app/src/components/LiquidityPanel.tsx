import { motion } from 'framer-motion'
import { Droplets, Plus, Minus, Loader2, AlertCircle, Check, RefreshCw, Edit3, Info } from 'lucide-react'
import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { type Market, useWalletStore } from '@/lib/store'
import { useAleoTransaction } from '@/hooks/useAleoTransaction'
import { useMarketGovernanceConfig } from '@/hooks/useMarketGovernanceConfig'
import { cn, formatCredits, getTokenSymbol } from '@/lib/utils'
import { GAS_RESERVE_MICRO } from '@/lib/solana/wallet-records'
import { formatTimeRemaining, getCurrentBlockHeight, MARKET_STATUS, getProgramIdForToken } from '@/lib/solana/market-client'
import { buildAddLiquidityInputs, buildClaimLpRefundInputs, buildWithdrawLpResolvedInputs } from '@/lib/solana/lp-inputs'
import { useWinnerClaimPriority } from '@/hooks/useWinnerClaimPriority'
import { calculateAddLiquidityQuote, type AMMReserves } from '@/lib/amm'
import { CREATOR_LP_NOTE, fetchLPTokenRecords, type ParsedLPToken } from '@/lib/solana/lp-records'
import { getNearMarket, type NearMarket } from '@/lib/solana/chain'
import { LP_CLASS } from '@/lib/solana/config'
import { addLiquidityOutlook, lpWithdrawAmount } from '@/lib/solana/lp-math'
import { getMarketFees, type MarketFeesData } from '@/lib/solana/market-extras'
import { TransactionLink } from './TransactionLink'

interface LiquidityPanelProps {
  market: Market
}

type LiquidityTab = 'add' | 'withdraw'

export function LiquidityPanel({ market }: LiquidityPanelProps) {
  const { wallet } = useWalletStore()
  const { executeTransaction } = useAleoTransaction()
  const tokenType = (market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
  const governanceConfig = useMarketGovernanceConfig(tokenType)

  const isResolved = market.status === MARKET_STATUS.RESOLVED
  const isCancelled = market.status === MARKET_STATUS.CANCELLED
  const isMarketEnded = market.status !== MARKET_STATUS.ACTIVE
  const isCreator = wallet.address && market.creator && wallet.address === market.creator

  const [activeTab, setActiveTab] = useState<LiquidityTab>(
    isResolved || isCancelled ? 'withdraw' : 'add'
  )
  const [amount, setAmount] = useState('')
  const [lpTokenRecord, setLpTokenRecord] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [transactionId, setTransactionId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // LP Token record fetching
  const [lpTokens, setLpTokens] = useState<ParsedLPToken[]>([])
  const [selectedLPIndex, setSelectedLPIndex] = useState<number>(-1)
  const [isFetchingLP, setIsFetchingLP] = useState(false)
  const [lpFetchError, setLpFetchError] = useState<string | null>(null)
  const [showManualPaste, setShowManualPaste] = useState(false)
  const [currentBlock, setCurrentBlock] = useState<bigint | null>(null)
  const lpFetchedRef = useRef(false)
  // The contract's own view of the market: positions, credits and fees the LP math needs.
  const [nearMarket, setNearMarket] = useState<NearMarket | null>(null)

  // Venue markets: the fees accrued so far (they stay in the pool: the LP fee is every LP's, the creator fee the
  // Creator LP's, the creator's founder units).
  const [fees, setFees] = useState<MarketFeesData | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = () => {
      getNearMarket(market.id)
        .then((m) => { if (!cancelled) setNearMarket(m) })
        .catch(() => {})
      if (market.venue) {
        getMarketFees(market.id)
          .then((f) => { if (!cancelled) setFees(f) })
          .catch(() => {})
      }
    }
    load()
    const intervalId = window.setInterval(load, 15_000)
    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [market.id, transactionId])

  const fetchLPTokens = useCallback(async () => {
    if (!wallet.connected) return
    setIsFetchingLP(true)
    setLpFetchError(null)
    try {
      // Timeout after 8s — requestRecords can hang if wallet has no records for this program
      const records = await Promise.race([
        fetchLPTokenRecords(getProgramIdForToken(tokenType), market.id),
        new Promise<ParsedLPToken[]>((resolve) => setTimeout(() => resolve([]), 8_000)),
      ])
      lpFetchedRef.current = true
      setLpTokens(records)
      if (records.length > 0) {
        setSelectedLPIndex(0)
        setLpTokenRecord(records[0].plaintext)
        setShowManualPaste(false)
      } else {
        setSelectedLPIndex(-1)
        setLpTokenRecord('')
      }
    } catch (err) {
      lpFetchedRef.current = true
      setLpFetchError(err instanceof Error ? err.message : 'Failed to fetch LP tokens')
    } finally {
      setIsFetchingLP(false)
    }
  }, [wallet.connected, market.id, tokenType])

  // Auto-fetch LP tokens once when switching to remove/withdraw tab
  useEffect(() => {
    if (activeTab === 'withdraw' && wallet.connected && !lpFetchedRef.current && !isFetchingLP) {
      fetchLPTokens()
    }
  }, [activeTab, wallet.connected, isFetchingLP, fetchLPTokens])

  useEffect(() => {
    if (!isResolved) {
      setCurrentBlock(null)
      return
    }

    let cancelled = false
    const updateCurrentBlock = async () => {
      try {
        const height = await getCurrentBlockHeight()
        if (!cancelled) {
          setCurrentBlock(height)
        }
      } catch {
        if (!cancelled) {
          setCurrentBlock(null)
        }
      }
    }

    void updateCurrentBlock()
    const intervalId = window.setInterval(() => {
      void updateCurrentBlock()
    }, 30_000)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [isResolved, market.id])

  const tokenSymbol = getTokenSymbol(market.tokenType)
  const lpFeePercent = Number(governanceConfig.lpFeeBps) / 100
  const creatorFeePercent = Number(governanceConfig.creatorFeeBps) / 100
  const protocolFeePercent = Number(governanceConfig.protocolFeeBps) / 100

  // v20: Use total reserves (sum of AMM reserves) for LP calculations
  const totalReserves = (market.yesReserve ?? 0n) + (market.noReserve ?? 0n)
    + (market.reserve3 ?? 0n) + (market.reserve4 ?? 0n)
  const totalLiquidity = market.totalLiquidity ?? totalReserves
  const totalLPShares = market.totalLPShares ?? totalReserves
  const ammReserves = useMemo<AMMReserves>(() => ({
    reserve_1: market.yesReserve ?? 0n,
    reserve_2: market.noReserve ?? 0n,
    reserve_3: market.reserve3 ?? 0n,
    reserve_4: market.reserve4 ?? 0n,
    num_outcomes: market.numOutcomes ?? 2,
  }), [market.yesReserve, market.noReserve, market.reserve3, market.reserve4, market.numOutcomes])

  // For resolved/cancelled markets, show actual remaining collateral (after winner claims)
  const displayLiquidity = (isResolved || isCancelled) && market.remainingCredits !== undefined
    ? market.remainingCredits
    : totalLiquidity

  const amountMicro = amount
    ? BigInt(Math.floor(parseFloat(amount) * 1_000_000))
    : 0n
  const meetsMinLiquidity = amountMicro >= governanceConfig.minLiquidity
  // Liquidity is added from the private balance; the executor deposits any shortfall from the wallet first,
  // keeping GAS_RESERVE_MICRO of NEAR there for gas.
  const privateTokenBalance = tokenType === 'USDCX'
    ? wallet.balance.usdcxPrivate
    : tokenType === 'USAD'
      ? wallet.balance.usadPrivate
      : wallet.balance.private
  const walletTokenBalance = tokenType === 'USDCX'
    ? wallet.balance.usdcxPublic
    : tokenType === 'USAD'
      ? wallet.balance.usadPublic
      : wallet.balance.public
  const walletSpendable = tokenType === 'NEAR'
    ? (walletTokenBalance > GAS_RESERVE_MICRO ? walletTokenBalance - GAS_RESERVE_MICRO : 0n)
    : walletTokenBalance
  const addLiquidityBalance = privateTokenBalance + walletSpendable

  const winnerPriority = useWinnerClaimPriority()
  const winnerClaimUnlockBlock = useMemo(() => {
    if (!isResolved || market.challengeDeadline === undefined) return null
    return market.challengeDeadline + winnerPriority
  }, [isResolved, market.challengeDeadline, winnerPriority])

  const winnerClaimWindowActive = isResolved
    && !isCancelled
    && (winnerClaimUnlockBlock === null || currentBlock === null || currentBlock <= winnerClaimUnlockBlock)

  const winnerClaimTimeRemaining = winnerClaimUnlockBlock !== null && currentBlock !== null
    ? formatTimeRemaining(winnerClaimUnlockBlock, currentBlock)
    : null

  // Calculate LP shares for adding
  const addLiquidityPreview = useMemo(() => {
    if (amountMicro <= 0n || governanceConfig.pauseState || !meetsMinLiquidity) return 0n
    return calculateAddLiquidityQuote(ammReserves, totalLPShares, amountMicro)?.mintedLPShares ?? 0n
  }, [amountMicro, ammReserves, governanceConfig.pauseState, meetsMinLiquidity, totalLPShares])

  // What the deposit would withdraw under each outcome if the market resolved with today's positions.
  const addOutlook = useMemo(
    () => (nearMarket && amountMicro > 0n ? addLiquidityOutlook(nearMarket, amountMicro) : null),
    [nearMarket, amountMicro],
  )
  const outcomeLabel = (i: number) => market.outcomeLabels?.[i] || `Outcome ${i + 1}`
  const worstCase = useMemo(() => {
    if (!addOutlook) return null
    let index = 0
    addOutlook.payoutIfWins.forEach((v, i) => { if (v < addOutlook.payoutIfWins[index]) index = i })
    return { index, amount: addOutlook.payoutIfWins[index] }
  }, [addOutlook])
  // Warn once the worst outcome would return less than 90% of the deposit.
  const lopsidedWarning = worstCase !== null && amountMicro > 0n && worstCase.amount * 10n < amountMicro * 9n

  const selected = lpTokens.length > 0 && selectedLPIndex >= 0 ? lpTokens[selectedLPIndex] : null
  const selectedLPShares = selected?.lpShares ?? 0n
  // Creator LP (class 1) also gets the creator fee not yet paid; a market created before the founder tranche has no
  // class 1 (its notes are all class 0 and share the creator fee).
  const selectedIsCreatorLp = selected?.lpClass === LP_CLASS.FOUNDER
  const withdrawEstimate = nearMarket && selected && selectedLPShares > 0n ? lpWithdrawAmount(nearMarket, selectedLPShares, selected.lpClass) : null
  // Whether this market's creator fee belongs to its Creator LP alone: false only on a market the API reports without
  // founder units (created before the tranche, or after its Creator LP withdrew).
  const creatorFeeToCreatorLp = nearMarket?.founder_lp === undefined || BigInt(nearMarket.founder_lp) > 0n

  const handleAddLiquidity = async () => {
    if (!amount || amountMicro <= 0n) return

    setIsSubmitting(true)
    setError(null)

    try {
      if (governanceConfig.pauseState) {
        throw new Error('Liquidity actions are currently paused by governance.')
      }
      if (!meetsMinLiquidity) {
        throw new Error(
          `Minimum liquidity is ${(Number(governanceConfig.minLiquidity) / 1_000_000).toFixed(6)} ${tokenSymbol}.`
        )
      }
      if (!wallet.address) {
        throw new Error('Wallet address is unavailable. Please reconnect your wallet and try again.')
      }
      // CRITICAL: expected_lp_shares is stored in the LP Token record output.
      // If 0, the LP Token will have 0 shares — useless for LP withdrawal.
      // Apply 1% slippage buffer to the frontend estimate.
      const slippageBuffer = addLiquidityPreview * 1n / 100n
      const expectedLpShares = addLiquidityPreview > slippageBuffer ? addLiquidityPreview - slippageBuffer : 1n
      const { functionName, inputs } = buildAddLiquidityInputs(
        market.id,
        amountMicro,
        expectedLpShares,
        tokenType,
        wallet.address,
      )

      const result = await executeTransaction({
        program: getProgramIdForToken(tokenType),
        function: functionName,
        inputs,
        fee: 1.5,
      })

      if (result?.transactionId) {
        setTransactionId(result.transactionId)
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      console.error('Failed to add liquidity:', err)
      setError(err instanceof Error ? err.message : 'Failed to add liquidity')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleWithdrawLpResolved = async () => {
    if (!lpTokenRecord) return

    setIsSubmitting(true)
    setError(null)

    try {
      if (winnerClaimWindowActive) {
        throw new Error(
          winnerClaimTimeRemaining
            ? `Winner claims still have priority for about ${winnerClaimTimeRemaining}. LP withdrawals unlock after that window ends.`
            : 'Winner claims still have priority. LP withdrawals are temporarily locked until the winner claim window ends.'
        )
      }

      const tokenType = (market.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
      // CRITICAL: min_tokens_out is used as the ACTUAL transfer amount in the transition.
      // Estimate LP share value from on-chain pool data, apply 2% slippage buffer.
      // For cancelled markets, each LP share = proportional to total_liquidity / total_lp_shares.
      // The contract pays LP shares × (credits − unredeemed winning shares − unclaimed creator fees) ÷ total LP
      // shares (cancelled: credits − trader collateral). Redemptions, creator-fee claims and other LP exits keep
      // that per-share amount, so a 1% buffer only absorbs rounding.
      const estimatedOut = withdrawEstimate
        ?? (totalLPShares > 0n ? (selectedLPShares * displayLiquidity) / totalLPShares : 0n)
      const slippageBuffer = estimatedOut / 100n
      const minTokensOut = estimatedOut > slippageBuffer ? estimatedOut - slippageBuffer : 1n
      const builder = isCancelled ? buildClaimLpRefundInputs : buildWithdrawLpResolvedInputs
      const { functionName, inputs } = builder(
        lpTokenRecord,
        minTokensOut,
        tokenType,
      )

      const result = await executeTransaction({
        program: getProgramIdForToken(tokenType),
        function: functionName,
        inputs,
        fee: 1.5,
      })

      if (result?.transactionId) {
        setTransactionId(result.transactionId)
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      console.error('Failed to withdraw LP:', err)
      setError(err instanceof Error ? err.message : 'Failed to withdraw LP')
    } finally {
      setIsSubmitting(false)
    }
  }

  const resetState = () => {
    setAmount('')
    setLpTokenRecord('')
    setTransactionId(null)
    setError(null)
  }

  const handleTabChange = (tab: LiquidityTab) => {
    setActiveTab(tab)
    resetState()
  }

  return (
    <div className="glass-card overflow-hidden">
      {/* Header */}
      <div className="p-6 border-b border-white/[0.04]">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-accent-500/10 flex items-center justify-center">
            <Droplets className="w-5 h-5 text-accent-400" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-white">Liquidity</h3>
            <p className="text-sm text-surface-400">
              {(isResolved || isCancelled) ? 'Remaining' : 'Pool'}: {formatCredits(displayLiquidity)} {tokenSymbol}
            </p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex bg-white/[0.03] rounded-xl p-1">
          {(isResolved || isCancelled) ? (
            <button
              onClick={() => handleTabChange('withdraw')}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium bg-brand-500/20 text-brand-400"
            >
              <Minus className="w-4 h-4" />
              {isCancelled
                ? 'Claim LP Refund'
                : winnerClaimWindowActive
                  ? 'Winner Claim Window'
                  : 'Withdraw LP'}
            </button>
          ) : (
            <button
              onClick={() => handleTabChange('add')}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium bg-brand-500/20 text-brand-400"
            >
              <Plus className="w-4 h-4" />
              Add Liquidity
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="p-6">
        {transactionId ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center"
          >
            <div className="w-16 h-16 rounded-full bg-yes-500/20 mx-auto mb-4 flex items-center justify-center">
              <Check className="w-8 h-8 text-yes-400" />
            </div>
            <h4 className="text-lg font-semibold text-white mb-2">
              {activeTab === 'add' ? 'Liquidity Added' : 'LP Withdrawn'}
            </h4>
            <TransactionLink
              transactionId={transactionId}
              className="mb-4"
              showCopy={true}
              showNote={false}
            />
            <button
              onClick={resetState}
              className="btn-secondary w-full mt-4"
            >
              New Transaction
            </button>
          </motion.div>
        ) : (
          <>
            {activeTab === 'withdraw' ? (
              <div className="space-y-4">
                {winnerClaimWindowActive ? (
                  <div className="p-4 rounded-xl bg-yellow-500/10 border border-yellow-500/20 mb-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-5 h-5 text-yellow-400 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-medium text-yellow-300">Winner claim window is active</p>
                        <p className="text-xs text-yellow-200/80 mt-1 leading-relaxed">
                          Winning traders must be able to redeem before LP collateral can leave the market.
                          {winnerClaimTimeRemaining
                            ? ` LP withdrawals unlock in about ${winnerClaimTimeRemaining}.`
                            : ' LP withdrawals will unlock after the current block height is verified and the priority window ends.'}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-brand-500/10 border border-brand-500/20 mb-2">
                    <div className="flex items-center gap-2">
                      <Droplets className="w-5 h-5 text-brand-400 flex-shrink-0" />
                      <p className="text-sm text-brand-400">
                        {isCancelled
                          ? 'This market was cancelled. Claim your LP tokens back.'
                          : 'This market has been resolved. Withdraw your LP share.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* LP Token Record — auto-fetch or manual */}
                <LPTokenSelector
                  lpTokens={lpTokens}
                  selectedLPIndex={selectedLPIndex}
                  isFetchingLP={isFetchingLP}
                  lpFetchError={lpFetchError}
                  showManualPaste={showManualPaste}
                  lpTokenRecord={lpTokenRecord}
                  onSelect={(idx: number) => {
                    setSelectedLPIndex(idx)
                    setLpTokenRecord(lpTokens[idx].plaintext)
                  }}
                  onManualChange={setLpTokenRecord}
                  onToggleManual={() => setShowManualPaste(!showManualPaste)}
                  onRefresh={fetchLPTokens}
                  tokenSymbol={tokenSymbol}
                />

                {withdrawEstimate !== null && (
                  <div className="p-4 rounded-xl bg-white/[0.03]">
                    <div className="flex justify-between items-center">
                      <span className="text-surface-400 text-sm">You receive (est.)</span>
                      <span className="text-white font-semibold">
                        {formatCredits(withdrawEstimate)} {tokenSymbol}
                      </span>
                    </div>
                    <p className="text-xs text-surface-500 mt-2">
                      Paid into your private balance. Winning shares not yet redeemed stay set aside
                      {!market.venue
                        ? ' and unclaimed creator fees stay set aside'
                        : selectedIsCreatorLp
                          ? '; your share of the LP fees and the market\'s unpaid creator fee are included'
                          : creatorFeeToCreatorLp
                            ? '; your share of the LP fees is included (the creator fee goes to the Creator LP)'
                            : '; the pool\'s creator and LP fees are included'}.
                    </p>
                  </div>
                )}

                {/* Venue: positions are private notes, so the panel cannot tell who created the market. */}
                {market.venue && wallet.connected && lpFetchedRef.current && !isFetchingLP && lpTokens.length === 0 && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <Info className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300/90 leading-relaxed">
                      Your private balance holds no LP position in this market. An LP position is a private note: the
                      account that added liquidity or created the market withdraws it.
                    </p>
                  </div>
                )}

                {/* Non-creator notice */}
                {!market.venue && !isCreator && wallet.connected && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <Info className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300/90 leading-relaxed">
                      Your wallet is not the creator of this market. You can only withdraw LP if you previously added liquidity via <span className="font-mono font-semibold">add_liquidity</span> and hold an LP Token record for this market.
                    </p>
                  </div>
                )}

                <button
                  onClick={handleWithdrawLpResolved}
                  disabled={!lpTokenRecord || isSubmitting || winnerClaimWindowActive}
                  className={cn(
                    'w-full flex items-center justify-center gap-2 btn-primary',
                    (!lpTokenRecord || winnerClaimWindowActive) && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      <span>Confirm in Wallet...</span>
                    </>
                  ) : (
                    <>
                      <Minus className="w-5 h-5" />
                      <span>
                        {isCancelled
                          ? 'Claim LP Refund'
                          : winnerClaimWindowActive
                            ? 'Winner Claim Window Active'
                            : 'Withdraw LP'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              /* ---- ADD TAB ---- */
              <div className="space-y-4">
                {/* Amount Input */}
                <div>
                  <label className="block text-sm text-surface-400 mb-2">
                    Amount ({tokenSymbol})
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      aria-label="Liquidity amount"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="0.00"
                      className="input-field text-xl font-semibold pr-20"
                    />
                    <div className="absolute right-4 top-1/2 -translate-y-1/2 text-surface-400 text-sm">
                      {tokenSymbol}
                    </div>
                  </div>
                  <div className="flex justify-between text-sm mt-2">
                    <span className="text-surface-500">
                      Private: {formatCredits(privateTokenBalance)} · Wallet: {formatCredits(walletTokenBalance)} {tokenSymbol}
                    </span>
                    <button
                      onClick={() => setAmount((Number(addLiquidityBalance) / 1_000_000).toString())}
                      className="text-brand-400 hover:text-brand-300"
                    >
                      Max
                    </button>
                  </div>
                  <p className="text-xs text-surface-500 mt-2">
                    Minimum liquidity: {(Number(governanceConfig.minLiquidity) / 1_000_000).toFixed(6)} {tokenSymbol}
                  </p>
                </div>

                {/* LP Shares Preview */}
                {amountMicro > 0n && (
                  <div className="p-4 rounded-xl bg-white/[0.03]">
                    <div className="flex justify-between items-center">
                      <span className="text-surface-400 text-sm">LP Shares You Receive</span>
                      <span className="text-white font-semibold">
                    {formatCredits(addLiquidityPreview)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center mt-2">
                      <span className="text-surface-400 text-sm">Share of Pool</span>
                      <span className="text-surface-300 text-sm">
                        {addOutlook
                          ? (addOutlook.poolShare * 100).toFixed(2)
                          : totalLiquidity > 0n
                            ? ((Number(amountMicro) / Number(totalLiquidity + amountMicro)) * 100).toFixed(2)
                            : '100.00'
                        }%
                      </span>
                    </div>
                    {addOutlook && (
                      <div className="mt-3 pt-3 border-t border-white/[0.06] space-y-1.5">
                        <p className="text-xs text-surface-500">If the market resolved with today&apos;s positions, you would withdraw:</p>
                        {addOutlook.payoutIfWins.map((payout, i) => (
                          <div key={i} className="flex justify-between items-center">
                            <span className="text-surface-400 text-sm">If {outcomeLabel(i)} wins</span>
                            <span className={cn('text-sm font-medium', payout < amountMicro ? 'text-yellow-300' : 'text-surface-200')}>
                              {formatCredits(payout)} {tokenSymbol}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {lopsidedWarning && worstCase && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300 leading-relaxed">
                      This market is lopsided. Liquidity is spread across the outcomes in proportion to the pool&apos;s reserves,
                      so most of a deposit made now backs the outcomes traders expect to lose. If {outcomeLabel(worstCase.index)} wins,
                      you would get back about {formatCredits(worstCase.amount)} of {formatCredits(amountMicro)} {tokenSymbol}, and
                      the difference goes to the earlier LPs. LP fees from later sells would add to it.
                    </p>
                  </div>
                )}

                {governanceConfig.pauseState && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300 leading-relaxed">
                      Liquidity changes are currently paused by governance. Adding new liquidity is temporarily unavailable.
                    </p>
                  </div>
                )}

                {!governanceConfig.pauseState && amountMicro > 0n && !meetsMinLiquidity && (
                  <div className="flex items-start gap-2.5 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300 leading-relaxed">
                      Enter at least {(Number(governanceConfig.minLiquidity) / 1_000_000).toFixed(6)} {tokenSymbol} to add liquidity under the active governance config.
                    </p>
                  </div>
                )}

                {/* Info */}
                <div className="p-3 rounded-lg bg-brand-500/5 border border-brand-500/20">
                  <p className="text-xs text-surface-400">
                    LPs earn the {lpFeePercent.toFixed(2)}% LP fee on every sell, in proportion to their share, and carry the
                    outcome risk of the pool. Liquidity stays locked until the market is resolved or cancelled.
                    {market.venue && ` Trades also pay a ${creatorFeePercent.toFixed(2)}% creator fee and a ${protocolFeePercent.toFixed(2)}% protocol fee. ${creatorFeeToCreatorLp
                      ? 'The creator fee stays in the pool with the LP fee but is paid only to the creator\'s own LP (Creator LP) when it withdraws; liquidity added here earns the LP fee.'
                      : 'This market predates the Creator LP, so its creator fee stays in the pool with the LP fee and both are paid to the LPs when they withdraw.'}`}
                  </p>
                </div>

                {market.venue && fees && (
                  <div className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.06] space-y-1.5" data-testid="venue-pool-fees">
                    <div className="flex justify-between text-xs">
                      <span className="text-surface-400">Creator fees in the pool{creatorFeeToCreatorLp ? ' (Creator LP)' : ''}</span>
                      <span className="text-white font-mono">{formatCredits(fees.creator_fees)} {tokenSymbol}</span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-surface-400">LP fees in the pool</span>
                      <span className="text-white font-mono">{formatCredits(fees.lp_fees ?? 0n)} {tokenSymbol}</span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-surface-400">Protocol fees (treasury)</span>
                      <span className="text-white font-mono">{formatCredits(fees.protocol_fees)} {tokenSymbol}</span>
                    </div>
                  </div>
                )}

                <button
                  onClick={handleAddLiquidity}
                  disabled={!amount || parseFloat(amount) <= 0 || isSubmitting || !!isMarketEnded || governanceConfig.pauseState || !meetsMinLiquidity}
                  className={cn(
                    'w-full flex items-center justify-center gap-2 btn-primary',
                    (!amount || parseFloat(amount) <= 0 || !!isMarketEnded || governanceConfig.pauseState || !meetsMinLiquidity) && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      <span>Confirm in Wallet...</span>
                    </>
                  ) : governanceConfig.pauseState ? (
                    <>
                      <Plus className="w-5 h-5" />
                      <span>Liquidity Paused</span>
                    </>
                  ) : amountMicro > 0n && !meetsMinLiquidity ? (
                    <>
                      <Plus className="w-5 h-5" />
                      <span>Minimum {(Number(governanceConfig.minLiquidity) / 1_000_000).toFixed(6)} {tokenSymbol}</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-5 h-5" />
                      <span>Add Liquidity</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Error Display */}
            {error && (
              <div className="flex items-start gap-3 p-4 rounded-xl bg-no-500/10 border border-no-500/20 mt-4">
                <AlertCircle className="w-5 h-5 text-no-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-no-400">{error}</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// LP Token Selector — auto-fetch from wallet + manual paste fallback
// ============================================================================

interface LPTokenSelectorProps {
  lpTokens: ParsedLPToken[]
  selectedLPIndex: number
  isFetchingLP: boolean
  lpFetchError: string | null
  showManualPaste: boolean
  lpTokenRecord: string
  onSelect: (idx: number) => void
  onManualChange: (value: string) => void
  onToggleManual: () => void
  onRefresh: () => void
  tokenSymbol: string
}

function LPTokenSelector({
  lpTokens,
  selectedLPIndex,
  isFetchingLP,
  lpFetchError,
  showManualPaste,
  lpTokenRecord,
  onSelect,
  onManualChange,
  onToggleManual,
  onRefresh,
  tokenSymbol,
}: LPTokenSelectorProps) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-sm text-surface-400">LP Token Record</label>
        <div className="flex items-center gap-2">
          <button
            onClick={onRefresh}
            disabled={isFetchingLP}
            className="flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn('w-3 h-3', isFetchingLP && 'animate-spin')} />
            {isFetchingLP ? 'Fetching...' : 'Refresh'}
          </button>
          <button
            onClick={onToggleManual}
            className="flex items-center gap-1 text-xs text-surface-500 hover:text-surface-300 transition-colors"
          >
            <Edit3 className="w-3 h-3" />
            {showManualPaste ? 'Auto' : 'Paste'}
          </button>
        </div>
      </div>

      {showManualPaste ? (
        /* Manual paste fallback */
        <div>
          <textarea
            value={lpTokenRecord}
            onChange={(e) => onManualChange(e.target.value)}
            placeholder="Paste your LPToken record plaintext here..."
            className="input-field w-full h-24 resize-none text-sm font-mono"
          />
          <p className="text-xs text-surface-500 mt-1">
            Paste the record from your wallet or block explorer.
          </p>
        </div>
      ) : isFetchingLP ? (
        /* Loading state */
        <div className="flex items-center justify-center gap-2 p-6 rounded-xl bg-white/[0.03] border border-white/[0.06]">
          <Loader2 className="w-4 h-4 animate-spin text-brand-400" />
          <span className="text-sm text-surface-400">Fetching LP tokens from wallet...</span>
        </div>
      ) : lpFetchError ? (
        /* Error state */
        <div className="p-4 rounded-xl bg-no-500/10 border border-no-500/20">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-no-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm text-no-400">{lpFetchError}</p>
              <button
                onClick={onToggleManual}
                className="text-xs text-surface-400 hover:text-surface-300 mt-1 underline"
              >
                Paste record manually instead
              </button>
            </div>
          </div>
        </div>
      ) : lpTokens.length === 0 ? (
        /* No records found */
        <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.06] text-center">
          <p className="text-sm text-surface-400 mb-2">No LP tokens found for this market</p>
          <p className="text-xs text-surface-500 mb-3">
            LP tokens are created when you add liquidity or create a market.
          </p>
          <button
            onClick={onToggleManual}
            className="text-xs text-brand-400 hover:text-brand-300 underline"
          >
            Paste record manually
          </button>
        </div>
      ) : (
        /* LP Token list */
        <div className="space-y-2">
          {lpTokens.map((lp, idx) => (
            <button
              key={idx}
              onClick={() => onSelect(idx)}
              className={cn(
                'w-full text-left p-3 rounded-xl border transition-all',
                selectedLPIndex === idx
                  ? 'bg-brand-500/10 border-brand-500/30'
                  : 'bg-white/[0.03] border-white/[0.06] hover:border-surface-600'
              )}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Droplets className="w-4 h-4 text-accent-400" />
                  <span className="text-sm font-semibold text-white">
                    {formatCredits(lp.lpShares)} LP shares
                  </span>
                  {lp.lpClass === LP_CLASS.FOUNDER && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-accent-300 bg-accent-500/10 rounded px-1.5 py-0.5" data-testid="creator-lp">
                      Creator LP
                    </span>
                  )}
                </div>
                <span className="text-xs text-surface-500 font-mono">
                  {tokenSymbol}
                </span>
              </div>
              {lp.lpClass === LP_CLASS.FOUNDER && (
                <p className="text-xs text-surface-400 mt-1">{CREATOR_LP_NOTE}</p>
              )}
              {lp.marketId && (
                <p className="text-[10px] text-surface-500 font-mono mt-1 truncate">
                  Market: {lp.marketId.slice(0, 20)}...
                </p>
              )}
            </button>
          ))}
          {lpTokens.length > 0 && (
            <p className="text-xs text-surface-500 text-center">
              {lpTokens.length} LP token{lpTokens.length > 1 ? 's' : ''} found
            </p>
          )}
        </div>
      )}
    </div>
  )
}
