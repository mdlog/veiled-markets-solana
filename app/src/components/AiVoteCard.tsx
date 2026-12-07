// The AI resolver's vote on a venue market (EVIDENCE-DESIGN §5, "Resolution panel: the AI resolver's vote with its
// receipt"). The AI votes like anyone else: a public, bonded vote_outcome from its own key (VITE_AI_VOTER), which can
// be disputed and lose its bond. Its evidence string names the receipt (…/v1/ai/receipts/<sha256>): the sources it read
// and why it chose the outcome.
import { useEffect, useState } from 'react'
import { Bot, ExternalLink } from 'lucide-react'
import { explorerTx } from '@/lib/solana/explorer'
import { formatUsdc } from '@/lib/solana/format'
import { aiReceiptSummary, aiReceiptUrl, readAiReceipt, useAiVote, voteBasis, type AiReceiptSummary, type VoteBasis as Basis } from '@/lib/solana/evidence'
import { VoteBasis } from './VoteBasis'

export function AiVoteCard({ marketId, label }: { marketId: string; label: (outcome: number) => string }) {
  const vote = useAiVote(marketId)
  const [receipt, setReceipt] = useState<AiReceiptSummary | null>(null)
  const [basis, setBasis] = useState<Basis | null>(null)
  const hash = vote?.receiptHash ?? null
  useEffect(() => {
    if (!hash) return
    let live = true
    void readAiReceipt(hash)
      .then((r) => {
        if (!live) return
        setReceipt(aiReceiptSummary(r))
        setBasis(voteBasis(r))
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [hash])
  if (!vote) return null

  return (
    <div className="mb-4 rounded-xl border border-brand-400/20 bg-brand-400/[0.04] p-4" data-testid="ai-vote">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Bot aria-hidden className="h-4 w-4 text-brand-400" />
        <p className="text-sm text-white">
          The AI resolver voted <span className="font-semibold" data-testid="ai-vote-outcome">{label(vote.outcome)}</span>
        </p>
        {receipt?.confidence != null && (
          <span className="rounded-full border border-white/[0.08] px-2 py-0.5 text-2xs text-surface-300">
            {Math.round(receipt.confidence * 100)}% sure
          </span>
        )}
      </div>
      {receipt?.reasoning && <p className="mt-2 text-xs leading-relaxed text-surface-300">{receipt.reasoning}</p>}
      <VoteBasis basis={basis} className="mt-3 border-t border-white/[0.06] pt-3" />
      <p className="mt-2 text-xs text-surface-400">
        Its vote counts like anyone else’s. It put up the same {formatUsdc(vote.bond)} bond, which it loses if a dispute
        proves it wrong.
      </p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {hash ? (
          <a href={aiReceiptUrl(hash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300" data-testid="ai-vote-receipt">
            What it read and why <ExternalLink aria-hidden className="h-3 w-3" />
          </a>
        ) : (
          <span className="text-surface-500">This vote names no receipt.</span>
        )}
        {vote.signature && (
          <a href={explorerTx(vote.signature)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-surface-400 hover:text-white">
            Vote transaction <ExternalLink aria-hidden className="h-3 w-3" />
          </a>
        )}
      </div>
    </div>
  )
}
