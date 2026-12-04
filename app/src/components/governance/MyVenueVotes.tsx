import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import type { VenueBondState } from '@veiled/sdk/api/types'
import { useWalletStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { formatUsdc } from '@/lib/solana/format'
import { readVenueVoter, type VenueVoterResponse } from '@/lib/solana/venue'
import { PHASE_LABEL } from '@/lib/solana/venue-resolution'
import { useMarketPath } from '@/lib/solana/market-tx'

const BOND: Record<VenueBondState, { label: string; tone: string }> = {
  locked: { label: 'Locked until final', tone: 'text-surface-300' },
  claimable: { label: 'Claimable', tone: 'text-yes-300' },
  claimed: { label: 'Claimed', tone: 'text-surface-400' },
  slashed: { label: 'Lost (losing side)', tone: 'text-no-300' },
  unknown: { label: 'Unknown', tone: 'text-surface-400' },
}

/**
 * The connected wallet's votes, disputes and committee votes, each bond with what it can do now
 * (GET /v1/venue/votes?voter=). Votes are public and signed by the wallet, so this read names it; trades never do.
 */
export function MyVenueVotes() {
  const { wallet } = useWalletStore()
  const marketHref = useMarketPath()
  const [data, setData] = useState<VenueVoterResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!wallet.address) {
      setData(null)
      return
    }
    let alive = true
    readVenueVoter(wallet.address)
      .then((d) => {
        if (alive) {
          setData(d)
          setError(null)
        }
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [wallet.address])

  if (!wallet.address) {
    return <p className="mt-5 text-sm text-surface-500">Connect your wallet to see your votes and bonds.</p>
  }
  if (error) return <p className="mt-5 text-sm text-no-300">Your votes could not be read just now ({error}).</p>
  if (!data) return <div className="mt-5 h-16 animate-pulse rounded-xl bg-white/[0.03]" aria-busy="true" aria-label="Loading your votes" />

  // The app creates and lists Yes/No markets only: outcome 1 is Yes and 2 is No.
  const name = (k: number) => (k === 1 ? 'Yes' : k === 2 ? 'No' : `outcome ${k}`)
  const rows = [
    ...data.votes.map((v) => ({ key: v.signature, market: v.market_id ?? v.market, phase: v.phase, what: `Voted ${name(v.outcome)}${v.first ? ' (first)' : ''}`, bond: v.bond, claim: v.claim })),
    ...data.disputes.map((d) => ({ key: d.signature, market: d.market_id ?? d.market, phase: d.phase, what: `Disputed: proposed ${name(d.proposed_outcome)}`, bond: d.bond, claim: d.claim })),
    ...data.committee_votes.map((c) => ({ key: c.signature, market: c.market_id ?? c.market, phase: c.phase, what: `Committee vote: ${name(c.outcome)}`, bond: null as string | null, claim: null })),
  ]
  if (rows.length === 0) {
    return <p className="mt-5 text-sm text-surface-500">This wallet has not voted, disputed or sat on the committee for any market yet.</p>
  }

  return (
    <ul className="mt-5 divide-y divide-white/[0.05] rounded-2xl border border-white/[0.06] bg-white/[0.02]" data-testid="my-venue-votes">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white">{r.what}</p>
            <p className="mt-0.5 font-mono text-xs text-surface-500">
              #{r.market}
              {r.phase && <span className="font-sans"> · {PHASE_LABEL[r.phase]}</span>}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {r.bond !== null && (
              <span className="text-sm tabular-nums text-white">
                {formatUsdc(BigInt(r.bond))}
                {r.claim && <span className={cn('ml-2 text-xs', BOND[r.claim.state].tone)}>{BOND[r.claim.state].label}</span>}
                {r.claim?.paid && <span className="ml-2 text-xs text-surface-400">paid {formatUsdc(BigInt(r.claim.paid))}</span>}
              </span>
            )}
            <Link
              to={marketHref(r.market)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-2 text-xs font-medium text-surface-200 transition-colors hover:border-white/20 hover:text-white"
            >
              Open market
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </li>
      ))}
    </ul>
  )
}
