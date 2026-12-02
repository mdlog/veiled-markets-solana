import { useEffect, useState } from 'react'
import { onPrivateStep } from '@/lib/solana/executor'
import type { PrivateStep } from '@/lib/solana/private'

const LABEL: Record<PrivateStep, string> = {
  unlocking: 'Sign the message in your wallet to unlock your private balance…',
  syncing: 'Syncing your private notes…',
  merging: 'Merging your notes…',
  proving: 'Generating the zero-knowledge proof…',
  relaying: 'The relayer is submitting your trade…',
  done: 'Confirmed on Solana.',
}

/**
 * The step of the private action in flight. A trade spends only the private balance: when that is short, the trade
 * stops with "Not enough private balance" and asks for a deposit (no auto top-up, NEAR-PORT D-6), so nothing waits for a
 * wallet approval before the first step.
 */
export function PrivateStepText({ fallback = 'Preparing your private trade…' }: { fallback?: string }) {
  const [step, setStep] = useState<PrivateStep | null>(null)
  useEffect(() => {
    const off = onPrivateStep(setStep)
    return () => {
      off()
    }
  }, [])
  return <>{step ? LABEL[step] : fallback}</>
}
