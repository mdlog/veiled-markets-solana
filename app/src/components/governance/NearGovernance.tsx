// The governance page: how a venue market's result is decided, which markets are being resolved now, the
// resolution committee's desk (FEATURES.committee) and the settings the venue runs with. Everything shown is read
// from the chain (the venue's VenueConfig, Market and Committee accounts). Proposals and resolver staking belong to
// the Aleo product and have no panel here.
//
// NEAR-origin: the NEAR governance page; on Solana the votes, disputes and committee votes are public instructions
// the wallet signs (lib/solana/venue-public.ts, through the executor).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, ArrowRight, ArrowUpRight, Coins, Gavel, Loader2, Scale, ShieldAlert, Vote, type LucideIcon } from 'lucide-react'
import { decodeMetadata, getNearHeight, listNearMarkets, type NearConfig, type NearMarket } from '@/lib/solana/chain'
import { getGovernanceValues, getNearConfig, getResolverRewardBps } from '@/lib/solana/near-config'
import { accountUrl, FEATURES, TOKEN_SYMBOL, VEILED_CONTRACT } from '@/lib/solana/config'
import { VENUE_PROGRAM_ID } from '@veiled/sdk/constants'
import { isVenueId, readVenueCommittee, readVenueCommitteeVote, readVenueMarket } from '@/lib/solana/venue'
import type { VenueCommittee } from '@/lib/solana/venue-accounts'
import { useAleoTransaction } from '@/hooks/useAleoTransaction'
import { useWalletStore } from '@/lib/store'
import {
  formatWindow,
  microToUnits,
  percentOfBps,
  resolutionCounts,
  resolutionStage,
  stageSummary,
  type ResolutionStage,
} from '@/lib/solana/governance'
import { useMarketPath } from '@/lib/solana/market-tx'
import { MyVenueVotes } from './MyVenueVotes'
import { cn } from '@/lib/utils'

const card = 'rounded-2xl border border-white/[0.06] bg-surface-900/40'
const sectionTitle = 'font-display text-[1.375rem] leading-tight tracking-tight text-white'

const tokens = microToUnits

/** The venue's markets only: a pm-AMM market (keyed by its address) is settled by its authority, never by votes. */
const venueMarkets = (markets: NearMarket[]) => markets.filter((m) => isVenueId(m.id))

/** How often the markets and the contract's clock are read again, so stages move without a reload. */
const REFRESH_MS = 20_000

export function NearGovernance() {
  const [config, setConfig] = useState<NearConfig | null>(null)
  const [paused, setPaused] = useState<boolean | null>(null)
  const [rewardBps, setRewardBps] = useState<number | null>(null)
  const [chain, setChain] = useState<{ markets: NearMarket[]; height: bigint } | null>(null)
  // A failed read of devnet (the RPC or the API), shown instead of empty or zero values; the page keeps retrying.
  const [readError, setReadError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    // Settings and markets are read together each time (the settings reads are cached), so one failed read shows the
    // error and the next good round clears it.
    const load = async () => {
      const [c, g, r, m, h] = await Promise.allSettled([getNearConfig(), getGovernanceValues(), getResolverRewardBps(), listNearMarkets(), getNearHeight()])
      if (!alive) return
      if (c.status === 'fulfilled') setConfig(c.value)
      if (g.status === 'fulfilled') setPaused(g.value.paused)
      if (r.status === 'fulfilled') setRewardBps(r.value)
      if (m.status === 'fulfilled' && h.status === 'fulfilled') setChain({ markets: venueMarkets(m.value), height: h.value })
      const failed = [c, g, r, m, h].find((x): x is PromiseRejectedResult => x.status === 'rejected')
      setReadError(failed ? (failed.reason instanceof Error ? failed.reason.message : String(failed.reason)) : null)
    }
    void load()
    const timer = window.setInterval(() => !document.hidden && void load(), REFRESH_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  const counts = useMemo(() => resolutionCounts(chain?.markets ?? [], chain?.height ?? 0n), [chain])

  return (
    <div className="mx-auto max-w-[1200px] space-y-12 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-[2rem] leading-[1.15] tracking-tight text-white">Governance</h1>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-surface-400">
            How a market's result is decided, which markets are being resolved now, and the settings the venue runs
            with. Votes, disputes and committee votes are public and signed by your wallet; trading stays private.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {paused !== null && (
            <span
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium',
                paused ? 'border-no-500/30 bg-no-500/10 text-no-300' : 'border-yes-500/25 bg-yes-500/10 text-yes-300',
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', paused ? 'bg-no-400' : 'bg-yes-400')} />
              {paused ? 'Trading paused' : 'Trading open'}
            </span>
          )}
          <a
            href={accountUrl(VENUE_PROGRAM_ID)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] px-3 py-1.5 font-mono text-xs text-surface-300 transition-colors hover:border-white/20 hover:text-white"
          >
            <span className="font-sans text-surface-500">veiled_venue</span> {VENUE_PROGRAM_ID}
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            <span className="sr-only">(opens Solana Explorer in a new tab)</span>
          </a>
        </div>
      </header>

      {readError && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-no-500/20 bg-no-500/10 p-4">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-no-400" />
          <p className="text-sm text-no-300">
            Devnet could not be read just now, so some values below are missing ({readError}). This page tries again
            every {REFRESH_MS / 1000} seconds.
          </p>
        </div>
      )}

      <section aria-labelledby="gov-now">
        <h2 id="gov-now" className="sr-only">
          Markets by stage of resolution
        </h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Count value={counts.awaitingVote} label="Awaiting a vote" hint="Trading closed, no vote yet" />
          <Count value={counts.voting} label="Vote open" hint="Bonded votes are being cast" />
          <Count value={counts.disputeWindow} label="Open to dispute" hint="A result is voted, not final" />
          <Count value={counts.disputed} label="In dispute" hint="The committee decides" alert={counts.disputed > 0} />
          <Count value={counts.resolved} label="Resolved" hint="Result final, winners redeem" className="col-span-2 sm:col-span-1" />
        </dl>
      </section>

      <section aria-labelledby="gov-flow">
        <h2 id="gov-flow" className={sectionTitle}>
          How a market is resolved
        </h2>
        <ol className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <Step n={1} icon={Vote} title="Vote">
            When trading closes, anyone can vote for an outcome from their wallet by posting a public bond of{' '}
            <V>{config ? `${tokens(config.vote_bond)} USDC` : null}</V>, or{' '}
            <V>{config?.bond_floor_bps !== undefined ? percentOfBps(config.bond_floor_bps) : null}</V> of the market's
            collateral when that is more. Voting stays open for{' '}
            <V>{config ? formatWindow(config.vote_window) : null}</V> and needs at least{' '}
            <V>{config ? `${config.min_voters} ${config.min_voters === 1 ? 'voter' : 'voters'}` : null}</V>. The outcome
            with the most bonded USDC leads; a tie goes to the committee. Every bond on the winning outcome shares, by
            bond, <V>{rewardBps !== null ? percentOfBps(rewardBps) : null}</V> of the market's protocol fees as the
            resolver reward.
            {FEATURES.evidence && (
              <>
                {' '}The AI resolver votes like anyone else, with a bond: after the close it reads the resolution source,
                and the revealed evidence on a market with an evidence pot, votes only when it is at least 90% sure, and
                links a public receipt of its reasoning. It counts as one of the voters and can be disputed and lose its
                bond. On devnet the team&apos;s three voter keys, which the operator holds, add the votes a market still
                needs only when a second reading of the rules and source agrees with the AI.
              </>
            )}
          </Step>
          <Step n={2} icon={ShieldAlert} title="Dispute window">
            For <V>{config ? formatWindow(config.dispute_window) : null}</V> the leading outcome can be challenged in
            favour of another, with a bond of at least{' '}
            <V>{config ? `${config.dispute_bond_multiplier}×` : null}</V> everything bonded in the vote. With no
            challenge, the result is final when the window ends: nobody has to confirm it.
          </Step>
          <Step n={3} icon={Scale} title="Committee">
            A disputed market goes to the committee: anyone can send it, and it goes by itself{' '}
            <V>{config ? formatWindow(config.disputed_timeout) : null}</V> after the dispute. A tied vote goes there
            directly. An outcome with <V>{config ? `${config.committee_quorum} committee votes` : null}</V> and no tie
            settles it, with no further call. If the committee has not decided{' '}
            <V>{config ? formatWindow(config.disputed_timeout) : null}</V> after the market reached it, the market is
            cancelled and every position and bond is refunded.
          </Step>
          <Step n={4} icon={Coins} title="Payout">
            Winners redeem their shares privately; the first redeem also records the result on chain. Voters and a
            disputer on the winning outcome take back their bond plus a share of the losing bonds, in proportion to
            their bond, and the resolver also claims its reward. Bonds on a losing outcome are lost; they go to the
            protocol fee pot only if nobody bonded the winning outcome. Liquidity and creator fees can be withdrawn{' '}
            {config && config.winner_claim_priority > 0 ? (
              <>
                <V>{formatWindow(config.winner_claim_priority)}</V> after the result is final.
              </>
            ) : (
              'as soon as the result is final.'
            )}
          </Step>
        </ol>
      </section>

      <section aria-labelledby="gov-disputes">
        <h2 id="gov-disputes" className={sectionTitle}>
          Markets in resolution
        </h2>
        <ResolutionList chain={chain} config={config} />
      </section>

      <section aria-labelledby="gov-mine">
        <h2 id="gov-mine" className={sectionTitle}>
          Your votes and bonds
        </h2>
        <MyVenueVotes />
      </section>

      {FEATURES.committee && (
        <section aria-labelledby="gov-committee">
          <h2 id="gov-committee" className={sectionTitle}>
            Committee
          </h2>
          <CommitteeDesk chain={chain} onChange={() => void Promise.all([listNearMarkets(), getNearHeight()]).then(([markets, height]) => setChain({ markets: venueMarkets(markets), height }))} />
        </section>
      )}

      <section aria-labelledby="gov-settings">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
          <h2 id="gov-settings" className={sectionTitle}>
            Contract settings
          </h2>
          <p className="text-xs text-surface-500">Read from the venue's config. Only its admin can change them, after a public delay (10 min on devnet, 72 h on mainnet); the committee is set without a delay.</p>
        </div>
        <div className="mt-5 grid gap-3 lg:grid-cols-3">
          <Settings
            title="Fees"
            rows={[
              ['Protocol fee', config && percentOfBps(config.protocol_fee_bps)],
              ['Creator fee', config && percentOfBps(config.creator_fee_bps)],
              ['Liquidity provider fee, on sells', config && percentOfBps(config.lp_fee_bps)],
            ]}
          />
          <Settings
            title="Limits"
            rows={[
              ['Smallest trade', config && `${tokens(config.min_trade)} USDC`],
              ['Smallest market liquidity', config && `${tokens(config.min_liquidity)} USDC`],
              ['Vote bond', config && `${tokens(config.vote_bond)} USDC${config.bond_floor_bps ? `, at least ${percentOfBps(config.bond_floor_bps)} of collateral` : ''}`],
              ['Dispute bond', config && `${config.dispute_bond_multiplier}× the vote's bonds`],
            ]}
          />
          <Settings
            title="Resolution"
            rows={[
              ['Vote window', config && formatWindow(config.vote_window)],
              ['Voters needed', config && String(config.min_voters)],
              ['Dispute window', config && formatWindow(config.dispute_window)],
              ['Committee votes needed', config && String(config.committee_quorum)],
              ['Dispute time limit', config && formatWindow(config.disputed_timeout)],
              ['Winners-first window', config && (config.winner_claim_priority > 0 ? formatWindow(config.winner_claim_priority) : 'none')],
              ['Resolver reward', rewardBps !== null ? `${percentOfBps(rewardBps)} of protocol fees` : null],
            ]}
          />
        </div>
      </section>

      <p className="border-t border-white/[0.06] pt-6 text-xs leading-relaxed text-surface-500">
        Veiled on Solana has no governance proposals or resolver staking. The settings above are devnet's: the
        windows are short, so a market nobody disputes resolves{' '}
        {config ? formatWindow(config.vote_window + config.dispute_window) : 'soon'} after its first vote, once{' '}
        {config ? config.min_voters : 'enough'} voters have voted in the vote window.
      </p>
    </div>
  )
}

const STAGE: Record<ResolutionStage, { label: string; tone: string; order: number }> = {
  committee: { label: 'With the committee', tone: 'border-purple-400/30 bg-purple-400/10 text-purple-200', order: 0 },
  disputed: { label: 'In dispute', tone: 'border-no-500/30 bg-no-500/10 text-no-300', order: 1 },
  dispute_window: { label: 'Open to dispute', tone: 'border-amber-400/30 bg-amber-400/10 text-amber-200', order: 2 },
  voting: { label: 'Vote open', tone: 'border-brand-400/30 bg-brand-400/10 text-brand-200', order: 3 },
  awaiting_vote: { label: 'Awaiting a vote', tone: 'border-white/10 bg-white/[0.04] text-surface-200', order: 4 },
  resolved: { label: 'Resolved', tone: 'border-yes-500/25 bg-yes-500/10 text-yes-300', order: 5 },
  cancelled: { label: 'Cancelled', tone: 'border-white/10 bg-white/[0.04] text-surface-400', order: 6 },
}
const SETTLED: ResolutionStage[] = ['resolved', 'cancelled']

type ListFilter = 'active' | 'settled' | 'all'

/** Every market that has left trading, with its stage and what can happen to it next. Actions are on its page. */
function ResolutionList({ chain, config }: { chain: { markets: NearMarket[]; height: bigint } | null; config: NearConfig | null }) {
  const [filter, setFilter] = useState<ListFilter>('active')
  const marketHref = useMarketPath()

  const rows = useMemo(() => {
    if (!chain) return []
    return chain.markets
      .map((market) => ({ market, stage: resolutionStage(market, chain.height) }))
      .filter((row): row is { market: NearMarket; stage: ResolutionStage } => row.stage !== null)
      .sort((a, b) => STAGE[a.stage].order - STAGE[b.stage].order || Number(b.market.id) - Number(a.market.id))
  }, [chain])

  const active = rows.filter((r) => !SETTLED.includes(r.stage))
  const settled = rows.filter((r) => SETTLED.includes(r.stage))
  const shown = filter === 'active' ? active : filter === 'settled' ? settled : rows
  const filters: Array<{ key: ListFilter; label: string; count: number }> = [
    { key: 'active', label: 'In progress', count: active.length },
    { key: 'settled', label: 'Settled', count: settled.length },
    { key: 'all', label: 'All', count: rows.length },
  ]

  return (
    <div className={cn(card, 'mt-5')}>
      <div className="flex flex-col gap-3 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="text-sm text-surface-400">
          Markets that have closed, with what can happen to each next. Voting and disputing are done on the market's
          own page.
        </p>
        <div role="group" aria-label="Which markets to list" className="inline-flex shrink-0 gap-1 rounded-xl border border-white/[0.06] bg-white/[0.02] p-1">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                filter === f.key ? 'bg-brand-500/15 text-brand-200' : 'text-surface-400 hover:bg-white/[0.04] hover:text-white',
              )}
            >
              {f.label}
              <span className="tabular-nums text-surface-500">{f.count}</span>
            </button>
          ))}
        </div>
      </div>

      {!chain ? (
        <div className="space-y-3 p-4 sm:p-6" aria-busy="true" aria-label="Loading markets">
          {[0, 1].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-white/[0.03]" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="px-6 py-12 text-center text-sm text-surface-500">
          {filter === 'settled'
            ? 'No market has been resolved or cancelled yet.'
            : filter === 'all'
              ? 'No market has closed yet.'
              : 'No market is being resolved right now. A market appears here as soon as its trading closes.'}
        </p>
      ) : (
        <ul className="divide-y divide-white/[0.05]">
          {shown.map(({ market, stage }) => {
            const meta = decodeMetadata(market.metadata)
            const label = (outcome: number) =>
              meta.outcomeLabels?.[outcome - 1] ?? (market.num_outcomes === 2 ? ['Yes', 'No'][outcome - 1] : undefined) ?? `Outcome ${outcome}`
            return (
              <li key={market.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6 sm:px-6 sm:py-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', STAGE[stage].tone)}>
                      {STAGE[stage].label}
                    </span>
                    <span className="font-mono text-xs text-surface-500">
                      #{market.id} · {TOKEN_SYMBOL[market.token_type] ?? 'USDC'}
                    </span>
                  </div>
                  <p className="mt-2 text-[15px] font-medium leading-snug text-white">{meta.question ?? `Market #${market.id}`}</p>
                  <p className="mt-1 text-sm leading-relaxed text-surface-400">
                    {stageSummary(market, chain.height, { quorum: config?.committee_quorum ?? 0, timeout: config?.disputed_timeout, label })}
                  </p>
                </div>
                <Link
                  to={marketHref(market.id)}
                  className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-white/[0.08] px-3 py-2 text-xs font-medium text-surface-200 transition-colors hover:border-white/20 hover:text-white"
                >
                  Open market
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** A value read from the contract, inside a sentence; a dash until it has loaded. */
function V({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap font-medium text-white tabular-nums">{children ?? '—'}</span>
}

function Count({
  value,
  label,
  hint,
  alert = false,
  className,
}: {
  value: number
  label: string
  hint: string
  alert?: boolean
  className?: string
}) {
  return (
    <div className={cn(card, 'flex flex-col-reverse justify-end gap-1 p-4 sm:p-5', alert && 'border-no-500/30 bg-no-500/[0.05]', className)}>
      <dt>
        <span className="block text-sm font-medium text-surface-200">{label}</span>
        <span className="mt-0.5 block text-xs text-surface-400">{hint}</span>
      </dt>
      <dd className={cn('font-display text-[2rem] leading-none tabular-nums', alert ? 'text-no-300' : 'text-white')}>{value}</dd>
    </div>
  )
}

function Step({ n, icon: Icon, title, children }: { n: number; icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <li className={cn(card, 'p-5')}>
      <div className="flex items-center justify-between">
        <span className="flex h-9 w-9 items-center justify-center rounded-full border border-brand-400/30 bg-brand-400/[0.08] text-brand-300">
          <Icon className="h-[18px] w-[18px]" aria-hidden />
        </span>
        <span className="font-mono text-xs text-surface-500">Step {n}</span>
      </div>
      <h3 className="mt-4 text-base font-semibold text-white">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-surface-400">{children}</p>
    </li>
  )
}

function Settings({ title, rows }: { title: string; rows: Array<[string, string | null | false]> }) {
  return (
    <div className={cn(card, 'p-5')}>
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      <dl className="mt-3 divide-y divide-white/[0.05]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-sm text-surface-400">{label}</dt>
            <dd className="text-right text-sm font-medium text-white tabular-nums">{value || '—'}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/**
 * The committee's desk: disputed markets, sending one to the committee (anyone), the members' votes (public, signed by
 * the member's wallet), counting them once the quorum is reached (anyone) and closing a member's vote afterwards.
 */
function CommitteeDesk({ chain, onChange }: { chain: { markets: NearMarket[]; height: bigint } | null; onChange: () => void }) {
  const { wallet } = useWalletStore()
  const { executeTransaction } = useAleoTransaction()
  const [committee, setCommittee] = useState<VenueCommittee | null | undefined>(undefined)
  const [readError, setReadError] = useState<string | null>(null)
  const [myVotes, setMyVotes] = useState<Record<string, number | null>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const disputed = useMemo(() => (chain?.markets ?? []).filter((m) => m.status === 7 || (m.dispute && m.escalation_tier >= 2)), [chain])
  const member = !!wallet.address && !!committee?.members.includes(wallet.address)

  useEffect(() => {
    let alive = true
    readVenueCommittee()
      .then((c) => { if (alive) { setCommittee(c); setReadError(null) } })
      .catch((e: unknown) => { if (alive) { setCommittee(undefined); setReadError(e instanceof Error ? e.message : String(e)) } })
    return () => { alive = false }
  }, [wallet.address, done])

  useEffect(() => {
    if (!member || !wallet.address) { setMyVotes({}); return }
    let alive = true
    void Promise.all(
      disputed.map(async (m) => {
        const d = await readVenueMarket(m.id).catch(() => null)
        return [m.id, d ? await readVenueCommitteeVote(d.market, wallet.address!).catch(() => null) : null] as const
      }),
    ).then((rows) => alive && setMyVotes(Object.fromEntries(rows)))
    return () => { alive = false }
  }, [member, wallet.address, disputed, done])

  const run = async (key: string, fn: string, marketId: string, outcome?: number) => {
    setBusy(key)
    setError(null)
    setDone(null)
    try {
      if (!wallet.connected) throw new Error('Connect your wallet first: committee actions are signed by your wallet.')
      const result = await executeTransaction({ program: VEILED_CONTRACT, function: fn, inputs: [`${marketId}field`, ...(outcome ? [`${outcome}u8`] : [])], fee: 1.5 })
      if (!result?.transactionId) throw new Error('No transaction ID returned from wallet')
      setDone(result.transactionId)
      onChange()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'The committee action failed')
    } finally {
      setBusy(null)
    }
  }

  const button = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50'

  return (
    <div className={cn(card, 'mt-5')} data-testid="committee-desk">
      <div className="border-b border-white/[0.06] p-4 sm:px-6">
        <p className="text-sm text-surface-400">
          {readError
            ? `The committee could not be read from devnet right now (${readError}). Reload in a moment.`
            : committee === undefined
            ? 'Reading the committee...'
            : committee === null
              ? 'The venue has no resolution committee yet.'
              : `${committee.members.length} members, ${committee.quorum} votes decide. On devnet the operator holds every key (${committee.members.map((m) => `${m.slice(0, 8)}…`).join(', ')}), so the operator decides disputes. `}
          {committee && (member ? 'Your wallet is a member: your committee votes are public and signed by it.' : 'Only members vote; anyone can send a dispute to the committee or count its votes.')}
        </p>
      </div>
      {error && (
        <div className="m-4 flex items-start gap-3 rounded-xl border border-no-500/20 bg-no-500/10 p-4 sm:mx-6">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-no-400" />
          <div className="flex-1">
            <p className="text-sm font-medium text-no-400">Action Failed</p>
            <p className="mt-1 text-sm text-surface-400">{error}</p>
          </div>
        </div>
      )}
      {done && <p className="mx-4 mt-4 font-mono text-xs text-yes-300 sm:mx-6">Signed: {done.slice(0, 20)}...</p>}
      {!chain ? (
        <div className="h-16 animate-pulse rounded-xl bg-white/[0.03] m-4" aria-busy="true" />
      ) : disputed.length === 0 ? (
        <p className="px-6 py-10 text-center text-sm text-surface-500">No market is in dispute right now.</p>
      ) : (
        <ul className="divide-y divide-white/[0.05]">
          {disputed.map((m) => {
            const meta = decodeMetadata(m.metadata)
            const label = (o: number) => meta.outcomeLabels?.[o - 1] ?? `Outcome ${o}`
            const atCommittee = m.escalation_tier >= 2
            const mine = myVotes[m.id]
            return (
              <li key={m.id} className="flex flex-col gap-3 p-4 sm:px-6 sm:py-5" data-testid={`committee-market-${m.id}`}>
                <p className="text-[15px] font-medium leading-snug text-white">{meta.question ?? `Market #${m.id}`}</p>
                <p className="text-sm text-surface-400">
                  Voted {m.dispute ? label(m.dispute.original_outcome) : '—'}, disputed for {m.dispute ? label(m.dispute.proposed_outcome) : '—'}.
                  {m.committee_finalized ? ` The committee decided ${label(m.committee_outcome)}.` : atCommittee ? ' With the committee.' : ' Not yet sent to the committee.'}
                  {mine ? ` Your vote: ${label(mine)}.` : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  {!atCommittee && (
                    <button type="button" disabled={busy !== null} onClick={() => run(`esc-${m.id}`, 'initiate_escalation', m.id)} className={cn(button, 'border-purple-400/30 text-purple-200 hover:bg-purple-400/10')}>
                      {busy === `esc-${m.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scale className="h-3.5 w-3.5" />}
                      Send to committee
                    </button>
                  )}
                  {atCommittee && !m.committee_finalized && member && !mine &&
                    Array.from({ length: m.num_outcomes }, (_, i) => i + 1).map((o) => (
                      <button key={o} type="button" disabled={busy !== null} onClick={() => run(`vote-${m.id}-${o}`, 'committee_vote_resolve', m.id, o)} className={cn(button, 'border-brand-400/30 text-brand-200 hover:bg-brand-400/10')}>
                        {busy === `vote-${m.id}-${o}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Gavel className="h-3.5 w-3.5" />}
                        Vote {label(o)}
                      </button>
                    ))}
                  {atCommittee && !m.committee_finalized && (
                    <button type="button" disabled={busy !== null} onClick={() => run(`fin-${m.id}`, 'finalize_committee_vote', m.id)} className={cn(button, 'border-white/[0.1] text-surface-200 hover:border-white/20')}>
                      {busy === `fin-${m.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Vote className="h-3.5 w-3.5" />}
                      Count committee votes
                    </button>
                  )}
                  {m.committee_finalized && member && mine && (
                    <button type="button" disabled={busy !== null} onClick={() => run(`close-${m.id}`, 'close_committee_vote', m.id)} className={cn(button, 'border-white/[0.1] text-surface-200 hover:border-white/20')}>
                      {busy === `close-${m.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Coins className="h-3.5 w-3.5" />}
                      Close my committee vote
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
