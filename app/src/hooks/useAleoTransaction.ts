// ============================================================================
// useAleoTransaction — the pages' single entry point for on-chain writes.
// ============================================================================
// The call shapes stay the ones the pages built for Aleo ({ program, function,
// inputs }); lib/solana/executor.ts runs them on Solana: private trades are
// proven in the browser and relayed, and the venue's public steps (not served
// yet) throw VenueUnavailableError.
// executeTransaction resolves only after the transaction has executed, so the
// "polling" below reports the final state at once.
//
// NEAR-origin: the NEAR app's hook; the NEAR RPC lookup is replaced by Solana's.
// ============================================================================

import { useCallback } from 'react'
import { executeAleoCall, knownTxOutcome } from '@/lib/solana/executor'
import { diagnoseTransaction } from '@/lib/solana/market-extras'
import { devWarn } from '../lib/logger'

interface TransactionOptions {
  program: string
  function: string
  inputs: string[]
  /** The Aleo fee field: on Solana the relayer pays the network in SOL and charges it in USDC. */
  fee: number
  privateFee?: boolean
  recordIndices?: number[]
}

interface TransactionResult {
  transactionId?: string
}

export type TxStatus = 'pending' | 'confirmed' | 'failed' | 'unknown'

/** Final state of a transaction this browser did not send itself (e.g. after a reload). */
async function lookupOutcome(txId: string): Promise<'confirmed' | 'failed' | null> {
  const d = await diagnoseTransaction(txId)
  return d.found ? (d.status === 'rejected' ? 'failed' : d.status === 'accepted' ? 'confirmed' : null) : null
}

export function useAleoTransaction() {
  const executeTransaction = useCallback(async (options: TransactionOptions): Promise<TransactionResult> => {
    try {
      const r = await executeAleoCall(options)
      return { transactionId: r.transactionId }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      devWarn('[NEAR tx] failed:', options.function, msg)
      throw err instanceof Error ? err : new Error(msg)
    }
  }, [])

  const pollTransactionStatus = useCallback(
    async (
      txId: string,
      onStatusChange: (status: TxStatus, onChainTxId?: string) => void,
      _maxAttempts = 30,
      _intervalMs = 10_000,
      onChainVerify?: () => Promise<boolean>,
    ): Promise<void> => {
      const known = knownTxOutcome(txId)
      if (known) {
        onStatusChange(known === 'accepted' ? 'confirmed' : 'failed', txId)
        return
      }
      const looked = await lookupOutcome(txId)
      if (looked) {
        onStatusChange(looked, txId)
        return
      }
      if (onChainVerify) {
        try {
          if (await onChainVerify()) {
            onStatusChange('confirmed', txId)
            return
          }
        } catch {
          /* fall through */
        }
      }
      onStatusChange('unknown', txId)
    },
    [],
  )

  return { executeTransaction, pollTransactionStatus }
}
