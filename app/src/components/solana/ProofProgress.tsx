// The progress of a private action: which step is running, with a bar and the proof's own stages.
//
// NEAR-origin: web/src/components/ProofProgress.tsx, re-skinned in this app's design system and talking to this
// app's engine step events (lib/solana/engine.ts) instead of web's.
import { useCallback, useState } from 'react';
import type { StepEvent, StepId } from '@/lib/solana/engine';
import { cn } from '@/lib/solana/cn';
import { usePrivateMode } from '@/lib/solana/mode';

export type RunState =
  | { status: 'idle' }
  /** refreshing: the proof is being rebuilt after UnknownRoot (F-03), with the engine's note on why. */
  | { status: 'running'; steps: StepId[]; current: StepEvent | null; done: StepEvent[]; refreshing?: string }
  | { status: 'done'; steps: StepId[]; done: StepEvent[] }
  | { status: 'error'; steps: StepId[]; done: StepEvent[] };

const LABEL: Record<StepId, string> = {
  register: 'Relayer registers this market',
  screen: 'Screening',
  sign: 'Sign in your wallet',
  submit: 'Submitting',
  select: 'Selecting notes',
  download: 'Download the proving key',
  witness: 'Build the witness',
  prove: 'Prove in this browser',
  verify: 'Check the proof',
  relay: 'The relayer submits it',
  confirm: 'Confirming',
  refresh: 'Refreshing proof…',
};

/** In the demo pool the chain steps are simulated, and the labels say so (as web's ProofProgress does). */
const DEMO_LABEL: Partial<Record<StepId, string>> = {
  register: 'Relayer registers this market (simulated)',
  sign: 'Deposit (simulated, nothing to sign)',
  relay: 'Relayer sends it (simulated)',
  confirm: 'Recorded in the demo pool',
};

export const DEPOSIT_STEPS: StepId[] = ['screen', 'sign', 'confirm'];
export const WITHDRAW_STEPS: StepId[] = ['screen', 'select', 'download', 'witness', 'prove', 'verify', 'relay', 'confirm'];
export const TRADE_STEPS: StepId[] = ['register', 'select', 'download', 'witness', 'prove', 'verify', 'relay', 'confirm'];
export const tradeSteps = (registered: boolean): StepId[] => (registered ? TRADE_STEPS.filter((s) => s !== 'register') : TRADE_STEPS);

/**
 * One engine step event applied to a run. A refresh is a quiet step, not an error: its notice stays while the proof is
 * rebuilt and clears once the action is sent (or the next one starts), as in web's ProofProgress.
 */
export function applyStep(s: RunState, e: StepEvent): RunState {
  if (s.status !== 'running') return s;
  const done = s.current && s.current.step !== e.step ? [...s.done, s.current] : s.done;
  const refreshing =
    e.step === 'refresh' ? (e.detail ?? 'Nothing was spent.') : e.step === 'relay' || e.step === 'confirm' || e.step === 'select' ? undefined : s.refreshing;
  return { ...s, current: e, done, refreshing };
}

/**
 * The end of a run. On success the step that was running (the last, `confirm`) is done too; on an error it is the step
 * that stopped, so it stays unreached.
 */
export function finishRun(s: RunState, ok: boolean): RunState {
  if (s.status !== 'running') return s;
  if (!ok) return { status: 'error', steps: s.steps, done: s.done };
  return { status: 'done', steps: s.steps, done: s.current ? [...s.done, s.current] : s.done };
}

/** A run's state and the callbacks a panel gives to an engine action. */
export function useRun() {
  const [state, setState] = useState<RunState>({ status: 'idle' });
  const start = useCallback((steps: StepId[] = TRADE_STEPS) => setState({ status: 'running', steps, current: null, done: [] }), []);
  const on = useCallback((e: StepEvent) => setState((s) => applyStep(s, e)), []);
  const finish = useCallback((ok: boolean) => {
    setState((s) => finishRun(s, ok));
  }, []);
  const reset = useCallback(() => setState({ status: 'idle' }), []);
  return { state, start, on, finish, reset };
}

export function ProofProgress({ steps, state, className }: { steps: StepId[]; state: RunState; className?: string }) {
  const demo = usePrivateMode() === 'mock';
  if (state.status === 'idle') return null;
  const label = (s: StepId) => (demo && DEMO_LABEL[s]) || LABEL[s];
  const current = state.status === 'running' ? state.current : null;
  // A finished run reached every step, including the last (confirm), which may not have reported before the end.
  const reached = new Set(state.status === 'done' ? steps : state.done.map((d) => d.step));
  if (current) reached.add(current.step);
  const index = current ? steps.indexOf(current.step) : state.status === 'done' ? steps.length : Math.max(0, steps.filter((s) => reached.has(s)).length);
  const pct = steps.length === 0 ? 0 : Math.min(1, Math.max(index / steps.length, current?.pct ?? 0));
  const split = current?.part;
  return (
    <div
      className={cn('rounded-panel border border-line bg-ink-0/50 p-4', className)}
      role="progressbar"
      aria-label="Private action progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct * 100)}
    >
      {split && (
        <p className="mb-2 text-caption text-lamp" data-testid="split-progress">
          Private action {split.index + 1} of {split.count}
        </p>
      )}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div className={cn('h-full rounded-full transition-[width] duration-300', state.status === 'error' ? 'bg-no' : state.status === 'done' ? 'bg-yes' : 'bg-lamp')} style={{ width: `${pct * 100}%` }} />
      </div>
      <ol className="mt-3 space-y-1 text-caption">
        {steps.map((s) => (
          <li key={s} data-step={s} data-reached={reached.has(s) ? 'true' : 'false'} className={cn('flex items-center gap-2', s === current?.step ? 'text-ivory' : reached.has(s) ? 'text-muted' : 'text-faint')}>
            <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', s === current?.step ? 'bg-lamp' : reached.has(s) ? 'bg-yes' : 'bg-white/15')} />
            {label(s)}
            {s === current?.step && current?.pct !== undefined && current.pct > 0 && <span className="font-mono">{Math.round(current.pct * 100)}%</span>}
          </li>
        ))}
      </ol>
      {state.status === 'running' && state.refreshing && (
        <p className="mt-2 text-caption text-muted" role="status" data-testid="refreshing-proof">
          {LABEL.refresh} {state.refreshing}
        </p>
      )}
      {state.status === 'error' && <p className="mt-2 text-caption text-no">It stopped here. Nothing was spent.</p>}
    </div>
  );
}
