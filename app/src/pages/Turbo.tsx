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
import { useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { TurboMarketPanel, type TurboSymbol } from '@/components/TurboMarketPanel'
import { DashboardHeader } from '@/components/DashboardHeader'
import { listTurboRounds, pythNumber } from '@/lib/solana/turbo'
import { useTurboPriceSource } from '@/hooks/useTurboPriceSource'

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
  const [params] = useSearchParams()
  const [markets, setMarkets] = useState<TurboMarketRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Manual override via URL: /turbo?market_id=...&symbol=BTC&baseline=71000&deadline=<unix_ms>
  const overrideMarketId = params.get('market_id')
  const override: TurboMarketRow | null = overrideMarketId
    ? {
        market_id: overrideMarketId,
        symbol: (params.get('symbol') || 'BTC') as 'BTC',
        baseline_price: Number(params.get('baseline') || '0'),
        deadline_ms: Number(params.get('deadline') || Date.now() + 5 * 60 * 1000),
      }
    : null

  useEffect(() => {
    if (override) return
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
  }, [override])

  if (override) {
    return (
      <div className="max-w-3xl mx-auto py-8 px-4">
        <Header subtitle="Manual override mode (URL params)" />
        <TurboMarketPanel
          marketId={override.market_id}
          symbol={override.symbol}
          baselinePrice={override.baseline_price}
          deadlineMs={override.deadline_ms}
          status="active"
        />
      </div>
    )
  }

  if (markets === null && !error) {
    return (
      <>
      <DashboardHeader />
      <div className="h-20" aria-hidden />
      <div className="max-w-3xl mx-auto py-20 flex items-center justify-center text-surface-400 gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading active turbo markets…
      </div>
      </>
    )
  }

  return (
    <>
    {/* The app's nav, as on the other pages (the NEAR page was a bare test surface without it). */}
    <DashboardHeader />
    <div className="h-20" aria-hidden />
    <div className="max-w-5xl mx-auto py-8 px-4 space-y-6">
      <Header subtitle={error ? `Error: ${error}` : `${markets?.length || 0} active`} />

      {markets && markets.length === 0 && (
        <div className="bg-surface-900/40 border border-surface-700/30 rounded-xl p-8 text-center text-sm text-surface-400">
          No active turbo markets right now. The keeper opens a fresh SOL and BTC
          5-minute market every 5 minutes.
          <div className="mt-3 text-xs text-surface-500">
            For manual testing, append URL params:{' '}
            <code className="bg-black/40 px-1 rounded">
              ?market_id=&lt;id&gt;&amp;symbol=BTC&amp;baseline=71000
            </code>
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {markets?.map((m) => (
          <TurboMarketPanel
            key={m.market_id}
            marketId={m.market_id}
            symbol={m.symbol}
            baselinePrice={m.baseline_price}
            deadlineMs={m.deadline_ms}
            status="active"
          />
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
        5-minute UP/DOWN markets · {source.label} · {subtitle}
      </p>
    </div>
  )
}
