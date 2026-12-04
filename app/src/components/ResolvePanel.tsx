import { motion } from 'framer-motion'
import { voteButton, VOTE_CONFIRM_LABEL } from '@/lib/vote-confirm'
import {
  Lock,
  Gavel,
  CheckCircle2,
  Loader2,
  AlertCircle,
  Clock,
  ArrowRight,
  Shield,
  Coins,
  Swords,
  ExternalLink,
} from 'lucide-react'
import { useState, useEffect, useMemo } from 'react'
import { type Market, useWalletStore } from '@/lib/store'
import { useAleoTransaction } from '@/hooks/useAleoTransaction'
import { cn, getTokenSymbol } from '@/lib/utils'
import { devLog, devWarn } from '@/lib/logger'
import {
  getMarket,
  getMarketResolution,
  getCurrentBlockHeight,
  hasUserVotedOnMarket,
  MARKET_STATUS,
  type MarketResolutionData,
  getProgramIdForMarket,
} from '@/lib/solana/market-client'
import {
  buildCancelMarketInputs,
  buildChallengeOutcomeInputs as buildDisputeInputs,
  buildCloseMarketInputs,
  buildFinalizeVotesInputs,
  buildSubmitOutcomeInputs as buildVoteOutcomeInputs,
} from '@/lib/solana/venue-inputs'
import { TransactionLink } from './TransactionLink'
import { config } from '@/lib/config'
import { getNearMarket, type NearMarket } from '@/lib/solana/chain'
import { getNearConfig, getNearVote, getVoteEvidence } from '@/lib/solana/near-config'
import { currentAccountId } from '@/lib/solana/wallet-store'
import { isMockData } from '@/lib/solana/mode'
import { FEATURES, PUBLIC_CALL_GAS_MICRO } from '@/lib/solana/config'
import { formatWindow } from '@/lib/solana/governance'
import { stepChip, type ResolveStep } from '@/lib/solana/resolve-steps'
import { VoteOutcomeText } from './VoteOutcomeText'
import { AiVoteCard } from './AiVoteCard'

interface ResolvePanelProps {
  market: Market
  resolution: MarketResolutionData | null
  onResolutionChange?: () => void
}


// Resolution rules of the venue (VenueConfig). The panel reads the live values, and the venue program takes the
// on-chain bond amounts itself, so these defaults only cover the first render.
interface ResolutionRules {
  voteBond: bigint
  minVoters: number
  disputeMultiplier: bigint
  /** Ticks the committee has to decide a dispute before the market is cancelled. */
  disputedTimeout: number
  /** A vote's bond is at least this share of the market's collateral (bps). */
  bondFloorBps: number
}
const DEFAULT_RULES: ResolutionRules = { voteBond: 1_000_000n, minVoters: 1, disputeMultiplier: 2n, disputedTimeout: 0, bondFloorBps: 100 }
const nearAmount = (micro: bigint) => `${Number(micro) / 1_000_000} USDC`
const solAmount = (microSol: bigint) => `${Number(microSol) / 1_000_000} SOL`
const gasText = (call: string, microSol: bigint) =>
  `${call} is signed by your wallet and needs about ${solAmount(PUBLIC_CALL_GAS_MICRO)} for the network fee and account rent, ` +
  `but your wallet holds ${solAmount(microSol)}.`
const MAX_EVIDENCE = 300

/** A vote's evidence as a link when it is a plain http(s) URL; anything else is shown as text. */
function evidenceHref(evidence: string): string | null {
  try {
    const u = new URL(evidence)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

function Evidence({ text }: { text: string }) {
  const href = evidenceHref(text)
  if (!href) return <span className="text-surface-300 break-all">{text}</span>
  const shown = href.replace(/^https?:\/\//, '').replace(/#.*$/, '')
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-brand-300 hover:text-brand-200 break-all">
      <span>{shown.length > 60 ? `${shown.slice(0, 57)}…` : shown}</span>
      <ExternalLink className="w-3 h-3 flex-shrink-0" />
    </a>
  )
}

interface ParsedVoterBondReceipt {
  plaintext: string
  marketId: string | null
  votedOutcome: number | null
  owner: string | null
}

type BondIndicatorStatus = 'idle' | 'wallet_required' | 'checking' | 'claimable' | 'slashed' | 'claimed' | 'missing' | 'error'

interface BondIndicatorState {
  status: BondIndicatorStatus
  receipt: ParsedVoterBondReceipt | null
  message?: string
}

interface MarketReceiptScanResult {
  unspent: ParsedVoterBondReceipt | null
  spent: ParsedVoterBondReceipt | null
}

function parseVoterBondReceipt(text: string): ParsedVoterBondReceipt | null {
  const plaintext = String(text)
  if (!plaintext.includes('voted_outcome') || !plaintext.includes('bond_nonce')) return null

  const marketMatch = plaintext.match(/market_id:\s*([0-9]+field)/)
  const outcomeMatch = plaintext.match(/voted_outcome:\s*(\d+)u8/)
  const ownerMatch = plaintext.match(/owner:\s*([1-9A-HJ-NP-Za-km-z]{32,44})/)

  if (!marketMatch || !outcomeMatch) return null

  return {
    plaintext,
    marketId: marketMatch[1] ?? null,
    votedOutcome: Number(outcomeMatch[1]),
    owner: ownerMatch?.[1] ?? null,
  }
}

function isSpentRecord(record: any): boolean {
  return record?.spent === true
    || record?.is_spent === true
    || record?.isSpent === true
    || record?.status === 'spent'
    || record?.status === 'Spent'
    || record?.recordStatus === 'spent'
    || record?.recordStatus === 'Spent'
}

async function inspectVoterBondReceiptsForMarket(
  programId: string,
  marketId: string,
  logPrefix: string = '[ClaimBond]',
): Promise<MarketReceiptScanResult> {
  let matchedUnspent: ParsedVoterBondReceipt | null = null
  let matchedSpent: ParsedVoterBondReceipt | null = null
  const tryUseReceipt = (candidate: unknown, source: string, spent: boolean): boolean => {
    const parsed = parseVoterBondReceipt(String(candidate ?? ''))
    if (!parsed) return false
    if (parsed.marketId !== marketId) {
      devLog(`${logPrefix} Skipping ${source} receipt for different market:`, parsed.marketId)
      return false
    }
    if (spent) {
      if (!matchedSpent) {
        matchedSpent = parsed
        devLog(`${logPrefix} Found spent receipt from ${source} for market ${parsed.marketId}, outcome ${parsed.votedOutcome}`)
      }
      return Boolean(matchedUnspent)
    }
    matchedUnspent = parsed
    devLog(`${logPrefix} Matched unspent receipt from ${source} for market ${parsed.marketId}, outcome ${parsed.votedOutcome}`)
    return true
  }

  // Solana: votes are public venue state, so the bond "receipt" is the wallet's Vote account on the market.
  const account = await currentAccountId().catch(() => null)
  if (account) {
    const vote = await getNearVote(marketId, account)
    if (!vote) return { unspent: null, spent: null }
    const receipt: ParsedVoterBondReceipt = {
      plaintext: [
        '{',
        `  owner: ${account}.private,`,
        `  market_id: ${marketId}.private,`,
        `  voted_outcome: ${vote.outcome}u8.private,`,
        `  bond_amount: ${vote.bond}u64.private,`,
        '  bond_nonce: 0field.private,',
        '  _nonce: 0group.public',
        '}',
      ].join('\n'),
      marketId,
      votedOutcome: vote.outcome,
      owner: account,
    }
    devLog(`${logPrefix} Venue vote for ${marketId}: outcome ${vote.outcome}, claimed ${vote.claimed}`)
    return vote.claimed ? { unspent: null, spent: receipt } : { unspent: receipt, spent: null }
  }

  const adapterFn = (window as any).__aleoRequestRecords
  if (!matchedUnspent && typeof adapterFn === 'function') {
    try {
      devLog(`${logPrefix} Strategy 1: adapter requestRecords(programId, true)`)
      const records = await adapterFn(programId, true)
      const arr = Array.isArray(records) ? records : (records?.records || [])
      devLog(`${logPrefix} Got ${arr.length} records, names:`, arr.map((r: any) => r?.recordName || '?').join(', '))
      for (const r of arr) {
        if (!r) continue
        const name = r?.recordName || r?.record_name || ''
        if (name !== 'VoterBondReceipt') continue
        const plain = r?.plaintext || r?.data || r?.value || ''
        if (tryUseReceipt(plain, 'adapter plaintext', isSpentRecord(r))) break
      }
    } catch (error) {
      devWarn(`${logPrefix} Strategy 1 failed:`, error)
    }
  }

  const shieldObj = (window as any).shield || (window as any).shieldWallet
  if (!matchedUnspent && shieldObj?.requestRecords) {
    try {
      devLog(`${logPrefix} Strategy 2: requestRecords + decrypt`)
      const records = await shieldObj.requestRecords(programId)
      const arr = Array.isArray(records) ? records : (records?.records || [])
      const decryptFn = (window as any).__aleoDecrypt
      for (const r of arr) {
        if (!r) continue
        const name = r?.recordName || r?.record_name || ''
        if (name !== 'VoterBondReceipt') continue
        const isSpent = isSpentRecord(r)
        const ciphertext = r?.recordCiphertext || r?.record_ciphertext || r?.ciphertext
        if (ciphertext && typeof decryptFn === 'function') {
          try {
            devLog(`${logPrefix} Decrypting VoterBondReceipt ciphertext...`)
            const decrypted = await decryptFn(String(ciphertext))
            if (tryUseReceipt(decrypted, 'decrypted ciphertext', isSpent)) break
          } catch (decryptError) {
            devWarn(`${logPrefix} Decrypt failed:`, decryptError)
          }
        }

        const plain = r?.plaintext || r?.data || r?.value || ''
        if (tryUseReceipt(plain, 'wallet plaintext', isSpent)) break
      }
    } catch (error) {
      devWarn(`${logPrefix} Strategy 2 failed:`, error)
    }
  }

  if (!matchedUnspent && !matchedSpent) {
    devLog(`${logPrefix} No VoterBondReceipt found for market:`, marketId)
  }

  return {
    unspent: matchedUnspent,
    spent: matchedSpent,
  }
}

export function ResolvePanel({ market, resolution, onResolutionChange }: ResolvePanelProps) {
  const { wallet, balanceStatus, refreshBalance } = useWalletStore()
  const { executeTransaction } = useAleoTransaction()

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [transactionId, setTransactionId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedOutcome, setSelectedOutcome] = useState<number | null>(null)
  // The voter's confirmation that the moment the question names has passed (lib/vote-confirm.ts).
  const [eventOverConfirmed, setEventOverConfirmed] = useState(false)
  const [evidence, setEvidence] = useState('')
  const [currentBlock, setCurrentBlock] = useState<bigint>(0n)
  const [bondIndicator, setBondIndicator] = useState<BondIndicatorState>({ status: 'idle', receipt: null })

  // Demo mode (and the demo venue, ?source=mock) simulates the bonds, so the wallet's real balances are not checked.
  const demoBalances = wallet.isDemoMode || isMockData()
  const tokenSymbol = getTokenSymbol(market.tokenType)
  const tokenTypeStr: 'NEAR' | 'USDCX' | 'USAD' = market.tokenType === 'USDCX' ? 'USDCX'
    : market.tokenType === 'USAD' ? 'USAD' : 'NEAR'
  const marketProgramId = getProgramIdForMarket(tokenTypeStr, market.programId)
  const numOutcomes = market.numOutcomes ?? 2
  const outcomeLabels = market.outcomeLabels ?? (numOutcomes === 2 ? ['Yes', 'No'] : Array.from({ length: numOutcomes }, (_, i) => `Outcome ${i + 1}`))

  // Fetch current block height
  useEffect(() => {
    let mounted = true
    const fetchBlock = async () => {
      try {
        const height = await getCurrentBlockHeight()
        if (mounted) setCurrentBlock(height)
      } catch {
        // ignore
      }
    }
    fetchBlock()
    const interval = setInterval(fetchBlock, 15_000)
    return () => { mounted = false; clearInterval(interval) }
  }, [])

  const [rules, setRules] = useState<ResolutionRules>(DEFAULT_RULES)
  useEffect(() => {
    let cancelled = false
    getNearConfig()
      .then((c) => {
        if (cancelled) return
        setRules({
          voteBond: BigInt(c.vote_bond),
          minVoters: c.min_voters,
          disputeMultiplier: BigInt(c.dispute_bond_multiplier),
          disputedTimeout: c.disputed_timeout,
          bondFloorBps: Number((c as { bond_floor_bps?: number }).bond_floor_bps ?? DEFAULT_RULES.bondFloorBps),
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // The contract's own view of the market: who resolves it, what they are paid, the dispute, the creator's fees.
  const [nearMarket, setNearMarket] = useState<NearMarket | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    getNearMarket(market.id).then((m) => { if (!cancelled) setNearMarket(m) }).catch(() => {})
    currentAccountId().then((a) => { if (!cancelled) setAccount(a ?? null) }).catch(() => { if (!cancelled) setAccount(null) })
    return () => { cancelled = true }
  }, [market.id, market.status, resolution, wallet.address, transactionId])
  const proposer = nearMarket?.proposer ?? null
  const [proposerEvidence, setProposerEvidence] = useState<string | null>(null)
  useEffect(() => {
    if (!proposer) { setProposerEvidence(null); return }
    let cancelled = false
    getVoteEvidence(market.id, proposer).then((e) => { if (!cancelled) setProposerEvidence(e) })
    return () => { cancelled = true }
  }, [market.id, proposer])
  // The connected account's own vote (a cancelled market refunds it).
  const [myVote, setMyVote] = useState<{ outcome: number; bond: string; claimed: boolean } | null>(null)
  useEffect(() => {
    if (!account) { setMyVote(null); return }
    let cancelled = false
    getNearVote(market.id, account).then((v) => { if (!cancelled) setMyVote(v) }).catch(() => {})
    return () => { cancelled = true }
  }, [market.id, account, market.status, transactionId])
  const resolverReward = BigInt(nearMarket?.resolver_reward ?? '0')
  const rewardText = `${Number(resolverReward) / 1_000_000} ${tokenSymbol}`

  // The contract's views already show each market at its effective stage: a vote that has closed is counted, a
  // dispute window that has passed is confirmed, a committee decision is applied, and a market past its
  // resolution deadline without a counted vote is cancelled. The next call that touches the market (often the
  // first redeem) records that on chain, so nobody has to run finalize or confirm. 'finalize' below only covers
  // a stale page.
  // Status flow: ACTIVE(1) → CLOSED(2) → PENDING_RESOLUTION(5) → PENDING_FINALIZATION(6) → RESOLVED(3),
  // or PENDING_FINALIZATION(6) → DISPUTED(7) → RESOLVED(3) by the committee, or → CANCELLED(4).
  const STATUS_PENDING_FINALIZATION = 6
  const STATUS_DISPUTED = 7
  const isPastResolutionDeadline = currentBlock > 0n && market.resolutionDeadline > 0n && currentBlock > market.resolutionDeadline
  const voteCounted = (resolution?.round ?? 0) >= rules.minVoters
  const currentStep: ResolveStep = useMemo(() => {
    if (market.status === MARKET_STATUS.RESOLVED) return 'done'
    if (market.status === MARKET_STATUS.CANCELLED) return 'cancel'
    if (market.status === STATUS_DISPUTED) return 'disputed'
    if (market.status === STATUS_PENDING_FINALIZATION) {
      if (resolution && currentBlock > 0n && resolution.challenge_deadline > 0n && currentBlock > resolution.challenge_deadline) {
        return 'finalize' // the dispute window has passed: the result stands
      }
      return 'challenge'
    }
    const votingClosed = !!resolution && currentBlock > 0n && currentBlock > resolution.challenge_deadline
    if (market.status === MARKET_STATUS.PENDING_RESOLUTION && votingClosed && voteCounted) return 'finalize'
    // Past its resolution deadline with no vote to count, the market is cancelled on its next touch.
    if (isPastResolutionDeadline) return 'cancel'
    if (market.status === MARKET_STATUS.PENDING_RESOLUTION) return 'submit' // a window short of its quorum reopens
    if (market.status === MARKET_STATUS.CLOSED) return 'submit'
    return 'close' // ACTIVE but expired
  }, [market.status, resolution, currentBlock, voteCounted, isPastResolutionDeadline])

  const canFinalize = resolution && currentBlock > resolution.challenge_deadline

  // Resolution round info from on-chain data
  const roundInfo = useMemo(() => {
    if (!resolution) return null
    return {
      round: resolution.round || 1,
      proposer: resolution.proposer || resolution.resolver || 'unknown',
      bondAmount: resolution.bond_amount || rules.voteBond,
      totalBonded: resolution.total_bonded || rules.voteBond,
      proposedOutcome: resolution.proposed_outcome || resolution.winning_outcome,
    }
  }, [resolution, rules.voteBond])

  // A vote's bond: the vote bond, or 1 % (bond_floor_bps) of the market's collateral when that is more.
  const collateral = BigInt(nearMarket?.market_credits ?? market.totalLiquidity ?? 0n)
  const bondFloor = (collateral * BigInt(rules.bondFloorBps) + 9_999n) / 10_000n
  const voteBondNow = rules.voteBond > bondFloor ? rules.voteBond : bondFloor

  // The dispute bond the contract requires: dispute_bond_multiplier × the bonds already posted. Without tally data,
  // the smallest legal dispute (the minimum number of voters, each posting the vote bond).
  const minChallengeBond = roundInfo
    ? BigInt(roundInfo.totalBonded) * rules.disputeMultiplier
    : voteBondNow * BigInt(rules.minVoters) * rules.disputeMultiplier

  // Challenge window countdown
  const challengeInfo = useMemo(() => {
    if (!resolution || currentBlock === 0n) return null
    const blocksLeft = resolution.challenge_deadline - currentBlock
    if (blocksLeft <= 0n) return { text: 'Challenge window ended', canFinalize: true, blocksLeft: 0n }
    const secondsLeft = Number(blocksLeft) * config.secondsPerBlock
    const hours = Math.floor(secondsLeft / 3600)
    const minutes = Math.floor((secondsLeft % 3600) / 60)
    return {
      text: `${hours}h ${minutes}m remaining (${blocksLeft.toString()} blocks)`,
      canFinalize: false,
      blocksLeft,
    }
  }, [resolution, currentBlock])

  const needsPrivateAleoBond = currentStep === 'submit' || currentStep === 'challenge'
  // A bond is paid from the wallet's public USDC (not the private balance): it must hold the bond before a vote or dispute.
  const shieldNeedsPrivateBondSync = needsPrivateAleoBond
    && !demoBalances
    && wallet.connected
    && wallet.balance.usdcxPublic < (currentStep === 'challenge' ? minChallengeBond : voteBondNow)

  const refreshShieldPrivateBalance = async () => {
    try {
      await refreshBalance()
    } catch {
      // Refresh failures are surfaced through the shared wallet store state.
    }
  }

  useEffect(() => {
    let cancelled = false

    if (currentStep !== 'done' || market.status !== MARKET_STATUS.RESOLVED || !resolution) {
      setBondIndicator({ status: 'idle', receipt: null })
      return () => { cancelled = true }
    }

    if (!wallet.connected || !wallet.address) {
      setBondIndicator({
        status: 'wallet_required',
        receipt: null,
        message: 'Connect your wallet to check whether your bond is claimable or slashed.',
      })
      return () => { cancelled = true }
    }

    setBondIndicator({ status: 'checking', receipt: null })

    ;(async () => {
      try {
        const receipt = await inspectVoterBondReceiptsForMarket(
          marketProgramId,
          market.id,
          '[BondStatus]',
        )

        if (cancelled) return

        if (receipt.unspent?.votedOutcome === resolution.winning_outcome) {
          setBondIndicator({ status: 'claimable', receipt: receipt.unspent })
          return
        }

        if (receipt.unspent) {
          setBondIndicator({ status: 'slashed', receipt: receipt.unspent })
          return
        }

        if (receipt.spent) {
          setBondIndicator({
            status: 'claimed',
            receipt: receipt.spent,
            message: 'This bond receipt has already been spent in a successful claim.',
          })
          return
        }

        if (!receipt.unspent && !receipt.spent) {
          setBondIndicator({
            status: 'missing',
            receipt: null,
            message: 'This wallet has no unclaimed vote on this market.',
          })
          return
        }
      } catch (err) {
        if (cancelled) return
        console.error('[BondStatus] Failed to inspect voter bond receipt:', err)
        setBondIndicator({
          status: 'error',
          receipt: null,
          message: 'Bond status could not be checked automatically. Try reconnecting your wallet and refreshing the page.',
        })
      }
    })()

    return () => { cancelled = true }
  }, [
    currentStep,
    market.id,
    market.status,
    resolution,
    marketProgramId,
    wallet.connected,
    wallet.address,
  ])

  // Steps, in contract order: Close → Vote → (vote window closes: counted) → Dispute window → Settled.
  // A dispute goes to the committee, whose decision applies by itself. Cancel is the other way out: a market
  // with no counted vote by its resolution deadline, or a dispute the committee leaves undecided past its limit.
  const steps: { key: ResolveStep; label: string; icon: React.ElementType }[] = [
    { key: 'close', label: 'Close', icon: Lock },
    { key: 'submit', label: 'Vote', icon: Gavel },
    { key: 'challenge', label: 'Dispute', icon: Shield },
    { key: 'finalize', label: 'Settle', icon: CheckCircle2 },
    { key: 'cancel', label: 'Cancel', icon: AlertCircle },
  ]

  const handleCloseMarket = async () => {
    setIsSubmitting(true)
    setError(null)
    try {
      const inputs = buildCloseMarketInputs(market.id)
      const result = await executeTransaction({
        program: marketProgramId,
        function: 'close_market',
        inputs,
        fee: 1.5,
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to close market')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSubmitOutcome = async () => {
    if (!selectedOutcome || !eventOverConfirmed) return
    setIsSubmitting(true)
    setError(null)
    try {
      if (!wallet.address) {
        throw new Error('Wallet address not available. Reconnect your wallet and try again.')
      }

      const [onChainMarket, onChainResolution, onChainBlock] = await Promise.all([
        getMarket(market.id),
        getMarketResolution(market.id),
        getCurrentBlockHeight(),
      ])

      if (!onChainMarket) {
        throw new Error('Market data could not be loaded from chain. Please refresh and try again.')
      }

      if (selectedOutcome < 1 || selectedOutcome > onChainMarket.num_outcomes) {
        throw new Error(`Outcome ${selectedOutcome} is invalid for this market.`)
      }

      const canVoteNow =
        onChainMarket.status === MARKET_STATUS.CLOSED
        || onChainMarket.status === MARKET_STATUS.PENDING_RESOLUTION
        || (onChainMarket.status === MARKET_STATUS.ACTIVE && onChainBlock > onChainMarket.deadline)

      if (!canVoteNow) {
        throw new Error(
          `vote_outcome is not open yet. Market status=${onChainMarket.status}, ` +
          `current block=${onChainBlock.toString()}, deadline=${onChainMarket.deadline.toString()}.`
        )
      }

      if (onChainBlock > onChainMarket.resolution_deadline) {
        throw new Error(
          `Resolution deadline already passed at block ${onChainMarket.resolution_deadline.toString()}. ` +
          `vote_outcome can no longer be submitted.`
        )
      }

      if (
        onChainMarket.status === MARKET_STATUS.PENDING_RESOLUTION
        && onChainResolution
        && onChainResolution.challenge_deadline > 0n
        && onChainBlock > onChainResolution.challenge_deadline
        && (onChainResolution.round || 0) >= rules.minVoters
      ) {
        throw new Error(
          `Voting closed at block ${onChainResolution.challenge_deadline.toString()} and the vote is counted. ` +
          `Refresh the page: if you disagree with the result, you can dispute it.`
        )
      }

      const evidenceText = evidence.trim()
      if (new TextEncoder().encode(evidenceText).length > MAX_EVIDENCE) {
        throw new Error(`The evidence link is longer than the ${MAX_EVIDENCE} bytes the contract stores. Use a shorter link.`)
      }

      // Precheck: contract enforces one vote per (market_id, voter). If we
      // submit a second time the on-chain finalize will reject the tx, so
      // surface a clear message before opening the wallet popup.
      const alreadyVoted = await hasUserVotedOnMarket(market.id, wallet.address, marketProgramId)
      if (alreadyVoted) {
        throw new Error(
          'You have already voted on this market with this wallet. Each address can only submit one vote per market — switch wallets to add another vote, or wait for the voting window to end.'
        )
      }

      const publicFeeRequired = PUBLIC_CALL_GAS_MICRO
      if (!demoBalances && wallet.balance.public < publicFeeRequired) {
        throw new Error(gasText('A vote', wallet.balance.public))
      }

      // A vote is a public call: the bond comes from the wallet's public USDC and the vote is visible to everyone.
      if (!demoBalances && wallet.balance.usdcxPublic < voteBondNow) {
        throw new Error(
          `Voting posts a ${nearAmount(voteBondNow)} bond from your wallet's public USDC. ` +
          `Your wallet holds ${nearAmount(wallet.balance.usdcxPublic)}.`
        )
      }

      const bondNonce = `${Date.now()}field`
      const result = await executeTransaction({
        program: marketProgramId,
        function: 'vote_outcome',
        inputs: [...buildVoteOutcomeInputs(market.id, selectedOutcome, bondNonce), evidenceText],
        fee: 1.5,
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit outcome')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleChallengeOutcome = async () => {
    if (!selectedOutcome) return
    setIsSubmitting(true)
    setError(null)
    try {
      if (!wallet.address) {
        throw new Error('Wallet address not available. Reconnect your wallet and try again.')
      }

      // Re-fetch on-chain market status to avoid stale UI state. dispute_resolution
      // is only valid when market is in STATUS_PENDING_FINALIZATION (6). Calling it
      // during PENDING_RESOLUTION (5, voting phase) always rejects on-chain.
      const [onChainMarket, onChainTally, onChainBlock] = await Promise.all([
        getMarket(market.id),
        getMarketResolution(market.id),
        getCurrentBlockHeight(),
      ])
      if (!onChainMarket) {
        throw new Error('Market data could not be loaded from chain. Refresh and try again.')
      }
      if (onChainMarket.status !== MARKET_STATUS.PENDING_FINALIZATION) {
        if (onChainMarket.status === MARKET_STATUS.PENDING_RESOLUTION) {
          throw new Error(
            'This market is still in the voting phase. Vote instead: a dispute opens once the vote window closes.'
          )
        }
        throw new Error(
          `Market is not in the dispute window (status=${onChainMarket.status}). dispute_resolution is rejected outside PENDING_FINALIZATION.`
        )
      }
      if (onChainTally && onChainTally.challenge_deadline > 0n && onChainBlock > onChainTally.challenge_deadline) {
        throw new Error(
          `The dispute window ended at block ${onChainTally.challenge_deadline.toString()}, so the voted result stands. Refresh the page.`
        )
      }
      if (onChainTally && onChainTally.winning_outcome === selectedOutcome) {
        throw new Error(
          'You must dispute with a DIFFERENT outcome than the current winning outcome. Pick another option.'
        )
      }

      const publicFeeRequired = PUBLIC_CALL_GAS_MICRO
      if (!demoBalances && wallet.balance.public < publicFeeRequired) {
        throw new Error(gasText('A dispute', wallet.balance.public))
      }

      // A dispute is a public call: the venue takes the bond it requires from the wallet's public USDC.
      const bondAmount = minChallengeBond
      if (!demoBalances && wallet.balance.usdcxPublic < bondAmount) {
        throw new Error(
          `Disputing posts a ${nearAmount(bondAmount)} bond from your wallet's public USDC ` +
          `(${rules.disputeMultiplier.toString()}× the bonds already posted). ` +
          `Your wallet holds ${nearAmount(wallet.balance.usdcxPublic)}.`
        )
      }

      const bondNonce = `${Date.now()}field`
      const result = await executeTransaction({
        program: marketProgramId,
        function: 'dispute_resolution',
        inputs: buildDisputeInputs(market.id, selectedOutcome, bondAmount, bondNonce),
        fee: 1.5,
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to challenge outcome')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleEmergencyCancel = async () => {
    setIsSubmitting(true)
    setError(null)
    try {
      const publicFeeRequired = PUBLIC_CALL_GAS_MICRO
      if (!demoBalances && wallet.balance.public < publicFeeRequired) {
        throw new Error(gasText('Cancelling', wallet.balance.public))
      }

      const inputs = buildCancelMarketInputs(market.id)
      const result = await executeTransaction({
        program: marketProgramId,
        function: 'cancel_market',
        inputs,
        fee: 1.5,
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel market')
    } finally {
      setIsSubmitting(false)
    }
  }

  // One public call for either: settle_market applies every step that is due, claim_dispute_bond pays a winning or
  // refunded disputer (the creator's fees have their own tab, CreatorFeesPanel).
  const runPublicCall = async (fn: 'settle_market' | 'claim_dispute_bond', failure: string) => {
    setIsSubmitting(true)
    setError(null)
    try {
      if (!demoBalances && wallet.balance.public < PUBLIC_CALL_GAS_MICRO) {
        throw new Error(gasText('This call', wallet.balance.public))
      }
      const result = await executeTransaction({
        program: marketProgramId,
        function: fn,
        inputs: buildFinalizeVotesInputs(market.id),
        fee: 1.5,
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : failure)
    } finally {
      setIsSubmitting(false)
    }
  }
  const handleSettle = () => runPublicCall('settle_market', 'Failed to settle the market')
  const handleClaimDisputeBond = () => runPublicCall('claim_dispute_bond', 'Failed to claim the dispute bond')

  const handleClaimVoterBond = async () => {
    devLog('[ClaimBond] Starting claim for market:', market.id)
    setIsSubmitting(true)
    setError(null)
    try {
      const programId = marketProgramId
      devLog('[ClaimBond] Program:', programId)

      let matchedReceipt: ParsedVoterBondReceipt | null = bondIndicator.receipt
      if (!matchedReceipt) {
        const receiptScan = await inspectVoterBondReceiptsForMarket(programId, market.id, '[ClaimBond]')
        matchedReceipt = receiptScan.unspent
        if (!matchedReceipt && receiptScan.spent) {
          setBondIndicator({
            status: 'claimed',
            receipt: receiptScan.spent,
            message: 'This bond receipt has already been spent in a successful claim.',
          })
          throw new Error('This bond has already been claimed.')
        }
      }

      const receiptRecord = matchedReceipt?.plaintext ?? null

      if (!receiptRecord) {
        setBondIndicator({
          status: 'missing',
          receipt: null,
          message: 'This wallet has no unclaimed vote on this market.',
        })
        throw new Error('This wallet has no unclaimed vote on this market. If you voted from another wallet or already claimed, switch wallets or refresh.')
      }

      if (
        matchedReceipt?.votedOutcome != null
        && resolution
        && market.status === MARKET_STATUS.RESOLVED
        && matchedReceipt.votedOutcome !== resolution.winning_outcome
      ) {
        setBondIndicator({ status: 'slashed', receipt: matchedReceipt })
        throw new Error(
          `Your recorded vote was ${getOutcomeLabel(matchedReceipt.votedOutcome)}, but the resolved winner is ${getOutcomeLabel(resolution.winning_outcome)}. Losing voter bonds are slashed and cannot be claimed.`
        )
      }

      if (matchedReceipt) {
        setBondIndicator({ status: 'claimable', receipt: matchedReceipt })
      }

      devLog('[ClaimBond] Submitting claim_voter_bond')
      const result = await executeTransaction({
        program: programId,
        function: 'claim_voter_bond',
        inputs: [receiptRecord],
        fee: 1.5,
        recordIndices: [0],
      })
      if (result?.transactionId) {
        setTransactionId(result.transactionId)
        onResolutionChange?.()
      } else {
        throw new Error('No transaction ID returned from wallet')
      }
    } catch (err: unknown) {
      devWarn('[ClaimBond] Error:', err)
      setError(err instanceof Error ? err.message : 'Failed to claim voter bond')
    } finally {
      setIsSubmitting(false)
    }
  }

  const resetState = () => {
    setTransactionId(null)
    setError(null)
    setSelectedOutcome(null)
    onResolutionChange?.()
  }

  const outcomeColors = [
    'bg-yes-500/10 border-yes-500/30 text-yes-400',
    'bg-no-500/10 border-no-500/30 text-no-400',
    'bg-purple-500/10 border-purple-500/30 text-purple-400',
    'bg-yellow-500/10 border-yellow-500/30 text-yellow-400',
  ]
  const getOutcomeLabel = (outcomeNum?: number | null): string => {
    if (!outcomeNum || outcomeNum < 1) return 'Pending'
    return outcomeLabels[outcomeNum - 1] || `Outcome ${outcomeNum}`
  }
  const votedOutcomeLabel = bondIndicator.receipt?.votedOutcome
    ? getOutcomeLabel(bondIndicator.receipt.votedOutcome)
    : null
  const winningOutcomeLabel = resolution?.winning_outcome
    ? getOutcomeLabel(resolution.winning_outcome)
    : null
  const claimButtonDisabled = isSubmitting
    || !wallet.address
    || bondIndicator.status === 'checking'
    || bondIndicator.status === 'slashed'
    || bondIndicator.status === 'claimed'

  const voteBtn = voteButton({ outcome: selectedOutcome, confirmed: eventOverConfirmed, submitting: isSubmitting, labels: outcomeLabels, bond: nearAmount(voteBondNow) })

  return (
    <div className="glass-card overflow-hidden">
      {/* Header */}
      <div className="p-6 border-b border-white/[0.04]">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-brand-500/10 flex items-center justify-center">
            <Gavel className="w-5 h-5 text-brand-400" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-white">Open Resolution Flow</h3>
            <p className="text-sm text-surface-400">Vote with a bond, dispute a wrong result, and collect what the settled market pays. Each stage takes effect on its own when its window ends.</p>
          </div>
        </div>

        {/* Step Progress */}
        <div className="flex items-center gap-1">
          {steps.map((s, idx) => {
            const StepIcon = s.icon
            const chip = stepChip(s.key, currentStep)
            const next = steps[idx + 1]
            return (
              <div key={s.key} className="flex items-center gap-1 flex-1">
                <div className={cn(
                  'flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium flex-1',
                  chip === 'complete' ? 'bg-yes-500/10 text-yes-400' :
                  chip === 'current' ? 'bg-brand-500/10 text-brand-400 ring-1 ring-brand-500/30' :
                  'bg-white/[0.02] text-surface-500'
                )}>
                  <StepIcon className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate">{s.label}</span>
                </div>
                {next && (
                  <ArrowRight className={cn(
                    'w-3 h-3 flex-shrink-0',
                    // Settle does not lead to Cancel: that arrow never lights up.
                    chip === 'complete' && next.key !== 'cancel' ? 'text-yes-500' : 'text-surface-700'
                  )} />
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Content */}
      <div className="p-6">
        {/* Resolution is public: say so before anyone signs. */}
        {!transactionId && currentStep !== 'done' && (
          <div data-testid="venue-public-notice" className="flex items-start gap-2 p-3 mb-4 rounded-lg bg-brand-500/5 border border-brand-500/20">
            <AlertCircle className="w-4 h-4 text-brand-300 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-surface-300">
              Voting and disputing are public and bonded: your wallet signs them, anyone can see which wallet voted or
              disputed and for what, and the bond ({nearAmount(voteBondNow)} to vote) comes from your wallet's public USDC.
              A bond on the losing side is lost. Your trades and positions stay private.
            </p>
          </div>
        )}
        {FEATURES.evidence && <AiVoteCard key={market.id} marketId={market.id} label={getOutcomeLabel} />}
        {/* Transaction success */}
        {transactionId ? (
          <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="text-center">
            <div className="w-16 h-16 rounded-full bg-yes-500/20 mx-auto mb-4 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8 text-yes-400" />
            </div>
            <h4 className="text-lg font-semibold text-white mb-2">Transaction Submitted</h4>
            <p className="text-sm text-surface-400 mb-3">Please wait for on-chain confirmation (1-3 minutes).</p>
            <TransactionLink transactionId={transactionId} className="mb-4" showCopy={true} showNote={true} />
            <button onClick={resetState} className="btn-secondary w-full mt-4">Continue</button>
          </motion.div>
        ) : currentStep === 'done' ? (
          /* Fully resolved — show claim voter bond */
          <div className="space-y-4">
            <div className="text-center py-4">
              <div className="w-14 h-14 rounded-full bg-yes-500/10 flex items-center justify-center mx-auto mb-3">
                <CheckCircle2 className="w-7 h-7 text-yes-400" />
              </div>
              <h4 className="text-lg font-semibold text-white mb-1">Market Resolved</h4>
              {resolution && (
                <p className="text-surface-400 text-sm">
                  Winning outcome: <span className="text-white font-medium">
                    {getOutcomeLabel(resolution.winning_outcome)}
                  </span>
                </p>
              )}
            </div>

            {/* Who resolved it, and what they were paid */}
            {nearMarket && nearMarket.tally && (() => {
              // The resolver is the first voter of the winning outcome or, if nobody voted for it, the disputer
              // who proposed it. The call that settled the market paid them; nobody had to claim.
              const winner = nearMarket.tally.winning_outcome
              const disputerWon = nearMarket.dispute?.proposed_outcome === winner
              const payee = proposer ?? (disputerWon ? nearMarket.dispute?.disputer ?? null : null)
              const votedForWinner = BigInt(nearMarket.tally.outcome_bonds[winner - 1] ?? '0') > 0n
              return (
                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04] space-y-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Gavel className="w-4 h-4 text-brand-400" />
                    <span className="text-sm font-medium text-white">How it was resolved</span>
                  </div>
                  <p className="text-surface-400">
                    {nearMarket.committee_finalized ? 'Disputed, then decided by the committee. ' : 'Decided by the bonded vote, with no dispute. '}
                    {payee ? (
                      <>
                        Resolver: <span className="text-white font-mono">{payee}</span>, {proposer ? 'the first to vote for this outcome' : 'who disputed for it'}.
                        The call that settled the market paid them their bond back plus <span className="text-white">{rewardText}</span> from the protocol fees.
                      </>
                    ) : votedForWinner ? (
                      'It resolved before resolver rewards existed, so each winning voter claims their own bond back here.'
                    ) : (
                      'Nobody voted or disputed for this outcome, so no resolver reward was paid.'
                    )}
                  </p>
                  {proposer && proposerEvidence && (
                    <p className="text-surface-400">Evidence: <Evidence text={proposerEvidence} /></p>
                  )}
                </div>
              )
            })()}

            {/* Claim Voter Bond: only for an account that voted on this market (get_vote) */}
            {myVote && (
            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04] space-y-3">
              <div className="flex items-center gap-2">
                <Coins className="w-4 h-4 text-brand-400" />
                <span className="text-sm font-medium text-white">Claim Voter Bond</span>
              </div>
              <p className="text-xs text-surface-400">
                If you voted on the winning outcome, claim your {nearAmount(rules.voteBond)} bond back.
                Wrong voters' bonds are forfeited (slashed).
              </p>
              {bondIndicator.status === 'checking' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-brand-500/5 border border-brand-500/20">
                  <Loader2 className="w-4 h-4 text-brand-400 flex-shrink-0 mt-0.5 animate-spin" />
                  <div>
                    <p className="text-xs font-medium text-brand-300">Checking bond status...</p>
                    <p className="text-xs text-surface-400 mt-1">We are looking for the vote receipt for this market in your wallet.</p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'claimable' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yes-500/5 border border-yes-500/20">
                  <CheckCircle2 className="w-4 h-4 text-yes-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-yes-300">Bond can be claimed</p>
                    <p className="text-xs text-surface-400 mt-1">
                      Your vote: <span className="text-white">{votedOutcomeLabel}</span>. Final outcome: <span className="text-white">{winningOutcomeLabel}</span>.
                    </p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'slashed' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-no-500/5 border border-no-500/20">
                  <AlertCircle className="w-4 h-4 text-no-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-no-300">Bond was slashed</p>
                    <p className="text-xs text-surface-400 mt-1">
                      Your vote: <span className="text-white">{votedOutcomeLabel}</span>. Final outcome: <span className="text-white">{winningOutcomeLabel}</span>.
                    </p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'claimed' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yes-500/5 border border-yes-500/20">
                  <CheckCircle2 className="w-4 h-4 text-yes-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-yes-300">
                      {account && account === proposer ? 'Paid when the market settled' : 'Bond already claimed'}
                    </p>
                    <p className="text-xs text-surface-400 mt-1">
                      Your vote: <span className="text-white">{votedOutcomeLabel}</span>. Final outcome: <span className="text-white">{winningOutcomeLabel}</span>.
                      {account && account === proposer && ` You voted it first, so your bond came back with the ${rewardText} resolver reward.`}
                    </p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'wallet_required' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
                  <Shield className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-yellow-300">Connect wallet to check bond</p>
                    <p className="text-xs text-surface-400 mt-1">{bondIndicator.message}</p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'missing' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
                  <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-yellow-300">Bond receipt not found</p>
                    <p className="text-xs text-surface-400 mt-1">
                      {bondIndicator.message} If you are sure you voted, try reconnecting your wallet and refreshing the page.
                    </p>
                  </div>
                </div>
              )}
              {bondIndicator.status === 'error' && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
                  <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-yellow-300">Bond status not yet verified</p>
                    <p className="text-xs text-surface-400 mt-1">{bondIndicator.message}</p>
                  </div>
                </div>
              )}
              {roundInfo && (
                <div className="flex justify-between text-xs text-surface-500">
                  <span>Total Voters</span>
                  <span className="text-white">{roundInfo.round}</span>
                </div>
              )}
              {roundInfo && (
                <div className="flex justify-between text-xs text-surface-500">
                  <span>Total Bonded</span>
                  <span className="text-white font-mono">{Number(roundInfo.totalBonded) / 1_000_000} USDC</span>
                </div>
              )}
              <button
                onClick={handleClaimVoterBond}
                disabled={claimButtonDisabled}
                className={cn(
                  'w-full flex items-center justify-center gap-2 btn-primary',
                  claimButtonDisabled && 'opacity-60 cursor-not-allowed',
                )}
              >
                {isSubmitting ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /><span>Claiming...</span></>
                ) : bondIndicator.status === 'checking' ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /><span>Checking Bond...</span></>
                ) : bondIndicator.status === 'slashed' ? (
                  <><AlertCircle className="w-4 h-4" /><span>Bond Slashed</span></>
                ) : bondIndicator.status === 'claimed' ? (
                  <><CheckCircle2 className="w-4 h-4" /><span>Bond Claimed</span></>
                ) : !wallet.address ? (
                  <><Shield className="w-4 h-4" /><span>Connect Wallet</span></>
                ) : (
                  <><Coins className="w-4 h-4" /><span>Claim {nearAmount(myVote ? BigInt(myVote.bond) : voteBondNow)} Bond</span></>
                )}
              </button>
            </div>
            )}

            {/* The disputer's bond: back when their outcome won (often already paid by the settling call). */}
            {nearMarket?.dispute && account === nearMarket.dispute.disputer && (
              <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04] space-y-3">
                <div className="flex items-center gap-2">
                  <Swords className="w-4 h-4 text-no-400" />
                  <span className="text-sm font-medium text-white">Your dispute bond</span>
                </div>
                <p className="text-xs text-surface-400">
                  You disputed for {getOutcomeLabel(nearMarket.dispute.proposed_outcome)} with {nearAmount(BigInt(nearMarket.dispute.dispute_bond))}.{' '}
                  {nearMarket.dispute.bond_claimed
                    ? 'It has been paid back.'
                    : nearMarket.dispute.proposed_outcome === resolution?.winning_outcome
                      ? 'Your outcome won, so the bond comes back to you.'
                      : 'The final outcome was different, so the bond went to the protocol.'}
                </p>
                {!nearMarket.dispute.bond_claimed && nearMarket.dispute.proposed_outcome === resolution?.winning_outcome && (
                  <button onClick={handleClaimDisputeBond} disabled={isSubmitting} className="w-full flex items-center justify-center gap-2 btn-primary">
                    {isSubmitting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Claiming...</span></> : <><Coins className="w-4 h-4" /><span>Claim {nearAmount(BigInt(nearMarket.dispute.dispute_bond))} dispute bond</span></>}
                  </button>
                )}
              </div>
            )}

            {nearMarket && account === nearMarket.creator && !nearMarket.creator_fees_claimed && BigInt(nearMarket.creator_fees) > 0n && (
              <p className="text-xs text-surface-400 text-center">
                You created this market: withdraw your creator fees in the Creator Fees tab.
              </p>
            )}

            <p className="text-xs text-surface-500 text-center">
              Winners can also redeem shares 1:1 for {tokenSymbol} in the Trade tab.
            </p>
          </div>
        ) : (
          <>
            {/* Step 1: Close Market */}
            {currentStep === 'close' && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 p-4 rounded-xl bg-white/[0.02]">
                  <Lock className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">Close Trading</p>
                    <p className="text-xs text-surface-400 mt-1">
                      Stops all trading. Anyone can call this after the deadline.
                    </p>
                  </div>
                </div>

                {currentBlock > 0n && market.deadline > 0n && currentBlock <= market.deadline && (
                  <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <Clock className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-300">
                      Trading deadline not passed. Block {currentBlock.toString()} / {market.deadline.toString()}.
                    </p>
                  </div>
                )}

                <button onClick={handleCloseMarket} disabled={isSubmitting} className="w-full flex items-center justify-center gap-2 btn-primary">
                  {isSubmitting ? <><Loader2 className="w-5 h-5 animate-spin" /><span>Confirm in Wallet...</span></> : <><Lock className="w-5 h-5" /><span>Close Market</span></>}
                </button>
              </div>
            )}

            {/* Step 2: Vote Outcome (Open Voting + Bond) */}
            {currentStep === 'submit' && (
              <div className="space-y-4">
                {shieldNeedsPrivateBondSync && (
                  <div className="flex items-start gap-3 p-4 rounded-xl bg-yellow-500/5 border border-yellow-500/20">
                    <Shield className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                    <div className="flex-1">
                      <p className="text-sm font-medium text-yellow-300">Not enough public USDC for the bond</p>
                      <p className="text-xs text-surface-400 mt-1">
                        A vote posts a {nearAmount(voteBondNow)} bond from your wallet's public USDC, not from your private
                        balance. Add USDC to this wallet, then refresh.
                      </p>
                      <button
                        onClick={refreshShieldPrivateBalance}
                        disabled={balanceStatus === 'refreshing' || isSubmitting}
                        className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-yellow-500/10 border border-yellow-500/30 text-yellow-300 text-xs font-medium hover:bg-yellow-500/15 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {balanceStatus === 'refreshing' ? (
                          <><Loader2 className="w-3.5 h-3.5 animate-spin" /><span>Refreshing balance...</span></>
                        ) : (
                          <><Clock className="w-3.5 h-3.5" /><span>Refresh balance</span></>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* Show voting status if votes already exist */}
                {roundInfo && roundInfo.totalBonded > 0n && (
                  <div className="p-4 rounded-xl bg-white/[0.02] space-y-2">
                    <div className="flex items-center gap-2 mb-2">
                      <Gavel className="w-4 h-4 text-brand-400" />
                      <span className="text-sm font-medium text-white">Voting in Progress</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total Voters</span>
                      <span className="text-white font-medium">{roundInfo.round} / {rules.minVoters} minimum</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total Bonded</span>
                      <span className="text-white font-mono">{Number(roundInfo.totalBonded) / 1_000_000} USDC</span>
                    </div>
                    {challengeInfo && (
                      <div className="flex justify-between text-sm">
                        <span className="text-surface-400">Voting Deadline</span>
                        <span className={cn('font-medium', challengeInfo.canFinalize ? 'text-yes-400' : 'text-yellow-400')}>
                          {challengeInfo.text}
                        </span>
                      </div>
                    )}
                    {roundInfo.round >= rules.minVoters && challengeInfo && !challengeInfo.canFinalize && (
                      <div className="flex items-start gap-2 p-3 mt-2 rounded-lg bg-yes-500/5 border border-yes-500/20">
                        <CheckCircle2 className="w-4 h-4 text-yes-400 flex-shrink-0 mt-0.5" />
                        <p className="text-xs text-yes-300">
                          Quorum reached. When voting closes the vote is counted by itself and the dispute window opens; nobody has to finalize it.
                        </p>
                      </div>
                    )}
                    {proposer && (
                      <div className="text-xs text-surface-400 pt-1">
                        First vote for the leading outcome: <span className="text-white font-mono">{proposer}</span>
                        {proposerEvidence && <>. Evidence: <Evidence text={proposerEvidence} /></>}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-start gap-3 p-4 rounded-xl bg-white/[0.02]">
                  <Gavel className="w-5 h-5 text-brand-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">Vote Outcome</p>
                    <VoteOutcomeText bond={nearAmount(rules.voteBond)} minVoters={rules.minVoters} />
                  </div>
                </div>

                <div className="flex items-start gap-2 p-3 rounded-lg bg-brand-500/5 border border-brand-500/20">
                  <Shield className="w-4 h-4 text-brand-400 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-brand-300">
                    Bond: <span className="font-mono font-medium">{nearAmount(rules.voteBond)}</span>, returned if your outcome wins.
                    The first voter of the winning outcome is its resolver: the call that settles the market pays them the bond back
                    plus <span className="font-mono font-medium">{rewardText}</span> from its protocol fees, with nothing to claim.
                  </p>
                </div>

                <div>
                  <label htmlFor="vote-evidence" className="block text-sm text-surface-400 mb-2">Evidence link (optional)</label>
                  <input
                    id="vote-evidence"
                    type="url"
                    inputMode="url"
                    value={evidence}
                    onChange={(e) => setEvidence(e.target.value)}
                    maxLength={MAX_EVIDENCE}
                    placeholder="https://… the page that shows the result"
                    className="w-full px-3 py-2 rounded-xl bg-white/[0.02] border border-white/[0.06] text-sm text-white placeholder:text-surface-600 focus:outline-none focus:border-brand-500/40"
                  />
                  <p className="text-xs text-surface-500 mt-1">Stored on chain with your vote, so anyone checking the result can follow it.</p>
                </div>

                {/* Outcome selection */}
                <div>
                  <label className="block text-sm text-surface-400 mb-2">Select Winning Outcome</label>
                  <div className="space-y-2">
                    {outcomeLabels.map((label, i) => {
                      const outcomeNum = i + 1
                      const isSelected = selectedOutcome === outcomeNum
                      const colorIdx = Math.min(i, 3)
                      return (
                        <button key={outcomeNum} onClick={() => setSelectedOutcome(outcomeNum)}
                          className={cn(
                            'w-full p-3 rounded-xl border text-left transition-all flex items-center justify-between',
                            isSelected ? 'bg-brand-500/10 border-brand-500/40 ring-1 ring-brand-500/20' : 'bg-white/[0.02] border-white/[0.06] hover:border-surface-600/50'
                          )}>
                          <span className={cn('px-2 py-0.5 text-xs font-medium rounded-full border', outcomeColors[colorIdx])}>{label}</span>
                          {isSelected && <CheckCircle2 className="w-4 h-4 text-brand-400" />}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <label className="flex items-start gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.06] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={eventOverConfirmed}
                    onChange={(e) => setEventOverConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 flex-shrink-0 accent-brand-500"
                    data-testid="vote-event-over"
                  />
                  <span className="text-xs text-surface-300">{VOTE_CONFIRM_LABEL}</span>
                </label>

                <button onClick={handleSubmitOutcome} disabled={voteBtn.disabled}
                  className={cn('w-full flex items-center justify-center gap-2 btn-primary', voteBtn.disabled && !isSubmitting && 'opacity-50 cursor-not-allowed')}>
                  {isSubmitting ? <><Loader2 className="w-5 h-5 animate-spin" /><span>Confirm in Wallet...</span></> : <><Gavel className="w-5 h-5" /><span>{voteBtn.text}</span></>}
                </button>
              </div>
            )}

            {/* Step 3: Dispute Window (status 6 = PENDING_FINALIZATION) */}
            {currentStep === 'challenge' && (
              <div className="space-y-4">
                {shieldNeedsPrivateBondSync && (
                  <div className="flex items-start gap-3 p-4 rounded-xl bg-yellow-500/5 border border-yellow-500/20">
                    <Shield className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                    <div className="flex-1">
                      <p className="text-sm font-medium text-yellow-300">Not enough public USDC for the dispute bond</p>
                      <p className="text-xs text-surface-400 mt-1">
                        A dispute posts a {nearAmount(minChallengeBond)} bond from your wallet's public USDC, not from your
                        private balance. Add USDC to this wallet, then refresh.
                      </p>
                      <button
                        onClick={refreshShieldPrivateBalance}
                        disabled={balanceStatus === 'refreshing' || isSubmitting}
                        className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-yellow-500/10 border border-yellow-500/30 text-yellow-300 text-xs font-medium hover:bg-yellow-500/15 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {balanceStatus === 'refreshing' ? (
                          <><Loader2 className="w-3.5 h-3.5 animate-spin" /><span>Refreshing balance...</span></>
                        ) : (
                          <><Clock className="w-3.5 h-3.5" /><span>Refresh balance</span></>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* Finalized vote result */}
                {roundInfo && (
                  <div className="p-4 rounded-xl bg-white/[0.02] space-y-3">
                    <div className="flex items-center gap-2 mb-2">
                      <Shield className="w-4 h-4 text-purple-400" />
                      <span className="text-sm font-medium text-white">Dispute Window — Vote Result Pending Confirmation</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Winning Outcome</span>
                      <span className="text-yes-400 font-medium">
                        {getOutcomeLabel(roundInfo.proposedOutcome)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total Voters</span>
                      <span className="text-white font-medium">{roundInfo.round}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total Bonded</span>
                      <span className="text-white font-mono">{Number(roundInfo.totalBonded) / 1_000_000} USDC</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Dispute Deadline</span>
                      <span className={cn('font-medium', challengeInfo?.canFinalize ? 'text-yes-400' : 'text-yellow-400')}>
                        {challengeInfo?.text || 'Loading...'}
                      </span>
                    </div>
                    {proposer && (
                      <div className="text-xs text-surface-400 pt-1">
                        Resolver: <span className="text-white font-mono">{proposer}</span>, the first to vote for this outcome
                        {proposerEvidence && <>. Evidence: <Evidence text={proposerEvidence} /></>}
                      </div>
                    )}
                  </div>
                )}

                {/* Agree: nothing to do */}
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yes-500/5 border border-yes-500/20">
                  <CheckCircle2 className="w-4 h-4 text-yes-400 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-yes-300">
                    Agree with the result? Nothing to do. When the window ends the result stands, winners can redeem, and the first redeem
                    settles the market on chain and pays its resolver.
                  </p>
                </div>

                {/* Disagree — dispute */}
                <div className="border-t border-white/[0.04] pt-4">
                  <div className="flex items-start gap-3 p-4 rounded-xl bg-no-500/5 border border-no-500/20 mb-4">
                    <Swords className="w-5 h-5 text-no-400 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm font-medium text-no-300">Disagree? File a Dispute!</p>
                      <p className="text-xs text-surface-400 mt-1">
                        Contest the vote with a <span className="text-white font-medium">{nearAmount(minChallengeBond)} bond</span> ({rules.disputeMultiplier.toString()}× the bonds posted).
                        The market then waits for the committee. If it decides for your outcome, your bond comes back, with the resolver
                        reward if nobody voted for that outcome. If it decides otherwise, the bond goes to the protocol.
                        {rules.disputedTimeout > 0 && ` If the committee does not decide within ${formatWindow(rules.disputedTimeout)}, the market is cancelled and every position and bond is refunded.`}
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm text-surface-400 mb-2">Select Correct Outcome</label>
                    <div className="space-y-2">
                      {outcomeLabels.map((label, i) => {
                        const outcomeNum = i + 1
                        // Cannot select same outcome as winning
                        if (roundInfo && outcomeNum === roundInfo.proposedOutcome) return null
                        const isSelected = selectedOutcome === outcomeNum
                        const colorIdx = Math.min(i, 3)
                        return (
                          <button key={outcomeNum} onClick={() => setSelectedOutcome(outcomeNum)}
                            className={cn(
                              'w-full p-3 rounded-xl border text-left transition-all flex items-center justify-between',
                              isSelected ? 'bg-no-500/10 border-no-500/40 ring-1 ring-no-500/20' : 'bg-white/[0.02] border-white/[0.06] hover:border-surface-600/50'
                            )}>
                            <span className={cn('px-2 py-0.5 text-xs font-medium rounded-full border', outcomeColors[colorIdx])}>{label}</span>
                            {isSelected && <CheckCircle2 className="w-4 h-4 text-no-400" />}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <button onClick={handleChallengeOutcome} disabled={isSubmitting || !selectedOutcome}
                    className={cn('w-full flex items-center justify-center gap-2 mt-4', 'bg-no-500/20 hover:bg-no-500/30 text-no-300 font-medium py-3 rounded-xl transition-colors', !selectedOutcome && 'opacity-50 cursor-not-allowed')}>
                    {isSubmitting ? <><Loader2 className="w-5 h-5 animate-spin" /><span>Confirm in Wallet...</span></> : <><Swords className="w-5 h-5" /><span>{selectedOutcome ? `Dispute: ${outcomeLabels[selectedOutcome - 1]} (${nearAmount(minChallengeBond)})` : 'Select Outcome to Dispute'}</span></>}
                  </button>
                </div>
              </div>
            )}

            {/* Step 3b (v37): DISPUTED — locked, awaiting governance escalation */}
            {currentStep === 'disputed' && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 p-4 rounded-xl bg-purple-500/5 border border-purple-500/20">
                  <Shield className="w-5 h-5 text-purple-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-purple-200">Waiting for the committee</p>
                    <p className="text-xs text-surface-400 mt-1">
                      The voted result was disputed, so payouts wait for the resolver committee. Once it reaches its quorum, its
                      decision applies by itself: winners redeem and the resolver is paid in the same call.
                      {rules.disputedTimeout > 0 && ` If it has not decided ${formatWindow(rules.disputedTimeout)} after the dispute, the market is cancelled and every position and bond is refunded.`}
                    </p>
                  </div>
                </div>

                {roundInfo && (
                  <div className="p-4 rounded-xl bg-white/[0.02] space-y-2">
                    <div className="flex items-center gap-2 mb-2">
                      <Swords className="w-4 h-4 text-no-400" />
                      <span className="text-sm font-medium text-white">Dispute snapshot</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Voted winner</span>
                      <span className="text-white font-medium">
                        {getOutcomeLabel(roundInfo.proposedOutcome)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total voter bond</span>
                      <span className="text-white font-mono">
                        {Number(roundInfo.totalBonded) / 1_000_000} USDC
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Voters</span>
                      <span className="text-white">{roundInfo.round}</span>
                    </div>
                  </div>
                )}

                {FEATURES.governance && (
                <div className="flex items-start gap-3 p-4 rounded-xl bg-brand-500/5 border border-brand-500/20">
                  <Gavel className="w-5 h-5 text-brand-400 mt-0.5 flex-shrink-0" />
                  <div className="flex-1">
                    <p className="text-sm font-medium text-white">Where the committee works</p>
                    <p className="text-xs text-surface-400 mt-1">
                      Anyone can send the dispute to the committee from the Governance page. Committee members vote there,
                      and each vote is public on chain.
                    </p>
                    <a
                      href="/governance"
                      className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-brand-500/15 border border-brand-500/30 text-brand-200 text-xs font-medium hover:bg-brand-500/25 transition-colors"
                    >
                      <Shield className="w-3.5 h-3.5" />
                      Open Governance
                    </a>
                  </div>
                </div>
                )}
              </div>
            )}

            {/* Step 4: Finalize */}
            {currentStep === 'finalize' && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 p-4 rounded-xl bg-white/[0.02]">
                  <CheckCircle2 className="w-5 h-5 text-purple-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">The result stands</p>
                    <p className="text-xs text-surface-400 mt-1">
                      {market.status === STATUS_PENDING_FINALIZATION
                        ? 'The dispute window has ended without a dispute, so the voted outcome is final.'
                        : 'Voting has closed, so the vote is counted and its dispute window has begun.'}{' '}
                      The next call that touches the market records it on chain (the first redeem does), and the resolver is paid
                      their bond plus {rewardText} in that call. You can also settle it now.
                    </p>
                  </div>
                </div>

                {roundInfo && (
                  <div className="p-4 rounded-xl bg-yes-500/5 border border-yes-500/20 space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Final Outcome</span>
                      <span className="text-yes-400 font-medium">
                        {getOutcomeLabel(roundInfo.proposedOutcome)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Resolution Rounds</span>
                      <span className="text-white">{roundInfo.round}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-surface-400">Total Bonded</span>
                      <span className="text-white font-mono">{Number(roundInfo.totalBonded) / 1_000_000} USDC</span>
                    </div>
                  </div>
                )}

                <button onClick={handleSettle} disabled={isSubmitting || !canFinalize}
                  className={cn('w-full flex items-center justify-center gap-2 btn-primary', !canFinalize && 'opacity-50 cursor-not-allowed')}>
                  {isSubmitting ? <><Loader2 className="w-5 h-5 animate-spin" /><span>Confirm in Wallet...</span></> : <><CheckCircle2 className="w-5 h-5" /><span>Settle market</span></>}
                </button>
              </div>
            )}

            {/* Resolution window expired */}
            {currentStep === 'cancel' && market.status !== MARKET_STATUS.CANCELLED && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 p-4 rounded-xl bg-yellow-500/5 border border-yellow-500/20">
                  <AlertCircle className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">No result by the resolution deadline</p>
                    <p className="text-xs text-surface-400 mt-1">
                      Nobody's vote was counted before this market's resolution deadline, so it is cancelled: every position,
                      liquidity share and bond can be refunded. The first refund records the cancellation on chain.
                    </p>
                  </div>
                </div>

                {isPastResolutionDeadline && (
                  <div className="flex items-start gap-2 p-3 rounded-lg bg-brand-500/5 border border-brand-500/20">
                    <Clock className="w-4 h-4 text-brand-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-brand-300">
                      Current block {currentBlock.toString()} is past resolution deadline {market.resolutionDeadline.toString()}.
                    </p>
                  </div>
                )}

                <button onClick={handleEmergencyCancel} disabled={isSubmitting}
                  className="w-full flex items-center justify-center gap-2 btn-primary">
                  {isSubmitting ? <><Loader2 className="w-5 h-5 animate-spin" /><span>Confirm in Wallet...</span></> : <><AlertCircle className="w-5 h-5" /><span>Record the cancellation</span></>}
                </button>
              </div>
            )}

            {/* Cancelled: bonds come back */}
            {currentStep === 'cancel' && market.status === MARKET_STATUS.CANCELLED && (
              <div className="space-y-4">
                <div className="text-center py-2">
                  <h4 className="text-lg font-semibold text-white mb-1">Market cancelled</h4>
                  <p className="text-surface-400 text-sm">
                    Every position, liquidity share and bond can be refunded. Positions and liquidity refund in the Trade tab.
                  </p>
                </div>
                {myVote && (
                  <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04] space-y-3">
                    <p className="text-xs text-surface-400">
                      Your vote bond: <span className="text-white font-mono">{nearAmount(BigInt(myVote.bond))}</span>
                      {myVote.claimed ? ', refunded.' : '.'}
                    </p>
                    {!myVote.claimed && (
                      <button onClick={handleClaimVoterBond} disabled={isSubmitting} className="w-full flex items-center justify-center gap-2 btn-primary">
                        {isSubmitting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Refunding...</span></> : <><Coins className="w-4 h-4" /><span>Refund {nearAmount(BigInt(myVote.bond))} vote bond</span></>}
                      </button>
                    )}
                  </div>
                )}
                {nearMarket?.dispute && account === nearMarket.dispute.disputer && (
                  <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04] space-y-3">
                    <p className="text-xs text-surface-400">
                      Your dispute bond: <span className="text-white font-mono">{nearAmount(BigInt(nearMarket.dispute.dispute_bond))}</span>
                      {nearMarket.dispute.bond_claimed ? ', refunded.' : '.'}
                    </p>
                    {!nearMarket.dispute.bond_claimed && (
                      <button onClick={handleClaimDisputeBond} disabled={isSubmitting} className="w-full flex items-center justify-center gap-2 btn-primary">
                        {isSubmitting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Refunding...</span></> : <><Coins className="w-4 h-4" /><span>Refund {nearAmount(BigInt(nearMarket.dispute.dispute_bond))} dispute bond</span></>}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Error */}
            {error && (
              <div className="flex items-start gap-3 p-4 rounded-xl bg-no-500/10 border border-no-500/20 mt-4">
                <AlertCircle className="w-5 h-5 text-no-400 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="text-sm font-medium text-no-400">Action Failed</p>
                  <p className="text-sm text-surface-400 mt-1">{error}</p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
