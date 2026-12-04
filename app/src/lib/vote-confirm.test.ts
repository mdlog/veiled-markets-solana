// The venue vote form: a vote is cast only after the voter confirms that the moment the question names has passed.
import { describe, expect, it } from 'vitest';
import { voteButton, VOTE_CONFIRM_LABEL } from './vote-confirm';

const base = { outcome: null as number | null, confirmed: false, submitting: false, labels: ['Yes', 'No'], bond: '1 USDC' };

describe('voteButton', () => {
  it('asks for an outcome first', () => {
    expect(voteButton(base)).toEqual({ disabled: true, text: 'Select Outcome' });
  });

  it('asks for the confirmation once an outcome is chosen', () => {
    expect(voteButton({ ...base, outcome: 2 })).toEqual({ disabled: true, text: 'Confirm the event is over' });
  });

  it('votes once both are given', () => {
    expect(voteButton({ ...base, outcome: 2, confirmed: true })).toEqual({ disabled: false, text: 'Vote: No Wins (1 USDC bond)' });
  });

  it('stays disabled while a vote is being sent', () => {
    expect(voteButton({ ...base, outcome: 1, confirmed: true, submitting: true }).disabled).toBe(true);
  });

  it('names what the voter confirms', () => {
    expect(VOTE_CONFIRM_LABEL).toMatch(/resolution source/);
    expect(VOTE_CONFIRM_LABEL).toMatch(/can no longer change/);
  });
});
