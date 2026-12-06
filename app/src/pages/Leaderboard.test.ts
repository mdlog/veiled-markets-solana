// The leaderboard's ranking: by what records earned, or by their share of new information or their return on stake,
// with a record that has nothing to show for the chosen figure last.
import { describe, expect, it } from 'vitest'
import { rankRecords } from './Leaderboard'

const rec = (id: string, earned: string, items: number, newShare: number | null, returnOnStake: number | null) =>
  ({ id, earned, items, score: { newShare, returnOnStake } })

describe('rankRecords', () => {
  const rows = [rec('a', '1000', 3, 0.5, 0.1), rec('b', '5000', 1, 1, null), rec('c', '-200', 4, null, -0.2), rec('d', '5000', 2, 0.25, 0.5)]
  it('by earned: most earned first, then the most items', () => {
    expect(rankRecords(rows, 'earned').map((r) => r.id)).toEqual(['d', 'b', 'a', 'c'])
  })
  it('by new information or return on stake: highest first, nothing to show last, ties by earned', () => {
    expect(rankRecords(rows, 'newShare').map((r) => r.id)).toEqual(['b', 'a', 'd', 'c'])
    expect(rankRecords(rows, 'returnOnStake').map((r) => r.id)).toEqual(['d', 'a', 'c', 'b'])
  })
  it('does not change the list it was given', () => {
    rankRecords(rows, 'newShare')
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd'])
  })
})
