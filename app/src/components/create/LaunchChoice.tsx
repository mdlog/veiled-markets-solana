// The liquidity step's choice (LAUNCH-DESIGN §1 step 1): fund the market yourself, as before, or launch it with the
// crowd, which replaces the liquidity with a funding target and a funding window. Offered for Yes/No markets only;
// the page keeps the liquidity input for "Fund it yourself".
import { Coins, DollarSign, Rocket } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import {
  FUNDING_PRESETS, fundingEnds, fundingWindowSec, minTarget, usdcText, type CrowdTerms, type FundingPreset, type LaunchMode,
} from '@/lib/create/crowd-launch'
import { cn } from '@/lib/utils'

const MODES: { mode: LaunchMode; icon: LucideIcon; title: string; body: string }[] = [
  {
    mode: 'fund',
    icon: Coins,
    title: 'Fund it yourself',
    body: 'The market opens now at even odds, with your liquidity in its pool.',
  },
  {
    mode: 'crowd',
    icon: Rocket,
    title: 'Launch with the crowd',
    body: 'The market opens only once pledges reach the target, at the odds they imply, and pledgers can withdraw until then. No liquidity or creation fee from you: the relayer pays the account rent.',
  },
]

const when = (t: number) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** "Fund it yourself" or "Launch with the crowd", as two radio cards. */
export function LaunchModeChoice({ mode, onMode }: { mode: LaunchMode; onMode(m: LaunchMode): void }) {
  return (
    <fieldset data-testid="launch-mode">
      <legend className="text-sm font-medium text-white mb-3">How the market opens</legend>
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup">
        {MODES.map((m) => {
          const on = mode === m.mode
          return (
            <label
              key={m.mode}
              className={cn(
                'relative flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-all focus-within:ring-2 focus-within:ring-brand-400/40',
                on ? 'bg-brand-400/[0.08] border-brand-400/[0.35]' : 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.04] hover:border-white/[0.1]',
              )}
            >
              <input
                type="radio"
                name="launch-mode"
                value={m.mode}
                checked={on}
                onChange={() => onMode(m.mode)}
                className="sr-only"
              />
              <span
                aria-hidden
                className={cn(
                  'w-9 h-9 rounded-lg border flex items-center justify-center flex-shrink-0',
                  on ? 'bg-brand-400/[0.12] border-brand-400/[0.25]' : 'bg-white/[0.03] border-white/[0.06]',
                )}
              >
                <m.icon className={cn('w-4 h-4', on ? 'text-brand-400' : 'text-surface-400')} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className={cn('text-sm font-semibold', on ? 'text-brand-300' : 'text-white')}>{m.title}</span>
                  <span
                    aria-hidden
                    className={cn('w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0', on ? 'border-brand-400' : 'border-surface-500')}
                  >
                    {on && <span className="w-1.5 h-1.5 rounded-full bg-brand-400" />}
                  </span>
                </span>
                <span className="block text-xs text-surface-400 mt-1 leading-relaxed">{m.body}</span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * The crowd launch's terms: the funding target (USDC, at least the program's minimum for the live creation fee) and
 * the funding window (presets, or a custom 1 hour to 14 days), with when funding would end and the earliest betting
 * deadline that leaves trading its hour. `termsError` and `closeError` are shown inline.
 */
export function CrowdTermsFields({
  terms, onTerms, creationFee, termsError, closeError, now,
}: {
  terms: CrowdTerms
  onTerms(t: Partial<CrowdTerms>): void
  creationFee: bigint
  termsError: string | null
  closeError: string | null
  now: number
}) {
  const min = minTarget(creationFee)
  const sec = fundingWindowSec(terms)
  const ends = sec !== null && !termsError ? fundingEnds(now, sec) : null
  return (
    <div className="space-y-5" data-testid="crowd-terms">
      <div>
        <label htmlFor="cm-target" className="text-sm font-medium text-white mb-2 block">Funding target (USDC) *</label>
        <div className="relative">
          <DollarSign aria-hidden className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-surface-500" />
          <input
            id="cm-target"
            type="number"
            inputMode="decimal"
            min={Number(min) / 1e6}
            step="any"
            value={terms.target}
            onChange={(e) => onTerms({ target: e.target.value })}
            className="input-field pl-10 text-lg font-semibold w-full"
            aria-describedby="cm-target-help"
          />
        </div>
        <p id="cm-target-help" className="text-2xs text-surface-500 mt-2">
          Pledges on Yes and No together. At least {usdcText(min)} USDC; each side needs 5% of the pledges for the market to open.
        </p>
      </div>

      <div>
        <span id="cm-window-label" className="text-sm font-medium text-white mb-2 block">Funding window *</span>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="cm-window-label">
          {[...FUNDING_PRESETS.map((p) => ({ id: p.id as FundingPreset, label: p.label })), { id: 'custom' as FundingPreset, label: 'Custom' }].map((p) => {
            const on = terms.window === p.id
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onTerms({ window: p.id })}
                className={cn(
                  'px-3.5 py-2 rounded-lg text-xs font-medium border transition-all',
                  on ? 'bg-brand-400/[0.12] text-brand-400 border-brand-400/[0.25]' : 'bg-white/[0.02] text-surface-400 border-white/[0.06] hover:bg-white/[0.04]',
                )}
              >
                {p.label}
              </button>
            )
          })}
        </div>
        {terms.window === 'custom' && (
          <div className="mt-3 flex items-center gap-2 max-w-xs">
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              aria-label="Custom funding window"
              value={terms.customValue}
              onChange={(e) => onTerms({ customValue: e.target.value })}
              className="input-field flex-1 min-w-0"
            />
            <select
              aria-label="Custom funding window unit"
              value={terms.customUnit}
              onChange={(e) => onTerms({ customUnit: e.target.value === 'hours' ? 'hours' : 'days' })}
              className="input-field w-28"
            >
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
        )}
        <p className="text-2xs text-surface-500 mt-2">
          1 hour to 14 days. If the target is not reached in time, the market never opens and every pledger withdraws in full.
          {ends !== null && <> Funding ends around {when(ends)}.</>}
        </p>
      </div>

      {(termsError || closeError) && (
        <p className="text-xs text-no-400" role="alert" data-testid="crowd-error">{termsError ?? closeError}</p>
      )}
    </div>
  )
}
