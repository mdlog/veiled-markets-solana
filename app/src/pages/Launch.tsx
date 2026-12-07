// /launch/:marketId, a crowd-seeded launch (LAUNCH-DESIGN §1, §5): its question and rules, checked against the Launch
// account's hash like a market's; how far its pledges are to the threshold; the per-side totals and the odds its
// market would open at (Yes = Y / A); the time left and the pledge count; why it cannot open yet (the API's
// graduate_reason); once it opened, the way to its market. The sidebar is the private pledge panel.
//
// Laid out like the venue market page (pages/MarketDetail.tsx): back link, a 2/3 main column and a sticky 1/3 sidebar.
// Reading needs no wallet. The launch is read from /v1/venue/launches/:id, again every 15 s while it funds.
import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, ExternalLink, Loader2, Rocket, Shield, ShieldAlert, ShieldCheck, Users, Wallet, X } from 'lucide-react'
import { DashboardHeader } from '@/components/DashboardHeader'
import { Footer } from '@/components/Footer'
import { ShareMenu } from '@/components/ShareMenu'
import { usePageTitle } from '@/hooks/usePageTitle'
import { LaunchPledgePanel } from '@/components/solana/LaunchPledgePanel'
import { Skeleton } from '@/components/solana/primitives'
import { FEATURES } from '@/lib/solana/config'
import { explorerAddress } from '@/lib/solana/explorer'
import { countdown, formatBps, formatDate, formatUsdc } from '@/lib/solana/format'
import { launchLabels, launchStanding, type LaunchStanding } from '@/lib/solana/launch'
import { launchShareText, shareUrlFor } from '@/lib/share'
import { readLaunch, type VenueLaunch } from '@/lib/solana/launches'
import { isMockData } from '@/lib/solana/mode'
import { checkLaunchRulesLock, readLaunchHashOnChain, resolutionSchedule, type RulesLock } from '@/lib/solana/rules-lock'
import { readVenueRules, type VenueParams } from '@/lib/solana/venue'
import { cn } from '@/lib/utils'

const nowSec = () => Math.floor(Date.now() / 1000)
const when = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
const short = (h: string | null) => (h ? `${h.slice(0, 12)}…` : 'unread')

const STATE_LOOK: Record<LaunchStanding['state'], { label: string; pill: string; card: string }> = {
  funding: { label: 'Funding', pill: 'bg-brand-400/10 text-brand-300 border-brand-400/20', card: 'border-white/[0.06] bg-white/[0.02]' },
  ready: { label: 'Ready to open', pill: 'bg-yes-400/10 text-yes-300 border-yes-400/20', card: 'border-yes-400/20 bg-yes-400/[0.04]' },
  graduated: { label: 'Market open', pill: 'bg-yes-400/10 text-yes-300 border-yes-400/20', card: 'border-yes-400/20 bg-yes-400/[0.04]' },
  closed: { label: 'Funding closed', pill: 'bg-orange-400/10 text-orange-300 border-orange-400/20', card: 'border-orange-400/25 bg-orange-400/[0.05]' },
  cancelled: { label: 'Cancelled', pill: 'bg-orange-400/10 text-orange-300 border-orange-400/20', card: 'border-orange-400/25 bg-orange-400/[0.05]' },
}

const LOCK_LOOK = {
  locked: { Icon: ShieldCheck, title: 'Rules locked on chain', tone: 'border-yes-400/20 bg-yes-400/[0.04]', icon: 'text-yes-400' },
  mismatch: { Icon: ShieldAlert, title: 'Rules do not match the chain', tone: 'border-no-400/30 bg-no-400/[0.06]', icon: 'text-no-400' },
  unchecked: { Icon: Shield, title: 'Rules not checked', tone: 'border-white/[0.06] bg-white/[0.02]', icon: 'text-surface-400' },
} as const

function Figure({ icon: Icon, label, value, sub }: { icon: typeof Clock; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-white/[0.02] p-4">
      <div className="mb-1 flex items-center gap-2 text-sm text-surface-400">
        <Icon aria-hidden className="h-4 w-4" />
        <span>{label}</span>
      </div>
      <p className="text-lg font-bold tabular-nums text-white">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-surface-500">{sub}</p>}
    </div>
  )
}

/** The launch's rules, checked against the Launch account (the market it opens keeps the same hash). */
export function LaunchRules({ launch, lock, rules }: { launch: VenueLaunch; lock: RulesLock | null; rules: VenueParams | null }) {
  const look = LOCK_LOOK[lock?.state ?? 'unchecked']
  const md = launch.metadata
  return (
    <section aria-label="Launch rules" data-testid="launch-rules" data-state={lock?.state ?? 'reading'} className={cn('rounded-xl border p-4', look.tone)}>
      <div className="flex items-start gap-3">
        <look.Icon aria-hidden className={cn('mt-0.5 h-5 w-5 flex-shrink-0', look.icon)} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-white">{lock ? look.title : 'Checking the rules…'}</p>
          {lock && <p className="mt-1 text-xs text-surface-400">{lock.detail}</p>}
          <div className="mt-3 space-y-3 text-xs">
            {md?.resolutionSource && (
              <p className="text-surface-400">
                Source:{' '}
                {/^https?:\/\//.test(md.resolutionSource) ? (
                  <a href={md.resolutionSource} target="_blank" rel="noopener noreferrer" className="break-all text-brand-400 hover:text-brand-300">
                    {md.resolutionSource}
                  </a>
                ) : (
                  <span className="text-surface-300">{md.resolutionSource}</span>
                )}
              </p>
            )}
            {rules && (
              <ol className="space-y-2">
                {resolutionSchedule({ ...launch, metadata: md }, rules).map((r) => (
                  <li key={r.step} className="grid grid-cols-[7.5rem_1fr] gap-x-3">
                    <span className="text-surface-200">{r.step}</span>
                    <span className="text-surface-400">
                      {r.at !== null && <span className="tabular-nums text-surface-200">{when(r.at)}. </span>}
                      {r.text}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {launch.standards?.status === 'passed' && (
              <p className="text-surface-400" data-testid="standards-checked">
                <Link to="/standards" className="underline-offset-2 hover:text-surface-200 hover:underline">Checked against the market standards</Link>.
              </p>
            )}
            {lock && (
              <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1 text-surface-400">
                <dt>Hash of these rules</dt>
                <dd className="font-mono text-surface-300">{short(lock.computed)}</dd>
                <dt>Hash on chain</dt>
                <dd className="font-mono text-surface-300">
                  {short(lock.onChain)}{' '}
                  <a href={explorerAddress(launch.address)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-sans text-brand-400 hover:text-brand-300">
                    Launch account <ExternalLink aria-hidden className="h-3 w-3" />
                  </a>
                </dd>
                <dt>Market id</dt>
                <dd className="text-surface-300">{lock.idMatches ? 'the low 63 bits of the hash, as it should be' : 'does not come from this hash'}</dd>
              </dl>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/** The launch itself: what it asks, where its pledges stand, and what happens next. No wallet needed. */
export function LaunchSummary({ launch, now }: { launch: VenueLaunch; now: number }) {
  const labels = launchLabels(launch)
  const standing = launchStanding(launch, now)
  const look = STATE_LOOK[standing.state]
  const yes = BigInt(launch.pledged_yes)
  const no = BigInt(launch.pledged_no)
  const pledged = yes + no
  const progress = Math.min(100, launch.progress_bps / 100)
  const yesShare = pledged > 0n ? Number((yes * 10_000n) / pledged) / 100 : 50
  const odds = launch.open_yes_bps
  const left = countdown(launch.funding_deadline, now)
  const question = launch.metadata?.question || `Launch #${launch.market_id}`
  return (
    <div className="glass-card p-6" data-testid="launch-summary" data-state={standing.state}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.03] px-3 py-1 text-sm font-medium text-surface-300">
          <Rocket aria-hidden className="h-3.5 w-3.5" />
          Crowd-seeded launch
        </span>
        <span data-testid="launch-status" className={cn('rounded-full border px-3 py-1 text-sm font-medium', look.pill)}>{look.label}</span>
      </div>
      <h1 className="text-base font-semibold leading-snug text-white md:text-lg">{question}</h1>
      {launch.metadata?.description && <p className="mt-2 whitespace-pre-line text-sm text-surface-400">{launch.metadata.description}</p>}

      <div className="mt-6">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
          <span className="text-surface-400">Pledged</span>
          <span className="tabular-nums text-white">
            {formatUsdc(pledged)} <span className="text-surface-500">of {formatUsdc(BigInt(launch.threshold))}</span>
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Pledged toward the threshold"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(progress)}
          className="h-2 overflow-hidden rounded-full bg-white/[0.06]"
        >
          <div className={cn('h-full rounded-full', standing.state === 'funding' ? 'bg-brand-400' : 'bg-yes-400')} style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="mt-5" data-testid="launch-sides">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm tabular-nums">
          <span className="text-yes-400">{labels[0]} {formatUsdc(yes)}</span>
          <span className="text-no-400">{labels[1]} {formatUsdc(no)}</span>
        </div>
        <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-white/[0.06]">
          {pledged > 0n && (
            <>
              <div className="h-full bg-yes-400" style={{ width: `${yesShare}%` }} />
              <div className="h-full bg-no-400" style={{ width: `${100 - yesShare}%` }} />
            </>
          )}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Figure
          icon={ArrowRight}
          label={standing.state === 'graduated' ? 'Opened at' : 'Opens at'}
          value={odds === null ? '—' : <span data-testid="launch-odds">{labels[0]} {formatBps(odds)}</span>}
          sub={odds === null ? 'No pledges yet' : `${labels[1]} ${formatBps(10_000 - odds)}`}
        />
        <Figure icon={Wallet} label="Threshold" value={formatUsdc(BigInt(launch.threshold), { unit: false })} sub={`${Math.floor(progress)}% pledged`} />
        <Figure
          icon={Clock}
          label={standing.state === 'graduated' ? 'Opened' : 'Time left'}
          value={standing.state === 'graduated' && launch.graduated_at ? new Date(launch.graduated_at * 1000).toISOString().slice(0, 10) : left === 'ended' ? 'Closed' : left}
          sub={standing.state === 'graduated' ? `Trading closes ${formatDate(launch.close_ts)}` : `Funding closes ${formatDate(launch.funding_deadline)}`}
        />
        <Figure icon={Users} label="Pledges" value={launch.pledge_count} sub="Each one private" />
      </div>

      <div data-testid="launch-standing" className={cn('mt-6 rounded-xl border p-4', look.card)}>
        <p className="text-sm font-medium text-white">{standing.title}</p>
        <p className="mt-1 text-sm text-surface-400">{standing.detail}</p>
        {standing.state === 'graduated' && (
          <>
            {BigInt(launch.launch_fee) > 0n && (
              <p className="mt-2 text-xs text-surface-400">
                The launch fee was {formatUsdc(BigInt(launch.launch_fee))} (5% of the pledges); the rest became {labels[0]}/{labels[1]} shares and the pool.
              </p>
            )}
            {FEATURES.venueMarkets && (
              <Link
                to={`/market/${launch.market_id}`}
                data-testid="launch-market-link"
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-brand-400 px-4 py-2 text-sm font-semibold text-on-accent transition-colors hover:bg-brand-300"
              >
                Go to the market
                <ArrowRight aria-hidden className="h-4 w-4" />
              </Link>
            )}
          </>
        )}
      </div>

      <div className="mt-6 flex items-center gap-3 border-t border-white/[0.04] pt-6">
        <ShareMenu
          url={shareUrlFor(`/launch/${launch.market_id}`)}
          title={question}
          text={launchShareText({
            question,
            outcomeLabels: labels,
            openYesBps: odds,
            progressBps: launch.progress_bps,
            state: standing.state === 'ready' ? 'funding' : standing.state,
          })}
        />
      </div>
    </div>
  )
}

/** How a pledge works, from pledge to exit (§1), in four lines. */
function HowItWorks({ labels }: { labels: [string, string] }) {
  const steps = [
    ['Pledge', `Put USDC on ${labels[0]}, ${labels[1]} or both, from your private balance. Withdraw it in full at any time before the market opens.`],
    ['Open', 'Once the pledges reach the threshold, with at least 5% on each side, the market opens at the odds they imply. A 5% launch fee comes off each side then.'],
    ['Hold', `Each pledge keeps 95% of itself as ${labels[0]} or ${labels[1]} shares, and a slice of the pool that earns the trading fees.`],
    ['Exit', 'Once the market is resolved or cancelled, one private action pays out the shares and the pool slice together.'],
  ] as const
  return (
    <section aria-labelledby="launch-how" className="glass-card p-6">
      <h2 id="launch-how" className="mb-4 text-base font-semibold text-white">How a launch works</h2>
      <ol className="grid gap-4 sm:grid-cols-2">
        {steps.map(([title, text], i) => (
          <li key={title} className="flex gap-3">
            <span aria-hidden className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-white/[0.04] text-xs font-semibold text-surface-300">{i + 1}</span>
            <div>
              <p className="text-sm font-medium text-white">{title}</p>
              <p className="mt-0.5 text-sm text-surface-400">{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** The page body once the launch is read: summary, how it works and rules on the left, the pledge panel on the right. */
export function LaunchView({ launch, now, lock, rules, onChanged }: { launch: VenueLaunch; now: number; lock: RulesLock | null; rules: VenueParams | null; onChanged?: () => void }) {
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <LaunchSummary launch={launch} now={now} />
        <HowItWorks labels={launchLabels(launch)} />
        <section aria-labelledby="launch-rules-title" className="glass-card p-6">
          <h2 id="launch-rules-title" className="mb-4 text-base font-semibold text-white">Rules</h2>
          <LaunchRules launch={launch} lock={lock} rules={rules} />
        </section>
      </div>
      <div className="lg:col-span-1">
        <div className="sticky top-28 space-y-4">
          <LaunchPledgePanel launch={launch} now={now} onChanged={onChanged} />
        </div>
      </div>
    </div>
  )
}

type Loaded = { launch: VenueLaunch | null; error: string | null }

/** What the create page passes when it has just proposed this launch (router state): its transaction. */
export interface JustProposed {
  signature: string
  explorer: string
  status: 'confirmed' | 'sent'
}

const proposedOf = (state: unknown): JustProposed | null => {
  const p = (state as { proposed?: Partial<JustProposed> } | null)?.proposed
  return p && typeof p.signature === 'string' && typeof p.explorer === 'string' && /^https:\/\/explorer\.solana\.com\//.test(p.explorer)
    ? { signature: p.signature, explorer: p.explorer, status: p.status === 'sent' ? 'sent' : 'confirmed' }
    : null
}

/**
 * Shown on arrival from the create page: the launch was proposed (with its transaction), and an invitation to pledge
 * first. `landed` false: the transaction is not on the API yet (sent but not confirmed in time); the page keeps reading.
 */
export function ProposedBanner({ proposed, landed, onClose }: { proposed: JustProposed; landed: boolean; onClose?: () => void }) {
  return (
    <div role="status" data-testid="launch-proposed" className="mb-6 flex items-start gap-3 rounded-xl border border-yes-400/20 bg-yes-400/[0.05] p-4">
      {landed ? <CheckCircle2 aria-hidden className="mt-0.5 h-5 w-5 flex-shrink-0 text-yes-400" /> : <Loader2 aria-hidden className="mt-0.5 h-5 w-5 flex-shrink-0 animate-spin text-brand-400" />}
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-white">{landed ? 'Your launch is proposed.' : 'Your launch was sent and is waiting for confirmation.'}</p>
        <p className="mt-1 text-surface-400">
          {landed
            ? 'Be the first to pledge: your pledge sets the opening odds, and you can withdraw it in full until the market opens.'
            : 'It shows here once the network confirms it, usually within a minute. Then you can pledge first.'}
        </p>
        <a href={proposed.explorer} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300">
          View the transaction <ExternalLink aria-hidden className="h-3 w-3" />
        </a>
      </div>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Dismiss" className="rounded-md p-1 text-surface-500 transition-colors hover:bg-white/[0.04] hover:text-white">
          <X aria-hidden className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

export function Launch() {
  const { marketId = '' } = useParams<{ marketId: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [proposed, setProposed] = useState<JustProposed | null>(() => proposedOf(location.state))
  const [data, setData] = useState<Loaded | null>(null)
  const [now, setNow] = useState(nowSec)
  const [lock, setLock] = useState<RulesLock | null>(null)
  const [rules, setRules] = useState<VenueParams | null>(null)

  const read = useCallback(async () => {
    try {
      const launch = await readLaunch(marketId)
      setData({ launch, error: null })
    } catch (e) {
      setData((d) => ({ launch: d?.launch ?? null, error: e instanceof Error ? e.message : String(e) }))
    }
    setNow(nowSec())
  }, [marketId])

  useEffect(() => {
    setData(null)
    setLock(null)
    void read()
  }, [read])

  const funding = data?.launch?.status === 'funding'
  // Just proposed and not on the API yet (sent, not confirmed in time): read it again every 5 s until it shows.
  const waiting = proposed !== null && data !== null && !data.launch
  useEffect(() => {
    // The totals, the pledge count and the time left move while it funds; afterwards only the clock does.
    const t = setInterval(() => (funding || waiting ? void read() : setNow(nowSec())), waiting ? 5_000 : funding ? 15_000 : 30_000)
    return () => clearInterval(t)
  }, [funding, waiting, read])

  const launch = data?.launch ?? null
  usePageTitle(launch?.metadata?.question)
  useEffect(() => {
    if (!launch) return
    let live = true
    void Promise.all([readLaunchHashOnChain(launch.address), readVenueRules().catch(() => null)]).then(([hash, r]) => {
      if (!live) return
      setLock(checkLaunchRulesLock(launch.metadata, hash, launch.market_id))
      setRules(r)
    })
    return () => {
      live = false
    }
  }, [launch?.address, launch?.metadata_hash]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex min-h-screen flex-col bg-surface-950">
      <DashboardHeader />
      <main className="flex-1 pt-20">
        <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
          <button type="button" onClick={() => navigate('/dashboard')} className="mb-6 flex items-center gap-2 text-surface-400 transition-colors hover:text-white">
            <ArrowLeft aria-hidden className="h-4 w-4" />
            <span>Back to Markets</span>
          </button>
          {data === null ? (
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-3" aria-busy="true">
              <div className="glass-card space-y-4 p-6 lg:col-span-2">
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
              <div className="glass-card space-y-4 p-6">
                <Skeleton className="h-6 w-1/2" />
                <Skeleton className="h-32 w-full" />
              </div>
            </div>
          ) : launch ? (
            <>
              {proposed && <ProposedBanner proposed={proposed} landed onClose={() => setProposed(null)} />}
              <LaunchView launch={launch} now={now} lock={lock} rules={rules} onChanged={() => void read()} />
            </>
          ) : proposed ? (
            <div className="mx-auto max-w-xl">
              <ProposedBanner proposed={proposed} landed={false} />
            </div>
          ) : (
            <div className="glass-card mx-auto max-w-xl p-8 text-center" data-testid="launch-missing">
              <h1 className="text-lg font-semibold text-white">{data.error ? 'Could not read this launch' : 'No launch here'}</h1>
              <p className="mt-2 text-sm text-surface-400">
                {data.error
                  ? `${data.error} Try again in a moment.`
                  : isMockData()
                    ? 'Launches are not in the demo pool.'
                    : `There is no launch for market ${marketId}. It may have been mistyped, or not proposed yet.`}
              </p>
              <Link to="/dashboard" className="mt-4 inline-block text-sm text-brand-400 hover:text-brand-300">Back to Markets</Link>
            </div>
          )}
        </div>
      </main>
      <Footer />
    </div>
  )
}
