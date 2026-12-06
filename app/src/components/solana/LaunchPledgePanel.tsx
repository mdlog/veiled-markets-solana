// The private pledge panel of a crowd-seeded launch (LAUNCH-DESIGN §1, §5): an amount, its Yes/No split (a slider,
// "All Yes", "All No", or auto-tuned to a target opening price), and the preview the SDK twin computes exactly: the
// opening price before → after, the shares and pool slice each part keeps, the 5 % launch fee, and what the pledge
// pays if Yes or No wins with no later pledge or trade. "Pledge privately" runs one private action per side that
// holds anything (a split is two, one after the other). Below it, the connected wallet's own pledges on this launch,
// each withdrawable in full while the launch funds, after its deadline, or once cancelled. The privacy notes of §1
// close the panel: each pledge's side and amount are public, the wallet is not.
import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { EyeOff } from 'lucide-react'
import { claimLaunch, launchHoldings, pledgeLaunch, type PledgeOutcome, type VenueLaunch } from '@/lib/solana/launches'
import { autoYes, launchLabels, launchStanding, pledgePreview, pledgeProblem, sameSizeDeposit, splitPledge, type LaunchSide } from '@/lib/solana/launch'
import type { ActionResult, StepEvent } from '@/lib/solana/engine'
import { explainError, type Explained } from '@/lib/solana/errors'
import { formatBps, formatPct, formatShares, formatUsdc, formatUsdcChange, parseAmount } from '@/lib/solana/format'
import { useFunding } from '@/lib/solana/funding'
import { usePrivateConfig } from '@/lib/solana/mode'
import { relayFeeFor, useRelayerFees } from '@/lib/solana/relayer-fees'
import { useVault } from '@/lib/solana/vault'
import { cn } from '@/lib/utils'
import { FundingNotice } from './FundingNotice'
import { Notice } from './primitives'
import { ProofProgress, tradeSteps, useRun } from './ProofProgress'
import { Receipt } from './Receipt'
import { UnlockGate } from './UnlockGate'

/** A pledge never registers a market: the steps of a trade without the relayer's registration. */
const STEPS = tradeSteps(true)
const QUICK = [5, 10, 25, 50, 100]

type Mode = 'split' | 'auto'

export interface LaunchPledgePanelProps {
  launch: VenueLaunch
  now: number
  /** After a pledge or a withdrawal: the page reads the launch again. */
  onChanged?: () => void
  /** The form's first values (tests and links): the amount in USDC, the Yes share in bps, the auto-tune target in %. */
  initial?: { amount?: string; yesBps?: number; mode?: Mode; target?: string }
}

function Row({ label, children, testId, tone }: { label: React.ReactNode; children: React.ReactNode; testId?: string; tone?: 'yes' | 'no' | 'muted' }) {
  return (
    <div className="flex items-baseline justify-between gap-3" data-testid={testId}>
      <dt className="text-surface-400">{label}</dt>
      <dd className={cn('text-right tabular-nums', tone === 'yes' ? 'text-yes-400' : tone === 'no' ? 'text-no-400' : tone === 'muted' ? 'text-surface-400' : 'text-white')}>{children}</dd>
    </div>
  )
}

function Chip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      data-testid={testId}
      className={cn(
        'rounded-lg px-3 py-1.5 text-xs font-medium transition-all active:scale-95',
        on ? 'border border-brand-400/[0.2] bg-brand-400/[0.12] text-brand-400' : 'bg-white/[0.03] text-surface-400 hover:bg-white/[0.06] hover:text-white',
      )}
    >
      {children}
    </button>
  )
}

/** What a pledge would get, from the twin: before → after, shares, pool slice, the launch fee, and both payouts. */
function Preview({ launch, yes, no, fee }: { launch: VenueLaunch; yes: bigint; no: bigint; fee: bigint }) {
  const labels = launchLabels(launch)
  const p = pledgePreview(BigInt(launch.pledged_yes), BigInt(launch.pledged_no), BigInt(launch.threshold), yes, no)
  const amount = yes + no
  const parts = (yes > 0n ? 1n : 0n) + (no > 0n ? 1n : 0n)
  const gain = (x: bigint | null) => (x === null ? '' : ` (${formatUsdcChange(x - amount, { unit: false })})`)
  return (
    <div data-testid="pledge-preview" className="space-y-3 rounded-xl bg-white/[0.02] p-4 text-sm">
      <dl className="space-y-1.5">
        <Row label="Opening price" testId="preview-price">
          {p.before === null ? '—' : `${labels[0]} ${formatBps(p.before)}`} <span className="text-surface-500">→</span> {p.after === null ? '—' : `${formatBps(p.after)}`}
        </Row>
        {yes > 0n && <Row label={`${labels[0]} part`} tone="yes">{formatUsdc(yes)}</Row>}
        {no > 0n && <Row label={`${labels[1]} part`} tone="no">{formatUsdc(no)}</Row>}
        <Row label="Shares you keep" testId="preview-shares">
          {[yes > 0n && `${formatShares(p.sharesYes)} ${labels[0]}`, no > 0n && `${formatShares(p.sharesNo)} ${labels[1]}`].filter(Boolean).join(' · ')}
        </Row>
        <Row label="Pool slice" testId="preview-lp">{p.lpShare === null ? '—' : formatPct(p.lpShare, 2)}</Row>
        <Row label="Launch fee (5%)" tone="muted">{formatUsdc(p.fee)}</Row>
      </dl>
      <dl className="space-y-1.5 border-t border-white/[0.04] pt-3">
        <Row label={`If ${labels[0]} wins`} testId="preview-if-yes" tone="yes">{p.ifYes === null ? '—' : `${formatUsdc(p.ifYes)}${gain(p.ifYes)}`}</Row>
        <Row label={`If ${labels[1]} wins`} testId="preview-if-no" tone="no">{p.ifNo === null ? '—' : `${formatUsdc(p.ifNo)}${gain(p.ifNo)}`}</Row>
      </dl>
      <dl className="space-y-1.5 border-t border-white/[0.04] pt-3">
        <Row label={parts > 1n ? 'Relayer fees (2 private actions)' : 'Relayer fee'} tone="muted">{formatUsdc(fee * parts)}</Row>
        <Row label="From your private balance" testId="preview-total">{formatUsdc(amount + fee * parts)}</Row>
      </dl>
      <p className="text-xs text-surface-500">
        Payouts assume no later pledge or trade, and come before the exit&apos;s relayer fee. Later pledges move the opening price for everyone.
      </p>
      {p.short !== null && (
        <p className="text-xs text-orange-300" data-testid="preview-short">
          {labels[p.short - 1]} would hold under 5% of the pledges: the launch cannot open until that side gets more.
        </p>
      )}
      {p.reaches && launch.status === 'funding' && !launch.can_graduate && p.short === null && (
        <p className="text-xs text-yes-400" data-testid="preview-reaches">This pledge takes the launch to its threshold: the keeper then opens its market within seconds.</p>
      )}
    </div>
  )
}

/** The receipts of a pledge: one per private action, each naming the relayer, never the wallet. */
function PledgeReceipts({ outcome, labels }: { outcome: PledgeOutcome; labels: [string, string] }) {
  return (
    <div className="space-y-3" data-testid="pledge-receipts">
      {outcome.done.map((d) => (
        <Receipt
          key={d.side}
          result={d.result}
          mine={[
            { label: 'Pledged', value: `${formatUsdc(d.amount)} on ${labels[d.side - 1]}` },
            { label: 'Relayer fee', value: formatUsdc(d.result.fees) },
          ]}
        />
      ))}
    </div>
  )
}

/** The connected wallet's own pledges on this launch, from its notes, with a withdrawal while it can. */
function YourPledges({ launch, now, onChanged }: { launch: VenueLaunch; now: number; onChanged?: () => void }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const fees = useRelayerFees()
  const fee = BigInt(relayFeeFor(fees, 'turbo_claim', cfg?.minFee ?? 0))
  const labels = launchLabels(launch)
  const standing = launchStanding(launch, now)
  const [busy, setBusy] = useState<LaunchSide | null>(null)
  const [step, setStep] = useState<string | null>(null)
  const [done, setDone] = useState<{ side: LaunchSide; units: bigint; result: ActionResult & { fees: bigint } } | null>(null)
  const [error, setError] = useState<Explained | null>(null)
  if (vault.status !== 'ready' || !vault.snapshot) return null
  const held = launchHoldings(vault.snapshot.notes, launch.market_id)
  if (held[0] === 0n && held[1] === 0n && !done) return null
  const withdrawable = standing.state !== 'graduated'
  const withdraw = async (side: LaunchSide) => {
    setBusy(side)
    setError(null)
    setDone(null)
    try {
      const r = await claimLaunch({ launch, action: 'withdraw', side, on: (e: StepEvent) => setStep(e.step) })
      setDone({ side, units: r.units, result: r.result })
      void vault.refresh()
      onChanged?.()
    } catch (e) {
      setError(explainError(e))
    } finally {
      setBusy(null)
      setStep(null)
    }
  }
  return (
    <section aria-labelledby="your-pledges" data-testid="your-pledges" className="space-y-3 border-t border-white/[0.04] pt-5">
      <h3 id="your-pledges" className="text-sm font-semibold text-white">Your pledges</h3>
      <ul className="space-y-2">
        {([1, 2] as const).filter((s) => held[s - 1]! > 0n).map((s) => (
          <li key={s} data-testid="your-pledge" data-side={s} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.02] px-3 py-2.5 text-sm">
            <span className={s === 1 ? 'text-yes-400' : 'text-no-400'}>
              {formatUsdc(held[s - 1]!)} on {labels[s - 1]}
            </span>
            {withdrawable ? (
              <button
                type="button"
                onClick={() => void withdraw(s)}
                disabled={busy !== null}
                className="whitespace-nowrap rounded-lg border border-white/[0.08] px-3 py-1.5 text-xs font-medium text-surface-200 transition-colors hover:bg-white/[0.05] hover:text-white disabled:opacity-60"
              >
                {busy === s ? (step === 'prove' || step === 'witness' || step === 'download' ? 'Proving…' : step === 'relay' || step === 'confirm' ? 'Relaying…' : 'Preparing…') : 'Withdraw'}
              </button>
            ) : (
              <Link to="/portfolio" className="text-xs text-brand-400 hover:text-brand-300">In Portfolio</Link>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-surface-500">
        {withdrawable
          ? `A withdrawal pays the pledge back in full to your private balance, less the relayer fee (${formatUsdc(fee)}).`
          : 'Its market is open: your pledges hold shares and a pool slice, and exit from Portfolio once the market is resolved or cancelled.'}
      </p>
      {done && (
        <Receipt
          result={done.result}
          mine={[
            { label: 'Withdrawn', value: `${formatUsdc(done.units)} from ${labels[done.side - 1]}` },
            { label: 'Into your private balance', value: formatUsdc(done.units - done.result.fees) },
          ]}
        />
      )}
      {error && (
        <Notice tone="error" title={error.title} detail={error.detail}>
          {error.next}
        </Notice>
      )}
    </section>
  )
}

/** The privacy limits of a pledge (§1), in plain words. */
function PrivacyNotes() {
  return (
    <section aria-labelledby="pledge-privacy" className="space-y-2 border-t border-white/[0.04] pt-5 text-xs text-surface-400" data-testid="pledge-privacy">
      <h3 id="pledge-privacy" className="flex items-center gap-1.5 text-sm font-semibold text-white">
        <EyeOff aria-hidden className="h-4 w-4 text-brand-400" />
        What others can see
      </h3>
      <ul className="list-disc space-y-1.5 pl-4">
        <li>Each pledge&apos;s side and amount are public. Your wallet is not: the relayer signs and pays for the transaction.</li>
        <li>A pledge right after a deposit of the same size links the two. Pledging from a balance you already hold, in rounder amounts and later, helps.</li>
        <li>A split is two transactions seconds apart, so it reads as one pledger&apos;s split, still without a wallet.</li>
        <li>Pledges have no slippage: everyone opens at the price the totals imply, so a large late pledge can move it.</li>
      </ul>
    </section>
  )
}

export function LaunchPledgePanel({ launch, now, onChanged, initial }: LaunchPledgePanelProps) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const fees = useRelayerFees()
  const fee = BigInt(relayFeeFor(fees, 'turbo_bet', cfg?.minFee ?? 0))
  const labels = launchLabels(launch)
  const standing = launchStanding(launch, now)
  const open = standing.state === 'funding' || standing.state === 'ready'
  const amountId = useId()
  const targetId = useId()

  const [input, setInput] = useState(initial?.amount ?? '')
  const [mode, setMode] = useState<Mode>(initial?.mode ?? 'split')
  const [yesBps, setYesBps] = useState(initial?.yesBps ?? 5_000)
  const [target, setTarget] = useState(initial?.target ?? (launch.open_yes_bps === null ? '50' : String(Math.round(launch.open_yes_bps / 100))))
  const [error, setError] = useState<Explained | null>(null)
  const [outcome, setOutcome] = useState<PledgeOutcome | null>(null)
  /** The part running now: its index, the part count and its side (a split runs Yes, then No). */
  const [running, setRunning] = useState<{ index: number; count: number; side: LaunchSide } | null>(null)
  const run = useRun()
  const busy = run.state.status === 'running'

  const raw = parseAmount(input)
  const amount = raw === null ? 0n : BigInt(raw)
  const targetBps = Math.round((Number(target) || 0) * 100)
  const { yes, no } = useMemo(() => {
    if (mode === 'auto') {
      const y = autoYes(BigInt(launch.pledged_yes), BigInt(launch.pledged_no), amount, targetBps)
      return { yes: y, no: amount - y }
    }
    return splitPledge(amount, yesBps)
  }, [mode, amount, yesBps, targetBps, launch.pledged_yes, launch.pledged_no])
  const shownBps = amount > 0n ? Number((yes * 10_000n) / amount) : mode === 'auto' ? 5_000 : yesBps
  const parts = (yes > 0n ? 1n : 0n) + (no > 0n ? 1n : 0n)
  const need = amount > 0n ? amount + fee * parts : 0n
  const problem = amount > 0n ? pledgeProblem(launch, yes, no, now) : null
  const funding = useFunding(need, vault.snapshot?.balance ?? null, vault.wallet, BigInt(cfg?.minDeposit ?? 0))
  const linked = vault.snapshot ? sameSizeDeposit(vault.snapshot.notes, [yes, no], fee) : false
  const ready = vault.status === 'ready' && !!vault.snapshot
  const canPledge = ready && open && amount > 0n && !problem && funding?.status === 'ok' && !busy
  // A new amount or split clears the last result.
  useEffect(() => {
    if (!busy) setError(null)
  }, [input, yesBps, mode, target]) // eslint-disable-line react-hooks/exhaustive-deps

  const pledge = async () => {
    setError(null)
    setOutcome(null)
    run.start(STEPS)
    let part: { index: number; count: number } | undefined
    try {
      const o = await pledgeLaunch({
        launch,
        yes,
        no,
        fee,
        on: (e) => run.on(part && part.count > 1 ? { ...e, part } : e),
        onPart: (index, count, side) => {
          part = { index, count }
          setRunning({ index, count, side })
        },
      })
      setOutcome(o)
      if (o.failed) {
        // The first part was spent: the progress's "nothing was spent" would be wrong, so the notice says it instead.
        run.reset()
        const x = explainError(o.failed.error)
        const first = o.done[0]!
        setError({
          ...x,
          title: `The ${labels[first.side - 1]} part went through; the ${labels[o.failed.side - 1]} part did not. ${x.title}`,
          next: `Pledge the ${labels[o.failed.side - 1]} part again, or withdraw the ${labels[first.side - 1]} part below.`,
        })
      } else {
        run.finish(true)
        setInput('')
      }
      void vault.refresh()
      onChanged?.()
    } catch (e) {
      run.finish(false)
      setError(explainError(e))
    } finally {
      setRunning(null)
    }
  }

  const setSplit = (bps: number) => {
    setMode('split')
    setYesBps(bps)
  }

  return (
    <section aria-labelledby="pledge-title" data-testid="launch-pledge-panel" data-open={open ? 'true' : 'false'} className="glass-card space-y-5 p-6">
      <div>
        <h2 id="pledge-title" className="text-lg font-semibold text-white">{open ? 'Pledge privately' : standing.title}</h2>
        <p className="mt-1 text-sm text-surface-400">
          {open
            ? 'Back this market before it opens. Your pledge becomes its opening liquidity, and you can withdraw it in full until then.'
            : standing.state === 'graduated'
              ? 'This launch takes no more pledges. Trade on its market, and exit your pledges from Portfolio once it is resolved or cancelled.'
              : 'This launch takes no more pledges. Withdraw yours in full below or from Portfolio.'}
        </p>
      </div>

      {open && (
        <>
          <div>
            <label htmlFor={amountId} className="mb-2 block text-sm text-surface-400">Amount</label>
            <div className="relative">
              <input
                id={amountId}
                inputMode="decimal"
                autoComplete="off"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="0.00"
                disabled={busy}
                data-testid="pledge-amount"
                className="input-field w-full pr-16 text-lg"
              />
              <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-sm text-surface-500">USDC</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {QUICK.map((v) => (
                <Chip key={v} on={Number(input) === v} onClick={() => setInput(String(v))}>{v}</Chip>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <span className="text-sm text-surface-400">Split</span>
              <span className="text-sm tabular-nums" data-testid="pledge-split">
                <span className="text-yes-400">{labels[0]} {formatBps(shownBps)}</span>
                <span className="text-surface-500"> · </span>
                <span className="text-no-400">{labels[1]} {formatBps(10_000 - shownBps)}</span>
              </span>
            </div>
            <div className="mb-3 flex flex-wrap gap-2">
              <Chip on={mode === 'split' && yesBps === 10_000} onClick={() => setSplit(10_000)} testId="split-all-yes">All {labels[0]}</Chip>
              <Chip on={mode === 'split' && yesBps === 0} onClick={() => setSplit(0)} testId="split-all-no">All {labels[1]}</Chip>
              <Chip on={mode === 'split' && yesBps === 5_000} onClick={() => setSplit(5_000)}>Half each</Chip>
              <Chip on={mode === 'auto'} onClick={() => setMode('auto')} testId="split-auto">Target a price</Chip>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(shownBps / 100)}
              onChange={(e) => setSplit(Number(e.target.value) * 100)}
              disabled={busy}
              aria-label={`Share on ${labels[0]}`}
              aria-valuetext={`${labels[0]} ${formatBps(shownBps)}, ${labels[1]} ${formatBps(10_000 - shownBps)}`}
              data-testid="pledge-slider"
              className="w-full accent-brand-400"
            />
            {mode === 'auto' && (
              <div className="mt-3 rounded-xl bg-white/[0.02] p-3">
                <label htmlFor={targetId} className="block text-xs text-surface-400">
                  Open {labels[0]} at (5% to 95%)
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    id={targetId}
                    inputMode="decimal"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    data-testid="pledge-target"
                    className="input-field w-24 py-1.5 text-sm"
                  />
                  <span className="text-sm text-surface-400">%</span>
                </div>
                <p className="mt-1.5 text-xs text-surface-500">
                  The split that makes the launch open there, as far as this amount can move it.
                </p>
              </div>
            )}
          </div>

          {amount > 0n && <Preview launch={launch} yes={yes} no={no} fee={fee} />}
          {problem && (
            <p role="alert" className="text-sm text-no-400" data-testid="pledge-problem">{problem}</p>
          )}
          {ready && amount > 0n && !problem && <FundingNotice funding={funding} what="this pledge" />}
          {ready && linked && amount > 0n && (
            <Notice tone="warn" title="This pledge is the size of a deposit you made">
              Deposits are public, so a pledge of the same size soon after it reads as yours. A different amount, or a later pledge, keeps them apart.
            </Notice>
          )}

          {ready ? (
            <button
              type="button"
              onClick={() => void pledge()}
              disabled={!canPledge}
              data-testid="pledge-submit"
              className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy
                ? running && running.count > 1
                  ? `Pledging ${labels[running.side - 1]}, step ${running.index + 1} of ${running.count}…`
                  : 'Pledging…'
                : parts > 1n
                  ? `Pledge privately (2 private actions)`
                  : 'Pledge privately'}
            </button>
          ) : (
            <UnlockGate compact />
          )}
          {parts > 1n && !busy && run.state.status === 'idle' && (
            <p className="text-xs text-surface-500">A split is two private actions, one per side, each with its relayer fee.</p>
          )}
        </>
      )}

      {run.state.status !== 'idle' && <ProofProgress steps={STEPS} state={run.state} />}
      {error && (
        <Notice tone="error" title={error.title} detail={error.detail}>
          {error.next}
        </Notice>
      )}
      {outcome && outcome.done.length > 0 && <PledgeReceipts outcome={outcome} labels={labels} />}

      {!open && vault.status !== 'ready' && (
        <div className="space-y-2">
          <p className="text-xs text-surface-500">Unlock your private balance to see your pledges on this launch.</p>
          <UnlockGate compact />
        </div>
      )}
      <YourPledges launch={launch} now={now} onChanged={onChanged} />
      <PrivacyNotes />
    </section>
  )
}
