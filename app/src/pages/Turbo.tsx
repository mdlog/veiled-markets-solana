// ============================================================================
// /turbo — Veiled Turbo Markets index page
// ============================================================================
// Bare-bones smoke-test surface for the Turbo MVP. Lists active turbo
// markets pulled from the Supabase audit log (cron-create writes a row per
// market) and renders one TurboMarketPanel per active market.
// On Solana: the keeper's active rounds from /v1/venue/rounds, one panel each.
//
// For early testing you can also add ?market_id=<id>&symbol=BTC&baseline=70000&deadline=<unix-ms>
// to the URL to render a single panel without any backend dependency. Useful
// for end-to-end click-through testing right after deploying the contract.
// ============================================================================

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { TurboMarketPanel, type TurboSymbol } from '@/components/TurboMarketPanel'
import { DashboardHeader } from '@/components/DashboardHeader'
import { listTurboRounds, pythNumber } from '@/lib/solana/turbo'
import { useTurboPriceSource } from '@/hooks/useTurboPriceSource'
import { PAGE_CONTAINER } from '@/lib/layout'
import { cn } from '@/lib/utils'

interface TurboMarketRow {
  market_id: string
  symbol: TurboSymbol
  baseline_price: number
  deadline_ms: number
}

async function fetchActiveTurboMarkets(): Promise<TurboMarketRow[]> {
  // NEAR-origin: the oracle's audit trail (create / resolve rows). On Solana the keeper's live rounds come from
  // /v1/venue/rounds (newest first); the baseline is the RoundOpened price read on chain from the Pyth account.
  const rounds = await listTurboRounds({ status: 'active', limit: 20 })
  const creates = rounds.map((r) => ({ ...r, market_id: r.round, symbol: r.symbol as TurboSymbol }))

  // A round past its close reads active until someone settles it; it takes no bets, so it is done here.
  // eslint-disable-next-line prefer-const
  let nowMs = Date.now()
  const done = creates.filter((r) => r.close_ts * 1000 <= nowMs)
  const doneIds = new Set(done.map((d) => d.market_id))

  const out: TurboMarketRow[] = []
  for (const row of creates) {
    if (doneIds.has(row.market_id)) continue
    const deadline_ms = row.close_ts * 1000
    out.push({
      market_id: row.market_id,
      symbol: row.symbol,
      baseline_price: pythNumber(row.open_price),
      deadline_ms,
    })
  }
  return out
}

export function Turbo() {
  const [markets, setMarkets] = useState<TurboMarketRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      try {
        const list = await fetchActiveTurboMarkets()
        if (!cancelled) setMarkets(list)
      } catch (err: any) {
        if (!cancelled) setError(err?.message || String(err))
      }
    }
    refresh()
    const id = setInterval(refresh, 15_000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

  if (markets === null && !error) {
    return (
      <>
      <DashboardHeader />
      <div className="h-20" aria-hidden />
      <div className={cn(PAGE_CONTAINER, 'py-20 flex items-center justify-center text-surface-400 gap-2')}>
        <Loader2 className="w-4 h-4 animate-spin" /> Loading open turbo rounds…
      </div>
      </>
    )
  }

  return (
    <>
    {/* The app's nav, as on the other pages (the NEAR page was a bare test surface without it). */}
    <DashboardHeader />
    <div className="h-20" aria-hidden />
    {/* The header's width (PAGE_CONTAINER), as on the dashboard and the turbo detail page. */}
    <div className={cn(PAGE_CONTAINER, 'py-8 space-y-6')}>
      <Header subtitle={error ? `Error: ${error}` : `${markets?.length || 0} open`} />

      {markets && markets.length === 0 && (
        <div className="bg-surface-900/40 border border-surface-700/30 rounded-xl p-8 text-center text-sm text-surface-400">
          No round is open right now. The keeper opens a SOL round and a BTC round every 5 minutes; BTC sometimes
          skips one when its devnet price is late.
        </div>
      )}

      {/* Two rounds (SOL and BTC) side by side; a lone round takes the whole row instead of half of it. */}
      <div className="grid gap-4 lg:grid-cols-2">
        {markets?.map((m) => (
          <div key={m.market_id} className={cn('space-y-1.5', markets.length === 1 && 'lg:col-span-2')}>
            <TurboMarketPanel
              marketId={m.market_id}
              symbol={m.symbol}
              baselinePrice={m.baseline_price}
              deadlineMs={m.deadline_ms}
              status="active"
            />
            <Link to={`/verify/turbo/${m.market_id}`} className="inline-block px-1 text-xs text-surface-500 hover:text-brand-300">
              Prices for this round
            </Link>
          </div>
        ))}
      </div>
    </div>
    </>
  )
}

function Header({ subtitle }: { subtitle: string }) {
  const source = useTurboPriceSource()
  return (
    <div>
      <h1 className="text-2xl font-bold text-white">Veiled Turbo</h1>
      <p className="text-xs text-surface-400 mt-1">
        5-minute UP/DOWN rounds · {source.label} · {subtitle}
      </p>
      <p className="text-sm text-surface-300 mt-3 max-w-3xl">
        Rounds on SOL and BTC open and settle from Pyth price accounts on chain, by a keeper anyone can replace. Bets
        are private and close 1 minute before the round ends. The fee is 0.5% of each bet, plus the relayer fee. A tie
        goes DOWN. If nobody bet on the winning side, the round is cancelled and every stake is refunded.
      </p>
    </div>
  )
}
