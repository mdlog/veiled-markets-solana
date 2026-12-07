// MarketDetail's "Settlement report" tab for a venue market: how the market is (or will be) decided, step by step,
// with the transaction, the AI resolver's receipt and the evidence behind each step (lib/solana/settlement-report.ts).
// Everything comes from the API the rest of the page reads; nothing here signs or sends.
import { useEffect, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import type { VenueMarketDetailResponse, VenueVotesResponse } from '@veiled/sdk/api/types'
import { cn } from '@/lib/utils'
import { TEAM_VOTERS } from '@/lib/solana/config'
import { explorerAddress, explorerTx } from '@/lib/solana/explorer'
import {
  VERDICT_LABEL, aiReceiptHashOf, aiReceiptUrl, aiVoterKey, evidenceReceiptUrl, readAiReceipt, readEvidence, voteBasis,
  type AiReceipt, type EvidenceView,
} from '@/lib/solana/evidence'
import { readVenueMarket, readVenueVotes } from '@/lib/solana/venue'
import { buildSettlementReport, type ReportStep, type StepState } from '@/lib/solana/settlement-report'
import { VoteBasis } from '@/components/VoteBasis'

interface Loaded {
  market: VenueMarketDetailResponse
  votes: VenueVotesResponse | null
  evidence: EvidenceView | null
  aiReceipt: AiReceipt | null
}

const when = (t: number | null) => (t ? `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : null)
const short = (s: string) => (s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s)
const usdc = (micro: string | bigint) => `${(Number(micro) / 1e6).toFixed(2)} USDC`
const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`
const isUrl = (s: string) => /^https?:\/\/\S+$/.test(s.trim())

const DOT: Record<StepState, string> = {
  done: 'bg-yes-400 border-yes-400',
  now: 'bg-brand-400 border-brand-400 ring-4 ring-brand-400/20',
  next: 'bg-transparent border-surface-500',
  skipped: 'bg-transparent border-surface-700 border-dashed',
}
const STATE_TEXT: Record<StepState, string> = { done: 'Done', now: 'In progress', next: 'Next', skipped: 'Not needed' }

function TxLink({ sig, label = 'Transaction' }: { sig: string; label?: string }) {
  return (
    <a href={explorerTx(sig)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300">
      {label} <ExternalLink aria-hidden className="h-3 w-3" />
    </a>
  )
}

export function SettlementReport({ marketId, labels }: { marketId: string; labels: string[] }) {
  const [data, setData] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const [market, votes, evidence] = await Promise.all([
          readVenueMarket(marketId),
          readVenueVotes(marketId).catch(() => null),
          readEvidence(marketId).catch(() => null),
        ])
        if (!market) throw new Error('no market')
        const ai = aiVoterKey()
        const hash = ai && votes ? aiReceiptHashOf(votes.votes.find((v) => v.voter === ai)?.evidence) : null
        const aiReceipt = hash ? await readAiReceipt(hash).catch(() => null) : null
        if (live) { setData({ market, votes, evidence, aiReceipt }); setFailed(false) }
      } catch {
        if (live) setFailed(true)
      }
    }
    void load()
    const t = setInterval(load, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [marketId])

  if (!data) {
    return failed
      ? <p className="text-sm text-surface-400">The settlement report could not be loaded. It is read from the Veiled API; try again in a minute.</p>
      : <p className="inline-flex items-center gap-2 text-sm text-surface-400"><Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Reading the market&apos;s settlement…</p>
  }

  const steps = buildSettlementReport({
    market: data.market, labels, votes: data.votes, evidence: data.evidence, aiVoter: aiVoterKey(), aiReceipt: data.aiReceipt,
    teamVoters: TEAM_VOTERS, now: Math.floor(Date.now() / 1000),
  })
  const label = (o: number) => labels[o - 1] ?? `Outcome ${o}`

  return (
    <section aria-label="Settlement report" data-testid="settlement-report">
      <p className="mb-5 max-w-2xl text-sm text-surface-400">
        How this market is decided, in the order it happens. Each step links the transaction that did it; the AI
        resolver&apos;s vote links its receipt, which names the model, the prompt hash and the sources it read.
      </p>
      <ol className="relative space-y-6 border-l border-white/[0.08] pl-6">
        {steps.map((s) => (
          <li key={s.id} className="relative" data-testid={`report-${s.id}`} data-state={s.state}>
            <span aria-hidden className={cn('absolute -left-[31px] top-1 h-3 w-3 rounded-full border-2', DOT[s.state])} />
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className={cn('text-sm font-medium', s.state === 'skipped' ? 'text-surface-500' : 'text-white')}>{s.title}</h3>
              <p className="text-xs text-surface-500 tabular-nums">
                <span className="sr-only">{STATE_TEXT[s.state]}. </span>
                {when(s.at) ?? STATE_TEXT[s.state]}
              </p>
            </div>
            <p className={cn('mt-1 text-sm', s.state === 'skipped' ? 'text-surface-500' : 'text-surface-300')}>{s.summary}</p>
            {s.tx && <div className="mt-1"><TxLink sig={s.tx} /></div>}
            <StepDetail step={s} data={data} label={label} />
          </li>
        ))}
      </ol>
    </section>
  )
}

function StepDetail({ step, data, label }: { step: ReportStep; data: Loaded; label: (o: number) => string }) {
  if (step.id === 'evidence' && data.evidence?.pot && data.evidence.items.length > 0) {
    return (
      <ul className="mt-3 space-y-2" aria-label="Evidence items">
        {data.evidence.items.map((it) => (
          <li key={it.itemId} className="rounded-lg border border-white/[0.05] bg-white/[0.02] p-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-surface-200">Item {it.index + 1}</span>
              <span className="text-surface-400">{VERDICT_LABEL[it.verdict]}</span>
              {it.pRefresh && it.pAfter && (
                <span className="text-surface-300 tabular-nums">
                  {(it.pRefresh.length === 2 ? [0] : it.pRefresh.map((_, i) => i))
                    .map((i) => `${label(i + 1)} ${pct(it.pRefresh![i]!)} to ${pct(it.pAfter![i]!)}`).join(', ')}
                </span>
              )}
              {it.receiptHash && (
                <a href={evidenceReceiptUrl(it.receiptHash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300">
                  Judge receipt <ExternalLink aria-hidden className="h-3 w-3" />
                </a>
              )}
            </div>
            {it.content?.note && <p className="mt-1.5 text-surface-400">{it.content.note.slice(0, 280)}{it.content.note.length > 280 ? '…' : ''}</p>}
          </li>
        ))}
      </ul>
    )
  }

  if (step.id === 'ai-vote' && step.state === 'done') {
    const r = data.aiReceipt?.receipt
    const hash = data.aiReceipt?.hash ?? null
    if (!r) return null
    return (
      <div className="mt-3 rounded-lg border border-brand-400/15 bg-brand-400/[0.04] p-3 text-xs" data-testid="report-ai-receipt">
        <p className="text-surface-200">{r.answer.reasoning}</p>
        <VoteBasis basis={voteBasis(data.aiReceipt)} className="mt-2" />
        {r.sources.length > 0 && (
          <ul className="mt-2 space-y-1" aria-label="Sources the AI read">
            {r.sources.map((src) => (
              <li key={src.url} className="text-surface-400">
                <a href={src.url} target="_blank" rel="noopener noreferrer" className="break-all text-brand-400 hover:text-brand-300">{src.url}</a>
                {src.sha256 ? <span className="tabular-nums">, read {src.fetchedAt.slice(0, 16).replace('T', ' ')} UTC, sha256 {src.sha256.slice(0, 12)}…</span> : <span>, could not be read{src.error ? ` (${src.error})` : ''}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-surface-500">
          {r.model}, prompt sha256 {r.promptSha256[0]?.slice(0, 12)}….{' '}
          {hash && <a href={aiReceiptUrl(hash)} target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:text-brand-300">Full receipt</a>}
        </p>
      </div>
    )
  }

  if (step.id === 'votes' && data.votes && data.votes.votes.length > 0) {
    const ai = aiVoterKey()
    const team = new Set(TEAM_VOTERS)
    return (
      <ul className="mt-3 space-y-1.5 text-xs" aria-label="Bonded votes">
        {data.votes.votes.map((v) => {
          // A team vote's evidence is its reading's receipt (the AI's own receipt is shown in the AI step above).
          const receipt = v.voter === ai ? null : aiReceiptHashOf(v.evidence)
          return (
            <li key={v.signature} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-surface-400">
              <a href={explorerAddress(v.voter)} target="_blank" rel="noopener noreferrer" className="font-mono text-surface-300 hover:text-white">{short(v.voter)}</a>
              {v.voter === ai && <span className="text-brand-300">AI resolver</span>}
              {team.has(v.voter) && <span className="text-brand-300">Team voter</span>}
              <span>voted <span className="text-surface-200">{label(v.outcome)}</span> with {usdc(v.bond)}{v.first ? ', first on it' : ''}</span>
              {v.evidence && !aiReceiptHashOf(v.evidence) && (
                isUrl(v.evidence)
                  ? <a href={v.evidence} target="_blank" rel="noopener noreferrer" className="break-all text-brand-400 hover:text-brand-300">evidence</a>
                  : <span className="text-surface-500">“{v.evidence.slice(0, 160)}”</span>
              )}
              {receipt && <a href={aiReceiptUrl(receipt)} target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:text-brand-300">receipt</a>}
              <TxLink sig={v.signature} label="tx" />
            </li>
          )
        })}
      </ul>
    )
  }

  if (step.id === 'committee' && data.votes?.committee.votes.length) {
    return (
      <ul className="mt-3 space-y-1 text-xs text-surface-400" aria-label="Committee votes">
        {data.votes.committee.votes.map((v) => (
          <li key={v.signature}>
            <span className="font-mono text-surface-300">{short(v.member)}</span> voted <span className="text-surface-200">{label(v.outcome)}</span> <TxLink sig={v.signature} label="tx" />
          </li>
        ))}
      </ul>
    )
  }

  if (step.id === 'claims' && data.votes?.bond_claims.length) {
    return (
      <ul className="mt-3 space-y-1 text-xs text-surface-400" aria-label="Bond claims">
        {data.votes.bond_claims.map((c) => (
          <li key={c.signature}>
            <span className="font-mono text-surface-300">{short(c.claimant)}</span> claimed a {c.kind === 2 ? 'dispute' : 'vote'} bond of {usdc(c.bond)}, paid {usdc(c.paid)} <TxLink sig={c.signature} label="tx" />
          </li>
        ))}
      </ul>
    )
  }
  return null
}
