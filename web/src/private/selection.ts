/**
 * Which notes one private action spends, now that trees roll over (ARCHITECTURE §12, F-02). A proof spends at most
 * two notes, both from the same tree. When no tree holds one or two notes that cover the amount, the order goes as
 * several private actions in sequence ("split"), each with its own proof and relayer fee.
 *
 * `selectInputs` mirrors the SDK's `wallet.selectInputs` (workstream A) step for step, without importing the SDK, so
 * the trade panel can say before you submit how many private actions an order needs while the prover stays out of
 * the page's first load. The engines use the SDK's own (src/private/sdk-compat.ts). `fitFees` is the web's addition:
 * every part pays its own relayer fee out of its own amount, so no part may be that small.
 */
export const MAX_INPUTS = 2
/** More private actions than this for one order is not offered: place a smaller order instead. */
export const MAX_PARTS = 4

export interface NoteLike {
  tree: number
  index: number
  kind: number
  asset: bigint
  sub: number
  amount: bigint
  status?: string
  spent?: boolean
}

export interface NoteClassLike {
  kind: number
  asset: bigint
  sub: number
}

export interface Part<N> {
  tree: number
  notes: N[]
  amount: bigint
}

export type SplitReason = 'several-trees' | 'more-than-two-notes'

export type Selection<N> =
  | { kind: 'ready'; tree: number; notes: N[] }
  | { kind: 'split'; reason: SplitReason; parts: Part<N>[] }
  /** `available` ≥ the amount means: enough in total, but part of it sits in notes too small to pay their own fee. */
  | { kind: 'insufficient'; available: bigint; shortfall: bigint }

const sumOf = <N extends NoteLike>(ns: readonly N[]) => ns.reduce((s, n) => s + n.amount, 0n)
const isUnspent = (n: NoteLike) => (n.status !== undefined ? n.status === 'unspent' : !n.spent)

/** Unspent, non-zero notes of one class, largest first (then by tree, index): the SDK's `spendable`. */
export function spendable<N extends NoteLike>(notes: readonly N[], cls: NoteClassLike): N[] {
  return notes
    .filter((n) => isUnspent(n) && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub)
    .sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : a.tree - b.tree || a.index - b.index))
}

/** The cheapest cover by one action: the smallest single note, else the covering same-tree pair with the least change. */
function bestCover<N extends NoteLike>(pool: readonly N[], amount: bigint): N[] | null {
  const single = [...pool].reverse().find((n) => n.amount >= amount)
  if (single) return [single]
  let best: N[] | null = null
  for (const tree of new Set(pool.map((n) => n.tree))) {
    const [a, b] = pool.filter((n) => n.tree === tree)
    if (a && b && a.amount + b.amount >= amount && (!best || a.amount + b.amount < sumOf(best))) best = [a, b]
  }
  return best
}

export function selectInputs<N extends NoteLike>(
  notes: readonly N[],
  cls: NoteClassLike,
  amount: bigint,
  opts: { minPart?: bigint } = {},
): Selection<N> {
  let pool = spendable(notes, cls)
  const available = sumOf(pool)
  if (amount <= 0n || available < amount) {
    return { kind: 'insufficient', available, shortfall: amount > available ? amount - available : 0n }
  }
  const one = bestCover(pool, amount)
  if (one) return { kind: 'ready', tree: (one[0] as N).tree, notes: one }
  const perTree = new Map<number, bigint>()
  for (const n of pool) perTree.set(n.tree, (perTree.get(n.tree) ?? 0n) + n.amount)
  const reason: SplitReason = [...perTree.values()].some((t) => t >= amount) ? 'more-than-two-notes' : 'several-trees'
  // Greedy: finish with the cheapest cover once one exists, else take the largest same-tree pair (or single).
  const parts: Part<N>[] = []
  let remaining = amount
  while (remaining > 0n) {
    const last = bestCover(pool, remaining)
    if (last) {
      parts.push({ tree: (last[0] as N).tree, notes: last, amount: remaining })
      break
    }
    let take: N[] = []
    for (const tree of new Set(pool.map((n) => n.tree))) {
      const top = pool.filter((n) => n.tree === tree).slice(0, MAX_INPUTS)
      if (sumOf(top) > sumOf(take)) take = top
    }
    const got = sumOf(take)
    parts.push({ tree: (take[0] as N).tree, notes: take, amount: got })
    remaining -= got
    pool = pool.filter((n) => !take.includes(n))
  }
  return fitFees({ kind: 'split', reason, parts }, available, opts.minPart ?? 0n)
}

/**
 * Every part pays its own relayer fee, so each must carry more than `minPart`. A small last part borrows from the
 * part before it (a part may take less than its notes hold; the rest comes back as change). If that is not enough
 * the amount cannot be split into payable actions: `insufficient` with the whole balance as `available`.
 */
export function fitFees<N extends NoteLike>(sel: Selection<N>, available: bigint, minPart: bigint): Selection<N> {
  if (sel.kind !== 'split' || minPart <= 0n) return sel
  const parts = sel.parts.map((p) => ({ ...p }))
  for (let i = parts.length - 1; i > 0; i--) {
    const p = parts[i] as Part<N>
    const prev = parts[i - 1] as Part<N>
    if (p.amount > minPart) continue
    const need = minPart + 1n - p.amount
    const room = sumOf(p.notes) - p.amount
    const spare = prev.amount - (minPart + 1n)
    const move = [need, room, spare].reduce((a, b) => (b < a ? b : a))
    if (move > 0n) {
      p.amount += move
      prev.amount -= move
    }
  }
  if (parts.some((p) => p.amount <= minPart)) {
    const short = parts.filter((p) => p.amount <= minPart).reduce((s, p) => s + p.amount, 0n)
    return { kind: 'insufficient', available, shortfall: short }
  }
  return { ...sel, parts }
}
