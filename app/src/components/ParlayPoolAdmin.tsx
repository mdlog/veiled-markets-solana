import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw, AlertCircle, Coins, ExternalLink } from 'lucide-react'
import { formatParlayAmount } from '@/lib/parlay-helpers'
import { explorerAddress } from '@/lib/solana/explorer'
import { invalidateParlays, parlayErrorText, readParlayPool } from '@/lib/solana/parlay'
import type { ParlayPoolResponse } from '@veiled/sdk/api/types'

/**
 * The house pool that pays winning parlays, read-only (GET /v1/venue/parlay/pool). On Solana the pool is the venue's
 * ParlayGlobals account: its funding and withdrawals are admin instructions of `veiled_venue`, which the app does not
 * send, so this panel only shows how much room the pool leaves for new tickets.
 * NEAR-origin: ParlayPoolAdmin.tsx, whose "Add to pool" button called the NEAR contract's fund_parlay_pool.
 */
export function ParlayPoolAdmin() {
  const [pool, setPool] = useState<ParlayPoolResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      invalidateParlays()
      setPool(await readParlayPool())
      setError(null)
    } catch (err) {
      setError(parlayErrorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const rows = pool
    ? [
        { label: 'Pool', value: BigInt(pool.pool), tone: 'text-white' },
        { label: 'Open tickets could pay', value: BigInt(pool.exposure), tone: 'text-white' },
        { label: 'Kept back (110% of that)', value: BigInt(pool.reserved), tone: 'text-white' },
        { label: 'Room for new payouts', value: BigInt(pool.headroom), tone: 'text-emerald-300' },
      ]
    : []

  return (
    <div className="rounded-[24px] border border-white/[0.08] bg-[#10141f] p-6" data-testid="parlay-pool">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Coins className="h-5 w-5 text-brand-400" />
          <h3 className="text-lg font-semibold text-white">Parlay Pool</h3>
          {pool && (pool.paused || !pool.enabled) && (
            <span className="rounded-full border border-amber-500/20 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">Paused</span>
          )}
        </div>
        <button
          onClick={refresh}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-surface-400 transition-colors hover:text-white"
        >
          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          Refresh
        </button>
      </div>

      {pool && (
        <div className="mb-5 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-white/[0.06] bg-black/20 p-4">
            <p className="text-xs uppercase tracking-[0.18em] text-surface-500">USDC</p>
            <div className="mt-3 space-y-1.5 text-sm">
              {rows.map((r) => (
                <div key={r.label} className="flex justify-between gap-3">
                  <span className="text-surface-400">{r.label}</span>
                  <span className={r.tone}>{formatParlayAmount(r.value)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-white/[0.06] bg-black/20 p-4">
            <p className="text-xs uppercase tracking-[0.18em] text-surface-500">Rules</p>
            <div className="mt-3 space-y-1.5 text-sm">
              <div className="flex justify-between gap-3"><span className="text-surface-400">Legs</span><span className="text-white">{pool.min_legs}–{pool.max_legs}</span></div>
              <div className="flex justify-between gap-3"><span className="text-surface-400">Minimum stake</span><span className="text-white">{formatParlayAmount(BigInt(pool.min_stake))}</span></div>
              <div className="flex justify-between gap-3"><span className="text-surface-400">Largest payout</span><span className="text-white">{formatParlayAmount(BigInt(pool.max_payout))}</span></div>
              <div className="flex justify-between gap-3"><span className="text-surface-400">Fee on a won ticket</span><span className="text-white">{(pool.fee_bps / 100).toFixed(2)}%</span></div>
              <div className="flex justify-between gap-3"><span className="text-surface-400">Tickets (open)</span><span className="text-white">{pool.tickets} ({pool.active_tickets})</span></div>
            </div>
          </div>
        </div>
      )}

      <p className="mb-4 text-xs leading-relaxed text-surface-500">
        Every parlay&apos;s potential payout must stay covered 110% by this pool, so a large ticket can be refused until the
        pool grows. The pool is funded by the venue operator; this app only reads it.
        {pool && (
          <>
            {' '}
            <a
              href={explorerAddress(pool.address)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-brand-300 hover:text-brand-200"
            >
              Pool account <ExternalLink className="h-3 w-3" />
            </a>
          </>
        )}
      </p>

      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
