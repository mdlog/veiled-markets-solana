import { useEffect, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { explorerTx } from '@/lib/solana/explorer'
import { formatUsdc } from '@/lib/solana/format'
import { readVenueTrades, type VenueActivity } from '@/lib/solana/venue'

const timeAgo = (ts: number | null) => {
  if (ts === null) return ''
  const diff = Date.now() - ts * 1000
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return `${Math.floor(diff / 86_400_000)}d ago`
}

const VERB: Record<VenueActivity['kind'], string> = { buy: 'bought', sell: 'sold', lp_add: 'added liquidity', lp_withdraw: 'withdrew liquidity' }

/**
 * A venue market's public trades and LP changes, newest first (GET /v1/venue/markets/:id/trades). Every one is relayed
 * from the private pool, so a row names no wallet: only the outcome, the amounts and the signature.
 */
export function VenueTrades({ marketId, labels }: { marketId: string; labels: string[] }) {
  const [rows, setRows] = useState<VenueActivity[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let alive = true
    setRows(null)
    readVenueTrades(marketId, { limit: 20 })
      .then((r) => {
        if (!alive) return
        setRows(r.trades)
        setNext(r.next)
        setError(null)
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [marketId])

  const more = async () => {
    if (!next) return
    setLoading(true)
    try {
      const r = await readVenueTrades(marketId, { limit: 20, before: next })
      setRows((prev) => [...(prev ?? []), ...r.trades])
      setNext(r.next)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  if (error) return <p className="text-xs text-no-300">Trades could not be read just now ({error}).</p>
  if (!rows) return <div className="h-12 animate-pulse rounded-xl bg-white/[0.03]" aria-busy="true" aria-label="Loading trades" />
  if (rows.length === 0) return null

  return (
    <div className="space-y-2" data-testid="venue-trades">
      <p className="text-2xs font-heading font-semibold text-surface-400 uppercase tracking-wider">Recent trades</p>
      {rows.map((t) => {
        const label = t.outcome ? (labels[t.outcome - 1] ?? `Outcome ${t.outcome}`) : null
        return (
          <div key={t.signature} className="flex items-center gap-4 px-4 py-3 rounded-xl bg-white/[0.01]">
            <div className="flex-1 min-w-0">
              <p className="text-sm text-white">
                <span className="text-surface-400">Private trader</span> {VERB[t.kind]}
                {label && t.shares && (
                  <span className="font-semibold"> {formatUsdc(BigInt(t.shares), { unit: false })} {label}</span>
                )}
              </p>
              <p className="text-xs text-surface-500">{timeAgo(t.block_time)}</p>
            </div>
            <span className="text-sm font-heading font-medium text-white tabular-nums">{formatUsdc(BigInt(t.usdc))}</span>
            <a
              href={explorerTx(t.signature)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-surface-500 hover:text-white"
              aria-label="Open the transaction in Solana Explorer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        )
      })}
      {next && (
        <button onClick={more} disabled={loading} className="inline-flex items-center gap-1.5 text-xs text-brand-400 hover:text-brand-300">
          {loading && <Loader2 className="h-3 w-3 animate-spin" />}
          Older trades
        </button>
      )}
    </div>
  )
}
