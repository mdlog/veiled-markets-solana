// When a Portfolio position was opened, and last added to, from the wallet's own notes: each note carries the block
// time of the transaction that made it (`t`, unix seconds, 0 when unknown; GET /v1/tree `block_time`).
//
// A position is the live notes of one class (kind, asset, sub). Its live notes alone would date it wrongly after a
// partial sale: the shares left are a new note (the sale's change), made at the sale. So the times come from every
// note of the class, spent ones included, in chain order (tree, then leaf index: leaves are only appended, and trees
// roll over in order):
//   - a note minted into the position is the right leaf of its pair (odd index): a buy, an LP add, a stake, a pledge;
//   - a left leaf (even index) is the change of a spend of this class (a sale, a withdrawal, an advance): the same
//     holding goes on, smaller;
//   - a change of 0 (everything spent) closes the holding, so a later buy opens a new one.
// The holding the live notes belong to starts after the last close before its first live note.

export interface PositionTimes {
  /** Unix seconds the holding was opened (its first note's block time); 0 when the chain gave no time. */
  opened: number
  /**
   * Unix seconds of the latest note added to it after it opened (a later buy, add, stake or pledge); null when nothing
   * was added after it opened; 0 when it was, at a time the chain did not give.
   */
  lastAdded: number | null
}

/** The fields of a note (lib/solana/engine OwnedNote) the times are read from. */
export interface TimedNote {
  tree: number
  index: number
  amount: bigint
  /** Unix seconds, 0 when unknown. */
  t: number
}

const chainOrder = (a: TimedNote, b: TimedNote) => a.tree - b.tree || a.index - b.index
const isAddition = (n: TimedNote) => n.index % 2 === 1

/**
 * When the holding of `live` (a position's live notes) was opened and last added to, from `all` (every note of the
 * same class, any status; `live` among them). Null when there is no live note.
 */
export function positionTimes(all: readonly TimedNote[], live: readonly TimedNote[]): PositionTimes | null {
  const first = [...live].sort(chainOrder)[0]
  if (!first) return null
  const notes = [...all].sort(chainOrder)
  let start = 0
  for (let i = 0; i < notes.length && chainOrder(notes[i]!, first) < 0; i++) {
    if (notes[i]!.amount === 0n) start = i + 1
  }
  const holding = notes.slice(start).filter((n) => n.amount > 0n)
  const opening = holding[0] ?? first
  const added = holding.filter((n) => isAddition(n) && chainOrder(n, opening) > 0)
  const last = added[added.length - 1]
  return { opened: opening.t, lastAdded: last ? last.t : null }
}
