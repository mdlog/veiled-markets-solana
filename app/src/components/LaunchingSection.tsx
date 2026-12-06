// The Dashboard's Launching section (LAUNCH-DESIGN §5): one card per listed launch still collecting pledges, with its
// question, how far its pledges are to the threshold, the odds its market would open at (Yes = Y / A) and the time
// left. Nothing renders when there are none. Each card opens the launch's page (/launch/:id), where the pledge panel is.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { devWarn } from '@/lib/logger'
import { formatPct, formatUsdc } from '@/lib/solana/format'
import { fundingLaunches, launchCard, readFundingLaunches, type VenueLaunch } from '@/lib/solana/launches'
import { cn } from '@/lib/utils'

export function LaunchingCards({ launches, now }: { launches: readonly VenueLaunch[]; now: number }) {
  const cards = fundingLaunches(launches, now).map((l) => launchCard(l, now))
  if (cards.length === 0) return null
  return (
    <section aria-labelledby="launching" data-testid="launching-section" className="mb-6">
      <div className="mb-3">
        <h2 id="launching" className="text-sm font-semibold text-white">Launching</h2>
        <p className="mt-1 text-xs text-surface-400">
          Markets collecting pledges. Each opens once its pledges reach the threshold, at the odds they imply. Pledge
          privately on a launch&apos;s page, and withdraw in full until it opens.
        </p>
      </div>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => {
          const pct = Math.floor(c.progress)
          return (
            <li key={c.id} data-testid="launch-card" data-market={c.id}>
              <Link
                to={`/launch/${c.id}`}
                className="block h-full rounded-2xl border border-white/[0.04] bg-white/[0.01] p-4 transition-colors hover:border-white/[0.08] hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
              >
                <p className="line-clamp-2 text-sm font-medium text-white">{c.question}</p>
                <div
                  role="progressbar"
                  aria-label="Pledged toward the threshold"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[0.06]"
                >
                  <div className={cn('h-full rounded-full', c.ready ? 'bg-yes-400' : 'bg-brand-400')} style={{ width: `${c.progress}%` }} />
                </div>
                <p className="mt-1.5 text-xs tabular-nums text-surface-400">
                  {formatUsdc(c.pledged)} of {formatUsdc(c.threshold)} · {c.pledgeCount} {c.pledgeCount === 1 ? 'pledge' : 'pledges'}
                </p>
                <div className="mt-3 flex items-center justify-between gap-3 text-xs">
                  {c.yes === null ? (
                    <span className="text-surface-400">No pledges yet</span>
                  ) : (
                    <span data-testid="launch-odds" className="tabular-nums">
                      <span className="text-surface-400">Opens at </span>
                      <span className="text-yes-400">{c.labels[0]} {formatPct(c.yes)}</span>
                      <span className="text-surface-500"> · </span>
                      <span className="text-no-400">{c.labels[1]} {formatPct(1 - c.yes)}</span>
                    </span>
                  )}
                  <span className="whitespace-nowrap text-surface-400">{c.timeLeft}</span>
                </div>
                <p className={cn('mt-2 text-xs', c.ready ? 'text-yes-400' : 'text-surface-500')}>{c.note}</p>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** The section, reading the funding launches (again every 30 s: the time left and the pledges move). */
export function LaunchingSection() {
  const [launches, setLaunches] = useState<VenueLaunch[]>([])
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    let live = true
    const read = () =>
      void readFundingLaunches()
        .then((l) => {
          if (!live) return
          setLaunches(l)
          setNow(Math.floor(Date.now() / 1000))
        })
        .catch((e) => devWarn('[Launches] Could not read the launches:', e))
    read()
    const t = setInterval(read, 30_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  return <LaunchingCards launches={launches} now={now} />
}
