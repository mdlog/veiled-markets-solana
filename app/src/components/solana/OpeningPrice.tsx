// Opening a new venue market at the AI forecast (no program change).
//   - OpeningPriceCard, on the create page's success screen: asks the resolver's POST /forecast (the evidence pot
//     judge's house forecast, same prompt and model) and links to the market with ?open=<bps,…>.
//   - OpeningBanner, on the market page when ?open= is set: the next buy that moves the live FPMM toward that target,
//     filled into the trade panel on request. Each buy is an ordinary private trade by whoever opens the market.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Target } from 'lucide-react'
import { AiBadRequest, AiUnavailable, requestForecast, type ForecastRequest, type OpeningForecast } from '@/lib/create/market-ai-client'
import { nextOpeningBuy, openTargetParam } from '@/lib/solana/opening'
import { readVenueRules } from '@/lib/solana/venue'

const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`

export function OpeningPriceCard({ market }: { market: ForecastRequest & { market_id: string } }) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'asking' } | { kind: 'done'; f: OpeningForecast } | { kind: 'error'; message: string }>({ kind: 'idle' })
  const even = pct(Math.round(10_000 / market.outcomes.length))

  const ask = async () => {
    setState({ kind: 'asking' })
    try {
      setState({ kind: 'done', f: await requestForecast(market) })
    } catch (e) {
      const message = e instanceof AiUnavailable || e instanceof AiBadRequest ? e.message : 'The AI forecaster could not be reached. Try again in a minute.'
      setState({ kind: 'error', message })
    }
  }

  return (
    <section aria-label="Opening price" className="mb-6 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4 text-left" data-testid="opening-price">
      <div className="flex items-start gap-3">
        <Target aria-hidden className="mt-0.5 h-5 w-5 flex-shrink-0 text-brand-400" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-white">Opening price</p>
          <p className="mt-1 text-xs text-surface-400">
            The market opens at {even} per outcome. The AI forecaster that starts this market&apos;s evidence pot can
            suggest a price; you then move the market there with ordinary private buys, which stay your position.
          </p>

          {state.kind === 'idle' && (
            <button
              onClick={() => void ask()}
              className="mt-3 rounded-lg border border-brand-400/30 px-3 py-1.5 text-sm text-brand-300 transition-colors hover:border-brand-400/60 hover:text-brand-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
            >
              Ask the AI for an opening price
            </button>
          )}
          {state.kind === 'asking' && (
            <p className="mt-3 inline-flex items-center gap-2 text-sm text-surface-300" role="status">
              <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Asking the forecaster…
            </p>
          )}
          {state.kind === 'error' && (
            <div className="mt-3" role="alert">
              <p className="text-sm text-no-300">{state.message}</p>
              <button onClick={() => void ask()} className="mt-2 text-sm text-brand-400 hover:text-brand-300">Try again</button>
            </div>
          )}
          {state.kind === 'done' && (
            <div className="mt-3" data-testid="opening-forecast">
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {market.outcomes.map((label, i) => (
                  <li key={label} className="text-surface-200">
                    {label} <span className="font-semibold text-white tabular-nums">{pct(state.f.bps[i]!)}</span>
                  </li>
                ))}
              </ul>
              {state.f.reasoning && <p className="mt-2 text-xs text-surface-400">{state.f.reasoning}</p>}
              <p className="mt-1 text-2xs text-surface-500">
                {state.f.model}, {new Date(state.f.at).toUTCString().replace(' GMT', ' UTC')}, prompt sha256 {state.f.prompt_sha256.slice(0, 12)}…
              </p>
              <Link
                to={`/market/${market.market_id}?open=${openTargetParam(state.f.bps)}`}
                className="mt-3 inline-block rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-on-accent transition-colors hover:bg-brand-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
              >
                Open the market at this price
              </Link>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

/**
 * The market page's guide to the next opening buy; `onFill` puts it in the trade panel. The fees and the per-buy cap
 * (max_buy_bps of the reserves) come from the venue's rules (/v1/config).
 */
export function OpeningBanner({
  target, labels, reserves, prices, unit, onFill,
}: {
  target: number[]
  labels: string[]
  /** The collateral's name (mUSDC on devnet). */
  unit: string
  reserves: bigint[]
  /** Current prices, 0..1 per outcome. */
  prices: number[]
  onFill: (outcome: number, amount: number) => void
}) {
  const [rules, setRules] = useState<{ protocolBps: bigint; creatorBps: bigint; maxBuyBps: number; minTrade: bigint } | null>(null)
  useEffect(() => {
    let live = true
    readVenueRules()
      .then((v) => { if (live && v) setRules({ protocolBps: BigInt(v.protocolFeeBps), creatorBps: BigInt(v.creatorFeeBps), maxBuyBps: v.maxBuyBps, minTrade: v.minTrade }) })
      .catch(() => {})
    return () => { live = false }
  }, [])
  if (!rules) return null
  const sum = reserves.reduce((a, b) => a + b, 0n)
  let step: ReturnType<typeof nextOpeningBuy> | null = null
  try {
    step = nextOpeningBuy(reserves, target, rules, (sum * BigInt(rules.maxBuyBps)) / 10_000n, rules.minTrade)
  } catch {
    step = null
  }
  if (!step) return null
  const wanted = step.target.map((b, i) => `${labels[i] ?? `Outcome ${i + 1}`} ${pct(b)}`).join(', ')
  const now = prices.map((p, i) => `${labels[i] ?? `Outcome ${i + 1}`} ${pct(Math.round(p * 10_000))}`).join(', ')
  return (
    <div className="mb-6 rounded-xl border border-brand-400/[0.15] bg-brand-400/[0.05] p-4" data-testid="opening-banner" role="status">
      <p className="text-sm font-medium text-brand-200">Opening at the AI forecast: {wanted}</p>
      <p className="mt-1 text-xs text-surface-400">Now: {now}.</p>
      {step.next ? (
        <>
          <p className="mt-2 text-xs text-surface-300">
            Next: buy {labels[step.next.outcome - 1]} with {step.next.amount.toFixed(2)} {unit}
            {step.buysLeft > 1 ? ` (about ${step.buysLeft} buys, ${step.spendLeft.toFixed(2)} ${unit} in all, because one buy may move at most a set share of the pool)` : ''}.
          </p>
          <button
            onClick={() => onFill(step.next!.outcome, step.next!.amount)}
            className="mt-2 rounded-lg border border-brand-400/30 px-3 py-1.5 text-sm text-brand-300 transition-colors hover:border-brand-400/60 hover:text-brand-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
          >
            Fill in this buy
          </button>
        </>
      ) : (
        <p className="mt-2 text-xs text-yes-300">The market is at the forecast.</p>
      )}
    </div>
  )
}
