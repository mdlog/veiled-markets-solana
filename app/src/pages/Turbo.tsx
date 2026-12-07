// ============================================================================
// /turbo — Veiled Turbo Markets index page
// ============================================================================
// Bare-bones smoke-test surface for the Turbo MVP. Lists active turbo
// markets pulled from the Supabase audit log (cron-create writes a row per
// market) and renders one TurboMarketPanel per active market.
// On Solana: one column per enabled feed (SOL, BTC, ETH, LINK on devnet, from /v1/venue/turbo/feeds), each with the
// keeper's open round from /v1/venue/rounds, or a note until the next one opens.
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
import { listTurboFeeds, listTurboRounds, pythNumber } from '@/lib/solana/turbo'
import { listSymbols, oraclesName, orderTurboSymbols, TURBO_SYMBOL_ORDER, type TurboOracle } from '@/lib/solana/turbo-oracle'
import { useTurboPriceSource } from '@/hooks/useTurboPriceSource'
import { PAGE_CONTAINER } from '@/lib/layout'
import { Footer } from '@/components/Footer'
import { cn } from '@/lib/utils'

interface TurboMarketRow {
  market_id: string
  symbol: TurboSymbol
  baseline_price: number
  deadline_ms: number
}

/** What a column needs from its symbol's feed. */
export interface TurboColumnFeed {
  symbol: string
  oracle: TurboOracle
  enabled: boolean
}

async function fetchActiveTurboMarkets(): Promise<TurboMarketRow[]> {
  // NEAR-origin: the oracle's audit trail (create / resolve rows). On Solana the keeper's live rounds come from
  // /v1/venue/rounds (newest first); the baseline is the RoundOpened price, read on chain from the feed's price account.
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
  const [feeds, setFeeds] = useState<TurboColumnFeed[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      try {
        const [list, feedList] = await Promise.all([
          fetchActiveTurboMarkets(),
          // The columns come from the feeds; without them the page still shows the open rounds.
          listTurboFeeds().catch(() => null),
        ])
        if (cancelled) return
        setMarkets(list)
        if (feedList) setFeeds(feedList.map((f) => ({ symbol: f.symbol, oracle: f.oracle, enabled: f.enabled })))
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

  const columns = turboColumns(feeds)
  const oracleOf = (symbol: string) => feeds?.find((f) => f.symbol.toUpperCase() === symbol)?.oracle ?? null

  return (
    <>
    {/* The app's nav, as on the other pages (the NEAR page was a bare test surface without it). */}
    <DashboardHeader />
    <div className="h-20" aria-hidden />
    {/* The header's width (PAGE_CONTAINER), as on the dashboard and the turbo detail page. */}
    <div className={cn(PAGE_CONTAINER, 'py-8 space-y-6')}>
      <Header subtitle={error ? `Error: ${error}` : `${markets?.length || 0} open`} symbols={columns} />

      {/* One column per enabled feed, SOL, BTC, ETH, LINK first: two by two from md up, one under another on a phone.
          A symbol with no open round keeps its column with a note until the next. */}
      <div className="grid gap-4 md:grid-cols-2" data-testid="turbo-columns">
        {turboSlots(markets ?? [], columns).map((slot) => slot.market ? (
          // The panel fills its grid cell (its chart takes the slack), so the cards of a row end on the same line.
          <div key={slot.market.market_id} className="flex h-full flex-col gap-1.5" data-symbol={slot.symbol}>
            <TurboMarketPanel
              marketId={slot.market.market_id}
              symbol={slot.market.symbol}
              baselinePrice={slot.market.baseline_price}
              deadlineMs={slot.market.deadline_ms}
              status="active"
              className="flex-1"
            />
            <Link to={`/verify/turbo/${slot.market.market_id}`} className="inline-block self-start px-1 text-xs text-surface-500 hover:text-brand-300">
              Prices for this round
            </Link>
          </div>
        ) : (
          <NoRound key={slot.symbol} symbol={slot.symbol} oracle={oracleOf(slot.symbol)} />
        ))}
      </div>
    </div>
    <Footer />
    </>
  )
}

/**
 * The symbols that keep a column, in order: every enabled feed's (the keeper opens a round of each every 5 minutes),
 * SOL, BTC, ETH and LINK first. Before the feeds are read (or when they cannot be), those four.
 */
export function turboColumns(feeds: readonly Pick<TurboColumnFeed, 'symbol' | 'enabled'>[] | null): TurboSymbol[] {
  if (!feeds) return [...TURBO_SYMBOL_ORDER] as TurboSymbol[]
  return orderTurboSymbols(feeds.filter((f) => f.enabled).map((f) => f.symbol)) as TurboSymbol[]
}

/** One slot per column (its open round, or none), then any other open round. */
export function turboSlots<T extends { symbol: TurboSymbol }>(
  markets: T[],
  columns: readonly TurboSymbol[] = TURBO_SYMBOL_ORDER as TurboSymbol[],
): { symbol: TurboSymbol; market: T | null }[] {
  const fixed = columns.map((symbol) => ({ symbol, market: markets.find((m) => m.symbol === symbol) ?? null }))
  const rest = markets.filter((m) => !columns.includes(m.symbol)).map((m) => ({ symbol: m.symbol, market: m }))
  return [...fixed, ...rest]
}

/** A symbol's column while it has no open round: what it is and when the next one comes. */
function NoRound({ symbol, oracle }: { symbol: TurboSymbol; oracle: TurboOracle | null }) {
  const name = SYMBOL_NAMES[symbol] ?? symbol
  return (
    // Card and link line as the open column has them, so both cards end on the same line.
    <div className="flex h-full flex-col gap-1.5" data-symbol={symbol}>
      <section aria-label={`${name} Up or Down: no open round`} className="glass-card flex min-h-[420px] flex-1 flex-col rounded-2xl">
        <div className="flex items-center gap-2.5 border-b border-white/[0.04] px-4 py-3.5">
          {SYMBOL_LOGOS[symbol] && <img src={SYMBOL_LOGOS[symbol]} alt="" className="h-6 w-6 rounded-full" />}
          <h2 className="text-base font-semibold text-white">{name} Up or Down — 5 Minutes</h2>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          <Loader2 aria-hidden className="h-5 w-5 animate-spin text-surface-500" />
          <p className="text-sm text-surface-200">No {symbol} round is open right now</p>
          <p className="max-w-sm text-xs text-surface-400">
            The keeper opens one every 5 minutes;{' '}
            {/* Pyth's devnet BTC account updated only every 60–90 s; a Chainlink feed updates every few seconds. */}
            {symbol === 'BTC' && oracle === 'pyth' ? 'BTC sometimes skips one when its devnet price is late. ' : ''}
            this page checks again every 15 seconds.
          </p>
        </div>
      </section>
      <Link to={`/turbo/${symbol}`} className="inline-block self-start px-1 text-xs text-surface-500 hover:text-brand-300">
        Past {symbol} rounds
      </Link>
    </div>
  )
}

function Header({ subtitle, symbols }: { subtitle: string; symbols: readonly string[] }) {
  // Every enabled feed's oracle (Chainlink until the feeds are read: every round opened since 6 Dec 2026 uses it).
  const source = useTurboPriceSource()
  return (
    <div>
      <h1 className="text-2xl font-bold text-white">Veiled Turbo</h1>
      <p className="text-xs text-surface-400 mt-1">
        5-minute UP/DOWN rounds · {source.label} · {subtitle}
      </p>
      <p className="text-sm text-surface-300 mt-3 max-w-3xl">
        Rounds on {listSymbols(symbols)} open and settle from {oraclesName(source.oracles)} price feeds read on chain, by a keeper
        anyone can replace. Bets are private and close 1 minute before the round ends. The fee is 0.5% of each bet, plus
        the relayer fee. A tie goes DOWN. If nobody bet on the winning side, the round is cancelled and every stake is
        refunded.
      </p>
    </div>
  )
}
