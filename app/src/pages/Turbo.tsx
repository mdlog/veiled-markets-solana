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
import { SYMBOL_LOGOS, SYMBOL_NAMES, TurboMarketPanel, type TurboSymbol } from '@/components/TurboMarketPanel'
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

      {/* Always two columns, SOL then BTC: a symbol with no open round keeps its column with a note until the next. */}
      <div className="grid gap-4 md:grid-cols-2">
        {turboSlots(markets ?? []).map((slot) => slot.market ? (
          <div key={slot.market.market_id} className="space-y-1.5">
            <TurboMarketPanel
              marketId={slot.market.market_id}
              symbol={slot.market.symbol}
              baselinePrice={slot.market.baseline_price}
              deadlineMs={slot.market.deadline_ms}
              status="active"
            />
            <Link to={`/verify/turbo/${slot.market.market_id}`} className="inline-block px-1 text-xs text-surface-500 hover:text-brand-300">
              Prices for this round
            </Link>
          </div>
        ) : (
          <NoRound key={slot.symbol} symbol={slot.symbol} />
        ))}
      </div>
    </div>
    </>
  )
}

/** The symbols that always keep a column, in order: the keeper opens a round of each every 5 minutes. */
export const TURBO_COLUMNS: TurboSymbol[] = ['SOL', 'BTC']

/** One column per symbol of TURBO_COLUMNS (its open round, or none), then any other open round. */
export function turboSlots<T extends { symbol: TurboSymbol }>(markets: T[]): { symbol: TurboSymbol; market: T | null }[] {
  const fixed = TURBO_COLUMNS.map((symbol) => ({ symbol, market: markets.find((m) => m.symbol === symbol) ?? null }))
  const rest = markets.filter((m) => !TURBO_COLUMNS.includes(m.symbol)).map((m) => ({ symbol: m.symbol, market: m }))
  return [...fixed, ...rest]
}

/** A symbol's column while it has no open round: what it is and when the next one comes. */
function NoRound({ symbol }: { symbol: TurboSymbol }) {
  const name = SYMBOL_NAMES[symbol] ?? symbol
  return (
    // Card and link line as the open column has them, so both cards end on the same line.
    <div className="flex h-full flex-col gap-1.5">
      <section aria-label={`${name} Up or Down: no open round`} className="glass-card flex min-h-[420px] flex-1 flex-col rounded-2xl">
        <div className="flex items-center gap-2.5 border-b border-white/[0.04] px-4 py-3.5">
          {SYMBOL_LOGOS[symbol] && <img src={SYMBOL_LOGOS[symbol]} alt="" className="h-6 w-6 rounded-full" />}
          <h2 className="text-base font-semibold text-white">{name} Up or Down — 5 Minutes</h2>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          <Loader2 aria-hidden className="h-5 w-5 animate-spin text-surface-500" />
          <p className="text-sm text-surface-200">No {symbol} round is open right now</p>
          <p className="max-w-sm text-xs text-surface-400">
            The keeper opens one every 5 minutes; {symbol === 'BTC' ? 'BTC sometimes skips one when its devnet price is late. ' : ''}
            This page checks again every 15 seconds.
          </p>
        </div>
      </section>
      <Link to={`/turbo/${symbol}`} className="inline-block px-1 text-xs text-surface-500 hover:text-brand-300">
        Past {symbol} rounds
      </Link>
    </div>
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
