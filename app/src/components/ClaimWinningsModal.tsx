import { motion, AnimatePresence } from 'framer-motion'
import {
  X,
  Trophy,
  Shield,
  Check,
  RefreshCcw,
  AlertTriangle,
  Loader2,
  Wallet,
  Search,
  ClipboardPaste,
} from 'lucide-react'
import { useState, useEffect, useCallback, useRef } from 'react'
import { type Bet, useBetsStore, useWalletStore, outcomeToIndex } from '@/lib/store'
import { useAleoTransaction } from '@/hooks/useAleoTransaction'
import { cn, formatCredits, getTokenSymbol } from '@/lib/utils'
import { getProgramIdForToken } from '@/lib/solana/market-client'
import { getMarketCredits, getRedeemFunction, getRefundFunction } from '@/lib/solana/claim-inputs'
import { diagnoseTransaction } from '@/lib/solana/market-extras'
import { fetchTurboShareRecords, TURBO_PROGRAM_ID, fetchMarketCredits as fetchTurboMarketCredits, fetchTurboPool } from '@/lib/turbo-client'
import { getMarketOutcomeLabels } from '@/lib/market-outcomes'
import { fetchOutcomeShareRecords, type ParsedOutcomeShare } from '@/lib/solana/share-records'
import { TransactionLink } from './TransactionLink'

interface ClaimWinningsModalProps {
  mode: 'winnings' | 'refund'
  isOpen: boolean
  onClose: () => void
  bets: Bet[]
  market?: { numOutcomes?: number; outcomeLabels?: string[] }
  onClaimSuccess?: () => void
}

interface InspectedOutcomeShareInput {
  marketId: string | null
  owner: string | null
  outcome: number | null
  quantity: bigint | null
  claimUnits: bigint | null
  refundAmount: bigint | null
}

function inspectOutcomeShareInput(text: string): InspectedOutcomeShareInput {
  // v37 uses `outcome:`, turbo uses `side:` — accept both
  const outcomeMatch = text.match(/outcome:\s*(\d+)u8/) || text.match(/side:\s*(\d+)u8/)
  const qtyMatch = text.match(/quantity:\s*(\d+)u128/)
  const claimUnitsMatch = text.match(/claim_units:\s*(\d+)u128/) || qtyMatch
  const refundAmountMatch = text.match(/refund_amount:\s*(\d+)u128/) || qtyMatch
  const marketMatch = text.match(/market_id:\s*(\d+field)/)
  const ownerMatch = text.match(/owner:\s*([1-9A-HJ-NP-Za-km-z]{32,44})/)

  return {
    marketId: marketMatch ? marketMatch[1] : null,
    owner: ownerMatch ? ownerMatch[1] : null,
    outcome: outcomeMatch ? parseInt(outcomeMatch[1]) : null,
    quantity: refundAmountMatch ? BigInt(refundAmountMatch[1]) : null,
    claimUnits: claimUnitsMatch ? BigInt(claimUnitsMatch[1]) : null,
    refundAmount: refundAmountMatch ? BigInt(refundAmountMatch[1]) : null,
  }
}

export function ClaimWinningsModal({
  mode,
  isOpen,
  onClose,
  bets,
  market,
  onClaimSuccess
}: ClaimWinningsModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [txId, setTxId] = useState<string | null>(null)
  const [txPhase, setTxPhase] = useState<'idle' | 'pending' | 'confirmed'>('idle')
  const [error, setError] = useState<string | null>(null)
  const { markBetClaimed, markBetUnclaimed } = useBetsStore()
  const { wallet } = useWalletStore()
  const { executeTransaction, pollTransactionStatus } = useAleoTransaction()

  // Record fetching state
  const [shareRecords, setShareRecords] = useState<ParsedOutcomeShare[]>([])
  const [selectedRecord, setSelectedRecord] = useState<ParsedOutcomeShare | null>(null)
  const [isFetchingRecords, setIsFetchingRecords] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [showPasteInput, setShowPasteInput] = useState(false)
  const [pastedRecord, setPastedRecord] = useState('')

  const isRefund = mode === 'refund'
  const bet = bets[0] // We handle one bet at a time
  const expectedOutcome = bet ? outcomeToIndex(bet.outcome) : null
  const expectedQuantity = bet ? (bet.sharesReceived || bet.amount) : null

  const matchesCurrentBet = useCallback((record: ParsedOutcomeShare) => {
    if (!bet) return false
    if (record.marketId && record.marketId !== bet.marketId) return false
    if (record.owner && wallet.address && record.owner !== wallet.address) return false
    return record.outcome === expectedOutcome
  }, [bet, expectedOutcome, wallet.address])

  const sortRecordsForBet = useCallback((records: ParsedOutcomeShare[]) => {
    if (!bet) return records

    return [...records].sort((a, b) => {
      const aExactQty = expectedQuantity != null && a.quantity === expectedQuantity ? 1 : 0
      const bExactQty = expectedQuantity != null && b.quantity === expectedQuantity ? 1 : 0
      if (aExactQty !== bExactQty) return bExactQty - aExactQty
      if (a.outcome !== b.outcome) return a.outcome - b.outcome
      if (a.quantity === b.quantity) return 0
      return a.quantity > b.quantity ? -1 : 1
    })
  }, [bet, expectedQuantity])

  const isTurboBet = bet?.marketQuestion?.includes('Up or Down') || bet?.outcome === 'up' || bet?.outcome === 'down'

  // Fetch records when modal opens
  const fetchRecords = useCallback(async () => {
    if (!bet) return
    setIsFetchingRecords(true)
    setFetchError(null)
    try {
      let records: ParsedOutcomeShare[]

      if (isTurboBet) {
        // Turbo markets: fetch TurboShare records and convert to ParsedOutcomeShare format
        let turboRecords = await fetchTurboShareRecords(bet.marketId)

        // Fallback: localStorage records saved at bet time (TurboMarketPanel)
        if (turboRecords.length === 0) {
          try {
            const stored = JSON.parse(localStorage.getItem('veiled_turbo_shares') || '{}')
            const saved: string[] = (stored[bet.marketId] || [])
              // Skip synthetic records with invalid commitments
              .filter((r: string) => !r.includes('_nonce: 0group'))
            const { parseTurboShare } = await import('@/lib/turbo-client')
            for (const text of saved) {
              const parsed = parseTurboShare(text)
              if (parsed && parsed.quantity > 0n) turboRecords.push(parsed)
            }
          } catch { /* ignore */ }
        }

        records = turboRecords.map(tr => ({
          plaintext: tr.plaintext,
          outcome: tr.side === 'UP' ? 1 : 2,
          quantity: tr.quantity,
          claimUnits: tr.claimUnits,
          refundAmount: tr.refundAmount,
          marketId: tr.marketId,
          ...(tr.owner ? { owner: tr.owner } : {}),
        }))
      } else {
        const betTokenType = (bet.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
        records = await fetchOutcomeShareRecords(getProgramIdForToken(betTokenType), bet.marketId)
      }
      // Don't filter by owner — Shield Wallet uses a relayer pattern where
      // record owner = relayer address, not the displayed wallet address.
      // Trust the wallet adapter to return only records it can sign for.
      const matchingRecords = sortRecordsForBet(records.filter(matchesCurrentBet))

      setShareRecords(matchingRecords)

      if (matchingRecords.length >= 1) {
        const exactMatch = matchingRecords.find(record => expectedQuantity != null && record.quantity === expectedQuantity)
        setSelectedRecord(exactMatch || (matchingRecords.length === 1 ? matchingRecords[0] : null))
      } else if (records.length === 0) {
        setSelectedRecord(null)
        setFetchError('No OutcomeShare records found. Your wallet may not support record fetching, or records may be spent.')
      } else {
        setSelectedRecord(null)
        setFetchError(
          isRefund
            ? 'No OutcomeShare record matching this position was found. Remaining records for this market belong to a different outcome or trade.'
            : 'No winning OutcomeShare record matching this bet was found. Remaining records for this market belong to a different outcome or trade.'
        )
      }
    } catch (err) {
      console.error('Failed to fetch OutcomeShare records:', err)
      setFetchError('Failed to fetch records from wallet. Try pasting the record manually.')
    } finally {
      setIsFetchingRecords(false)
    }
  }, [bet, expectedQuantity, isRefund, matchesCurrentBet, sortRecordsForBet, isTurboBet, markBetClaimed, onClaimSuccess, wallet.address])

  // Read the records when the modal opens, or when its bet or the wallet changes: not whenever fetchRecords is rebuilt.
  // Reading the notes signals "notes changed", Portfolio re-renders on that signal (and its onClaimSuccess is a new
  // function each time), so re-reading on every rebuild looped and the modal flickered between "Fetching..." and its
  // records.
  const fetchRecordsRef = useRef(fetchRecords)
  fetchRecordsRef.current = fetchRecords
  const betId = bet?.id
  useEffect(() => {
    if (isOpen && betId && wallet.connected) {
      fetchRecordsRef.current()
    }
    if (!isOpen) {
      // Reset state when modal closes
      setShareRecords([])
      setSelectedRecord(null)
      setFetchError(null)
      setShowPasteInput(false)
      setPastedRecord('')
    }
  }, [isOpen, betId, wallet.connected])

  const handleClose = () => {
    setError(null)
    setTxId(null)
    setTxPhase('idle')
    onClose()
  }

  const handleMarkClaimed = () => {
    if (bet) {
      markBetClaimed(bet.id)
      onClaimSuccess?.()
    }
    handleClose()
  }

  // Get the record plaintext to use for the transaction
  const getRecordPlaintext = (): string | null => {
    if (selectedRecord) return selectedRecord.plaintext
    if (pastedRecord.trim()) return pastedRecord.trim()
    return null
  }

  // Execute claim/redeem via wallet
  const handleWalletClaim = async () => {
    if (!bet || !wallet.connected) return

    const recordPlaintext = getRecordPlaintext()
    if (!recordPlaintext) {
      setError('No OutcomeShare record selected. Fetch records or paste one manually.')
      return
    }

    setIsSubmitting(true)
    setError(null)
    try {
      // Redeem and refund are relayed private actions: the relayer pays the gas.

      const inspectedRecord = selectedRecord ?? inspectOutcomeShareInput(recordPlaintext)
      if (inspectedRecord.marketId && inspectedRecord.marketId !== bet.marketId) {
        throw new Error('The selected OutcomeShare record belongs to a different market.')
      }
      if (!wallet.address) {
        throw new Error('No wallet connected. Please connect your wallet before claiming.')
      }
      // Don't enforce strict owner check — Shield Wallet uses a relayer where
      // record owner = relayer, not the display address. The wallet adapter
      // handles routing, and the contract's `self.caller` will be whoever
      // actually signs on-chain.
      if (inspectedRecord.outcome != null && inspectedRecord.outcome !== expectedOutcome) {
        throw new Error(
          `The selected OutcomeShare record is for ${resolveOutcomeLabel(inspectedRecord.outcome)}, ` +
          `but this bet needs ${resolveOutcomeLabel(expectedOutcome || 1)}.`
        )
      }

      const tokenType = (bet.tokenType || 'NEAR') as 'NEAR' | 'USDCX' | 'USAD'
      // Collateral check — skip for turbo (handled differently in turbo claim)
      if (!isTurboBet && inspectedRecord.quantity != null) {
        try {
          const remainingCollateral = await getMarketCredits(bet.marketId, getProgramIdForToken(tokenType))
          if (remainingCollateral !== null && remainingCollateral < inspectedRecord.quantity) {
            throw new Error(
              `This market only has ${formatCredits(remainingCollateral)} ${getTokenSymbol(tokenType)} remaining on-chain, ` +
              `but this share record needs ${formatCredits(inspectedRecord.quantity)} ${getTokenSymbol(tokenType)}. ` +
              `Redemption will be rejected until enough collateral remains.`
            )
          }
        } catch (collateralErr) {
          if (collateralErr instanceof Error && collateralErr.message.includes('remaining on-chain')) {
            throw collateralErr
          }
        }
      }

      let txProgram: string
      let txFunction: string
      let txInputs: string[]

      // Solana: a turbo claim or refund is a private action (TURBO_CLAIM 13): every stake note of this side of the
      // round, proved here and relayed; the wallet signs nothing. The program's own rules (settled or cancelled,
      // winning side) are checked by claimTurbo before anything is proved.
      if (isTurboBet) {
        const side = inspectedRecord.outcome === 2 ? 'DOWN' : 'UP'
        const { claimTurbo } = await import('@/lib/solana/turbo')
        const claimed = await claimTurbo({ round: bet.marketId, side })
        setTxId(claimed.txHash)
        markBetClaimed(bet.id)
        onClaimSuccess?.()
        setTxPhase('confirmed')
        return
      }

      if (isTurboBet) {
        // Turbo claim: claim_winnings(market_id, share_record, declared_payout)
        // or claim_refund(market_id, share_record, expected_amount)
        txProgram = TURBO_PROGRAM_ID
        if (isRefund) {
          txFunction = 'claim_refund'
          const refundAmount = inspectedRecord.refundAmount ?? inspectedRecord.quantity
          if (refundAmount == null || refundAmount === 0n) {
            throw new Error('Share record has refund amount 0 — cannot claim refund.')
          }
          txInputs = [bet.marketId, recordPlaintext, `${refundAmount}u128`]
        } else {
          // Fetch EVERY piece of on-chain state the contract will assert on,
          // so we can fail fast with a clear error instead of sending a tx
          // that just gets rejected on-chain with an opaque "assert failed".
          const { fetchTurboMarket } = await import('@/lib/turbo-client')
          const [pool, credits, turboMarket] = await Promise.all([
            fetchTurboPool(bet.marketId),
            fetchTurboMarketCredits(bet.marketId),
            fetchTurboMarket(bet.marketId),
          ])
          if (!pool || credits == null || !turboMarket) {
            throw new Error('Could not load turbo market state. Try again in a moment.')
          }

          // Pre-flight 1: market must be resolved (status 2)
          if (turboMarket.status !== 'resolved') {
            throw new Error(
              `Turbo market is not yet resolved on-chain (status=${turboMarket.status}). ` +
              `Wait for the oracle to post the closing price.`
            )
          }

          // Pre-flight 2: user's share side must equal the winning side.
          // Contract asserts `share_side == m.winning_outcome` — if the
          // bet store was synced incorrectly the user might try to claim
          // on a losing share, which would just get rejected.
          const userSide = inspectedRecord.outcome === 1 ? 'UP' : 'DOWN'
          if (turboMarket.winningOutcome !== userSide) {
            throw new Error(
              `This share is on ${userSide} but the market resolved ${turboMarket.winningOutcome}. ` +
              `The bet status in your portfolio is stale — refresh and it should show as Lost.`
            )
          }

          const totalWinning = (inspectedRecord.outcome === 1)
            ? pool.totalUpShares : pool.totalDownShares
          if (totalWinning === 0n) {
            throw new Error(
              'Turbo market resolved with 0 winning claim units on-chain. ' +
              'Claim would be rejected until the market state is repaired.'
            )
          }
          if (credits === 0n) {
            throw new Error(
              'Turbo market payout snapshot is 0 on-chain. ' +
              'This share cannot redeem from an empty payout pool.'
            )
          }

          const shareClaimUnits = inspectedRecord.claimUnits ?? inspectedRecord.quantity ?? 0n
          if (shareClaimUnits === 0n) {
            throw new Error('Share record has claim units 0 — cannot claim.')
          }
          // Match the contract formula EXACTLY:
          //   payout = (share_claim_units * total_pool) / total_winning_claim_units
          // Using BigInt truncating division so we agree with u128 integer
          // division in Leo. Any mismatch here will fail `declared_payout
          // == payout` in claim_winnings_fin.
          const declaredPayout = (shareClaimUnits * credits) / totalWinning
          if (declaredPayout === 0n) {
            throw new Error(
              `Computed payout is 0 — shareClaimUnits=${shareClaimUnits} × credits=${credits} / totalWinning=${totalWinning}. ` +
              `Contract asserts payout > 0 so this would be rejected.`
            )
          }

          console.log('[turbo-claim] preflight OK', {
            programId: TURBO_PROGRAM_ID,
            marketId: bet.marketId,
            recordOwner: inspectedRecord.owner,
            recordSide: userSide,
            walletAddress: wallet.address,
            marketStatus: turboMarket.status,
            marketWinningOutcome: turboMarket.winningOutcome,
            shareClaimUnits: shareClaimUnits.toString(),
            shareRefundAmount: (inspectedRecord.refundAmount ?? inspectedRecord.quantity ?? 0n).toString(),
            totalUpShares: pool.totalUpShares.toString(),
            totalDownShares: pool.totalDownShares.toString(),
            totalWinning: totalWinning.toString(),
            marketPayouts: credits.toString(),
            declaredPayout: declaredPayout.toString(),
            plaintextPreview: recordPlaintext.slice(0, 120) + '…',
          })
          txFunction = 'claim_winnings'
          txInputs = [bet.marketId, recordPlaintext, `${declaredPayout}u128`]
        }
      } else {
        txProgram = getProgramIdForToken(tokenType)
        txFunction = isRefund ? getRefundFunction(tokenType) : getRedeemFunction(tokenType)
        txInputs = [recordPlaintext]
      }

      const result = await executeTransaction({
        program: txProgram,
        function: txFunction,
        inputs: txInputs,
        fee: 1.5,
        recordIndices: isTurboBet ? [1] : [0], // turbo: share record at index 1 (after market_id)
      })

      if (result?.transactionId) {
        const submittedTxId = result.transactionId
        setTxId(submittedTxId)
        setTxPhase('pending')

        // Optimistically mark claimed and store the claim tx ID so we can
        // later verify on-chain and auto-revert if it was rejected.
        markBetClaimed(bet.id)
        try {
          const store = useBetsStore.getState()
          const updated = store.userBets.map(b =>
            b.id === bet.id ? { ...b, claimTxId: submittedTxId } : b
          )
          useBetsStore.setState({ userBets: updated })
        } catch { /* ignore */ }
        onClaimSuccess?.()

        const onChainVerify = submittedTxId.startsWith('at1')
          ? async () => {
              const diagnosis = await diagnoseTransaction(submittedTxId)
              return diagnosis.status === 'accepted'
            }
          : undefined

        void pollTransactionStatus(
          submittedTxId,
          async (status, onChainTxId) => {
            const finalTxId = onChainTxId || submittedTxId
            if (onChainTxId) {
              setTxId(onChainTxId)
            }

            if (status === 'confirmed') {
              setTxPhase('confirmed')
              return
            }

            setTxPhase('idle')
            setTxId(null)

            if (status === 'failed') {
              // Revert the optimistic claimed flag so user can retry
              markBetUnclaimed(bet.id)
              let message = `${isRefund ? 'Refund' : 'Redemption'} failed.`
              try {
                if (finalTxId.startsWith('at1')) {
                  const diagnosis = await diagnoseTransaction(finalTxId)
                  const suffix = diagnosis.message ? ` ${diagnosis.message}` : ''
                  if (diagnosis.status === 'rejected') {
                    message = `Transaction was rejected on-chain.${suffix}`
                  } else if (diagnosis.status === 'accepted') {
                    // Tx actually succeeded — keep claimed flag
                    markBetClaimed(bet.id)
                    setTxPhase('confirmed')
                    return
                  }
                }
              } catch {
                // keep fallback message
              }
              setError(message + ' You can retry from the Unredeemed tab.')
              return
            }

            // Timeout — verify on-chain status before deciding
            if (finalTxId.startsWith('at1')) {
              try {
                const diagnosis = await diagnoseTransaction(finalTxId)
                if (diagnosis.status === 'rejected') {
                  markBetUnclaimed(bet.id)
                  setError('Transaction was rejected on-chain. You can retry from the Unredeemed tab.')
                  return
                }
                if (diagnosis.status === 'accepted') {
                  setTxPhase('confirmed')
                  return
                }
              } catch { /* fall through */ }
            }
            // Unknown status — revert to be safe (user can retry)
            markBetUnclaimed(bet.id)
            setError(
              `Transaction status unknown. If it succeeded on-chain, the bet will show as claimed after page refresh.`
            )
          },
          30,
          10_000,
          onChainVerify,
        )
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      console.error(`${isRefund ? 'Claim refund' : 'Redeem shares'} failed:`, err)
      const msg = err instanceof Error ? err.message : 'Transaction failed'
      setError(msg)
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!bet) return null

  const tokenType = bet.tokenType || 'NEAR'
  const tokenSymbol = getTokenSymbol(tokenType)

  // FPMM: winning shares redeem 1:1, payout = quantity from OutcomeShare record (most accurate)
  // Fallback chain: selected record quantity > bet.sharesReceived > bet.amount
  const recordQuantity = selectedRecord?.quantity
  const payoutDisplay = isRefund
    ? formatCredits(bet.amount)
    : formatCredits(recordQuantity || bet.sharesReceived || bet.amount)

  // Resolve outcome label from market data
  const resolveOutcomeLabel = (outcomeNum: number): string => {
    if (outcomeNum < 1) return 'Pending'
    // Turbo rounds are not in the market list; their bets are 'up' (outcome 1) or 'down' (outcome 2).
    if (!market && (bet.outcome === 'up' || bet.outcome === 'down')) return outcomeNum === 1 ? 'UP' : 'DOWN'
    return market ? (getMarketOutcomeLabels({
      numOutcomes: Math.max(market.numOutcomes || market.outcomeLabels?.length || 2, 2),
      outcomeLabels: market.outcomeLabels ?? [],
    })[outcomeNum - 1] || `Outcome ${outcomeNum}`) : `Outcome ${outcomeNum}`
  }

  const hasRecord = !!getRecordPlaintext()
  const canMarkClaimedManually = fetchError === 'No OutcomeShare records found. Your wallet may not support record fetching, or records may be spent.'
  const hasRecordMismatch = !!fetchError && fetchError.includes('different outcome or trade')

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50"
          />

          {/* Modal */}
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="w-full max-w-lg max-h-[85vh] overflow-y-auto"
          >
            <div className="glass-card overflow-hidden">
              {/* Header */}
              <div className="relative p-6 border-b border-white/[0.04]">
                <button
                  onClick={handleClose}
                  className="absolute right-4 top-4 p-2 rounded-lg hover:bg-surface-800 transition-colors"
                >
                  <X className="w-5 h-5 text-surface-400" />
                </button>

                <div className="flex items-center gap-3">
                  <div className={cn(
                    "w-12 h-12 rounded-xl flex items-center justify-center",
                    isRefund
                      ? "bg-orange-500/20"
                      : "bg-gradient-to-br from-yellow-500/20 to-orange-500/20"
                  )}>
                    {isRefund ? (
                      <RefreshCcw className="w-6 h-6 text-orange-400" />
                    ) : (
                      <Trophy className="w-6 h-6 text-yellow-400" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-xl font-semibold text-white">
                      {isRefund ? 'Claim Refund' : 'Redeem Winnings'}
                    </h2>
                    <p className="text-sm text-surface-400">
                      {isRefund ? 'Market was cancelled — get your tokens back' : 'Redeem your winning shares for tokens'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Content */}
              <div className="p-6 space-y-6">
                {/* Transaction success */}
                {txId ? (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="text-center space-y-4"
                  >
                    <div className={cn(
                      "w-16 h-16 rounded-full mx-auto flex items-center justify-center",
                      txPhase === 'pending'
                        ? "bg-brand-500/20"
                        : isRefund ? "bg-orange-500/20" : "bg-yes-500/20"
                    )}>
                      {txPhase === 'pending' ? (
                        <Loader2 className="w-8 h-8 animate-spin text-brand-400" />
                      ) : (
                        <Check className={cn("w-8 h-8", isRefund ? "text-orange-400" : "text-yes-400")} />
                      )}
                    </div>
                    <div>
                      <h4 className="text-lg font-semibold text-white">
                        {txPhase === 'pending'
                          ? 'Transaction Submitted'
                          : isRefund ? 'Refund Submitted' : 'Redemption Submitted'}
                      </h4>
                      <p className="text-sm text-surface-400 mt-1">
                        {txPhase === 'pending'
                          ? 'Waiting for final confirmation. Your portfolio will only be marked as claimed after the transaction is accepted.'
                          : 'Transaction confirmed. Your portfolio has been marked as claimed.'}
                      </p>
                    </div>
                    <TransactionLink
                      transactionId={txId}
                      showCopy={true}
                      showNote={true}
                    />
                    <button onClick={handleClose} className="w-full btn-secondary mt-4">
                      {txPhase === 'pending' ? 'Close' : 'Done'}
                    </button>
                  </motion.div>
                ) : (
                  <>
                    {/* Bet Summary */}
                    <div className={cn(
                      "p-4 rounded-xl border",
                      isRefund
                        ? "bg-orange-500/5 border-orange-500/20"
                        : "bg-yes-500/5 border-yes-500/20"
                    )}>
                      <p className="text-sm text-surface-400 mb-2 truncate">
                        {bet.marketQuestion || `Market ${bet.marketId}`}
                      </p>
                      <div className="flex items-center justify-between">
                        <div>
                          {(() => {
                            const idx = outcomeToIndex(bet.outcome)
                            const colors = [
                              'bg-yes-500/20 text-yes-400',
                              'bg-no-500/20 text-no-400',
                              'bg-purple-500/20 text-purple-400',
                              'bg-yellow-500/20 text-yellow-400',
                            ]
                            return (
                              <span className={cn(
                                "text-xs font-medium px-2 py-0.5 rounded-full",
                                colors[idx - 1] || colors[0]
                              )}>
                                {resolveOutcomeLabel(outcomeToIndex(bet.outcome))}
                              </span>
                            )
                          })()}
                          <span className="text-sm text-surface-400 ml-2">
                            Shares: {formatCredits(bet.amount)} {tokenSymbol}
                          </span>
                        </div>
                        <div className="text-right">
                          <p className={cn(
                            "text-2xl font-bold",
                            isRefund ? "text-orange-400" : "text-yes-400"
                          )}>
                            {isRefund ? '' : '+'}{payoutDisplay}
                          </p>
                          <p className="text-xs text-surface-500">{tokenSymbol}</p>
                        </div>
                      </div>
                    </div>

                    {/* Record Selection */}
                    {wallet.connected && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-surface-300">OutcomeShare Record</p>
                          <button
                            onClick={fetchRecords}
                            disabled={isFetchingRecords}
                            className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1"
                          >
                            {isFetchingRecords ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Search className="w-3 h-3" />
                            )}
                            {isFetchingRecords ? 'Fetching...' : 'Fetch Records'}
                          </button>
                        </div>

                        {/* Records list */}
                        {shareRecords.length > 0 && (
                          <div className="space-y-2 max-h-40 overflow-y-auto">
                            {shareRecords.map((rec, idx) => (
                              <button
                                key={idx}
                                onClick={() => {
                                  setSelectedRecord(rec)
                                  setShowPasteInput(false)
                                  setPastedRecord('')
                                }}
                                className={cn(
                                  "w-full p-3 rounded-lg border text-left transition-all text-sm",
                                  selectedRecord === rec
                                    ? "border-brand-500/50 bg-brand-500/10"
                                    : "border-surface-700 bg-white/[0.02] hover:border-surface-600"
                                )}
                              >
                                <div className="flex items-center justify-between">
                                  <span className={cn(
                                    "text-xs font-medium px-2 py-0.5 rounded-full",
                                    [
                                      'bg-yes-500/20 text-yes-400',
                                      'bg-no-500/20 text-no-400',
                                      'bg-purple-500/20 text-purple-400',
                                      'bg-yellow-500/20 text-yellow-400',
                                    ][rec.outcome - 1] || 'bg-yes-500/20 text-yes-400'
                                  )}>
                                    {resolveOutcomeLabel(rec.outcome)}
                                  </span>
                                  <span className="text-surface-300 font-medium">
                                    {formatCredits(rec.quantity)} shares
                                  </span>
                                </div>
                                {selectedRecord === rec && (
                                  <Check className="w-4 h-4 text-brand-400 absolute right-3 top-3" />
                                )}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* No records found — likely already redeemed */}
                        {fetchError && !isFetchingRecords && !showPasteInput && (
                          <div className="p-4 rounded-xl bg-yellow-500/5 border border-yellow-500/20 space-y-3">
                            <div className="flex items-start gap-3">
                              <Check className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                              <div>
                                <p className="text-sm font-medium text-yellow-300">
                                  {hasRecordMismatch ? 'Record Mismatch' : 'Already Redeemed?'}
                                </p>
                                <p className="text-xs text-surface-400 mt-1">
                                  {hasRecordMismatch
                                    ? fetchError
                                    : 'No unspent OutcomeShare records were found for this market. Only mark this bet as claimed if you have already verified a successful redemption in your wallet or on the explorer.'}
                                </p>
                              </div>
                            </div>
                            {canMarkClaimedManually && (
                              <button
                                onClick={handleMarkClaimed}
                                className="w-full py-2.5 rounded-xl font-medium bg-yellow-500/20 hover:bg-yellow-500/30 text-yellow-300 border border-yellow-500/30 transition-colors flex items-center justify-center gap-2"
                              >
                                <Check className="w-4 h-4" />
                                Mark as Claimed Manually
                              </button>
                            )}
                          </div>
                        )}

                        {/* Paste record toggle */}
                        <button
                          onClick={() => {
                            setShowPasteInput(!showPasteInput)
                            if (!showPasteInput) {
                              setSelectedRecord(null)
                            }
                          }}
                          className="text-xs text-surface-400 hover:text-surface-300 flex items-center gap-1"
                        >
                          <ClipboardPaste className="w-3 h-3" />
                          {showPasteInput ? 'Hide paste input' : 'Paste record manually'}
                        </button>

                        {/* Manual paste input */}
                        {showPasteInput && (
                          <textarea
                            value={pastedRecord}
                            onChange={(e) => {
                              setPastedRecord(e.target.value)
                              setSelectedRecord(null)
                            }}
                            placeholder="{ owner: Solana address, market: address, outcome: 1, quantity: ..., share_nonce: ... }"
                            className="w-full p-3 rounded-lg bg-surface-900 border border-surface-700 text-xs text-surface-300 font-mono resize-none focus:border-brand-500/50 focus:outline-none"
                            rows={4}
                          />
                        )}
                      </div>
                    )}

                    {/* Error display */}
                    {error && (
                      <div className="flex items-start gap-3 p-4 rounded-xl bg-no-500/10 border border-no-500/20">
                        <AlertTriangle className="w-5 h-5 text-no-400 flex-shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <p className="text-sm font-medium text-no-400">Transaction Failed</p>
                          <p className="text-xs text-surface-400 mt-1">{error}</p>
                          <p className="text-xs text-surface-500 mt-2">
                            If the wallet cannot find the record, try pasting it manually or use the CLI method below.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Wallet Claim Button */}
                    {wallet.connected && (
                      <div className="space-y-3">
                        <button
                          onClick={handleWalletClaim}
                          disabled={isSubmitting || !hasRecord}
                          className={cn(
                            "w-full py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2",
                            isRefund
                              ? "bg-orange-500 hover:bg-orange-400 text-on-accent"
                              : "bg-gradient-to-r from-yes-500 to-brand-500 hover:from-yes-400 hover:to-brand-400 text-on-accent",
                            (isSubmitting || !hasRecord) && "opacity-70 cursor-not-allowed"
                          )}
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 className="w-5 h-5 animate-spin" />
                              <span>Confirm in Wallet...</span>
                            </>
                          ) : (
                            <>
                              <Wallet className="w-5 h-5" />
                              <span>{isRefund ? 'Claim Refund' : 'Redeem'}</span>
                            </>
                          )}
                        </button>
                        {!hasRecord && (
                          <p className="text-xs text-surface-500 text-center">
                            Select or paste an OutcomeShare record to continue.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Privacy Notice */}
                    <div className="flex items-start gap-3 p-4 rounded-xl bg-brand-500/5 border border-brand-500/20">
                      <Shield className="w-5 h-5 text-brand-400 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-brand-300">Privacy Preserved</p>
                        <p className="text-xs text-surface-400 mt-1">
                          {isRefund
                            ? 'Your refund will be transferred privately. No one can see your position.'
                            : 'Your winnings are transferred privately via ZK proof. Your payout amount is hidden from observers.'}
                        </p>
                      </div>
                    </div>


                    {/* Close button */}
                    <button onClick={handleClose} className="w-full btn-secondary">
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </div>
          </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  )
}
