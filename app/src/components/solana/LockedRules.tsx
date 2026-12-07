// The "rules locked" card of a venue market (lib/solana/rules-lock.ts): before a trade, the trader's browser hashes the
// rules the page shows and compares them with the hash on the Market account (read from the Solana RPC) and with the
// market id; the card then states who settles the market and when. `compact` is the trade panel's version (one line,
// the rest behind a disclosure); the Rules tab shows it open. A market whose metadata passed the market standards check
// says so in one quiet line, and one without metadata (unlisted, opened by direct link) says it was not checked.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, Shield, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { VenueMarketDetailResponse } from '@veiled/sdk/api/types'
import { cn } from '@/lib/utils'
import { aiResolverModel } from '@/lib/create/market-ai-client'
import { checkedDate, isUnlisted, standardsOf } from '@/lib/market-standards'
import { readEvidence } from '@/lib/solana/evidence'
import { explorerAddress } from '@/lib/solana/explorer'
import { isMockData } from '@/lib/solana/mode'
import { checkRulesLock, readMetadataHashOnChain, resolutionSchedule, type RulesLock } from '@/lib/solana/rules-lock'
import { readVenueMarket, readVenueRules, type VenueParams } from '@/lib/solana/venue'

interface Loaded {
  market: VenueMarketDetailResponse
  lock: RulesLock
  rules: VenueParams | null
  model: string | null
  hasPot: boolean
}

const when = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
const short = (h: string | null) => (h ? `${h.slice(0, 12)}…` : 'unread')

const LOOK = {
  locked: { Icon: ShieldCheck, title: 'Rules locked on chain', tone: 'border-yes-400/20 bg-yes-400/[0.04]', icon: 'text-yes-400' },
  mismatch: { Icon: ShieldAlert, title: 'Rules do not match the chain', tone: 'border-no-400/30 bg-no-400/[0.06]', icon: 'text-no-400' },
  unchecked: { Icon: Shield, title: 'Rules not checked', tone: 'border-white/[0.06] bg-white/[0.02]', icon: 'text-surface-400' },
} as const

export function LockedRules({ marketId, compact = false }: { marketId: string; compact?: boolean }) {
  const [data, setData] = useState<Loaded | null>(null)

  useEffect(() => {
    let live = true
    void (async () => {
      const market = await readVenueMarket(marketId).catch(() => null)
      if (!market) return
      const [onChain, rules, model, evidence] = await Promise.all([
        readMetadataHashOnChain(market.market),
        readVenueRules().catch(() => null),
        isMockData() ? Promise.resolve('demo') : aiResolverModel(),
        readEvidence(marketId).catch(() => null),
      ])
      if (live) setData({ market, lock: checkRulesLock(market.metadata, onChain, marketId), rules, model, hasPot: !!evidence?.pot })
    })()
    return () => { live = false }
  }, [marketId])

  if (!data) return null
  const { market, lock, rules, model, hasPot } = data
  const look = LOOK[lock.state]
  // Markets whose metadata passed the market standards check before it was stored; nothing for older ones.
  const standards = standardsOf(market)
  // A market opened by direct link that no list offers: created on chain without its text posted to the API.
  const unlisted = isUnlisted(market)
  // services/keeper ai-voter.ts and team-voter.ts: the AI votes on its pots' markets and every listed market (the source
  // alone without a pot); a market without its text in the API gets no AI vote, and so no team votes either.
  const resolver = `The AI resolver${model ? ` (${model})` : ''}`
  const team = ' If the market is still short of 3 voters, the team’s voter keys, which the operator holds, may add votes when a second reading of the rules and source agrees with the AI.'
  const ai = unlisted
    ? 'This market is not listed, so the AI resolver does not vote on it: bonded votes by people decide.'
    : hasPot
      ? `${resolver} casts a bonded vote after the close once it is at least 90% sure, with a public receipt naming the sources it read; anyone can vote against it or dispute it.${team}`
      : `${resolver} casts a bonded vote after the close once it is at least 90% sure, from the resolution source alone (this market has no evidence pot), with a public receipt naming the sources it read; anyone can vote against it or dispute it.${team}`

  return (
    <section
      aria-label="Market rules"
      data-testid="locked-rules"
      data-state={lock.state}
      className={cn('rounded-xl border p-4', look.tone, compact ? 'mb-6' : 'mb-2')}
    >
      <div className="flex items-start gap-3">
        <look.Icon aria-hidden className={cn('mt-0.5 h-5 w-5 flex-shrink-0', look.icon)} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-white">{look.title}</p>
          <p className="mt-1 text-xs text-surface-400">{lock.detail}</p>
          {unlisted && (
            <p className="mt-1 text-xs text-surface-500" data-testid="not-listed">
              Not listed: no market text has been posted for it, so it is not checked against the{' '}
              <Link to="/standards" className="hover:text-surface-300 hover:underline underline-offset-2">market standards</Link>.
            </p>
          )}
          <details className="group mt-2" open={!compact}>
            <summary className="cursor-pointer select-none text-xs text-brand-400 hover:text-brand-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400">
              <span className="group-open:hidden">How this market settles</span>
              <span className="hidden group-open:inline">Hide how it settles</span>
            </summary>
            <div className="mt-3 space-y-3 text-xs">
              <p className="text-surface-300" data-testid="locked-rules-ai">{ai}</p>
              {rules && (
                <ol className="space-y-2">
                  {resolutionSchedule(market, rules).map((r) => (
                    <li key={r.step} className={compact ? 'space-y-0.5' : 'grid grid-cols-[7.5rem_1fr] gap-x-3'}>
                      <span className={cn('text-surface-200', compact && 'block')}>{r.step}</span>
                      <span className={cn('text-surface-400', compact && 'block')}>
                        {r.at !== null && <span className="text-surface-200 tabular-nums">{when(r.at)}. </span>}
                        {r.text}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {market.metadata?.resolutionSource && (
                <p className="text-surface-400">
                  Source:{' '}
                  <a href={market.metadata.resolutionSource} target="_blank" rel="noopener noreferrer" className="break-all text-brand-400 hover:text-brand-300">
                    {market.metadata.resolutionSource}
                  </a>
                </p>
              )}
              {standards.passed && (
                <p className="text-surface-400" data-testid="standards-checked">
                  <Link to="/standards" className="hover:text-surface-200 hover:underline underline-offset-2">Checked against the market standards</Link>
                  {standards.checkedAt !== null && ` on ${checkedDate(standards.checkedAt)}`}.
                </p>
              )}
              <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1 text-surface-400">
                <dt>Hash of these rules</dt>
                <dd className="font-mono text-surface-300">{short(lock.computed)}</dd>
                <dt>Hash on chain</dt>
                <dd className="font-mono text-surface-300">
                  {short(lock.onChain)}{' '}
                  <a href={explorerAddress(market.market)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-sans text-brand-400 hover:text-brand-300">
                    Market account <ExternalLink aria-hidden className="h-3 w-3" />
                  </a>
                </dd>
                <dt>Market id</dt>
                <dd className="text-surface-300">{lock.idMatches ? 'the low 63 bits of the hash, as it should be' : 'does not come from this hash'}</dd>
              </dl>
            </div>
          </details>
        </div>
      </div>
    </section>
  )
}
