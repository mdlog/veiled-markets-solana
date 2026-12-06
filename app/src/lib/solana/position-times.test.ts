// When a position was opened and last added to, from every note of its class in chain order: a right leaf (odd index)
// is a note minted into it, a left leaf (even index) the change of a spend of it, a change of 0 closes it.
import { describe, expect, it } from 'vitest'
import { positionTimes, type TimedNote } from './position-times'

const note = (index: number, amount: bigint, t: number, tree = 0): TimedNote => ({ tree, index, amount, t })

describe('positionTimes', () => {
  it('one buy: opened at its time, never added to', () => {
    const buy = note(3, 5n, 1000)
    expect(positionTimes([buy], [buy])).toEqual({ opened: 1000, lastAdded: null })
  })

  it('bought twice: opened at the first buy, last added at the second', () => {
    const a = note(3, 5n, 1000)
    const b = note(7, 2n, 2000)
    expect(positionTimes([b, a], [b, a])).toEqual({ opened: 1000, lastAdded: 2000 })
  })

  it('a partial sale does not reopen it: the shares left (the sale\'s change) belong to the first buy', () => {
    const buy = note(3, 5n, 1000) // spent by the sale
    const change = note(8, 3n, 3000) // left leaf of the sale
    expect(positionTimes([buy, change], [change])).toEqual({ opened: 1000, lastAdded: null })
    // Bought more after the sale: that is an addition.
    const more = note(11, 4n, 4000)
    expect(positionTimes([buy, change, more], [change, more])).toEqual({ opened: 1000, lastAdded: 4000 })
  })

  it('sold out, then bought again: opened at the new buy', () => {
    const first = note(3, 5n, 1000)
    const closed = note(4, 0n, 2000) // the sale's change of 0
    const again = note(9, 6n, 5000)
    expect(positionTimes([first, closed, again], [again])).toEqual({ opened: 5000, lastAdded: null })
  })

  it('a note sold out while another is still held does not reopen it', () => {
    const a = note(3, 5n, 1000)
    const b = note(5, 5n, 2000)
    const zero = note(6, 0n, 3000) // a sold exactly, b still held
    expect(positionTimes([a, b, zero], [b])).toEqual({ opened: 1000, lastAdded: 2000 })
  })

  it('orders by tree, then leaf index (trees roll over in order)', () => {
    const old = note(1001, 5n, 1000, 0)
    const next = note(1, 5n, 2000, 1)
    expect(positionTimes([next, old], [next, old])).toEqual({ opened: 1000, lastAdded: 2000 })
  })

  it('keeps 0 for a time the chain did not give', () => {
    const a = note(3, 5n, 0)
    const b = note(5, 5n, 0)
    expect(positionTimes([a, b], [a, b])).toEqual({ opened: 0, lastAdded: 0 })
  })

  it('null without a live note', () => {
    expect(positionTimes([note(3, 5n, 1000)], [])).toBeNull()
  })
})
