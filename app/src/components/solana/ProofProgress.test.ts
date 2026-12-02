// A run's steps (ProofProgress.applyStep): a proof rebuilt after UnknownRoot keeps its quiet notice until the action
// is sent.
import { describe, expect, it } from 'vitest';
import { applyStep, TRADE_STEPS, type RunState } from './ProofProgress';

const running: RunState = { status: 'running', steps: TRADE_STEPS, current: null, done: [] };

describe('applyStep', () => {
  it('records each finished step and moves to the next', () => {
    const s = applyStep(applyStep(running, { step: 'select' }), { step: 'download', pct: 0.4 });
    expect(s).toMatchObject({ current: { step: 'download', pct: 0.4 }, done: [{ step: 'select' }] });
  });

  it('keeps the refresh notice through the re-proof and clears it once the action is sent', () => {
    let s = applyStep(running, { step: 'prove' });
    s = applyStep(s, { step: 'refresh', detail: 'The pool moved on while your proof was built. Nothing was spent.' });
    expect(s.status === 'running' && s.refreshing).toBe('The pool moved on while your proof was built. Nothing was spent.');
    s = applyStep(s, { step: 'witness', pct: 0.5 });
    s = applyStep(s, { step: 'prove', pct: 0.9 });
    expect(s.status === 'running' && s.refreshing).toBeTruthy();
    s = applyStep(s, { step: 'relay' });
    expect(s.status === 'running' && s.refreshing).toBeUndefined();
  });

  it('ignores events once a run has ended', () => {
    const ended: RunState = { status: 'done', steps: TRADE_STEPS, done: [] };
    expect(applyStep(ended, { step: 'relay' })).toBe(ended);
  });
});
