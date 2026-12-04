// The venue vote form (ResolvePanel): a vote is cast only after the voter confirms that the moment the question names
// has passed. The program accepts a vote as soon as trading closes, but a question about 5–10 December cannot be
// answered on the 5th; a vote cast too early can settle the market before the event.

export const VOTE_CONFIRM_LABEL =
  'I checked the resolution source: the moment this question names has passed, and its result can no longer change.'

export function voteButton(s: { outcome: number | null; confirmed: boolean; submitting: boolean; labels: string[]; bond: string }): {
  disabled: boolean
  text: string
} {
  if (!s.outcome) return { disabled: true, text: 'Select Outcome' }
  if (!s.confirmed) return { disabled: true, text: 'Confirm the event is over' }
  return { disabled: s.submitting, text: `Vote: ${s.labels[s.outcome - 1]} Wins (${s.bond} bond)` }
}
