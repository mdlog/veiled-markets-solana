import { Check, Loader2 } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { StepEvent, StepId } from '@/private/engine'
import { cn } from '@/lib/cn'
import { usePrivateMode } from '@/private/mode'

const LABEL: Record<StepId, string> = {
  register: 'Relayer registers this market (one time)',
  screen: 'Screen wallet',
  sign: 'Sign deposit in wallet',
  submit: 'Submit',
  select: 'Pick your notes',
  download: 'Load proving key',
  witness: 'Build witness',
  prove: 'Prove in this browser',
  verify: 'Check the proof',
  relay: 'Relayer sends it',
  confirm: 'Confirmed on chain',
}

export const TRADE_STEPS: StepId[] = ['select', 'download', 'witness', 'prove', 'verify', 'relay', 'confirm']
/** §12 decision 1: before the first private trade in a market the relayer registers it; the wallet signs nothing. */
export const tradeSteps = (registered: boolean): StepId[] => (registered ? TRADE_STEPS : ['register', ...TRADE_STEPS])
export const WITHDRAW_STEPS: StepId[] = ['screen', 'select', 'download', 'witness', 'prove', 'verify', 'relay', 'confirm']
export const DEPOSIT_STEPS: StepId[] = ['screen', 'sign', 'confirm']

export interface RunState {
  status: 'idle' | 'running' | 'done' | 'error'
  step: StepId | null
  pct: number
  detail?: string
  reached: Set<StepId>
}

const idle: RunState = { status: 'idle', step: null, pct: 0, reached: new Set() }

export function useRun() {
  const [state, setState] = useState<RunState>(idle)
  const on = useCallback((e: StepEvent) => {
    setState((s) => {
      const reached = new Set(s.reached)
      reached.add(e.step)
      return { status: 'running', step: e.step, pct: e.pct ?? 0, detail: e.detail, reached }
    })
  }, [])
  const start = useCallback(() => setState({ ...idle, status: 'running', reached: new Set() }), [])
  const finish = useCallback((ok: boolean) => setState((s) => ({ ...s, status: ok ? 'done' : 'error', pct: ok ? 1 : s.pct })), [])
  const reset = useCallback(() => setState(idle), [])
  return { state, on, start, finish, reset }
}

/** Determinate progress over named stages; moves only on real worker and engine events. */
/** In the demo pool the chain steps are simulated, and the labels say so. */
const DEMO_LABEL: Partial<Record<StepId, string>> = {
  register: 'Relayer registers this market (simulated)',
  sign: 'Deposit (simulated, nothing to sign)',
  relay: 'Relayer sends it (simulated)',
  confirm: 'Recorded in the demo pool',
}

export function ProofProgress({ steps, state, className }: { steps: StepId[]; state: RunState; className?: string }) {
  const demo = usePrivateMode() === 'mock'
  const label_ = (s: StepId) => (demo && DEMO_LABEL[s]) || LABEL[s]
  const idx = state.step ? steps.indexOf(state.step) : -1
  const within = state.step === 'download' || state.step === 'prove' || state.step === 'witness' ? state.pct : 0
  const overall = state.status === 'done' ? 1 : Math.max(0, (idx + within) / steps.length)
  const label = state.status === 'done' ? 'Done' : state.step ? label_(state.step) : 'Starting'
  return (
    <div className={cn('space-y-3', className)}>
      <div
        role="progressbar"
        aria-label="Private action progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(overall * 100)}
        aria-valuetext={`${label}, ${Math.round(overall * 100)}%`}
        className="h-1.5 w-full overflow-hidden rounded-full bg-ink-3"
      >
        <div className="h-full bg-lamp transition-[width] duration-200 ease-out" style={{ width: `${overall * 100}%` }} />
      </div>
      <ol className="space-y-1.5" aria-live="polite">
        {steps.map((s, i) => {
          const done = state.status === 'done' || i < idx
          const active = state.status === 'running' && s === state.step
          const failed = state.status === 'error' && s === state.step
          return (
            <li key={s} className={cn('flex items-center gap-2.5 text-body-sm', done ? 'text-text' : active ? 'text-ivory' : failed ? 'text-no' : 'text-faint')}>
              <span aria-hidden className={cn('flex h-4 w-4 items-center justify-center rounded-full border', done ? 'border-lamp bg-lamp text-ink-0' : active ? 'border-lamp' : failed ? 'border-no' : 'border-line-strong')}>
                {done ? <Check className="h-3 w-3" strokeWidth={3} /> : active ? <Loader2 className="h-3 w-3 animate-spin text-lamp" /> : null}
              </span>
              <span>{label_(s)}</span>
              {active && (s === 'download' || s === 'prove') && (
                <span className="ml-auto font-mono text-caption tabular text-lamp">{Math.round(state.pct * 100)}%</span>
              )}
              <span className="sr-only">{done ? '(done)' : active ? '(in progress)' : failed ? '(failed)' : ''}</span>
            </li>
          )
        })}
      </ol>
      {state.detail && <p className="text-caption text-muted">{state.detail}</p>}
    </div>
  )
}
