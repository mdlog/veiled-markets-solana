// Which notes one private action spends (ARCHITECTURE §12, F-02). A proof spends at most two notes, both from the
// same tree. When no tree holds one or two notes that cover the amount, the order goes as several private actions in
// sequence ("split"), each with its own proof and relayer fee.
//
// NEAR-origin: web/src/private/selection.ts. The SDK's `wallet.selectInputs` is the authority; this file adds the
// app's fee fitting and the shape the panels read before submitting.
import { selectInputs as sdkSelectInputs } from '@veiled/sdk/wallet';

export const MAX_INPUTS = 2;
/** More private actions than this for one order is not offered: place a smaller order instead. */
export const MAX_PARTS = 4;

export interface NoteLike {
  tree: number;
  index: number;
  kind: number;
  asset: bigint;
  sub: number;
  amount: bigint;
  status?: string;
  spent?: boolean;
}

export interface NoteClassLike {
  kind: number;
  asset: bigint;
  sub: number;
}

export interface Part<N> {
  tree: number;
  notes: N[];
  amount: bigint;
}

export type SplitReason = 'several-trees' | 'more-than-two-notes';

export type Selection<N> =
  | { kind: 'ready'; tree: number; notes: N[] }
  | { kind: 'split'; reason: SplitReason; parts: Part<N>[] }
  /** `available` ≥ the amount means: enough in total, but part of it sits in notes too small to pay their own fee. */
  | { kind: 'insufficient'; available: bigint; shortfall: bigint };

const sumOf = <N extends NoteLike>(ns: readonly N[]) => ns.reduce((s, n) => s + n.amount, 0n);

/** An alias the panels use: the selection of the notes for one action. */
export const selectInputs = partOf;

/** The SDK's selection, normalised to this shape. */
export function partOf<N extends NoteLike>(
  notes: readonly N[],
  cls: NoteClassLike,
  amount: bigint,
  opts: { minPart?: bigint } = {},
): Selection<N> {
  const r = sdkSelectInputs(notes as never, cls as never, amount) as unknown as
    | { status?: string; kind?: string; tree?: number; notes?: N[]; parts?: Part<N>[]; reason?: string; available?: bigint; shortfall?: bigint }
    | null;
  const kind = String(r?.status ?? r?.kind ?? '');
  if (kind === 'ready') return { kind: 'ready', tree: Number(r?.tree), notes: r?.notes ?? [] };
  if (kind === 'split') {
    const parts = r?.parts ?? [];
    const reason: SplitReason = r?.reason === 'more-than-two-notes' ? 'more-than-two-notes' : 'several-trees';
    const available = parts.reduce((s, p) => s + p.notes.reduce((t, n) => t + n.amount, 0n), 0n);
    return fitFees({ kind: 'split', reason, parts }, available, opts.minPart ?? 0n);
  }
  return { kind: 'insufficient', available: r?.available ?? 0n, shortfall: r?.shortfall ?? amount };
}

/**
 * Every part pays its own relayer fee, so each must carry more than `minPart`. A small last part borrows from the part
 * before it (a part may take less than its notes hold; the rest comes back as change). If that is not enough, the
 * amount cannot be split into payable actions: `insufficient` with the whole balance as `available`.
 */
export function fitFees<N extends NoteLike>(sel: Selection<N>, available: bigint, minPart: bigint): Selection<N> {
  if (sel.kind !== 'split' || minPart <= 0n) return sel;
  const parts = sel.parts.map((p) => ({ ...p }));
  for (let i = parts.length - 1; i > 0; i--) {
    const p = parts[i] as Part<N>;
    const prev = parts[i - 1] as Part<N>;
    if (p.amount > minPart) continue;
    const need = minPart + 1n - p.amount;
    const room = sumOf(p.notes) - p.amount;
    const spare = prev.amount - (minPart + 1n);
    const move = [need, room, spare].reduce((a, b) => (b < a ? b : a));
    if (move > 0n) {
      p.amount += move;
      prev.amount -= move;
    }
  }
  if (parts.some((p) => p.amount <= minPart)) {
    return { kind: 'insufficient', available, shortfall: parts.filter((p) => p.amount <= minPart).reduce((s, p) => s + p.amount, 0n) };
  }
  return { ...sel, parts };
}
