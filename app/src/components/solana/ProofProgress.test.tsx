// A finished run used to leave its last step grey: `confirm` was the running step when the action ended, and the end
// dropped it, so "Confirming" stayed unreached under a full bar and a "Deposit confirmed" receipt (live deposit, leaf 90).
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/lib/solana/mode', () => ({ usePrivateMode: () => 'sdk' }));

import { applyStep, DEPOSIT_STEPS, finishRun, ProofProgress, TRADE_STEPS, WITHDRAW_STEPS, type RunState } from './ProofProgress';
import type { StepId } from '@/lib/solana/engine';

const walk = (steps: StepId[]): RunState =>
  steps.reduce<RunState>((s, step) => applyStep(s, { step }), { status: 'running', steps, current: null, done: [] });

const reached = (html: string) => [...html.matchAll(/data-step="(\w+)" data-reached="(true|false)"/g)].map((m) => [m[1], m[2] === 'true'] as const);

describe('ProofProgress at the end of a run', () => {
  for (const [name, steps] of [['deposit', DEPOSIT_STEPS], ['withdraw', WITHDRAW_STEPS], ['trade', TRADE_STEPS]] as const) {
    it(`marks every ${name} step reached once the run is done, the last one included`, () => {
      const done = finishRun(walk(steps), true);
      expect(done.status).toBe('done');
      expect(done.done.map((d) => d.step)).toEqual(steps);
      const html = renderToStaticMarkup(<ProofProgress steps={steps} state={done} />);
      expect(reached(html)).toEqual(steps.map((s) => [s, true]));
      expect(html).toContain('aria-valuenow="100"');
    });
  }

  it('marks every step reached even when the last step never reported (a done state from before the fix)', () => {
    const html = renderToStaticMarkup(<ProofProgress steps={DEPOSIT_STEPS} state={{ status: 'done', steps: DEPOSIT_STEPS, done: [{ step: 'screen' }, { step: 'sign' }] }} />);
    expect(reached(html)).toEqual([['screen', true], ['sign', true], ['confirm', true]]);
  });

  it('leaves the step that failed unreached, and says nothing was spent', () => {
    const failed = finishRun(walk(['screen', 'sign']), false);
    expect(failed.status).toBe('error');
    const html = renderToStaticMarkup(<ProofProgress steps={DEPOSIT_STEPS} state={failed} />);
    expect(reached(html)).toEqual([['screen', true], ['sign', false], ['confirm', false]]);
    expect(html).toContain('It stopped here. Nothing was spent.');
  });
});
